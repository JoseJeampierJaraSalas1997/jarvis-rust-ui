//! v1.19 — «Escucha lo que yo escucho» (diseño `docs/superpowers/specs/2026-10-14-escucha-design.md` §3 y §4; contrato app-v1 §v1.19).
//!
//! Aquí (sin Tauri, probado con `cargo test`; con los fixtures reales del backend `wt-escucha` si ya existen):
//! - lo que sale (`enviar_cmd`): `escucha.estado {}`, `escucha.continua {activa}`, `escucha.historial {texto?, desde?, hasta?, tipo?,
//!   limite 1–200}`, `escucha.analizar {segundos? 5–120, pedido? ≤ 500}`, `escucha.abrir {pista_id}` y `escucha.olvidar` con EXACTAMENTE
//!   uno de `{pista_id}`, `{todo: true}` o `{desde, hasta}`;
//! - lo que entra: las respuestas de esos comandos y los eventos `escucha.estado {EstadoEscucha}`, `escucha.sonando {pista}`,
//!   `escucha.tarjeta {…}` y `escucha.olvidada {olvidadas, todo?}`. Estado, pista y tarjeta llegan a la webview normalizados (recortados,
//!   sin campos de más): la URL solo pasa si es http/https mostrable (`url_ok`) y los ids con su patrón (`s-<16 hex>`, `t-<10 hex>`);
//! - el análisis a pedido es una tarea v1.12 `tipo:"escucha"`, vía `escucha_analizar`, con los campos de etapa de v1.18 F (los valida
//!   `validar_tarea_v118`): el `tipo` de tarea es un slug libre (`d_tipo` de v1.12), no hay lista de tipos que ampliar.
use super::v114::url_ok;
use serde_json::{json, Map, Value};

/// `escucha.estado.estado`.
pub const ESTADOS_ESCUCHA: &[&str] = &["apagada", "escuchando", "pausada_reunion"];
/// `Sonando.tipo` y `Pista.tipo` (y el filtro `tipo` de `escucha.historial`).
pub const TIPOS_SONANDO: &[&str] = &["musica", "video", "voz", "llamada", "desconocido"];
/// `Sonando.estado`.
pub const ESTADOS_SONANDO: &[&str] = &["reproduciendo", "pausado", "desconocido"];
/// `Sonando.fuente`.
pub const FUENTES_SONANDO: &[&str] = &["mpris", "pipewire", "chrome"];
/// `escucha.tarjeta.tipo`.
pub const TIPOS_TARJETA: &[&str] = &["cancion", "contenido", "recomendacion", "aviso"];
/// Máximo de pistas que pide la app y que deja pasar el puente.
pub const LIMITE_HISTORIAL: u64 = 200;
const LIMITE_HISTORIAL_DEF: u64 = 50;
/// Duración del análisis a pedido (s).
pub const SEGUNDOS_MIN: u64 = 5;
pub const SEGUNDOS_MAX: u64 = 120;
const MAX_PEDIDO: usize = 500;
const MAX_TEXTO_BUSCA: usize = 500;
const MAX_TITULO: usize = 500;
const MAX_ARTISTA: usize = 300;
const MAX_APP: usize = 200;
const MAX_REPRODUCTOR: usize = 120;
const MAX_PERFIL: usize = 120;
const MAX_TITULO_TARJETA: usize = 200;
const MAX_TEXTO_TARJETA: usize = 2000;
const MAX_MOTIVO: usize = 500;
const MAX_MENSAJE: usize = 300;
/// Recomendaciones y fuentes por tarjeta.
pub const MAX_RECOS: usize = 6;
pub const MAX_FUENTES: usize = 6;

/// Una línea: espacios colapsados, sin caracteres de control, ≤ `max` (con «…»).
fn linea(s: &str, max: usize) -> String {
    let t = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let t: String = t.chars().filter(|c| !c.is_control()).collect();
    if t.chars().count() <= max { t } else { let mut r: String = t.chars().take(max - 1).collect(); r = r.trim_end().into(); r.push('…'); r }
}
fn opt_linea(v: Option<&Value>, max: usize) -> Option<String> { v?.as_str().map(|s| linea(s, max)).filter(|s| !s.is_empty()) }
/// Instante (s epoch > 0; milisegundos detectados por tamaño).
fn ts(v: Option<&Value>) -> Option<f64> {
    let x = v?.as_f64().filter(|x| x.is_finite() && *x > 0.0)?;
    Some(if x > 1e11 { x / 1000.0 } else { x })
}
/// Número finito ≥ 0.
fn pos(v: Option<&Value>) -> Option<f64> { v?.as_f64().filter(|x| x.is_finite() && *x >= 0.0) }
fn de_lista(v: Option<&Value>, lista: &[&'static str], defecto: &'static str) -> &'static str {
    v.and_then(Value::as_str).and_then(|s| lista.iter().find(|x| **x == s).copied()).unwrap_or(defecto)
}
fn hex_min(s: &str) -> bool { s.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()) }

/// `EstadoEscucha.motivo`: por qué está apagada cuando no la apagó Jeampier.
pub const MOTIVOS_ESCUCHA: &[&str] = &["no_disponible", "tope", "error"];
/// `motivo` de las respuestas de `escucha.analizar` / `escucha.abrir` (`sin_monitor`…): slug corto; otro → `None`.
fn motivo(v: Option<&Value>) -> Option<&str> {
    v?.as_str().filter(|m| !m.is_empty() && m.len() <= 40 && m.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_'))
}
/// Id de pista del esquema: `s-<16 hex>`.
pub fn id_pista_ok(s: &str) -> bool { s.len() == 18 && s.starts_with("s-") && hex_min(&s[2..]) }
/// Id de tarjeta del esquema: `t-<10 hex>`.
pub fn id_tarjeta_ok(s: &str) -> bool { s.len() == 12 && s.starts_with("t-") && hex_min(&s[2..]) }

// -------------------------------------------------------------------------------------------------------------------
// Lo que sale
// -------------------------------------------------------------------------------------------------------------------
/// `escucha.continua`: solo `{activa: bool}`.
pub fn validar_continua_escucha(d: &Value) -> Result<Value, String> {
    Ok(json!({"activa": d.get("activa").and_then(Value::as_bool).ok_or("escucha.continua sin activa (bool)")?}))
}
/// `desde` / `hasta` (s epoch ≥ 0; desde ≤ hasta). Con `los_dos`, o están los dos o ninguno.
fn rango(d: &Value, c: &str, los_dos: bool) -> Result<(Option<f64>, Option<f64>), String> {
    let n = |k: &str| -> Result<Option<f64>, String> {
        match d.get(k) { None | Some(Value::Null) => Ok(None), Some(v) => v.as_f64().filter(|x| x.is_finite() && *x >= 0.0).map(Some).ok_or(format!("{c} {k} no es un instante")) }
    };
    let (a, b) = (n("desde")?, n("hasta")?);
    if let (Some(x), Some(y)) = (a, b) { if x > y { return Err(format!("{c} desde > hasta")); } }
    if los_dos && a.is_some() != b.is_some() { return Err(format!("{c}: desde y hasta van juntos")); }
    Ok((a, b))
}
/// `escucha.historial`: `texto` (≤ 500, una línea), `desde`/`hasta` (s epoch ≥ 0, desde ≤ hasta), `tipo` ∈ TIPOS_SONANDO y `limite`
/// (1..=200; por defecto 50).
pub fn validar_historial_escucha(d: &Value) -> Result<Value, String> {
    let c = "escucha.historial";
    let mut o = Map::new();
    if let Some(t) = d.get("texto").filter(|v| !v.is_null()) {
        let t = linea(t.as_str().ok_or(format!("{c} texto no es texto"))?, MAX_TEXTO_BUSCA + 1);
        if t.chars().count() > MAX_TEXTO_BUSCA { return Err(format!("{c} texto de más de {MAX_TEXTO_BUSCA} caracteres")); }
        if !t.is_empty() { o.insert("texto".into(), t.into()); }
    }
    let rango = rango(d, c, false)?;
    for (k, v) in [("desde", rango.0), ("hasta", rango.1)] { if let Some(x) = v { o.insert(k.into(), json!(x)); } }
    if let Some(t) = d.get("tipo").filter(|v| !v.is_null()) {
        let t = t.as_str().filter(|t| TIPOS_SONANDO.contains(t)).ok_or(format!("{c} tipo inválido"))?;
        o.insert("tipo".into(), t.into());
    }
    let lim = match d.get("limite") {
        None | Some(Value::Null) => LIMITE_HISTORIAL_DEF,
        Some(v) => v.as_u64().filter(|n| (1..=LIMITE_HISTORIAL).contains(n)).ok_or(format!("{c} limite fuera de 1..{LIMITE_HISTORIAL}"))?,
    };
    o.insert("limite".into(), lim.into());
    Ok(Value::Object(o))
}
/// `escucha.analizar`: `segundos` entero 5–120 y `pedido` (≤ 500, una línea); los dos opcionales.
pub fn validar_analizar_escucha(d: &Value) -> Result<Value, String> {
    let c = "escucha.analizar";
    let mut o = Map::new();
    if let Some(v) = d.get("segundos").filter(|v| !v.is_null()) {
        let x = v.as_f64().filter(|x| x.fract() == 0.0 && (SEGUNDOS_MIN as f64..=SEGUNDOS_MAX as f64).contains(x))
            .ok_or(format!("{c} segundos fuera de {SEGUNDOS_MIN}..{SEGUNDOS_MAX}"))?;
        o.insert("segundos".into(), (x as u64).into());
    }
    if let Some(p) = d.get("pedido").filter(|v| !v.is_null()) {
        let p = linea(p.as_str().ok_or(format!("{c} pedido no es texto"))?, MAX_PEDIDO + 1);
        if p.chars().count() > MAX_PEDIDO { return Err(format!("{c} pedido de más de {MAX_PEDIDO} caracteres")); }
        if !p.is_empty() { o.insert("pedido".into(), p.into()); }
    }
    Ok(Value::Object(o))
}
/// `escucha.abrir`: solo `{pista_id}`.
pub fn validar_abrir_escucha(d: &Value) -> Result<Value, String> {
    let id = d.get("pista_id").and_then(Value::as_str).filter(|s| id_pista_ok(s)).ok_or("escucha.abrir pista_id inválido")?;
    Ok(json!({"pista_id": id}))
}
/// `escucha.olvidar`: EXACTAMENTE uno de `{pista_id}`, `{todo: true}` o `{desde, hasta}` (los dos, desde ≤ hasta).
pub fn validar_olvidar_escucha(d: &Value) -> Result<Value, String> {
    let c = "escucha.olvidar";
    let hay = |k: &str| d.get(k).is_some_and(|v| !v.is_null());
    let (id, todo, r) = (hay("pista_id"), hay("todo"), hay("desde") || hay("hasta"));
    match (id, todo, r) {
        (true, false, false) => {
            let i = d["pista_id"].as_str().filter(|s| id_pista_ok(s)).ok_or(format!("{c} pista_id inválido"))?;
            Ok(json!({"pista_id": i}))
        }
        (false, true, false) => if d["todo"].as_bool() == Some(true) { Ok(json!({"todo": true})) } else { Err(format!("{c} todo debe ser true")) },
        (false, false, true) => { let (a, b) = rango(d, c, true)?; Ok(json!({"desde": a, "hasta": b})) }
        _ => Err(format!("{c}: una sola de pista_id, todo o desde+hasta")),
    }
}

// -------------------------------------------------------------------------------------------------------------------
// Lo que entra
// -------------------------------------------------------------------------------------------------------------------
/// `Sonando` → forma de la webview (o `None` si no es un objeto).
pub fn sonando(x: &Value) -> Option<Value> {
    if !x.is_object() { return None; }
    let p = x.get("pestana").filter(|p| p.is_object()).and_then(|p| {
        let id = p.get("id").and_then(Value::as_i64)?;
        let cid = p.get("cliente_id").and_then(Value::as_str).filter(|c| c.starts_with("chrome:") && c.len() <= 120 && !c.chars().any(char::is_control))?;
        Some(json!({"id": id, "cliente_id": cid, "perfil": opt_linea(p.get("perfil"), MAX_PERFIL), "titulo": opt_linea(p.get("titulo"), MAX_TITULO)}))
    });
    let clave = x.get("clave").and_then(Value::as_str).filter(|c| (6..=40).contains(&c.len()) && c.chars().all(|c| c.is_ascii_hexdigit()));
    Some(json!({
        "fuente": x.get("fuente").and_then(Value::as_str).filter(|f| FUENTES_SONANDO.contains(f)),
        "app": opt_linea(x.get("app"), MAX_APP), "reproductor": opt_linea(x.get("reproductor"), MAX_REPRODUCTOR),
        "estado": de_lista(x.get("estado"), ESTADOS_SONANDO, "desconocido"),
        "titulo": opt_linea(x.get("titulo"), MAX_TITULO), "artista": opt_linea(x.get("artista"), MAX_ARTISTA), "album": opt_linea(x.get("album"), MAX_ARTISTA),
        "duracion_s": pos(x.get("duracion_s")), "posicion_s": pos(x.get("posicion_s")),
        "url": x.get("url").and_then(Value::as_str).filter(|u| url_ok(u)),
        "pestana": p, "tipo": de_lista(x.get("tipo"), TIPOS_SONANDO, "desconocido"), "clave": clave,
    }))
}
/// `Pista` → forma de la webview, o `None` sin `pista_id` válido.
pub fn pista(x: &Value) -> Option<Value> {
    if !x.is_object() { return None; }
    let id = x.get("pista_id").and_then(Value::as_str).filter(|s| id_pista_ok(s))?;
    Some(json!({
        "pista_id": id, "titulo": opt_linea(x.get("titulo"), MAX_TITULO), "artista": opt_linea(x.get("artista"), MAX_ARTISTA),
        "album": opt_linea(x.get("album"), MAX_ARTISTA), "app": opt_linea(x.get("app"), MAX_APP),
        "tipo": de_lista(x.get("tipo"), TIPOS_SONANDO, "desconocido"),
        "url": x.get("url").and_then(Value::as_str).filter(|u| url_ok(u)),
        "fuente": x.get("fuente").and_then(Value::as_str).filter(|f| FUENTES_SONANDO.contains(f)),
        "inicio_ts": ts(x.get("inicio_ts")), "fin_ts": ts(x.get("fin_ts")),
        "escuchado_s": pos(x.get("escuchado_s")), "duracion_s": pos(x.get("duracion_s")),
    }))
}
/// `EstadoEscucha` (respuesta de `escucha.estado` / `escucha.continua` y evento `escucha.estado`).
pub fn normalizar_estado_escucha(d: &Value) -> Result<Value, String> {
    let c = "escucha.estado";
    if !d.is_object() { return Err(format!("{c}: no es un objeto")); }
    let continua = d.get("continua").and_then(Value::as_bool).ok_or(format!("{c} sin continua (bool)"))?;
    let e = d.get("estado").and_then(Value::as_str).filter(|e| ESTADOS_ESCUCHA.contains(e)).ok_or(format!("{c} estado inválido"))?;
    // coherencia: encendida = escuchando o en pausa por una reunión; apagada = continua false
    if continua != (e != "apagada") { return Err(format!("{c}: continua={continua} con estado {e}")); }
    Ok(json!({
        "continua": continua, "estado": e, "desde": ts(d.get("desde")),
        "historial": d.get("historial").and_then(Value::as_bool).unwrap_or(false),
        "songrec": d.get("songrec").and_then(Value::as_bool).unwrap_or(false),
        "sonando": d.get("sonando").and_then(sonando),
        "pistas_hoy": d.get("pistas_hoy").and_then(Value::as_u64).unwrap_or(0),
        "motivo": d.get("motivo").and_then(Value::as_str).filter(|m| MOTIVOS_ESCUCHA.contains(m)), "mensaje": opt_linea(d.get("mensaje"), MAX_MENSAJE),
    }))
}
/// Respuesta de `escucha.continua`: un `EstadoEscucha` (si no pudo encenderla, apagado con `motivo` y `mensaje`: la webview lo explica).
/// Si en vez de eso llega un resultado `{estado: no_disponible|error, mensaje}`, error `"<estado>: <mensaje>"` (como cualquier comando).
pub fn normalizar_continua_escucha(d: &Value) -> Result<Value, String> {
    normalizar_estado_escucha(d).or_else(|e| {
        let est = d.get("estado").and_then(Value::as_str).filter(|x| ["no_disponible", "error"].contains(x));
        match est {
            Some(x) => Err(format!("{x}: {}", opt_linea(d.get("mensaje"), MAX_MENSAJE).unwrap_or_else(|| "la escucha no está disponible".into()))),
            None => Err(format!("invalido: {e}")),
        }
    })
}
/// Pistas de una respuesta, sin repetir id y como mucho LIMITE_HISTORIAL. Devuelve (pistas, descartadas).
fn pistas(d: &Value) -> Result<(Vec<Value>, usize), String> {
    let a = d.get("pistas").and_then(Value::as_array).ok_or("escucha.historial sin pistas (lista)")?;
    let (mut v, mut malas): (Vec<Value>, usize) = (vec![], 0);
    for x in a {
        match pista(x) {
            Some(p) if !v.iter().any(|q| q["pista_id"] == p["pista_id"]) && v.len() < LIMITE_HISTORIAL as usize => v.push(p),
            Some(_) => {}
            None => malas += 1,
        }
    }
    Ok((v, malas))
}
/// `escucha.historial` → `{pistas: [Pista], total?}` (sin repetir id; ≤ 200).
pub fn normalizar_historial_escucha(d: &Value) -> Result<Value, String> {
    let (v, _) = pistas(d)?;
    Ok(json!({"pistas": v, "total": d.get("total").and_then(Value::as_u64)}))
}
/// Pistas mal formadas de una respuesta de `escucha.historial` (para el registro de depuración).
pub fn descartadas_escucha(d: &Value) -> usize {
    pistas(d).map(|x| x.1).unwrap_or(0)
}
/// `escucha.analizar` / `escucha.abrir` → `{estado: ok|no_disponible|error, mensaje?, motivo?, datos?: {tarea_id, en_cola?}}`.
pub fn normalizar_resultado_escucha(d: &Value) -> Value {
    let e = d.get("estado").and_then(Value::as_str).filter(|e| ["ok", "no_disponible", "error"].contains(e)).unwrap_or("error");
    let dd = d.get("datos");
    let tarea = dd.and_then(|x| x.get("tarea_id")).and_then(Value::as_str).filter(|k| super::id_tarea_ok(k));
    let datos = if e == "ok" { tarea.map(|k| {
        let mut o = json!({"tarea_id": k});
        if let Some(c) = dd.and_then(|x| x.get("en_cola")).and_then(Value::as_bool) { o["en_cola"] = c.into(); }
        o
    }) } else { None };
    json!({"estado": e, "mensaje": opt_linea(d.get("mensaje"), MAX_MENSAJE), "motivo": motivo(d.get("motivo")), "datos": datos})
}
/// `escucha.olvidar` → `{olvidadas: n}`.
pub fn normalizar_olvidar_escucha(d: &Value) -> Value {
    json!({"olvidadas": d.get("olvidadas").or(d.get("borradas")).and_then(Value::as_u64).unwrap_or(0)})
}
/// Evento `escucha.sonando {pista}` → `{pista: Pista}`.
pub fn normalizar_sonando_escucha(d: &Value) -> Result<Value, String> {
    let p = d.get("pista").and_then(pista).ok_or("escucha.sonando sin pista válida")?;
    Ok(json!({"pista": p}))
}
/// Evento `escucha.tarjeta`.
pub fn normalizar_tarjeta_escucha(d: &Value) -> Result<Value, String> {
    let c = "escucha.tarjeta";
    if !d.is_object() { return Err(format!("{c}: no es un objeto")); }
    let id = d.get("tarjeta_id").and_then(Value::as_str).filter(|s| id_tarjeta_ok(s)).ok_or(format!("{c} tarjeta_id inválido"))?;
    let tipo = d.get("tipo").and_then(Value::as_str).filter(|t| TIPOS_TARJETA.contains(t)).ok_or(format!("{c} tipo inválido"))?;
    let titulo = opt_linea(d.get("titulo"), MAX_TITULO_TARJETA).ok_or(format!("{c} sin titulo"))?;
    let texto = match d.get("texto") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(t)) => super::recortar(&t.replace("\r\n", "\n").replace('\t', " "), MAX_TEXTO_TARJETA),
        Some(_) => return Err(format!("{c} texto no es texto")),
    };
    let pista_id = match d.get("pista_id") {
        None | Some(Value::Null) => None,
        Some(v) => Some(v.as_str().filter(|s| id_pista_ok(s)).ok_or(format!("{c} pista_id inválido"))?),
    };
    let hablada = match d.get("hablada") { None | Some(Value::Null) => false, Some(v) => v.as_bool().ok_or(format!("{c} hablada no es bool"))? };
    let mut recos: Vec<Value> = vec![];
    match d.get("recomendaciones") {
        None | Some(Value::Null) => {}
        Some(Value::Array(a)) => for r in a {
            let Some(t) = opt_linea(r.get("titulo"), MAX_TITULO_TARJETA) else { continue };
            if recos.len() >= MAX_RECOS { break; }
            recos.push(json!({"titulo": t, "motivo": opt_linea(r.get("motivo"), MAX_MOTIVO), "url": r.get("url").and_then(Value::as_str).filter(|u| url_ok(u))}));
        },
        Some(_) => return Err(format!("{c} recomendaciones no es una lista")),
    }
    let mut fuentes: Vec<Value> = vec![];
    for u in d.get("fuentes").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).filter(|u| url_ok(u)) {
        if fuentes.len() < MAX_FUENTES && !fuentes.iter().any(|f| f == u) { fuentes.push(u.into()); }
    }
    let escucha_id = d.get("escucha_id").and_then(Value::as_str).filter(|s| s.len() == 18 && s.starts_with("e-") && hex_min(&s[2..]));
    Ok(json!({"tarjeta_id": id, "ts": ts(d.get("ts")), "tipo": tipo, "titulo": titulo, "texto": texto, "pista_id": pista_id,
              "escucha_id": escucha_id, "recomendaciones": recos, "fuentes": fuentes, "hablada": hablada}))
}
/// Evento `escucha.olvidada {olvidadas, todo?}`.
pub fn validar_olvidada_escucha(d: &Value) -> Result<(), String> {
    let c = "escucha.olvidada";
    d.get("olvidadas").and_then(Value::as_u64).ok_or(format!("{c} sin olvidadas (entero)"))?;
    if let Some(x) = d.get("todo").filter(|v| !v.is_null()) { x.as_bool().ok_or(format!("{c} todo no es bool"))?; }
    Ok(())
}
/// Validación de los eventos `escucha.*` (para `validar`). Otros `escucha.*` futuros pasan sin efecto.
pub fn validar_evento_escucha(nombre: &str, d: &Value) -> Result<(), String> {
    normalizar_evento_escucha(nombre, d).map(|_| ())
}
/// Forma normalizada de un evento `escucha.*` para la webview (`parse_linea`): `Some(datos)` si se reescribe, `None` si pasa tal cual.
pub fn normalizar_evento_escucha(nombre: &str, d: &Value) -> Result<Option<Value>, String> {
    match nombre {
        "escucha.estado" => normalizar_estado_escucha(d).map(Some),
        "escucha.sonando" => normalizar_sonando_escucha(d).map(Some),
        "escucha.tarjeta" => normalizar_tarjeta_escucha(d).map(Some),
        "escucha.olvidada" => validar_olvidada_escucha(d).map(|_| None),
        _ => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{parse_linea, validar, cmd_hola};

    fn ev(n: &str, d: Value) -> String { json!({"v":1,"tipo":"evento","nombre":n,"seq":1,"datos":d}).to_string() }

    /// Fixtures REALES del backend v1.19: JARVIS_FIXTURES o los de wt-escucha / wt-app que traigan `evento.escucha.tarjeta`.
    fn dir() -> Option<std::path::PathBuf> {
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let cands: Vec<std::path::PathBuf> = match std::env::var("JARVIS_FIXTURES") {
            Ok(v) => vec![v.into()],
            Err(_) => ["../../../wt-escucha", "../../../wt-app"].iter().map(|r| base.join(r).join("jarvis/ipc/schema/fixtures/validos")).collect(),
        };
        cands.into_iter().find(|d| std::fs::read_dir(d).is_ok_and(|mut r| r.any(|e| e.is_ok_and(|e| e.file_name().to_string_lossy().contains("escucha.tarjeta")))))
    }
    fn leer(d: &std::path::Path, n: &str) -> Option<Value> {
        std::fs::read_to_string(d.join(n)).ok().map(|s| serde_json::from_str(&s).unwrap_or_else(|e| panic!("{n}: {e}")))
    }

    #[test]
    fn fixtures_reales_v119() {
        let Some(d) = dir() else {
            assert!(std::env::var("JARVIS_FIXTURES_OBLIGATORIOS").is_err(), "no hay fixtures v1.19 (define JARVIS_FIXTURES)");
            eprintln!("AVISO: sin fixtures reales de v1.19 — prueba omitida");
            return;
        };
        // lo que sale: los cmd reales pasan nuestro filtro sin perder nada
        for n in ["cmd.escucha.continua.json", "cmd.escucha.historial.json", "cmd.escucha.analizar.json", "cmd.escucha.abrir.json",
                  "cmd.escucha.olvidar.json", "cmd.escucha.estado.json"] {
            let Some(c) = leer(&d, n) else { eprintln!("AVISO: falta {n}"); continue };
            let f = match c["nombre"].as_str().unwrap() {
                "escucha.continua" => validar_continua_escucha(&c["datos"]).unwrap(),
                "escucha.historial" => validar_historial_escucha(&c["datos"]).unwrap(),
                "escucha.analizar" => validar_analizar_escucha(&c["datos"]).unwrap(),
                "escucha.abrir" => validar_abrir_escucha(&c["datos"]).unwrap(),
                "escucha.olvidar" => validar_olvidar_escucha(&c["datos"]).unwrap(),
                _ => json!({}),
            };
            for (k, v) in c["datos"].as_object().unwrap() { assert_eq!(f[k].as_f64().map(|x| json!(x)).unwrap_or(f[k].clone()), v.as_f64().map(|x| json!(x)).unwrap_or(v.clone()), "{n}: {k}"); }
        }
        // lo que entra: respuestas y eventos reales pasan
        for n in ["resp.escucha.estado.json", "resp.escucha.continua.json"] {
            if let Some(r) = leer(&d, n) { normalizar_estado_escucha(&r["datos"]).unwrap_or_else(|e| panic!("{n}: {e}")); }
        }
        if let Some(r) = leer(&d, "resp.escucha.historial.json") {
            let h = normalizar_historial_escucha(&r["datos"]).unwrap();
            assert_eq!(descartadas_escucha(&r["datos"]), 0, "ninguna pista real se descarta");
            assert!(h["pistas"].as_array().unwrap().iter().all(|p| id_pista_ok(p["pista_id"].as_str().unwrap())));
        }
        for n in ["resp.escucha.analizar.json", "resp.escucha.abrir.json"] {
            if let Some(r) = leer(&d, n) { assert_ne!(normalizar_resultado_escucha(&r["datos"])["estado"], "error", "{n}"); }
        }
        if let Some(r) = leer(&d, "resp.escucha.olvidar.json") { assert!(normalizar_olvidar_escucha(&r["datos"])["olvidadas"].is_u64()); }
        for n in ["evento.escucha.estado.json", "evento.escucha.sonando.json", "evento.escucha.tarjeta.json", "evento.escucha.olvidada.json",
                  "evento.tarea.inicio.escucha.json", "evento.tarea.progreso.escucha.json", "evento.tarea.fin.escucha.json"] {
            let Some(e) = leer(&d, n) else { eprintln!("AVISO: falta {n}"); continue };
            let s = parse_linea(&e.to_string()).unwrap_or_else(|x| panic!("{n}: {x}"));
            validar(&s).unwrap();
        }
        // inválidos del backend: el puente también los rechaza…
        let inv = d.join("../invalidos");
        for (n, f) in [("escucha_continua_sin_activa.json", "continua"), ("escucha_analizar_segundos_200.json", "analizar"),
                       ("escucha_analizar_segundos_4.json", "analizar"), ("escucha_analizar_pedido_largo.json", "analizar"),
                       ("escucha_abrir_pista_id_mal.json", "abrir"), ("escucha_historial_limite_cero.json", "historial"),
                       ("escucha_historial_limite_enorme.json", "historial"), ("escucha_historial_tipo_desconocido.json", "historial"),
                       ("escucha_olvidar_dos_claves.json", "olvidar"), ("escucha_olvidar_rango_y_pista.json", "olvidar"),
                       ("escucha_olvidar_solo_desde.json", "olvidar"), ("escucha_olvidar_todo_false.json", "olvidar"), ("escucha_olvidar_vacio.json", "olvidar"),
                       ("escucha_estado_apagada_con_continua.json", "estado"), ("escucha_estado_desconocido.json", "evento"),
                       ("escucha_sonando_sin_pista.json", "evento"), ("escucha_tarjeta_id_mal.json", "evento"), ("escucha_tarjeta_tipo_desconocido.json", "evento")] {
            let Some(v) = leer(&inv, n) else { eprintln!("AVISO: falta {n}"); continue };
            let malo = match f {
                "continua" => validar_continua_escucha(&v["datos"]).is_err(), "analizar" => validar_analizar_escucha(&v["datos"]).is_err(),
                "abrir" => validar_abrir_escucha(&v["datos"]).is_err(), "historial" => validar_historial_escucha(&v["datos"]).is_err(),
                "olvidar" => validar_olvidar_escucha(&v["datos"]).is_err(), "estado" => normalizar_estado_escucha(&v["datos"]).is_err(),
                _ => parse_linea(&v.to_string()).is_err(),
            };
            assert!(malo, "{n} debería rechazarse");
        }
        // …y los que el esquema rechaza por un campo de más o de menos el puente los RECORTA (validación ligera: la tarjeta se ve igual)
        let ok = |n: &str| leer(&inv, n).map(|v| parse_linea(&v.to_string()).unwrap_or_else(|e| panic!("{n}: {e}")).datos);
        if let Some(t) = ok("escucha_tarjeta_titulo_largo.json") { assert_eq!(t["titulo"].as_str().unwrap().chars().count(), MAX_TITULO_TARJETA); }
        if let Some(t) = ok("escucha_tarjeta_texto_largo.json") { assert_eq!(t["texto"].as_str().unwrap().chars().count(), MAX_TEXTO_TARJETA); }
        if let Some(t) = ok("escucha_tarjeta_siete_recomendaciones.json") { assert_eq!(t["recomendaciones"].as_array().unwrap().len(), MAX_RECOS); }
        if let Some(t) = ok("escucha_tarjeta_fuente_no_http.json") { assert!(t["fuentes"].as_array().unwrap().iter().all(|u| u.as_str().is_some_and(url_ok))); }
        if let Some(t) = ok("escucha_tarjeta_sin_hablada.json") { assert_eq!(t["hablada"], false); }
        if let Some(p) = ok("escucha_sonando_url_file.json") { assert_eq!(p["pista"]["url"], Value::Null); }
        if let Some(p) = ok("escucha_sonando_fuente_desconocida.json") { assert_eq!(p["pista"]["fuente"], Value::Null); }
        // las formas reales que la app usa
        let e = normalizar_estado_escucha(&leer(&d, "evento.escucha.estado.json").unwrap()["datos"]).unwrap();
        assert_eq!((e["estado"].as_str(), e["continua"].as_bool(), e["sonando"]["titulo"].as_str(), e["pistas_hoy"].as_u64()),
                   (Some("pausada_reunion"), Some(true), Some("Not Afraid"), Some(14)));
        let e = normalizar_estado_escucha(&leer(&d, "evento.escucha.estado.tope.json").unwrap()["datos"]).unwrap();
        assert_eq!((e["motivo"].as_str(), e["mensaje"].as_str()), (Some("tope"), Some("La escucha continua se apagó sola tras 4 h.")));
        let e = normalizar_continua_escucha(&leer(&d, "resp.escucha.continua.no_disponible.json").unwrap()["datos"]).unwrap();
        assert_eq!((e["continua"].as_bool(), e["motivo"].as_str()), (Some(false), Some("no_disponible")));
        let r = normalizar_resultado_escucha(&leer(&d, "resp.escucha.analizar.json").unwrap()["datos"]);
        assert_eq!(r["datos"]["tarea_id"], "k-5e1c0a9b2f");
        let r = normalizar_resultado_escucha(&leer(&d, "resp.escucha.analizar.no_disponible.json").unwrap()["datos"]);
        assert_eq!((r["estado"].as_str(), r["motivo"].as_str()), (Some("no_disponible"), Some("sin_monitor")));
        let t = parse_linea(&leer(&d, "evento.escucha.tarjeta.contenido.json").unwrap().to_string()).unwrap().datos;
        assert_eq!((t["escucha_id"].as_str(), t["recomendaciones"][0]["url"].as_str()), (Some("e-0d9c8b7a6f5e4d3c"), Some("https://alistair.cockburn.us/hexagonal-architecture/")));
        let l = crate::normalizar_listar_tareas(&leer(&d, "resp.tarea.listar.escucha.json").unwrap()["datos"]).unwrap();
        assert_eq!((l["en_curso"][0]["tipo"].as_str(), l["en_curso"][0]["etapa_n"].as_u64()), (Some("escucha"), Some(2)));
    }

    #[test]
    fn ids() {
        assert!(id_pista_ok("s-0123456789abcdef") && id_tarjeta_ok("t-0123456789"));
        for s in ["s-0123456789ABCDEF", "s-0123", "p-0123456789abcdef", "../s-0123456789ab", "s-0123456789abcdeg", ""] { assert!(!id_pista_ok(s), "{s}"); }
        for s in ["t-012345678", "t-0123456789a", "t-ABCDEF0123", "x-0123456789"] { assert!(!id_tarjeta_ok(s), "{s}"); }
    }

    #[test]
    fn lo_que_sale() {
        // continua
        assert_eq!(validar_continua_escucha(&json!({"activa":true,"x":1})).unwrap(), json!({"activa":true}));
        for d in [json!({}), json!({"activa":"si"}), json!({"activo":true})] { assert!(validar_continua_escucha(&d).is_err(), "{d}"); }
        // historial
        assert_eq!(validar_historial_escucha(&json!({})).unwrap(), json!({"limite": 50}));
        assert_eq!(validar_historial_escucha(&json!({"texto":"  eminem   ayer ","desde":1760400000,"hasta":1760486400,"tipo":"musica","limite":200,"otro":1})).unwrap(),
                   json!({"texto":"eminem ayer","desde":1760400000.0,"hasta":1760486400.0,"tipo":"musica","limite":200}));
        assert!(validar_historial_escucha(&json!({"texto":"x".repeat(500)})).is_ok(), "texto ≤ 500 (FTS)");
        for d in [json!({"limite":0}), json!({"limite":201}), json!({"desde":-1}), json!({"texto":"x".repeat(501)}), json!({"tipo":"podcast"}),
                  json!({"desde":20,"hasta":10}), json!({"texto":3})] { assert!(validar_historial_escucha(&d).is_err(), "{d}"); }
        // analizar
        assert_eq!(validar_analizar_escucha(&json!({})).unwrap(), json!({}));
        assert_eq!(validar_analizar_escucha(&json!({"segundos":20,"pedido":"  ¿de qué   hablan? "})).unwrap(), json!({"segundos":20,"pedido":"¿de qué hablan?"}));
        assert_eq!(validar_analizar_escucha(&json!({"segundos":5.0,"pedido":""})).unwrap(), json!({"segundos":5}), "entero aunque venga como 5.0; pedido vacío fuera");
        for d in [json!({"segundos":4}), json!({"segundos":121}), json!({"segundos":20.5}), json!({"segundos":"20"}), json!({"pedido":"x".repeat(501)}), json!({"pedido":7})] {
            assert!(validar_analizar_escucha(&d).is_err(), "{d}");
        }
        // abrir
        assert_eq!(validar_abrir_escucha(&json!({"pista_id":"s-0123456789abcdef","url":"https://x"})).unwrap(), json!({"pista_id":"s-0123456789abcdef"}));
        for d in [json!({}), json!({"pista_id":"../x"}), json!({"pista_id":"p-0123456789abcdef"})] { assert!(validar_abrir_escucha(&d).is_err(), "{d}"); }
        // olvidar: exactamente uno
        assert_eq!(validar_olvidar_escucha(&json!({"pista_id":"s-0123456789abcdef"})).unwrap(), json!({"pista_id":"s-0123456789abcdef"}));
        assert_eq!(validar_olvidar_escucha(&json!({"todo":true})).unwrap(), json!({"todo":true}));
        assert_eq!(validar_olvidar_escucha(&json!({"desde":1760400000,"hasta":1760486400.5})).unwrap(), json!({"desde":1760400000.0,"hasta":1760486400.5}));
        for d in [json!({}), json!({"todo":false}), json!({"todo":"si"}), json!({"pista_id":"s-0123456789abcdef","todo":true}), json!({"desde":1}),
                  json!({"hasta":1}), json!({"desde":5,"hasta":1}), json!({"desde":1,"hasta":5,"todo":true}), json!({"pista_id":"../x"}), json!({"desde":-1,"hasta":5})] {
            assert!(validar_olvidar_escucha(&d).is_err(), "{d}");
        }
    }

    fn son() -> Value {
        json!({"fuente":"chrome","app":"Google Chrome","reproductor":"chromium.instance44740","estado":"reproduciendo","titulo":"Eminem - Not Afraid (Official Video)",
               "artista":"EminemVEVO","album":null,"duracion_s":258.4,"posicion_s":31.0,"url":"https://www.youtube.com/watch?v=j5-yKhDd64s",
               "pestana":{"id":812,"cliente_id":"chrome:Default","perfil":"Default","titulo":"Eminem - Not Afraid - YouTube"},"tipo":"video","clave":"a1b2c3d4e5f6","audio":"NO"})
    }
    fn est() -> Value {
        json!({"continua":true,"estado":"escuchando","desde":1760450000.5,"historial":true,"songrec":false,"sonando":son(),"pistas_hoy":7})
    }
    fn pis() -> Value {
        json!({"pista_id":"s-0123456789abcdef","titulo":"Not Afraid","artista":"Eminem","album":"Recovery","app":"Spotify","tipo":"musica",
               "url":"https://open.spotify.com/track/5d4zl1SVfjPykq0yfsdil6","fuente":"mpris","inicio_ts":1760450000.0,"fin_ts":null,"escuchado_s":12.5,"duracion_s":248.0})
    }

    #[test]
    fn estado_y_sonando() {
        let e = normalizar_estado_escucha(&est()).unwrap();
        assert_eq!((e["continua"].as_bool(), e["estado"].as_str(), e["pistas_hoy"].as_u64(), e["songrec"].as_bool()), (Some(true), Some("escuchando"), Some(7), Some(false)));
        assert_eq!(e["desde"], 1760450000.5);
        let s = &e["sonando"];
        assert_eq!((s["app"].as_str(), s["tipo"].as_str(), s["estado"].as_str(), s["fuente"].as_str()), (Some("Google Chrome"), Some("video"), Some("reproduciendo"), Some("chrome")));
        assert_eq!(s["url"], "https://www.youtube.com/watch?v=j5-yKhDd64s");
        assert_eq!(s["pestana"]["id"], 812);
        assert!(s.get("audio").is_none(), "solo los campos del contrato");
        // apagada, sin sonando
        let e = normalizar_estado_escucha(&json!({"continua":false,"estado":"apagada","desde":null,"historial":true,"songrec":true,"sonando":null,"pistas_hoy":0})).unwrap();
        assert_eq!((e["estado"].as_str(), e["sonando"].clone(), e["desde"].clone()), (Some("apagada"), Value::Null, Value::Null));
        // sonando con valores raros: se limpian (URL peligrosa, tipo desconocido, pestaña de otro cliente, título largo con control)
        let mut x = son();
        x["url"] = json!("javascript:alert(1)"); x["tipo"] = json!("podcast"); x["estado"] = json!("raro"); x["fuente"] = json!("otra");
        x["pestana"] = json!({"id":"7","cliente_id":"gnome","titulo":"x"}); x["titulo"] = json!(format!("a\u{7}b   {}", "x".repeat(600)));
        let s = sonando(&x).unwrap();
        assert_eq!((s["url"].clone(), s["tipo"].as_str(), s["estado"].as_str(), s["fuente"].clone(), s["pestana"].clone()),
                   (Value::Null, Some("desconocido"), Some("desconocido"), Value::Null, Value::Null));
        assert!(s["titulo"].as_str().unwrap().starts_with("ab x") && s["titulo"].as_str().unwrap().chars().count() == MAX_TITULO);
        assert!(sonando(&json!("x")).is_none());
        // errores: sin continua, estado desconocido, tipos malos
        // motivo y mensaje (aditivos: «tope» de 4 h, «no_disponible») pasan recortados; un motivo que no es un slug, no
        let e = normalizar_estado_escucha(&json!({"continua":false,"estado":"apagada","motivo":"tope","mensaje":"  Se apagó   sola. "})).unwrap();
        assert_eq!((e["motivo"].as_str(), e["mensaje"].as_str(), e["historial"].as_bool(), e["pistas_hoy"].as_u64()), (Some("tope"), Some("Se apagó sola."), Some(false), Some(0)));
        assert_eq!(normalizar_estado_escucha(&json!({"continua":false,"estado":"apagada","motivo":"<b>"})).unwrap()["motivo"], Value::Null);
        assert_eq!(normalizar_estado_escucha(&json!({"continua":false,"estado":"apagada","motivo":"otro_motivo"})).unwrap()["motivo"], Value::Null, "solo no_disponible, tope o error");
        for d in [json!({"estado":"apagada"}), json!({"continua":true,"estado":"oyendo"}), json!({"continua":"si","estado":"apagada"}), json!([]),
                  json!({"continua":true,"estado":"apagada"}), json!({"continua":false,"estado":"escuchando"}), json!({"continua":false,"estado":"pausada_reunion"})] {
            assert!(normalizar_estado_escucha(&d).is_err(), "{d}");
        }
        // respuesta de escucha.continua: EstadoEscucha (también cuando no pudo: continua false + motivo) o, si no lo es, «no_disponible: …»
        assert_eq!(normalizar_continua_escucha(&est()).unwrap()["estado"], "escuchando");
        assert_eq!(normalizar_continua_escucha(&json!({"estado":"no_disponible","mensaje":"No encuentro pw-record: instala pipewire-utils"})).unwrap_err(),
                   "no_disponible: No encuentro pw-record: instala pipewire-utils");
        assert!(normalizar_continua_escucha(&json!({"x":1})).unwrap_err().starts_with("invalido:"));
    }

    #[test]
    fn pistas_e_historial() {
        let p = pista(&pis()).unwrap();
        assert_eq!((p["pista_id"].as_str(), p["artista"].as_str(), p["tipo"].as_str(), p["fin_ts"].clone()), (Some("s-0123456789abcdef"), Some("Eminem"), Some("musica"), Value::Null));
        assert_eq!(p["url"], "https://open.spotify.com/track/5d4zl1SVfjPykq0yfsdil6");
        for k in [json!({"pista_id":"../x","titulo":"x"}), json!({"titulo":"x"}), json!("s-0123456789abcdef")] { assert!(pista(&k).is_none(), "{k}"); }
        let mut x = pis(); x["url"] = json!("file:///etc/passwd"); x["tipo"] = json!(3); x["escuchado_s"] = json!(-4);
        let p = pista(&x).unwrap();
        assert_eq!((p["url"].clone(), p["tipo"].as_str(), p["escuchado_s"].clone()), (Value::Null, Some("desconocido"), Value::Null));
        let h = normalizar_historial_escucha(&json!({"pistas":[pis(), pis(), {"titulo":"sin id"}], "total": 9})).unwrap();
        assert_eq!((h["pistas"].as_array().unwrap().len(), h["total"].as_u64()), (1, Some(9)));
        assert_eq!(descartadas_escucha(&json!({"pistas":[pis(), {"titulo":"sin id"}]})), 1);
        assert!(normalizar_historial_escucha(&json!({})).is_err());
    }

    #[test]
    fn respuestas() {
        assert_eq!(normalizar_resultado_escucha(&json!({"estado":"ok","mensaje":"Escucho 20 s y te cuento.","datos":{"tarea_id":"k-0a1b2c3d"}})),
                   json!({"estado":"ok","mensaje":"Escucho 20 s y te cuento.","motivo":null,"datos":{"tarea_id":"k-0a1b2c3d"}}));
        assert_eq!(normalizar_resultado_escucha(&json!({"estado":"no_disponible","mensaje":"Sin pw-record","motivo":"sin_monitor"})),
                   json!({"estado":"no_disponible","mensaje":"Sin pw-record","motivo":"sin_monitor","datos":null}));
        assert_eq!(normalizar_resultado_escucha(&json!({"estado":"raro","datos":{"tarea_id":"../k"}})), json!({"estado":"error","mensaje":null,"motivo":null,"datos":null}));
        assert_eq!(normalizar_resultado_escucha(&json!({"estado":"ok","mensaje":"En cola.","datos":{"tarea_id":"k-1","en_cola":true,"x":1}}))["datos"], json!({"tarea_id":"k-1","en_cola":true}));
        assert_eq!(normalizar_olvidar_escucha(&json!({"olvidadas":3})), json!({"olvidadas":3}));
        assert_eq!(normalizar_olvidar_escucha(&json!({})), json!({"olvidadas":0}));
    }

    fn tar() -> Value {
        json!({"tarjeta_id":"t-0123456789","ts":1760450100.0,"tipo":"recomendacion","titulo":"Si te gusta Not Afraid…","texto":"Tres temas parecidos.\n\nSegún lo que sueles escuchar.",
               "pista_id":"s-0123456789abcdef","escucha_id":"e-0d9c8b7a6f5e4d3c","hablada":true,
               "recomendaciones":[{"titulo":"Lose Yourself","motivo":"Mismo artista","url":"https://open.spotify.com/track/1"},
                                  {"titulo":"Till I Collapse","motivo":"Misma energía","url":"javascript:alert(1)"},
                                  {"motivo":"sin título"}],
               "fuentes":["https://es.wikipedia.org/wiki/Not_Afraid","ftp://x","https://genius.com/x"]})
    }

    #[test]
    fn tarjetas() {
        let t = normalizar_tarjeta_escucha(&tar()).unwrap();
        assert_eq!((t["tarjeta_id"].as_str(), t["tipo"].as_str(), t["hablada"].as_bool(), t["pista_id"].as_str()), (Some("t-0123456789"), Some("recomendacion"), Some(true), Some("s-0123456789abcdef")));
        let r = t["recomendaciones"].as_array().unwrap();
        assert_eq!(r.len(), 2, "sin título no pasa");
        assert_eq!((r[0]["url"].as_str(), r[1]["url"].clone()), (Some("https://open.spotify.com/track/1"), Value::Null));
        assert_eq!(t["fuentes"], json!(["https://es.wikipedia.org/wiki/Not_Afraid", "https://genius.com/x"]));
        assert!(t["texto"].as_str().unwrap().contains("\n\n"), "el texto conserva los párrafos");
        assert_eq!(t["escucha_id"], "e-0d9c8b7a6f5e4d3c");
        let mut x = tar(); x["escucha_id"] = json!("../e");
        assert_eq!(normalizar_tarjeta_escucha(&x).unwrap()["escucha_id"], Value::Null, "un escucha_id mal formado no pasa (es aditivo)");
        // recortes: título ≤ 200, texto ≤ 2000, ≤ 6 recomendaciones y fuentes
        let mut x = tar();
        x["titulo"] = json!("T".repeat(400)); x["texto"] = json!("x".repeat(5000));
        x["recomendaciones"] = json!((0..10).map(|i| json!({"titulo":format!("r{i}"),"motivo":"m"})).collect::<Vec<_>>());
        x["fuentes"] = json!((0..10).map(|i| format!("https://a.com/{i}")).collect::<Vec<_>>());
        let t = normalizar_tarjeta_escucha(&x).unwrap();
        assert_eq!((t["titulo"].as_str().unwrap().chars().count(), t["texto"].as_str().unwrap().chars().count()), (MAX_TITULO_TARJETA, MAX_TEXTO_TARJETA));
        assert_eq!((t["recomendaciones"].as_array().unwrap().len(), t["fuentes"].as_array().unwrap().len()), (MAX_RECOS, MAX_FUENTES));
        // mínima: sin recomendaciones ni fuentes ni pista; hablada por defecto false
        let t = normalizar_tarjeta_escucha(&json!({"tarjeta_id":"t-00000000ff","ts":1760450100,"tipo":"cancion","titulo":"Not Afraid — Eminem","texto":""})).unwrap();
        assert_eq!((t["recomendaciones"].clone(), t["fuentes"].clone(), t["pista_id"].clone(), t["hablada"].as_bool()), (json!([]), json!([]), Value::Null, Some(false)));
        // errores: id, tipo, título vacío, pista_id mal, hablada no bool
        for (k, v) in [("tarjeta_id", json!("t-1")), ("tipo", json!("anuncio")), ("titulo", json!("   ")), ("pista_id", json!("../s")), ("hablada", json!("si")),
                       ("recomendaciones", json!("x"))] {
            let mut x = tar(); x[k] = v.clone();
            assert!(normalizar_tarjeta_escucha(&x).is_err(), "{k}={v}");
        }
    }

    #[test]
    fn eventos_en_el_puente() {
        // las formas normalizadas llegan a la webview (parse_linea)
        let s = parse_linea(&ev("escucha.estado", est())).unwrap();
        assert!(s.datos["sonando"].get("audio").is_none() && s.datos["estado"] == "escuchando");
        let s = parse_linea(&ev("escucha.sonando", json!({"pista": pis()}))).unwrap();
        assert_eq!(s.datos["pista"]["pista_id"], "s-0123456789abcdef");
        let s = parse_linea(&ev("escucha.tarjeta", tar())).unwrap();
        assert_eq!(s.datos["recomendaciones"].as_array().unwrap().len(), 2);
        assert!(parse_linea(&ev("escucha.olvidada", json!({"olvidadas":4,"todo":true}))).is_ok());
        // los malos se descartan
        for (n, d) in [("escucha.estado", json!({"estado":"apagada"})), ("escucha.sonando", json!({"pista":{"titulo":"x"}})), ("escucha.sonando", json!({})),
                       ("escucha.tarjeta", json!({"tarjeta_id":"x"})), ("escucha.olvidada", json!({})), ("escucha.olvidada", json!({"olvidadas":1,"todo":"si"}))] {
            assert!(parse_linea(&ev(n, d.clone())).is_err(), "{n} {d}");
        }
        // un escucha.* futuro no se rechaza; los comandos escucha.ptt / escucha.oneshot (resp) siguen igual
        assert!(parse_linea(&ev("escucha.otra", json!({"x":1}))).is_ok());
        assert!(parse_linea(&json!({"v":1,"tipo":"resp","nombre":"escucha.ptt","ref":"r1","datos":{"grabando":true}}).to_string()).is_ok());
        // tareas de análisis de lo que suena: tipo «escucha» y vía escucha_analizar con las etapas de v1.18 F
        let i = parse_linea(&ev("tarea.inicio", json!({"tarea_id":"k-0a1b2c3d","titulo":"Analizar lo que suena","tipo":"escucha","via":"escucha_analizar"}))).unwrap();
        assert_eq!(crate::TareaEv::desde(&i).map(|t| matches!(t, crate::TareaEv::Inicio(x) if x.tipo == "escucha" && x.via.as_deref() == Some("escucha_analizar"))), Some(true));
        assert!(parse_linea(&ev("tarea.progreso", json!({"tarea_id":"k-0a1b2c3d","fase":"etapa","etapa":"Reconociendo","etapa_n":2,"etapas":4,"progreso":0.4}))).is_ok());
        let l = crate::normalizar_listar_tareas(&json!({"en_curso":[{"tarea_id":"k-0a1b2c3d","titulo":"Analizar lo que suena","tipo":"escucha","via":"escucha_analizar",
            "estado":"ejecutando","etapa":"Escuchando","etapa_n":1,"etapas":4,"progreso":0.1}],"recientes":[]})).unwrap();
        assert_eq!((l["en_curso"][0]["tipo"].as_str(), l["en_curso"][0]["etapa"].as_str(), l["en_curso"][0]["via"].as_str()), (Some("escucha"), Some("Escuchando"), Some("escucha_analizar")));
        // hola se suscribe a escucha.*
        let h: Value = serde_json::from_str(&cmd_hola()).unwrap();
        assert!(h["datos"]["suscribir"].as_array().unwrap().iter().any(|x| x == "escucha.*"));
    }
}
