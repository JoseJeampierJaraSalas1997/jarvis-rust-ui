//! v1.16 — Galería multimedia holográfica y pantalla flotante (contrato app-v1 §v1.16, backend `jarvis/medios.py`).
//!
//! Aquí (sin Tauri, probado con `cargo test` sobre los fixtures reales del backend):
//! - validación de los mensajes nuevos: eventos `medios.nuevo|mostrar|ocultar` y `holo.estado`; lo que sale hacia `medios.lista`,
//!   `medios.obtener`, `holo.mostrar|ocultar|estado` y `holo.auto.set`; las respuestas de `medios.*` y `holo.*`;
//! - el **protocolo `jarvis-medio://`** (`responder_medio`). Sirve SOLO dos cosas, todo lo demás es 404:
//!   - `jarvis-medio://localhost/<id>/miniatura` → `<dir medios>/miniaturas/<id>.webp`, con `id` = `^m-[0-9a-f]{16}$`, sin seguir
//!     enlaces simbólicos (ni el archivo ni la carpeta `miniaturas`; se abre con `O_NOFOLLOW`);
//!   - `jarvis-medio://localhost/<id>` → el archivo de la `ruta_local` que el backend devolvió en una respuesta `medios.obtener` de ESE
//!     id (mapa id → ruta en memoria, `MapaMedios`). Además el puente vuelve a validar la ruta: absoluta sin `..`, archivo regular,
//!     extensión de imagen o video (sin SVG), fuera de rutas sensibles (`.ssh`, `.gnupg`, llaveros, `.hermes`…) y dentro de `~`, de la
//!     carpeta de medios o de `/tmp`, `/media`, `/mnt`, `/run/media`.
//!   Con `Range` (el video se puede adelantar). Carpeta de medios: `$JARVIS_MEDIOS_DIR` o `~/.local/share/jarvis/medios`.
//! - las preferencias locales de la ventana `holo` (`PrefsHolo`: modo, tamaño, posición y `auto` —espejo de `holo.auto` del backend—).
use super::{d_opt_txt, ruta_mostrable};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub const TIPOS_MEDIO: &[&str] = &["imagen", "video", "captura", "web"];
pub const ORIGENES_MEDIO: &[&str] = &["vision", "archivo", "busqueda", "navegador", "artefacto", "conversacion"];
pub const DISPOSICIONES: &[&str] = &["galeria", "uno"];
pub const MODOS_HOLO: &[&str] = &["completo", "mini"];
pub const CONTENIDOS_HOLO: &[&str] = &["respuesta", "medios", "busqueda", "proceso", "confirmaciones"];
pub const MOTIVOS_HOLO: &[&str] = &["app", "voz", "preferencia", "auto"];
/// Vías del router de v1.16 (`turno.intencion`).
pub const VIAS_MEDIOS: &[&str] = &["mostrar_medios", "holo_mostrar", "holo_ocultar"];
/// Esquema del protocolo propio de la app (lo registra main.rs).
pub const ESQUEMA_MEDIO: &str = "jarvis-medio";
/// `medios.lista.limite` máximo y máximo de ids en `medios.mostrar` / `holo_contenido.medio_ids` (esquema).
pub const LIMITE_LISTA: usize = 200;
pub const MAX_MOSTRAR: usize = 200;
const MAX_TITULO: usize = 200;
/// Medios servibles a la vez (los más viejos se olvidan: su URL completa vuelve a pedir `medios.obtener`).
const MAX_MAPA: usize = 4000;
/// Tamaño máximo de un medio servible (4 GiB) y de un trozo servido por `Range`.
const MAX_BYTES: u64 = 4 << 30;
const TROZO: u64 = 4 << 20;
/// Sin `Range`, un archivo de hasta 48 MB se sirve entero; uno mayor, solo su primer trozo (206).
const ENTERO_MAX: u64 = 48 << 20;

/// Carpetas y archivos que nunca se sirven aunque el backend los mande (mismo espíritu que `SENSIBLES_*` de `archivos.py`).
const SENSIBLES: &[&str] = &[".ssh", ".gnupg", ".password-store", ".pki", ".aws", ".azure", ".kube", ".docker", ".gcloud", ".hermes",
    "keyrings", ".mozilla", ".thunderbird", ".cert", ".nssdb", ".secrets", "secrets", ".git-credentials", ".netrc", ".vault-token"];
/// Prefijos (relativos a ~) sensibles de varios componentes.
const SENSIBLES_HOME: &[&str] = &[".config/google-chrome", ".config/chromium", ".config/BraveSoftware", ".config/gcloud", ".config/gh",
    ".config/systemd", ".config/autostart", ".local/share/keyrings", ".var/app"];

/// Tipos MIME servibles por extensión (sin SVG: puede llevar scripts).
pub fn mime_de(ruta: &Path) -> Option<&'static str> {
    let e = ruta.extension()?.to_str()?.to_ascii_lowercase();
    Some(match e.as_str() {
        "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "webp" => "image/webp", "gif" => "image/gif", "bmp" => "image/bmp",
        "avif" => "image/avif",
        "mp4" | "m4v" => "video/mp4", "webm" => "video/webm", "mkv" => "video/x-matroska", "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        _ => return None,
    })
}

/// Id de medio del backend: `^m-[0-9a-f]{16}$`.
pub fn id_medio_ok(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 18 && b.starts_with(b"m-") && b[2..].iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c))
}
/// Id de sesión / nodo (v1.15 usa `sesion:<id>`…): sin espacios ni caracteres de control, ≤ 260.
fn id_ref_ok(s: &str) -> bool { !s.is_empty() && s.len() <= 260 && !s.chars().any(|c| c.is_control() || c.is_whitespace()) }
pub fn url_medio(id: &str) -> String { format!("{ESQUEMA_MEDIO}://localhost/{id}") }
pub fn url_miniatura(id: &str) -> String { format!("{ESQUEMA_MEDIO}://localhost/{id}/miniatura") }

/// `ts` / `desde`: segundos UNIX (número ≥ 0) o fecha ISO 8601 (`2026-10-13T21:04:05Z`, `+hh:mm`, con o sin fracción).
pub fn ts_de(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite() && *x >= 0.0),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|x| x.is_finite() && *x >= 0.0).or_else(|| iso_a_ts(s.trim())),
        _ => None,
    }
}
fn iso_a_ts(s: &str) -> Option<f64> {
    let b = s.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' { return None; }
    let n = |a: usize, z: usize| s.get(a..z)?.parse::<i64>().ok();
    let (y, mo, d) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    let (h, mi, se, mut resto) = if b.len() == 10 { (0, 0, 0, "") } else {
        if b.len() < 19 || !(b[10] == b'T' || b[10] == b' ') || b[13] != b':' || b[16] != b':' { return None; }
        (n(11, 13)?, n(14, 16)?, n(17, 19)?, &s[19..])
    };
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 { return None; }
    let mut frac = 0.0;
    if let Some(r) = resto.strip_prefix('.') {
        let k = r.find(|c: char| !c.is_ascii_digit()).unwrap_or(r.len());
        frac = format!("0.{}", &r[..k]).parse::<f64>().ok()?;
        resto = &r[k..];
    }
    let off = match resto {
        "" | "Z" | "z" => 0,
        r if (r.starts_with('+') || r.starts_with('-')) && r.len() == 6 && &r[3..4] == ":" => {
            let sg = if r.starts_with('-') { -1 } else { 1 };
            sg * (r[1..3].parse::<i64>().ok()? * 3600 + r[4..6].parse::<i64>().ok()? * 60)
        }
        _ => return None,
    };
    // días desde 1970-01-01 (algoritmo civil de H. Hinnant)
    let (y2, m2) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * m2 + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let dias = era * 146097 + doe - 719468;
    let t = dias * 86400 + h * 3600 + mi * 60 + se - off;
    if t < 0 { None } else { Some(t as f64 + frac) }
}

/// Carpeta de medios del backend: `$JARVIS_MEDIOS_DIR` o `~/.local/share/jarvis/medios`.
pub fn dir_medios() -> Option<PathBuf> {
    if let Some(d) = std::env::var_os("JARVIS_MEDIOS_DIR").filter(|d| !d.is_empty()) { return Some(PathBuf::from(d)); }
    casa().map(|h| h.join(".local/share/jarvis/medios"))
}
fn casa() -> Option<PathBuf> { std::env::var_os("HOME").filter(|h| !h.is_empty()).map(PathBuf::from) }

/// ¿Ruta sensible? Cualquier componente de `SENSIBLES` (o `.env*`) o un prefijo de `SENSIBLES_HOME` bajo `casa`.
pub fn ruta_sensible(p: &Path, casa: Option<&Path>) -> bool {
    if p.components().any(|c| matches!(c, Component::Normal(x) if x.to_str().map_or(true, |s| SENSIBLES.contains(&s) || s.starts_with(".env")))) { return true; }
    if let Some(h) = casa { if let Ok(r) = p.strip_prefix(h) { return SENSIBLES_HOME.iter().any(|s| r.starts_with(s)); } }
    false
}

/// Valida la `ruta_local` que el backend dice servible y devuelve (ruta canónica, mime). Raíces permitidas: la carpeta de medios,
/// `casa`, `/tmp`, `/media`, `/mnt`, `/run/media`.
pub fn validar_ruta_medio(ruta: &str, medios: Option<&Path>, casa: Option<&Path>) -> Result<(PathBuf, &'static str), String> {
    if ruta.chars().any(char::is_control) || ruta.len() > 4096 { return Err("ruta inválida".into()); }
    let p = Path::new(ruta);
    if !p.is_absolute() { return Err("ruta relativa".into()); }
    if p.components().any(|c| matches!(c, Component::ParentDir)) { return Err("ruta con ..".into()); }
    let mime = mime_de(p).ok_or("no es una imagen ni un video")?;
    let canon = p.canonicalize().map_err(|_| "no existe".to_string())?;
    let md = std::fs::metadata(&canon).map_err(|_| "no existe".to_string())?;
    if !md.is_file() { return Err("no es un archivo".into()); }
    if md.len() > MAX_BYTES { return Err("demasiado grande".into()); }
    if mime_de(&canon) != Some(mime) { return Err("el enlace apunta a otro tipo de archivo".into()); }
    let en_medios = medios.and_then(|m| m.canonicalize().ok()).is_some_and(|m| canon.starts_with(m));
    if !en_medios {
        let casa_c = casa.and_then(|h| h.canonicalize().ok());
        if ruta_sensible(&canon, casa_c.as_deref()) || ruta_sensible(p, casa) { return Err("ruta sensible".into()); }
        let raiz_ok = casa_c.as_ref().is_some_and(|h| canon.starts_with(h))
            || ["/tmp", "/media", "/mnt", "/run/media"].iter().any(|r| canon.starts_with(r));
        if !raiz_ok { return Err("fuera de las carpetas permitidas".into()); }
    }
    Ok((canon, mime))
}

// ---------------------------------------------------------------------------------------------------------------
// Mapa id → ruta (solo lo que devolvió medios.obtener) y protocolo
// ---------------------------------------------------------------------------------------------------------------
#[derive(Default)]
pub struct MapaMedios { rutas: HashMap<String, (PathBuf, &'static str)>, orden: VecDeque<String> }
impl MapaMedios {
    pub fn registrar(&mut self, id: &str, ruta: PathBuf, mime: &'static str) {
        if self.rutas.insert(id.to_string(), (ruta, mime)).is_none() { self.orden.push_back(id.to_string()); }
        while self.orden.len() > MAX_MAPA { if let Some(v) = self.orden.pop_front() { self.rutas.remove(&v); } }
    }
    pub fn resolver(&self, id: &str) -> Option<(PathBuf, &'static str)> { self.rutas.get(id).cloned() }
    pub fn len(&self) -> usize { self.rutas.len() }
    pub fn is_empty(&self) -> bool { self.rutas.is_empty() }
}
/// Mapa global (lo llenan las respuestas de `medios.obtener` en `enviar_cmd`; lo lee el manejador del protocolo).
pub fn mapa() -> &'static Mutex<MapaMedios> {
    static R: OnceLock<Mutex<MapaMedios>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(MapaMedios::default()))
}

/// Abre sin seguir un enlace simbólico en el último componente.
fn abrir_sin_enlace(p: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW).open(p)
}
/// Archivo que corresponde a una URL `jarvis-medio://`, o None (→ 404).
pub fn archivo_de_url(mapa: &MapaMedios, medios: Option<&Path>, uri: &str) -> Option<(PathBuf, &'static str)> {
    let resto = uri.strip_prefix("jarvis-medio://localhost/")?;
    let resto = resto.split(['?', '#']).next().unwrap_or("");
    let (id, mini) = match resto.split_once('/') { Some((id, "miniatura")) => (id, true), None => (resto, false), _ => return None };
    if !id_medio_ok(id) { return None; }
    if mini {
        let dir = medios?.join("miniaturas");
        // ni la carpeta de miniaturas ni el archivo pueden ser enlaces simbólicos
        if std::fs::symlink_metadata(&dir).ok()?.file_type().is_symlink() { return None; }
        let p = dir.join(format!("{id}.webp"));
        let md = std::fs::symlink_metadata(&p).ok()?;
        if !md.file_type().is_file() { return None; }
        return Some((p, "image/webp"));
    }
    mapa.resolver(id)
}

/// Respuesta del protocolo: (estado HTTP, cabeceras, cuerpo). `rango` = cabecera Range.
pub fn responder_medio(mapa: &MapaMedios, medios: Option<&Path>, uri: &str, rango: Option<&str>) -> (u16, Vec<(&'static str, String)>, Vec<u8>) {
    let mut h = vec![("Access-Control-Allow-Origin", "*".to_string()), ("X-Content-Type-Options", "nosniff".to_string()),
                     ("Cache-Control", "private, max-age=600".to_string())];
    let Some((ruta, mime)) = archivo_de_url(mapa, medios, uri) else { return (404, h, Vec::new()) };
    let Ok(mut f) = abrir_sin_enlace(&ruta) else { return (404, h, Vec::new()) };
    let Ok(md) = f.metadata() else { return (404, h, Vec::new()) };
    if !md.is_file() { return (404, h, Vec::new()); }
    let len = md.len();
    h.push(("Content-Type", mime.to_string()));
    h.push(("Accept-Ranges", "bytes".to_string()));
    let (ini, fin, parcial) = match rango.and_then(|r| rango_de(r, len)) {
        // «bytes=0-» de un archivo que cabe entero: 200 con todo (algunos reproductores lo prefieren a un 206 de todo el archivo)
        Some(Ok((0, b))) if b + 1 == len && len <= ENTERO_MAX => (0, len - 1, false),
        Some(Ok((a, b))) => (a, b.min(a + TROZO - 1), true),
        Some(Err(())) => { h.push(("Content-Range", format!("bytes */{len}"))); return (416, h, Vec::new()); }
        None if len <= ENTERO_MAX => (0, len.saturating_sub(1), false),
        None => (0, TROZO - 1, true),
    };
    if len == 0 { h.push(("Content-Length", "0".into())); return (200, h, Vec::new()); }
    let n = fin - ini + 1;
    let mut buf = vec![0u8; n as usize];
    if f.seek(SeekFrom::Start(ini)).is_err() || f.read_exact(&mut buf).is_err() { return (500, h, Vec::new()); }
    h.push(("Content-Length", n.to_string()));
    if parcial { h.push(("Content-Range", format!("bytes {ini}-{fin}/{len}"))); (206, h, buf) } else { (200, h, buf) }
}
/// `bytes=a-b`, `bytes=a-`, `bytes=-n` → Some(Ok((a, b))) inclusivo; fuera del archivo → Some(Err); otra cosa → None (se ignora).
pub fn rango_de(r: &str, len: u64) -> Option<Result<(u64, u64), ()>> {
    let r = r.trim().strip_prefix("bytes=")?;
    if r.contains(',') { return None; }
    let (a, b) = r.split_once('-')?;
    let (a, b) = (a.trim(), b.trim());
    if len == 0 { return Some(Err(())); }
    if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        if n == 0 { return Some(Err(())); }
        return Some(Ok((len.saturating_sub(n), len - 1)));
    }
    let a: u64 = a.parse().ok()?;
    if a >= len { return Some(Err(())); }
    let b = if b.is_empty() { len - 1 } else { b.parse::<u64>().ok()?.min(len - 1) };
    if b < a { return Some(Err(())); }
    Some(Ok((a, b)))
}

// ---------------------------------------------------------------------------------------------------------------
// Medio
// ---------------------------------------------------------------------------------------------------------------
fn txt_linea(x: &Value, k: &str, max: usize) -> Option<String> {
    let t = x.get(k)?.as_str()?.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() { return None; }
    Some(if t.chars().count() > max { t.chars().take(max - 1).collect::<String>() + "…" } else { t })
}
fn url_web_ok(u: &str) -> bool {
    (u.starts_with("https://") || u.starts_with("http://")) && u.len() <= 2048 && !u.chars().any(|c| c.is_control() || c.is_whitespace())
}
fn nombre_de_ruta(r: &str) -> String { r.rsplit('/').find(|s| !s.is_empty()).unwrap_or(r).to_string() }

/// Valida un medio del bus. Salida para la UI: `medio_id, tipo, origen, titulo, ts` + `mini` (la URL `jarvis-medio://…/miniatura`
/// del backend, solo si es exactamente la de ese id), `nombre` y `ruta` (para leerlas, nunca para cargarlas), `url` (http/https,
/// solo texto), `sesion_id`, `nodo_id`, `turno_id`, `ancho`, `alto`.
pub fn medio_de(x: &Value, c: &str) -> Result<Value, String> {
    if !x.is_object() { return Err(format!("{c} medio no es un objeto")); }
    let id = x.get("medio_id").and_then(Value::as_str).filter(|s| id_medio_ok(s)).ok_or(format!("{c} medio_id inválido"))?;
    let tipo = x.get("tipo").and_then(Value::as_str).filter(|s| TIPOS_MEDIO.contains(s)).ok_or(format!("{c} {id} tipo desconocido"))?;
    let origen = x.get("origen").and_then(Value::as_str).filter(|s| ORIGENES_MEDIO.contains(s)).ok_or(format!("{c} {id} origen desconocido"))?;
    let ts = x.get("ts").and_then(ts_de).ok_or(format!("{c} {id} sin ts válido"))?;
    let mut o = Map::new();
    o.insert("medio_id".into(), id.into());
    o.insert("tipo".into(), tipo.into());
    o.insert("origen".into(), origen.into());
    o.insert("ts".into(), json!(ts));
    let ruta = d_opt_txt(x, "ruta", c)?.filter(|r| !r.is_empty());
    let url = d_opt_txt(x, "url", c)?.filter(|r| !r.is_empty());
    if let Some(r) = ruta {
        if !ruta_mostrable(r) || !r.starts_with('/') { return Err(format!("{c} {id} ruta inválida")); }
        o.insert("ruta".into(), r.into());
        o.insert("nombre".into(), nombre_de_ruta(r).into());
    }
    if let Some(u) = url {
        if !url_web_ok(u) { return Err(format!("{c} {id} url inválida")); }
        o.insert("url".into(), u.into());
    }
    if ruta.is_none() && url.is_none() { return Err(format!("{c} {id} sin ruta ni url")); }
    match x.get("miniatura") {
        None => return Err(format!("{c} {id} sin miniatura (null o URL)")),
        Some(Value::Null) => {}
        Some(Value::String(m)) if *m == url_miniatura(id) => { o.insert("mini".into(), m.as_str().into()); }
        Some(_) => return Err(format!("{c} {id} miniatura inválida")),
    }
    let titulo = txt_linea(x, "titulo", MAX_TITULO)
        .or_else(|| o.get("nombre").and_then(Value::as_str).map(String::from))
        .or_else(|| url.map(|u| u.split("://").nth(1).unwrap_or(u).split('/').next().unwrap_or(u).to_string()))
        .unwrap_or_else(|| match tipo { "video" => "Video", "captura" => "Captura de pantalla", "web" => "Página web", _ => "Imagen" }.into());
    o.insert("titulo".into(), titulo.into());
    for k in ["sesion_id", "nodo_id", "turno_id"] {
        if let Some(v) = d_opt_txt(x, k, c)?.filter(|v| !v.is_empty()) {
            if !id_ref_ok(v) { return Err(format!("{c} {id} {k} inválido")); }
            o.insert(k.into(), v.into());
        }
    }
    for k in ["ancho", "alto"] { if let Some(n) = x.get(k).and_then(Value::as_u64) { o.insert(k.into(), n.into()); } }
    Ok(Value::Object(o))
}

/// `medios.lista` → `{medios: […]}` validado. Un medio mal formado se descarta (no deja la galería en blanco); ids repetidos: el primero;
/// ≤ 200; orden del backend.
pub fn normalizar_lista_medios(d: &Value) -> Result<Value, String> {
    let c = "medios.lista";
    let a = d.get("medios").and_then(Value::as_array).ok_or(format!("{c} sin medios (lista)"))?;
    let mut vistos = std::collections::HashSet::new();
    let v: Vec<Value> = a.iter().filter_map(|x| medio_de(x, c).ok())
        .filter(|m| vistos.insert(m["medio_id"].as_str().unwrap_or("").to_string())).take(LIMITE_LISTA).collect();
    Ok(json!({"medios": v}))
}
pub fn descartados_medios(d: &Value) -> usize {
    d.get("medios").and_then(Value::as_array).map_or(0, |a| a.iter().filter(|x| medio_de(x, "medios.lista").is_err()).count())
}

/// `medios.obtener` → `{medio, url, mime, motivo?}`. `url` = el `url_local` del backend (`jarvis-medio://localhost/<id>`) SOLO si su
/// `ruta_local` pasa la validación: entonces se registra id → ruta y el protocolo puede servirla. Si no: `url: null` y `motivo`
/// legible (`sin_archivo`, `ruta sensible`, `no existe`…). Un medio web sin archivo: `url: null`, `motivo: "remota"`.
pub fn normalizar_obtener_medio(d: &Value, id_pedido: &str, mapa: &mut MapaMedios, medios: Option<&Path>) -> Result<Value, String> {
    let c = "medios.obtener";
    let m = medio_de(d.get("medio").ok_or(format!("{c} sin medio"))?, c)?;
    let id = m["medio_id"].as_str().unwrap_or("").to_string();
    if !id_pedido.is_empty() && id != id_pedido { return Err(format!("{c} devolvió otro medio")); }
    let ul = match d.get("url_local") {
        None | Some(Value::Null) => None,
        Some(Value::String(u)) if *u == url_medio(&id) => Some(u.clone()),
        Some(_) => return Err(format!("{c} url_local inválida")),
    };
    let (url, mime, motivo): (Value, Value, Option<String>) = match (ul, d_opt_txt(d, "ruta_local", c)?) {
        (Some(u), Some(r)) => match validar_ruta_medio(r, medios, casa().as_deref()) {
            Ok((p, mime)) => { mapa.registrar(&id, p, mime); (u.into(), mime.into(), None) }
            Err(e) => (Value::Null, Value::Null, Some(e)),
        },
        (Some(_), None) => (Value::Null, Value::Null, Some("sin_ruta".into())),
        (None, _) => (Value::Null, Value::Null, Some(if m.get("url").is_some() && m.get("ruta").is_none() { "remota" } else { "sin_archivo" }.into())),
    };
    let mut o = json!({"medio": m, "url": url, "mime": mime});
    if let Some(mo) = motivo { o["motivo"] = mo.into(); }
    Ok(o)
}

// ---------------------------------------------------------------------------------------------------------------
// Lo que sale
// ---------------------------------------------------------------------------------------------------------------
/// `medios.lista {desde?, tipo?, sesion_id?, nodo_id?, texto?, limite≤200}`: solo esos campos, validados.
pub fn validar_lista_medios(d: &Value) -> Result<Value, String> {
    let c = "medios.lista";
    let mut o = Map::new();
    if let Some(v) = d.get("desde").filter(|v| !v.is_null()) { o.insert("desde".into(), json!(ts_de(v).ok_or(format!("{c} desde inválido"))?)); }
    if let Some(t) = d_opt_txt(d, "tipo", c)?.filter(|t| !t.is_empty()) {
        if !TIPOS_MEDIO.contains(&t) { return Err(format!("{c} tipo desconocido")); }
        o.insert("tipo".into(), t.into());
    }
    for k in ["sesion_id", "nodo_id"] {
        if let Some(v) = d_opt_txt(d, k, c)?.filter(|v| !v.is_empty()) {
            if !id_ref_ok(v) { return Err(format!("{c} {k} inválido")); }
            o.insert(k.into(), v.into());
        }
    }
    if let Some(t) = d_opt_txt(d, "texto", c)? {
        let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
        if t.chars().count() > 200 { return Err(format!("{c} texto de más de 200 caracteres")); }
        if !t.is_empty() { o.insert("texto".into(), t.into()); }
    }
    let lim = match d.get("limite") { None | Some(Value::Null) => LIMITE_LISTA as u64, Some(v) => v.as_u64().filter(|n| (1..=LIMITE_LISTA as u64).contains(n)).ok_or(format!("{c} limite fuera de 1..200"))? };
    o.insert("limite".into(), lim.into());
    Ok(Value::Object(o))
}
pub fn validar_obtener_medio(d: &Value) -> Result<Value, String> {
    let id = d.get("medio_id").and_then(Value::as_str).map(str::trim).filter(|s| id_medio_ok(s)).ok_or("medios.obtener medio_id inválido")?;
    Ok(json!({"medio_id": id}))
}
/// `holo_contenido`: objeto con `tipo` conocido y, si los hay, `medio_ids` válidos (≤ 200). Se copia entero (≤ 16 KB).
pub fn contenido_holo(v: &Value, c: &str) -> Result<Value, String> {
    if !v.is_object() || v.to_string().len() > 16 * 1024 { return Err(format!("{c} contenido inválido")); }
    v.get("tipo").and_then(Value::as_str).filter(|t| CONTENIDOS_HOLO.contains(t)).ok_or(format!("{c} contenido sin tipo conocido"))?;
    if let Some(ids) = v.get("medio_ids").filter(|x| !x.is_null()) {
        let a = ids.as_array().ok_or(format!("{c} medio_ids no es una lista"))?;
        if a.len() > MAX_MOSTRAR || !a.iter().all(|x| x.as_str().is_some_and(id_medio_ok)) { return Err(format!("{c} medio_ids inválidos")); }
    }
    Ok(v.clone())
}
/// `holo.mostrar {contenido?, modo?}`: solo esos dos campos, validados.
pub fn validar_holo_mostrar(d: &Value) -> Result<Value, String> {
    let c = "holo.mostrar";
    let mut o = Map::new();
    if let Some(v) = d.get("contenido").filter(|v| !v.is_null()) { o.insert("contenido".into(), contenido_holo(v, c)?); }
    if let Some(m) = modo_opt(d, c)? { o.insert("modo".into(), m.into()); }
    Ok(Value::Object(o))
}
pub fn validar_holo_auto(d: &Value) -> Result<Value, String> {
    Ok(json!({"activo": d.get("activo").and_then(Value::as_bool).ok_or("holo.auto.set sin activo (bool)")?}))
}
/// Estado de la ventana holo (`holo.estado` evento y respuestas de `holo.mostrar|ocultar|estado`): `{visible, modo, auto?, motivo?,
/// contenido?}`; un `motivo` o un `contenido` desconocidos se quitan (no tumban el estado).
pub fn estado_holo(d: &Value, c: &str) -> Result<Value, String> {
    let visible = d.get("visible").and_then(Value::as_bool).ok_or(format!("{c} sin visible (bool)"))?;
    let modo = modo_opt(d, c)?.ok_or(format!("{c} sin modo"))?;
    let mut o = json!({"visible": visible, "modo": modo});
    match d.get("auto") { None | Some(Value::Null) => {}, Some(Value::Bool(b)) => { o["auto"] = (*b).into(); } Some(_) => return Err(format!("{c} auto no es bool")) }
    if let Some(m) = d.get("motivo").and_then(Value::as_str).filter(|m| MOTIVOS_HOLO.contains(m)) { o["motivo"] = m.into(); }
    if let Some(v) = d.get("contenido").filter(|v| !v.is_null()) { o["contenido"] = contenido_holo(v, c)?; }
    Ok(o)
}

// ---------------------------------------------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------------------------------------------
pub struct MediosEv;
impl MediosEv {
    pub fn validar(n: &str, d: &Value) -> Result<(), String> {
        match n {
            "medios.nuevo" => { medio_de(d.get("medio").ok_or("medios.nuevo sin medio")?, n)?; }
            "medios.mostrar" => {
                ids_mostrar(d)?; disposicion(d)?;
                if d.get("titulo").is_some_and(|t| !t.is_null() && !t.as_str().is_some_and(|t| t.chars().count() <= 200)) { return Err("medios.mostrar titulo inválido".into()); }
            }
            "medios.ocultar" => {}
            _ => {}
        }
        Ok(())
    }
}
/// `medio_ids` de `medios.mostrar`: 1..200 ids válidos (los repetidos se ignoran).
pub fn ids_mostrar(d: &Value) -> Result<Vec<String>, String> {
    let a = d.get("medio_ids").and_then(Value::as_array).ok_or("medios.mostrar sin medio_ids (lista)")?;
    if a.is_empty() || a.len() > MAX_MOSTRAR { return Err(format!("medios.mostrar con {} medios (1..{MAX_MOSTRAR})", a.len())); }
    let mut v: Vec<String> = vec![];
    for x in a {
        let s = x.as_str().filter(|s| id_medio_ok(s)).ok_or("medios.mostrar con un medio_id inválido")?;
        if !v.iter().any(|y| y == s) { v.push(s.into()); }
    }
    Ok(v)
}
pub fn disposicion(d: &Value) -> Result<&'static str, String> {
    match d.get("disposicion") {
        None | Some(Value::Null) => Ok("galeria"),
        Some(Value::String(s)) => DISPOSICIONES.iter().find(|x| **x == s).copied().ok_or("medios.mostrar disposicion desconocida".into()),
        Some(_) => Err("medios.mostrar disposicion no es texto".into()),
    }
}
pub struct HoloEv;
impl HoloEv {
    pub fn validar(n: &str, d: &Value) -> Result<(), String> {
        if n == "holo.estado" { estado_holo(d, n)?; }
        Ok(())
    }
}
fn modo_opt(d: &Value, c: &str) -> Result<Option<&'static str>, String> {
    match d.get("modo") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => MODOS_HOLO.iter().find(|x| **x == s).copied().map(Some).ok_or(format!("{c} modo desconocido")),
        Some(_) => Err(format!("{c} modo no es texto")),
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Preferencias de la ventana holo
// ---------------------------------------------------------------------------------------------------------------
pub const HOLO_ANCHO: u32 = 420;
pub const HOLO_ALTO: u32 = 540;
pub const HOLO_MINI: u32 = 132;
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrefsHolo {
    pub modo: String,
    pub ancho: u32,
    pub alto: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub y: Option<i32>,
    /// `holo.auto`: con el modo continuo (v1.15) la pantalla aparece sola al responder.
    pub auto: bool,
}
impl Default for PrefsHolo {
    fn default() -> Self { PrefsHolo { modo: "completo".into(), ancho: HOLO_ANCHO, alto: HOLO_ALTO, x: None, y: None, auto: true } }
}
impl PrefsHolo {
    /// Desde el JSON guardado: campos inválidos → los de por defecto; tamaño acotado a 280..1600 × 200..1400.
    pub fn desde(v: &Value) -> PrefsHolo {
        let d = PrefsHolo::default();
        let pos = |k: &str| v.get(k).and_then(Value::as_i64).filter(|n| (-20000..=20000).contains(n)).map(|n| n as i32);
        PrefsHolo {
            modo: v.get("modo").and_then(Value::as_str).filter(|m| MODOS_HOLO.contains(m)).unwrap_or(&d.modo).to_string(),
            ancho: v.get("ancho").and_then(Value::as_u64).map(|n| n.clamp(280, 1600) as u32).unwrap_or(d.ancho),
            alto: v.get("alto").and_then(Value::as_u64).map(|n| n.clamp(200, 1400) as u32).unwrap_or(d.alto),
            x: pos("x"), y: pos("y"),
            auto: v.get("auto").and_then(Value::as_bool).unwrap_or(d.auto),
        }
    }
    pub fn tam(&self) -> (u32, u32) { if self.modo == "mini" { (HOLO_MINI, HOLO_MINI) } else { (self.ancho, self.alto) } }
}
/// `$XDG_CONFIG_HOME/jarvis-ui/holo.json` (o `~/.config/jarvis-ui/holo.json`).
pub fn ruta_prefs_holo() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME").filter(|d| !d.is_empty()).map(PathBuf::from)
        .or_else(|| casa().map(|h| h.join(".config")))?;
    Some(base.join("jarvis-ui").join("holo.json"))
}
pub fn leer_prefs_holo() -> PrefsHolo {
    ruta_prefs_holo().and_then(|r| std::fs::read_to_string(r).ok()).and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .map(|v| PrefsHolo::desde(&v)).unwrap_or_default()
}
pub fn guardar_prefs_holo(p: &PrefsHolo) -> Result<(), String> {
    let r = ruta_prefs_holo().ok_or("sin carpeta de configuración")?;
    if let Some(d) = r.parent() { std::fs::create_dir_all(d).map_err(|e| e.to_string())?; }
    let tmp = r.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(p).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &r).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{parse_linea, validar};
    use std::os::unix::fs::symlink;

    const ID: &str = "m-0123456789abcdef";
    const ID2: &str = "m-fedcba9876543210";
    fn tmp(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("jarvis-v116-{n}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn escribir(p: &Path, n: usize) { std::fs::create_dir_all(p.parent().unwrap()).unwrap(); std::fs::write(p, (0..n).map(|i| (i % 251) as u8).collect::<Vec<_>>()).unwrap(); }
    fn cab(h: &[(&str, String)], k: &str) -> Option<String> { h.iter().find(|x| x.0 == k).map(|x| x.1.clone()) }

    #[test]
    fn ids_y_ts() {
        assert!(id_medio_ok(ID) && id_medio_ok(ID2));
        for mal in ["", "m-0123456789ABCDEF", "m-0123", "x-0123456789abcdef", "m-0123456789abcdef0", "../m", "m-0123456789abcdeg"] { assert!(!id_medio_ok(mal), "{mal}"); }
        assert_eq!(ts_de(&json!(1760400000.5)), Some(1760400000.5));
        assert_eq!(ts_de(&json!("1760400000")), Some(1760400000.0));
        assert_eq!(ts_de(&json!("1970-01-02T00:00:00Z")), Some(86400.0));
        assert_eq!(ts_de(&json!("1970-01-02")), Some(86400.0));
        assert_eq!(ts_de(&json!("2026-10-13T21:00:00-05:00")), ts_de(&json!("2026-10-14T02:00:00Z")));
        assert_eq!(ts_de(&json!("2026-10-14T02:00:00.250+00:00")), Some(ts_de(&json!("2026-10-14T02:00:00Z")).unwrap() + 0.25));
        assert_eq!(ts_de(&json!(-1)), None);
        assert_eq!(ts_de(&json!("ayer")), None);
        assert_eq!(ts_de(&json!("2026-13-01T00:00:00Z")), None);
    }

    #[test]
    fn rutas_servibles() {
        let d = tmp("rutas");
        let (casa, medios) = (d.join("casa"), d.join("casa/.local/share/jarvis/medios"));
        let img = casa.join("Imágenes/foto.png");
        escribir(&img, 100);
        escribir(&medios.join("capturas/c1.jpg"), 50);
        escribir(&casa.join(".ssh/llave.png"), 10);
        escribir(&casa.join(".config/google-chrome/x.jpg"), 10);
        escribir(&casa.join("notas.txt"), 10);
        symlink(casa.join(".ssh/llave.png"), casa.join("Imágenes/enlace.png")).unwrap();
        symlink(casa.join("notas.txt"), casa.join("Imágenes/disfraz.png")).unwrap();
        let (c, m) = (Some(casa.as_path()), Some(medios.as_path()));
        assert_eq!(validar_ruta_medio(img.to_str().unwrap(), m, c).unwrap().1, "image/png");
        assert_eq!(validar_ruta_medio(medios.join("capturas/c1.jpg").to_str().unwrap(), m, c).unwrap().1, "image/jpeg");
        for (r, e) in [(casa.join(".ssh/llave.png"), "ruta sensible"), (casa.join(".config/google-chrome/x.jpg"), "ruta sensible"),
                       (casa.join("Imágenes/enlace.png"), "ruta sensible"), (casa.join("Imágenes/disfraz.png"), "el enlace apunta a otro tipo de archivo"),
                       (casa.join("notas.txt"), "no es una imagen ni un video"), (casa.join("Imágenes/no.png"), "no existe"),
                       (casa.join("Imágenes"), "no es una imagen ni un video")] {
            assert_eq!(validar_ruta_medio(r.to_str().unwrap(), m, c).unwrap_err(), e, "{}", r.display());
        }
        assert_eq!(validar_ruta_medio("foto.png", m, c).unwrap_err(), "ruta relativa");
        assert_eq!(validar_ruta_medio(&format!("{}/Imágenes/../.ssh/llave.png", casa.display()), m, c).unwrap_err(), "ruta con ..");
        assert!(ruta_sensible(Path::new("/home/x/.env.local"), None));
        assert!(!ruta_sensible(Path::new("/home/x/Videos/a.mp4"), Some(Path::new("/home/x"))));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn protocolo_solo_lo_validado() {
        let d = tmp("proto");
        let medios = d.join("medios");
        let v = d.join("v.webm");
        escribir(&v, 10_000);
        escribir(&medios.join(format!("miniaturas/{ID}.webp")), 300);
        escribir(&d.join("otra.webp"), 10);
        symlink(d.join("otra.webp"), medios.join(format!("miniaturas/{ID2}.webp"))).unwrap();
        let mut mapa = MapaMedios::default();
        let m = Some(medios.as_path());
        // miniatura de la carpeta de medios: sí; enlazada: no
        let (st, h, b) = responder_medio(&mapa, m, &url_miniatura(ID), None);
        assert_eq!((st, b.len()), (200, 300));
        assert_eq!(cab(&h, "Content-Type").as_deref(), Some("image/webp"));
        assert_eq!(cab(&h, "Access-Control-Allow-Origin").as_deref(), Some("*"));
        assert_eq!(responder_medio(&mapa, m, &url_miniatura(ID2), None).0, 404, "miniatura que es un enlace simbólico");
        // el original: solo después de medios.obtener (mapa)
        assert_eq!(responder_medio(&mapa, m, &url_medio(ID), None).0, 404);
        mapa.registrar(ID, v.canonicalize().unwrap(), "video/webm");
        let (st, h, b) = responder_medio(&mapa, m, &url_medio(ID), None);
        assert_eq!((st, b.len()), (200, 10_000));
        assert_eq!(cab(&h, "Accept-Ranges").as_deref(), Some("bytes"));
        let (st, h, b) = responder_medio(&mapa, m, &url_medio(ID), Some("bytes=100-199"));
        assert_eq!((st, b.len(), b[0]), (206, 100, (100 % 251) as u8));
        assert_eq!(cab(&h, "Content-Range").as_deref(), Some("bytes 100-199/10000"));
        assert_eq!(responder_medio(&mapa, m, &url_medio(ID), Some("bytes=9000-")).2.len(), 1000);
        assert_eq!(responder_medio(&mapa, m, &url_medio(ID), Some("bytes=0-")).0, 200, "todo el archivo pequeño: 200");
        assert_eq!(responder_medio(&mapa, m, &url_medio(ID), Some("bytes=-10")).2.len(), 10);
        assert_eq!(responder_medio(&mapa, m, &url_medio(ID), Some("bytes=20000-")).0, 416);
        for u in ["jarvis-medio://localhost/../../etc/passwd", "jarvis-medio://localhost//home/x/.ssh/id_rsa", "jarvis-medio://localhost/",
                  "jarvis-medio://x/m-0123456789abcdef", "jarvis-medio://localhost/m-0123456789abcdef/otra", "jarvis-medio://localhost/m-0123456789abcdef/miniatura/x",
                  "jarvis-medio://localhost/m-fedcba9876543210", "jarvis-medio://localhost/M-0123456789ABCDEF"] {
            assert_eq!(responder_medio(&mapa, m, u, None).0, 404, "{u}");
        }
        std::fs::remove_file(&v).unwrap();
        assert_eq!(responder_medio(&mapa, m, &url_medio(ID), None).0, 404, "el archivo desapareció");
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn mapa_acotado() {
        let mut mapa = MapaMedios::default();
        for i in 0..=MAX_MAPA { mapa.registrar(&format!("m-{i:016x}"), PathBuf::from(format!("/x/{i}.png")), "image/png"); }
        assert_eq!(mapa.len(), MAX_MAPA);
        assert!(mapa.resolver("m-0000000000000000").is_none(), "el más viejo se olvida");
    }

    #[test]
    fn lista_y_obtener() {
        let d = tmp("lista");
        let medios = d.join("medios");
        let img = d.join("casa/foto.jpg");
        escribir(&img, 30);
        let base = json!({"medio_id": ID, "tipo": "captura", "origen": "vision", "ruta": img.to_str().unwrap(), "titulo": "  Pantalla   de Firefox ", "ts": 1760400000.0, "miniatura": url_miniatura(ID)});
        let lista = json!({"medios": [base,
            {"medio_id": ID2, "tipo": "web", "origen": "busqueda", "url": "https://ejemplo.pe/x.jpg", "miniatura": null, "titulo": "", "ts": 1},
            {"medio_id": ID, "tipo": "imagen", "origen": "archivo", "ruta": "/x.png", "miniatura": null, "titulo": "repetido", "ts": 1},
            {"medio_id": "m-1111111111111111", "tipo": "imagen", "origen": "archivo", "ruta": "/x.png", "miniatura": "http://malo/x.webp", "ts": 1},
            {"medio_id": "m-2222222222222222", "tipo": "imagen", "origen": "archivo", "ruta": "/x.png", "miniatura": url_miniatura(ID), "ts": 1},
            {"medio_id": "m-3333333333333333", "tipo": "imagen", "origen": "archivo", "ruta": "/x.png", "ts": 1},
            {"medio_id": "m-4444444444444444", "tipo": "imagen", "origen": "telepatia", "ruta": "/x.png", "ts": 1},
            {"medio_id": "m-5555555555555555", "tipo": "web", "origen": "navegador", "ts": 1, "miniatura": null},
            {"medio_id": "m-6666666666666666", "tipo": "video", "origen": "conversacion", "url": "javascript:alert(1)", "ts": 1},
        ]});
        let r = normalizar_lista_medios(&lista).unwrap();
        let v = r["medios"].as_array().unwrap();
        assert_eq!(v.len(), 2);
        assert_eq!(descartados_medios(&lista), 6);
        assert_eq!(v[0]["titulo"], "Pantalla de Firefox");
        assert_eq!(v[0]["mini"], url_miniatura(ID));
        assert_eq!(v[1]["titulo"], "ejemplo.pe", "sin título: el dominio");
        assert!(v[1].get("mini").is_none());
        assert!(normalizar_lista_medios(&json!({})).is_err());
        let mut mapa = MapaMedios::default();
        let ob = json!({"medio": base, "url_local": url_medio(ID), "ruta_local": img.to_str().unwrap(), "mime": "image/jpeg"});
        let o = normalizar_obtener_medio(&ob, ID, &mut mapa, Some(&medios)).unwrap();
        assert_eq!(o["url"], url_medio(ID));
        assert_eq!(o["mime"], "image/jpeg");
        assert_eq!(mapa.resolver(ID).unwrap().0, img.canonicalize().unwrap());
        assert!(normalizar_obtener_medio(&ob, ID2, &mut mapa, Some(&medios)).is_err(), "otro id");
        let mut mapa2 = MapaMedios::default();
        let mal = json!({"medio": base, "url_local": url_medio(ID), "ruta_local": "/etc/shadow"});
        let o = normalizar_obtener_medio(&mal, ID, &mut mapa2, Some(&medios)).unwrap();
        assert!(o["url"].is_null() && mapa2.is_empty());
        assert_eq!(o["motivo"], "no es una imagen ni un video");
        assert!(normalizar_obtener_medio(&json!({"medio": base, "url_local": url_medio(ID2), "ruta_local": "/x"}), ID, &mut mapa2, None).is_err());
        let web = json!({"medio": {"medio_id": ID2, "tipo": "web", "origen": "busqueda", "url": "https://a.pe/", "ts": 1, "miniatura": null}, "url_local": null, "miniatura_url": null});
        assert_eq!(normalizar_obtener_medio(&web, ID2, &mut mapa2, None).unwrap()["motivo"], "remota");
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn lo_que_sale() {
        assert_eq!(validar_lista_medios(&json!({})).unwrap(), json!({"limite": 200}));
        assert_eq!(validar_lista_medios(&json!({"tipo": "video", "texto": "  reunión   de ayer ", "limite": 50, "desde": "1970-01-02", "basura": 1})).unwrap(),
                   json!({"tipo": "video", "texto": "reunión de ayer", "limite": 50, "desde": 86400.0}));
        for mal in [json!({"tipo": "audio"}), json!({"limite": 0}), json!({"limite": 201}), json!({"texto": "x".repeat(201)}), json!({"nodo_id": "a b"})] {
            assert!(validar_lista_medios(&mal).is_err(), "{mal}");
        }
        assert_eq!(validar_obtener_medio(&json!({"medio_id": ID, "ruta": "/etc"})).unwrap(), json!({"medio_id": ID}));
        assert!(validar_obtener_medio(&json!({"medio_id": "../m"})).is_err());
        assert_eq!(validar_holo_mostrar(&json!({"x": 1})).unwrap(), json!({}));
        assert_eq!(validar_holo_mostrar(&json!({"modo": "mini", "contenido": {"tipo": "medios", "medio_ids": [ID]}})).unwrap(),
                   json!({"modo": "mini", "contenido": {"tipo": "medios", "medio_ids": [ID]}}));
        assert!(validar_holo_mostrar(&json!({"contenido": "texto"})).is_err());
        assert!(validar_holo_mostrar(&json!({"contenido": {"tipo": "tele"}})).is_err());
        assert!(validar_holo_mostrar(&json!({"modo": "gigante"})).is_err());
        assert_eq!(validar_holo_auto(&json!({"activo": false})).unwrap(), json!({"activo": false}));
        assert!(validar_holo_auto(&json!({"activo": "no"})).is_err());
    }

    #[test]
    fn eventos() {
        let ev = |n: &str, d: Value| parse_linea(&json!({"v": 1, "tipo": "evento", "nombre": n, "seq": 1, "datos": d}).to_string()).and_then(|s| validar(&s));
        assert!(ev("medios.mostrar", json!({"medio_ids": [ID, ID2], "disposicion": "galeria", "titulo": "de ayer", "turno_id": "t-1"})).is_ok());
        assert!(ev("medios.mostrar", json!({"medio_ids": [ID]})).is_ok());
        assert!(ev("medios.mostrar", json!({"medio_ids": []})).is_err());
        assert!(ev("medios.mostrar", json!({"medio_ids": ["a/b"]})).is_err());
        assert!(ev("medios.mostrar", json!({"medio_ids": [ID], "disposicion": "mosaico"})).is_err());
        assert!(ev("medios.ocultar", json!({"motivo": "voz"})).is_ok());
        assert!(ev("medios.nuevo", json!({"medio": {"medio_id": ID, "tipo": "imagen", "origen": "vision", "ruta": "/a.png", "ts": 1, "miniatura": null}})).is_ok());
        assert!(ev("medios.nuevo", json!({"medio": {"medio_id": ID, "tipo": "imagen", "ruta": "/a.png", "ts": 1}})).is_err());
        assert!(ev("holo.estado", json!({"visible": true, "modo": "mini", "auto": true, "motivo": "voz", "contenido": {"tipo": "respuesta"}})).is_ok());
        assert!(ev("holo.estado", json!({"visible": "si", "modo": "mini"})).is_err());
        assert!(ev("holo.estado", json!({"visible": true})).is_err());
        assert!(ev("holo.estado", json!({"visible": true, "modo": "gigante"})).is_err());
        assert!(ev("holo.estado", json!({"visible": true, "modo": "mini", "contenido": {}})).is_err());
        assert_eq!(estado_holo(&json!({"visible": false, "modo": "completo", "motivo": "otro"}), "x").unwrap(), json!({"visible": false, "modo": "completo"}));
    }

    #[test]
    fn bloque_medios_de_memoria_nodo() {
        // fixture real del backend fusionado (wt-app): resp.memoria.nodo.sesion_con_medios.json; si no está, un bloque equivalente
        let f = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../wt-app/jarvis/ipc/schema/fixtures/validos/resp.memoria.nodo.sesion_con_medios.json");
        let d = std::fs::read_to_string(&f).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).map(|v| v["datos"].clone())
            .unwrap_or_else(|| json!({"id": "sesion:s1", "tipo": "sesion", "titulo": "S", "bloques": [{"tipo": "medios", "medio_ids": [ID]}], "relacionados": [], "acciones": []}));
        let id = d["id"].as_str().unwrap_or("").to_string();
        let n = crate::normalizar_nodo(&d, &id).unwrap();
        let b = n["bloques"].as_array().unwrap().iter().find(|b| b["tipo"] == "medios").expect("bloque medios conservado");
        assert!(b["medio_ids"].as_array().unwrap().iter().all(|i| id_medio_ok(i.as_str().unwrap())));
        assert!(crate::bloque(&json!({"tipo": "medios", "medio_ids": ["../x", ID, ID]})).unwrap()["medio_ids"] == json!([ID]));
        assert!(crate::bloque(&json!({"tipo": "medios", "medio_ids": ["x"]})).is_none());
    }

    #[test]
    fn prefs_holo() {
        assert_eq!(PrefsHolo::desde(&json!({})), PrefsHolo::default());
        let p = PrefsHolo::desde(&json!({"modo": "mini", "ancho": 99999, "alto": 10, "x": 100, "y": -30, "auto": false}));
        assert_eq!((p.modo.as_str(), p.ancho, p.alto, p.x, p.y, p.auto), ("mini", 1600, 200, Some(100), Some(-30), false));
        assert_eq!(p.tam(), (HOLO_MINI, HOLO_MINI));
        assert_eq!(PrefsHolo::desde(&json!({"modo": "gigante", "x": "1"})).modo, "completo");
        assert!(serde_json::to_value(PrefsHolo::default()).unwrap().get("x").is_none());
    }

    // Fixtures REALES del backend v1.16 (wt-media, rama app/multimedia). Otra ruta: JARVIS_FIXTURES_V116=<dir>/validos.
    fn dir_fixtures(sub: &str) -> PathBuf {
        let v = std::env::var("JARVIS_FIXTURES_V116").map(PathBuf::from).unwrap_or_else(|_|
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../wt-media/jarvis/ipc/schema/fixtures/validos"));
        let d = if sub == "validos" { v } else { v.parent().unwrap().join(sub) };
        assert!(d.is_dir(), "no encuentro los fixtures v1.16 del backend en {} (define JARVIS_FIXTURES_V116)", d.display());
        d
    }
    fn fixtures(sub: &str) -> Vec<(String, Value)> {
        let d = dir_fixtures(sub);
        let mut l: Vec<_> = std::fs::read_dir(&d).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".json") && (n.contains("medios") || n.contains("holo"))).collect();
        l.sort();
        l.into_iter().map(|n| { let t = std::fs::read_to_string(d.join(&n)).unwrap(); (n, serde_json::from_str(&t).unwrap()) }).collect()
    }
    /// Lo que hace la app con cada mensaje (como enviar_cmd / el cliente del bus).
    fn procesar(s: &crate::Sobre, mapa: &mut MapaMedios) -> Result<(), String> {
        validar(s)?;
        let d = &s.datos;
        match (s.tipo.as_str(), s.nombre.as_str()) {
            ("cmd", "medios.lista") => { validar_lista_medios(d)?; }
            ("cmd", "medios.obtener") => { validar_obtener_medio(d)?; }
            ("cmd", "holo.mostrar") => { validar_holo_mostrar(d)?; }
            ("cmd", "holo.auto.set") => { validar_holo_auto(d)?; }
            ("resp", "medios.lista") => {
                let r = normalizar_lista_medios(d)?;
                if r["medios"].as_array().unwrap().len() != d["medios"].as_array().unwrap().len() { return Err("medios descartados".into()); }
            }
            ("resp", "medios.obtener") => { normalizar_obtener_medio(d, "", mapa, None)?; }
            ("resp", "holo.mostrar" | "holo.ocultar" | "holo.estado") => { estado_holo(d, &s.nombre)?; }
            ("resp", "holo.auto.set") => { validar_holo_auto(d)?; }
            _ => {}
        }
        Ok(())
    }

    #[test]
    fn fixtures_reales_validos() {
        let fx = fixtures("validos");
        assert!(fx.len() >= 20, "pocos fixtures v1.16: {}", fx.len());
        let mut mapa = MapaMedios::default();
        for (n, v) in &fx {
            let s: crate::Sobre = serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{n}: {e}"));
            procesar(&s, &mut mapa).unwrap_or_else(|e| panic!("{n}: {e}"));
        }
        // resp.medios.obtener real: la ruta /home/jp/… no existe aquí → url null con motivo (y nada registrado)
        let (_, v) = fx.iter().find(|(n, _)| n == "resp.medios.obtener.json").unwrap();
        let o = normalizar_obtener_medio(&v["datos"], ID, &mut mapa, None).unwrap();
        assert!(o["url"].is_null() && o["motivo"] == "no existe" && mapa.is_empty(), "{o}");
        assert_eq!(o["medio"]["mini"], url_miniatura(ID));
        eprintln!("fixtures v1.16 válidos: {}", fx.len());
    }

    #[test]
    fn fixtures_reales_invalidos() {
        let fx = fixtures("invalidos");
        let mut mapa = MapaMedios::default();
        let mut aceptados = vec![];
        for (n, v) in &fx {
            let ok = serde_json::from_value::<crate::Sobre>(v.clone()).map_err(|e| e.to_string()).and_then(|s| procesar(&s, &mut mapa)).is_ok();
            if ok { aceptados.push(n.clone()); }
        }
        // `seq` es cosa del cliente del bus (la UI no lo exige en cada evento)
        aceptados.retain(|n| !n.contains("sin_seq"));
        // una vía desconocida no se rechaza a propósito (la UI la muestra tal cual: ver `VIAS` en lib.rs)
        aceptados.retain(|n| !n.starts_with("turno_intencion_via"));
        assert!(aceptados.is_empty(), "inválidos que la app acepta: {aceptados:?}");
        eprintln!("fixtures v1.16 inválidos rechazados: {}", fx.len());
    }
}
