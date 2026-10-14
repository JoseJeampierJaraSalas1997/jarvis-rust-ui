//! v1.14 — Ejecutar: abrir apps, comandos y levantar proyectos (contrato app-v1 §v1.14). Decisión de Jeampier: «todo libre salvo lo
//! peligroso». El backend (`jarvis/ejecutor.py`) decide; la app solo muestra y confirma.
//!
//! Lo que entra (validado; un evento mal formado se descarta entero, como en el resto de módulos):
//! - `ejecutor.solicitud {solicitud_id, nonce, comando, carpeta, motivo, origen: hermes|jarvis, especialista?, caduca_ts?}` → tarjeta.
//!   `caduca_ts` es aditivo (el contrato fija 5 min); sin él la webview cuenta 5 min desde que llega.
//! - `ejecutor.proceso {proceso_id, nombre, comando, carpeta, estado: corriendo|terminado|fallo|detenido, codigo?, url?}` en cada cambio.
//!   `url` solo http/https sin espacios ni caracteres de control (la abre el backend con `ejecutor.abrir_url`; la app nunca navega).
//! - `ejecutor.salida {proceso_id, lineas: [str]}` (≤ 4 Hz y ≤ 50 líneas, como el esquema; ≤ 16 KiB por línea).
//! - `ejecutor.accion {tipo: app|abrir|comando, resumen, codigo?}` → línea compacta en la conversación.
//!
//! Lo que sale (`enviar_cmd`): `ejecutor.responder` SOLO `{solicitud_id, nonce, aprobar}` (bool explícito); `ejecutor.procesos` vacío;
//! `ejecutor.detener` / `suscribir` / `desuscribir` / `abrir_url` SOLO `{proceso_id}`. La `resp` de `ejecutor.procesos` se normaliza
//! (los procesos mal formados se descartan sin dejar el panel en blanco).
use super::{d_opt_txt, d_txt, d_txt_lleno};
use super::v113::id_especialista_ok;
use serde::Serialize;
use serde_json::{json, Map, Value};

/// Estados de un proceso largo.
pub const ESTADOS_PROCESO: &[&str] = &["corriendo", "terminado", "fallo", "detenido"];
/// Quién pide un comando peligroso.
/// v1.17: `web` y `escritorio` (tarjeta de OK de una acción en Chrome o en el escritorio; ver `v117.rs`).
pub const ORIGENES_EJECUTOR: &[&str] = &["hermes", "jarvis", "web", "escritorio"];
/// Tipos de `ejecutor.accion`. v1.17 añade `web`, `escritorio`, `documento` y `chrome`.
pub const TIPOS_ACCION: &[&str] = &["app", "abrir", "comando", "web", "escritorio", "documento", "chrome"];
/// v1.17: `tipo` de una `ejecutor.solicitud` (aditivo; uno desconocido se ignora, no descarta la tarjeta).
pub const TIPOS_SOLICITUD: &[&str] = &["ejecutar", "levantar", "abrir", "web", "escritorio"];
/// v1.17: quién pidió la acción web/escritorio (`pedido_por`).
pub const PEDIDO_POR: &[&str] = &["hermes", "jarvis"];
/// Caducidad de una solicitud si el backend no manda `caduca_ts` (contrato: 5 min).
pub const CADUCA_EJECUTOR_S: f64 = 300.0;
const MAX_ID: usize = 100;
const MAX_COMANDO: usize = 8000;
const MAX_CARPETA: usize = 4096;
const MAX_MOTIVO: usize = 600;
const MAX_NOMBRE: usize = 200;
const MAX_URL: usize = 2048;
const MAX_RESUMEN: usize = 600;
const MAX_DESTINO: usize = 300;
const MAX_LINEAS: usize = 50;
const MAX_LINEA: usize = 16 * 1024;
const MAX_PROCESOS: usize = 100;

/// Id de solicitud o de proceso (`p-<hex>`, `x-<hex>`…): letras, cifras, `-`, `_` y `.`; nada de rutas.
pub fn id_ejecutor_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= MAX_ID && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}
fn d_id(d: &Value, k: &str, c: &str) -> Result<String, String> {
    let v = d_txt(d, k, c)?.trim();
    if !id_ejecutor_ok(v) { return Err(format!("{c} {k} inválido")); }
    Ok(v.to_string())
}
/// Texto obligatorio sin caracteres de control salvo `\t` (y `\n` si `multilinea`), ≤ `max` caracteres.
fn d_texto(d: &Value, k: &str, c: &str, max: usize, multilinea: bool) -> Result<String, String> {
    let t = d_txt_lleno(d, k, c, max)?;
    if t.chars().any(|x| x.is_control() && x != '\t' && !(multilinea && x == '\n')) { return Err(format!("{c} {k} con caracteres de control")); }
    Ok(t.to_string())
}
/// URL que la app puede MOSTRAR: http(s), con host, sin espacios ni caracteres de control. (No se abre desde la webview.)
pub fn url_ok(u: &str) -> bool {
    let r = u.strip_prefix("http://").or_else(|| u.strip_prefix("https://"));
    u.len() <= MAX_URL && r.is_some_and(|r| !r.is_empty() && !r.starts_with('/') && !r.starts_with('@'))
        && !u.chars().any(|c| c.is_whitespace() || c.is_control() || "<>\"'`\\".contains(c))
}
fn d_opt_codigo(d: &Value, c: &str) -> Result<Option<i64>, String> {
    match d.get("codigo") {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_i64().map(Some).ok_or(format!("{c} codigo no es un entero")),
    }
}

/// `ejecutor.solicitud`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SolicitudEjecutor {
    pub solicitud_id: String, pub nonce: String, pub comando: String, pub carpeta: String, pub motivo: String, pub origen: String,
    #[serde(skip_serializing_if = "Option::is_none")] pub especialista: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub caduca_ts: Option<f64>,
    /// v1.17 (aditivos): `tipo` (ejecutar|levantar|abrir|web|escritorio), `destino` humano («Chrome · aybarsac.com · mail.google.com»),
    /// `pedido_por` (hermes|jarvis) y `medio_id` (captura registrada como medio, `m-<16 hex>`; propuesta: el backend aún no la manda).
    #[serde(skip_serializing_if = "Option::is_none")] pub tipo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub destino: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub pedido_por: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub medio_id: Option<String>,
}
impl SolicitudEjecutor {
    pub fn desde(d: &Value) -> Result<SolicitudEjecutor, String> {
        let c = "ejecutor.solicitud";
        let origen = d_txt(d, "origen", c)?.trim();
        if !ORIGENES_EJECUTOR.contains(&origen) { return Err(format!("{c} origen inválido {origen}")); }
        let especialista = match d.get("especialista") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if s.trim().is_empty() => None,
            Some(Value::String(s)) if id_especialista_ok(s.trim()) => Some(s.trim().to_string()),
            Some(_) => return Err(format!("{c} especialista inválido")),
        };
        let caduca_ts = match d.get("caduca_ts") {
            None | Some(Value::Null) => None,
            Some(v) => Some(v.as_f64().filter(|x| x.is_finite() && *x > 0.0).ok_or(format!("{c} caduca_ts no es un ts > 0"))?),
        };
        // v1.17: web/escritorio — el motivo puede venir vacío (el esquema no exige mínimo): la tarjeta pone uno genérico
        let accion_pc = origen == "web" || origen == "escritorio";
        let motivo = match d.get("motivo") {
            Some(Value::String(m)) if accion_pc && m.trim().is_empty() => String::new(),
            _ => d_texto(d, "motivo", c, MAX_MOTIVO, true)?,
        };
        let tipo = match d_opt_txt(d, "tipo", c)?.map(str::trim) { Some(t) if TIPOS_SOLICITUD.contains(&t) => Some(t.to_string()), _ => None };
        let destino = match d_opt_txt(d, "destino", c)?.map(|x| x.split_whitespace().collect::<Vec<_>>().join(" ")) {
            Some(x) if !x.is_empty() => Some(x.chars().take(MAX_DESTINO).collect()),
            _ => None,
        };
        let pedido_por = match d_opt_txt(d, "pedido_por", c)?.map(str::trim) {
            None | Some("") => None,
            Some(p) if PEDIDO_POR.contains(&p) => Some(p.to_string()),
            Some(_) => return Err(format!("{c} pedido_por inválido")),
        };
        let medio_id = match d_opt_txt(d, "medio_id", c)?.map(str::trim) {
            None | Some("") => None,
            Some(m) if super::v116::id_medio_ok(m) => Some(m.to_string()),
            Some(_) => return Err(format!("{c} medio_id inválido")),
        };
        Ok(SolicitudEjecutor {
            solicitud_id: d_id(d, "solicitud_id", c)?, nonce: d_txt_lleno(d, "nonce", c, 512)?.to_string(),
            // el comando puede ser de varias líneas (un heredoc): se muestra tal cual en monoespaciado
            comando: d_texto(d, "comando", c, MAX_COMANDO, true)?, carpeta: d_texto(d, "carpeta", c, MAX_CARPETA, false)?,
            motivo, origen: origen.into(), especialista, caduca_ts, tipo, destino, pedido_por, medio_id,
        })
    }
}

/// Un proceso (evento `ejecutor.proceso` y elementos de `ejecutor.procesos`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ProcesoEjecutor {
    pub proceso_id: String, pub nombre: String, pub comando: String, pub carpeta: String, pub estado: String,
    #[serde(skip_serializing_if = "Option::is_none")] pub codigo: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub url: Option<String>,
    /// aditivo (lo da `procesos` en la herramienta MCP): inicio en s UNIX
    #[serde(skip_serializing_if = "Option::is_none")] pub inicio: Option<f64>,
}
impl ProcesoEjecutor {
    pub fn desde(d: &Value, c: &str) -> Result<ProcesoEjecutor, String> {
        if !d.is_object() { return Err(format!("{c} no es un objeto")); }
        let estado = d_txt(d, "estado", c)?.trim();
        if !ESTADOS_PROCESO.contains(&estado) { return Err(format!("{c} estado inválido {estado}")); }
        let url = match d_opt_txt(d, "url", c)?.map(str::trim) {
            None | Some("") => None,
            Some(u) if url_ok(u) => Some(u.to_string()),
            Some(_) => return Err(format!("{c} url inválida")),
        };
        // `nombre` puede faltar en un backend temprano: se usa el comando
        let comando = d_texto(d, "comando", c, MAX_COMANDO, true)?;
        let nombre = match d_opt_txt(d, "nombre", c)?.map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ")) {
            Some(n) if !n.is_empty() => n.chars().take(MAX_NOMBRE).collect(),
            _ => comando.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_NOMBRE).collect(),
        };
        let inicio = match d.get("inicio") {
            Some(v) if v.as_f64().is_some_and(|x| x.is_finite() && x > 0.0) => v.as_f64(),
            _ => None,
        };
        Ok(ProcesoEjecutor { proceso_id: d_id(d, "proceso_id", c)?, nombre, comando, carpeta: d_texto(d, "carpeta", c, MAX_CARPETA, false)?,
                             estado: estado.into(), codigo: d_opt_codigo(d, c)?, url, inicio })
    }
}

/// `ejecutor.salida`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SalidaEjecutor { pub proceso_id: String, pub lineas: Vec<String> }
impl SalidaEjecutor {
    pub fn desde(d: &Value) -> Result<SalidaEjecutor, String> {
        let c = "ejecutor.salida";
        let a = d.get("lineas").and_then(Value::as_array).ok_or(format!("{c} sin lineas (lista)"))?;
        if a.len() > MAX_LINEAS { return Err(format!("{c} más de {MAX_LINEAS} líneas")); }
        let mut lineas = Vec::with_capacity(a.len());
        for x in a {
            let s = x.as_str().ok_or(format!("{c} línea que no es texto"))?;
            if s.len() > MAX_LINEA { return Err(format!("{c} línea de más de {MAX_LINEA} bytes")); }
            lineas.push(s.to_string());
        }
        Ok(SalidaEjecutor { proceso_id: d_id(d, "proceso_id", c)?, lineas })
    }
}

/// `ejecutor.accion`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AccionEjecutor {
    pub tipo: String, pub resumen: String, #[serde(skip_serializing_if = "Option::is_none")] pub codigo: Option<i64>,
    /// v1.17: paso del bucle «usar la computadora» (`paso` de `pasos_max`, 1…100). Si no cuadran, se ignoran (la línea se pinta igual).
    #[serde(skip_serializing_if = "Option::is_none")] pub paso: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")] pub pasos_max: Option<u32>,
}
impl AccionEjecutor {
    pub fn desde(d: &Value) -> Result<AccionEjecutor, String> {
        let c = "ejecutor.accion";
        let tipo = d_txt(d, "tipo", c)?.trim();
        if !TIPOS_ACCION.contains(&tipo) { return Err(format!("{c} tipo inválido {tipo}")); }
        let resumen = d_txt_lleno(d, "resumen", c, MAX_RESUMEN)?.split_whitespace().collect::<Vec<_>>().join(" ");
        // como el esquema: si vienen, enteros 1…100 (si no, el evento se descarta); un paso mayor que el máximo se ignora
        let n = |k: &str| -> Result<Option<u32>, String> { match d.get(k) {
            None | Some(Value::Null) => Ok(None),
            Some(v) => v.as_u64().filter(|x| (1..=100).contains(x)).map(|x| Some(x as u32)).ok_or(format!("{c} {k} fuera de 1…100")),
        } };
        let (paso, pasos_max) = match (n("paso")?, n("pasos_max")?) {
            (Some(p), Some(m)) if p <= m => (Some(p), Some(m)),
            (Some(p), None) => (Some(p), None),
            _ => (None, None),
        };
        Ok(AccionEjecutor { tipo: tipo.into(), resumen, codigo: d_opt_codigo(d, c)?, paso, pasos_max })
    }
}

/// Eventos `ejecutor.*` (uno desconocido pasa: versiones futuras).
#[derive(Debug, Clone, PartialEq)]
pub enum EjecutorEv { Solicitud(SolicitudEjecutor), Proceso(ProcesoEjecutor), Salida(SalidaEjecutor), Accion(AccionEjecutor) }
impl EjecutorEv {
    pub fn validar(nombre: &str, d: &Value) -> Result<Option<EjecutorEv>, String> {
        Ok(Some(match nombre {
            "ejecutor.solicitud" => EjecutorEv::Solicitud(SolicitudEjecutor::desde(d)?),
            "ejecutor.proceso" => EjecutorEv::Proceso(ProcesoEjecutor::desde(d, "ejecutor.proceso")?),
            "ejecutor.salida" => EjecutorEv::Salida(SalidaEjecutor::desde(d)?),
            "ejecutor.accion" => EjecutorEv::Accion(AccionEjecutor::desde(d)?),
            _ => return Ok(None),
        }))
    }
    pub fn desde(s: &super::Sobre) -> Option<EjecutorEv> { if s.tipo != "evento" { return None; } EjecutorEv::validar(&s.nombre, &s.datos).ok().flatten() }
}

// ---------------------------------------------------------------------------------------------------------------
// Lo que sale hacia el backend
// ---------------------------------------------------------------------------------------------------------------
/// `ejecutor.responder`: SOLO `{solicitud_id, nonce, aprobar}` con `aprobar` booleano explícito (nunca el comando).
pub fn validar_responder_ejecutor(d: &Value) -> Result<Value, String> {
    let c = "ejecutor.responder";
    let aprobar = d.get("aprobar").and_then(Value::as_bool).ok_or(format!("{c} sin aprobar (bool)"))?;
    Ok(json!({"solicitud_id": d_id(d, "solicitud_id", c)?, "nonce": d_txt_lleno(d, "nonce", c, 512)?, "aprobar": aprobar}))
}
/// `ejecutor.detener` / `suscribir` / `desuscribir` / `abrir_url`: SOLO `{proceso_id}` (la URL la pone el backend).
pub fn validar_id_proceso(d: &Value, c: &str) -> Result<Value, String> { Ok(json!({"proceso_id": d_id(d, "proceso_id", c)?})) }

// ---------------------------------------------------------------------------------------------------------------
// Respuestas
// ---------------------------------------------------------------------------------------------------------------
/// `ejecutor.procesos` → `{procesos: […]}` validado. La lista es obligatoria; uno mal formado se descarta; ids repetidos → el primero.
pub fn normalizar_procesos(d: &Value) -> Result<Value, String> {
    let c = "ejecutor.procesos";
    let a = d.get("procesos").and_then(Value::as_array).ok_or(format!("{c} sin procesos (lista)"))?;
    let mut vistos = std::collections::HashSet::new();
    let v: Vec<Value> = a.iter().filter_map(|x| ProcesoEjecutor::desde(x, c).ok())
        .filter(|p| vistos.insert(p.proceso_id.clone())).take(MAX_PROCESOS)
        .filter_map(|p| serde_json::to_value(p).ok()).collect();
    Ok(json!({"procesos": v}))
}
/// Procesos descartados al normalizar (registro de depuración).
pub fn descartados_procesos(d: &Value) -> usize {
    let n = d.get("procesos").and_then(Value::as_array).map_or(0, Vec::len);
    n.saturating_sub(normalizar_procesos(d).map(|v| v["procesos"].as_array().map_or(0, Vec::len)).unwrap_or(0))
}
/// `resp` de `ejecutor.suscribir`: `{}` o, si el backend manda la cola del log, `{lineas: [...]}` validada (≤ 2000, como la consola).
pub fn normalizar_suscribir(d: &Value) -> Result<Value, String> {
    let Some(a) = d.get("lineas") else { return Ok(json!({})) };
    let a = a.as_array().ok_or("ejecutor.suscribir lineas no es una lista")?;
    let v: Vec<Value> = a.iter().filter_map(|x| x.as_str()).filter(|s| s.len() <= MAX_LINEA).map(Value::from).collect();
    Ok(json!({"lineas": v[v.len().saturating_sub(2000)..]}))
}
/// `resp` de `ejecutor.responder` / `detener` / `abrir_url` / `desuscribir`: objeto (se pasa tal cual) o `{}`.
pub fn normalizar_objeto(d: &Value) -> Value { if d.is_object() { d.clone() } else { json!({}) } }
/// Copia de `o` solo las claves conocidas (para pruebas y depuración).
pub fn claves(o: &Map<String, Value>) -> Vec<String> { let mut v: Vec<String> = o.keys().cloned().collect(); v.sort(); v }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{cmd_hola, parse_linea, validar};

    /// Fixtures REALES del backend: JARVIS_FIXTURES=<dir>/validos o, si no, el primero de wt-ejecutar / wt-app que tenga los de v1.14.
    fn dir(sub: &str) -> Option<std::path::PathBuf> {
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let cands: Vec<std::path::PathBuf> = match std::env::var("JARVIS_FIXTURES") {
            Ok(v) => vec![v.into()],
            Err(_) => ["../../../wt-ejecutar", "../../../wt-app"].iter().map(|r| base.join(r).join("jarvis/ipc/schema/fixtures/validos")).collect(),
        };
        let v = cands.into_iter().find(|d| std::fs::read_dir(d).is_ok_and(|mut it| it.any(|e| e.is_ok_and(|e| e.file_name().to_string_lossy().contains("ejecutor")))))?;
        Some(if sub == "validos" { v } else { v.parent().unwrap().join(sub) })
    }
    fn lista(d: &std::path::Path, pref: &[&str]) -> Vec<String> {
        let mut v: Vec<_> = std::fs::read_dir(d).map(|r| r.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".json") && pref.iter().any(|p| n.starts_with(p))).collect()).unwrap_or_default();
        v.sort(); v
    }
    fn leer(d: &std::path::Path, n: &str) -> Value { serde_json::from_str(&std::fs::read_to_string(d.join(n)).unwrap_or_else(|e| panic!("{n}: {e}"))).unwrap() }
    fn ev(n: &str, d: Value) -> String { json!({"v":1,"tipo":"evento","nombre":n,"seq":1,"datos":d}).to_string() }

    #[test]
    fn fixtures_reales_ejecutor() {
        let Some(d) = dir("validos") else {
            // sin fixtures del backend en esta máquina: se exige con JARVIS_FIXTURES_OBLIGATORIOS=1
            assert!(std::env::var("JARVIS_FIXTURES_OBLIGATORIOS").is_err(), "no hay fixtures de ejecutor.* (define JARVIS_FIXTURES)");
            eprintln!("AVISO: sin fixtures reales de ejecutor.* — prueba omitida");
            return;
        };
        let ns = lista(&d, &["evento.ejecutor.", "resp.ejecutor.", "cmd.ejecutor.", "error.ejecutor.", "evento.atencion.requerida.ejecutor", "evento.atencion.resuelta"]);
        assert!(ns.iter().filter(|n| n.starts_with("evento.ejecutor.")).count() >= 4, "pocos fixtures de eventos: {ns:?}");
        let mut vistos = std::collections::HashSet::new();
        for n in &ns {
            let v = leer(&d, n);
            let s = parse_linea(&v.to_string()).unwrap_or_else(|e| panic!("{n}: {e}"));
            validar(&s).unwrap_or_else(|e| panic!("{n}: {e}"));
            if s.tipo == "evento" && s.nombre.starts_with("ejecutor.") {
                let e = EjecutorEv::desde(&s).unwrap_or_else(|| panic!("{n}: evento ejecutor desconocido {}", s.nombre));
                vistos.insert(std::mem::discriminant(&e));
                if let EjecutorEv::Solicitud(x) = &e { assert!(!x.comando.is_empty() && !x.motivo.is_empty(), "{n}"); }
            }
            // lo que la app manda: el filtro de salida deja pasar los cmd reales tal cual
            if s.tipo == "cmd" {
                let r = match s.nombre.as_str() {
                    "ejecutor.responder" => validar_responder_ejecutor(&s.datos).map(|o| o == s.datos),
                    "ejecutor.procesos" => Ok(true),
                    "ejecutor.detener" | "ejecutor.suscribir" | "ejecutor.desuscribir" | "ejecutor.abrir_url" =>
                        validar_id_proceso(&s.datos, &s.nombre).map(|o| o == s.datos),
                    _ => Ok(true),
                };
                assert_eq!(r, Ok(true), "{n}: el filtro de salida cambia o rechaza el cmd real");
            }
            if s.tipo == "resp" && s.nombre == "ejecutor.procesos" {
                let r = normalizar_procesos(&s.datos).unwrap_or_else(|e| panic!("{n}: {e}"));
                assert_eq!(r["procesos"].as_array().unwrap().len(), s.datos["procesos"].as_array().unwrap().len(), "{n}: descartó procesos válidos");
            }
            if s.tipo == "resp" && s.nombre == "ejecutor.suscribir" { normalizar_suscribir(&s.datos).unwrap_or_else(|e| panic!("{n}: {e}")); }
        }
        assert!(vistos.len() >= 4, "faltan tipos de evento ejecutor.* en los fixtures: {ns:?}");
        // los inválidos del backend (si los hay) se rechazan
        if let Some(inv) = dir("invalidos") {
            for n in lista(&inv, &["ejecutor"]) {
                let v = leer(&inv, &n);
                let d = v.get("datos").cloned().unwrap_or(Value::Null);
                match (v.get("tipo").and_then(Value::as_str), v.get("nombre").and_then(Value::as_str)) {
                    // `seq` es del sobre (lo valida el backend), no de la UI
                    _ if n.ends_with("_sin_seq.json") => {}
                    (Some("evento"), _) => assert!(parse_linea(&v.to_string()).is_err(), "{n} debió rechazarse"),
                    // lo que la app manda: el filtro de salida lo rechaza
                    (Some("cmd"), Some("ejecutor.responder")) => assert!(validar_responder_ejecutor(&d).is_err(), "{n}"),
                    (Some("cmd"), Some(c @ ("ejecutor.detener" | "ejecutor.suscribir" | "ejecutor.desuscribir" | "ejecutor.abrir_url"))) =>
                        assert!(validar_id_proceso(&d, c).is_err(), "{n}"),
                    _ => {}   // cmd internos del servidor MCP (ejecutar, levantar…): no los manda la app
                }
            }
        }
    }

    #[test]
    fn solicitud_valida_e_invalida() {
        let base = json!({"solicitud_id":"x-1a2b3c","nonce":"n0nc3-n0nc3-n0nc3-xx","comando":"rm -rf build","carpeta":"~/Proyectos/pagos",
                          "motivo":"Borra archivos (irá a la Papelera).","origen":"hermes"});
        let s = parse_linea(&ev("ejecutor.solicitud", base.clone())).unwrap();
        let Some(EjecutorEv::Solicitud(x)) = EjecutorEv::desde(&s) else { panic!() };
        assert_eq!((x.origen.as_str(), x.especialista, x.caduca_ts), ("hermes", None, None));
        let mut con = base.clone();
        con["especialista"] = json!("desarrollador"); con["caduca_ts"] = json!(2.0e9); con["comando"] = json!("cat <<EOF > a.txt\nhola\nEOF");
        let Some(EjecutorEv::Solicitud(x)) = EjecutorEv::desde(&parse_linea(&ev("ejecutor.solicitud", con)).unwrap()) else { panic!() };
        assert_eq!((x.especialista.as_deref(), x.caduca_ts), (Some("desarrollador"), Some(2.0e9)));
        for (k, v) in [("origen", json!("claude")), ("origen", json!(null)), ("especialista", json!("../x")), ("solicitud_id", json!("../s")),
                       ("comando", json!("")), ("comando", json!("ls\u{1b}[2J")), ("carpeta", json!("~/a\nb")), ("motivo", json!("  ")),
                       ("nonce", json!(3)), ("caduca_ts", json!(-1)), ("comando", json!("x".repeat(MAX_COMANDO + 1)))] {
            let mut d = base.clone(); d[k] = v.clone();
            assert!(parse_linea(&ev("ejecutor.solicitud", d)).is_err(), "{k}={v}");
        }
    }

    #[test]
    fn proceso_salida_accion() {
        let p = json!({"proceso_id":"p-7f3a","nombre":"pagos (npm run dev)","comando":"npm run dev","carpeta":"~/Proyectos/pagos",
                       "estado":"corriendo","url":"http://localhost:5173/"});
        let Some(EjecutorEv::Proceso(x)) = EjecutorEv::desde(&parse_linea(&ev("ejecutor.proceso", p.clone())).unwrap()) else { panic!() };
        assert_eq!((x.estado.as_str(), x.url.as_deref(), x.codigo), ("corriendo", Some("http://localhost:5173/"), None));
        let mut f = p.clone(); f["estado"] = json!("fallo"); f["codigo"] = json!(1); f.as_object_mut().unwrap().remove("url"); f.as_object_mut().unwrap().remove("nombre");
        let Some(EjecutorEv::Proceso(x)) = EjecutorEv::desde(&parse_linea(&ev("ejecutor.proceso", f)).unwrap()) else { panic!() };
        assert_eq!((x.codigo, x.nombre.as_str()), (Some(1), "npm run dev"));
        for (k, v) in [("estado", json!("pausado")), ("url", json!("javascript:alert(1)")), ("url", json!("file:///etc/passwd")),
                       ("url", json!("http://x y")), ("url", json!("http:///")), ("proceso_id", json!("a/b")), ("codigo", json!("1")), ("codigo", json!(1.5))] {
            let mut d = p.clone(); d[k] = v.clone();
            assert!(parse_linea(&ev("ejecutor.proceso", d)).is_err(), "{k}={v}");
        }
        assert!(url_ok("http://127.0.0.1:8000") && url_ok("https://localhost:3000/app?x=1") && !url_ok("ftp://x") && !url_ok("http://a\"b"));
        // salida
        let s = parse_linea(&ev("ejecutor.salida", json!({"proceso_id":"p-7f3a","lineas":["VITE v5 ready","  ➜  Local:   http://localhost:5173/",""]}))).unwrap();
        let Some(EjecutorEv::Salida(x)) = EjecutorEv::desde(&s) else { panic!() };
        assert_eq!(x.lineas.len(), 3);
        for d in [json!({"proceso_id":"p-1"}), json!({"proceso_id":"p-1","lineas":"x"}), json!({"proceso_id":"p-1","lineas":[1]}),
                  json!({"proceso_id":"p-1","lineas":vec!["x"; MAX_LINEAS + 1]}), json!({"proceso_id":"p-1","lineas":["x".repeat(MAX_LINEA + 1)]})] {
            assert!(parse_linea(&ev("ejecutor.salida", d.clone())).is_err(), "{d}");
        }
        // acción
        let s = parse_linea(&ev("ejecutor.accion", json!({"tipo":"comando","resumen":"Ejecuté `git status`","codigo":0}))).unwrap();
        assert_eq!(EjecutorEv::desde(&s), Some(EjecutorEv::Accion(AccionEjecutor { tipo: "comando".into(), resumen: "Ejecuté `git status`".into(), codigo: Some(0), paso: None, pasos_max: None })));
        assert!(parse_linea(&ev("ejecutor.accion", json!({"tipo":"app","resumen":"Abrí Spotify"}))).is_ok());
        for d in [json!({"tipo":"sudo","resumen":"x"}), json!({"tipo":"app","resumen":""}), json!({"tipo":"app","resumen":"x","codigo":"0"})] {
            assert!(parse_linea(&ev("ejecutor.accion", d.clone())).is_err(), "{d}");
        }
        // un evento ejecutor.* desconocido pasa (versiones futuras)
        assert!(parse_linea(&ev("ejecutor.nuevo", json!({"x":1}))).is_ok());
    }

    #[test]
    fn salida_hacia_el_backend() {
        let r = validar_responder_ejecutor(&json!({"solicitud_id":"x-1","nonce":"abc","aprobar":true,"comando":"rm -rf ~","aprobado":false})).unwrap();
        assert_eq!(r, json!({"solicitud_id":"x-1","nonce":"abc","aprobar":true}));
        for d in [json!({"solicitud_id":"x-1","nonce":"abc"}), json!({"solicitud_id":"x-1","nonce":"abc","aprobar":"si"}),
                  json!({"solicitud_id":"x-1","nonce":"","aprobar":true}), json!({"solicitud_id":"../x","nonce":"a","aprobar":false}),
                  json!({"solicitud_id":"x-1","nonce":"abc","aprobado":true})] {
            assert!(validar_responder_ejecutor(&d).is_err(), "{d}");
        }
        assert_eq!(validar_id_proceso(&json!({"proceso_id":"p-1","url":"http://evil"}), "ejecutor.abrir_url").unwrap(), json!({"proceso_id":"p-1"}));
        assert!(validar_id_proceso(&json!({"proceso_id":"/tmp/x"}), "ejecutor.detener").is_err());
        assert!(validar_id_proceso(&json!({}), "ejecutor.suscribir").is_err());
    }

    #[test]
    fn procesos_normaliza() {
        let r = normalizar_procesos(&json!({"procesos":[
            {"proceso_id":"p-1","nombre":"web","comando":"npm run dev","carpeta":"~/web","estado":"corriendo","url":"http://localhost:3000","inicio":1.76e9,"extra":1},
            {"proceso_id":"p-1","nombre":"repetido","comando":"x","carpeta":"~","estado":"terminado"},
            {"proceso_id":"p-2","nombre":"mal","comando":"x","carpeta":"~","estado":"zombi"},
            {"proceso_id":"p-3","nombre":"url mala","comando":"x","carpeta":"~","estado":"corriendo","url":"javascript:1"},
            {"proceso_id":"p-4","comando":"cargo watch","carpeta":"~/r","estado":"fallo","codigo":101}, "texto"]})).unwrap();
        let p = r["procesos"].as_array().unwrap();
        assert_eq!(p.len(), 2);
        assert_eq!(p[0], json!({"proceso_id":"p-1","nombre":"web","comando":"npm run dev","carpeta":"~/web","estado":"corriendo","url":"http://localhost:3000","inicio":1.76e9}));
        assert_eq!((p[1]["nombre"].as_str(), p[1]["codigo"].as_i64()), (Some("cargo watch"), Some(101)));
        assert_eq!(descartados_procesos(&json!({"procesos":[{"proceso_id":"p-2","comando":"x","carpeta":"~","estado":"zombi"}]})), 1);
        assert!(normalizar_procesos(&json!({})).is_err());
        assert_eq!(normalizar_suscribir(&json!({})).unwrap(), json!({}));
        assert_eq!(normalizar_suscribir(&json!({"lineas":["a",1,"b"]})).unwrap(), json!({"lineas":["a","b"]}));
        let muchas: Vec<String> = (0..2500).map(|i| i.to_string()).collect();
        let v = normalizar_suscribir(&json!({"lineas": muchas})).unwrap();
        assert_eq!((v["lineas"].as_array().unwrap().len(), v["lineas"][0].as_str()), (2000, Some("500")));
        assert_eq!(normalizar_objeto(&json!(null)), json!({}));
        assert_eq!(claves(json!({"b":1,"a":2}).as_object().unwrap()), vec!["a", "b"]);
    }

    #[test]
    fn hola_suscribe_ejecutor() {
        let v: Value = serde_json::from_str(&cmd_hola()).unwrap();
        assert!(v["datos"]["suscribir"].as_array().unwrap().iter().any(|x| x == "ejecutor.*"));
    }
}
