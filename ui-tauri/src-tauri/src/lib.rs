//! Núcleo IPC bus-v1 (sin dependencias de Tauri): tipos, validación ligera,
//! cliente Unix socket JSONL con reconexión y emisor simulado de tts.envelope a 50 Hz.
//! Contrato F1: wt-bus docs/ipc/contrato-f1.md (d6185ee). Esquema: jarvis/ipc/schema/bus-v1.schema.json
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

pub const ESTADOS: &[&str] = &["inactivo", "escuchando", "pensando", "hablando", "urgente", "pausado", "error"];
/// Estados que F1 emite de verdad (urgente/pausado están en el esquema pero F1 no los emite).
pub const ESTADOS_F1: &[&str] = &["inactivo", "escuchando", "pensando", "hablando", "error"];
pub const MAX_LINEA: usize = 64 * 1024;
/// oracion_id de las frases de sistema (saludos, «Un momento…»), turno_id "sistema-N".
pub const ORACION_SISTEMA: &str = "0";

/// Reloj monotónico del sistema (CLOCK_MONOTONIC), mismo reloj que `t_mono_ns` del backend.
pub fn mono_ns() -> u64 {
    let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts) };
    ts.tv_sec as u64 * 1_000_000_000 + ts.tv_nsec as u64
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sobre {
    pub v: u32,
    pub tipo: String,
    pub nombre: String,
    #[serde(skip_serializing_if = "Option::is_none")] pub id: Option<String>,
    #[serde(rename = "ref", skip_serializing_if = "Option::is_none")] pub ref_: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub ts: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub seq: Option<u64>,
    #[serde(default)] pub datos: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FrameEnv {
    /// Instante CLOCK_MONOTONIC en que el tramo suena (latencia_salida_ns ya sumada).
    pub t_mono_ns: u64,
    pub rms: f64,
    /// Opcional en el esquema; F1 no lo emite.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bandas: Option<Vec<f64>>,
}

/// Validación ligera de lo que la UI consume (el esquema completo lo valida el backend/pytest).
pub fn validar(s: &Sobre) -> Result<(), String> {
    if s.v != 1 { return Err(format!("v={} no soportada", s.v)); }
    match s.tipo.as_str() {
        "evento" | "resp" | "error" | "cmd" => {}
        t => return Err(format!("tipo desconocido {t}")),
    }
    if s.tipo == "cmd" && s.id.is_none() { return Err("cmd sin id".into()); }
    if (s.tipo == "resp" || s.tipo == "error") && s.ref_.is_none() { return Err(format!("{} sin ref", s.tipo)); }
    if s.tipo == "evento" {
        match s.nombre.as_str() {
            "estado.cambio" => {
                let e = s.datos.get("estado").and_then(|v| v.as_str()).ok_or("estado.cambio sin estado")?;
                if !ESTADOS.contains(&e) { return Err(format!("estado inválido {e}")); }
            }
            "tts.envelope" => {
                let fr: Vec<FrameEnv> = serde_json::from_value(s.datos.get("frames").cloned().unwrap_or(Value::Null))
                    .map_err(|e| format!("frames: {e}"))?;
                for f in &fr {
                    if !(0.0..=1.0).contains(&f.rms) { return Err(format!("rms fuera de rango {}", f.rms)); }
                }
            }
            "turno.inicio" => { txt_req(s, "turno_id")?; txt_req(s, "activacion")?; }
            "turno.transcripcion" => { txt_req(s, "turno_id")?; txt_req(s, "texto")?; }
            "turno.oracion" => {
                txt_req(s, "turno_id")?; txt_req(s, "texto")?;
                s.datos.get("idx").and_then(|v| v.as_u64()).ok_or("turno.oracion sin idx entero >= 0")?;
            }
            "turno.fin" => {
                txt_req(s, "turno_id")?;
                let r = txt_req(s, "resultado")?;
                if !RESULTADOS_TURNO.contains(&r) { return Err(format!("resultado de turno inválido {r}")); }
                opt_txt(s, "motivo")?;
            }
            // v1.1 — voz del usuario
            "turno.hablante" => {
                txt_req(s, "turno_id")?;
                bool_req(s, "verificado")?;
                num_req(s, "similitud", -1.0, 1.0)?;
                num_req(s, "umbral", 0.0, 1.0)?;
                opt_num(s, "confianza", 0.0, 1.0)?;   // v1.3
            }
            "enrolamiento.frase" => {
                txt_req(s, "sesion_id")?;
                let total = s.datos.get("total").and_then(|v| v.as_u64()).filter(|t| *t >= 1).ok_or("enrolamiento.frase sin total entero >= 1")?;
                let i = s.datos.get("indice").and_then(|v| v.as_u64()).ok_or("enrolamiento.frase sin indice entero")?;
                if i < 1 || i > total { return Err(format!("enrolamiento.frase indice {i} fuera de 1..{total}")); }
                bool_req(s, "ok")?;
                num_req(s, "calidad", 0.0, 1.0)?;
                // el motivo solo se exige como texto: la UI explica los conocidos (MOTIVOS_FRASE) y uno genérico para el
                // resto (v1.3 puede añadir motivos para las grabaciones largas; descartar el evento dejaría el paso colgado)
                if opt_txt(s, "motivo")?.is_some_and(|m| m.is_empty()) { return Err("enrolamiento.frase motivo vacío".into()); }
                // v1.3: fase del paso y nº de ventanas (embeddings) que salieron de la grabación
                if let Some(f) = opt_txt(s, "fase")? {
                    if !FASES_ENROL.contains(&f) { return Err(format!("enrolamiento.frase fase inválida {f}")); }
                }
                opt_u64(s, "segmentos")?;
            }
            "enrolamiento.fin" => {
                txt_req(s, "sesion_id")?;
                // con ok:true el umbral es obligatorio; con ok:false puede faltar
                if bool_req(s, "ok")? || s.datos.get("umbral").is_some_and(|v| !v.is_null()) { num_req(s, "umbral", 0.0, 1.0)?; }
                // v1.3: calibración contra el banco de impostores (opcionales: un backend v1.1 no los manda)
                opt_num(s, "far_estimado", 0.0, 1.0)?;
                opt_num(s, "frr_estimado", 0.0, 1.0)?;
                opt_u64(s, "impostores")?;
            }
            // v1.2 — cerebro
            "turno.intencion" => {
                // la vía solo se exige como texto: v1.2 usa VIAS, pero el esquema general bus-v1 define
                // otro enum (gramatica|chat|tool|aclarar); la UI muestra las conocidas y una genérica para el resto
                txt_req(s, "turno_id")?;
                if txt_req(s, "via")?.is_empty() { return Err("turno.intencion via vacía".into()); }
                opt_txt(s, "herramienta")?;
            }
            "turno.agente" => {
                txt_req(s, "turno_id")?;
                let f = txt_req(s, "fase")?;
                if !FASES_AGENTE.contains(&f) { return Err(format!("turno.agente fase inválida {f}")); }
                opt_txt(s, "herramienta")?;
                opt_txt(s, "detalle")?;
            }
            "turno.respuesta" => {
                txt_req(s, "turno_id")?;
                txt_req(s, "texto_completo")?;
                opt_txt(s, "hablado")?;
            }
            "memoria.cambio" => {
                if !(s.datos.is_object() || s.datos.is_null()) { return Err("memoria.cambio con datos no objeto".into()); }
            }
            _ => {}
        }
    }
    Ok(())
}

/// Vías del router (`turno.intencion`, contrato app-v1 §v1.2). No se rechazan otras (ver `validar`).
pub const VIAS: &[&str] = &["conversar", "recordar", "buscar_web", "tarea_agente"];
/// Fases de progreso del agente (`turno.agente`).
pub const FASES_AGENTE: &[&str] = &["inicio", "herramienta", "fin"];
/// Tipos de nodo de `memoria.grafo`.
pub const TIPOS_NODO: &[&str] = &["yo", "dato", "skill", "sesion", "proyecto"];
/// Máximo de nodos que la UI dibuja (el resto se descarta al normalizar).
pub const MAX_NODOS: usize = 400;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NodoGrafo { pub id: String, pub tipo: String, pub etiqueta: String,
                       #[serde(skip_serializing_if = "Option::is_none")] pub detalle: Option<String> }
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AristaGrafo { pub de: String, pub a: String, pub tipo: String }
/// Respuesta de `memoria.grafo` ya validada y normalizada para la webview.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Grafo { pub nodos: Vec<NodoGrafo>, pub aristas: Vec<AristaGrafo>, pub actualizado: Value,
                   /// aristas descartadas (extremo inexistente, duplicada o bucle)
                   pub descartadas: usize }
impl Grafo {
    /// Valida `resp.datos` de `memoria.grafo`. Nodo sin `id`/`etiqueta` o con `tipo` desconocido → error;
    /// ids repetidos → se queda el primero; aristas a nodos inexistentes, bucles o repetidas → se descartan.
    pub fn desde(d: &Value) -> Result<Grafo, String> {
        let ns = d.get("nodos").and_then(|v| v.as_array()).ok_or("memoria.grafo sin nodos (lista)")?;
        let mut nodos: Vec<NodoGrafo> = vec![];
        let mut ids = std::collections::HashSet::new();
        for (i, n) in ns.iter().enumerate() {
            let t = |k: &str| n.get(k).and_then(|v| v.as_str());
            let id = t("id").filter(|x| !x.is_empty()).ok_or_else(|| format!("memoria.grafo nodo {i} sin id"))?;
            let tipo = t("tipo").ok_or_else(|| format!("memoria.grafo nodo {id} sin tipo"))?;
            if !TIPOS_NODO.contains(&tipo) { return Err(format!("memoria.grafo nodo {id} tipo inválido {tipo}")); }
            let etiqueta = t("etiqueta").ok_or_else(|| format!("memoria.grafo nodo {id} sin etiqueta"))?;
            let detalle = match n.get("detalle") { None | Some(Value::Null) => None,
                Some(v) => Some(v.as_str().ok_or_else(|| format!("memoria.grafo nodo {id} detalle no es texto"))?.to_string()) };
            if nodos.len() >= MAX_NODOS || !ids.insert(id.to_string()) { continue; }
            nodos.push(NodoGrafo { id: id.into(), tipo: tipo.into(), etiqueta: etiqueta.into(), detalle });
        }
        let mut aristas: Vec<AristaGrafo> = vec![];
        let mut descartadas = 0;
        if let Some(a) = d.get("aristas") {
            let a = a.as_array().ok_or("memoria.grafo aristas no es lista")?;
            for e in a {
                let t = |k: &str| e.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
                let (de, a_, tipo) = (t("de"), t("a"), t("tipo"));
                let rep = aristas.iter().any(|x| (x.de == de && x.a == a_) || (x.de == a_ && x.a == de));
                if de == a_ || rep || !ids.contains(&de) || !ids.contains(&a_) { descartadas += 1; continue; }
                aristas.push(AristaGrafo { de, a: a_, tipo });
            }
        }
        Ok(Grafo { nodos, aristas, actualizado: d.get("actualizado").cloned().unwrap_or(Value::Null), descartadas })
    }
}

/// Resultados de `turno.fin` (contrato app-v1: añade `vacio` al esquema F1; v1.1 añade `rechazado`).
pub const RESULTADOS_TURNO: &[&str] = &["ok", "vacio", "cancelado", "error", "rechazado"];
/// Motivos de repetición de `enrolamiento.frase` (contrato app-v1 §v1.1).
pub const MOTIVOS_FRASE: &[&str] = &["sin_voz", "muy_corta", "inconsistente"];
/// Fases del enrolamiento v2 (contrato app-v1 §v1.3): frases cortas, párrafos de lectura y habla libre.
pub const FASES_ENROL: &[&str] = &["frase", "parrafo", "libre"];

fn txt_req<'a>(s: &'a Sobre, k: &str) -> Result<&'a str, String> {
    s.datos.get(k).and_then(|v| v.as_str()).ok_or_else(|| format!("{} sin {k}", s.nombre))
}
/// Campo de texto opcional: ausente o `null` → `None`; de otro tipo → error.
fn opt_txt<'a>(s: &'a Sobre, k: &str) -> Result<Option<&'a str>, String> {
    match s.datos.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_str().map(Some).ok_or_else(|| format!("{} {k} no es texto", s.nombre)),
    }
}
fn bool_req(s: &Sobre, k: &str) -> Result<bool, String> {
    s.datos.get(k).and_then(|v| v.as_bool()).ok_or_else(|| format!("{} sin {k} booleano", s.nombre))
}
/// Número opcional: ausente o `null` → `None`; de otro tipo o fuera de rango → error.
fn opt_num(s: &Sobre, k: &str, min: f64, max: f64) -> Result<Option<f64>, String> {
    match s.datos.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(_) => num_req(s, k, min, max).map(Some),
    }
}
/// Entero ≥ 0 opcional: ausente o `null` → `None`; de otro tipo → error.
fn opt_u64(s: &Sobre, k: &str) -> Result<Option<u64>, String> {
    match s.datos.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_u64().map(Some).ok_or_else(|| format!("{} {k} no es un entero >= 0", s.nombre)),
    }
}
fn num_req(s: &Sobre, k: &str, min: f64, max: f64) -> Result<f64, String> {
    let x = s.datos.get(k).and_then(|v| v.as_f64()).ok_or_else(|| format!("{} sin {k} numérico", s.nombre))?;
    if !(min..=max).contains(&x) { return Err(format!("{} {k} fuera de rango {x}", s.nombre)); }
    Ok(x)
}

/// Eventos `turno.*` de la conversación (contrato app-v1).
#[derive(Debug, Clone, PartialEq)]
pub enum Turno {
    Inicio { turno_id: String, activacion: String },
    Transcripcion { turno_id: String, texto: String },
    Oracion { turno_id: String, idx: u64, texto: String },
    Fin { turno_id: String, resultado: String, motivo: Option<String> },
    /// v1.1: veredicto de la verificación de hablante (turnos de voz con perfil activo).
    /// v1.3: `confianza` (0–1, probabilidad calibrada de que sea la voz del perfil); `None` con un backend v1.1.
    Hablante { turno_id: String, verificado: bool, similitud: f64, umbral: f64, confianza: Option<f64> },
    /// v1.2: vía elegida por el router.
    Intencion { turno_id: String, via: String },
    /// v1.2: progreso del agente (Hermes).
    Agente { turno_id: String, fase: String, herramienta: Option<String>, detalle: Option<String> },
    /// v1.2: respuesta completa para la pantalla (markdown) y lo que se dijo en voz.
    Respuesta { turno_id: String, texto_completo: String, hablado: Option<String> },
}
impl Turno {
    /// Interpreta un evento ya validado; `None` si no es un `turno.*` de conversación.
    pub fn desde(s: &Sobre) -> Option<Turno> {
        if s.tipo != "evento" { return None; }
        let d = &s.datos;
        let t = |k: &str| d.get(k).and_then(|v| v.as_str()).map(String::from);
        let id = t("turno_id")?;
        Some(match s.nombre.as_str() {
            "turno.inicio" => Turno::Inicio { turno_id: id, activacion: t("activacion")? },
            "turno.transcripcion" => Turno::Transcripcion { turno_id: id, texto: t("texto")? },
            "turno.oracion" => Turno::Oracion { turno_id: id, idx: d.get("idx")?.as_u64()?, texto: t("texto")? },
            "turno.fin" => Turno::Fin { turno_id: id, resultado: t("resultado")?, motivo: t("motivo") },
            "turno.hablante" => Turno::Hablante { turno_id: id, verificado: d.get("verificado")?.as_bool()?,
                                                  similitud: d.get("similitud")?.as_f64()?, umbral: d.get("umbral")?.as_f64()?,
                                                  confianza: d.get("confianza").and_then(|v| v.as_f64()) },
            "turno.intencion" => Turno::Intencion { turno_id: id, via: t("via")? },
            "turno.agente" => Turno::Agente { turno_id: id, fase: t("fase")?, herramienta: t("herramienta"), detalle: t("detalle") },
            "turno.respuesta" => Turno::Respuesta { turno_id: id, texto_completo: t("texto_completo")?, hablado: t("hablado") },
            _ => return None,
        })
    }
}

/// Eventos `enrolamiento.*` (contrato app-v1 §v1.1, grabación guiada del perfil de voz).
#[derive(Debug, Clone, PartialEq)]
pub enum Enrolamiento {
    /// Resultado de una frase; con `ok:false` se repite el mismo `indice` (`motivo`: sin_voz|muy_corta|inconsistente).
    /// v1.3: `fase` (frase|parrafo|libre) y `segmentos` (ventanas de 3 s aprovechadas); `None` con un backend v1.1.
    Frase { sesion_id: String, indice: u64, total: u64, ok: bool, calidad: f64, motivo: Option<String>,
            fase: Option<String>, segmentos: Option<u64> },
    /// Fin: con `ok` el perfil quedó guardado y activado con ese umbral. v1.3: calibración (FAR/FRR estimados y nº de
    /// hablantes impostores del banco).
    Fin { sesion_id: String, ok: bool, umbral: Option<f64>, calibracion: Option<Calibracion> },
}
impl Enrolamiento {
    /// Interpreta un evento ya validado; `None` si no es un `enrolamiento.*` del contrato.
    pub fn desde(s: &Sobre) -> Option<Enrolamiento> {
        if s.tipo != "evento" { return None; }
        let d = &s.datos;
        let ses = d.get("sesion_id")?.as_str()?.to_string();
        Some(match s.nombre.as_str() {
            "enrolamiento.frase" => Enrolamiento::Frase { sesion_id: ses, indice: d.get("indice")?.as_u64()?, total: d.get("total")?.as_u64()?,
                ok: d.get("ok")?.as_bool()?, calidad: d.get("calidad")?.as_f64()?, motivo: d.get("motivo").and_then(|v| v.as_str()).map(String::from),
                fase: d.get("fase").and_then(|v| v.as_str()).map(String::from), segmentos: d.get("segmentos").and_then(|v| v.as_u64()) },
            "enrolamiento.fin" => Enrolamiento::Fin { sesion_id: ses, ok: d.get("ok")?.as_bool()?, umbral: d.get("umbral").and_then(|v| v.as_f64()),
                calibracion: Calibracion::desde(d) },
            _ => return None,
        })
    }
}

/// Calibración del perfil v2 (contrato app-v1 §v1.3), en `enrolamiento.fin` y `perfil.estado`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Calibracion { pub far_estimado: f64, pub frr_estimado: f64, pub impostores: Option<u64> }
impl Calibracion {
    /// `Some` solo si vienen `far_estimado` y `frr_estimado` en 0..1.
    pub fn desde(d: &Value) -> Option<Calibracion> {
        let p = |k: &str| d.get(k).and_then(|v| v.as_f64()).filter(|x| (0.0..=1.0).contains(x));
        Some(Calibracion { far_estimado: p("far_estimado")?, frr_estimado: p("frr_estimado")?, impostores: d.get("impostores").and_then(|v| v.as_u64()) })
    }
    /// Seguridad mostrada en la UI: `(1 − FAR)·100`.
    pub fn seguridad_pct(&self) -> f64 { (1.0 - self.far_estimado) * 100.0 }
}

/// Un paso de la grabación guiada (v1.3; los v1.1 se convierten en pasos `frase`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PasoEnrol { pub indice: u64, pub fase: String, pub texto: String, pub min_voz_s: f64 }
/// `resp.datos` de `enrolamiento.iniciar` normalizada para la UI: siempre `pasos` (de `pasos` v1.3 o de `frases` v1.1).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct InicioEnrol { pub sesion_id: String, pub total: u64, pub pasos: Vec<PasoEnrol>, pub version: u8 }
/// Mínimo de voz por defecto si un paso no trae `min_voz_s` (contrato: frase ≥ 1 s, párrafo/libre ≥ 15 s).
pub fn min_voz_defecto(fase: &str) -> f64 { if fase == "frase" { 1.0 } else { 15.0 } }
impl InicioEnrol {
    pub fn desde(d: &Value) -> Result<InicioEnrol, String> {
        let sesion_id = d.get("sesion_id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).ok_or("enrolamiento.iniciar sin sesion_id")?.to_string();
        // v1.3: pasos [{indice, fase, texto, min_voz_s}]
        if let Some(arr) = d.get("pasos").filter(|v| !v.is_null()) {
            let arr = arr.as_array().filter(|a| !a.is_empty() && a.len() <= 50).ok_or("enrolamiento.iniciar pasos no es una lista de 1..50")?;
            let mut pasos = Vec::with_capacity(arr.len());
            for (k, p) in arr.iter().enumerate() {
                let indice = p.get("indice").and_then(|v| v.as_u64()).unwrap_or(k as u64 + 1);
                if indice != k as u64 + 1 { return Err(format!("enrolamiento.iniciar paso {} con indice {indice}", k + 1)); }
                let fase = p.get("fase").and_then(|v| v.as_str()).ok_or_else(|| format!("paso {indice} sin fase"))?;
                if !FASES_ENROL.contains(&fase) { return Err(format!("paso {indice} con fase inválida {fase}")); }
                let texto = p.get("texto").and_then(|v| v.as_str()).ok_or_else(|| format!("paso {indice} sin texto"))?;
                if texto.chars().count() > 4000 { return Err(format!("paso {indice} con texto > 4000 caracteres")); }
                let min_voz_s = match p.get("min_voz_s") {
                    None | Some(Value::Null) => min_voz_defecto(fase),
                    Some(v) => v.as_f64().filter(|x| (0.0..=600.0).contains(x)).ok_or_else(|| format!("paso {indice} con min_voz_s inválido"))?,
                };
                pasos.push(PasoEnrol { indice, fase: fase.into(), texto: texto.trim().into(), min_voz_s });
            }
            let total = d.get("total").and_then(|v| v.as_u64()).unwrap_or(pasos.len() as u64);
            if total != pasos.len() as u64 { return Err(format!("enrolamiento.iniciar total {total} != {} pasos", pasos.len())); }
            return Ok(InicioEnrol { sesion_id, total, pasos, version: 2 });
        }
        // v1.1: frases [str]; si faltan, la UI pide «una frase cualquiera» (total pasos sin texto)
        let frases: Vec<String> = d.get("frases").and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.trim().to_string())).collect()).unwrap_or_default();
        let total = d.get("total").and_then(|v| v.as_u64()).filter(|t| (1..=50).contains(t)).unwrap_or(if frases.is_empty() { 5 } else { frases.len() as u64 });
        let pasos = (0..total).map(|k| PasoEnrol { indice: k + 1, fase: "frase".into(), texto: frases.get(k as usize).cloned().unwrap_or_default(),
                                                    min_voz_s: min_voz_defecto("frase") }).collect();
        Ok(InicioEnrol { sesion_id, total, pasos, version: 1 })
    }
}

/// `perfil.estado` normalizado: los campos v1.3 (`far_estimado`, `frr_estimado` en 0..1, `version_enrolamiento` entero,
/// `recomendado_reenrolar` bool) se quedan solo si son válidos (si no → `null`/`false`); el resto pasa igual.
/// Un perfil v1.1 (sin esos campos) sigue valiendo.
pub fn normalizar_perfil(d: &Value) -> Result<Value, String> {
    let mut o = d.as_object().cloned().ok_or("perfil.estado no es un objeto")?;
    for k in ["far_estimado", "frr_estimado"] {
        let ok = o.get(k).and_then(|v| v.as_f64()).filter(|x| (0.0..=1.0).contains(x));
        o.insert(k.into(), ok.map_or(Value::Null, |x| json!(x)));
    }
    let ver = o.get("version_enrolamiento").and_then(|v| v.as_u64());
    o.insert("version_enrolamiento".into(), ver.map_or(Value::Null, |x| json!(x)));
    let reen = o.get("recomendado_reenrolar").and_then(|v| v.as_bool()).unwrap_or(false);
    o.insert("recomendado_reenrolar".into(), json!(reen));
    Ok(Value::Object(o))
}

pub fn parse_linea(l: &str) -> Result<Sobre, String> {
    if l.len() > MAX_LINEA { return Err("línea > 64 KiB".into()); }
    let s: Sobre = serde_json::from_str(l).map_err(|e| e.to_string())?;
    validar(&s)?;
    Ok(s)
}

/// `JARVIS_BUS_SOCK` o `$XDG_RUNTIME_DIR/jarvis/bus-v1.sock`. Sin fallback a /tmp (contrato §2).
pub fn ruta_socket() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("JARVIS_BUS_SOCK") { return Some(p.into()); }
    std::env::var("XDG_RUNTIME_DIR").ok().filter(|r| !r.is_empty()).map(|rt| PathBuf::from(rt).join("jarvis/bus-v1.sock"))
}

pub const ID_HOLA: &str = "ui-hola-1";
/// Primer comando de la conexión (hay que enviarlo antes de 5 s). Envía los tres campos que exige el esquema.
pub fn cmd_hola() -> String {
    json!({"v":1,"tipo":"cmd","nombre":"hola","id":ID_HOLA,
           "datos":{"cliente":"jarvis-ui","version":env!("CARGO_PKG_VERSION"),"v_soportadas":[1],
                    "suscribir":["estado.*","tts.*","turno.*","enrolamiento.*","memoria.*"]}}).to_string()
}

pub fn cmd(nombre: &str, id: &str) -> String { cmd_datos(nombre, id, json!({})) }

pub fn cmd_datos(nombre: &str, id: &str, datos: Value) -> String {
    let datos = if datos.is_object() { datos } else { json!({}) };
    json!({"v":1,"tipo":"cmd","nombre":nombre,"id":id,"datos":datos}).to_string()
}

pub const TIMEOUT_CMD: Duration = Duration::from_secs(5);
type Respuesta = Result<Value, String>;

/// Lado escritor de la conexión al bus, compartido entre el hilo lector (`cliente_bus`) y los comandos
/// de la webview. Casa cada `resp`/`error` con su `cmd` por `ref` == `id`.
/// Los errores se devuelven como `"<codigo>: <mensaje>"` (`desconectado`, `timeout` o un código del bus).
#[derive(Default)]
pub struct Conexion {
    escritor: Mutex<Option<UnixStream>>,
    pendientes: Mutex<HashMap<String, mpsc::Sender<Respuesta>>>,
    contador: AtomicU64,
    listo: AtomicBool,
}
impl Conexion {
    pub fn new() -> Self { Self::default() }
    /// Nueva conexión: guarda el escritor (aún sin `hola` respondido).
    pub fn abrir(&self, escritor: Option<UnixStream>) {
        *self.escritor.lock().unwrap() = escritor;
        self.listo.store(false, Ordering::SeqCst);
    }
    /// El servidor respondió a `hola`: ya se pueden mandar comandos.
    pub fn marcar_listo(&self) { self.listo.store(true, Ordering::SeqCst); }
    pub fn conectado(&self) -> bool { self.listo.load(Ordering::SeqCst) }
    /// Conexión perdida: suelta el escritor y falla todos los comandos en vuelo.
    pub fn cerrar(&self, motivo: &str) {
        *self.escritor.lock().unwrap() = None;
        self.listo.store(false, Ordering::SeqCst);
        for (_, tx) in self.pendientes.lock().unwrap().drain() { let _ = tx.send(Err(format!("desconectado: {motivo}"))); }
    }
    pub fn n_pendientes(&self) -> usize { self.pendientes.lock().unwrap().len() }
    /// Escribe un `cmd` con id único y espera su `resp`/`error` hasta `timeout`.
    pub fn enviar(&self, nombre: &str, datos: Value, timeout: Duration) -> Respuesta {
        if !self.conectado() { return Err("desconectado: Jarvis no está en ejecución".into()); }
        let id = format!("ui-{}", self.contador.fetch_add(1, Ordering::SeqCst) + 1);
        let (tx, rx) = mpsc::channel();
        self.pendientes.lock().unwrap().insert(id.clone(), tx);
        let linea = cmd_datos(nombre, &id, datos) + "\n";
        let escrito = match self.escritor.lock().unwrap().as_mut() {
            Some(w) => w.write_all(linea.as_bytes()).map_err(|e| format!("desconectado: {e}")),
            None => Err("desconectado: Jarvis no está en ejecución".into()),
        };
        if let Err(e) = escrito { self.pendientes.lock().unwrap().remove(&id); return Err(e); }
        match rx.recv_timeout(timeout) {
            Ok(r) => r,
            Err(_) => {
                self.pendientes.lock().unwrap().remove(&id);
                Err(format!("timeout: sin respuesta de Jarvis en {} s", timeout.as_secs_f32()))
            }
        }
    }
    /// Entrega una `resp`/`error` al comando que la espera. `true` si casó con un pendiente.
    pub fn resolver(&self, s: &Sobre) -> bool {
        if s.tipo != "resp" && s.tipo != "error" { return false; }
        let Some(r) = s.ref_.as_deref() else { return false };
        let Some(tx) = self.pendientes.lock().unwrap().remove(r) else { return false };
        let res = if s.tipo == "resp" { Ok(s.datos.clone()) } else {
            let t = |k: &str| s.datos.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
            Err(format!("{}: {}", t("codigo"), t("mensaje")))
        };
        let _ = tx.send(res);
        true
    }
}

/// Lo que la UI debe hacer con cada mensaje de una conexión F1.
#[derive(Debug, Clone, PartialEq)]
pub enum Aviso {
    /// Respuesta a hola. `resync`: la sesión cambió respecto a la conexión anterior (reinicio del servidor).
    Saludo { sesion: String, backend: Option<String>, estado: Value, resync: bool },
    Estado { estado: String, motivo: Option<String>, modo: Option<String> },
    Envelope { turno_id: String, oracion_id: String, sistema: bool, frames: Vec<FrameEnv> },
    /// Salto de seq: se perdieron `perdidos` eventos (cola llena en el servidor).
    Hueco { esperado: u64, recibido: u64, perdidos: u64 },
    Error { nombre: String, codigo: String, mensaje: String },
    Resp { nombre: String, datos: Value },
    Turno(Turno),
    Enrolamiento(Enrolamiento),
    /// v1.2: la memoria/skills cambiaron (la UI vuelve a pedir `memoria.grafo`).
    MemoriaCambio,
}

/// Estado de una conexión F1: seq (por conexión, empieza en 1) y sesión.
#[derive(Debug, Default)]
pub struct SesionF1 { pub sesion: Option<String>, ultimo_seq: u64, pub huecos: u64, pub perdidos: u64, pub saludado: bool }
impl SesionF1 {
    /// Llamar al reconectar: seq vuelve a 1; la sesión se conserva para detectar reinicios.
    pub fn nueva_conexion(&mut self) { self.ultimo_seq = 0; self.saludado = false; }
    pub fn procesar(&mut self, s: &Sobre) -> Vec<Aviso> {
        let mut out = vec![];
        let d = &s.datos;
        let txt = |k: &str| d.get(k).and_then(|v| v.as_str()).map(String::from);
        match s.tipo.as_str() {
            "resp" if s.nombre == "hola" => {
                let ses = txt("sesion").unwrap_or_default();
                let resync = self.sesion.as_deref().is_some_and(|a| a != ses);
                self.sesion = Some(ses.clone());
                self.saludado = true;
                out.push(Aviso::Saludo { sesion: ses, backend: txt("backend"), estado: d.get("estado").cloned().unwrap_or(Value::Null), resync });
            }
            "resp" => out.push(Aviso::Resp { nombre: s.nombre.clone(), datos: d.clone() }),
            "error" => out.push(Aviso::Error { nombre: s.nombre.clone(), codigo: txt("codigo").unwrap_or_default(), mensaje: txt("mensaje").unwrap_or_default() }),
            "evento" => {
                if let Some(q) = s.seq {
                    if self.ultimo_seq != 0 && q > self.ultimo_seq + 1 {
                        let p = q - self.ultimo_seq - 1;
                        self.huecos += 1; self.perdidos += p;
                        out.push(Aviso::Hueco { esperado: self.ultimo_seq + 1, recibido: q, perdidos: p });
                    }
                    self.ultimo_seq = self.ultimo_seq.max(q);
                }
                match s.nombre.as_str() {
                    "estado.cambio" => out.push(Aviso::Estado { estado: txt("estado").unwrap_or_default(), motivo: txt("motivo"), modo: txt("modo") }),
                    "tts.envelope" => {
                        let frames: Vec<FrameEnv> = serde_json::from_value(d.get("frames").cloned().unwrap_or(Value::Null)).unwrap_or_default();
                        let o = txt("oracion_id").unwrap_or_default();
                        out.push(Aviso::Envelope { turno_id: txt("turno_id").unwrap_or_default(), sistema: o == ORACION_SISTEMA, oracion_id: o, frames });
                    }
                    "memoria.cambio" => out.push(Aviso::MemoriaCambio),
                    _ => if let Some(t) = Turno::desde(s) { out.push(Aviso::Turno(t)) }
                         else if let Some(e) = Enrolamiento::desde(s) { out.push(Aviso::Enrolamiento(e)) },
                }
            }
            _ => {}
        }
        out
    }
}

/// Bucle cliente: conecta, envía `hola`, lee JSONL y entrega (sobre, t_recv_mono_ns). Backoff 250 ms → 5 s.
/// Por conexión: `hola` inmediato; detecta saltos de seq y cambio de sesión (los registra en `log`).
/// `con` comparte el escritor con los comandos de la webview; las `resp`/`error` que casan con un comando
/// pendiente se entregan ahí y no se reenvían. `on_con(bool)` avisa de cambios de conexión (tras `hola`).
pub fn cliente_bus<F: FnMut(Sobre, u64)>(ruta: PathBuf, con: Arc<Conexion>, mut on: F,
                                         mut on_con: impl FnMut(bool), mut log: impl FnMut(String)) -> ! {
    let mut espera = Duration::from_millis(250);
    let mut ses = SesionF1::default();
    let mut avisado: Option<bool> = None;
    let mut avisar = |c: bool, on_con: &mut dyn FnMut(bool)| if avisado != Some(c) { avisado = Some(c); on_con(c) };
    loop {
        ses.nueva_conexion();
        match UnixStream::connect(&ruta) {
            Ok(mut st) => {
                espera = Duration::from_millis(250);
                log(format!("conectado a {}", ruta.display()));
                let _ = st.write_all((cmd_hola() + "\n").as_bytes());
                con.abrir(st.try_clone().ok());
                for linea in BufReader::new(st).lines() {
                    let Ok(l) = linea else { break };
                    let t = mono_ns();
                    match parse_linea(&l) {
                        Ok(s) => {
                            for a in ses.procesar(&s) {
                                match a {
                                    Aviso::Hueco { esperado, recibido, perdidos } => log(format!("hueco seq: esperaba {esperado}, llegó {recibido} ({perdidos} perdidos)")),
                                    Aviso::Saludo { sesion, resync, .. } => {
                                        if resync { log(format!("sesión nueva {sesion}: re-sincronizar")); }
                                        con.marcar_listo();
                                        avisar(true, &mut on_con);
                                    }
                                    Aviso::Error { nombre, codigo, mensaje } => log(format!("error {nombre}: {codigo} {mensaje}")),
                                    _ => {}
                                }
                            }
                            if con.resolver(&s) { continue; }
                            on(s, t)
                        }
                        Err(e) => log(format!("descartado: {e}")),
                    }
                }
                con.cerrar("se cerró la conexión con Jarvis");
                log("desconectado".into());
                avisar(false, &mut on_con);
            }
            Err(e) => { log(format!("sin bus ({e}); reintento en {:?}", espera)); avisar(false, &mut on_con); }
        }
        std::thread::sleep(espera);
        espera = (espera * 2).min(Duration::from_secs(5));
    }
}

/// Simulador de conversación (JARVIS_UI_SIM=1): una conversación de ejemplo al arrancar y, después,
/// responde a `texto.enviar`, `escucha.ptt` y `turno.cancelar` como lo haría el backend (contrato app-v1).
/// v1.1: `perfil.*` y `enrolamiento.*` (arranca sin perfil; la 3.ª frase falla una vez con `sin_voz`) y, con el
/// perfil activo, los turnos de voz alternan verificado / rechazado (`turno.hablante`, `turno.fin` rechazado).
/// Mientras «habla» emite tts.envelope a 50 Hz (1 frame por mensaje, t_mono_ns = ahora) con un pulso
/// escalón rms=1.0 en los primeros 60 ms de cada segundo par (marcador de latencia).
pub struct Sim { seq: u64, t0: u64, n: u64, estado: String, grabando: bool, turno: Option<String>, n_ptt: u64,
                 cola: VecDeque<(u64, &'static str, Value)>, ciclico: bool, ultimo: u64, perfil: PerfilSim,
                 /// v1.2: grafo de memoria de ejemplo (nodos, aristas); crece con «recuerda que…»
                 grafo: (Vec<Value>, Vec<Value>) }

/// Grafo de memoria de ejemplo del simulador (v1.2): «yo» + datos, skills, una sesión y un proyecto.
pub fn grafo_ejemplo() -> (Vec<Value>, Vec<Value>) {
    let n = |id: &str, tipo: &str, et: &str, det: &str| json!({"id":id,"tipo":tipo,"etiqueta":et,"detalle":det});
    let nodos = vec![
        json!({"id":"yo","tipo":"yo","etiqueta":"Jeampier"}),
        n("dato-1", "dato", "Vive en Lima", "Jeampier vive en Lima (Perú)."),
        n("dato-2", "dato", "Café bien cargado", "Por las mañanas toma el café bien cargado."),
        n("dato-3", "dato", "Trabaja en AybarCorp", "Trabaja en AybarCorp, en el área de tecnología."),
        n("skill-1", "skill", "resumen-diario", "Resume la agenda y los pendientes del día."),
        n("skill-2", "skill", "busqueda-web", "Busca en la web y cita las fuentes."),
        n("ses-1", "sesion", "Plan de la app Jarvis", "Sesión del 10 de octubre: diseño de la app de escritorio."),
        n("proy-1", "proyecto", "Jarvis", "Asistente de voz personal (backend Python + app Tauri)."),
    ];
    let a = |de: &str, a: &str, t: &str| json!({"de":de,"a":a,"tipo":t});
    let aristas = vec![a("yo", "dato-1", "sabe"), a("yo", "dato-2", "sabe"), a("yo", "dato-3", "sabe"), a("yo", "skill-1", "usa"),
                       a("yo", "skill-2", "usa"), a("yo", "proy-1", "trabaja_en"), a("ses-1", "proy-1", "sobre"), a("dato-3", "proy-1", "relacionado")];
    (nodos, aristas)
}

/// Respuesta de ejemplo con un bloque de código (simulador y bus falso).
pub const RESPUESTA_CODIGO: &str = "Aquí tienes una función en **Python** que cuenta las palabras de un texto:\n\n```python\nfrom collections import Counter\n\ndef contar_palabras(texto: str) -> dict[str, int]:\n    \"\"\"Devuelve cuántas veces aparece cada palabra (sin distinguir mayúsculas).\"\"\"\n    palabras = [p.strip('.,;:¡!¿?\"()').lower() for p in texto.split()]\n    return dict(Counter(p for p in palabras if p))\n\nprint(contar_palabras(\"Hola Jarvis, hola mundo\"))  # {'hola': 2, 'jarvis': 1, 'mundo': 1}\n```\n\nNotas:\n- `Counter` hace el conteo en una sola pasada.\n- Si quieres ignorar *stopwords*, filtra la lista antes de contar.";
/// Perfil de voz simulado (v1.1).
#[derive(Default)]
struct PerfilSim { existe: bool, activo: bool, umbral: Option<f64>, n_voz: u64, n_ses: u64,
                   enrol: Option<(String, u64)>, fallo3: bool, fallo7: bool }
/// Párrafos de lectura del enrolamiento v2 del simulador y del bus falso (~25–30 s cada uno).
pub const PARRAFOS_ENROL: [&str; 2] = [
    "Esta mañana salí temprano de casa porque tenía una reunión en San Isidro. Pasé por la panadería de la esquina, compré unos panes con chicharrón y un jugo de papaya, y tomé un taxi por la Vía Expresa. El chofer me contó que su hija acababa de ingresar a la universidad y que estaba feliz, aunque algo preocupado por las pensiones. Llegué justo a tiempo, con el celular casi sin batería.",
    "Para el fin de semana quiero organizar un almuerzo con la familia en Chorrillos. La idea es preparar un cebiche de pescado fresco, un arroz con mariscos y, de postre, una mazamorra morada con arroz con leche. Hay que avisarle a mi hermano con tiempo, porque siempre llega tarde, y buscar una mesa grande por si viene la tía Rosa con los chicos. Después podríamos caminar por el malecón al atardecer.",
];
/// Consigna de la fase de habla libre (contrato app-v1 §v1.3).
pub const CONSIGNA_LIBRE: &str = "Cuéntame qué hiciste hoy o en qué estás trabajando.";
/// Los 8 pasos del enrolamiento v2 (`resp.datos.pasos` de `enrolamiento.iniciar`) que usa el simulador.
pub fn pasos_enrol_v2() -> Vec<Value> {
    let mut v: Vec<Value> = FRASES_ENROL.iter().map(|f| json!({"fase":"frase","texto":f,"min_voz_s":1.0})).collect();
    v.extend(PARRAFOS_ENROL.iter().map(|p| json!({"fase":"parrafo","texto":p,"min_voz_s":15.0})));
    v.push(json!({"fase":"libre","texto":CONSIGNA_LIBRE,"min_voz_s":15.0}));
    for (k, p) in v.iter_mut().enumerate() { p["indice"] = json!(k + 1); }
    v
}
/// Frases de enrolamiento del simulador (el backend manda las suyas en `enrolamiento.iniciar`).
pub const FRASES_ENROL: [&str; 5] = ["Jarvis, ¿qué tengo pendiente para hoy?", "Pon una alarma a las siete y media de la mañana.",
    "Recuérdame llamar a mamá cuando salga del trabajo.", "¿Cuánto tardo en llegar a la oficina con este tráfico?",
    "Apaga las luces del salón y baja un poco la música."];
const MS: u64 = 1_000_000;
impl Sim {
    pub fn new() -> Self {
        let mut s = Self { seq: 0, t0: mono_ns(), n: 0, estado: "inactivo".into(), grabando: false, turno: None, n_ptt: 0,
                           cola: VecDeque::new(), ciclico: false, ultimo: 0, perfil: PerfilSim::default(), grafo: grafo_ejemplo() };
        let t = s.t0 + 1500 * MS;
        s.demo(t);
        s
    }
    /// Variante para medir (sim-bus, JARVIS_UI_SIM=ciclo): repite el turno de ejemplo cada vez que queda inactivo 2 s.
    pub fn ciclico() -> Self { let mut s = Self::new(); s.ciclico = true; s }
    /// Conversación de ejemplo: un turno por voz.
    fn demo(&mut self, mut t: u64) {
        let s = self;
        let id = s.nuevo_turno();
        s.prog(t, "turno.inicio", json!({"turno_id":id,"activacion":"ptt"}));
        s.prog(t, "estado.cambio", json!({"estado":"escuchando","modo":"ptt","motivo":"grabando"}));
        t += 1800 * MS;
        s.prog(t, "turno.transcripcion", json!({"turno_id":id,"texto":"Jarvis, ¿qué tengo pendiente para hoy?","stt_s":0.38}));
        s.prog(t, "turno.intencion", json!({"turno_id":id,"via":"conversar"}));
        s.respuesta(t, &id, &["Tienes dos cosas pendientes para hoy.", "A las once, la revisión del prototipo de la interfaz.",
                               "Y por la tarde, terminar el contrato del bus de la app."], None);
    }
    fn prog(&mut self, t: u64, nombre: &'static str, datos: Value) { self.cola.push_back((t, nombre, datos)); }
    fn sobre(&mut self, nombre: &str, datos: Value) -> Value {
        self.seq += 1;
        let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64();
        json!({"v":1,"tipo":"evento","nombre":nombre,"ts":ts,"seq":self.seq,"datos":datos})
    }
    /// Programa pensando → hablando (una oración cada ~1,4 s) → fin ok → inactivo, a partir de `t`.
    /// `completo`: texto de `turno.respuesta` (si falta, las oraciones unidas).
    fn respuesta(&mut self, t: u64, id: &str, oraciones: &[&str], completo: Option<&str>) {
        self.prog(t, "estado.cambio", json!({"estado":"pensando","modo":"ptt","motivo":"sim"}));
        self.hablar(t + 900 * MS, id, oraciones, completo);
    }
    fn hablar(&mut self, mut t: u64, id: &str, oraciones: &[&str], completo: Option<&str>) {
        self.prog(t, "estado.cambio", json!({"estado":"hablando","modo":"ptt","motivo":"sim"}));
        for (i, o) in oraciones.iter().enumerate() {
            self.prog(t, "turno.oracion", json!({"turno_id":id,"idx":i,"texto":o}));
            t += (600 + 28 * o.chars().count() as u64) * MS;
        }
        let hablado = oraciones.join(" ");
        self.prog(t, "turno.respuesta", json!({"turno_id":id,"texto_completo":completo.unwrap_or(&hablado),"hablado":hablado}));
        self.prog(t, "turno.fin", json!({"turno_id":id,"resultado":"ok"}));
        self.prog(t, "estado.cambio", json!({"estado":"inactivo","modo":"ptt","motivo":"sim"}));
    }
    /// Router simulado (v1.2) para `texto.enviar`: «recuerda que…» → recordar (añade un nodo y emite
    /// `memoria.cambio`), «busca…»/«web» → buscar_web (progreso del agente ~3 s), «código» → respuesta con un
    /// bloque de código, resto → conversar (eco).
    fn router(&mut self, ahora: u64, id: &str, texto: &str) {
        let low = texto.to_lowercase();
        let t = ahora + 150 * MS;
        let intencion = |via: &str| json!({"turno_id":id,"via":via});
        let agente = |fase: &str, h: Option<&str>, d: Option<&str>| {
            let mut v = json!({"turno_id":id,"fase":fase});
            if let Some(h) = h { v["herramienta"] = json!(h); }
            if let Some(d) = d { v["detalle"] = json!(d); }
            v
        };
        if let Some(dato) = low.strip_prefix("recuerda que").map(|_| texto[texto.char_indices().nth(12).map(|x| x.0).unwrap_or(0)..].trim().trim_end_matches('.').to_string()) {
            self.prog(t, "estado.cambio", json!({"estado":"pensando","modo":"ptt","motivo":"sim"}));
            self.prog(t, "turno.intencion", intencion("recordar"));
            self.prog(t + 200 * MS, "turno.agente", agente("inicio", None, None));
            self.prog(t + 500 * MS, "turno.agente", agente("herramienta", Some("memory"), Some("guardando un dato")));
            let k = self.grafo.0.len();
            let nid = format!("dato-sim-{k}");
            let et: String = dato.chars().take(40).collect();
            self.grafo.0.push(json!({"id":nid,"tipo":"dato","etiqueta":et,"detalle":dato}));
            self.grafo.1.push(json!({"de":"yo","a":nid,"tipo":"sabe"}));
            self.prog(t + 1200 * MS, "memoria.cambio", json!({}));
            self.prog(t + 1200 * MS, "turno.agente", agente("fin", None, None));
            self.hablar(t + 1300 * MS, id, &["Listo, lo recordaré."], None);
        } else if low.contains("busca") || low.contains("web") {
            self.prog(t, "estado.cambio", json!({"estado":"pensando","modo":"ptt","motivo":"sim"}));
            self.prog(t, "turno.intencion", intencion("buscar_web"));
            self.prog(t + 200 * MS, "turno.agente", agente("inicio", None, None));
            self.prog(t + 600 * MS, "turno.agente", agente("herramienta", Some("web"), Some("buscando en la web")));
            self.prog(t + 2000 * MS, "turno.agente", agente("herramienta", Some("web"), Some("leyendo 3 resultados")));
            self.prog(t + 3200 * MS, "turno.agente", agente("fin", None, None));
            self.hablar(t + 3300 * MS, id, &["Encontré tres resultados relevantes.", "Te dejo el resumen en pantalla."],
                Some("Encontré esto:\n\n1. **Resultado uno** — resumen breve de la primera fuente.\n2. **Resultado dos** — otra fuente con datos complementarios.\n3. **Resultado tres** — una opinión distinta.\n\n_Modo simulado: no se consultó la web de verdad._"));
        } else if low.contains("código") || low.contains("codigo") || low.contains("script") {
            self.prog(t, "turno.intencion", intencion("conversar"));
            self.respuesta(t, id, &["Te escribí una función en Python que cuenta palabras.", "La tienes completa en pantalla."], Some(RESPUESTA_CODIGO));
        } else {
            let n = texto.chars().count();
            let eco = format!("Recibido: «{}».", if n > 80 { format!("{}…", texto.chars().take(80).collect::<String>()) } else { texto.to_string() });
            self.prog(t, "turno.intencion", intencion("conversar"));
            self.respuesta(t, id, &[&eco, "Estoy en modo simulado, así que solo repito lo que escribes.",
                                     "Con el backend en marcha te responderé de verdad."], None);
        }
    }
    fn ocupado(&self) -> bool { !self.cola.is_empty() || (self.estado != "inactivo" && !self.grabando) }
    fn nuevo_turno(&mut self) -> String { self.n += 1; let id = format!("t-{}", self.n); self.turno = Some(id.clone()); id }
    /// Comandos de la webview en modo simulado. Errores como `"<codigo>: <mensaje>"`.
    pub fn cmd(&mut self, nombre: &str, datos: &Value) -> Result<Value, String> {
        let ahora = mono_ns();
        match nombre {
            "ping" => Ok(json!({})),
            "estado.get" => Ok(json!({"estado": self.estado, "modo": "ptt"})),
            "texto.enviar" => {
                let texto = datos.get("texto").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                let n = texto.chars().count();
                if n == 0 || n > 2000 { return Err("invalido: el texto debe tener entre 1 y 2000 caracteres".into()); }
                if self.ocupado() || self.grabando { return Err("ocupado: hay un turno en curso".into()); }
                let id = self.nuevo_turno();
                self.prog(ahora, "turno.inicio", json!({"turno_id":id,"activacion":"texto"}));
                self.prog(ahora, "turno.transcripcion", json!({"turno_id":id,"texto":texto,"stt_s":0}));
                self.router(ahora, &id, &texto);
                Ok(json!({"turno_id": id}))
            }
            "memoria.grafo" => {
                let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64();
                Ok(json!({"nodos": self.grafo.0, "aristas": self.grafo.1, "actualizado": ts}))
            }
            "perfil.estado" => {
                let p = &self.perfil;
                let (far, frr, ver) = if p.existe { (json!(0.004), json!(0.031), json!(2)) } else { (Value::Null, Value::Null, Value::Null) };
                Ok(json!({"existe": p.existe, "activo": p.activo, "frases": if p.existe { 8 } else { 0 }, "umbral": p.umbral, "modelo_ok": true,
                          "far_estimado": far, "frr_estimado": frr, "version_enrolamiento": ver, "recomendado_reenrolar": false}))
            }
            "perfil.activar" => {
                let activo = datos.get("activo").and_then(|v| v.as_bool()).ok_or("invalido: falta activo (bool)")?;
                if !self.perfil.existe { return Err("invalido: no hay perfil de voz".into()); }
                self.perfil.activo = activo;
                Ok(json!({"activo": activo}))
            }
            "perfil.borrar" => {
                let borrado = self.perfil.existe;
                self.perfil = PerfilSim { n_ses: self.perfil.n_ses, ..Default::default() };
                Ok(json!({"borrado": borrado}))
            }
            "enrolamiento.iniciar" => {
                if self.ocupado() || self.grabando { return Err("ocupado: hay un turno en curso".into()); }
                self.perfil.n_ses += 1;
                let ses = format!("enr-{}", self.perfil.n_ses);
                self.perfil.enrol = Some((ses.clone(), 1));
                self.perfil.fallo3 = false;
                self.perfil.fallo7 = false;
                Ok(json!({"sesion_id": ses, "total": 8, "pasos": pasos_enrol_v2()}))
            }
            "enrolamiento.cancelar" => {
                if self.perfil.enrol.take().is_some() && self.grabando {
                    self.grabando = false;
                    self.prog(ahora, "estado.cambio", json!({"estado":"inactivo","modo":"ptt","motivo":"cancelado"}));
                }
                Ok(json!({}))
            }
            "escucha.ptt" if self.perfil.enrol.is_some() => {
                let (ses, i) = self.perfil.enrol.clone().unwrap();
                if !self.grabando {
                    if self.ocupado() { return Err("ocupado: Jarvis está pensando o hablando".into()); }
                    self.grabando = true;
                    self.prog(ahora, "estado.cambio", json!({"estado":"escuchando","modo":"ptt","motivo":"grabando"}));
                    return Ok(json!({"grabando": true}));
                }
                self.grabando = false;
                let fase = if i <= 5 { "frase" } else if i <= 7 { "parrafo" } else { "libre" };
                let t = ahora + if fase == "frase" { 450 } else { 900 } * MS;
                if i == 3 && !self.perfil.fallo3 {
                    self.perfil.fallo3 = true;
                    self.prog(t, "enrolamiento.frase", json!({"sesion_id":ses,"indice":i,"total":8,"fase":fase,"ok":false,"calidad":0.12,"motivo":"sin_voz","segmentos":0}));
                } else if i == 7 && !self.perfil.fallo7 {
                    self.perfil.fallo7 = true;
                    self.prog(t, "enrolamiento.frase", json!({"sesion_id":ses,"indice":i,"total":8,"fase":fase,"ok":false,"calidad":0.41,"motivo":"muy_corta","segmentos":5}));
                } else {
                    let seg = match fase { "frase" => 1, "parrafo" => 15 + i, _ => 19 };
                    self.prog(t, "enrolamiento.frase", json!({"sesion_id":ses,"indice":i,"total":8,"fase":fase,"ok":true,"calidad":0.74 + 0.02 * i as f64,"segmentos":seg}));
                    if i >= 8 {
                        self.perfil = PerfilSim { existe: true, activo: true, umbral: Some(0.52), n_ses: self.perfil.n_ses, ..Default::default() };
                        self.prog(t, "enrolamiento.fin", json!({"sesion_id":ses,"ok":true,"umbral":0.52,"far_estimado":0.004,"frr_estimado":0.031,"impostores":99}));
                    } else { self.perfil.enrol = Some((ses, i + 1)); }
                }
                self.prog(t, "estado.cambio", json!({"estado":"inactivo","modo":"ptt","motivo":"sim"}));
                Ok(json!({"grabando": false}))
            }
            "escucha.ptt" => {
                if self.grabando {
                    self.grabando = false;
                    self.n_ptt += 1;
                    let id = self.turno.clone().unwrap_or_else(|| self.nuevo_turno());
                    if self.n_ptt % 3 == 0 {
                        self.prog(ahora + 400 * MS, "turno.fin", json!({"turno_id":id,"resultado":"vacio","motivo":"sin_voz"}));
                        self.prog(ahora + 400 * MS, "estado.cambio", json!({"estado":"inactivo","modo":"ptt","motivo":"sim"}));
                    } else if self.perfil.activo && { self.perfil.n_voz += 1; self.perfil.n_voz % 2 == 0 } {
                        let t = ahora + 350 * MS;
                        self.prog(t, "turno.hablante", json!({"turno_id":id,"verificado":false,"similitud":0.24,"umbral":self.perfil.umbral,"confianza":0.01}));
                        self.prog(t, "turno.fin", json!({"turno_id":id,"resultado":"rechazado","motivo":"voz_no_reconocida"}));
                        self.prog(t, "estado.cambio", json!({"estado":"inactivo","modo":"ptt","motivo":"sim"}));
                    } else {
                        if self.perfil.activo {
                            self.prog(ahora + 300 * MS, "turno.hablante", json!({"turno_id":id,"verificado":true,"similitud":0.81,"umbral":self.perfil.umbral,"confianza":0.993}));
                        }
                        self.prog(ahora + 350 * MS, "turno.transcripcion", json!({"turno_id":id,"texto":"¿Qué hora es?","stt_s":0.35}));
                        self.prog(ahora + 350 * MS, "turno.intencion", json!({"turno_id":id,"via":"conversar"}));
                        self.respuesta(ahora + 350 * MS, &id, &["Son las diez y cuarto de la mañana.", "Esto es una respuesta simulada."], None);
                    }
                    Ok(json!({"grabando": false}))
                } else {
                    if self.ocupado() { return Err("ocupado: Jarvis está pensando o hablando".into()); }
                    self.grabando = true;
                    let id = self.nuevo_turno();
                    self.prog(ahora, "turno.inicio", json!({"turno_id":id,"activacion":"ptt"}));
                    self.prog(ahora, "estado.cambio", json!({"estado":"escuchando","modo":"ptt","motivo":"grabando"}));
                    Ok(json!({"grabando": true}))
                }
            }
            "turno.cancelar" => {
                let activo = self.ocupado() || self.grabando;
                if activo {
                    self.cola.clear(); self.grabando = false;
                    if let Some(id) = self.turno.clone() { self.prog(ahora, "turno.fin", json!({"turno_id":id,"resultado":"cancelado"})); }
                    self.prog(ahora, "estado.cambio", json!({"estado":"inactivo","modo":"ptt","motivo":"cancelado"}));
                }
                Ok(json!({"cancelado": activo}))
            }
            _ => Err("desconocido: comando no disponible en el simulador".into()),
        }
    }
    /// Llamar cada 20 ms. Devuelve los mensajes a emitir.
    pub fn tick(&mut self) -> Vec<Value> {
        let ahora = mono_ns();
        let t = (ahora - self.t0) as f64 / 1e9;
        let mut out = vec![];
        while self.cola.front().is_some_and(|(tt, _, _)| *tt <= ahora) {
            let (_, nombre, datos) = self.cola.pop_front().unwrap();
            if nombre == "estado.cambio" { self.estado = datos["estado"].as_str().unwrap_or("inactivo").to_string(); }
            out.push(self.sobre(nombre, datos));
            self.ultimo = ahora;
        }
        if self.ciclico && self.cola.is_empty() && !self.grabando && self.estado == "inactivo" && ahora - self.ultimo > 2000 * MS {
            self.demo(ahora);
        }
        if self.estado == "hablando" {
            let pulso = (t as u64) % 2 == 0 && t.fract() < 0.06;
            let rms = if pulso { 1.0 } else { (0.25 + 0.2 * (t * 7.0).sin() * (t * 2.3).sin()).clamp(0.0, 1.0) };
            let b = [ (0.5 + 0.4 * (t * 3.0).sin()).abs().min(1.0), (0.3 + 0.3 * (t * 5.0).cos()).abs().min(1.0), (0.1 + 0.1 * (t * 11.0).sin()).abs().min(1.0) ];
            let id = self.turno.clone().unwrap_or_else(|| "t-0".into());
            out.push(self.sobre("tts.envelope", json!({"turno_id":id,"oracion_id":format!("{id}.o0"),
                "hz":50,"latencia_salida_ns":0,"frames":[{"t_mono_ns":ahora,"rms":rms,"bandas":b}],"sim_pulso":pulso})));
        }
        out
    }
}
impl Default for Sim { fn default() -> Self { Self::new() } }

#[cfg(test)]
mod tests {
    use super::*;
    fn dir() -> PathBuf {
        std::env::var("BUS_FIXTURES").map(PathBuf::from).unwrap_or_else(|_|
            PathBuf::from(std::env::var("HOME").unwrap()).join("jarvis-personal/wt-backend/jarvis/ipc/schema/fixtures"))
    }
    #[test]
    fn fixtures_validos_parsean() {
        for e in std::fs::read_dir(dir().join("validos")).unwrap() {
            let p = e.unwrap().path();
            let txt = std::fs::read_to_string(&p).unwrap();
            let v: Value = serde_json::from_str(&txt).unwrap();
            parse_linea(&v.to_string()).unwrap_or_else(|e| panic!("{}: {e}", p.display()));
        }
    }
    #[test]
    fn invalidos_que_la_ui_debe_rechazar() {
        for f in ["cmd_sin_id.json","envelope_rms_fuera.json","error_sin_ref.json","estado_invalido.json"] {
            let txt = std::fs::read_to_string(dir().join("invalidos").join(f)).unwrap();
            let v: Value = serde_json::from_str(&txt).unwrap();
            assert!(parse_linea(&v.to_string()).is_err(), "{f} debió rechazarse");
        }
    }
    #[test]
    fn sim_modulos_valido() {
        let mut s = SimModulos::new();
        for _ in 0..10 { for m in s.tick() { parse_linea(&m.to_string()).unwrap(); } }
    }
    fn ev(nombre: &str, datos: Value) -> String { json!({"v":1,"tipo":"evento","nombre":nombre,"seq":1,"datos":datos}).to_string() }
    #[test]
    fn turno_eventos_parsean() {
        let casos = [
            (ev("turno.inicio", json!({"turno_id":"t-1","activacion":"texto"})), Turno::Inicio { turno_id: "t-1".into(), activacion: "texto".into() }),
            (ev("turno.transcripcion", json!({"turno_id":"t-1","texto":"hola","stt_s":0})), Turno::Transcripcion { turno_id: "t-1".into(), texto: "hola".into() }),
            (ev("turno.oracion", json!({"turno_id":"t-1","idx":2,"texto":"Hecho."})), Turno::Oracion { turno_id: "t-1".into(), idx: 2, texto: "Hecho.".into() }),
            (ev("turno.fin", json!({"turno_id":"t-1","resultado":"vacio","motivo":"sin_voz"})), Turno::Fin { turno_id: "t-1".into(), resultado: "vacio".into(), motivo: Some("sin_voz".into()) }),
            (ev("turno.fin", json!({"turno_id":"t-1","resultado":"ok"})), Turno::Fin { turno_id: "t-1".into(), resultado: "ok".into(), motivo: None }),
        ];
        let mut ses = SesionF1::default();
        for (l, esperado) in casos {
            let s = parse_linea(&l).unwrap_or_else(|e| panic!("{l}: {e}"));
            assert_eq!(Turno::desde(&s), Some(esperado.clone()));
            assert!(ses.procesar(&s).contains(&Aviso::Turno(esperado)));
        }
        // los fixtures del backend también
        for f in ["evento.turno.inicio.json", "evento.turno.transcripcion.json", "evento.turno.oracion.json", "evento.turno.fin.json"] {
            let Ok(txt) = std::fs::read_to_string(dir().join("validos").join(f)) else { continue };
            let v: Value = serde_json::from_str(&txt).unwrap();
            let s = parse_linea(&v.to_string()).unwrap();
            assert!(Turno::desde(&s).is_some(), "{f}");
        }
    }
    #[test]
    fn turno_eventos_invalidos() {
        for l in [ev("turno.oracion", json!({"turno_id":"t-1","texto":"x"})),            // sin idx
                  ev("turno.oracion", json!({"turno_id":"t-1","idx":-1,"texto":"x"})),   // idx negativo
                  ev("turno.transcripcion", json!({"turno_id":"t-1"})),                  // sin texto
                  ev("turno.fin", json!({"turno_id":"t-1","resultado":"raro"})),         // resultado fuera del enum
                  ev("turno.inicio", json!({"activacion":"ptt"}))] {                     // sin turno_id
            assert!(parse_linea(&l).is_err(), "{l} debió rechazarse");
        }
        // otros turno.* siguen pasando sin validación estricta
        assert!(parse_linea(&ev("turno.parcial", json!({"turno_id":"t-1","texto":"ho"}))).is_ok());
    }
    #[test]
    fn hola_suscribe_turno() {
        let v: Value = serde_json::from_str(&cmd_hola()).unwrap();
        let subs = v["datos"]["suscribir"].as_array().unwrap();
        assert!(subs.iter().any(|x| x == "turno.*"));
        assert!(subs.iter().any(|x| x == "enrolamiento.*"));
    }
    #[test]
    fn voz_eventos_parsean() {
        let mut ses = SesionF1::default();
        // turno.hablante
        let s = parse_linea(&ev("turno.hablante", json!({"turno_id":"t-4","verificado":true,"similitud":0.81,"umbral":0.55}))).unwrap();
        let h = Turno::Hablante { turno_id: "t-4".into(), verificado: true, similitud: 0.81, umbral: 0.55, confianza: None };
        assert_eq!(Turno::desde(&s), Some(h.clone()));
        assert!(ses.procesar(&s).contains(&Aviso::Turno(h)));
        let s = parse_linea(&ev("turno.hablante", json!({"turno_id":"t-5","verificado":false,"similitud":-0.02,"umbral":0.55}))).unwrap();
        assert!(matches!(Turno::desde(&s), Some(Turno::Hablante { verificado: false, .. })));
        // v1.3: confianza calibrada
        let s = parse_linea(&ev("turno.hablante", json!({"turno_id":"t-6","verificado":true,"similitud":0.71,"umbral":0.52,"confianza":0.994}))).unwrap();
        assert!(matches!(Turno::desde(&s), Some(Turno::Hablante { confianza: Some(c), .. }) if (c - 0.994).abs() < 1e-9));
        // turno.fin rechazado
        let s = parse_linea(&ev("turno.fin", json!({"turno_id":"t-5","resultado":"rechazado","motivo":"voz_no_reconocida"}))).unwrap();
        assert_eq!(Turno::desde(&s), Some(Turno::Fin { turno_id: "t-5".into(), resultado: "rechazado".into(), motivo: Some("voz_no_reconocida".into()) }));
        // enrolamiento.frase: aceptada (sin motivo o con motivo null) y repetida
        let casos = [
            (json!({"sesion_id":"e1","indice":1,"total":5,"ok":true,"calidad":0.82}),
             Enrolamiento::Frase { sesion_id: "e1".into(), indice: 1, total: 5, ok: true, calidad: 0.82, motivo: None, fase: None, segmentos: None }),
            (json!({"sesion_id":"e1","indice":2,"total":5,"ok":true,"calidad":1,"motivo":null}),
             Enrolamiento::Frase { sesion_id: "e1".into(), indice: 2, total: 5, ok: true, calidad: 1.0, motivo: None, fase: None, segmentos: None }),
            (json!({"sesion_id":"e1","indice":3,"total":5,"ok":false,"calidad":0.1,"motivo":"inconsistente"}),
             Enrolamiento::Frase { sesion_id: "e1".into(), indice: 3, total: 5, ok: false, calidad: 0.1, motivo: Some("inconsistente".into()), fase: None, segmentos: None }),
            // v1.3: fase y segmentos; un motivo nuevo del backend no tumba el evento
            (json!({"sesion_id":"e2","indice":6,"total":8,"fase":"parrafo","ok":true,"calidad":0.8,"segmentos":17}),
             Enrolamiento::Frase { sesion_id: "e2".into(), indice: 6, total: 8, ok: true, calidad: 0.8, motivo: None, fase: Some("parrafo".into()), segmentos: Some(17) }),
            (json!({"sesion_id":"e2","indice":8,"total":8,"fase":"libre","ok":false,"calidad":0.3,"motivo":"poca_voz","segmentos":4}),
             Enrolamiento::Frase { sesion_id: "e2".into(), indice: 8, total: 8, ok: false, calidad: 0.3, motivo: Some("poca_voz".into()), fase: Some("libre".into()), segmentos: Some(4) }),
        ];
        for (d, esperado) in casos {
            let s = parse_linea(&ev("enrolamiento.frase", d)).unwrap();
            assert_eq!(Enrolamiento::desde(&s), Some(esperado.clone()));
            assert!(ses.procesar(&s).contains(&Aviso::Enrolamiento(esperado)));
        }
        for m in MOTIVOS_FRASE {
            parse_linea(&ev("enrolamiento.frase", json!({"sesion_id":"e1","indice":5,"total":5,"ok":false,"calidad":0,"motivo":m}))).unwrap();
        }
        // enrolamiento.fin
        let s = parse_linea(&ev("enrolamiento.fin", json!({"sesion_id":"e1","ok":true,"umbral":0.62}))).unwrap();
        assert_eq!(Enrolamiento::desde(&s), Some(Enrolamiento::Fin { sesion_id: "e1".into(), ok: true, umbral: Some(0.62), calibracion: None }));
        let s = parse_linea(&ev("enrolamiento.fin", json!({"sesion_id":"e1","ok":false}))).unwrap();
        assert_eq!(Enrolamiento::desde(&s), Some(Enrolamiento::Fin { sesion_id: "e1".into(), ok: false, umbral: None, calibracion: None }));
        // v1.3: calibración → seguridad (1 − FAR)·100
        let s = parse_linea(&ev("enrolamiento.fin", json!({"sesion_id":"e2","ok":true,"umbral":0.52,"far_estimado":0.004,"frr_estimado":0.031,"impostores":99}))).unwrap();
        let Some(Enrolamiento::Fin { calibracion: Some(c), .. }) = Enrolamiento::desde(&s) else { panic!("sin calibración") };
        assert_eq!((c.far_estimado, c.frr_estimado, c.impostores), (0.004, 0.031, Some(99)));
        assert!((c.seguridad_pct() - 99.6).abs() < 1e-9);
    }
    #[test]
    fn voz_eventos_invalidos() {
        let f = |d: Value| ev("enrolamiento.frase", d);
        for l in [f(json!({"indice":1,"total":5,"ok":true,"calidad":0.8})),                              // sin sesion_id
                  f(json!({"sesion_id":"e","indice":0,"total":5,"ok":true,"calidad":0.8})),               // indice 0
                  f(json!({"sesion_id":"e","indice":6,"total":5,"ok":true,"calidad":0.8})),               // indice > total
                  f(json!({"sesion_id":"e","indice":1,"total":5,"ok":"si","calidad":0.8})),               // ok no booleano
                  f(json!({"sesion_id":"e","indice":1,"total":5,"ok":true,"calidad":1.5})),               // calidad > 1
                  f(json!({"sesion_id":"e","indice":1,"total":5,"ok":true})),                             // sin calidad
                  f(json!({"sesion_id":"e","indice":1,"total":5,"ok":false,"calidad":0.2,"motivo":7})),    // motivo no texto
                  f(json!({"sesion_id":"e","indice":1,"total":8,"fase":"canto","ok":true,"calidad":0.8})), // fase fuera del enum
                  f(json!({"sesion_id":"e","indice":6,"total":8,"fase":"parrafo","ok":true,"calidad":0.8,"segmentos":-3})),
                  ev("enrolamiento.fin", json!({"sesion_id":"e","ok":true,"umbral":0.5,"far_estimado":1.5})),
                  ev("enrolamiento.fin", json!({"sesion_id":"e","ok":true,"umbral":0.5,"frr_estimado":"bajo"})),
                  ev("enrolamiento.fin", json!({"sesion_id":"e","ok":true,"umbral":0.5,"impostores":2.5})),
                  ev("turno.hablante", json!({"turno_id":"t-1","verificado":true,"similitud":0.9,"umbral":0.5,"confianza":1.2})),
                  ev("enrolamiento.fin", json!({"sesion_id":"e","ok":true})),                             // ok sin umbral
                  ev("enrolamiento.fin", json!({"sesion_id":"e","umbral":0.5})),                          // sin ok
                  ev("turno.hablante", json!({"turno_id":"t-1","similitud":0.5,"umbral":0.5})),           // sin verificado
                  ev("turno.hablante", json!({"turno_id":"t-1","verificado":true,"similitud":"alta","umbral":0.5})),
                  ev("turno.hablante", json!({"turno_id":"t-1","verificado":true,"similitud":0.9,"umbral":1.2})),
                  ev("turno.fin", json!({"turno_id":"t-1","resultado":"rechazado","motivo":3}))] {
            assert!(parse_linea(&l).is_err(), "{l} debió rechazarse");
        }
    }
    /// Avanza el reloj del simulador y devuelve lo emitido (validado).
    fn vaciar(s: &mut Sim) -> Vec<Value> {
        for e in s.cola.iter_mut() { e.0 = 0; }
        let m = s.tick();
        for x in &m { parse_linea(&x.to_string()).unwrap_or_else(|e| panic!("{x}: {e}")); }
        m.into_iter().filter(|x| x["nombre"] != "tts.envelope").collect()
    }
    #[test]
    fn sim_enrolamiento_y_verificacion() {
        let mut s = Sim::new();
        s.cola.clear(); s.estado = "inactivo".into();
        let e = s.cmd("perfil.estado", &json!({})).unwrap();
        assert_eq!((e["existe"].as_bool(), e["far_estimado"].is_null(), e["recomendado_reenrolar"].as_bool()), (Some(false), true, Some(false)));
        assert!(s.cmd("perfil.activar", &json!({"activo":true})).unwrap_err().starts_with("invalido"));
        let r = s.cmd("enrolamiento.iniciar", &json!({})).unwrap();
        let ini = InicioEnrol::desde(&r).unwrap();
        assert_eq!((ini.total, ini.version), (8, 2));
        assert_eq!(ini.pasos.iter().map(|p| p.fase.as_str()).collect::<Vec<_>>(), ["frase", "frase", "frase", "frase", "frase", "parrafo", "parrafo", "libre"]);
        let ses = r["sesion_id"].as_str().unwrap().to_string();
        let mut frases = vec![];
        let mut fin = None;
        for _ in 0..10 {
            assert_eq!(s.cmd("escucha.ptt", &json!({})).unwrap()["grabando"], true);
            assert_eq!(s.cmd("escucha.ptt", &json!({})).unwrap()["grabando"], false);
            for m in vaciar(&mut s) {
                assert!(!m["nombre"].as_str().unwrap().starts_with("turno."), "el enrolamiento no crea turnos: {m}");
                let p = parse_linea(&m.to_string()).unwrap();
                match Enrolamiento::desde(&p) {
                    Some(Enrolamiento::Frase { sesion_id, indice, ok, motivo, .. }) => { assert_eq!(sesion_id, ses); frases.push((indice, ok, motivo)); }
                    Some(f @ Enrolamiento::Fin { .. }) => fin = Some(f),
                    None => {}
                }
            }
        }
        assert_eq!(frases, vec![(1, true, None), (2, true, None), (3, false, Some("sin_voz".into())), (3, true, None), (4, true, None), (5, true, None),
                                (6, true, None), (7, false, Some("muy_corta".into())), (7, true, None), (8, true, None)]);
        assert_eq!(fin, Some(Enrolamiento::Fin { sesion_id: ses, ok: true, umbral: Some(0.52),
                                                 calibracion: Some(Calibracion { far_estimado: 0.004, frr_estimado: 0.031, impostores: Some(99) }) }));
        let e = normalizar_perfil(&s.cmd("perfil.estado", &json!({})).unwrap()).unwrap();
        assert_eq!((e["existe"].as_bool(), e["activo"].as_bool(), e["version_enrolamiento"].as_u64(), e["far_estimado"].as_f64(), e["recomendado_reenrolar"].as_bool()),
                   (Some(true), Some(true), Some(2), Some(0.004), Some(false)));
        // con el perfil activo: el 1.er turno de voz se verifica, el 2.º se rechaza (sin transcripción)
        let mut veredictos = vec![];
        for _ in 0..2 {
            s.cmd("escucha.ptt", &json!({})).unwrap();
            s.cmd("escucha.ptt", &json!({})).unwrap();
            let m = vaciar(&mut s);
            let h = m.iter().find(|x| x["nombre"] == "turno.hablante").expect("turno.hablante");
            let fin = m.iter().find(|x| x["nombre"] == "turno.fin").expect("turno.fin");
            let pos = |n: &str| m.iter().position(|x| x["nombre"] == n);
            if h["datos"]["verificado"] == true { assert!(pos("turno.hablante") < pos("turno.transcripcion")); }
            else { assert!(pos("turno.transcripcion").is_none()); assert_eq!(fin["datos"]["resultado"], "rechazado"); assert_eq!(fin["datos"]["motivo"], "voz_no_reconocida"); }
            assert!(h["datos"]["confianza"].is_f64(), "v1.3: confianza en turno.hablante");
            veredictos.push(h["datos"]["verificado"].as_bool().unwrap());
        }
        assert_eq!(veredictos, vec![true, false]);
        // desactivar, cancelar un enrolamiento y borrar
        assert_eq!(s.cmd("perfil.activar", &json!({"activo":false})).unwrap()["activo"], false);
        s.cmd("enrolamiento.iniciar", &json!({})).unwrap();
        s.cmd("escucha.ptt", &json!({})).unwrap();
        assert_eq!(s.cmd("enrolamiento.cancelar", &json!({})).unwrap(), json!({}));
        assert!(vaciar(&mut s).iter().all(|m| m["nombre"] != "enrolamiento.frase"));
        assert_eq!(s.cmd("perfil.borrar", &json!({})).unwrap()["borrado"], true);
        assert_eq!(s.cmd("perfil.borrar", &json!({})).unwrap()["borrado"], false);
        assert_eq!(s.cmd("perfil.estado", &json!({})).unwrap()["existe"], false);
    }
    #[test]
    fn enrolamiento_iniciar_v2_y_v1() {
        // v1.3: pasos
        let r = json!({"sesion_id":"e","total":3,"pasos":[{"indice":1,"fase":"frase","texto":" Hola ","min_voz_s":1.0},
                       {"indice":2,"fase":"parrafo","texto":"Párrafo largo."},{"indice":3,"fase":"libre","texto":"Cuéntame…","min_voz_s":15}]});
        let i = InicioEnrol::desde(&r).unwrap();
        assert_eq!(i.version, 2);
        assert_eq!(i.pasos[0], PasoEnrol { indice: 1, fase: "frase".into(), texto: "Hola".into(), min_voz_s: 1.0 });
        assert_eq!(i.pasos[1].min_voz_s, 15.0, "min_voz_s por defecto según la fase");
        // v1.1: frases → pasos «frase»
        let i = InicioEnrol::desde(&json!({"sesion_id":"e","total":5,"frases":FRASES_ENROL})).unwrap();
        assert_eq!((i.version, i.total, i.pasos.len()), (1, 5, 5));
        assert!(i.pasos.iter().all(|p| p.fase == "frase" && p.min_voz_s == 1.0 && !p.texto.is_empty()));
        let i = InicioEnrol::desde(&json!({"sesion_id":"e","total":5})).unwrap();
        assert_eq!(i.pasos.len(), 5);
        // inválidos
        for r in [json!({"total":1,"pasos":[{"indice":1,"fase":"frase","texto":"x"}]}),                         // sin sesion_id
                  json!({"sesion_id":"e","pasos":[]}),                                                          // vacía
                  json!({"sesion_id":"e","pasos":[{"indice":1,"fase":"cantar","texto":"x"}]}),                 // fase
                  json!({"sesion_id":"e","pasos":[{"indice":2,"fase":"frase","texto":"x"}]}),                  // indice
                  json!({"sesion_id":"e","pasos":[{"indice":1,"fase":"frase"}]}),                              // sin texto
                  json!({"sesion_id":"e","pasos":[{"indice":1,"fase":"frase","texto":"x","min_voz_s":-1}]}),  // min_voz_s
                  json!({"sesion_id":"e","total":2,"pasos":[{"indice":1,"fase":"frase","texto":"x"}]})] {      // total
            assert!(InicioEnrol::desde(&r).is_err(), "{r} debió rechazarse");
        }
    }
    #[test]
    fn perfil_estado_normalizado() {
        // perfil v1.1 (sin campos nuevos) sigue valiendo
        let v1 = json!({"existe":true,"activo":true,"frases":5,"umbral":0.6,"modelo_ok":true});
        let n = normalizar_perfil(&v1).unwrap();
        assert_eq!((n["frases"].as_u64(), n["far_estimado"].is_null(), n["version_enrolamiento"].is_null(), n["recomendado_reenrolar"].as_bool()),
                   (Some(5), true, true, Some(false)));
        // v1.3 con perfil v1 → recomendar reenrolar; valores fuera de rango se anulan
        let n = normalizar_perfil(&json!({"existe":true,"activo":true,"frases":5,"umbral":0.6,"modelo_ok":true,"far_estimado":7,
                                          "frr_estimado":0.05,"version_enrolamiento":1,"recomendado_reenrolar":true})).unwrap();
        assert_eq!((n["far_estimado"].is_null(), n["frr_estimado"].as_f64(), n["version_enrolamiento"].as_u64(), n["recomendado_reenrolar"].as_bool()),
                   (true, Some(0.05), Some(1), Some(true)));
        assert!(normalizar_perfil(&json!([1])).is_err());
    }
    /// Servidor de pruebas sobre un par de sockets: responde a cada cmd según `f` (None = no responde).
    fn par_con_servidor(f: impl Fn(&Value) -> Option<Value> + Send + 'static, lote: usize) -> Arc<Conexion> {
        let (a, b) = UnixStream::pair().unwrap();
        let con = Arc::new(Conexion::new());
        con.abrir(Some(a.try_clone().unwrap()));
        con.marcar_listo();
        let c2 = con.clone();
        std::thread::spawn(move || for l in BufReader::new(a).lines() {
            let Ok(l) = l else { break };
            if let Ok(s) = parse_linea(&l) { c2.resolver(&s); }
        });
        std::thread::spawn(move || {
            let mut w = b.try_clone().unwrap();
            let mut buf = vec![];
            for l in BufReader::new(b).lines() {
                let Ok(l) = l else { break };
                buf.push(serde_json::from_str::<Value>(&l).unwrap());
                if buf.len() < lote { continue; }
                // responde en orden inverso para comprobar el casado por ref
                for c in buf.drain(..).rev() {
                    if let Some(r) = f(&c) { w.write_all((r.to_string() + "\n").as_bytes()).unwrap(); }
                }
            }
        });
        con
    }
    #[test]
    fn casado_de_respuestas_por_ref() {
        let con = par_con_servidor(|c| {
            let id = c["id"].as_str().unwrap();
            Some(match c["nombre"].as_str().unwrap() {
                "texto.enviar" => json!({"v":1,"tipo":"resp","nombre":"texto.enviar","ref":id,"datos":{"turno_id": format!("t-{}", c["datos"]["texto"].as_str().unwrap())}}),
                _ => json!({"v":1,"tipo":"error","nombre":c["nombre"],"ref":id,"datos":{"codigo":"ocupado","mensaje":"hay un turno en curso"}}),
            })
        }, 3);
        let hilos: Vec<_> = ["a", "b"].into_iter().map(|t| { let c = con.clone();
            std::thread::spawn(move || c.enviar("texto.enviar", json!({"texto": t}), TIMEOUT_CMD)) }).collect();
        std::thread::sleep(Duration::from_millis(50));
        let err = con.enviar("escucha.ptt", json!({}), TIMEOUT_CMD);
        let r: Vec<_> = hilos.into_iter().map(|h| h.join().unwrap().unwrap()).collect();
        assert_eq!(r[0]["turno_id"], "t-a");
        assert_eq!(r[1]["turno_id"], "t-b");
        assert_eq!(err, Err("ocupado: hay un turno en curso".into()));
        assert_eq!(con.n_pendientes(), 0);
    }
    #[test]
    fn timeout_y_desconexion() {
        let con = par_con_servidor(|_| None, 1);
        let r = con.enviar("ping", json!({}), Duration::from_millis(100));
        assert!(r.unwrap_err().starts_with("timeout"));
        assert_eq!(con.n_pendientes(), 0);
        let c2 = con.clone();
        let h = std::thread::spawn(move || c2.enviar("ping", json!({}), TIMEOUT_CMD));
        std::thread::sleep(Duration::from_millis(50));
        con.cerrar("prueba");
        assert!(h.join().unwrap().unwrap_err().starts_with("desconectado"));
        assert!(con.enviar("ping", json!({}), TIMEOUT_CMD).unwrap_err().starts_with("desconectado"));
    }
    #[test]
    fn sim_conversacion() {
        let mut s = Sim::new();
        s.cola.clear(); s.estado = "inactivo".into();
        assert!(s.cmd("texto.enviar", &json!({"texto":"   "})).unwrap_err().starts_with("invalido"));
        let r = s.cmd("texto.enviar", &json!({"texto":"hola Jarvis"})).unwrap();
        let id = r["turno_id"].as_str().unwrap().to_string();
        assert!(s.cmd("texto.enviar", &json!({"texto":"otra"})).unwrap_err().starts_with("ocupado"));
        // adelanta el reloj: todo lo programado sale en orden y valida
        for e in s.cola.iter_mut() { e.0 = 0; }
        let msgs = s.tick();
        let nombres: Vec<String> = msgs.iter().map(|m| { parse_linea(&m.to_string()).unwrap(); m["nombre"].as_str().unwrap().to_string() }).collect();
        assert_eq!(nombres.first().map(String::as_str), Some("turno.inicio"));
        assert_eq!(nombres.iter().filter(|n| *n == "turno.oracion").count(), 3);
        assert!(msgs.iter().any(|m| m["nombre"] == "turno.transcripcion" && m["datos"]["texto"] == "hola Jarvis" && m["datos"]["turno_id"] == id.as_str()));
        assert!(msgs.iter().any(|m| m["nombre"] == "turno.fin" && m["datos"]["resultado"] == "ok"));
        // ptt: abre, cierra y procesa; cancelar corta
        assert_eq!(s.cmd("escucha.ptt", &json!({})).unwrap()["grabando"], true);
        assert_eq!(s.cmd("escucha.ptt", &json!({})).unwrap()["grabando"], false);
        assert_eq!(s.cmd("turno.cancelar", &json!({})).unwrap()["cancelado"], true);
        let fin: Vec<Value> = s.tick();
        assert!(fin.iter().any(|m| m["nombre"] == "turno.fin" && m["datos"]["resultado"] == "cancelado"));
    }
    #[test]
    fn cerebro_eventos_parsean() {
        let mut ses = SesionF1::default();
        for via in VIAS {
            let s = parse_linea(&ev("turno.intencion", json!({"turno_id":"t-1","via":via}))).unwrap();
            let e = Turno::Intencion { turno_id: "t-1".into(), via: via.to_string() };
            assert_eq!(Turno::desde(&s), Some(e.clone()));
            assert!(ses.procesar(&s).contains(&Aviso::Turno(e)));
        }
        let s = parse_linea(&ev("turno.agente", json!({"turno_id":"t-1","fase":"herramienta","herramienta":"web","detalle":"leyendo 3 resultados"}))).unwrap();
        assert_eq!(Turno::desde(&s), Some(Turno::Agente { turno_id: "t-1".into(), fase: "herramienta".into(),
                                                          herramienta: Some("web".into()), detalle: Some("leyendo 3 resultados".into()) }));
        let s = parse_linea(&ev("turno.agente", json!({"turno_id":"t-1","fase":"fin","herramienta":null}))).unwrap();
        assert_eq!(Turno::desde(&s), Some(Turno::Agente { turno_id: "t-1".into(), fase: "fin".into(), herramienta: None, detalle: None }));
        let s = parse_linea(&ev("turno.respuesta", json!({"turno_id":"t-1","texto_completo":RESPUESTA_CODIGO,"hablado":"Te escribí una función."}))).unwrap();
        assert_eq!(Turno::desde(&s), Some(Turno::Respuesta { turno_id: "t-1".into(), texto_completo: RESPUESTA_CODIGO.into(), hablado: Some("Te escribí una función.".into()) }));
        let s = parse_linea(&ev("memoria.cambio", json!({}))).unwrap();
        assert_eq!(ses.procesar(&s), vec![Aviso::MemoriaCambio]);
        // hola se suscribe a memoria.*
        let v: Value = serde_json::from_str(&cmd_hola()).unwrap();
        assert!(v["datos"]["suscribir"].as_array().unwrap().iter().any(|x| x == "memoria.*"));
    }
    #[test]
    fn cerebro_eventos_invalidos() {
        // una vía desconocida (p. ej. las del esquema general: chat, tool…) se acepta como texto
        assert!(parse_linea(&ev("turno.intencion", json!({"turno_id":"t-1","via":"tool","herramienta":"abrir_app"}))).is_ok());
        for l in [ev("turno.intencion", json!({"turno_id":"t-1","via":3})),                          // vía no texto
                  ev("turno.intencion", json!({"turno_id":"t-1","via":""})),
                  ev("turno.intencion", json!({"via":"conversar"})),                                 // sin turno_id
                  ev("turno.agente", json!({"turno_id":"t-1","fase":"medio"})),                       // fase fuera del enum
                  ev("turno.agente", json!({"turno_id":"t-1","fase":"herramienta","herramienta":7})), // herramienta no texto
                  ev("turno.agente", json!({"turno_id":"t-1","fase":"inicio","detalle":["x"]})),
                  ev("turno.respuesta", json!({"turno_id":"t-1","hablado":"x"})),                     // sin texto_completo
                  ev("turno.respuesta", json!({"turno_id":"t-1","texto_completo":"x","hablado":1})),
                  ev("memoria.cambio", json!([1, 2]))] {
            assert!(parse_linea(&l).is_err(), "{l} debió rechazarse");
        }
    }
    #[test]
    fn grafo_valida_y_normaliza() {
        let (n, a) = grafo_ejemplo();
        let g = Grafo::desde(&json!({"nodos":n,"aristas":a,"actualizado":1.5})).unwrap();
        assert_eq!(g.nodos.len(), 8);
        assert_eq!(g.aristas.len(), 8);
        assert_eq!(g.descartadas, 0);
        for t in TIPOS_NODO { assert!(g.nodos.iter().any(|x| x.tipo == *t), "falta tipo {t}"); }
        // solo «yo», sin aristas
        let g = Grafo::desde(&json!({"nodos":[{"id":"yo","tipo":"yo","etiqueta":"Jeampier"}],"aristas":[],"actualizado":0})).unwrap();
        assert_eq!((g.nodos.len(), g.aristas.len()), (1, 0));
        // ids repetidos, aristas a nodos inexistentes, bucles y duplicadas → se descartan
        let g = Grafo::desde(&json!({"nodos":[{"id":"yo","tipo":"yo","etiqueta":"J"},{"id":"d","tipo":"dato","etiqueta":"x","detalle":null},
                                              {"id":"d","tipo":"skill","etiqueta":"otra"}],
                                     "aristas":[{"de":"yo","a":"d","tipo":"sabe"},{"de":"d","a":"yo","tipo":"sabe"},{"de":"yo","a":"zz","tipo":"x"},{"de":"d","a":"d","tipo":"x"}]})).unwrap();
        assert_eq!(g.nodos.len(), 2);
        assert_eq!(g.nodos[1].tipo, "dato");
        assert_eq!(g.aristas, vec![AristaGrafo { de: "yo".into(), a: "d".into(), tipo: "sabe".into() }]);
        assert_eq!(g.descartadas, 3);
        assert_eq!(g.actualizado, Value::Null);
        // errores
        for d in [json!({}), json!({"nodos":{}}), json!({"nodos":[{"tipo":"dato","etiqueta":"x"}]}),
                  json!({"nodos":[{"id":"a","tipo":"persona","etiqueta":"x"}]}), json!({"nodos":[{"id":"a","tipo":"dato"}]}),
                  json!({"nodos":[{"id":"a","tipo":"dato","etiqueta":"x","detalle":3}]}), json!({"nodos":[],"aristas":"no"})] {
            assert!(Grafo::desde(&d).is_err(), "{d} debió rechazarse");
        }
        // tope de nodos
        let muchos: Vec<Value> = (0..MAX_NODOS + 50).map(|i| json!({"id":format!("n{i}"),"tipo":"dato","etiqueta":"x"})).collect();
        assert_eq!(Grafo::desde(&json!({"nodos":muchos})).unwrap().nodos.len(), MAX_NODOS);
    }
    #[test]
    fn sim_cerebro() {
        let mut s = Sim::new();
        s.cola.clear(); s.estado = "inactivo".into();
        let g = Grafo::desde(&s.cmd("memoria.grafo", &json!({})).unwrap()).unwrap();
        assert_eq!(g.nodos.len(), 8);
        // recordar: intención, agente inicio → fin, memoria.cambio y un nodo nuevo en el grafo
        s.cmd("texto.enviar", &json!({"texto":"Recuerda que mi color favorito es el azul."})).unwrap();
        let m = vaciar(&mut s);
        let nombres: Vec<&str> = m.iter().map(|x| x["nombre"].as_str().unwrap()).collect();
        assert!(m.iter().any(|x| x["nombre"] == "turno.intencion" && x["datos"]["via"] == "recordar"));
        let fases: Vec<&str> = m.iter().filter(|x| x["nombre"] == "turno.agente").map(|x| x["datos"]["fase"].as_str().unwrap()).collect();
        assert_eq!(fases, vec!["inicio", "herramienta", "fin"]);
        assert!(nombres.contains(&"memoria.cambio"));
        let pos = |n: &str| nombres.iter().position(|x| *x == n).unwrap();
        assert!(pos("turno.respuesta") < pos("turno.fin"));
        let g = Grafo::desde(&s.cmd("memoria.grafo", &json!({})).unwrap()).unwrap();
        assert_eq!(g.nodos.len(), 9);
        assert!(g.nodos.iter().any(|n| n.detalle.as_deref() == Some("mi color favorito es el azul")), "{:?}", g.nodos.last());
        // búsqueda web y código
        s.cmd("texto.enviar", &json!({"texto":"busca en la web el clima"})).unwrap();
        let m = vaciar(&mut s);
        assert!(m.iter().any(|x| x["nombre"] == "turno.intencion" && x["datos"]["via"] == "buscar_web"));
        assert!(m.iter().any(|x| x["nombre"] == "turno.agente" && x["datos"]["herramienta"] == "web"));
        s.cmd("texto.enviar", &json!({"texto":"escríbeme código para contar palabras"})).unwrap();
        let m = vaciar(&mut s);
        let r = m.iter().find(|x| x["nombre"] == "turno.respuesta").unwrap();
        assert!(r["datos"]["texto_completo"].as_str().unwrap().contains("```python"));
        assert!(!r["datos"]["hablado"].as_str().unwrap().contains("```"));
    }
    #[test]
    fn sim_valido() {
        let mut s = Sim::new();
        for _ in 0..10 { for m in s.tick() { parse_linea(&m.to_string()).unwrap(); } }
    }
}

/// Simulador de los módulos de entrenamiento/prueba (PROPUESTA, nombres aún no en bus-v1.schema.json):
/// mic.nivel 50 Hz, calibracion.*, estado.cambio, turno.resultado, enrolamiento.*. Ciclo de 30 s.
pub struct SimModulos { seq: u64, t0: u64, fase: &'static str, turno: u64, enr: u32 }
impl SimModulos {
    pub fn new() -> Self { Self { seq: 0, t0: mono_ns(), fase: "", turno: 0, enr: 0 } }
    fn ev(&mut self, nombre: &str, datos: Value) -> Value {
        self.seq += 1;
        let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64();
        json!({"v":1,"tipo":"evento","nombre":nombre,"ts":ts,"seq":self.seq,"datos":datos})
    }
    pub fn tick(&mut self) -> Vec<Value> {
        let ahora = mono_ns(); let t = (ahora - self.t0) as f64 / 1e9; let c = t % 30.0; let mut o = vec![];
        let fase = if c < 8.0 { "mic" } else if c < 18.0 { "turno" } else { "enrol" };
        let voz = (0.5 + 0.5 * (t * 1.7).sin()).powi(3);
        let rms = (0.02 + 0.6 * voz * (0.7 + 0.3 * (t * 23.0).sin())).clamp(0.0, 1.0);
        let pico = (rms * 1.4).min(1.0);
        let db = 20.0 * rms.max(1e-4).log10();
        if fase != self.fase {
            self.fase = fase;
            match fase {
                "mic" => o.push(self.ev("calibracion.inicio", json!({"sesion_id":"cal-1","duracion_ms":8000,"objetivo_dbfs":[-30.0,-12.0]}))),
                "turno" => o.push(self.ev("calibracion.resultado", json!({"sesion_id":"cal-1","ok":true,"ruido_dbfs":-52.3,"voz_dbfs":-18.4,"snr_db":33.9,"clip_pct":0.0,"umbral_vad":0.012,"ganancia_sugerida_db":0.0,"sim":true}))),
                _ => { self.enr = 0; o.push(self.ev("enrolamiento.inicio", json!({"sesion_id":"enr-1","perfil":"jeampier","frases_total":5}))) }
            }
        }
        // mic.nivel: siempre a 50 Hz durante las pruebas (el backend lo emite solo con una suscripción activa)
        o.push(self.ev("mic.nivel", json!({"hz":50,"frames":[{"t_mono_ns":ahora,"rms":rms,"pico":pico,"dbfs":(db*10.0).round()/10.0,"vad":rms>0.05,"clip":false}]})));
        if fase == "turno" {
            let k = c - 8.0; let sub = k % 5.0;
            let e = if sub < 1.5 { "escuchando" } else if sub < 2.5 { "pensando" } else if sub < 4.5 { "hablando" } else { "inactivo" };
            let clave = (k / 5.0) as u64;
            if sub < 0.02 { self.turno += 1; o.push(self.ev("estado.cambio", json!({"estado":"escuchando","modo": if clave % 2 == 0 {"ptt"} else {"oneshot"},"motivo":"sim"}))); }
            if (sub - 1.5).abs() < 0.011 { o.push(self.ev("estado.cambio", json!({"estado":"pensando","modo":"ptt","motivo":"sim"}))); }
            if (sub - 2.5).abs() < 0.011 { o.push(self.ev("estado.cambio", json!({"estado":"hablando","modo":"ptt","motivo":"sim"}))); }
            if (sub - 4.5).abs() < 0.011 {
                o.push(self.ev("estado.cambio", json!({"estado":"inactivo","modo":"ptt","motivo":"sim"})));
                let ok = self.turno % 4 != 0;
                o.push(self.ev("turno.resultado", json!({"turno_id":format!("t-{}",self.turno),"modo": if clave % 2 == 0 {"ptt"} else {"oneshot"},
                    "ok":ok,"transcripcion": if ok {"¿qué hora es?"} else {""},"motivo_fallo": if ok {Value::Null} else {json!("sin_voz")},
                    "lat_ms":{"stt":180,"llm_primer_token":420,"tts_primer_audio":260,"total":980},"sim":true})));
            }
            let _ = e;
        }
        if fase == "enrol" {
            let k = c - 18.0; let n = (k / 2.4) as u32;
            if n > self.enr && self.enr < 5 {
                self.enr += 1;
                o.push(self.ev("enrolamiento.frase", json!({"sesion_id":"enr-1","indice":self.enr,"total":5,"texto":"Jarvis, abre el calendario","ok":true,"calidad":0.82,"motivo":Value::Null})));
                if self.enr == 5 { o.push(self.ev("enrolamiento.fin", json!({"sesion_id":"enr-1","ok":true,"perfil":"jeampier","umbral":0.71,"sim":true}))); }
            }
        }
        o
    }
}
impl Default for SimModulos { fn default() -> Self { Self::new() } }
