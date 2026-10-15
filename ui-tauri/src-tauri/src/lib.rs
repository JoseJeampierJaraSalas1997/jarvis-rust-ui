//! Núcleo IPC bus-v1 (sin dependencias de Tauri): tipos, validación ligera,
//! cliente Unix socket JSONL con reconexión y emisor simulado de tts.envelope a 50 Hz.
//! Contrato F1: wt-bus docs/ipc/contrato-f1.md (d6185ee). Esquema: jarvis/ipc/schema/bus-v1.schema.json
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

/// v1.10: carpetas del estudio y flujos de trabajo (contrato app-v1 §v1.10 A y B).
pub mod v110;
pub use v110::*;
/// v1.11: palabra «Jarvis» entrenada con la voz del usuario (contrato app-v1 §v1.11).
pub mod v111;
pub use v111::*;
/// v1.12: tareas del agente en segundo plano (contrato app-v1 §v1.12).
pub mod v112;
pub use v112::*;
/// v1.13: equipo de especialistas (contrato app-v1 §v1.13).
pub mod v113;
pub use v113::*;
/// v1.14: ejecutar — abrir apps, comandos y levantar proyectos (contrato app-v1 §v1.14).
pub mod v114;
pub use v114::*;
/// v1.15: centro del grafo funcional (detalle de nodo) y manos libres permanente (contrato app-v1 §v1.15).
pub mod v115;
pub use v115::*;
/// v1.16: galería multimedia y pantalla flotante holográfica (contrato app-v1 §v1.16).
pub mod v116;
pub use v116::*;
/// v1.17: control total (tarjetas web/escritorio, «usando tu PC», Parar), una sola instancia y «Volver a encender Jarvis».
pub mod v117;
pub use v117::*;
/// v1.18: Jarvis conoce lo que navegas (sección «Navegación», páginas del grafo y análisis en segundo plano).
pub mod v118;
pub use v118::*;
/// v1.19: «Escucha lo que yo escucho» (interruptor «Escucha», tarjetas `escucha.tarjeta` y análisis de lo que suena).
pub mod v119;
pub use v119::*;
/// Estabilidad de la webview: sin el renderer DMA-BUF de WebKitGTK y recarga limitada si se cae el proceso web.
pub mod estabilidad;
pub use estabilidad::*;

pub const ESTADOS: &[&str] = &["inactivo", "escuchando", "pensando", "hablando", "urgente", "pausado", "error"];
/// Estados que F1 emite de verdad (urgente/pausado están en el esquema pero F1 no los emite).
/// `turno.inicio.activacion` conocidas (esquema bus-v1); `flujo` = turno que abre un flujo de trabajo (sin transcripción).
pub const ACTIVACIONES: &[&str] = &["ptt", "oneshot", "vad", "wake", "texto", "palabra", "flujo", "narracion"];   // v1.15: narración de un nodo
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
            // la activación solo se exige como texto (ACTIVACIONES son las conocidas; v1.10 B añade `flujo`: turno propio de un flujo)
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
            // v1.6 — «¿qué estoy viendo?»: lo que vio Jarvis (sin la imagen ni el texto)
            "turno.vision" => { Vision::desde(&s.datos)?; }
            // v1.4 — delegar desarrollo a Claude Code
            n if n.starts_with("delegacion.") => { Delegacion::validar(n, &s.datos)?; }
            // v1.7 — eliminar archivos con confirmación
            n if n.starts_with("archivos.") => { Archivos::validar(n, &s.datos)?; }
            // v1.8 — acompañante de reuniones
            n if n.starts_with("reunion.") => { Reunion::validar(n, &s.datos)?; }
            // v1.9 — artefactos, atención inmediata, preguntas, sistema y estudio
            n if n.starts_with("artefacto.") => { ArtefactoEv::validar(n, &s.datos)?; }
            "atencion.requerida" => { Atencion::desde(&s.datos)?; }
            "atencion.resuelta" => { d_txt_lleno(&s.datos, "ref_id", "atencion.resuelta", 200)?; }
            "turno.pregunta" => { Pregunta::desde(&s.datos)?; }
            n if n.starts_with("sistema.") => { SistemaEv::validar(n, &s.datos)?; }
            n if n.starts_with("estudio.") => { EstudioEv::validar(n, &s.datos)?; }
            // v1.10 — flujos de trabajo
            n if n.starts_with("flujo.") => { FlujoEv::validar(n, &s.datos)?; }
            // v1.11 — palabra «Jarvis» propia (grabación guiada, entrenamiento y modelo)
            n if n.starts_with("palabra.") => { PalabraEv::validar(n, &s.datos)?; }
            // v1.12 — tareas del agente en segundo plano
            n if n.starts_with("tarea.") => { TareaEv::validar(n, &s.datos)?; validar_tarea_v118(n, &s.datos)?; }   // v1.18: análisis
            // v1.14 — ejecutor (solicitud peligrosa, procesos, salida y acciones libres)
            n if n.starts_with("ejecutor.") => { EjecutorEv::validar(n, &s.datos)?; }
            // v1.15 — narración de un nodo y estado del modo de conversación continua
            "memoria.nodo.narracion" => { validar_narracion(&s.datos)?; }
            "conversacion.continua.estado" => { normalizar_continua(&s.datos, "conversacion.continua.estado")?; }
            "conversacion.continua.interrupcion" => { validar_interrupcion(&s.datos)?; }
            // v1.16 — galería multimedia y pantalla flotante
            n if n.starts_with("medios.") => { MediosEv::validar(n, &s.datos)?; }
            n if n.starts_with("holo.") => { HoloEv::validar(n, &s.datos)?; }
            // v1.18 — memoria de navegación
            n if n.starts_with("navegacion.") => { validar_evento_nav(n, &s.datos)?; }
            // v1.19 — escucha (estado, lo que suena, tarjetas y olvido; `escucha.ptt` / `escucha.oneshot` son comandos, no eventos)
            n if n.starts_with("escucha.") => { validar_evento_escucha(n, &s.datos)?; }
            _ => {}
        }
    }
    Ok(())
}

/// Vías del router (`turno.intencion`, contrato app-v1 §v1.2). No se rechazan otras (ver `validar`).
/// v1.4 añade `delegar_desarrollo`; v1.6 `ver_pantalla`; v1.7 `eliminar_archivos`; v1.8 `reunion_iniciar`/`reunion_terminar`.
pub const VIAS: &[&str] = &["conversar", "recordar", "buscar_web", "tarea_agente", "delegar_desarrollo", "ver_pantalla", "eliminar_archivos",
                            "reunion_iniciar", "reunion_terminar",
                            // v1.9
                            "crear_artefacto", "preguntar", "info_sistema", "cambiar_ajuste", "estudiar_carpetas", "consultar_conocimiento",
                            // v1.10
                            "flujo_crear", "flujo_ejecutar", "flujo_listar", "flujo_editar",
                            // v1.13: equipo de especialistas
                            "consultar_especialista", "mesa_especialistas"];
/// Fases de progreso del agente (`turno.agente`).
pub const FASES_AGENTE: &[&str] = &["inicio", "herramienta", "fin"];
/// Tipos de nodo de `memoria.grafo`.
/// v1.4 añade `tarea` (una por delegación a Claude Code).
/// v1.9 añade `tema`, `persona` y `documento` (estudio de carpetas).
/// v1.13 añade `especialista` (con `icono` y `color`).
/// v1.18 añade `pagina` (memoria de navegación; sus temas son nodos `tema`).
pub const TIPOS_NODO: &[&str] = &["yo", "dato", "skill", "sesion", "proyecto", "tarea", "tema", "persona", "documento", "especialista", "pagina"];
/// Máximo de nodos que la UI dibuja (el resto se descarta al normalizar).
pub const MAX_NODOS: usize = 400;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NodoGrafo { pub id: String, pub tipo: String, pub etiqueta: String,
                       #[serde(skip_serializing_if = "Option::is_none")] pub detalle: Option<String>,
                       /// v1.13: icono (palabra) y color `#rrggbb` de un especialista; inválidos → se omiten (la UI usa los del tipo)
                       #[serde(skip_serializing_if = "Option::is_none")] pub icono: Option<String>,
                       #[serde(skip_serializing_if = "Option::is_none")] pub color: Option<String> }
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
            let icono = t("icono").map(str::trim).filter(|x| icono_ok(x)).map(str::to_lowercase);
            let color = t("color").filter(|x| color_ok(x)).map(str::to_lowercase);
            nodos.push(NodoGrafo { id: id.into(), tipo: tipo.into(), etiqueta: etiqueta.into(), detalle, icono, color });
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

// ---------------------------------------------------------------------------------------------------------------
// v1.4 — Delegar desarrollo a Claude Code (contrato app-v1 §v1.4). Solo se ejecuta tras un clic de Confirmar en la app.
// ---------------------------------------------------------------------------------------------------------------
/// Fases de `delegacion.progreso`.
pub const FASES_DELEG: &[&str] = &["inicio", "herramienta", "texto", "fin"];
/// Resultados de `delegacion.fin`.
pub const RESULTADOS_DELEG: &[&str] = &["ok", "error", "cancelada", "tiempo_agotado"];
/// Tipos de destino de una delegación.
pub const TIPOS_DESTINO: &[&str] = &["nuevo", "existente"];
/// Tipos de `proyectos.listar`.
pub const TIPOS_PROYECTO: &[&str] = &["repo", "jarvis"];
/// Tope de la instrucción (caracteres) en la solicitud y en la edición del usuario.
pub const MAX_INSTRUCCION: usize = 20_000;
/// Herramientas permitidas / prohibidas a Claude Code (contrato §v1.4.5; el simulador y el bus falso las usan).
pub const PERMITIDOS_DELEG: &[&str] = &["Read", "Edit", "Write", "Glob", "Grep", "WebSearch", "WebFetch", "TodoWrite",
    "Bash(git status:*)", "Bash(git diff:*)", "Bash(git add:*)", "Bash(git commit:*)", "Bash(git log:*)", "Bash(ls:*)", "Bash(mkdir:*)",
    "Bash(python3:*)", "Bash(python:*)", "Bash(pytest:*)", "Bash(uv:*)", "Bash(node:*)", "Bash(npm:*)", "Bash(npx:*)", "Bash(cargo:*)"];
pub const PROHIBIDOS_DELEG: &[&str] = &["Bash(git push:*)", "Bash(git merge:*)", "Bash(git rebase:*)", "Bash(git reset:*)", "Bash(git checkout:*)",
    "Bash(sudo:*)", "Bash(curl:*)", "Bash(wget:*)", "Bash(ssh:*)", "Bash(scp:*)", "Bash(rm -rf:*)", "Bash(systemctl:*)"];

fn d_txt<'a>(d: &'a Value, k: &str, ctx: &str) -> Result<&'a str, String> {
    d.get(k).and_then(|v| v.as_str()).ok_or_else(|| format!("{ctx} sin {k} (texto)"))
}
/// Texto obligatorio no vacío (tras recortar) y de como mucho `max` caracteres.
fn d_txt_lleno<'a>(d: &'a Value, k: &str, ctx: &str, max: usize) -> Result<&'a str, String> {
    let t = d_txt(d, k, ctx)?;
    if t.trim().is_empty() { return Err(format!("{ctx} {k} vacío")); }
    if t.chars().count() > max { return Err(format!("{ctx} {k} de más de {max} caracteres")); }
    Ok(t)
}
fn d_opt_txt<'a>(d: &'a Value, k: &str, ctx: &str) -> Result<Option<&'a str>, String> {
    match d.get(k) { None | Some(Value::Null) => Ok(None), Some(v) => v.as_str().map(Some).ok_or_else(|| format!("{ctx} {k} no es texto")) }
}
/// Nombre de rama git razonable (sin espacios, `..`, `~^:?*[\`, ni empezar por `-` o `/`).
pub fn rama_valida(r: &str) -> bool {
    !r.is_empty() && r.len() <= 200 && !r.starts_with(['-', '/']) && !r.ends_with(['/', '.']) && !r.contains("..") && !r.contains("//")
        && !r.ends_with(".lock") && r.chars().all(|c| c.is_ascii_graphic() && !"~^:?*[\\".contains(c))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DestinoDeleg { pub tipo: String, pub ruta: String,
                          #[serde(skip_serializing_if = "Option::is_none")] pub repo: Option<String>, pub rama: String }
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PermisosDeleg { pub permitidos: Vec<String>, pub prohibidos: Vec<String> }
/// `delegacion.solicitud`: Jarvis preparó una tarea de desarrollo y espera la confirmación del usuario.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SolicitudDeleg { pub solicitud_id: String, pub nonce: String, pub titulo: String, pub instruccion: String,
                            pub destino: DestinoDeleg, pub permisos: PermisosDeleg, pub caduca_ts: f64 }
impl SolicitudDeleg {
    pub fn desde(d: &Value) -> Result<SolicitudDeleg, String> {
        let c = "delegacion.solicitud";
        let solicitud_id = d_txt_lleno(d, "solicitud_id", c, 200)?.to_string();
        let nonce = d_txt_lleno(d, "nonce", c, 512)?.to_string();
        let titulo = d_txt_lleno(d, "titulo", c, 300)?.trim().to_string();
        let instruccion = d_txt_lleno(d, "instruccion", c, MAX_INSTRUCCION)?.to_string();
        let de = d.get("destino").filter(|v| v.is_object()).ok_or(format!("{c} sin destino (objeto)"))?;
        let tipo = d_txt(de, "tipo", "destino")?;
        if !TIPOS_DESTINO.contains(&tipo) { return Err(format!("{c} destino.tipo inválido {tipo}")); }
        let ruta = d_txt_lleno(de, "ruta", "destino", 4096)?.to_string();
        let repo = d_opt_txt(de, "repo", "destino")?.filter(|r| !r.trim().is_empty()).map(String::from);
        let rama = d_txt(de, "rama", "destino")?;
        if !rama_valida(rama) { return Err(format!("{c} destino.rama inválida {rama:?}")); }
        let pe = d.get("permisos").filter(|v| v.is_object()).ok_or(format!("{c} sin permisos (objeto)"))?;
        let lista = |k: &str| -> Result<Vec<String>, String> {
            let a = pe.get(k).and_then(|v| v.as_array()).ok_or(format!("{c} permisos.{k} no es una lista"))?;
            if a.len() > 200 { return Err(format!("{c} permisos.{k} con más de 200 entradas")); }
            a.iter().map(|x| x.as_str().filter(|s| !s.is_empty() && s.chars().count() <= 300).map(String::from)
                .ok_or(format!("{c} permisos.{k} con una entrada que no es texto"))).collect()
        };
        let permisos = PermisosDeleg { permitidos: lista("permitidos")?, prohibidos: lista("prohibidos")? };
        let caduca_ts = d.get("caduca_ts").and_then(|v| v.as_f64()).filter(|x| *x > 0.0 && x.is_finite()).ok_or(format!("{c} sin caduca_ts (ts > 0)"))?;
        Ok(SolicitudDeleg { solicitud_id, nonce, titulo, instruccion, destino: DestinoDeleg { tipo: tipo.into(), ruta, repo, rama: rama.into() }, permisos, caduca_ts })
    }
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CommitDeleg { pub sha: String, pub mensaje: String }
/// `delegacion.fin`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FinDeleg { pub delegacion_id: String, pub resultado: String, pub resumen: String, pub rama: String, pub ruta: String,
                      pub commits: Vec<CommitDeleg>, pub archivos_cambiados: u64, pub duracion_s: f64 }
impl FinDeleg {
    pub fn desde(d: &Value) -> Result<FinDeleg, String> {
        let c = "delegacion.fin";
        let delegacion_id = d_txt_lleno(d, "delegacion_id", c, 200)?.to_string();
        let resultado = d_txt(d, "resultado", c)?;
        if !RESULTADOS_DELEG.contains(&resultado) { return Err(format!("{c} resultado inválido {resultado}")); }
        let resumen = d_txt(d, "resumen", c)?.to_string();
        let rama = d_txt(d, "rama", c)?.to_string();
        let ruta = d_txt(d, "ruta", c)?.to_string();
        let cs = d.get("commits").and_then(|v| v.as_array()).ok_or(format!("{c} sin commits (lista)"))?;
        if cs.len() > 1000 { return Err(format!("{c} con más de 1000 commits")); }
        let commits = cs.iter().enumerate().map(|(i, x)| {
            let sha = x.get("sha").and_then(|v| v.as_str()).filter(|s| (4..=64).contains(&s.len()) && s.chars().all(|ch| ch.is_ascii_hexdigit()))
                .ok_or(format!("{c} commit {i} con sha inválido"))?;
            let mensaje = x.get("mensaje").and_then(|v| v.as_str()).ok_or(format!("{c} commit {i} sin mensaje"))?;
            Ok(CommitDeleg { sha: sha.to_lowercase(), mensaje: mensaje.into() })
        }).collect::<Result<Vec<_>, String>>()?;
        let archivos_cambiados = d.get("archivos_cambiados").and_then(|v| v.as_u64()).ok_or(format!("{c} sin archivos_cambiados (entero >= 0)"))?;
        let duracion_s = d.get("duracion_s").and_then(|v| v.as_f64()).filter(|x| *x >= 0.0 && x.is_finite()).ok_or(format!("{c} sin duracion_s (>= 0)"))?;
        Ok(FinDeleg { delegacion_id, resultado: resultado.into(), resumen, rama, ruta, commits, archivos_cambiados, duracion_s })
    }
}
/// Eventos `delegacion.*`.
#[derive(Debug, Clone, PartialEq)]
pub enum Delegacion {
    Solicitud(SolicitudDeleg),
    Progreso { delegacion_id: String, fase: String, herramienta: Option<String>, detalle: Option<String> },
    Fin(FinDeleg),
}
impl Delegacion {
    /// Valida e interpreta un `delegacion.*` del contrato; `Ok(None)` si es otro evento.
    pub fn validar(nombre: &str, d: &Value) -> Result<Option<Delegacion>, String> {
        Ok(Some(match nombre {
            "delegacion.solicitud" => Delegacion::Solicitud(SolicitudDeleg::desde(d)?),
            "delegacion.progreso" => {
                let c = "delegacion.progreso";
                let id = d_txt_lleno(d, "delegacion_id", c, 200)?.to_string();
                let fase = d_txt(d, "fase", c)?;
                if !FASES_DELEG.contains(&fase) { return Err(format!("{c} fase inválida {fase}")); }
                Delegacion::Progreso { delegacion_id: id, fase: fase.into(), herramienta: d_opt_txt(d, "herramienta", c)?.map(String::from),
                                       detalle: d_opt_txt(d, "detalle", c)?.map(String::from) }
            }
            "delegacion.fin" => Delegacion::Fin(FinDeleg::desde(d)?),
            _ => return Ok(None),
        }))
    }
    pub fn desde(s: &Sobre) -> Option<Delegacion> {
        if s.tipo != "evento" { return None; }
        Delegacion::validar(&s.nombre, &s.datos).ok().flatten()
    }
}

/// Datos de `delegacion.responder` que manda la webview, revisados antes de salir al bus: solo los campos del contrato,
/// `nonce` presente, `aprobado` booleano; con aprobación, la instrucción editada (1..MAX_INSTRUCCION) y el destino
/// (`existente` exige `repo`). Nunca se inventa una aprobación: sin `aprobado:true` explícito se manda `false`.
pub fn validar_responder(d: &Value) -> Result<Value, String> {
    let c = "delegacion.responder";
    let id = d_txt_lleno(d, "solicitud_id", c, 200)?;
    let nonce = d_txt_lleno(d, "nonce", c, 512)?;
    let aprobado = d.get("aprobado").and_then(|v| v.as_bool()).ok_or(format!("{c} sin aprobado (bool)"))?;
    let mut o = json!({"solicitud_id": id, "nonce": nonce, "aprobado": aprobado});
    if !aprobado { return Ok(o); }
    if let Some(i) = d_opt_txt(d, "instruccion", c)? {
        if i.trim().is_empty() { return Err(format!("{c} instruccion vacía")); }
        if i.chars().count() > MAX_INSTRUCCION { return Err(format!("{c} instruccion de más de {MAX_INSTRUCCION} caracteres")); }
        o["instruccion"] = json!(i);
    }
    match d.get("destino") {
        None | Some(Value::Null) => {}
        Some(de) => {
            let tipo = d_txt(de, "tipo", "destino")?;
            if !TIPOS_DESTINO.contains(&tipo) { return Err(format!("{c} destino.tipo inválido {tipo}")); }
            let repo = d_opt_txt(de, "repo", "destino")?.filter(|r| !r.trim().is_empty());
            if tipo == "existente" && repo.is_none() { return Err(format!("{c} destino existente sin repo")); }
            o["destino"] = match (tipo, repo) { ("existente", Some(r)) => json!({"tipo": tipo, "repo": r}), _ => json!({"tipo": tipo}) };
        }
    }
    Ok(o)
}
/// Datos de `delegacion.cancelar`: solo `delegacion_id`.
pub fn validar_cancelar_deleg(d: &Value) -> Result<Value, String> {
    Ok(json!({"delegacion_id": d_txt_lleno(d, "delegacion_id", "delegacion.cancelar", 200)?}))
}

/// Clave de orden de `fecha` (ts numérico o ISO 8601): más reciente primero.
fn clave_fecha(v: &Value) -> (f64, String) {
    match v { Value::Number(n) => (n.as_f64().unwrap_or(0.0), String::new()), Value::String(s) => (0.0, s.clone()), _ => (0.0, String::new()) }
}
/// `resp` de `delegacion.listar` normalizada: `en_curso` (objeto con `delegacion_id` o `null`) e `historial` ordenado del más
/// reciente al más antiguo; las entradas mal formadas se descartan (`descartados`).
pub fn normalizar_listado(d: &Value) -> Result<Value, String> {
    if !d.is_object() { return Err("delegacion.listar no es un objeto".into()); }
    let h = match d.get("historial") { None | Some(Value::Null) => vec![], Some(v) => v.as_array().cloned().ok_or("delegacion.listar historial no es una lista")? };
    let mut historial = vec![];
    let mut descartados = 0;
    for e in h.iter().take(1000) {
        let ok = (|| -> Result<Value, String> {
            let c = "historial";
            let id = d_txt_lleno(e, "delegacion_id", c, 200)?;
            let titulo = d_txt(e, "titulo", c)?;
            let resultado = d_txt(e, "resultado", c)?;
            if !RESULTADOS_DELEG.contains(&resultado) { return Err(format!("resultado {resultado}")); }
            let fecha = e.get("fecha").filter(|v| v.is_number() || v.is_string()).cloned().unwrap_or(Value::Null);
            let destino = match e.get("destino") {
                Some(Value::String(s)) => json!({"tipo": Value::Null, "ruta": s}),
                Some(o @ Value::Object(_)) => json!({"tipo": o.get("tipo").and_then(|v| v.as_str()).filter(|t| TIPOS_DESTINO.contains(t)),
                                                     "ruta": o.get("ruta").and_then(|v| v.as_str()).unwrap_or(""),
                                                     "repo": o.get("repo").and_then(|v| v.as_str())}),
                _ => Value::Null,
            };
            let commits = e.get("commits").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| {
                Some(json!({"sha": x.get("sha")?.as_str()?, "mensaje": x.get("mensaje")?.as_str()?}))
            }).collect::<Vec<_>>());
            Ok(json!({"delegacion_id": id, "fecha": fecha, "titulo": titulo, "destino": destino,
                      "rama": e.get("rama").and_then(|v| v.as_str()).unwrap_or(""), "resultado": resultado,
                      "resumen": e.get("resumen").and_then(|v| v.as_str()).unwrap_or(""), "commits": commits}))
        })();
        match ok { Ok(v) => historial.push(v), Err(_) => descartados += 1 }
    }
    historial.sort_by(|a, b| { let (x, y) = (clave_fecha(&a["fecha"]), clave_fecha(&b["fecha"]));
                               y.0.partial_cmp(&x.0).unwrap_or(std::cmp::Ordering::Equal).then(y.1.cmp(&x.1)) });
    let en_curso = d.get("en_curso").filter(|v| v.get("delegacion_id").and_then(|x| x.as_str()).is_some_and(|x| !x.is_empty()))
        .cloned().unwrap_or(Value::Null);
    Ok(json!({"en_curso": en_curso, "historial": historial, "descartados": descartados}))
}
/// `resp` de `proyectos.listar` normalizada: `nombre`, `ruta` absoluta (o `~/…`) y `tipo` repo|jarvis; sin duplicados por
/// ruta, ordenados por nombre; las entradas mal formadas se descartan. Máximo 500.
pub fn normalizar_proyectos(d: &Value) -> Result<Value, String> {
    let a = d.get("proyectos").and_then(|v| v.as_array()).ok_or("proyectos.listar sin proyectos (lista)")?;
    let mut vistos = std::collections::HashSet::new();
    let mut out: Vec<Value> = vec![];
    let mut descartados = 0;
    for p in a {
        let t = |k: &str| p.get(k).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
        match (t("nombre"), t("ruta"), t("tipo")) {
            (Some(n), Some(r), Some(ti)) if TIPOS_PROYECTO.contains(&ti) && (r.starts_with('/') || r.starts_with("~/")) && !r.contains("/../")
                && n.chars().count() <= 200 && r.len() <= 4096 => {
                if out.len() < 500 && vistos.insert(r.to_string()) { out.push(json!({"nombre": n, "ruta": r, "tipo": ti})); }
            }
            _ => descartados += 1,
        }
    }
    out.sort_by_key(|p| p["nombre"].as_str().unwrap_or("").to_lowercase());
    Ok(json!({"proyectos": out, "descartados": descartados}))
}

// ---------------------------------------------------------------------------------------------------------------
// v1.6 — «¿Qué estoy viendo?» (contrato app-v1 §v1.6): `turno.vision` dice qué vio Jarvis, nunca la imagen ni el texto.
// ---------------------------------------------------------------------------------------------------------------
/// Fuentes de `turno.vision`: captura del portal (imagen, con o sin AT-SPI) o solo el texto de la ventana (AT-SPI).
pub const FUENTES_VISION: &[&str] = &["portal", "atspi"];
/// Herramientas de visión que llegan en `turno.agente`.
pub const HERRAMIENTAS_VISION: &[&str] = &["captura_pantalla", "leer_ventana"];
/// Solo un host (con puerto opcional): sin esquema, ruta, consulta, fragmento, credenciales ni espacios.
pub fn host_valido(h: &str) -> bool {
    !h.is_empty() && h.len() <= 253 && h.chars().all(|c| c.is_alphanumeric() || "-.:[]_".contains(c)) && !h.starts_with(['.', '-', ':'])
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Vision { pub turno_id: String, pub fuente: String, pub ancho: u64, pub alto: u64,
                    #[serde(skip_serializing_if = "Option::is_none")] pub app: Option<String>,
                    #[serde(skip_serializing_if = "Option::is_none")] pub url_host: Option<String> }
impl Vision {
    /// `turno.vision {turno_id, fuente: portal|atspi, ancho, alto, app?, url_host?}`. `atspi` = solo texto (ancho/alto 0);
    /// `portal` exige un tamaño > 0. `url_host` debe ser SOLO el host (si trae ruta o consulta se rechaza el evento).
    pub fn desde(d: &Value) -> Result<Vision, String> {
        let c = "turno.vision";
        let turno_id = d_txt_lleno(d, "turno_id", c, 200)?.to_string();
        let fuente = d_txt(d, "fuente", c)?;
        if !FUENTES_VISION.contains(&fuente) { return Err(format!("{c} fuente inválida {fuente}")); }
        let dim = |k: &str| d.get(k).and_then(|v| v.as_u64()).filter(|x| *x <= 100_000).ok_or(format!("{c} sin {k} (entero 0..100000)"));
        let (ancho, alto) = (dim("ancho")?, dim("alto")?);
        if fuente == "portal" && (ancho == 0 || alto == 0) { return Err(format!("{c} portal sin tamaño")); }
        let app = d_opt_txt(d, "app", c)?.map(str::trim).filter(|x| !x.is_empty()).map(|x| x.chars().take(120).collect::<String>());
        let url_host = d_opt_txt(d, "url_host", c)?.map(str::trim).filter(|x| !x.is_empty()).map(String::from);
        if let Some(h) = &url_host { if !host_valido(h) { return Err(format!("{c} url_host no es solo un host")); } }
        Ok(Vision { turno_id, fuente: fuente.into(), ancho, alto, app, url_host })
    }
}

// ---------------------------------------------------------------------------------------------------------------
// v1.7 — Eliminar archivos SOLO con confirmación (contrato app-v1 §v1.7): se mueven a la Papelera tras un clic real.
// ---------------------------------------------------------------------------------------------------------------
/// Tipos de elemento de `archivos.eliminar.solicitud`.
pub const TIPOS_ARCHIVO: &[&str] = &["archivo", "carpeta"];
/// Máximo de elementos por solicitud que la UI acepta.
pub const MAX_ARCHIVOS_ELIMINAR: usize = 500;
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ArchivoEliminar { pub ruta: String, pub tipo: String, pub tam_bytes: u64,
                             #[serde(skip_serializing_if = "Option::is_none")] pub n_items: Option<u64> }
/// `archivos.eliminar.solicitud`: Jarvis quiere mover a la Papelera estas rutas y espera la confirmación del usuario.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SolicitudEliminar { pub solicitud_id: String, pub nonce: String, pub motivo: String, pub archivos: Vec<ArchivoEliminar>, pub caduca_ts: f64 }
/// Ruta mostrable: absoluta o `~/…`, sin `..` como componente ni caracteres de control.
pub fn ruta_mostrable(r: &str) -> bool {
    (r.starts_with('/') || r.starts_with("~/") || r == "~") && r.len() <= 4096 && !r.split('/').any(|x| x == "..") && !r.chars().any(char::is_control)
}
impl SolicitudEliminar {
    pub fn desde(d: &Value) -> Result<SolicitudEliminar, String> {
        let c = "archivos.eliminar.solicitud";
        let solicitud_id = d_txt_lleno(d, "solicitud_id", c, 200)?.to_string();
        let nonce = d_txt_lleno(d, "nonce", c, 512)?.to_string();
        let motivo = d_txt(d, "motivo", c)?;
        if motivo.chars().count() > 2000 { return Err(format!("{c} motivo de más de 2000 caracteres")); }
        let a = d.get("archivos").and_then(|v| v.as_array()).ok_or(format!("{c} sin archivos (lista)"))?;
        if a.is_empty() || a.len() > MAX_ARCHIVOS_ELIMINAR { return Err(format!("{c} con {} archivos (1..{MAX_ARCHIVOS_ELIMINAR})", a.len())); }
        let mut vistos = std::collections::HashSet::new();
        let archivos = a.iter().enumerate().map(|(i, x)| {
            let ruta = d_txt_lleno(x, "ruta", c, 4096)?;
            if !ruta_mostrable(ruta) { return Err(format!("{c} archivo {i} con ruta inválida")); }
            if !vistos.insert(ruta.to_string()) { return Err(format!("{c} archivo {i} repetido")); }
            let tipo = d_txt(x, "tipo", c)?;
            if !TIPOS_ARCHIVO.contains(&tipo) { return Err(format!("{c} archivo {i} tipo inválido {tipo}")); }
            let tam_bytes = x.get("tam_bytes").and_then(|v| v.as_u64()).ok_or(format!("{c} archivo {i} sin tam_bytes (entero >= 0)"))?;
            let n_items = match x.get("n_items") { None | Some(Value::Null) => None,
                Some(v) => Some(v.as_u64().ok_or(format!("{c} archivo {i} n_items no es entero >= 0"))?) };
            Ok(ArchivoEliminar { ruta: ruta.into(), tipo: tipo.into(), tam_bytes, n_items })
        }).collect::<Result<Vec<_>, String>>()?;
        let caduca_ts = d.get("caduca_ts").and_then(|v| v.as_f64()).filter(|x| *x > 0.0 && x.is_finite()).ok_or(format!("{c} sin caduca_ts (ts > 0)"))?;
        Ok(SolicitudEliminar { solicitud_id, nonce, motivo: motivo.trim().into(), archivos, caduca_ts })
    }
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FalloEliminar { pub ruta: String, pub motivo: String }
/// Resultado de una eliminación (evento `archivos.eliminar.fin` y `resp` de `archivos.eliminar.responder`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ResultadoEliminar { pub eliminados: Vec<String>, pub fallidos: Vec<FalloEliminar> }
impl ResultadoEliminar {
    pub fn desde(d: &Value, c: &str) -> Result<ResultadoEliminar, String> {
        let el = d.get("eliminados").and_then(|v| v.as_array()).ok_or(format!("{c} sin eliminados (lista)"))?;
        let fa = match d.get("fallidos") { None | Some(Value::Null) => vec![], Some(v) => v.as_array().cloned().ok_or(format!("{c} fallidos no es una lista"))? };
        if el.len() + fa.len() > MAX_ARCHIVOS_ELIMINAR { return Err(format!("{c} con más de {MAX_ARCHIVOS_ELIMINAR} rutas")); }
        let eliminados = el.iter().map(|x| x.as_str().filter(|r| !r.trim().is_empty() && r.len() <= 4096).map(String::from)
            .ok_or(format!("{c} eliminados con una ruta que no es texto"))).collect::<Result<Vec<_>, String>>()?;
        let fallidos = fa.iter().enumerate().map(|(i, x)| Ok(FalloEliminar { ruta: d_txt_lleno(x, "ruta", c, 4096)?.into(),
            motivo: d_opt_txt(x, "motivo", c)?.map(|m| m.chars().take(200).collect()).unwrap_or_default() })
            .map_err(|e: String| format!("{e} (fallido {i})"))).collect::<Result<Vec<_>, String>>()?;
        Ok(ResultadoEliminar { eliminados, fallidos })
    }
}
/// Eventos `archivos.*`.
#[derive(Debug, Clone, PartialEq)]
pub enum Archivos {
    Solicitud(SolicitudEliminar),
    Fin { solicitud_id: String, resultado: ResultadoEliminar },
}
impl Archivos {
    /// Valida e interpreta un `archivos.*` del contrato; `Ok(None)` si es otro (versiones futuras).
    pub fn validar(nombre: &str, d: &Value) -> Result<Option<Archivos>, String> {
        Ok(Some(match nombre {
            "archivos.eliminar.solicitud" => Archivos::Solicitud(SolicitudEliminar::desde(d)?),
            "archivos.eliminar.fin" => Archivos::Fin { solicitud_id: d_txt_lleno(d, "solicitud_id", "archivos.eliminar.fin", 200)?.into(),
                                                       resultado: ResultadoEliminar::desde(d, "archivos.eliminar.fin")? },
            _ => return Ok(None),
        }))
    }
    pub fn desde(s: &Sobre) -> Option<Archivos> {
        if s.tipo != "evento" { return None; }
        Archivos::validar(&s.nombre, &s.datos).ok().flatten()
    }
}
/// Datos de `archivos.eliminar.responder` que manda la webview: SOLO `solicitud_id`, `nonce` y `aprobado` explícito
/// (nunca rutas: el backend mueve exactamente lo que pidió en la solicitud).
pub fn validar_responder_eliminar(d: &Value) -> Result<Value, String> {
    let c = "archivos.eliminar.responder";
    let id = d_txt_lleno(d, "solicitud_id", c, 200)?;
    let nonce = d_txt_lleno(d, "nonce", c, 512)?;
    let aprobado = d.get("aprobado").and_then(|v| v.as_bool()).ok_or(format!("{c} sin aprobado (bool)"))?;
    Ok(json!({"solicitud_id": id, "nonce": nonce, "aprobado": aprobado}))
}
/// `resp` de `archivos.eliminar.responder`: con aprobación `{eliminados, fallidos}` validados; al cancelar puede venir `{}`.
pub fn normalizar_resultado_eliminar(d: &Value) -> Result<Value, String> {
    if d.as_object().is_some_and(|o| o.is_empty()) || d.is_null() { return Ok(json!({})); }
    serde_json::to_value(ResultadoEliminar::desde(d, "archivos.eliminar.responder")?).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------------------------------------------
// v1.8 — Acompañante de reuniones (contrato app-v1 §v1.8): transcripción en vivo, notas, consejos y acta.
// ---------------------------------------------------------------------------------------------------------------
/// Hablantes de `reunion.transcripcion` («tu» = micrófono, «otros» = audio del sistema).
pub const HABLANTES_REUNION: &[&str] = &["tu", "otros"];
/// Tipos de `reunion.consejo`.
pub const TIPOS_CONSEJO: &[&str] = &["pregunta", "riesgo", "aclarar", "dato", "compromiso"];
/// Tope del título de una reunión (caracteres), igual que el backend.
pub const MAX_TITULO_REUNION: usize = 120;
/// Tope de un trozo de transcripción y de las notas que la UI acepta.
pub const MAX_SEGMENTO: usize = 4000;
pub const MAX_NOTAS: usize = 60_000;
/// Identificador corto del backend (`r-…`, `s-…`, `c-…`): no vacío, ≤ 64, solo `[A-Za-z0-9_.-]`.
pub fn id_corto(s: &str) -> bool { !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) }
fn d_id(d: &Value, k: &str, c: &str) -> Result<String, String> {
    let v = d_txt(d, k, c)?;
    if !id_corto(v) { return Err(format!("{c} {k} inválido")); }
    Ok(v.into())
}
fn d_num(d: &Value, k: &str, c: &str) -> Result<f64, String> {
    d.get(k).and_then(|v| v.as_f64()).filter(|x| x.is_finite() && *x >= 0.0).ok_or(format!("{c} sin {k} (número >= 0)"))
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FuentesReunion { pub mic: bool, pub sistema: bool }
/// `reunion.estado` (evento y `resp` de `reunion.estado`). Sin reunión basta `{"activa": false}`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EstadoReunion {
    #[serde(skip_serializing_if = "Option::is_none")] pub reunion_id: Option<String>,
    pub activa: bool,
    #[serde(skip_serializing_if = "Option::is_none")] pub titulo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub inicio_ts: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub fuentes: Option<FuentesReunion>,
    pub aviso_consentimiento: bool,
    #[serde(skip_serializing_if = "Option::is_none")] pub motivo_sistema: Option<String>,
}
impl EstadoReunion {
    /// Con `activa:true` exige `reunion_id`, `inicio_ts` > 0 y `fuentes {mic, sistema}`; el título (≤ 120) es opcional
    /// (la UI pone «Reunión»). `motivo_sistema` solo se acepta como texto corto (la UI explica `sin_monitor`/`monitor_caido`).
    pub fn desde(d: &Value) -> Result<EstadoReunion, String> {
        let c = "reunion.estado";
        if !d.is_object() { return Err(format!("{c} sin datos")); }
        let activa = d.get("activa").and_then(|v| v.as_bool()).ok_or(format!("{c} sin activa (bool)"))?;
        let reunion_id = match d.get("reunion_id") { None | Some(Value::Null) => None, Some(_) => Some(d_id(d, "reunion_id", c)?) };
        let titulo = d_opt_txt(d, "titulo", c)?.map(|t| t.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|t| !t.is_empty());
        if titulo.as_ref().is_some_and(|t| t.chars().count() > MAX_TITULO_REUNION) { return Err(format!("{c} titulo de más de {MAX_TITULO_REUNION} caracteres")); }
        let inicio_ts = match d.get("inicio_ts") { None | Some(Value::Null) => None, Some(_) => Some(d_num(d, "inicio_ts", c)?) };
        let fuentes = match d.get("fuentes") {
            None | Some(Value::Null) => None,
            Some(f) => Some(FuentesReunion { mic: f.get("mic").and_then(|v| v.as_bool()).ok_or(format!("{c} fuentes sin mic (bool)"))?,
                                             sistema: f.get("sistema").and_then(|v| v.as_bool()).ok_or(format!("{c} fuentes sin sistema (bool)"))? }),
        };
        let aviso_consentimiento = match d.get("aviso_consentimiento") { None | Some(Value::Null) => false,
            Some(v) => v.as_bool().ok_or(format!("{c} aviso_consentimiento no es bool"))? };
        let motivo_sistema = d_opt_txt(d, "motivo_sistema", c)?.filter(|m| !m.is_empty()).map(|m| m.chars().take(40).collect::<String>());
        if activa {
            if reunion_id.is_none() { return Err(format!("{c} activa sin reunion_id")); }
            if !inicio_ts.is_some_and(|t| t > 0.0) { return Err(format!("{c} activa sin inicio_ts (> 0)")); }
            if fuentes.is_none() { return Err(format!("{c} activa sin fuentes")); }
        }
        Ok(EstadoReunion { reunion_id, activa, titulo, inicio_ts, fuentes, aviso_consentimiento, motivo_sistema })
    }
}
/// `reunion.transcripcion`: un trozo transcrito de «tu» (micrófono) o de «otros» (audio del sistema).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SegmentoReunion { pub reunion_id: String, pub seg_id: String, pub hablante: String, pub texto: String, pub t_ini: f64, pub t_fin: f64 }
impl SegmentoReunion {
    pub fn desde(d: &Value) -> Result<SegmentoReunion, String> {
        let c = "reunion.transcripcion";
        let hablante = d_txt(d, "hablante", c)?;
        if !HABLANTES_REUNION.contains(&hablante) { return Err(format!("{c} hablante inválido {hablante}")); }
        let texto = d_txt_lleno(d, "texto", c, MAX_SEGMENTO)?.trim().to_string();
        let (t_ini, t_fin) = (d_num(d, "t_ini", c)?, d_num(d, "t_fin", c)?);
        if t_fin < t_ini { return Err(format!("{c} t_fin < t_ini")); }
        Ok(SegmentoReunion { reunion_id: d_id(d, "reunion_id", c)?, seg_id: d_id(d, "seg_id", c)?, hablante: hablante.into(), texto, t_ini, t_fin })
    }
}
/// `reunion.notas` (evento y `resp` de `reunion.notas`): markdown completo que sustituye al anterior.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NotasReunion { pub reunion_id: String, pub markdown: String, pub ts: f64 }
impl NotasReunion {
    pub fn desde(d: &Value) -> Result<NotasReunion, String> {
        let c = "reunion.notas";
        let markdown = d_txt(d, "markdown", c)?;
        if markdown.chars().count() > MAX_NOTAS { return Err(format!("{c} markdown de más de {MAX_NOTAS} caracteres")); }
        Ok(NotasReunion { reunion_id: d_id(d, "reunion_id", c)?, markdown: markdown.into(), ts: d_num(d, "ts", c)? })
    }
}
/// `reunion.consejo`: consejo breve y accionable (prioridad 1 = la más alta).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ConsejoReunion { pub reunion_id: String, pub consejo_id: String, pub tipo: String, pub texto: String, pub prioridad: u64 }
impl ConsejoReunion {
    pub fn desde(d: &Value) -> Result<ConsejoReunion, String> {
        let c = "reunion.consejo";
        let tipo = d_txt(d, "tipo", c)?;
        if !TIPOS_CONSEJO.contains(&tipo) { return Err(format!("{c} tipo inválido {tipo}")); }
        let texto = d_txt_lleno(d, "texto", c, 500)?.trim().to_string();
        let prioridad = d.get("prioridad").and_then(|v| v.as_u64()).filter(|p| (1..=3).contains(p)).ok_or(format!("{c} sin prioridad (entero 1..3)"))?;
        Ok(ConsejoReunion { reunion_id: d_id(d, "reunion_id", c)?, consejo_id: d_id(d, "consejo_id", c)?, tipo: tipo.into(), texto, prioridad })
    }
}
/// `reunion.fin`: acta escrita (`acta_ruta` vacía si no se pudo escribir), duración y nº de segmentos.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FinReunion { pub reunion_id: String, pub acta_ruta: String, pub duracion_s: f64, pub n_segmentos: u64,
                        #[serde(skip_serializing_if = "Option::is_none")] pub motivo: Option<String> }
/// Ruta del acta: vacía (no se pudo escribir) o mostrable (absoluta o `~/`, sin `..`).
pub fn acta_valida(r: &str) -> bool { r.is_empty() || ruta_mostrable(r) }
impl FinReunion {
    pub fn desde(d: &Value) -> Result<FinReunion, String> {
        let c = "reunion.fin";
        let acta_ruta = d_txt(d, "acta_ruta", c)?.trim();
        if !acta_valida(acta_ruta) { return Err(format!("{c} acta_ruta inválida")); }
        let n_segmentos = d.get("n_segmentos").and_then(|v| v.as_u64()).ok_or(format!("{c} sin n_segmentos (entero >= 0)"))?;
        let motivo = d_opt_txt(d, "motivo", c)?.filter(|m| !m.is_empty()).map(|m| m.chars().take(40).collect::<String>());
        Ok(FinReunion { reunion_id: d_id(d, "reunion_id", c)?, acta_ruta: acta_ruta.into(), duracion_s: d_num(d, "duracion_s", c)?, n_segmentos, motivo })
    }
}
/// Eventos `reunion.*`.
#[derive(Debug, Clone, PartialEq)]
pub enum Reunion {
    Estado(EstadoReunion),
    Transcripcion(SegmentoReunion),
    Notas(NotasReunion),
    Consejo(ConsejoReunion),
    Fin(FinReunion),
}
impl Reunion {
    /// Valida e interpreta un `reunion.*` del contrato; `Ok(None)` si es otro (versiones futuras).
    pub fn validar(nombre: &str, d: &Value) -> Result<Option<Reunion>, String> {
        Ok(Some(match nombre {
            "reunion.estado" => Reunion::Estado(EstadoReunion::desde(d)?),
            "reunion.transcripcion" => Reunion::Transcripcion(SegmentoReunion::desde(d)?),
            "reunion.notas" => Reunion::Notas(NotasReunion::desde(d)?),
            "reunion.consejo" => Reunion::Consejo(ConsejoReunion::desde(d)?),
            "reunion.fin" => Reunion::Fin(FinReunion::desde(d)?),
            _ => return Ok(None),
        }))
    }
    pub fn desde(s: &Sobre) -> Option<Reunion> {
        if s.tipo != "evento" { return None; }
        Reunion::validar(&s.nombre, &s.datos).ok().flatten()
    }
}
/// Datos de `reunion.iniciar` que manda la webview: solo `titulo` (espacios normalizados, ≤ 120); vacío → `{}`.
pub fn validar_iniciar_reunion(d: &Value) -> Result<Value, String> {
    let c = "reunion.iniciar";
    let t = d_opt_txt(d, "titulo", c)?.map(|t| t.split_whitespace().collect::<Vec<_>>().join(" ")).unwrap_or_default();
    if t.chars().count() > MAX_TITULO_REUNION { return Err(format!("{c} titulo de más de {MAX_TITULO_REUNION} caracteres")); }
    if t.chars().any(char::is_control) { return Err(format!("{c} titulo con caracteres de control")); }
    Ok(if t.is_empty() { json!({}) } else { json!({"titulo": t}) })
}
/// `resp` de `reunion.iniciar` → `{reunion_id}` validado.
pub fn normalizar_inicio_reunion(d: &Value) -> Result<Value, String> { Ok(json!({"reunion_id": d_id(d, "reunion_id", "reunion.iniciar")?})) }
/// `resp` de `reunion.terminar` → `{acta_ruta}` (vacía si no se pudo escribir).
pub fn normalizar_terminar_reunion(d: &Value) -> Result<Value, String> {
    let r = d_opt_txt(d, "acta_ruta", "reunion.terminar")?.unwrap_or("").trim();
    if !acta_valida(r) { return Err("reunion.terminar acta_ruta inválida".into()); }
    Ok(json!({"acta_ruta": r}))
}

// ---------------------------------------------------------------------------------------------------------------
// v1.9 — Artefactos, atención inmediata, preguntas, sistema y estudio de carpetas (contrato app-v1 §v1.9).
// ---------------------------------------------------------------------------------------------------------------
/// Tipos de artefacto (`artefacto.listo.tipo`).
pub const TIPOS_ARTEFACTO: &[&str] = &["pagina", "documento", "tabla", "diagrama"];
/// Formatos de artefacto: HTML autocontenido (se muestra en un iframe aislado) o Markdown (md.js).
pub const FORMATOS_ARTEFACTO: &[&str] = &["html", "md"];
/// Origen del artefacto: lo generó Jarvis (gemma4) o salió de una delegación a Claude Code.
pub const ORIGENES_ARTEFACTO: &[&str] = &["jarvis", "delegacion"];
/// Tope del contenido de `artefacto.leer` (bytes UTF-8), igual que el backend.
pub const MAX_ARTEFACTO: usize = 2 * 1024 * 1024;
/// Tope de una línea del bus que trae un artefacto (2 MB de contenido escapado en JSON). El resto de líneas: `MAX_LINEA`.
pub const MAX_LINEA_ARTEFACTO: usize = 6 * 1024 * 1024;
/// Máximo de artefactos que la UI lista.
pub const MAX_ARTEFACTOS: usize = 500;
/// Id de artefacto/solicitud del backend: no vacío, ≤ 128, solo `[A-Za-z0-9_.-]` (p. ej. `20261013-1530-informe`).
pub fn id_artefacto(s: &str) -> bool { !s.is_empty() && s.len() <= 128 && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) }

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Artefacto { pub artefacto_id: String, pub titulo: String, pub tipo: String, pub ruta: String, pub formato: String,
                       pub origen: String, pub bytes: u64,
                       #[serde(skip_serializing_if = "Option::is_none")] pub creado_ts: Option<f64> }
impl Artefacto {
    /// `artefacto.listo` (y cada entrada de `artefacto.listar`): id, título (1..300), tipo, ruta mostrable que acaba en
    /// `.html`/`.md` según el formato, origen y tamaño. `creado_ts` es opcional (la UI lo saca del id si falta).
    pub fn desde(d: &Value) -> Result<Artefacto, String> {
        let c = "artefacto.listo";
        let artefacto_id = d_txt(d, "artefacto_id", c)?;
        if !id_artefacto(artefacto_id) { return Err(format!("{c} artefacto_id inválido")); }
        let titulo = d_txt_lleno(d, "titulo", c, 300)?.split_whitespace().collect::<Vec<_>>().join(" ");
        let tipo = d_txt(d, "tipo", c)?;
        if !TIPOS_ARTEFACTO.contains(&tipo) { return Err(format!("{c} tipo inválido {tipo}")); }
        let formato = d_txt(d, "formato", c)?;
        if !FORMATOS_ARTEFACTO.contains(&formato) { return Err(format!("{c} formato inválido {formato}")); }
        let origen = d_txt(d, "origen", c)?;
        if !ORIGENES_ARTEFACTO.contains(&origen) { return Err(format!("{c} origen inválido {origen}")); }
        let ruta = d_txt_lleno(d, "ruta", c, 4096)?.trim();
        if !ruta_mostrable(ruta) { return Err(format!("{c} ruta inválida")); }
        let ext_ok = if formato == "html" { ruta.ends_with(".html") || ruta.ends_with(".htm") } else { ruta.ends_with(".md") || ruta.ends_with(".markdown") };
        if !ext_ok { return Err(format!("{c} la ruta no corresponde al formato {formato}")); }
        let bytes = d.get("bytes").and_then(|v| v.as_u64()).ok_or(format!("{c} sin bytes (entero >= 0)"))?;
        let creado_ts = match d.get("creado_ts") { None | Some(Value::Null) => None, Some(_) => Some(d_num(d, "creado_ts", c)?) };
        Ok(Artefacto { artefacto_id: artefacto_id.into(), titulo, tipo: tipo.into(), ruta: ruta.into(), formato: formato.into(),
                       origen: origen.into(), bytes, creado_ts })
    }
}
/// `resp` de `artefacto.listar` → `{"artefactos":[…]}` validados (las entradas mal formadas o repetidas se descartan), del más
/// reciente al más antiguo (por `creado_ts` o, si falta, por el id `AAAAMMDD-HHMM-…`). Acepta la lista en `artefactos` o `items`.
pub fn normalizar_artefactos(d: &Value) -> Result<Value, String> {
    let l = d.get("artefactos").or_else(|| d.get("items")).and_then(|v| v.as_array()).ok_or("artefacto.listar sin artefactos (lista)")?;
    let mut vistos = std::collections::HashSet::new();
    let mut v: Vec<Artefacto> = l.iter().filter_map(|x| Artefacto::desde(x).ok()).filter(|a| vistos.insert(a.artefacto_id.clone())).collect();
    v.sort_by(|a, b| {
        let k = |x: &Artefacto| (x.creado_ts.unwrap_or(0.0), x.artefacto_id.clone());
        let (ka, kb) = (k(a), k(b));
        kb.0.partial_cmp(&ka.0).unwrap_or(std::cmp::Ordering::Equal).then(kb.1.cmp(&ka.1))
    });
    v.truncate(MAX_ARTEFACTOS);
    Ok(json!({"artefactos": v}))
}
/// Datos de `artefacto.leer` que manda la webview: solo `artefacto_id` validado.
pub fn validar_leer_artefacto(d: &Value) -> Result<Value, String> {
    let id = d_txt(d, "artefacto_id", "artefacto.leer")?;
    if !id_artefacto(id) { return Err("artefacto.leer artefacto_id inválido".into()); }
    Ok(json!({"artefacto_id": id}))
}
/// `resp` de `artefacto.leer` → `{contenido}` (texto ≤ 2 MB).
pub fn normalizar_leer_artefacto(d: &Value) -> Result<Value, String> {
    let t = d_txt(d, "contenido", "artefacto.leer")?;
    if t.len() > MAX_ARTEFACTO { return Err(format!("artefacto.leer contenido de más de {MAX_ARTEFACTO} bytes")); }
    Ok(json!({"contenido": t}))
}
/// Eventos `artefacto.*`.
#[derive(Debug, Clone, PartialEq)]
pub enum ArtefactoEv { Listo(Artefacto) }
impl ArtefactoEv {
    pub fn validar(nombre: &str, d: &Value) -> Result<Option<ArtefactoEv>, String> {
        Ok(Some(match nombre { "artefacto.listo" => ArtefactoEv::Listo(Artefacto::desde(d)?), _ => return Ok(None) }))
    }
    pub fn desde(s: &Sobre) -> Option<ArtefactoEv> { if s.tipo != "evento" { return None; } ArtefactoEv::validar(&s.nombre, &s.datos).ok().flatten() }
}

/// Solicitudes que piden la atención inmediata del usuario (`atencion.requerida.tipo`; se acepta el nombre del evento o su
/// primer segmento: `delegacion.solicitud` ≡ `delegacion`, `turno.pregunta` ≡ `pregunta`).
pub const TIPOS_ATENCION: &[&str] = &["delegacion", "archivos", "sistema", "estudio", "pregunta", "flujo"];
/// `delegacion.solicitud` → `delegacion`, `archivos.eliminar.solicitud` → `archivos`, `turno.pregunta` → `pregunta`…
pub fn clase_atencion(tipo: &str) -> String {
    let t = tipo.trim();
    if t == "turno.pregunta" || t == "pregunta" { return "pregunta".into(); }
    t.split('.').next().unwrap_or("").to_string()
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Atencion { pub tipo: String, pub clase: String, pub ref_id: String, pub titulo: String }
impl Atencion {
    /// `atencion.requerida {tipo, ref_id, titulo}`: tipo conocido (o desconocido pero corto: versiones futuras), ref_id ≤ 200.
    pub fn desde(d: &Value) -> Result<Atencion, String> {
        let c = "atencion.requerida";
        let tipo = d_txt_lleno(d, "tipo", c, 64)?.trim().to_string();
        if !tipo.chars().all(|x| x.is_ascii_alphanumeric() || "._-".contains(x)) { return Err(format!("{c} tipo inválido")); }
        let ref_id = d_txt_lleno(d, "ref_id", c, 200)?.trim().to_string();
        let titulo = d_txt(d, "titulo", c)?.split_whitespace().collect::<Vec<_>>().join(" ");
        if titulo.chars().count() > 300 { return Err(format!("{c} titulo de más de 300 caracteres")); }
        Ok(Atencion { clase: clase_atencion(&tipo), tipo, ref_id, titulo })
    }
}

/// `turno.pregunta`: Jarvis necesita un dato para seguir (opciones ≤ 4, respuesta simple o múltiple, campo libre).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Pregunta { pub turno_id: String, pub pregunta_id: String, pub pregunta: String, pub opciones: Vec<String>, pub multiple: bool, pub libre: bool,
                      /// v1.10 B: quién pregunta (`"flujo"`: un parámetro o un «¿sigo?» de un flujo de trabajo). Aditivo.
                      #[serde(skip_serializing_if = "Option::is_none")] pub origen: Option<String> }
/// Valores de `turno.pregunta.origen` (esquema: `enum ["flujo"]`; uno desconocido se ignora).
pub const ORIGENES_PREGUNTA: &[&str] = &["flujo"];
pub const MAX_OPCIONES: usize = 4;
impl Pregunta {
    pub fn desde(d: &Value) -> Result<Pregunta, String> {
        let c = "turno.pregunta";
        let turno_id = d_txt_lleno(d, "turno_id", c, 200)?.to_string();
        let pregunta_id = d_txt(d, "pregunta_id", c)?;
        if !id_artefacto(pregunta_id) { return Err(format!("{c} pregunta_id inválido")); }
        let pregunta = d_txt_lleno(d, "pregunta", c, 1000)?.trim().to_string();
        let opciones = match d.get("opciones") {
            None | Some(Value::Null) => vec![],
            Some(v) => v.as_array().ok_or(format!("{c} opciones no es una lista"))?.iter()
                .map(|o| o.as_str().map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|s| !s.is_empty() && s.chars().count() <= 200)
                    .ok_or(format!("{c} opción vacía, larga o que no es texto"))).collect::<Result<Vec<_>, String>>()?,
        };
        if opciones.len() > MAX_OPCIONES { return Err(format!("{c} con más de {MAX_OPCIONES} opciones")); }
        let mut vistas = std::collections::HashSet::new();
        if !opciones.iter().all(|o| vistas.insert(o.to_lowercase())) { return Err(format!("{c} opciones repetidas")); }
        let b = |k: &str, def: bool| match d.get(k) { None | Some(Value::Null) => Ok(def), Some(v) => v.as_bool().ok_or(format!("{c} {k} no es bool")) };
        let multiple = b("multiple", false)?;
        // sin opciones el campo libre es la única forma de responder: se fuerza
        let libre = b("libre", true)? || opciones.is_empty();
        let multiple = multiple && !opciones.is_empty();
        let origen = d_opt_txt(d, "origen", c)?.filter(|o| ORIGENES_PREGUNTA.contains(o)).map(String::from);
        Ok(Pregunta { turno_id, pregunta_id: pregunta_id.into(), pregunta, opciones, multiple, libre, origen })
    }
}
/// Datos de `pregunta.responder`: solo `pregunta_id` y `respuesta` (texto 1..2000, o lista de 1..4 textos ≤ 200 sin repetir).
pub fn validar_responder_pregunta(d: &Value) -> Result<Value, String> {
    let c = "pregunta.responder";
    let id = d_txt(d, "pregunta_id", c)?;
    if !id_artefacto(id) { return Err(format!("{c} pregunta_id inválido")); }
    let limpio = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let r = match d.get("respuesta") {
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() || t.chars().count() > 2000 || t.chars().any(|x| x.is_control() && x != '\n' && x != '\t') { return Err(format!("{c} respuesta vacía o de más de 2000 caracteres")); }
            json!(t)
        }
        Some(Value::Array(a)) => {
            if a.is_empty() || a.len() > MAX_OPCIONES { return Err(format!("{c} con {} opciones elegidas (1..{MAX_OPCIONES})", a.len())); }
            let mut vistas = std::collections::HashSet::new();
            let v = a.iter().map(|x| x.as_str().map(limpio).filter(|s| !s.is_empty() && s.chars().count() <= 200 && vistas.insert(s.clone()))
                .ok_or(format!("{c} opción elegida inválida"))).collect::<Result<Vec<_>, String>>()?;
            json!(v)
        }
        _ => return Err(format!("{c} sin respuesta (texto o lista)")),
    };
    Ok(json!({"pregunta_id": id, "respuesta": r}))
}

/// Ajustes del sistema que la app sabe nombrar (la lista blanca la aplica el backend; uno desconocido se muestra tal cual).
pub const AJUSTES_SISTEMA: &[&str] = &["volumen_salida", "volumen_entrada", "silenciar", "brillo", "tema", "luz_nocturna", "no_molestar"];
/// Valor de un ajuste: número, booleano, texto corto o `null` (desconocido).
fn valor_ajuste(d: &Value, k: &str, c: &str) -> Result<Value, String> {
    match d.get(k) {
        None | Some(Value::Null) => Ok(Value::Null),
        Some(v @ Value::Bool(_)) => Ok(v.clone()),
        Some(v @ Value::Number(n)) if n.as_f64().is_some_and(f64::is_finite) => Ok(v.clone()),
        Some(Value::String(s)) if s.chars().count() <= 64 && !s.chars().any(char::is_control) => Ok(json!(s.trim())),
        _ => Err(format!("{c} {k} inválido (número, bool o texto ≤ 64)")),
    }
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SolicitudSistema { pub solicitud_id: String, pub nonce: String, pub ajuste: String, pub valor_actual: Value, pub valor_nuevo: Value, pub caduca_ts: f64 }
impl SolicitudSistema {
    pub fn desde(d: &Value) -> Result<SolicitudSistema, String> {
        let c = "sistema.cambio.solicitud";
        let ajuste = d_txt(d, "ajuste", c)?;
        if !id_corto(ajuste) { return Err(format!("{c} ajuste inválido")); }
        let valor_nuevo = valor_ajuste(d, "valor_nuevo", c)?;
        if valor_nuevo.is_null() { return Err(format!("{c} sin valor_nuevo")); }
        let caduca_ts = d.get("caduca_ts").and_then(|v| v.as_f64()).filter(|x| *x > 0.0 && x.is_finite()).ok_or(format!("{c} sin caduca_ts (ts > 0)"))?;
        Ok(SolicitudSistema { solicitud_id: d_txt_lleno(d, "solicitud_id", c, 200)?.into(), nonce: d_txt_lleno(d, "nonce", c, 512)?.into(),
                              ajuste: ajuste.into(), valor_actual: valor_ajuste(d, "valor_actual", c)?, valor_nuevo, caduca_ts })
    }
}
/// `sistema.cambio.fin {ok, valor, solicitud_id?, ajuste?, motivo?}` (y `resp` de `sistema.cambio.responder` al aprobar).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FinSistema { pub ok: bool, pub valor: Value,
                        #[serde(skip_serializing_if = "Option::is_none")] pub solicitud_id: Option<String>,
                        #[serde(skip_serializing_if = "Option::is_none")] pub ajuste: Option<String>,
                        #[serde(skip_serializing_if = "Option::is_none")] pub motivo: Option<String> }
impl FinSistema {
    pub fn desde(d: &Value, c: &str) -> Result<FinSistema, String> {
        let ok = d.get("ok").and_then(|v| v.as_bool()).ok_or(format!("{c} sin ok (bool)"))?;
        let solicitud_id = d_opt_txt(d, "solicitud_id", c)?.filter(|s| !s.is_empty()).map(String::from);
        if solicitud_id.as_ref().is_some_and(|s| s.chars().count() > 200) { return Err(format!("{c} solicitud_id demasiado largo")); }
        let ajuste = d_opt_txt(d, "ajuste", c)?.filter(|s| id_corto(s)).map(String::from);
        let motivo = d_opt_txt(d, "motivo", c)?.filter(|m| !m.is_empty()).map(|m| m.chars().take(200).collect::<String>());
        Ok(FinSistema { ok, valor: valor_ajuste(d, "valor", c)?, solicitud_id, ajuste, motivo })
    }
}
/// Datos de `sistema.cambio.responder` y `estudio.responder`: SOLO `solicitud_id`, `nonce` y `aprobado` explícito.
pub fn validar_responder_solicitud(d: &Value, c: &str) -> Result<Value, String> {
    let id = d_txt_lleno(d, "solicitud_id", c, 200)?;
    let nonce = d_txt_lleno(d, "nonce", c, 512)?;
    let aprobado = d.get("aprobado").and_then(|v| v.as_bool()).ok_or(format!("{c} sin aprobado (bool)"))?;
    Ok(json!({"solicitud_id": id, "nonce": nonce, "aprobado": aprobado}))
}
/// `resp` de `sistema.cambio.responder`: `{}` (cancelada o el resultado llega en `sistema.cambio.fin`) o `{ok, valor}`.
pub fn normalizar_resp_sistema(d: &Value) -> Result<Value, String> {
    if d.is_null() || d.as_object().is_some_and(|o| o.is_empty() || !o.contains_key("ok")) { return Ok(json!({})); }
    serde_json::to_value(FinSistema::desde(d, "sistema.cambio.responder")?).map_err(|e| e.to_string())
}
/// Eventos `sistema.*`.
#[derive(Debug, Clone, PartialEq)]
pub enum SistemaEv { Solicitud(SolicitudSistema), Fin(FinSistema) }
impl SistemaEv {
    pub fn validar(nombre: &str, d: &Value) -> Result<Option<SistemaEv>, String> {
        Ok(Some(match nombre {
            "sistema.cambio.solicitud" => SistemaEv::Solicitud(SolicitudSistema::desde(d)?),
            "sistema.cambio.fin" => SistemaEv::Fin(FinSistema::desde(d, "sistema.cambio.fin")?),
            _ => return Ok(None),
        }))
    }
    pub fn desde(s: &Sobre) -> Option<SistemaEv> { if s.tipo != "evento" { return None; } SistemaEv::validar(&s.nombre, &s.datos).ok().flatten() }
}

/// `estudio.solicitud`: inventario rápido de `~` y aprobación antes de estudiar nada.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SolicitudEstudio { pub solicitud_id: String, pub nonce: String, pub n_archivos: u64, pub bytes: u64, pub n_proyectos: u64, pub eta_min: f64, pub caduca_ts: f64,
                              /// v1.10: carpetas para elegir (ausente en un backend v1.9) y resumen de lo excluido.
                              #[serde(skip_serializing_if = "Option::is_none")] pub carpetas: Option<Vec<CarpetaEstudio>>,
                              #[serde(skip_serializing_if = "Vec::is_empty")] pub excluidas_resumen: Vec<Exclusion> }
impl SolicitudEstudio {
    pub fn desde(d: &Value) -> Result<SolicitudEstudio, String> {
        let c = "estudio.solicitud";
        let u = |k: &str| d.get(k).and_then(|v| v.as_u64()).ok_or(format!("{c} sin {k} (entero >= 0)"));
        let caduca_ts = d.get("caduca_ts").and_then(|v| v.as_f64()).filter(|x| *x > 0.0 && x.is_finite()).ok_or(format!("{c} sin caduca_ts (ts > 0)"))?;
        Ok(SolicitudEstudio { solicitud_id: d_txt_lleno(d, "solicitud_id", c, 200)?.into(), nonce: d_txt_lleno(d, "nonce", c, 512)?.into(),
                              n_archivos: u("n_archivos")?, bytes: u("bytes")?, n_proyectos: u("n_proyectos")?, eta_min: d_num(d, "eta_min", c)?, caduca_ts,
                              carpetas: carpetas_estudio(d)?, excluidas_resumen: excluidas_resumen(d) })
    }
}
/// `estudio.progreso {fase, hechos, total, actual?, pausado}` (también la `resp` de `estudio.estado` con estudio en curso).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ProgresoEstudio { pub fase: String, pub hechos: u64, pub total: u64,
                             #[serde(skip_serializing_if = "Option::is_none")] pub actual: Option<String>, pub pausado: bool }
impl ProgresoEstudio {
    /// `actual` debe ser una ruta RELATIVA (sin `/` inicial, `~` ni `..`); si no lo es se descarta (el resto del evento vale).
    pub fn desde(d: &Value) -> Result<ProgresoEstudio, String> {
        let c = "estudio.progreso";
        let fase = d_txt(d, "fase", c)?;
        if !id_corto(fase) { return Err(format!("{c} fase inválida")); }
        let hechos = d.get("hechos").and_then(|v| v.as_u64()).ok_or(format!("{c} sin hechos (entero >= 0)"))?;
        let total = d.get("total").and_then(|v| v.as_u64()).ok_or(format!("{c} sin total (entero >= 0)"))?;
        let actual = d_opt_txt(d, "actual", c)?.map(str::trim)
            .filter(|r| !r.is_empty() && r.len() <= 4096 && !r.starts_with('/') && !r.starts_with('~') && !r.split('/').any(|x| x == "..") && !r.chars().any(char::is_control))
            .map(String::from);
        let pausado = match d.get("pausado") { None | Some(Value::Null) => false, Some(v) => v.as_bool().ok_or(format!("{c} pausado no es bool"))? };
        Ok(ProgresoEstudio { fase: fase.into(), hechos: if total > 0 { hechos.min(total) } else { hechos }, total, actual, pausado })
    }
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FinEstudio { pub n_archivos: u64, pub n_proyectos: u64, pub n_fragmentos: u64, pub duracion_s: f64,
                        #[serde(skip_serializing_if = "Option::is_none")] pub motivo: Option<String>,
                        /// v1.10 (backend real): `ok|cancelado|error` (antes la app miraba `motivo: "cancelado"`, que el backend no manda).
                        #[serde(skip_serializing_if = "Option::is_none")] pub resultado: Option<String> }
pub const RESULTADOS_ESTUDIO: &[&str] = &["ok", "cancelado", "error"];
impl FinEstudio {
    pub fn desde(d: &Value) -> Result<FinEstudio, String> {
        let c = "estudio.fin";
        let u = |k: &str| d.get(k).and_then(|v| v.as_u64()).ok_or(format!("{c} sin {k} (entero >= 0)"));
        let motivo = d_opt_txt(d, "motivo", c)?.filter(|m| id_corto(m)).map(String::from);
        let resultado = match d_opt_txt(d, "resultado", c)? {
            None => None,
            Some(r) if RESULTADOS_ESTUDIO.contains(&r) => Some(r.to_string()),
            Some(r) => return Err(format!("{c} resultado inválido {r}")),
        };
        Ok(FinEstudio { n_archivos: u("n_archivos")?, n_proyectos: u("n_proyectos")?, n_fragmentos: u("n_fragmentos")?, duracion_s: d_num(d, "duracion_s", c)?, motivo, resultado })
    }
}
/// `resp` de `estudio.estado` → `{activo:false}` o `{activo:true, …progreso}` (acepta el progreso directamente o en `progreso`).
pub fn normalizar_estado_estudio(d: &Value) -> Result<Value, String> {
    let p = d.get("progreso").filter(|v| v.is_object()).unwrap_or(d);
    let activo = d.get("activo").and_then(|v| v.as_bool()).unwrap_or_else(|| p.get("fase").and_then(|v| v.as_str()).is_some_and(|f| !["inactivo", "fin", "ninguno"].contains(&f)));
    if !activo || p.get("fase").is_none() { return Ok(json!({"activo": false})); }
    let mut v = serde_json::to_value(ProgresoEstudio::desde(p)?).map_err(|e| e.to_string())?;
    v["activo"] = json!(true);
    Ok(v)
}
/// Eventos `estudio.*`.
#[derive(Debug, Clone, PartialEq)]
pub enum EstudioEv { Solicitud(SolicitudEstudio), Progreso(ProgresoEstudio), Fin(FinEstudio) }
impl EstudioEv {
    pub fn validar(nombre: &str, d: &Value) -> Result<Option<EstudioEv>, String> {
        Ok(Some(match nombre {
            "estudio.solicitud" => EstudioEv::Solicitud(SolicitudEstudio::desde(d)?),
            "estudio.progreso" => EstudioEv::Progreso(ProgresoEstudio::desde(d)?),
            "estudio.fin" => EstudioEv::Fin(FinEstudio::desde(d)?),
            _ => return Ok(None),
        }))
    }
    pub fn desde(s: &Sobre) -> Option<EstudioEv> { if s.tipo != "evento" { return None; } EstudioEv::validar(&s.nombre, &s.datos).ok().flatten() }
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
    /// v1.6: lo que vio Jarvis para responder (fuente, tamaño, app y host; nunca la imagen ni el texto).
    Vision(Vision),
    /// v1.9: Jarvis pregunta algo que le falta para actuar.
    Pregunta(Pregunta),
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
            "turno.vision" => Turno::Vision(Vision::desde(d).ok()?),
            "turno.pregunta" => Turno::Pregunta(Pregunta::desde(d).ok()?),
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
    // v1.9: solo la `resp` de `artefacto.leer` puede pasar de 64 KiB (contenido ≤ 2 MB)
    if l.len() > MAX_LINEA_ARTEFACTO { return Err("línea > 6 MiB".into()); }
    let mut s: Sobre = serde_json::from_str(l).map_err(|e| e.to_string())?;
    // v1.16: la lista de medios (≤ 200 con rutas y títulos) también puede pasar de 64 KiB
    if l.len() > MAX_LINEA && !(s.tipo == "resp" && (s.nombre == "artefacto.leer" || s.nombre == "medios.lista")) { return Err("línea > 64 KiB".into()); }
    validar(&s)?;
    // v1.18: la página nueva llega a la webview ya normalizada (la misma forma que en `navegacion.lista`, sin el texto completo)
    if s.tipo == "evento" && s.nombre == "navegacion.nueva" { s.datos = normalizar_nueva_nav(&s.datos)?; }
    // v1.19: estado, pista y tarjeta de la escucha llegan normalizados (recortados, URLs http/https, sin campos de más)
    if s.tipo == "evento" && s.nombre.starts_with("escucha.") { if let Some(d) = normalizar_evento_escucha(&s.nombre, &s.datos)? { s.datos = d; } }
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
                    "suscribir":["estado.*","tts.*","turno.*","enrolamiento.*","memoria.*","delegacion.*","archivos.*","reunion.*",
                                  "artefacto.*","atencion.*","sistema.*","estudio.*","flujo.*","palabra.*","tarea.*","ejecutor.*", "conversacion.*",
                                  // v1.16: galería y pantalla flotante
                                  "medios.*","holo.*",
                                  // v1.18: memoria de navegación
                                  "navegacion.*",
                                  // v1.19: escucha lo que suena (estado, pistas, tarjetas)
                                  "escucha.*"]}}).to_string()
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
    /// v1.17: intentos de conexión fallidos seguidos (0 al conectar); con `FALLOS_APAGADO` la app dice «Jarvis está apagado».
    fallos: AtomicU32,
}
impl Conexion {
    pub fn fallos(&self) -> u32 { self.fallos.load(Ordering::SeqCst) }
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
    /// v1.4: solicitud, progreso o fin de una delegación a Claude Code.
    Delegacion(Delegacion),
    /// v1.7: solicitud o fin de una eliminación (a la Papelera) con confirmación.
    Archivos(Archivos),
    /// v1.8: estado, transcripción, notas, consejo o fin de una reunión.
    Reunion(Reunion),
    /// v1.9: artefacto listo para ver.
    Artefacto(ArtefactoEv),
    /// v1.9: una solicitud necesita al usuario (la app se trae al frente).
    Atencion(Atencion),
    /// v1.9: cambio de un ajuste del sistema (solicitud / fin).
    Sistema(SistemaEv),
    /// v1.9: estudio de carpetas (solicitud / progreso / fin).
    Estudio(EstudioEv),
    /// v1.10: flujo de trabajo (borrador / progreso / fin).
    Flujo(FlujoEv),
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
                         else if let Some(e) = Enrolamiento::desde(s) { out.push(Aviso::Enrolamiento(e)) }
                         else if let Some(e) = Delegacion::desde(s) { out.push(Aviso::Delegacion(e)) }
                         else if let Some(e) = Archivos::desde(s) { out.push(Aviso::Archivos(e)) }
                         else if let Some(e) = Reunion::desde(s) { out.push(Aviso::Reunion(e)) }
                         else if let Some(e) = ArtefactoEv::desde(s) { out.push(Aviso::Artefacto(e)) }
                         else if let Some(e) = SistemaEv::desde(s) { out.push(Aviso::Sistema(e)) }
                         else if let Some(e) = EstudioEv::desde(s) { out.push(Aviso::Estudio(e)) }
                         else if let Some(e) = FlujoEv::desde(s) { out.push(Aviso::Flujo(e)) }
                         else if s.nombre == "atencion.requerida" { if let Ok(a) = Atencion::desde(d) { out.push(Aviso::Atencion(a)) } },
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
                con.fallos.store(0, Ordering::SeqCst);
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
            Err(e) => {
                let n = con.fallos.fetch_add(1, Ordering::SeqCst) + 1;
                // sin ruido: el primero y luego cada 12 (con 5 s entre intentos, ~1 por minuto)
                if n == 1 || n % 12 == 0 { log(format!("sin bus ({e}); intento {n}, reintento en {:?}", espera)); }
                avisar(false, &mut on_con);
            }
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
                 grafo: (Vec<Value>, Vec<Value>),
                 /// v1.4: delegaciones a Claude Code simuladas
                 deleg: DelegSim,
                 /// v1.7: solicitud de eliminación pendiente de confirmar y contador
                 elim: Option<ElimPendSim>, n_elim: u64,
                 /// v1.8: reunión simulada en curso (sus eventos van en la cola de la delegación)
                 reu: Option<ReuSim>, n_reu: u64 }

/// Inserta en una cola ordenada por tiempo (la reunión comparte cola con la delegación y pueden solaparse).
fn encolar(c: &mut VecDeque<(u64, &'static str, Value)>, t: u64, n: &'static str, d: Value) {
    let i = c.iter().position(|(tt, _, _)| *tt > t).unwrap_or(c.len());
    c.insert(i, (t, n, d));
}
/// Reunión simulada (v1.8).
struct ReuSim { id: String, titulo: String, inicio_ts: f64, t0: u64, n_seg: u64, notas: String }
/// Guion de la reunión simulada: (segundo, hablante, texto). El bus falso usa uno equivalente (~2 min).
pub const GUION_REUNION: &[(u64, &str, &str)] = &[
    (2, "otros", "Bueno, empecemos. La idea hoy es cerrar la fecha del lanzamiento del módulo de pagos."),
    (6, "tu", "Perfecto. Por mi lado el backend está listo, falta la integración con la pasarela."),
    (11, "otros", "¿Y las pruebas con el banco? La semana pasada quedaron pendientes."),
    (16, "tu", "Las corrimos el lunes; fallaron dos casos de reembolso parcial."),
    (21, "otros", "Entonces no podemos salir el quince. Propongo el veintidós."),
    (26, "tu", "El veintidós me parece bien si alguien se encarga de los reembolsos esta semana."),
    (32, "otros", "Lo puede ver Carla, pero hay que confirmarlo con ella."),
    (38, "tu", "Vale. ¿El presupuesto de la campaña sigue siendo el mismo?"),
    (44, "otros", "Sí, aunque marketing pidió un diez por ciento más para redes."),
    (50, "tu", "Necesito el desglose antes de aprobar eso."),
];

/// Solicitud de eliminación pendiente de confirmar (simulador, v1.7).
struct ElimPendSim { id: String, nonce: String, caduca_ts: f64, archivos: Vec<Value> }

/// Solicitud de delegación pendiente de confirmar (simulador).
struct SolPendSim { id: String, nonce: String, caduca_ts: f64, titulo: String, slug: String, destino: Value }
/// Delegaciones simuladas (v1.4): una pendiente, una en curso (con su propia cola de eventos, para que `turno.cancelar` y
/// la conversación no la toquen) y el historial.
#[derive(Default)]
struct DelegSim { n: u64, pendiente: Option<SolPendSim>, en_curso: Option<Value>, cola: VecDeque<(u64, &'static str, Value)>,
                  historial: Vec<Value>, herramientas: u32 }

/// Segundos UNIX (reloj de pared; `caduca_ts` y `fecha` de las delegaciones).
pub fn ahora_ts() -> f64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64() }
/// `AAAAMMDD-HHMM` en hora local (para la rama `jarvis/<slug>-<AAAAMMDD-HHMM>`).
pub fn sello_local() -> String {
    let t = unsafe { libc::time(std::ptr::null_mut()) };
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&t, &mut tm) };
    format!("{:04}{:02}{:02}-{:02}{:02}", tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday, tm.tm_hour, tm.tm_min)
}
const VACIAS_SLUG: &[&str] = &["un", "una", "unos", "el", "la", "los", "las", "de", "del", "que", "en", "para", "con", "y", "me", "mi", "por", "favor",
    "jarvis", "desarrolla", "desarrollame", "desarrollar", "programa", "programame", "programar", "crea", "creame", "crear", "hazme", "haz",
    "claude", "code", "pequena", "pequeno", "simple", "caduca", "rapido", "rapida", "repo", "proyecto"];
/// Slug ASCII de una descripción (máx. 4 palabras significativas): «Desarróllame un conversor de monedas» → `conversor-monedas`.
pub fn slug_de(t: &str) -> String {
    let plano: String = t.to_lowercase().chars().map(|c| match c { 'á' | 'à' | 'ä' => 'a', 'é' | 'è' | 'ë' => 'e', 'í' | 'ì' | 'ï' => 'i',
        'ó' | 'ò' | 'ö' => 'o', 'ú' | 'ù' | 'ü' => 'u', 'ñ' => 'n', c if c.is_ascii_alphanumeric() => c, _ => ' ' }).collect();
    let p: Vec<&str> = plano.split_whitespace().filter(|w| !VACIAS_SLUG.contains(w)).take(4).collect();
    if p.is_empty() { "tarea".into() } else { p.join("-") }
}
/// Título legible de una petición: sin el verbo inicial ni «Jarvis», con mayúscula y sin punto final (máx. 80).
pub fn titulo_de(t: &str) -> String {
    let mut w: Vec<&str> = t.split_whitespace().collect();
    let fuera = |x: &str| { let l = x.to_lowercase(); let l = l.trim_matches(|c: char| !c.is_alphanumeric());
        ["jarvis", "desarrolla", "desarróllame", "desarrollame", "programa", "prográmame", "programame", "crea", "créame", "creame", "hazme", "haz",
         "por", "favor", "con", "claude", "code", "un", "una", "en"].contains(&l) };
    while w.first().is_some_and(|x| fuera(x)) { w.remove(0); }
    let s = w.join(" ");
    let s = s.trim_end_matches(['.', '!', '?', ',']).trim();
    let mut c = s.chars();
    let t: String = match c.next() { Some(f) => f.to_uppercase().chain(c).collect(), None => "Tarea de desarrollo".into() };
    if t.chars().count() > 80 { format!("{}…", t.chars().take(79).collect::<String>()) } else { t }
}
/// Instrucción de ejemplo (la real la redacta gemma4 en el backend).
pub fn instruccion_ejemplo(desc: &str, nuevo: bool) -> String {
    format!("## Objetivo\n{desc}\n\n## Alcance\n- {}\n- Código claro, comentado en español, y un `README.md` con cómo ejecutarlo.\n- Pruebas automáticas de lo principal.\n\n\
## Criterios de aceptación\n1. Se ejecuta siguiendo el README, sin pasos manuales ocultos.\n2. Las pruebas pasan (`pytest -q` o el equivalente del lenguaje).\n\
3. Cada paso relevante queda en un commit con mensaje en español.\n\n## Reglas\n- Trabaja **solo en este directorio**.\n\
- Haz commits en la rama actual; **no hagas push ni merge**.\n- Termina con un resumen en español de lo hecho y cómo probarlo.",
        if nuevo { "Proyecto nuevo desde cero (el directorio está vacío salvo el commit inicial)." } else { "Cambios acotados sobre el código existente; no reorganices lo que no haga falta." })
}
/// Repos de ejemplo de `proyectos.listar` (simulador y bus falso).
pub fn proyectos_ejemplo() -> Vec<Value> {
    [("aybar-front-web", "~/aybar/aybar-front-web", "repo"), ("hermes", "~/jarvis-personal/hermes", "repo"),
     ("jarvis-app", "~/jarvis-personal/wt-app", "repo"), ("rust-bench", "~/jarvis-personal/rust-bench", "repo"),
     ("conversor-monedas", "~/jarvis-proyectos/conversor-monedas", "jarvis"), ("notas-cli", "~/jarvis-proyectos/notas-cli", "jarvis")]
        .iter().map(|(n, r, t)| json!({"nombre": n, "ruta": r, "tipo": t})).collect()
}

/// Elementos de ejemplo de una solicitud de eliminación (v1.7, simulador y bus falso): un archivo grande, una carpeta con
/// 37 elementos, un archivo pequeño y uno que «ya no existe» al confirmar (para ver un fallido).
pub fn archivos_eliminar_ejemplo() -> Vec<Value> {
    vec![json!({"ruta":"~/Descargas/ubuntu-24.04-desktop-amd64.iso","tipo":"archivo","tam_bytes":6_114_656_256u64}),
         json!({"ruta":"~/Proyectos/prueba-vieja","tipo":"carpeta","tam_bytes":48_312_004u64,"n_items":37}),
         json!({"ruta":"~/Descargas/factura-agosto (copia).pdf","tipo":"archivo","tam_bytes":182_734u64}),
         json!({"ruta":"~/Escritorio/temp.txt","tipo":"archivo","tam_bytes":0})]
}
/// Ruta del ejemplo que falla al confirmar (`no_existe`).
pub const ELIMINAR_FALLA: &str = "~/Escritorio/temp.txt";
/// Respuesta de ejemplo de «¿qué estoy viendo?» (v1.6).
pub const RESPUESTA_VISION: &str = "Estás viendo el repositorio **jarvis-personal** en GitHub, en Firefox.\n\n- Arriba está abierta la pestaña *Pull requests* con 2 abiertas.\n- El último commit es «ui-tauri: Mi voz v2».\n- A la derecha, la sección *About* no tiene descripción.\n\n¿Quieres que te ayude con alguna de las pull requests?";
/// Respuesta de ejemplo cuando no hubo captura y se respondió con el texto de la ventana (v1.6).
pub const RESPUESTA_VISION_TEXTO: &str = "No pude capturar la pantalla, así que te respondo con el texto de la ventana.\n\nEs el artículo de Wikipedia **«Inteligencia artificial»**: la sección visible trata de su historia, desde la conferencia de Dartmouth (1956) hasta el aprendizaje profundo.";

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
                           cola: VecDeque::new(), ciclico: false, ultimo: 0, perfil: PerfilSim::default(), grafo: grafo_ejemplo(),
                           deleg: DelegSim::default(), elim: None, n_elim: 0, reu: None, n_reu: 0 };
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
        // v1.8: durante una reunión Jarvis no habla: la respuesta va solo a pantalla (`hablada:false`, sin TTS)
        let silencio = self.reu.is_some();
        if !silencio { self.prog(t, "estado.cambio", json!({"estado":"hablando","modo":"ptt","motivo":"sim"})); }
        for (i, o) in oraciones.iter().enumerate() {
            self.prog(t, "turno.oracion", if silencio { json!({"turno_id":id,"idx":i,"texto":o,"hablada":false}) } else { json!({"turno_id":id,"idx":i,"texto":o}) });
            t += (600 + 28 * o.chars().count() as u64) * MS;
        }
        let hablado = if silencio { String::new() } else { oraciones.join(" ") };
        let todo = oraciones.join(" ");
        self.prog(t, "turno.respuesta", json!({"turno_id":id,"texto_completo":completo.unwrap_or(&todo),"hablado":hablado}));
        self.prog(t, "turno.fin", json!({"turno_id":id,"resultado":"ok"}));
        self.prog(t, "estado.cambio", json!({"estado":"inactivo","modo":"ptt","motivo":"sim"}));
    }
    /// Router simulado (v1.2) para `texto.enviar`: «recuerda que…» → recordar (añade un nodo y emite
    /// `memoria.cambio`), «busca…»/«web» → buscar_web (progreso del agente ~3 s), «código» → respuesta con un
    /// bloque de código, resto → conversar (eco).
    fn router(&mut self, ahora: u64, id: &str, texto: &str) {
        let low = texto.to_lowercase();
        let es_deleg = low.contains("desarroll") || low.contains("desarróll") || low.contains("claude") || low.contains("prográmame") || low.contains("programame");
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
        } else if !es_deleg && (low.contains("borra") || low.contains("elimina") || low.contains("papelera")) {
            // v1.7: eliminar → solicitud en pantalla (nada se mueve hasta «Mover a la Papelera»)
            self.prog(t, "turno.intencion", intencion("eliminar_archivos"));
            let sol = self.solicitud_eliminar(if low.contains("caduca") { 20.0 } else { 600.0 });
            self.respuesta(t, id, &["Te dejé en pantalla lo que quiero eliminar para que lo confirmes."], None);
            self.prog(t + 1000 * MS, "archivos.eliminar.solicitud", sol);
        } else if !es_deleg && (low.contains("pantalla") || low.contains("estoy viendo") || low.contains("lo que veo") || low.contains("tengo abierto")) {
            // v1.6: ver la pantalla a pedido (captura + texto de la ventana en paralelo); «texto» → sin captura (solo texto)
            let solo_texto = low.contains("texto");
            self.prog(t, "estado.cambio", json!({"estado":"pensando","modo":"ptt","motivo":"sim"}));
            self.prog(t, "turno.intencion", intencion("ver_pantalla"));
            self.prog(t + 150 * MS, "turno.agente", agente("inicio", None, None));
            self.prog(t + 300 * MS, "turno.agente", agente("herramienta", Some("captura_pantalla"), Some("running")));
            self.prog(t + 350 * MS, "turno.agente", agente("herramienta", Some("leer_ventana"), Some("running")));
            self.prog(t + 450 * MS, "turno.oracion", json!({"turno_id":id,"idx":0,"texto":"Déjame ver."}));
            self.prog(t + 1600 * MS, "turno.agente", agente("herramienta", Some("leer_ventana"), Some("completed")));
            self.prog(t + 2600 * MS, "turno.agente", agente("herramienta", Some("captura_pantalla"), Some(if solo_texto { "denegado" } else { "completed" })));
            let vision = if solo_texto { json!({"turno_id":id,"fuente":"atspi","ancho":0,"alto":0,"app":"Firefox","url_host":"es.wikipedia.org"}) }
                         else { json!({"turno_id":id,"fuente":"portal","ancho":1568,"alto":441,"app":"Firefox","url_host":"github.com"}) };
            self.prog(t + 2700 * MS, "turno.vision", vision);
            self.prog(t + 2800 * MS, "turno.agente", agente("fin", None, Some("ok")));
            if solo_texto {
                self.hablar(t + 2900 * MS, id, &["Déjame ver.", "No pude capturar la pantalla, así que te respondo con el texto de la ventana.",
                    "Es el artículo de Wikipedia sobre inteligencia artificial."], Some(RESPUESTA_VISION_TEXTO));
            } else {
                self.hablar(t + 2900 * MS, id, &["Déjame ver.", "Estás viendo el repositorio jarvis-personal en GitHub.",
                    "Tiene dos pull requests abiertas."], Some(RESPUESTA_VISION));
            }
        } else if !es_deleg && (low.contains("navega") || low.contains("página") || low.contains("pagina")) {
            // v1.7: navegador de Hermes (Chromium propio, no el del usuario)
            self.prog(t, "estado.cambio", json!({"estado":"pensando","modo":"ptt","motivo":"sim"}));
            self.prog(t, "turno.intencion", intencion("tarea_agente"));
            self.prog(t + 150 * MS, "turno.agente", agente("inicio", None, None));
            let mut k = t + 400 * MS;
            for h in ["browser_navigate", "browser_snapshot", "browser_click", "browser_snapshot"] {
                self.prog(k, "turno.agente", agente("herramienta", Some(h), Some("running")));
                self.prog(k + 900 * MS, "turno.agente", agente("herramienta", Some(h), Some("completed")));
                k += 1100 * MS;
            }
            self.prog(k, "turno.agente", agente("fin", None, Some("ok")));
            self.hablar(k + 100 * MS, id, &["Entré a la página y revisé los horarios.", "Te dejo el detalle en pantalla."],
                Some("Entré a **ejemplo.org/horarios** con el navegador de Jarvis:

| Día | Apertura | Cierre |
|---|---|---|
| Lunes a viernes | 9:00 | 18:00 |
| Sábado | 10:00 | 14:00 |

_Modo simulado: no se navegó de verdad._"));
        } else if !es_deleg && (low.contains("archivo") || low.contains("carpeta") || low.starts_with("lee ")) {
            // v1.7: archivos de Hermes (buscar, leer, editar)
            self.prog(t, "estado.cambio", json!({"estado":"pensando","modo":"ptt","motivo":"sim"}));
            self.prog(t, "turno.intencion", intencion("tarea_agente"));
            self.prog(t + 150 * MS, "turno.agente", agente("inicio", None, None));
            let mut k = t + 400 * MS;
            for h in ["search_files", "read_file", "patch"] {
                self.prog(k, "turno.agente", agente("herramienta", Some(h), Some("running")));
                self.prog(k + 1000 * MS, "turno.agente", agente("herramienta", Some(h), Some("completed")));
                k += 1200 * MS;
            }
            self.prog(k, "turno.agente", agente("fin", None, Some("ok")));
            self.hablar(k + 100 * MS, id, &["Encontré tus notas y añadí la sección que pediste.", "Te dejo el cambio en pantalla."],
                Some("Encontré `~/Documentos/notas/ideas.md` y añadí al final:

```markdown
## Pendientes de la app
- Probar la eliminación con confirmación
- Revisar la marca de visión
```

_Modo simulado: no se tocó ningún archivo._"));
        } else if low.contains("busca") || low.contains("web") {
            self.prog(t, "estado.cambio", json!({"estado":"pensando","modo":"ptt","motivo":"sim"}));
            self.prog(t, "turno.intencion", intencion("buscar_web"));
            self.prog(t + 200 * MS, "turno.agente", agente("inicio", None, None));
            self.prog(t + 600 * MS, "turno.agente", agente("herramienta", Some("web"), Some("buscando en la web")));
            self.prog(t + 2000 * MS, "turno.agente", agente("herramienta", Some("web"), Some("leyendo 3 resultados")));
            self.prog(t + 3200 * MS, "turno.agente", agente("fin", None, None));
            self.hablar(t + 3300 * MS, id, &["Encontré tres resultados relevantes.", "Te dejo el resumen en pantalla."],
                Some("Encontré esto:\n\n1. **Resultado uno** — resumen breve de la primera fuente.\n2. **Resultado dos** — otra fuente con datos complementarios.\n3. **Resultado tres** — una opinión distinta.\n\n_Modo simulado: no se consultó la web de verdad._"));
        } else if low.contains("desarroll") || low.contains("desarróll") || low.contains("claude") || low.contains("prográmame") || low.contains("programame") {
            // v1.4: delegar desarrollo → solicitud en pantalla (nada se ejecuta hasta Confirmar)
            self.prog(t, "turno.intencion", intencion("delegar_desarrollo"));
            let sol = self.solicitud_deleg(texto, if low.contains("caduca") { 20.0 } else { 600.0 });
            self.respuesta(t, id, &["Te dejé la tarea en pantalla para que la revises y confirmes."], None);
            self.prog(t + 1000 * MS, "delegacion.solicitud", sol);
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
    /// v1.4: prepara una solicitud de delegación (queda pendiente con su nonce) y devuelve sus datos.
    fn solicitud_deleg(&mut self, texto: &str, caduca_s: f64) -> Value {
        let low = texto.to_lowercase();
        self.deleg.n += 1;
        let k = self.deleg.n;
        let existente = proyectos_ejemplo().into_iter().find(|p| { let n = p["nombre"].as_str().unwrap(); low.contains(n) || low.contains(&n.replace('-', " ")) });
        let slug = match &existente { Some(p) => format!("{}-{}", p["nombre"].as_str().unwrap(), slug_de(texto).split('-').next().unwrap_or("cambio")), None => slug_de(texto) };
        let rama = format!("jarvis/{slug}-{}", sello_local());
        let destino = match &existente {
            Some(p) => json!({"tipo":"existente","ruta":format!("~/jarvis-personal/delegaciones/{slug}"),"repo":p["ruta"],"rama":rama}),
            None => json!({"tipo":"nuevo","ruta":format!("~/jarvis-proyectos/{slug}"),"rama":rama}),
        };
        let id = format!("sol-{k}");
        let nonce = format!("{:016x}", mono_ns() ^ (k << 40) ^ 0x9e37_79b9_7f4a_7c15);
        let caduca_ts = ahora_ts() + caduca_s;
        let titulo = titulo_de(texto);
        let datos = json!({"solicitud_id":id,"nonce":nonce,"titulo":titulo,"instruccion":instruccion_ejemplo(&titulo, existente.is_none()),
            "destino":destino,"permisos":{"permitidos":PERMITIDOS_DELEG,"prohibidos":PROHIBIDOS_DELEG},"caduca_ts":caduca_ts});
        self.deleg.pendiente = Some(SolPendSim { id, nonce, caduca_ts, titulo, slug, destino });
        datos
    }
    /// v1.7: prepara una solicitud de eliminación (queda pendiente con su nonce) y devuelve sus datos.
    fn solicitud_eliminar(&mut self, caduca_s: f64) -> Value {
        self.n_elim += 1;
        let id = format!("elim-{}", self.n_elim);
        let nonce = format!("{:016x}", mono_ns() ^ (self.n_elim << 36) ^ 0x51ed_2700_c0de_f00d);
        let caduca_ts = ahora_ts() + caduca_s;
        let archivos = archivos_eliminar_ejemplo();
        self.elim = Some(ElimPendSim { id: id.clone(), nonce: nonce.clone(), caduca_ts, archivos: archivos.clone() });
        json!({"solicitud_id":id,"nonce":nonce,"motivo":"Me pediste liberar espacio: son descargas viejas, una copia duplicada y un proyecto de prueba que ya no usas.",
               "archivos":archivos,"caduca_ts":caduca_ts})
    }
    /// v1.4: arranca la delegación confirmada (progreso con varias herramientas ~20 s y fin con 3 commits).
    fn iniciar_deleg(&mut self, p: SolPendSim, destino: Value) -> String {
        let id = format!("del-{}", self.deleg.n);
        let ahora = mono_ns();
        let ruta = destino["ruta"].as_str().unwrap_or("").to_string();
        let rama = destino["rama"].as_str().unwrap_or("").to_string();
        let modulo = p.slug.replace('-', "_");
        self.deleg.en_curso = Some(json!({"delegacion_id":id,"titulo":p.titulo,"inicio_ts":ahora_ts(),"rama":rama,"destino":destino,"fase":"inicio"}));
        self.deleg.herramientas = 0;
        let pasos: Vec<(&str, Option<&str>, String)> = vec![
            ("inicio", None, format!("Claude Code arrancó en {ruta}")),
            ("herramienta", Some("TodoWrite"), "plan de 4 pasos".into()),
            ("herramienta", Some("Write"), format!("{modulo}.py")),
            ("herramienta", Some("Write"), format!("tests/test_{modulo}.py")),
            ("herramienta", Some("Bash"), "pytest -q".into()),
            ("texto", None, "Las 6 pruebas pasan; ahora el README.".into()),
            ("herramienta", Some("Edit"), "README.md".into()),
            ("herramienta", Some("Bash"), "git commit -m \"README con cómo ejecutarlo\"".into()),
            ("fin", None, "Claude Code terminó".into()),
        ];
        let mut t = ahora + 300 * MS;
        for (fase, h, det) in pasos {
            let mut v = json!({"delegacion_id":id,"fase":fase,"detalle":det});
            if let Some(h) = h { v["herramienta"] = json!(h); }
            self.deleg.cola.push_back((t, "delegacion.progreso", v));
            t += 2200 * MS;
        }
        let commits = self.commits_deleg(3, &modulo);
        let resumen = format!("Creé **{}** en `{ruta}`:\n\n- `{modulo}.py` con la lógica principal.\n- `tests/test_{modulo}.py` con 6 pruebas (todas pasan).\n\
- `README.md` con cómo ejecutarlo.\n\n**Cómo probarlo:**\n\n```bash\ncd {ruta}\npython3 -m pytest -q\n```", p.titulo);
        self.deleg.cola.push_back((t, "delegacion.fin", json!({"delegacion_id":id,"resultado":"ok","resumen":resumen,"rama":rama,"ruta":ruta,
            "commits":commits,"archivos_cambiados":4,"duracion_s":((t - ahora) / MS) as f64 / 1000.0})));
        id
    }
    fn commits_deleg(&self, n: usize, modulo: &str) -> Vec<Value> {
        let msjs = [format!("Estructura inicial y {modulo}.py"), format!("Pruebas de {modulo}"), "README con cómo ejecutarlo".to_string()];
        (0..n).map(|i| json!({"sha": format!("{:07x}", (self.deleg.n * 0x2f9b3 + i as u64 * 0x51ed27 + 0xa1b2c3) & 0xfff_ffff), "mensaje": msjs[i % 3]})).collect()
    }
    /// Al emitir un evento de la cola de delegación: lleva el estado (en curso, historial, grafo).
    fn al_emitir_deleg(&mut self, nombre: &str, d: &Value) -> Vec<(&'static str, Value)> {
        let mut extra = vec![];
        if nombre == "delegacion.progreso" {
            if d["fase"] == "herramienta" { self.deleg.herramientas += 1; }
            if let Some(e) = self.deleg.en_curso.as_mut() { for k in ["fase", "herramienta", "detalle"] { e[k] = d.get(k).cloned().unwrap_or(Value::Null); } }
        } else if nombre == "delegacion.fin" {
            let Some(e) = self.deleg.en_curso.take() else { return extra };
            self.deleg.cola.clear();
            self.deleg.historial.push(json!({"delegacion_id":d["delegacion_id"],"fecha":ahora_ts(),"titulo":e["titulo"],"destino":e["destino"],
                "rama":d["rama"],"resultado":d["resultado"],"resumen":d["resumen"],"commits":d["commits"]}));
            // grafo: nodo proyecto (por destino) y nodo tarea (por delegación)
            let des = &e["destino"];
            let base = des["repo"].as_str().or(des["ruta"].as_str()).unwrap_or("").to_string();
            let pid = format!("proy-{}", slug_de(base.rsplit('/').next().unwrap_or("x")));
            if !self.grafo.0.iter().any(|n| n["id"] == pid.as_str()) {
                self.grafo.0.push(json!({"id":pid,"tipo":"proyecto","etiqueta":base.rsplit('/').next().unwrap_or("proyecto"),"detalle":format!("Proyecto en {base}.")}));
                self.grafo.1.push(json!({"de":"yo","a":pid,"tipo":"proyecto"}));
            }
            let tid = format!("tarea-{}", d["delegacion_id"].as_str().unwrap_or("x"));
            self.grafo.0.push(json!({"id":tid,"tipo":"tarea","etiqueta":e["titulo"],
                "detalle":format!("Delegada a Claude Code · {} · rama {}", d["resultado"].as_str().unwrap_or(""), d["rama"].as_str().unwrap_or(""))}));
            self.grafo.1.push(json!({"de":tid,"a":pid,"tipo":"en"}));
            extra.push(("memoria.cambio", json!({})));
        }
        extra
    }
    fn estado_reunion(&self) -> Value {
        match &self.reu {
            None => json!({"activa": false}),
            Some(r) => json!({"reunion_id":r.id,"activa":true,"titulo":r.titulo,"inicio_ts":r.inicio_ts,
                              "fuentes":{"mic":true,"sistema":true},"aviso_consentimiento":true}),
        }
    }
    /// v1.8: arranca la reunión simulada (guion de ~1 min en la cola de la delegación: transcripción, notas y consejos).
    fn iniciar_reunion(&mut self, titulo: Option<&str>) -> String {
        let ahora = mono_ns();
        self.n_reu += 1;
        let id = format!("r-{:06x}", 0xa10000 + self.n_reu);
        let titulo = titulo.map(String::from).unwrap_or_else(|| "Lanzamiento del módulo de pagos".into());
        self.reu = Some(ReuSim { id: id.clone(), titulo, inicio_ts: ahora_ts(), t0: ahora, n_seg: 0, notas: String::new() });
        let est = self.estado_reunion();
        let c = &mut self.deleg.cola;
        encolar(c, ahora, "reunion.estado", est);
        for (k, (seg, quien, texto)) in GUION_REUNION.iter().enumerate() {
            let dur = 1.5 + texto.chars().count() as f64 * 0.04;
            encolar(c, ahora + seg * 1000 * MS, "reunion.transcripcion", json!({"reunion_id":id,"seg_id":format!("s-{}", k + 1),
                "hablante":quien,"texto":texto,"t_ini":*seg as f64,"t_fin":*seg as f64 + dur}));
        }
        let notas = [(24, "## Temas\n- Fecha de lanzamiento del módulo de pagos\n\n## Preguntas abiertas\n- ¿Se corrigen los reembolsos parciales a tiempo?"),
                     (52, "## Temas\n- Fecha de lanzamiento del módulo de pagos\n- Presupuesto de la campaña\n\n## Decisiones\n- Lanzamiento el **22** (no el 15)\n\n## Tareas\n- [ ] Carla — corregir reembolsos parciales — esta semana *(por confirmar)*\n- [ ] Marketing — enviar el desglose del +10 %\n\n## Preguntas abiertas\n- ¿Se aprueba el 10 % extra para redes?")];
        for (seg, md) in notas { encolar(c, ahora + seg * 1000 * MS, "reunion.notas", json!({"reunion_id":id,"markdown":md,"ts":0.0})); }
        let consejos = [(18, "pregunta", "Pregunta qué casos de reembolso parcial fallaron y quién los revisa.", 2),
                        (34, "compromiso", "La corrección de reembolsos no tiene dueño confirmado: confírmalo con Carla antes de cerrar.", 1),
                        (47, "dato", "Falta el desglose del 10 % extra de marketing.", 3),
                        (55, "riesgo", "El 22 depende de que las pruebas con el banco pasen esta semana.", 2)];
        for (k, (seg, tipo, texto, p)) in consejos.iter().enumerate() {
            encolar(c, ahora + seg * 1000 * MS, "reunion.consejo", json!({"reunion_id":id,"consejo_id":format!("c-{}", k + 1),"tipo":tipo,"texto":texto,"prioridad":p}));
        }
        id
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
            // v1.4 — delegar desarrollo
            "proyectos.listar" => Ok(json!({"proyectos": proyectos_ejemplo()})),
            "delegacion.listar" => Ok(json!({"en_curso": self.deleg.en_curso, "historial": self.deleg.historial})),
            "delegacion.responder" => {
                let d = validar_responder(datos).map_err(|e| format!("invalido: {e}"))?;
                let p = self.deleg.pendiente.as_ref().filter(|p| d["solicitud_id"] == p.id.as_str())
                    .ok_or("invalido: solicitud desconocida o ya respondida")?;
                if d["nonce"] != p.nonce.as_str() { return Err("invalido: nonce incorrecto".into()); }
                if ahora_ts() > p.caduca_ts { self.deleg.pendiente = None; return Err("invalido: la solicitud caducó".into()); }
                if d["aprobado"] != true { self.deleg.pendiente = None; return Ok(json!({})); }
                if self.deleg.en_curso.is_some() { return Err("ocupado: ya hay una delegación en curso".into()); }
                let p = self.deleg.pendiente.take().unwrap();
                let mut destino = p.destino.clone();
                if let Some(de) = d.get("destino") {
                    let slug = p.slug.clone();
                    destino = match de["repo"].as_str() {
                        Some(r) => json!({"tipo":"existente","ruta":format!("~/jarvis-personal/delegaciones/{slug}"),"repo":r,"rama":p.destino["rama"]}),
                        None => json!({"tipo":"nuevo","ruta":format!("~/jarvis-proyectos/{slug}"),"rama":p.destino["rama"]}),
                    };
                }
                let id = self.iniciar_deleg(p, destino);
                Ok(json!({"delegacion_id": id}))
            }
            // v1.7 — eliminar con confirmación (a la Papelera)
            "archivos.eliminar.responder" => {
                let d = validar_responder_eliminar(datos).map_err(|e| format!("invalido: {e}"))?;
                let p = self.elim.as_ref().filter(|p| d["solicitud_id"] == p.id.as_str()).ok_or("invalido: solicitud desconocida o ya respondida")?;
                if d["nonce"] != p.nonce.as_str() { return Err("invalido: nonce incorrecto".into()); }
                let p = self.elim.take().unwrap();
                if ahora_ts() > p.caduca_ts { return Err("invalido: la solicitud caducó".into()); }
                if d["aprobado"] != true { return Ok(json!({})); }
                let (mut eliminados, mut fallidos) = (vec![], vec![]);
                for a in &p.archivos {
                    let r = a["ruta"].as_str().unwrap_or("");
                    if r == ELIMINAR_FALLA { fallidos.push(json!({"ruta": r, "motivo": "no_existe"})); } else { eliminados.push(json!(r)); }
                }
                let res = json!({"eliminados": eliminados, "fallidos": fallidos});
                let mut fin = res.clone(); fin["solicitud_id"] = json!(p.id);
                self.deleg.cola.push_back((ahora + 200 * MS, "archivos.eliminar.fin", fin));
                Ok(res)
            }
            "delegacion.cancelar" => {
                let d = validar_cancelar_deleg(datos).map_err(|e| format!("invalido: {e}"))?;
                let Some(e) = self.deleg.en_curso.clone().filter(|e| e["delegacion_id"] == d["delegacion_id"]) else { return Ok(json!({"cancelada": false})) };
                self.deleg.cola.clear();
                let modulo = e["titulo"].as_str().map(slug_de).unwrap_or_default().replace('-', "_");
                let commits = self.commits_deleg(if self.deleg.herramientas >= 3 { 1 } else { 0 }, &modulo);
                let t0 = e["inicio_ts"].as_f64().unwrap_or(ahora_ts());
                self.deleg.cola.push_back((ahora, "delegacion.progreso", json!({"delegacion_id":e["delegacion_id"],"fase":"fin","detalle":"detenida por el usuario"})));
                self.deleg.cola.push_back((ahora, "delegacion.fin", json!({"delegacion_id":e["delegacion_id"],"resultado":"cancelada",
                    "resumen":"Detuviste la delegación. Lo que ya estaba en commits se queda en la rama; el resto se descartó.",
                    "rama":e["rama"],"ruta":e["destino"]["ruta"],"commits":commits,"archivos_cambiados":commits.len() as u64 * 2,
                    "duracion_s":((ahora_ts() - t0) * 10.0).round() / 10.0})));
                Ok(json!({"cancelada": true}))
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
            // v1.8 — acompañante de reuniones
            "reunion.iniciar" => {
                let d = validar_iniciar_reunion(datos).map_err(|e| format!("invalido: {e}"))?;
                if self.reu.is_some() { return Err("ocupado: ya hay una reunión en curso".into()); }
                Ok(json!({"reunion_id": self.iniciar_reunion(d["titulo"].as_str())}))
            }
            "reunion.terminar" => {
                let r = self.reu.take().ok_or("invalido: no hay ninguna reunión en curso")?;
                self.deleg.cola.retain(|(_, n, _)| !n.starts_with("reunion."));
                let ruta = format!("~/Documentos/Jarvis/Reuniones/{}-{}.md", sello_local(), slug_de(&r.titulo));
                let dur = ((ahora - r.t0) / MS) as f64 / 1000.0;
                encolar(&mut self.deleg.cola, ahora + 600 * MS, "reunion.fin", json!({"reunion_id":r.id,"acta_ruta":ruta,"duracion_s":dur,"n_segmentos":r.n_seg,"motivo":"usuario"}));
                encolar(&mut self.deleg.cola, ahora + 650 * MS, "reunion.estado", json!({"activa":false}));
                Ok(json!({"acta_ruta": ruta}))
            }
            "reunion.estado" => Ok(self.estado_reunion()),
            "reunion.notas" => {
                let r = self.reu.as_ref().ok_or("invalido: no hay ninguna reunión en curso")?;
                Ok(json!({"reunion_id":r.id,"markdown":r.notas,"ts":ahora_ts()}))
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
        // v1.4: la delegación tiene su propia cola (no la corta turno.cancelar ni bloquea la conversación)
        while self.deleg.cola.front().is_some_and(|(tt, _, _)| *tt <= ahora) {
            let (_, nombre, mut datos) = self.deleg.cola.pop_front().unwrap();
            if let Some(r) = self.reu.as_mut() {
                if nombre == "reunion.transcripcion" { r.n_seg += 1; }
                if nombre == "reunion.notas" { r.notas = datos["markdown"].as_str().unwrap_or("").into(); datos["ts"] = json!(ahora_ts()); }
            }
            let extra = self.al_emitir_deleg(nombre, &datos);
            out.push(self.sobre(nombre, datos));
            for (n, d) in extra { out.push(self.sobre(n, d)); }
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
    // ---------- v1.8: acompañante de reuniones ----------
    fn est_reu() -> Value { json!({"reunion_id":"r-a1b2c3","activa":true,"titulo":"Pagos","inicio_ts":1760380000.5,
                                   "fuentes":{"mic":true,"sistema":false},"aviso_consentimiento":true,"motivo_sistema":"sin_monitor"}) }
    fn seg_reu() -> Value { json!({"reunion_id":"r-a1b2c3","seg_id":"s-1","hablante":"otros","texto":"Empecemos.","t_ini":1.0,"t_fin":3.5}) }
    fn cons_reu() -> Value { json!({"reunion_id":"r-a1b2c3","consejo_id":"c-1","tipo":"riesgo","texto":"Falta dueño.","prioridad":1}) }
    fn fin_reu() -> Value { json!({"reunion_id":"r-a1b2c3","acta_ruta":"~/Documentos/Jarvis/Reuniones/2026-10-13-1530-pagos.md","duracion_s":125.4,"n_segmentos":24,"motivo":"usuario"}) }
    #[test]
    fn reunion_eventos_parsean() {
        let mut ses = SesionF1::default();
        let s = parse_linea(&ev("reunion.estado", est_reu())).unwrap();
        let Some(Aviso::Reunion(Reunion::Estado(e))) = ses.procesar(&s).pop() else { panic!("sin estado") };
        assert!(e.activa && e.aviso_consentimiento && e.fuentes == Some(FuentesReunion { mic: true, sistema: false }));
        assert_eq!(e.motivo_sistema.as_deref(), Some("sin_monitor"));
        // sin reunión basta {"activa": false}
        let s = parse_linea(&ev("reunion.estado", json!({"activa":false}))).unwrap();
        let Some(Aviso::Reunion(Reunion::Estado(e))) = ses.procesar(&s).pop() else { panic!() };
        assert!(!e.activa && e.reunion_id.is_none() && !e.aviso_consentimiento);
        let s = parse_linea(&ev("reunion.transcripcion", seg_reu())).unwrap();
        assert!(matches!(ses.procesar(&s).pop(), Some(Aviso::Reunion(Reunion::Transcripcion(t))) if t.hablante == "otros" && t.seg_id == "s-1"));
        let s = parse_linea(&ev("reunion.notas", json!({"reunion_id":"r-a1b2c3","markdown":"## Temas\n- Pagos","ts":1760380100.0}))).unwrap();
        assert!(matches!(ses.procesar(&s).pop(), Some(Aviso::Reunion(Reunion::Notas(n))) if n.markdown.starts_with("## Temas")));
        let s = parse_linea(&ev("reunion.consejo", cons_reu())).unwrap();
        assert!(matches!(ses.procesar(&s).pop(), Some(Aviso::Reunion(Reunion::Consejo(c))) if c.prioridad == 1 && c.tipo == "riesgo"));
        let s = parse_linea(&ev("reunion.fin", fin_reu())).unwrap();
        assert!(matches!(ses.procesar(&s).pop(), Some(Aviso::Reunion(Reunion::Fin(f))) if f.n_segmentos == 24 && f.motivo.as_deref() == Some("usuario")));
        // acta vacía = no se pudo escribir (válido)
        let mut f = fin_reu(); f["acta_ruta"] = json!("");
        assert!(parse_linea(&ev("reunion.fin", f)).is_ok());
        // hola se suscribe a reunion.*
        let v: Value = serde_json::from_str(&cmd_hola()).unwrap();
        assert!(v["datos"]["suscribir"].as_array().unwrap().iter().any(|x| x == "reunion.*"));
        assert!(VIAS.contains(&"reunion_iniciar") && VIAS.contains(&"reunion_terminar"));
    }
    #[test]
    fn reunion_eventos_invalidos() {
        let con = |n: &str, base: Value, k: &str, v: Value| { let mut d = base; if v.is_null() { d.as_object_mut().unwrap().remove(k); } else { d[k] = v; } ev(n, d) };
        let malos = [
            con("reunion.estado", est_reu(), "reunion_id", Value::Null), con("reunion.estado", est_reu(), "inicio_ts", json!(0)),
            con("reunion.estado", est_reu(), "fuentes", json!({"mic":true})), con("reunion.estado", est_reu(), "activa", json!("si")),
            con("reunion.estado", est_reu(), "titulo", json!("x".repeat(121))), con("reunion.estado", est_reu(), "reunion_id", json!("r 1/../x")),
            con("reunion.estado", est_reu(), "aviso_consentimiento", json!("true")),
            con("reunion.transcripcion", seg_reu(), "hablante", json!("jarvis")), con("reunion.transcripcion", seg_reu(), "texto", json!("  ")),
            con("reunion.transcripcion", seg_reu(), "t_fin", json!(0.5)), con("reunion.transcripcion", seg_reu(), "t_ini", json!(-1)),
            con("reunion.transcripcion", seg_reu(), "seg_id", Value::Null), con("reunion.transcripcion", seg_reu(), "texto", json!("a".repeat(4001))),
            ev("reunion.notas", json!({"reunion_id":"r-a1b2c3","markdown":3,"ts":1.0})), ev("reunion.notas", json!({"reunion_id":"r-a1b2c3","markdown":"x"})),
            con("reunion.consejo", cons_reu(), "tipo", json!("chiste")), con("reunion.consejo", cons_reu(), "prioridad", json!(0)),
            con("reunion.consejo", cons_reu(), "prioridad", json!(4)), con("reunion.consejo", cons_reu(), "prioridad", json!(1.5)),
            con("reunion.consejo", cons_reu(), "texto", json!("")), con("reunion.consejo", cons_reu(), "consejo_id", Value::Null),
            con("reunion.fin", fin_reu(), "acta_ruta", json!("Documentos/acta.md")), con("reunion.fin", fin_reu(), "acta_ruta", json!("~/../etc/passwd")),
            con("reunion.fin", fin_reu(), "n_segmentos", json!(-3)), con("reunion.fin", fin_reu(), "duracion_s", json!(-1)),
            con("reunion.fin", fin_reu(), "acta_ruta", Value::Null),
        ];
        for l in malos { assert!(parse_linea(&l).is_err(), "debía rechazarse: {l}"); }
        // un reunion.* desconocido (versión futura) no se rechaza
        assert!(parse_linea(&ev("reunion.algo_nuevo", json!({"x":1}))).is_ok());
    }
    #[test]
    fn reunion_comandos_filtrados() {
        assert_eq!(validar_iniciar_reunion(&json!({"titulo":"  Revisión   de pagos ","extra":"no sale"})).unwrap(), json!({"titulo":"Revisión de pagos"}));
        assert_eq!(validar_iniciar_reunion(&json!({"titulo":"   "})).unwrap(), json!({}));
        assert_eq!(validar_iniciar_reunion(&json!({})).unwrap(), json!({}));
        assert!(validar_iniciar_reunion(&json!({"titulo":"x".repeat(121)})).is_err());
        assert!(validar_iniciar_reunion(&json!({"titulo":5})).is_err());
        assert_eq!(normalizar_inicio_reunion(&json!({"reunion_id":"r-00ff11","otro":1})).unwrap(), json!({"reunion_id":"r-00ff11"}));
        assert!(normalizar_inicio_reunion(&json!({})).is_err());
        assert_eq!(normalizar_terminar_reunion(&json!({"acta_ruta":"/home/j/Documentos/Jarvis/Reuniones/a.md"})).unwrap()["acta_ruta"], "/home/j/Documentos/Jarvis/Reuniones/a.md");
        assert_eq!(normalizar_terminar_reunion(&json!({"acta_ruta":""})).unwrap(), json!({"acta_ruta":""}));
        assert!(normalizar_terminar_reunion(&json!({"acta_ruta":"relativa.md"})).is_err());
        let e = serde_json::to_value(EstadoReunion::desde(&json!({"activa":false})).unwrap()).unwrap();
        assert_eq!(e, json!({"activa":false,"aviso_consentimiento":false}));
        assert!(EstadoReunion::desde(&json!({"activa":true})).is_err());
    }
    #[test]
    fn sim_reunion() {
        let mut s = Sim::new(); s.cola.clear();
        assert!(s.cmd("reunion.terminar", &json!({})).unwrap_err().starts_with("invalido"));
        assert_eq!(s.cmd("reunion.estado", &json!({})).unwrap(), json!({"activa":false}));
        let id = s.cmd("reunion.iniciar", &json!({"titulo":"Pagos"})).unwrap()["reunion_id"].as_str().unwrap().to_string();
        assert!(id_corto(&id) && id.starts_with("r-"));
        assert!(s.cmd("reunion.iniciar", &json!({})).unwrap_err().starts_with("ocupado"));
        let e = s.cmd("reunion.estado", &json!({})).unwrap();
        assert!(e["activa"] == true && e["aviso_consentimiento"] == true && EstadoReunion::desde(&e).is_ok());
        // todo el guion es válido y está ordenado en el tiempo
        let ts: Vec<u64> = s.deleg.cola.iter().map(|x| x.0).collect();
        assert!(ts.windows(2).all(|w| w[0] <= w[1]), "la cola debe quedar ordenada");
        for e in s.deleg.cola.iter_mut() { e.0 = 0; }
        let m: Vec<Value> = s.tick().into_iter().filter(|x| x["nombre"] != "tts.envelope").collect();
        for x in &m { parse_linea(&x.to_string()).unwrap_or_else(|e| panic!("{x}: {e}")); }
        let n = |k: &str| m.iter().filter(|x| x["nombre"] == k).count();
        assert_eq!((n("reunion.estado"), n("reunion.transcripcion"), n("reunion.notas"), n("reunion.consejo")), (1, GUION_REUNION.len(), 2, 4));
        assert!(m.iter().any(|x| x["nombre"] == "reunion.consejo" && x["datos"]["prioridad"] == 1));
        assert!(m.iter().filter(|x| x["nombre"] == "reunion.transcripcion").any(|x| x["datos"]["hablante"] == "tu"));
        assert!(s.cmd("reunion.notas", &json!({})).unwrap()["markdown"].as_str().unwrap().contains("Decisiones"));
        // una pregunta durante la reunión: respuesta solo en pantalla (hablada:false, sin «hablando» ni envelope)
        s.cmd("texto.enviar", &json!({"texto":"¿qué dijimos del presupuesto?"})).unwrap();
        let t = vaciar(&mut s);
        assert!(t.iter().filter(|x| x["nombre"] == "turno.oracion").all(|x| x["datos"]["hablada"] == false));
        assert!(!t.iter().any(|x| x["nombre"] == "estado.cambio" && x["datos"]["estado"] == "hablando"));
        // terminar: acta + fin con los segmentos emitidos + estado inactivo
        let r = s.cmd("reunion.terminar", &json!({})).unwrap();
        let ruta = r["acta_ruta"].as_str().unwrap().to_string();
        assert!(ruta.starts_with("~/Documentos/Jarvis/Reuniones/") && ruta.ends_with("-pagos.md"), "{ruta}");
        for e in s.deleg.cola.iter_mut() { e.0 = 0; }
        let f: Vec<Value> = s.tick();
        let fin = f.iter().find(|x| x["nombre"] == "reunion.fin").expect("reunion.fin");
        assert_eq!((fin["datos"]["acta_ruta"].as_str().unwrap(), fin["datos"]["n_segmentos"].as_u64().unwrap()), (ruta.as_str(), GUION_REUNION.len() as u64));
        assert!(f.iter().any(|x| x["nombre"] == "reunion.estado" && x["datos"]["activa"] == false));
        assert_eq!(s.cmd("reunion.estado", &json!({})).unwrap(), json!({"activa":false}));
        // al terminar antes de tiempo no quedan eventos del guion en la cola
        s.cmd("reunion.iniciar", &json!({})).unwrap();
        s.cmd("reunion.terminar", &json!({})).unwrap();
        assert!(s.deleg.cola.iter().all(|(_, n, d)| *n == "reunion.fin" || (*n == "reunion.estado" && d["activa"] == false)));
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
        for t in TIPOS_NODO.iter().filter(|t| !["tarea", "tema", "persona", "documento", "especialista", "pagina"].contains(*t)) { assert!(g.nodos.iter().any(|x| x.tipo == *t), "falta tipo {t}"); }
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
                  json!({"nodos":[{"id":"a","tipo":"organizacion","etiqueta":"x"}]}), json!({"nodos":[{"id":"a","tipo":"dato"}]}),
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
    fn solicitud_ok() -> Value {
        json!({"solicitud_id":"sol-1","nonce":"n0nce-abc","titulo":"Conversor de monedas","instruccion":"## Objetivo\nHaz un conversor.",
               "destino":{"tipo":"nuevo","ruta":"~/jarvis-proyectos/conversor-monedas","rama":"jarvis/conversor-monedas-20261013-1015"},
               "permisos":{"permitidos":PERMITIDOS_DELEG,"prohibidos":PROHIBIDOS_DELEG},"caduca_ts":1_760_000_000.5})
    }
    fn fin_ok() -> Value {
        json!({"delegacion_id":"del-1","resultado":"ok","resumen":"Hecho **bien**.","rama":"jarvis/x-20261013-1015","ruta":"~/jarvis-proyectos/x",
               "commits":[{"sha":"A1B2C3D","mensaje":"Inicial"},{"sha":"4e5f6a7b8c9d","mensaje":"Pruebas"}],"archivos_cambiados":4,"duracion_s":812.4})
    }
    #[test]
    fn deleg_eventos_parsean() {
        let mut ses = SesionF1::default();
        let s = parse_linea(&ev("delegacion.solicitud", solicitud_ok())).unwrap();
        let Some(Aviso::Delegacion(Delegacion::Solicitud(sol))) = ses.procesar(&s).pop() else { panic!("sin solicitud") };
        assert_eq!((sol.destino.tipo.as_str(), sol.destino.repo.as_ref(), sol.permisos.permitidos.len(), sol.permisos.prohibidos.len()),
                   ("nuevo", None, PERMITIDOS_DELEG.len(), PROHIBIDOS_DELEG.len()));
        // existente con repo
        let mut d = solicitud_ok();
        d["destino"] = json!({"tipo":"existente","ruta":"~/jarvis-personal/delegaciones/x","repo":"~/aybar/aybar-front-web","rama":"jarvis/x-1"});
        let Some(Delegacion::Solicitud(sol)) = Delegacion::desde(&parse_linea(&ev("delegacion.solicitud", d)).unwrap()) else { panic!() };
        assert_eq!(sol.destino.repo.as_deref(), Some("~/aybar/aybar-front-web"));
        for f in FASES_DELEG {
            let s = parse_linea(&ev("delegacion.progreso", json!({"delegacion_id":"del-1","fase":f,"herramienta":"Write","detalle":"main.py"}))).unwrap();
            assert!(matches!(Delegacion::desde(&s), Some(Delegacion::Progreso { fase, herramienta: Some(_), .. }) if fase == *f));
        }
        let s = parse_linea(&ev("delegacion.progreso", json!({"delegacion_id":"del-1","fase":"inicio"}))).unwrap();
        assert_eq!(Delegacion::desde(&s), Some(Delegacion::Progreso { delegacion_id: "del-1".into(), fase: "inicio".into(), herramienta: None, detalle: None }));
        let s = parse_linea(&ev("delegacion.fin", fin_ok())).unwrap();
        let Some(Aviso::Delegacion(Delegacion::Fin(f))) = ses.procesar(&s).pop() else { panic!("sin fin") };
        assert_eq!((f.commits.len(), f.commits[0].sha.as_str(), f.archivos_cambiados), (2, "a1b2c3d", 4));
        for r in RESULTADOS_DELEG { let mut d = fin_ok(); d["resultado"] = json!(r); d["commits"] = json!([]); parse_linea(&ev("delegacion.fin", d)).unwrap(); }
        // hola se suscribe a delegacion.*
        let v: Value = serde_json::from_str(&cmd_hola()).unwrap();
        assert!(v["datos"]["suscribir"].as_array().unwrap().iter().any(|x| x == "delegacion.*"));
    }
    #[test]
    fn deleg_eventos_invalidos() {
        let con = |k: &str, v: Value| { let mut d = solicitud_ok(); d[k] = v; ev("delegacion.solicitud", d) };
        let dest = |v: Value| con("destino", v);
        let sin = |k: &str| { let mut d = solicitud_ok(); d.as_object_mut().unwrap().remove(k); ev("delegacion.solicitud", d) };
        let fin = |k: &str, v: Value| { let mut d = fin_ok(); d[k] = v; ev("delegacion.fin", d) };
        let mut casos = vec![sin("nonce"), sin("caduca_ts"), sin("permisos"), sin("destino"), sin("instruccion"),
            con("nonce", json!("")), con("titulo", json!("  ")), con("caduca_ts", json!(-1)), con("caduca_ts", json!("mañana")),
            con("instruccion", json!("x".repeat(MAX_INSTRUCCION + 1))),
            con("permisos", json!({"permitidos":"Read","prohibidos":[]})), con("permisos", json!({"permitidos":[3],"prohibidos":[]})),
            dest(json!({"tipo":"remoto","ruta":"/x","rama":"r"})), dest(json!({"tipo":"nuevo","ruta":"","rama":"r"})),
            dest(json!({"tipo":"nuevo","ruta":"/x","rama":"mala rama"})), dest(json!({"tipo":"nuevo","ruta":"/x","rama":"a..b"})),
            dest(json!({"tipo":"nuevo","ruta":"/x","rama":"-x"})), dest(json!({"tipo":"nuevo","ruta":"/x"})),
            ev("delegacion.progreso", json!({"delegacion_id":"d","fase":"medio"})), ev("delegacion.progreso", json!({"fase":"inicio"})),
            ev("delegacion.progreso", json!({"delegacion_id":"d","fase":"herramienta","herramienta":5})),
            fin("resultado", json!("bien")), fin("commits", json!("abc")), fin("commits", json!([{"sha":"zzzzzzz","mensaje":"x"}])),
            fin("commits", json!([{"sha":"abc1234"}])), fin("archivos_cambiados", json!(-2)), fin("duracion_s", json!(-1)), fin("resumen", json!(3))];
        casos.push(ev("delegacion.fin", json!({"resultado":"ok"})));
        for l in casos { assert!(parse_linea(&l).is_err(), "{} debió rechazarse", &l[..l.len().min(160)]); }
        // otros delegacion.* desconocidos no se validan (versiones futuras)
        assert!(parse_linea(&ev("delegacion.otra", json!({"x":1}))).is_ok());
    }
    #[test]
    fn deleg_responder_y_listados() {
        // responder: solo los campos del contrato; aprobado explícito; existente exige repo
        let r = validar_responder(&json!({"solicitud_id":"s","nonce":"n","aprobado":true,"instruccion":"Haz X","destino":{"tipo":"existente","repo":"~/r"},"extra":1})).unwrap();
        assert_eq!(r, json!({"solicitud_id":"s","nonce":"n","aprobado":true,"instruccion":"Haz X","destino":{"tipo":"existente","repo":"~/r"}}));
        assert_eq!(validar_responder(&json!({"solicitud_id":"s","nonce":"n","aprobado":false,"instruccion":"x"})).unwrap(),
                   json!({"solicitud_id":"s","nonce":"n","aprobado":false}));
        assert_eq!(validar_responder(&json!({"solicitud_id":"s","nonce":"n","aprobado":true,"destino":{"tipo":"nuevo","repo":"~/r"}})).unwrap()["destino"], json!({"tipo":"nuevo"}));
        for d in [json!({"solicitud_id":"s","aprobado":true}), json!({"solicitud_id":"s","nonce":"","aprobado":true}),
                  json!({"solicitud_id":"s","nonce":"n","aprobado":"sí"}), json!({"solicitud_id":"s","nonce":"n"}),
                  json!({"solicitud_id":"s","nonce":"n","aprobado":true,"instruccion":"   "}),
                  json!({"solicitud_id":"s","nonce":"n","aprobado":true,"destino":{"tipo":"existente"}}),
                  json!({"solicitud_id":"s","nonce":"n","aprobado":true,"destino":{"tipo":"luna"}})] {
            assert!(validar_responder(&d).is_err(), "{d} debió rechazarse");
        }
        assert!(validar_cancelar_deleg(&json!({})).is_err());
        assert_eq!(validar_cancelar_deleg(&json!({"delegacion_id":"d","x":1})).unwrap(), json!({"delegacion_id":"d"}));
        // listado: más reciente primero, entradas malas fuera, en_curso sin id → null
        let l = normalizar_listado(&json!({"en_curso":{"titulo":"x"},"historial":[
            {"delegacion_id":"a","fecha":100.0,"titulo":"A","destino":{"tipo":"nuevo","ruta":"~/p/a"},"rama":"r","resultado":"ok","resumen":"s"},
            {"delegacion_id":"b","fecha":300.0,"titulo":"B","destino":"~/p/b","rama":"r","resultado":"cancelada","resumen":"s"},
            {"delegacion_id":"c","fecha":200.0,"titulo":"C","resultado":"rarísimo"}, {"titulo":"sin id","resultado":"ok"}]})).unwrap();
        assert_eq!(l["en_curso"], Value::Null);
        assert_eq!(l["historial"].as_array().unwrap().iter().map(|x| x["delegacion_id"].as_str().unwrap()).collect::<Vec<_>>(), ["b", "a"]);
        assert_eq!((l["descartados"].as_u64(), l["historial"][0]["destino"]["ruta"].as_str()), (Some(2), Some("~/p/b")));
        assert_eq!(normalizar_listado(&json!({})).unwrap()["historial"], json!([]), "historial ausente → vacío");
        assert!(normalizar_listado(&json!({"historial":"x"})).is_err());
        let l = normalizar_listado(&json!({"en_curso":{"delegacion_id":"d9","titulo":"T"}})).unwrap();
        assert_eq!(l["en_curso"]["delegacion_id"], "d9");
        // proyectos: rutas absolutas o ~/, tipo conocido, sin duplicados, ordenados
        let p = normalizar_proyectos(&json!({"proyectos":[{"nombre":"zeta","ruta":"/home/j/zeta","tipo":"repo"},{"nombre":"Alfa","ruta":"~/jarvis-proyectos/alfa","tipo":"jarvis"},
            {"nombre":"dup","ruta":"/home/j/zeta","tipo":"repo"},{"nombre":"rel","ruta":"rel/x","tipo":"repo"},{"nombre":"t","ruta":"/x","tipo":"otro"},{"ruta":"/y","tipo":"repo"}]})).unwrap();
        assert_eq!(p["proyectos"].as_array().unwrap().iter().map(|x| x["nombre"].as_str().unwrap()).collect::<Vec<_>>(), ["Alfa", "zeta"]);
        assert_eq!(p["descartados"], 3);
        assert!(normalizar_proyectos(&json!({})).is_err());
        // grafo con tarea
        let g = Grafo::desde(&json!({"nodos":[{"id":"yo","tipo":"yo","etiqueta":"J"},{"id":"p","tipo":"proyecto","etiqueta":"P"},{"id":"t","tipo":"tarea","etiqueta":"T"}],
                                     "aristas":[{"de":"t","a":"p","tipo":"en"}]})).unwrap();
        assert_eq!(g.nodos[2].tipo, "tarea");
    }
    #[test]
    fn deleg_auxiliares() {
        assert_eq!(slug_de("Desarróllame una app de conversión de monedas, por favor"), "app-conversion-monedas");
        assert_eq!(slug_de("¡¡!!"), "tarea");
        assert_eq!(titulo_de("Jarvis, desarrolla un conversor de monedas en Python."), "Conversor de monedas en Python");
        assert!(rama_valida(&format!("jarvis/x-{}", sello_local())));
        for r in ["", "a b", "a..b", "/a", "a/", "a.lock", "a~1", "a:b", "-x"] { assert!(!rama_valida(r), "{r:?}"); }
        let p = normalizar_proyectos(&json!({"proyectos": proyectos_ejemplo()})).unwrap();
        assert_eq!(p["proyectos"].as_array().unwrap().len(), proyectos_ejemplo().len());
    }
    // ---------- v1.6 visión y v1.7 eliminar con confirmación ----------
    fn vision_ok() -> Value { json!({"turno_id":"t-1","fuente":"portal","ancho":1568,"alto":441,"app":"Firefox","url_host":"github.com"}) }
    fn sol_elim_ok() -> Value {
        json!({"solicitud_id":"elim-1","nonce":"n0nce","motivo":"Liberar espacio","caduca_ts":ahora_ts() + 600.0,
               "archivos":[{"ruta":"~/Descargas/a.iso","tipo":"archivo","tam_bytes":6114656256u64},
                           {"ruta":"/home/jp/Proyectos/viejo","tipo":"carpeta","tam_bytes":4800,"n_items":37}]})
    }
    #[test]
    fn vision_valida() {
        let s = parse_linea(&ev("turno.vision", vision_ok())).unwrap();
        let Some(Turno::Vision(v)) = Turno::desde(&s) else { panic!() };
        assert_eq!((v.fuente.as_str(), v.ancho, v.alto, v.app.as_deref(), v.url_host.as_deref()), ("portal", 1568, 441, Some("Firefox"), Some("github.com")));
        // solo texto (AT-SPI): tamaño 0 y sin app/host
        let s = parse_linea(&ev("turno.vision", json!({"turno_id":"t-1","fuente":"atspi","ancho":0,"alto":0}))).unwrap();
        assert!(matches!(Turno::desde(&s), Some(Turno::Vision(Vision { ref fuente, ancho: 0, alto: 0, app: None, url_host: None, .. })) if fuente == "atspi"));
        // host con puerto / IPv6
        for h in ["localhost:8080", "[::1]:3000", "es.wikipedia.org"] { let mut d = vision_ok(); d["url_host"] = json!(h); parse_linea(&ev("turno.vision", d)).unwrap(); }
        let con = |k: &str, v: Value| { let mut d = vision_ok(); d[k] = v; ev("turno.vision", d) };
        for l in [con("fuente", json!("camara")), con("ancho", json!(-1)), con("alto", json!("441")), con("ancho", json!(0)),
                  con("url_host", json!("https://github.com/x")), con("url_host", json!("github.com/ruta?q=1")), con("url_host", json!("a b")),
                  con("app", json!(3)), con("turno_id", json!("")), ev("turno.vision", json!({"fuente":"portal","ancho":1,"alto":1}))] {
            assert!(parse_linea(&l).is_err(), "debería rechazarse: {l}");
        }
        // vías nuevas
        for via in ["ver_pantalla", "eliminar_archivos"] { assert!(VIAS.contains(&via)); }
        assert_eq!(HERRAMIENTAS_VISION, ["captura_pantalla", "leer_ventana"]);
    }
    #[test]
    fn eliminar_eventos() {
        let s = parse_linea(&ev("archivos.eliminar.solicitud", sol_elim_ok())).unwrap();
        let Some(Aviso::Archivos(Archivos::Solicitud(sol))) = SesionF1::default().procesar(&s).pop() else { panic!() };
        assert_eq!((sol.archivos.len(), sol.archivos[1].n_items, sol.archivos[0].tam_bytes), (2, Some(37), 6114656256));
        let fin = json!({"solicitud_id":"elim-1","eliminados":["~/Descargas/a.iso"],"fallidos":[{"ruta":"/home/jp/Proyectos/viejo","motivo":"no_existe"}]});
        let s = parse_linea(&ev("archivos.eliminar.fin", fin)).unwrap();
        let Some(Archivos::Fin { solicitud_id, resultado }) = Archivos::desde(&s) else { panic!() };
        assert_eq!((solicitud_id.as_str(), resultado.eliminados.len(), resultado.fallidos[0].motivo.as_str()), ("elim-1", 1, "no_existe"));
        // hola se suscribe a archivos.*
        let v: Value = serde_json::from_str(&cmd_hola()).unwrap();
        assert!(v["datos"]["suscribir"].as_array().unwrap().iter().any(|x| x == "archivos.*"));
        // inválidos
        let con = |k: &str, v: Value| { let mut d = sol_elim_ok(); d[k] = v; ev("archivos.eliminar.solicitud", d) };
        let arch = |v: Value| { let mut d = sol_elim_ok(); d["archivos"][0] = v; ev("archivos.eliminar.solicitud", d) };
        for l in [con("nonce", json!("")), con("archivos", json!([])), con("archivos", json!("~/a")), con("caduca_ts", json!(0)), con("motivo", json!(null)),
                  arch(json!({"ruta":"Descargas/a","tipo":"archivo","tam_bytes":1})),          // ruta relativa
                  arch(json!({"ruta":"~/a/../../etc","tipo":"archivo","tam_bytes":1})),      // ..
                  arch(json!({"ruta":"~/a","tipo":"enlace","tam_bytes":1})),                 // tipo
                  arch(json!({"ruta":"~/a","tipo":"archivo","tam_bytes":-3})),               // tamaño
                  arch(json!({"ruta":"~/a","tipo":"carpeta","tam_bytes":1,"n_items":"9"})),  // n_items
                  arch(json!({"ruta":"/home/jp/Proyectos/viejo","tipo":"archivo","tam_bytes":1})), // repetida
                  ev("archivos.eliminar.fin", json!({"solicitud_id":"e","eliminados":"x"})),
                  ev("archivos.eliminar.fin", json!({"solicitud_id":"e","eliminados":[],"fallidos":[{"motivo":"x"}]})),
                  ev("archivos.eliminar.fin", json!({"eliminados":[]}))] {
            assert!(parse_linea(&l).is_err(), "debería rechazarse: {l}");
        }
        assert!(parse_linea(&ev("archivos.otro", json!({"x":1}))).is_ok(), "otros archivos.* no se validan (versiones futuras)");
        // lo que sale: solo id, nonce y aprobado (nunca rutas)
        assert_eq!(validar_responder_eliminar(&json!({"solicitud_id":"e","nonce":"n","aprobado":true,"archivos":["/etc"],"rutas":["/"]})).unwrap(),
                   json!({"solicitud_id":"e","nonce":"n","aprobado":true}));
        for d in [json!({"solicitud_id":"e","nonce":"n"}), json!({"solicitud_id":"e","nonce":"n","aprobado":"si"}), json!({"solicitud_id":"e","aprobado":true})] {
            assert!(validar_responder_eliminar(&d).is_err(), "{d}");
        }
        assert_eq!(normalizar_resultado_eliminar(&json!({})).unwrap(), json!({}));
        assert_eq!(normalizar_resultado_eliminar(&json!({"eliminados":["~/a"]})).unwrap(), json!({"eliminados":["~/a"],"fallidos":[]}));
        assert!(normalizar_resultado_eliminar(&json!({"eliminados":[3]})).is_err());
    }
    // ---------- v1.9 ----------
    fn art_ok() -> Value { json!({"artefacto_id":"20261013-1530-informe","titulo":"Informe  de ventas","tipo":"pagina","ruta":"~/Documentos/Jarvis/Artefactos/20261013-1530-informe/index.html","formato":"html","origen":"jarvis","bytes":5120}) }
    fn sis_ok() -> Value { json!({"solicitud_id":"sis-1","nonce":"n0","ajuste":"volumen_salida","valor_actual":40,"valor_nuevo":60,"caduca_ts":1760380000.0}) }
    fn est_ok() -> Value { json!({"solicitud_id":"est-1","nonce":"n0","n_archivos":12840,"bytes":734003200u64,"n_proyectos":23,"eta_min":42.5,"caduca_ts":1760380000.0}) }
    #[test]
    fn v19_artefactos() {
        let s = parse_linea(&ev("artefacto.listo", art_ok())).unwrap();
        let Some(Aviso::Artefacto(ArtefactoEv::Listo(a))) = SesionF1::default().procesar(&s).pop() else { panic!() };
        assert_eq!((a.titulo.as_str(), a.formato.as_str(), a.bytes, a.creado_ts), ("Informe de ventas", "html", 5120, None));
        let con = |k: &str, v: Value| { let mut d = art_ok(); d[k] = v; ev("artefacto.listo", d) };
        for l in [con("artefacto_id", json!("../x")), con("artefacto_id", json!("")), con("titulo", json!(" ")), con("tipo", json!("video")),
                  con("formato", json!("pdf")), con("origen", json!("web")), con("ruta", json!("Documentos/a.html")),
                  con("ruta", json!("~/a/../../etc/passwd.html")), con("ruta", json!("~/a/index.md")),   // no es .html
                  con("bytes", json!(-1)), con("bytes", json!("5"))] {
            assert!(parse_linea(&l).is_err(), "debería rechazarse: {l}");
        }
        let mut md = art_ok(); md["formato"] = json!("md"); md["ruta"] = json!("/home/jp/Documentos/Jarvis/Artefactos/x/index.md"); md["origen"] = json!("delegacion");
        assert!(parse_linea(&ev("artefacto.listo", md.clone())).is_ok());
        // listar: descarta las malas y repetidas, ordena del más reciente al más antiguo
        let mut b = md.clone(); b["artefacto_id"] = json!("20261014-0900-b");
        let mut c = art_ok(); c["artefacto_id"] = json!("20261012-0800-c"); c["creado_ts"] = json!(1760000000.0);
        let l = normalizar_artefactos(&json!({"artefactos":[art_ok(), b, json!({"titulo":"mal"}), art_ok(), c]})).unwrap();
        let ids: Vec<&str> = l["artefactos"].as_array().unwrap().iter().map(|x| x["artefacto_id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["20261012-0800-c", "20261014-0900-b", "20261013-1530-informe"]);
        assert!(normalizar_artefactos(&json!({})).is_err());
        assert_eq!(normalizar_artefactos(&json!({"items":[]})).unwrap(), json!({"artefactos":[]}));
        // leer: solo sale el id; el contenido ≤ 2 MB
        assert_eq!(validar_leer_artefacto(&json!({"artefacto_id":"a-1","ruta":"/etc/passwd"})).unwrap(), json!({"artefacto_id":"a-1"}));
        assert!(validar_leer_artefacto(&json!({"artefacto_id":"../../x"})).is_err());
        assert_eq!(normalizar_leer_artefacto(&json!({"contenido":"# Hola"})).unwrap(), json!({"contenido":"# Hola"}));
        assert!(normalizar_leer_artefacto(&json!({"contenido":"x".repeat(MAX_ARTEFACTO + 1)})).is_err());
        assert!(normalizar_leer_artefacto(&json!({})).is_err());
        // líneas grandes: solo la resp de artefacto.leer pasa de 64 KiB
        let grande = "a".repeat(300_000);
        let resp = json!({"v":1,"tipo":"resp","nombre":"artefacto.leer","ref":"ui-1","datos":{"contenido":grande}}).to_string();
        assert!(parse_linea(&resp).is_ok());
        let otro = json!({"v":1,"tipo":"evento","nombre":"turno.respuesta","seq":1,"datos":{"turno_id":"t","texto_completo":grande}}).to_string();
        assert!(parse_linea(&otro).is_err());
        let enorme = json!({"v":1,"tipo":"resp","nombre":"artefacto.leer","ref":"ui-1","datos":{"contenido":"a".repeat(MAX_LINEA_ARTEFACTO)}}).to_string();
        assert!(parse_linea(&enorme).is_err());
    }
    #[test]
    fn v19_atencion_y_preguntas() {
        let s = parse_linea(&ev("atencion.requerida", json!({"tipo":"delegacion.solicitud","ref_id":"sol-1","titulo":"Crear  CLI"}))).unwrap();
        let Some(Aviso::Atencion(a)) = SesionF1::default().procesar(&s).pop() else { panic!() };
        assert_eq!((a.clase.as_str(), a.ref_id.as_str(), a.titulo.as_str()), ("delegacion", "sol-1", "Crear CLI"));
        assert_eq!(clase_atencion("turno.pregunta"), "pregunta");
        assert_eq!(clase_atencion("archivos.eliminar.solicitud"), "archivos");
        assert_eq!(clase_atencion("estudio"), "estudio");
        for d in [json!({"tipo":"delegacion","titulo":"x"}), json!({"tipo":"","ref_id":"a","titulo":""}), json!({"tipo":"a b","ref_id":"a","titulo":""}),
                  json!({"tipo":"sistema","ref_id":"a"}), json!({"tipo":"sistema","ref_id":"a","titulo":"x".repeat(301)})] {
            assert!(parse_linea(&ev("atencion.requerida", d.clone())).is_err(), "{d}");
        }
        assert!(parse_linea(&ev("atencion.resuelta", json!({"ref_id":"sol-1"}))).is_ok());
        assert!(parse_linea(&ev("atencion.resuelta", json!({}))).is_err());
        // turno.pregunta
        let p = json!({"turno_id":"t-1","pregunta_id":"p-1","pregunta":"¿Para qué carpeta?","opciones":["Documentos"," Descargas "],"multiple":false,"libre":true});
        let s = parse_linea(&ev("turno.pregunta", p.clone())).unwrap();
        let Some(Turno::Pregunta(q)) = Turno::desde(&s) else { panic!() };
        assert_eq!((q.opciones, q.multiple, q.libre), (vec!["Documentos".to_string(), "Descargas".to_string()], false, true));
        let sin = Pregunta::desde(&json!({"turno_id":"t","pregunta_id":"p","pregunta":"¿Cuál?","multiple":true,"libre":false})).unwrap();
        assert!(sin.libre && !sin.multiple, "sin opciones: campo libre obligatorio y nunca múltiple");
        let con = |k: &str, v: Value| { let mut d = p.clone(); d[k] = v; ev("turno.pregunta", d) };
        for l in [con("pregunta", json!("")), con("pregunta_id", json!("p 1")), con("opciones", json!(["a","b","c","d","e"])),
                  con("opciones", json!(["a","A"])), con("opciones", json!([""])), con("opciones", json!([3])), con("multiple", json!("si")),
                  con("turno_id", json!(""))] {
            assert!(parse_linea(&l).is_err(), "debería rechazarse: {l}");
        }
        // pregunta.responder: solo id y respuesta
        assert_eq!(validar_responder_pregunta(&json!({"pregunta_id":"p-1","respuesta":"  Documentos ","extra":1})).unwrap(), json!({"pregunta_id":"p-1","respuesta":"Documentos"}));
        assert_eq!(validar_responder_pregunta(&json!({"pregunta_id":"p-1","respuesta":["a"," b "]})).unwrap(), json!({"pregunta_id":"p-1","respuesta":["a","b"]}));
        for d in [json!({"pregunta_id":"p-1","respuesta":""}), json!({"pregunta_id":"p-1","respuesta":[]}), json!({"pregunta_id":"p-1","respuesta":["a","a"]}),
                  json!({"pregunta_id":"p-1","respuesta":["a","b","c","d","e"]}), json!({"pregunta_id":"p-1","respuesta":3}), json!({"respuesta":"a"}),
                  json!({"pregunta_id":"p-1","respuesta":"x".repeat(2001)})] {
            assert!(validar_responder_pregunta(&d).is_err(), "{d}");
        }
        // hola se suscribe a lo nuevo; las vías nuevas son conocidas
        let v: Value = serde_json::from_str(&cmd_hola()).unwrap();
        let subs = v["datos"]["suscribir"].as_array().unwrap();
        for x in ["artefacto.*", "atencion.*", "sistema.*", "estudio.*"] { assert!(subs.iter().any(|s| s == x), "{x}"); }
        for x in ["crear_artefacto", "preguntar", "info_sistema", "cambiar_ajuste", "estudiar_carpetas", "consultar_conocimiento"] { assert!(VIAS.contains(&x)); }
        for x in ["tema", "persona", "documento"] { assert!(TIPOS_NODO.contains(&x)); }
        let g = Grafo::desde(&json!({"nodos":[{"id":"yo","tipo":"yo","etiqueta":"Tú"},{"id":"t1","tipo":"tema","etiqueta":"Pagos"},
            {"id":"p1","tipo":"persona","etiqueta":"Carla"},{"id":"d1","tipo":"documento","etiqueta":"README.md"}],"aristas":[{"de":"yo","a":"t1","tipo":"x"}]})).unwrap();
        assert_eq!(g.nodos.len(), 4);
    }
    #[test]
    fn v19_sistema() {
        let s = parse_linea(&ev("sistema.cambio.solicitud", sis_ok())).unwrap();
        let Some(Aviso::Sistema(SistemaEv::Solicitud(x))) = SesionF1::default().procesar(&s).pop() else { panic!() };
        assert_eq!((x.ajuste.as_str(), x.valor_actual.clone(), x.valor_nuevo.clone()), ("volumen_salida", json!(40), json!(60)));
        let mut t = sis_ok(); t["ajuste"] = json!("tema"); t["valor_actual"] = json!("claro"); t["valor_nuevo"] = json!("oscuro");
        assert!(parse_linea(&ev("sistema.cambio.solicitud", t)).is_ok());
        let mut b = sis_ok(); b["ajuste"] = json!("no_molestar"); b["valor_actual"] = Value::Null; b["valor_nuevo"] = json!(true);
        assert!(parse_linea(&ev("sistema.cambio.solicitud", b)).is_ok());
        let con = |k: &str, v: Value| { let mut d = sis_ok(); d[k] = v; ev("sistema.cambio.solicitud", d) };
        for l in [con("nonce", json!("")), con("ajuste", json!("rm -rf")), con("valor_nuevo", Value::Null), con("valor_nuevo", json!({"a":1})),
                  con("valor_nuevo", json!("x".repeat(65))), con("caduca_ts", json!(0)), con("solicitud_id", json!(""))] {
            assert!(parse_linea(&l).is_err(), "debería rechazarse: {l}");
        }
        let s = parse_linea(&ev("sistema.cambio.fin", json!({"ok":true,"valor":60}))).unwrap();
        let Some(SistemaEv::Fin(f)) = SistemaEv::desde(&s) else { panic!() };
        assert!(f.ok && f.valor == json!(60) && f.solicitud_id.is_none());
        assert!(parse_linea(&ev("sistema.cambio.fin", json!({"valor":60}))).is_err());
        assert!(parse_linea(&ev("sistema.otro", json!({}))).is_ok(), "otros sistema.* no se validan (versiones futuras)");
        // lo que sale: solo id, nonce y aprobado (nunca el ajuste ni el valor)
        assert_eq!(validar_responder_solicitud(&json!({"solicitud_id":"sis-1","nonce":"n","aprobado":true,"valor_nuevo":100,"ajuste":"brillo"}), "sistema.cambio.responder").unwrap(),
                   json!({"solicitud_id":"sis-1","nonce":"n","aprobado":true}));
        assert!(validar_responder_solicitud(&json!({"solicitud_id":"sis-1","nonce":"n","aprobado":1}), "x").is_err());
        assert_eq!(normalizar_resp_sistema(&json!({})).unwrap(), json!({}));
        assert_eq!(normalizar_resp_sistema(&json!({"ok":false,"valor":40,"motivo":"sin pactl"})).unwrap(), json!({"ok":false,"valor":40,"motivo":"sin pactl"}));
    }
    #[test]
    fn v19_estudio() {
        let s = parse_linea(&ev("estudio.solicitud", est_ok())).unwrap();
        let Some(Aviso::Estudio(EstudioEv::Solicitud(x))) = SesionF1::default().procesar(&s).pop() else { panic!() };
        assert_eq!((x.n_archivos, x.n_proyectos, x.eta_min), (12840, 23, 42.5));
        let con = |k: &str, v: Value| { let mut d = est_ok(); d[k] = v; ev("estudio.solicitud", d) };
        for l in [con("n_archivos", json!(-1)), con("bytes", json!("1")), con("eta_min", json!(-2)), con("nonce", json!("")), con("caduca_ts", Value::Null)] {
            assert!(parse_linea(&l).is_err(), "debería rechazarse: {l}");
        }
        let p = json!({"fase":"extraccion","hechos":120,"total":12840,"actual":"Proyectos/jarvis/README.md","pausado":false});
        let s = parse_linea(&ev("estudio.progreso", p.clone())).unwrap();
        let Some(EstudioEv::Progreso(g)) = EstudioEv::desde(&s) else { panic!() };
        assert_eq!((g.hechos, g.actual.as_deref()), (120, Some("Proyectos/jarvis/README.md")));
        // la ruta actual debe ser relativa: absoluta, ~ o con .. → se descarta (el progreso vale)
        for r in ["/etc/shadow", "~/x", "a/../../b"] {
            let mut q = p.clone(); q["actual"] = json!(r);
            assert_eq!(ProgresoEstudio::desde(&q).unwrap().actual, None, "{r}");
        }
        let mut q = p.clone(); q["hechos"] = json!(99999);
        assert_eq!(ProgresoEstudio::desde(&q).unwrap().hechos, 12840, "hechos ≤ total");
        for d in [json!({"hechos":1,"total":2}), json!({"fase":"x y","hechos":1,"total":2}), json!({"fase":"a","hechos":-1,"total":2}), json!({"fase":"a","hechos":1,"total":2,"pausado":"no"})] {
            assert!(parse_linea(&ev("estudio.progreso", d.clone())).is_err(), "{d}");
        }
        let s = parse_linea(&ev("estudio.fin", json!({"n_archivos":12840,"n_proyectos":23,"n_fragmentos":48211,"duracion_s":2531.4}))).unwrap();
        assert!(matches!(EstudioEv::desde(&s), Some(EstudioEv::Fin(FinEstudio { n_fragmentos: 48211, .. }))));
        assert!(parse_linea(&ev("estudio.fin", json!({"n_archivos":1}))).is_err());
        assert_eq!(normalizar_estado_estudio(&json!({"activo":false})).unwrap(), json!({"activo":false}));
        assert_eq!(normalizar_estado_estudio(&json!({})).unwrap(), json!({"activo":false}));
        let e = normalizar_estado_estudio(&json!({"activo":true,"progreso":{"fase":"resumen","hechos":3,"total":23,"pausado":true}})).unwrap();
        assert_eq!((e["activo"].clone(), e["fase"].clone(), e["pausado"].clone()), (json!(true), json!("resumen"), json!(true)));
        let e = normalizar_estado_estudio(&json!({"fase":"extraccion","hechos":3,"total":5})).unwrap();
        assert_eq!(e["activo"], json!(true));
    }
    #[test]
    fn sim_vision_archivos_navegador() {
        let mut s = Sim::new();
        s.cola.clear(); s.estado = "inactivo".into();
        // visión: captura + ventana en paralelo, marca y respuesta
        s.cmd("texto.enviar", &json!({"texto":"¿Qué estoy viendo en la pantalla?"})).unwrap();
        let m = vaciar(&mut s);
        assert!(m.iter().any(|x| x["nombre"] == "turno.intencion" && x["datos"]["via"] == "ver_pantalla"));
        let herr: Vec<(&str, &str)> = m.iter().filter(|x| x["nombre"] == "turno.agente" && x["datos"]["fase"] == "herramienta")
            .map(|x| (x["datos"]["herramienta"].as_str().unwrap(), x["datos"]["detalle"].as_str().unwrap())).collect();
        assert_eq!(herr, [("captura_pantalla", "running"), ("leer_ventana", "running"), ("leer_ventana", "completed"), ("captura_pantalla", "completed")]);
        let v = m.iter().find(|x| x["nombre"] == "turno.vision").expect("turno.vision");
        assert_eq!((v["datos"]["fuente"].as_str(), v["datos"]["url_host"].as_str()), (Some("portal"), Some("github.com")));
        assert!(m.iter().any(|x| x["nombre"] == "turno.respuesta" && x["datos"]["texto_completo"].as_str().unwrap().contains("jarvis-personal")));
        s.estado = "inactivo".into();
        s.cmd("texto.enviar", &json!({"texto":"lee el texto de la pantalla"})).unwrap();
        let m = vaciar(&mut s);
        let v = m.iter().find(|x| x["nombre"] == "turno.vision").unwrap();
        assert_eq!((v["datos"]["fuente"].as_str(), v["datos"]["ancho"].as_u64()), (Some("atspi"), Some(0)));
        assert!(m.iter().any(|x| x["datos"]["herramienta"] == "captura_pantalla" && x["datos"]["detalle"] == "denegado"));
        // archivos y navegador de Hermes
        for (texto, esperadas) in [("busca el archivo de mis notas y añade una sección", vec!["search_files", "read_file", "patch"]),
                                   ("navega a la página de horarios", vec!["browser_navigate", "browser_snapshot", "browser_click", "browser_snapshot"])] {
            s.estado = "inactivo".into();
            s.cmd("texto.enviar", &json!({"texto":texto})).unwrap();
            let m = vaciar(&mut s);
            let h: Vec<&str> = m.iter().filter(|x| x["nombre"] == "turno.agente" && x["datos"]["detalle"] == "running").map(|x| x["datos"]["herramienta"].as_str().unwrap()).collect();
            assert_eq!(h, esperadas, "{texto}");
        }
    }
    #[test]
    fn sim_eliminar() {
        let mut s = Sim::new();
        s.cola.clear(); s.estado = "inactivo".into();
        let todo = |s: &mut Sim| { for e in s.deleg.cola.iter_mut() { e.0 = 0; } vaciar(s) };
        s.cmd("texto.enviar", &json!({"texto":"Elimina las descargas viejas"})).unwrap();
        let m = vaciar(&mut s);
        assert!(m.iter().any(|x| x["nombre"] == "turno.intencion" && x["datos"]["via"] == "eliminar_archivos"));
        assert!(m.iter().any(|x| x["nombre"] == "turno.oracion" && x["datos"]["texto"].as_str().unwrap().contains("para que lo confirmes")));
        let sol = SolicitudEliminar::desde(&m.iter().find(|x| x["nombre"] == "archivos.eliminar.solicitud").expect("solicitud")["datos"]).unwrap();
        assert_eq!(sol.archivos.len(), 4);
        assert!(!m.iter().any(|x| x["nombre"] == "archivos.eliminar.fin"), "sin confirmar no se mueve nada");
        let base = json!({"solicitud_id": sol.solicitud_id, "nonce": sol.nonce, "aprobado": true});
        let mut mal = base.clone(); mal["nonce"] = json!("otro");
        assert!(s.cmd("archivos.eliminar.responder", &mal).unwrap_err().starts_with("invalido"));
        assert!(s.cmd("archivos.eliminar.responder", &json!({"solicitud_id": sol.solicitud_id, "nonce": sol.nonce})).unwrap_err().starts_with("invalido"));
        let r = s.cmd("archivos.eliminar.responder", &base).unwrap();
        let r = normalizar_resultado_eliminar(&r).unwrap();
        assert_eq!((r["eliminados"].as_array().unwrap().len(), r["fallidos"][0]["motivo"].as_str()), (3, Some("no_existe")));
        assert!(s.cmd("archivos.eliminar.responder", &base).unwrap_err().starts_with("invalido"), "una solicitud se responde una sola vez");
        let m = todo(&mut s);
        let fin = m.iter().find(|x| x["nombre"] == "archivos.eliminar.fin").expect("fin");
        assert_eq!(fin["datos"]["solicitud_id"], json!(sol.solicitud_id));
        // cancelar → {} y nada se mueve; caducada → invalido
        s.estado = "inactivo".into();
        s.cmd("texto.enviar", &json!({"texto":"borra eso"})).unwrap();
        let sol = SolicitudEliminar::desde(&vaciar(&mut s).iter().find(|x| x["nombre"] == "archivos.eliminar.solicitud").unwrap()["datos"]).unwrap();
        assert_eq!(s.cmd("archivos.eliminar.responder", &json!({"solicitud_id": sol.solicitud_id, "nonce": sol.nonce, "aprobado": false})).unwrap(), json!({}));
        assert!(!todo(&mut s).iter().any(|x| x["nombre"] == "archivos.eliminar.fin"));
        s.estado = "inactivo".into();
        s.cmd("texto.enviar", &json!({"texto":"manda a la papelera lo viejo"})).unwrap();
        let sol = SolicitudEliminar::desde(&vaciar(&mut s).iter().find(|x| x["nombre"] == "archivos.eliminar.solicitud").unwrap()["datos"]).unwrap();
        s.elim.as_mut().unwrap().caduca_ts = ahora_ts() - 1.0;
        assert!(s.cmd("archivos.eliminar.responder", &json!({"solicitud_id": sol.solicitud_id, "nonce": sol.nonce, "aprobado": true})).unwrap_err().contains("caduc"));
    }
    #[test]
    fn sim_delegacion() {
        let mut s = Sim::new();
        s.cola.clear(); s.estado = "inactivo".into();
        let todo = |s: &mut Sim| { for e in s.deleg.cola.iter_mut() { e.0 = 0; } vaciar(s) };
        // 1) petición → vía delegar_desarrollo, Jarvis lo dice y llega la solicitud (nada se ejecuta aún)
        s.cmd("texto.enviar", &json!({"texto":"Jarvis, desarróllame un conversor de monedas en Python"})).unwrap();
        let m = vaciar(&mut s);
        assert!(m.iter().any(|x| x["nombre"] == "turno.intencion" && x["datos"]["via"] == "delegar_desarrollo"));
        assert!(m.iter().any(|x| x["nombre"] == "turno.oracion" && x["datos"]["texto"].as_str().unwrap().contains("para que la revises y confirmes")));
        let sol = m.iter().find(|x| x["nombre"] == "delegacion.solicitud").expect("solicitud")["datos"].clone();
        let sv = SolicitudDeleg::desde(&sol).unwrap();
        assert_eq!((sv.destino.tipo.as_str(), sv.titulo.as_str()), ("nuevo", "Conversor de monedas en Python"));
        assert!(sv.destino.rama.starts_with("jarvis/conversor-monedas-python-") && sv.caduca_ts > ahora_ts() + 500.0, "{sv:?}");
        assert!(s.deleg.en_curso.is_none() && s.deleg.cola.is_empty(), "sin confirmar no arranca nada");
        // 2) nonce incorrecto / solicitud desconocida → invalido
        let base = json!({"solicitud_id":sv.solicitud_id,"nonce":sv.nonce,"aprobado":true});
        let mut mal = base.clone(); mal["nonce"] = json!("otro");
        assert!(s.cmd("delegacion.responder", &mal).unwrap_err().starts_with("invalido"));
        let mut mal = base.clone(); mal["solicitud_id"] = json!("sol-99");
        assert!(s.cmd("delegacion.responder", &mal).unwrap_err().starts_with("invalido"));
        // 3) confirmar con instrucción editada y destino existente
        let rp = s.cmd("proyectos.listar", &json!({})).unwrap();
        let repo = rp["proyectos"][0]["ruta"].as_str().unwrap().to_string();
        let mut ok = base.clone(); ok["instruccion"] = json!("## Objetivo\nOtra cosa"); ok["destino"] = json!({"tipo":"existente","repo":repo});
        let id = s.cmd("delegacion.responder", &ok).unwrap()["delegacion_id"].as_str().unwrap().to_string();
        assert!(s.cmd("delegacion.responder", &ok).unwrap_err().starts_with("invalido"), "una solicitud solo se responde una vez");
        let l = normalizar_listado(&s.cmd("delegacion.listar", &json!({})).unwrap()).unwrap();
        assert_eq!((l["en_curso"]["delegacion_id"].as_str(), l["en_curso"]["destino"]["repo"].as_str()), (Some(id.as_str()), Some(repo.as_str())));
        // 4) otra solicitud mientras hay una en curso → ocupado
        s.cmd("texto.enviar", &json!({"texto":"desarrolla una lista de tareas"})).unwrap();
        let sol2 = vaciar(&mut s).into_iter().find(|x| x["nombre"] == "delegacion.solicitud").unwrap()["datos"].clone();
        let r2 = json!({"solicitud_id":sol2["solicitud_id"],"nonce":sol2["nonce"],"aprobado":true});
        assert!(s.cmd("delegacion.responder", &r2).unwrap_err().starts_with("ocupado"));
        // 5) progreso con varias herramientas y fin con commits; el grafo gana proyecto + tarea
        let n0 = s.grafo.0.len();
        let m = todo(&mut s);
        let herr: Vec<&str> = m.iter().filter(|x| x["nombre"] == "delegacion.progreso" && x["datos"]["fase"] == "herramienta")
            .map(|x| x["datos"]["herramienta"].as_str().unwrap()).collect();
        assert_eq!(herr, ["TodoWrite", "Write", "Write", "Bash", "Edit", "Bash"]);
        let fin = FinDeleg::desde(&m.iter().find(|x| x["nombre"] == "delegacion.fin").unwrap()["datos"]).unwrap();
        assert_eq!((fin.resultado.as_str(), fin.commits.len(), fin.delegacion_id.as_str()), ("ok", 3, id.as_str()));
        assert!(m.iter().any(|x| x["nombre"] == "memoria.cambio"));
        let g = Grafo::desde(&s.cmd("memoria.grafo", &json!({})).unwrap()).unwrap();
        assert_eq!(g.nodos.len(), n0 + 2);
        assert!(g.nodos.iter().any(|n| n.tipo == "tarea") && g.aristas.iter().any(|a| a.tipo == "en"));
        let l = normalizar_listado(&s.cmd("delegacion.listar", &json!({})).unwrap()).unwrap();
        assert_eq!((l["en_curso"].is_null(), l["historial"][0]["resultado"].as_str(), l["historial"][0]["commits"].as_array().map(|a| a.len())), (true, Some("ok"), Some(3)));
        // 6) la segunda solicitud sigue pendiente: ahora sí se puede confirmar; luego se cancela
        let id2 = s.cmd("delegacion.responder", &r2).unwrap()["delegacion_id"].as_str().unwrap().to_string();
        assert_eq!(s.cmd("delegacion.cancelar", &json!({"delegacion_id":"otra"})).unwrap()["cancelada"], false);
        assert_eq!(s.cmd("delegacion.cancelar", &json!({"delegacion_id":id2})).unwrap()["cancelada"], true);
        let m = todo(&mut s);
        let fin = m.iter().find(|x| x["nombre"] == "delegacion.fin").unwrap();
        assert_eq!(fin["datos"]["resultado"], "cancelada");
        assert!(!m.iter().any(|x| x["nombre"] == "delegacion.progreso" && x["datos"]["fase"] == "herramienta"), "tras cancelar no hay más herramientas");
        // 7) caducidad
        s.cmd("texto.enviar", &json!({"texto":"desarrolla algo que caduca"})).unwrap();
        let sol3 = vaciar(&mut s).into_iter().find(|x| x["nombre"] == "delegacion.solicitud").unwrap()["datos"].clone();
        assert!(sol3["caduca_ts"].as_f64().unwrap() < ahora_ts() + 30.0);
        s.deleg.pendiente.as_mut().unwrap().caduca_ts = ahora_ts() - 1.0;
        let e = s.cmd("delegacion.responder", &json!({"solicitud_id":sol3["solicitud_id"],"nonce":sol3["nonce"],"aprobado":true})).unwrap_err();
        assert!(e.starts_with("invalido") && e.contains("caduc"), "{e}");
        // 8) rechazar (Cancelar en la tarjeta)
        s.cmd("texto.enviar", &json!({"texto":"desarrolla un juego"})).unwrap();
        let sol4 = vaciar(&mut s).into_iter().find(|x| x["nombre"] == "delegacion.solicitud").unwrap()["datos"].clone();
        assert_eq!(s.cmd("delegacion.responder", &json!({"solicitud_id":sol4["solicitud_id"],"nonce":sol4["nonce"],"aprobado":false})).unwrap(), json!({}));
        assert!(s.deleg.en_curso.is_none() && s.deleg.pendiente.is_none());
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
