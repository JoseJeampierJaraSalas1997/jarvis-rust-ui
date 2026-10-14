//! v1.15 — Centro del grafo funcional y manos libres permanente (contrato app-v1 §v1.15).
//!
//! A. `memoria.nodo {id}` → detalle de un nodo del grafo para el panel holográfico del centro: título, subtítulo, fecha, resumen,
//!    bloques (conversación, texto, lista, archivos, commits), relacionados navegables y acciones (narrar, preguntar, abrir, continuar).
//!    Todo llega validado y recortado: un bloque o un relacionado mal formado se descarta sin dejar el panel en blanco; los textos se
//!    acortan a los topes del contrato (200 turnos, 2000 caracteres por turno). `memoria.nodo.narrar {id}` (el resumen hablado puede
//!    tardar: gemma4 con plazo de 60 s) y el evento `memoria.nodo.narracion {id, texto}`.
//! B. `conversacion.continua.set {activo}` / `conversacion.continua.estado {}` → `{activo, preferido, motivo?}` y el evento del mismo
//!    nombre: `activo` = escucha de verdad ahora, `preferido` = lo elegido y guardado, `motivo` (si no escucha) ∈ MOTIVOS_CONTINUA (`reunion`
//!    = pausado por el acompañante de reuniones). Evento `conversacion.continua.interrupcion {turno_id}` (habló encima de Jarvis).
//!    Hacia el backend solo sale `{"activo": bool}`, `{}` o `{"id": …}`.
//! Formas reales del backend (rama app/manos-libres-grafo): acciones como objetos `{tipo, etiqueta?, ruta?, contexto?, sesion_id?}`, fecha
//! «AAAA-MM-DD HH:MM», bloque `texto` con `titulo?`, conversación con `omitidos?`, `memoria.nodo.narracion` con `turno_id`.
use super::{d_opt_txt, TIPOS_NODO};
use serde_json::{json, Map, Value};
use std::time::Duration;

/// Tipos de bloque del detalle de un nodo.
pub const TIPOS_BLOQUE: &[&str] = &["conversacion", "texto", "lista", "archivos", "commits", "medios"];
/// Roles de un turno de la conversación de una sesión.
pub const ROLES_TURNO: &[&str] = &["usuario", "jarvis", "herramienta"];
/// Acciones posibles sobre un nodo.
pub const ACCIONES_NODO: &[&str] = &["narrar", "preguntar", "abrir", "continuar"];
/// Topes del contrato (turnos de una sesión y caracteres por turno) y de la UI (el resto).
pub const MAX_TURNOS: usize = 200;
pub const MAX_CAR_TURNO: usize = 2000;
const MAX_ID: usize = 300;
const MAX_TITULO: usize = 200;
const MAX_SUBTITULO: usize = 300;
const MAX_RESUMEN: usize = 4000;
const MAX_TEXTO: usize = 20_000;
const MAX_BLOQUES: usize = 40;
const MAX_ITEMS: usize = 200;
const MAX_ITEM: usize = 600;
const MAX_RUTA: usize = 1000;
const MAX_COMMITS: usize = 100;
const MAX_RELACIONADOS: usize = 60;
const MAX_ETIQUETA: usize = 200;
const MAX_NARRACION: usize = 4000;
const MAX_CONTEXTO: usize = 2000;
/// Motivos de `conversacion.continua.estado` (cuando no escucha). Uno desconocido no tumba el estado: se omite.
pub const MOTIVOS_CONTINUA: &[&str] = &["usuario", "voz", "reunion", "palabra", "enrolamiento", "sin_perfil", "no_disponible"];
/// Plazo de `memoria.nodo` (lee `state.db` o el SKILL.md) y de `memoria.nodo.narrar` (gemma4 resume en ≤ 60 s y luego habla).
pub const TIMEOUT_NODO: Duration = Duration::from_secs(15);
pub const TIMEOUT_NARRAR: Duration = Duration::from_secs(75);

/// Plazo de un comando: los de v1.15 que tardan, más largos; el resto, `TIMEOUT_CMD`.
pub fn timeout_de(nombre: &str) -> Duration {
    match nombre { "memoria.nodo" => TIMEOUT_NODO, "memoria.nodo.narrar" => TIMEOUT_NARRAR, _ => super::TIMEOUT_CMD }
}

/// Id de nodo: texto no vacío ≤ 300 sin caracteres de control (los del backend llevan `:` y `/`: `skill:research/arxiv`).
pub fn id_nodo_ok(s: &str) -> bool { !s.trim().is_empty() && s.chars().count() <= MAX_ID && !s.chars().any(char::is_control) }

/// Acorta a `max` caracteres (con «…») y quita los caracteres de control salvo saltos de línea y tabuladores.
pub fn recortar(s: &str, max: usize) -> String {
    let limpio: String = s.chars().filter(|c| !c.is_control() || *c == '\n' || *c == '\t').collect();
    let t = limpio.trim();
    if t.chars().count() <= max { return t.to_string(); }
    let mut r: String = t.chars().take(max.saturating_sub(1)).collect();
    r = r.trim_end().to_string();
    r.push('…');
    r
}
/// Una línea (espacios colapsados) recortada.
fn linea(s: &str, max: usize) -> String { recortar(&s.split_whitespace().collect::<Vec<_>>().join(" "), max) }
fn opt_linea(d: &Value, k: &str, c: &str, max: usize) -> Result<Option<String>, String> {
    Ok(d_opt_txt(d, k, c)?.map(|s| linea(s, max)).filter(|s| !s.is_empty()))
}

// ---------------------------------------------------------------------------------------------------------------
// memoria.nodo
// ---------------------------------------------------------------------------------------------------------------
fn turno(x: &Value) -> Option<Value> {
    let rol = x.get("rol")?.as_str().filter(|r| ROLES_TURNO.contains(r))?;
    let texto = recortar(x.get("texto")?.as_str()?, MAX_CAR_TURNO);
    if texto.is_empty() { return None; }
    let mut o = Map::new();
    o.insert("rol".into(), rol.into());
    o.insert("texto".into(), texto.into());
    if let Some(ts) = x.get("ts").and_then(Value::as_f64).filter(|t| t.is_finite() && *t >= 0.0) { o.insert("ts".into(), json!(ts)); }
    Some(Value::Object(o))
}
fn textos(a: Option<&Value>, max_n: usize, max_c: usize) -> Vec<Value> {
    a.and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(|s| recortar(s, max_c)).filter(|s| !s.is_empty())
        .take(max_n).map(Value::from).collect()).unwrap_or_default()
}
fn sha_ok(s: &str) -> bool { (4..=64).contains(&s.len()) && s.chars().all(|c| c.is_ascii_hexdigit()) }
/// Un bloque validado, o `None` si es de un tipo desconocido o queda vacío.
pub fn bloque(x: &Value) -> Option<Value> {
    let tipo = x.get("tipo")?.as_str()?;
    match tipo {
        "conversacion" => {
            let t: Vec<Value> = x.get("turnos")?.as_array()?.iter().filter_map(turno).take(MAX_TURNOS).collect();
            if t.is_empty() { return None; }
            let mut o = json!({"tipo": tipo, "turnos": t});
            if let Some(n) = x.get("omitidos").and_then(Value::as_u64).filter(|n| *n > 0) { o["omitidos"] = n.into(); }
            Some(o)
        }
        "texto" => {
            let t = recortar(x.get("texto")?.as_str()?, MAX_TEXTO);
            if t.is_empty() { return None; }
            let mut o = json!({"tipo": tipo, "texto": t});
            if let Some(t) = x.get("titulo").and_then(Value::as_str).map(|s| linea(s, MAX_TITULO)).filter(|s| !s.is_empty()) { o["titulo"] = t.into(); }
            Some(o)
        }
        "lista" => {
            let items = textos(x.get("items"), MAX_ITEMS, MAX_ITEM);
            if items.is_empty() { return None; }
            let mut o = json!({"tipo": tipo, "items": items});
            if let Some(t) = x.get("titulo").and_then(Value::as_str).map(|s| linea(s, MAX_TITULO)).filter(|s| !s.is_empty()) { o["titulo"] = t.into(); }
            Some(o)
        }
        "archivos" => {
            let rutas: Vec<Value> = x.get("rutas")?.as_array()?.iter().filter_map(Value::as_str)
                .filter(|r| !r.trim().is_empty() && r.chars().count() <= MAX_RUTA && !r.chars().any(char::is_control))
                .take(MAX_ITEMS).map(|r| Value::from(r.trim())).collect();
            if rutas.is_empty() { return None; }
            Some(json!({"tipo": tipo, "rutas": rutas}))
        }
        "commits" => {
            let items: Vec<Value> = x.get("items")?.as_array()?.iter().filter_map(|c| {
                let sha = c.get("sha")?.as_str().filter(|s| sha_ok(s))?;
                let m = linea(c.get("mensaje")?.as_str()?, 300);
                Some(json!({"sha": sha.to_lowercase(), "mensaje": m}))
            }).take(MAX_COMMITS).collect();
            if items.is_empty() { return None; }
            Some(json!({"tipo": tipo, "items": items}))
        }
        // v1.16: medios vistos en la sesión (ids `m-<16 hex>`, sin repetir, ≤ 200); la app pinta la tira con medios.obtener
        "medios" => {
            let mut ids: Vec<Value> = vec![];
            for i in x.get("medio_ids")?.as_array()?.iter().filter_map(Value::as_str).filter(|i| super::id_medio_ok(i)) {
                if !ids.iter().any(|v| v == i) && ids.len() < super::MAX_MOSTRAR { ids.push(i.into()); }
            }
            if ids.is_empty() { return None; }
            Some(json!({"tipo": tipo, "medio_ids": ids}))
        }
        _ => None,
    }
}
fn relacionado(x: &Value) -> Option<Value> {
    let id = x.get("id")?.as_str().filter(|s| id_nodo_ok(s))?;
    let tipo = x.get("tipo")?.as_str().filter(|t| TIPOS_NODO.contains(t))?;
    let et = linea(x.get("etiqueta").and_then(Value::as_str).unwrap_or(id), MAX_ETIQUETA);
    Some(json!({"id": id, "tipo": tipo, "etiqueta": if et.is_empty() { id.to_string() } else { et }}))
}
/// Acción: objeto `{tipo, etiqueta?, ruta?, contexto?, sesion_id?}` (también se acepta el texto `"narrar"`); solo las conocidas, sin
/// repetir. `abrir` sin ruta válida se descarta (no habría qué abrir).
fn accion(x: &Value) -> Option<Value> {
    let (tipo, o) = match x {
        Value::String(s) => (s.as_str(), None),
        Value::Object(o) => (o.get("tipo").or(o.get("accion")).and_then(Value::as_str)?, Some(o)),
        _ => return None,
    };
    if !ACCIONES_NODO.contains(&tipo) { return None; }
    let mut r = json!({"tipo": tipo});
    if let Some(o) = o {
        if let Some(ruta) = o.get("ruta").or(o.get("destino")).and_then(Value::as_str)
            .filter(|r| !r.trim().is_empty() && r.chars().count() <= MAX_RUTA && !r.chars().any(char::is_control)) { r["ruta"] = ruta.trim().into(); }
        if let Some(e) = o.get("etiqueta").and_then(Value::as_str).map(|s| linea(s, 60)).filter(|s| !s.is_empty()) { r["etiqueta"] = e.into(); }
        if let Some(c) = o.get("contexto").and_then(Value::as_str).map(|s| linea(s, MAX_CONTEXTO)).filter(|s| !s.is_empty()) { r["contexto"] = c.into(); }
        if let Some(sid) = o.get("sesion_id").and_then(Value::as_str).filter(|s| id_nodo_ok(s)) { r["sesion_id"] = sid.into(); }
    }
    if tipo == "abrir" && r.get("ruta").is_none() { return None; }
    Some(r)
}

/// `memoria.nodo` → detalle validado `{id, tipo, titulo, subtitulo?, fecha?, resumen?, bloques, relacionados, acciones, ruta?}`.
/// Obligatorios: id (si falta, el pedido), tipo conocido y título no vacío. Bloques, relacionados y acciones mal formados se descartan.
pub fn normalizar_nodo(d: &Value, pedido: &str) -> Result<Value, String> {
    let c = "memoria.nodo";
    if !d.is_object() { return Err(format!("{c}: la respuesta no es un objeto")); }
    let id = match d.get("id") {
        None | Some(Value::Null) => pedido,
        Some(Value::String(s)) if id_nodo_ok(s) => s.as_str(),
        Some(_) => return Err(format!("{c} id inválido")),
    };
    if !id_nodo_ok(id) { return Err(format!("{c} sin id")); }
    let tipo = d.get("tipo").and_then(Value::as_str).filter(|t| TIPOS_NODO.contains(t)).ok_or(format!("{c} tipo inválido"))?;
    let titulo = d.get("titulo").and_then(Value::as_str).map(|s| linea(s, MAX_TITULO)).filter(|s| !s.is_empty())
        .ok_or(format!("{c} sin título"))?;
    let mut o = Map::new();
    o.insert("id".into(), id.into());
    o.insert("tipo".into(), tipo.into());
    o.insert("titulo".into(), titulo.into());
    if let Some(s) = opt_linea(d, "subtitulo", c, MAX_SUBTITULO)? { o.insert("subtitulo".into(), s.into()); }
    match d.get("fecha") {
        None | Some(Value::Null) => {}
        Some(Value::Number(n)) if n.as_f64().is_some_and(|f| f.is_finite() && f >= 0.0) => { o.insert("fecha".into(), Value::Number(n.clone())); }
        Some(Value::String(s)) if !s.trim().is_empty() && s.chars().count() <= 64 => { o.insert("fecha".into(), linea(s, 64).into()); }
        Some(_) => {}   // fecha ilegible: se omite (no deja el panel en blanco)
    }
    if let Some(r) = d_opt_txt(d, "resumen", c)?.map(|s| recortar(s, MAX_RESUMEN)).filter(|s| !s.is_empty()) { o.insert("resumen".into(), r.into()); }
    let bloques: Vec<Value> = match d.get("bloques") {
        None | Some(Value::Null) => vec![],
        Some(Value::Array(a)) => a.iter().filter_map(bloque).take(MAX_BLOQUES).collect(),
        Some(_) => return Err(format!("{c} bloques no es una lista")),
    };
    o.insert("bloques".into(), bloques.into());
    let mut vistos = std::collections::HashSet::new();
    vistos.insert(id.to_string());
    let rel: Vec<Value> = d.get("relacionados").and_then(Value::as_array).map(|a| a.iter().filter_map(relacionado)
        .filter(|r| vistos.insert(r["id"].as_str().unwrap_or("").to_string())).take(MAX_RELACIONADOS).collect()).unwrap_or_default();
    o.insert("relacionados".into(), rel.into());
    let mut ac_vistas = std::collections::HashSet::new();
    let acc: Vec<Value> = d.get("acciones").and_then(Value::as_array).map(|a| a.iter().filter_map(accion)
        .filter(|x| ac_vistas.insert(x["tipo"].as_str().unwrap_or("").to_string())).collect()).unwrap_or_default();
    o.insert("acciones".into(), acc.into());
    if let Some(r) = d.get("ruta").and_then(Value::as_str).filter(|r| !r.trim().is_empty() && r.chars().count() <= MAX_RUTA && !r.chars().any(char::is_control)) {
        o.insert("ruta".into(), r.trim().into());
    }
    // v1.18 (F): el informe de un análisis (artefacto v1.9) — `artefacto_id` del nodo o de una de sus acciones
    let art = d.get("artefacto_id").and_then(Value::as_str)
        .or_else(|| d.get("acciones").and_then(Value::as_array).and_then(|a| a.iter().find_map(|x| x.get("artefacto_id").and_then(Value::as_str))));
    if let Some(a) = art.filter(|a| super::id_artefacto(a)) { o.insert("artefacto_id".into(), a.into()); }
    Ok(Value::Object(o))
}
/// Bloques descartados al normalizar (para el registro de depuración).
pub fn descartados_nodo(d: &Value) -> usize {
    let n = d.get("bloques").and_then(Value::as_array).map_or(0, Vec::len).min(MAX_BLOQUES);
    n.saturating_sub(d.get("bloques").and_then(Value::as_array).map_or(0, |a| a.iter().take(MAX_BLOQUES).filter_map(bloque).count()))
}

/// Lo que sale hacia `memoria.nodo` / `memoria.nodo.narrar`: solo `{"id"}` válido.
pub fn validar_id_nodo(d: &Value, c: &str) -> Result<Value, String> {
    let id = d.get("id").and_then(Value::as_str).filter(|s| id_nodo_ok(s)).ok_or(format!("{c} id inválido"))?;
    Ok(json!({"id": id}))
}
/// `memoria.nodo.narrar` → `{id?, turno_id?}` (lo que mande el backend de eso; el resto se ignora).
pub fn normalizar_narrar(d: &Value) -> Result<Value, String> {
    let mut o = Map::new();
    if let Some(m) = d.as_object() {
        for k in ["id", "turno_id"] {
            if let Some(s) = m.get(k).and_then(Value::as_str).filter(|s| id_nodo_ok(s)) { o.insert(k.into(), s.into()); }
        }
    }
    Ok(Value::Object(o))
}
/// Evento `memoria.nodo.narracion {id, texto, turno_id?}`.
pub fn validar_narracion(d: &Value) -> Result<(), String> {
    let c = "memoria.nodo.narracion";
    d.get("id").and_then(Value::as_str).filter(|s| id_nodo_ok(s)).ok_or(format!("{c} id inválido"))?;
    let t = d.get("texto").and_then(Value::as_str).ok_or(format!("{c} sin texto"))?;
    if t.trim().is_empty() { return Err(format!("{c} texto vacío")); }
    if t.chars().count() > MAX_NARRACION * 4 { return Err(format!("{c} texto demasiado largo")); }
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------
// conversacion.continua
// ---------------------------------------------------------------------------------------------------------------
/// Evento `conversacion.continua.interrupcion {turno_id}`.
pub fn validar_interrupcion(d: &Value) -> Result<(), String> {
    d.get("turno_id").and_then(Value::as_str).filter(|s| id_nodo_ok(s)).map(|_| ()).ok_or("conversacion.continua.interrupcion sin turno_id".into())
}
/// Lo que sale hacia `conversacion.continua.set`: solo `{"activo": bool}`.
pub fn validar_set_continua(d: &Value) -> Result<Value, String> {
    Ok(json!({"activo": d.get("activo").and_then(Value::as_bool).ok_or("conversacion.continua.set sin activo (bool)")?}))
}
/// Respuesta de `conversacion.continua.set` / `.estado` o evento `conversacion.continua.estado` → `{activo, preferido?, motivo?}`.
/// `activo` es obligatorio; `preferido` (bool) opcional; `motivo` solo si es uno conocido (otro texto se omite; otro tipo → error).
pub fn normalizar_continua(d: &Value, c: &str) -> Result<Value, String> {
    let activo = d.get("activo").and_then(Value::as_bool).ok_or(format!("{c} sin activo (bool)"))?;
    let mut o = json!({"activo": activo});
    match d.get("preferido") {
        None | Some(Value::Null) => {}
        Some(Value::Bool(b)) => { o["preferido"] = (*b).into(); }
        Some(_) => return Err(format!("{c} preferido no es bool")),
    }
    match d.get("motivo") {
        None | Some(Value::Null) => {}
        Some(Value::String(m)) => { if MOTIVOS_CONTINUA.contains(&m.as_str()) { o["motivo"] = m.as_str().into(); } }
        Some(_) => return Err(format!("{c} motivo no es texto")),
    }
    Ok(o)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{parse_linea, validar, cmd_hola};

    // Fixtures REALES del backend v1.15 (wt-manos/jarvis/ipc/schema/fixtures). Otra ruta: JARVIS_FIXTURES_V115=<dir>/validos.
    fn dir(sub: &str) -> Option<std::path::PathBuf> {
        let v = std::env::var("JARVIS_FIXTURES_V115").map(std::path::PathBuf::from).unwrap_or_else(|_|
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../wt-manos/jarvis/ipc/schema/fixtures/validos"));
        let d = if sub == "validos" { v } else { v.parent()?.join(sub) };
        d.is_dir().then_some(d)
    }
    fn lista(sub: &str, pref: &[&str]) -> Vec<(String, Value)> {
        let Some(d) = dir(sub) else { return vec![] };
        let mut v: Vec<_> = std::fs::read_dir(&d).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".json") && pref.iter().any(|p| n.starts_with(p))).collect();
        v.sort();
        v.into_iter().map(|n| { let t = std::fs::read_to_string(d.join(&n)).unwrap(); (n, serde_json::from_str(&t).unwrap()) }).collect()
    }

    #[test]
    fn nodo_sesion_completo() {
        let d = json!({"id":"sesion:api-0001","tipo":"sesion","titulo":"  Resumen de noticias ","subtitulo":"Sesión de Hermes · 14 mensajes",
            "fecha":1760308800.1,"resumen":"Pediste las noticias de tecnología.",
            "bloques":[
                {"tipo":"conversacion","turnos":[{"rol":"usuario","texto":"Resume las noticias","ts":1760308800},{"rol":"sistema","texto":"x"},
                    {"rol":"herramienta","texto":"herramienta: web_search «noticias»"},{"rol":"jarvis","texto":"Aquí tienes…"},{"rol":"jarvis","texto":"   "}]},
                {"tipo":"texto","texto":"hola"},{"tipo":"desconocido","x":1},{"tipo":"lista","titulo":"Pendiente","items":["a",3,"b"]},
                {"tipo":"archivos","rutas":["~/a.md","bad\u{0007}","~/b.md"]},{"tipo":"commits","items":[{"sha":"3FA9C21","mensaje":"Inicio"},{"sha":"zz","mensaje":"x"}]},
                {"tipo":"lista","items":[]}],
            "relacionados":[{"id":"proyecto:0","tipo":"proyecto","etiqueta":"jarvis"},{"id":"proyecto:0","tipo":"proyecto","etiqueta":"rep"},
                {"id":"sesion:api-0001","tipo":"sesion","etiqueta":"yo mismo"},{"id":"x","tipo":"raro","etiqueta":"x"},{"id":"skill:a/b","tipo":"skill"}],
            "acciones":["narrar",{"tipo":"preguntar","etiqueta":"Preguntar sobre esto","contexto":"Sobre «Resumen de noticias»"},"volar",{"tipo":"abrir"},
                {"tipo":"abrir","ruta":"/home/u/jarvis","etiqueta":"Abrir"},"narrar",{"accion":"continuar","sesion_id":"api-0001"}]});
        let r = normalizar_nodo(&d, "sesion:api-0001").unwrap();
        assert_eq!(r["titulo"], "Resumen de noticias");
        assert_eq!(r["fecha"], json!(1760308800.1));
        let b = r["bloques"].as_array().unwrap();
        assert_eq!(b.iter().map(|x| x["tipo"].as_str().unwrap()).collect::<Vec<_>>(), ["conversacion", "texto", "lista", "archivos", "commits"]);
        assert_eq!(b[0]["turnos"].as_array().unwrap().len(), 3, "sin el de sistema ni el vacío");
        assert_eq!(b[0]["turnos"][0]["ts"], json!(1760308800.0));
        assert_eq!(b[2]["items"], json!(["a", "b"]));
        assert_eq!(b[3]["rutas"], json!(["~/a.md", "~/b.md"]));
        assert_eq!(b[4]["items"], json!([{"sha":"3fa9c21","mensaje":"Inicio"}]));
        assert_eq!(r["relacionados"], json!([{"id":"proyecto:0","tipo":"proyecto","etiqueta":"jarvis"},{"id":"skill:a/b","tipo":"skill","etiqueta":"skill:a/b"}]));
        assert_eq!(r["acciones"], json!([{"tipo":"narrar"},{"tipo":"preguntar","etiqueta":"Preguntar sobre esto","contexto":"Sobre «Resumen de noticias»"},
            {"tipo":"abrir","ruta":"/home/u/jarvis","etiqueta":"Abrir"},{"tipo":"continuar","sesion_id":"api-0001"}]), "abrir sin ruta fuera");
        assert_eq!(descartados_nodo(&d), 2);
    }

    #[test]
    fn nodo_topes_y_errores() {
        let largo = "á".repeat(MAX_CAR_TURNO + 50);
        let turnos: Vec<Value> = (0..250).map(|i| json!({"rol": if i % 2 == 0 {"usuario"} else {"jarvis"}, "texto": largo})).collect();
        let r = normalizar_nodo(&json!({"tipo":"sesion","titulo":"t","bloques":[{"tipo":"conversacion","turnos":turnos}]}), "sesion:1").unwrap();
        assert_eq!(r["id"], "sesion:1", "sin id: el pedido");
        let t = r["bloques"][0]["turnos"].as_array().unwrap();
        assert_eq!(t.len(), MAX_TURNOS);
        let s = t[0]["texto"].as_str().unwrap();
        assert_eq!(s.chars().count(), MAX_CAR_TURNO);
        assert!(s.ends_with('…'));
        assert_eq!(r["relacionados"], json!([]));
        assert_eq!(r["acciones"], json!([]));
        for mal in [json!([]), json!({"tipo":"sesion"}), json!({"tipo":"sesion","titulo":"  "}), json!({"tipo":"otro","titulo":"t"}),
                    json!({"tipo":"sesion","titulo":"t","bloques":"x"}), json!({"id":5,"tipo":"sesion","titulo":"t"}),
                    json!({"tipo":"sesion","titulo":"t","resumen":3})] {
            assert!(normalizar_nodo(&mal, "a").is_err(), "{mal}");
        }
        // fecha de texto se conserva; una ilegible se omite
        assert_eq!(normalizar_nodo(&json!({"tipo":"dato","titulo":"t","fecha":"2026-10-12 21:09"}), "a").unwrap()["fecha"], "2026-10-12 21:09");
        assert!(normalizar_nodo(&json!({"tipo":"dato","titulo":"t","fecha":{"x":1}}), "a").unwrap().get("fecha").is_none());
        assert_eq!(recortar("a\u{0000}b\nc", 10), "ab\nc");
    }

    #[test]
    fn salida_y_continua() {
        assert_eq!(validar_id_nodo(&json!({"id":"skill:research/arxiv","x":1}), "memoria.nodo").unwrap(), json!({"id":"skill:research/arxiv"}));
        for mal in [json!({}), json!({"id":""}), json!({"id":3}), json!({"id":"a\nb"})] { assert!(validar_id_nodo(&mal, "c").is_err(), "{mal}"); }
        assert_eq!(validar_set_continua(&json!({"activo":true,"otro":1})).unwrap(), json!({"activo":true}));
        assert!(validar_set_continua(&json!({"activo":"si"})).is_err());
        assert_eq!(normalizar_continua(&json!({"activo":false,"preferido":true,"motivo":"reunion","x":1}), "x").unwrap(),
                   json!({"activo":false,"preferido":true,"motivo":"reunion"}));
        assert_eq!(normalizar_continua(&json!({"activo":true,"motivo":null}), "x").unwrap(), json!({"activo":true}));
        assert_eq!(normalizar_continua(&json!({"activo":false,"motivo":"cansado"}), "x").unwrap(), json!({"activo":false}), "motivo desconocido: se omite");
        assert!(normalizar_continua(&json!({"activo":true,"motivo":3}), "x").is_err());
        assert!(normalizar_continua(&json!({"activo":true,"preferido":"si"}), "x").is_err());
        assert!(normalizar_continua(&json!({}), "x").is_err());
        assert!(validar_interrupcion(&json!({"turno_id":"t-7"})).is_ok() && validar_interrupcion(&json!({})).is_err());
        assert_eq!(normalizar_narrar(&json!({"id":"a","turno_id":"t-1","x":2})).unwrap(), json!({"id":"a","turno_id":"t-1"}));
        assert_eq!(normalizar_narrar(&Value::Null).unwrap(), json!({}));
        assert_eq!(timeout_de("memoria.nodo.narrar"), TIMEOUT_NARRAR);
        assert_eq!(timeout_de("ping"), crate::TIMEOUT_CMD);
        // eventos: narración y estado del modo continuo validados al entrar; hola se suscribe a conversacion.*
        let ev = |n: &str, d: Value| json!({"v":1,"tipo":"evento","nombre":n,"seq":1,"datos":d}).to_string();
        assert!(parse_linea(&ev("memoria.nodo.narracion", json!({"id":"sesion:1","texto":"Ayer revisamos el bus."}))).is_ok());
        for d in [json!({"id":"sesion:1"}), json!({"texto":"x"}), json!({"id":"a","texto":"  "})] {
            assert!(parse_linea(&ev("memoria.nodo.narracion", d.clone())).is_err(), "{d}");
        }
        assert!(parse_linea(&ev("conversacion.continua.estado", json!({"activo":false,"motivo":"reunion"}))).is_ok());
        assert!(parse_linea(&ev("conversacion.continua.estado", json!({"activo":"no"}))).is_err());
        let h: Value = serde_json::from_str(&cmd_hola()).unwrap();
        assert!(h["datos"]["suscribir"].as_array().unwrap().iter().any(|x| x == "conversacion.*"));
    }

    #[test]
    fn fixtures_reales_v115() {
        // si el backend v1.15 aún no ha dejado fixtures, la prueba no tiene nada que comprobar (lo dice y pasa)
        let v = lista("validos", &["cmd.memoria.nodo", "resp.memoria.nodo", "evento.memoria.nodo", "cmd.conversacion.", "resp.conversacion.",
                                    "evento.conversacion.", "error.memoria.nodo", "error.conversacion."]);
        if v.is_empty() { eprintln!("sin fixtures v1.15 del backend (wt-manos): nada que comprobar"); return; }
        for (n, x) in &v {
            let s = parse_linea(&x.to_string()).unwrap_or_else(|e| panic!("{n}: {e}"));
            validar(&s).unwrap_or_else(|e| panic!("{n}: {e}"));
            match (s.tipo.as_str(), s.nombre.as_str()) {
                ("cmd", "memoria.nodo") | ("cmd", "memoria.nodo.narrar") => { validar_id_nodo(&s.datos, &s.nombre).unwrap_or_else(|e| panic!("{n}: {e}")); }
                ("cmd", "conversacion.continua.set") => { assert_eq!(validar_set_continua(&s.datos).unwrap(), s.datos, "{n}"); }
                ("resp", "memoria.nodo") => {
                    let r = normalizar_nodo(&s.datos, "?").unwrap_or_else(|e| panic!("{n}: {e}"));
                    assert_eq!(descartados_nodo(&s.datos), 0, "{n}: ningún bloque real debe descartarse");
                    assert_eq!(r["bloques"].as_array().unwrap().len(), s.datos["bloques"].as_array().map_or(0, Vec::len), "{n}");
                    assert_eq!(r["relacionados"].as_array().unwrap().len(), s.datos["relacionados"].as_array().map_or(0, Vec::len), "{n}");
                    assert_eq!(r["acciones"].as_array().unwrap().len(), s.datos["acciones"].as_array().map_or(0, Vec::len), "{n}");
                }
                ("resp", "memoria.nodo.narrar") => { normalizar_narrar(&s.datos).unwrap(); }
                ("evento", "conversacion.continua.interrupcion") => { validar_interrupcion(&s.datos).unwrap(); }
                ("resp", n2) | ("evento", n2) if n2.starts_with("conversacion.continua") => {
                    normalizar_continua(&s.datos, n2).unwrap_or_else(|e| panic!("{n}: {e}"));
                }
                _ => {}
            }
        }
        // formas concretas del backend real
        let por = |n: &str| v.iter().find(|(m, _)| m == n).map(|(_, x)| x.clone()).unwrap_or_else(|| panic!("falta el fixture {n}"));
        let s = por("resp.memoria.nodo.sesion.json");
        let r = normalizar_nodo(&s["datos"], "?").unwrap();
        assert_eq!(r["fecha"], "2026-10-13 16:59");
        assert_eq!(r["bloques"][0]["turnos"].as_array().unwrap().iter().map(|t| t["rol"].as_str().unwrap()).collect::<Vec<_>>(), ["usuario", "herramienta", "jarvis", "usuario"]);
        assert_eq!(r["acciones"].as_array().unwrap().iter().map(|a| a["tipo"].as_str().unwrap()).collect::<Vec<_>>(), ["narrar", "preguntar", "continuar", "abrir"]);
        assert_eq!(r["acciones"][1]["contexto"], "Sobre «Revisar el presupuesto de la app»");
        assert_eq!(r["acciones"][2]["sesion_id"], "20261013_165900_ab12cd");
        let r = normalizar_nodo(&por("resp.memoria.nodo.tarea.json")["datos"], "?").unwrap();
        assert_eq!(r["bloques"][0], json!({"tipo":"texto","texto":"Añadir modo oscuro","titulo":"Petición"}));
        assert_eq!(r["bloques"][2]["items"][0]["sha"], "a1b2c3d4e5f6");
        assert_eq!(r["acciones"][1]["ruta"], "/home/jp/jarvis-personal/delegaciones/modo-oscuro");
        let e = por("evento.conversacion.continua.estado.reunion.json");
        assert_eq!(normalizar_continua(&e["datos"], "e").unwrap(), json!({"activo":false,"preferido":true,"motivo":"reunion"}));
        let e = por("resp.conversacion.continua.estado.sin_perfil.json");
        assert_eq!(normalizar_continua(&e["datos"], "e").unwrap()["motivo"], "sin_perfil");
        let e = por("evento.memoria.nodo.narracion.json");
        assert!(validar_narracion(&e["datos"]).is_ok() && e["datos"]["turno_id"] == "t-12");
        let e = por("error.conversacion.continua.set.sin_perfil.json");
        assert_eq!(e["datos"]["codigo"], "invalido");
        // inválidos del backend: lo que sale se rechaza; lo que entra se rechaza o se limpia sin dejar el panel en blanco
        let inv = |n: &str| lista("invalidos", &[n]).pop().unwrap_or_else(|| panic!("falta el inválido {n}")).1;
        for n in ["memoria_nodo_sin_id.json", "memoria_nodo_narrar_id_vacio.json"] { assert!(validar_id_nodo(&inv(n)["datos"], n).is_err(), "{n}"); }
        assert!(validar_set_continua(&inv("continua_set_activo_no_bool.json")["datos"]).is_err());
        for n in ["evento_memoria_nodo_narracion_sin_texto.json", "evento_continua_interrupcion_sin_turno.json"] {
            assert!(parse_linea(&inv(n).to_string()).is_err(), "{n} debió rechazarse");
        }
        assert_eq!(normalizar_continua(&inv("evento_continua_estado_motivo_desconocido.json")["datos"], "e").unwrap(), json!({"activo":false}));
        let x = inv("resp_memoria_nodo_abrir_sin_ruta.json");
        assert_eq!(normalizar_nodo(&x["datos"], "?").unwrap()["acciones"], json!([]));
        for (n, campo) in [("resp_memoria_nodo_bloque_desconocido.json", "bloques"), ("resp_memoria_nodo_commit_sha_malo.json", "bloques"),
                           ("resp_memoria_nodo_rol_desconocido.json", "bloques"), ("resp_memoria_nodo_sin_acciones.json", "acciones")] {
            let r = normalizar_nodo(&inv(n)["datos"], "?").unwrap_or_else(|e| panic!("{n}: {e}"));
            assert_eq!(r[campo], json!([]), "{n}");
        }
    }
}
