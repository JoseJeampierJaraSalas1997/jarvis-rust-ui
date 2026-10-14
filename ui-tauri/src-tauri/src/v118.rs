//! v1.18 — Jarvis conoce lo que navegas (contrato app-v1 §v1.18, parte E en la app y «Protocolo v1.18»).
//!
//! Aquí (sin Tauri, probado con `cargo test` sobre los fixtures reales del backend `wt-nav`):
//! - lo que sale: `navegacion.lista {texto?, desde?, hasta?, perfil?, dominio?, limite}`, `navegacion.olvidar {pagina_id | dominio |
//!   todo:true}` (exactamente uno), `navegacion.estado {}` y `navegacion.modo {perfil, modo, pausa_min?}`; además (sección F)
//!   `tarea.pausar|reanudar {tarea_id}`;
//! - lo que entra: las respuestas de esos comandos y los eventos `navegacion.nueva {pagina, actualizada}` y `navegacion.olvidada
//!   {olvidadas, pagina_ids?, dominio?, todo?}`. La página (`pagina_nav` del esquema) se normaliza a UNA forma para la webview:
//!   `{pagina_id, url?, titulo, dominio?, perfil?, nombre_perfil?, resumen?, temas[], primera_vez?, ultima_vez?, visitas, fragmento?,
//!   favicon?}` — nunca el texto completo, aunque llegue;
//! - la URL solo pasa si es http/https mostrable (`url_ok`); el favicon (aditivo: el esquema v1.18 no lo trae) solo si es https o
//!   `data:image/(png|x-icon|gif|jpeg|webp)` pequeño: nunca `javascript:`, `file:` ni SVG en línea;
//! - el nodo `pagina` del grafo (tipo nuevo en `TIPOS_NODO`); su `memoria.nodo` ya cabe en la forma de v1.15 (bloques `lista` «Temas» y
//!   «Visitas», acción `abrir` con la URL);
//! - el análisis en segundo plano (F) es una tarea v1.12 `tipo:"analisis"`: `tarea.progreso` con `etapa`, `etapa_n`, `etapas`,
//!   `progreso` (0–1) y `tarea.fin` con `artefacto_id` (el informe, un artefacto v1.9) e `informe_ruta`.
use super::v114::url_ok;
use serde_json::{json, Map, Value};

/// Modos de captura por perfil (extensión de Chrome).
pub const MODOS_NAV: &[&str] = &["automatico", "manual", "apagado"];
/// Máximo de páginas que pide la app y que deja pasar el puente.
pub const LIMITE_NAV: u64 = 200;
const MAX_TITULO: usize = 300;
const MAX_DOMINIO: usize = 253;
const MAX_PERFIL: usize = 120;
const MAX_RESUMEN: usize = 2000;
const MAX_TEMA: usize = 60;
const MAX_TEMAS: usize = 12;
const MAX_TEXTO_BUSCA: usize = 200;
const MAX_FAVICON: usize = 16 * 1024;
const MAX_PERFILES: usize = 20;
const MAX_VISITAS_TS: usize = 50;

fn linea(s: &str, max: usize) -> String {
    let t = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let t: String = t.chars().filter(|c| !c.is_control()).collect();
    if t.chars().count() <= max { t } else { let mut r: String = t.chars().take(max - 1).collect(); r = r.trim_end().into(); r.push('…'); r }
}
fn opt_linea(v: Option<&Value>, max: usize) -> Option<String> { v?.as_str().map(|s| linea(s, max)).filter(|s| !s.is_empty()) }

/// Id de página del esquema: `p-<16 hex>`.
pub fn id_pagina_ok(s: &str) -> bool {
    s.len() == 18 && s.starts_with("p-") && s[2..].chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
/// Dominio: nombre de host en minúsculas (letras, cifras, `-`, `.`; con `:puerto` opcional). `www.` se conserva tal cual.
pub fn dominio_ok(s: &str) -> bool {
    let h = s.split(':').next().unwrap_or("");
    !h.is_empty() && s.len() <= MAX_DOMINIO && !h.starts_with('.') && !h.ends_with('.') && !h.contains("..")
        && h.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
        && s.split(':').nth(1).is_none_or(|p| !p.is_empty() && p.len() <= 5 && p.chars().all(|c| c.is_ascii_digit()))
        && s.matches(':').count() <= 1
}
/// Host de una URL http/https (sin usuario ni puerto), en minúsculas.
pub fn dominio_de(url: &str) -> Option<String> {
    let r = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let host = r.split(['/', '?', '#']).next()?;
    let host = host.rsplit('@').next()?.split(':').next()?.to_ascii_lowercase();
    dominio_ok(&host).then_some(host)
}
/// Favicon mostrable: https (no http: la app no carga contenido mixto inseguro) o `data:image/…;base64,` de un formato de mapa de bits.
pub fn favicon_ok(f: &str) -> bool {
    if f.len() > MAX_FAVICON { return false; }
    if let Some(r) = f.strip_prefix("data:image/") {
        let (mime, resto) = r.split_once(';').unwrap_or(("", ""));
        return ["png", "x-icon", "vnd.microsoft.icon", "gif", "jpeg", "webp"].contains(&mime)
            && resto.strip_prefix("base64,").is_some_and(|b| !b.is_empty() && b.chars().all(|c| c.is_ascii_alphanumeric() || "+/=".contains(c)));
    }
    f.starts_with("https://") && url_ok(f)
}
/// Instante: segundos epoch (número ≥ 0) o milisegundos (se detectan por tamaño). Texto ISO → no (el backend manda números).
fn ts(v: Option<&Value>) -> Option<f64> {
    let x = v?.as_f64().filter(|x| x.is_finite() && *x > 0.0)?;
    Some(if x > 1e11 { x / 1000.0 } else { x })
}
fn temas(v: Option<&Value>) -> Vec<Value> {
    let mut out: Vec<Value> = vec![];
    for t in v.and_then(Value::as_array).into_iter().flatten() {
        // un tema puede venir como texto o como {nombre|tema|etiqueta}
        let s = t.as_str().or_else(|| t.get("nombre").or(t.get("tema")).or(t.get("etiqueta")).and_then(Value::as_str));
        let Some(s) = s.map(|s| linea(s, MAX_TEMA)).filter(|s| !s.is_empty()) else { continue };
        if !out.iter().any(|x| x.as_str().is_some_and(|y| y.eq_ignore_ascii_case(&s))) && out.len() < MAX_TEMAS { out.push(s.into()); }
    }
    out
}

/// Una página del backend → forma de la webview, o `None` si no tiene id o no se puede mostrar (sin título ni URL).
/// `visitas` admite la lista de instantes del contrato (`visitas:[ts]`) o un número; la última visita sale de `ultima_vez`
/// o, si falta, de la última de la lista.
pub fn pagina(x: &Value) -> Option<Value> {
    if !x.is_object() { return None; }
    let id = x.get("pagina_id").or(x.get("id")).and_then(Value::as_str).filter(|s| id_pagina_ok(s))?;
    let url = x.get("url").and_then(Value::as_str).filter(|u| url_ok(u));
    let dominio = x.get("dominio").and_then(Value::as_str).map(|s| s.trim().to_ascii_lowercase()).filter(|s| dominio_ok(s))
        .or_else(|| url.and_then(dominio_de));
    let titulo = opt_linea(x.get("titulo"), MAX_TITULO).or_else(|| dominio.clone()).or_else(|| url.map(|u| linea(u, MAX_TITULO)))?;
    let (n_visitas, lista_ts): (u64, Vec<f64>) = match x.get("visitas") {
        Some(Value::Array(a)) => { let v: Vec<f64> = a.iter().filter_map(|t| ts(Some(t))).collect(); (a.len() as u64, v) }
        Some(v) => (v.as_u64().unwrap_or(1), vec![]),
        None => (x.get("n_visitas").and_then(Value::as_u64).unwrap_or(1), vec![]),
    };
    let ultima = ts(x.get("ultima_vez")).or_else(|| ts(x.get("ts"))).or_else(|| lista_ts.iter().cloned().reduce(f64::max));
    let mut ult_visitas: Vec<f64> = lista_ts.clone();
    ult_visitas.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
    ult_visitas.truncate(MAX_VISITAS_TS);
    let favicon = x.get("favicon").or(x.get("favicon_url")).and_then(Value::as_str).filter(|f| favicon_ok(f));
    // `fragmento` (solo en búsquedas): la coincidencia entre [ ]; una línea ≤ 400
    let fragmento = x.get("fragmento").and_then(Value::as_str).map(|s| linea(s, 400)).filter(|s| !s.is_empty());
    Some(json!({
        "pagina_id": id, "url": url, "titulo": titulo, "dominio": dominio,
        "perfil": opt_linea(x.get("perfil"), MAX_PERFIL), "nombre_perfil": opt_linea(x.get("nombre_perfil"), MAX_PERFIL),
        "primera_vez": ts(x.get("primera_vez")), "fragmento": fragmento,
        "resumen": x.get("resumen").and_then(Value::as_str).map(|s| linea(s, MAX_RESUMEN)).filter(|s| !s.is_empty()),
        "temas": temas(x.get("temas")),
        "ultima_vez": ultima, "visitas": n_visitas.max(1), "ts_visitas": ult_visitas,
        "favicon": favicon,
    }))
}

// -------------------------------------------------------------------------------------------------------------------
// Lo que sale
// -------------------------------------------------------------------------------------------------------------------
/// `navegacion.lista`: solo `texto` (≤ 200, una línea), `desde`/`hasta` (epoch s ≥ 0), `perfil` (≤ 120), `dominio` y `limite`
/// (1..=200; por defecto 200).
pub fn validar_lista_nav(d: &Value) -> Result<Value, String> {
    let c = "navegacion.lista";
    let mut o = Map::new();
    if let Some(t) = d.get("texto").filter(|v| !v.is_null()) {
        let t = t.as_str().ok_or(format!("{c} texto no es texto"))?;
        let t = linea(t, MAX_TEXTO_BUSCA + 1);
        if t.chars().count() > MAX_TEXTO_BUSCA { return Err(format!("{c} texto de más de {MAX_TEXTO_BUSCA} caracteres")); }
        if !t.is_empty() { o.insert("texto".into(), t.into()); }
    }
    for k in ["desde", "hasta"] {
        if let Some(v) = d.get(k).filter(|v| !v.is_null()) {
            let x = v.as_f64().filter(|x| x.is_finite() && *x >= 0.0).ok_or(format!("{c} {k} no es un instante"))?;
            o.insert(k.into(), json!(x));
        }
    }
    if let Some(x) = d.get("dominio").filter(|v| !v.is_null()) {
        let x = x.as_str().map(|s| s.trim().to_ascii_lowercase()).filter(|s| dominio_ok(s)).ok_or(format!("{c} dominio inválido"))?;
        o.insert("dominio".into(), x.into());
    }
    if let Some(p) = d.get("perfil").filter(|v| !v.is_null()) {
        let p = p.as_str().map(|s| linea(s, MAX_PERFIL + 1)).ok_or(format!("{c} perfil no es texto"))?;
        if p.chars().count() > MAX_PERFIL { return Err(format!("{c} perfil demasiado largo")); }
        if !p.is_empty() { o.insert("perfil".into(), p.into()); }
    }
    let lim = match d.get("limite") { None | Some(Value::Null) => LIMITE_NAV, Some(v) => v.as_u64().filter(|n| (1..=LIMITE_NAV).contains(n)).ok_or(format!("{c} limite fuera de 1..{LIMITE_NAV}"))? };
    o.insert("limite".into(), lim.into());
    Ok(Value::Object(o))
}
/// `navegacion.olvidar`: EXACTAMENTE una de `{pagina_id}`, `{dominio}` o `{todo: true}`.
pub fn validar_olvidar_nav(d: &Value) -> Result<Value, String> {
    let c = "navegacion.olvidar";
    let id = d.get("pagina_id").filter(|v| !v.is_null());
    let dom = d.get("dominio").filter(|v| !v.is_null());
    let todo = d.get("todo").filter(|v| !v.is_null());
    match (id, dom, todo) {
        (Some(i), None, None) => { let i = i.as_str().filter(|s| id_pagina_ok(s)).ok_or(format!("{c} pagina_id inválido"))?; Ok(json!({"pagina_id": i})) }
        (None, Some(x), None) => {
            let x = x.as_str().map(|s| s.trim().to_ascii_lowercase()).filter(|s| dominio_ok(s)).ok_or(format!("{c} dominio inválido"))?;
            Ok(json!({"dominio": x}))
        }
        (None, None, Some(t)) => if t.as_bool() == Some(true) { Ok(json!({"todo": true})) } else { Err(format!("{c} todo debe ser true")) },
        _ => Err(format!("{c}: una sola de pagina_id, dominio o todo")),
    }
}
/// `navegacion.modo`: `{perfil, modo, pausa_min?}` con modo ∈ MODOS_NAV y pausa 0–1440 min.
pub fn validar_modo_nav(d: &Value) -> Result<Value, String> {
    let c = "navegacion.modo";
    let p = d.get("perfil").and_then(Value::as_str).map(|s| linea(s, MAX_PERFIL + 1)).filter(|s| !s.is_empty() && s.chars().count() <= MAX_PERFIL)
        .ok_or(format!("{c} sin perfil"))?;
    let m = d.get("modo").and_then(Value::as_str).filter(|m| MODOS_NAV.contains(m)).ok_or(format!("{c} modo inválido"))?;
    let mut o = json!({"perfil": p, "modo": m});
    if let Some(v) = d.get("pausa_min").filter(|v| !v.is_null()) {
        o["pausa_min"] = v.as_u64().filter(|n| *n <= 1440).ok_or(format!("{c} pausa_min fuera de 0..1440"))?.into();
    }
    Ok(o)
}
/// Respuesta de `navegacion.modo` (resultado de control) → `{estado: ok|no_disponible|error, mensaje?}`.
pub fn normalizar_modo_nav(d: &Value) -> Value {
    let e = d.get("estado").and_then(Value::as_str).filter(|e| ["ok", "no_disponible", "error"].contains(e)).unwrap_or("error");
    json!({"estado": e, "mensaje": opt_linea(d.get("mensaje"), 300)})
}

// -------------------------------------------------------------------------------------------------------------------
// Lo que entra
// -------------------------------------------------------------------------------------------------------------------
/// Páginas de una respuesta (`paginas` o `resultados`), sin repetir id y como mucho LIMITE_NAV. Devuelve (páginas, descartadas).
fn paginas(d: &Value) -> Result<(Vec<Value>, usize), String> {
    let a = d.get("paginas").or(d.get("resultados")).and_then(Value::as_array).ok_or("navegacion.lista sin paginas (lista)")?;
    let mut v: Vec<Value> = vec![];
    let mut malas = 0;
    for x in a {
        match pagina(x) {
            Some(p) if !v.iter().any(|q| q["pagina_id"] == p["pagina_id"]) && v.len() < LIMITE_NAV as usize => v.push(p),
            Some(_) => {}
            None => malas += 1,
        }
    }
    Ok((v, malas))
}
pub fn descartadas_nav(d: &Value) -> usize { paginas(d).map(|x| x.1).unwrap_or(0) }
/// `navegacion.lista` → `{paginas:[Pagina], total?}`.
pub fn normalizar_lista_nav(d: &Value) -> Result<Value, String> {
    let (v, _) = paginas(d)?;
    let total = d.get("total").and_then(Value::as_u64);
    Ok(json!({"paginas": v, "total": total}))
}
/// `navegacion.olvidar` → `{olvidadas: n}` (`olvidadas`, `borradas` o `n`; si falta, 0).
pub fn normalizar_olvidar_nav(d: &Value) -> Value {
    let n = d.get("olvidadas").or(d.get("borradas")).or(d.get("n")).and_then(Value::as_u64).unwrap_or(0);
    json!({"olvidadas": n})
}
fn modo(v: Option<&Value>) -> Option<&'static str> {
    let s = v?.as_str()?.trim().to_lowercase();
    let s = s.replace('á', "a");
    MODOS_NAV.iter().find(|m| **m == s).copied()
}
/// `navegacion.estado` → `{perfiles:[{perfil, nombre?, modo?, conectado, cliente_id?, pausa_hasta?, paginas?, hoy?}], paginas?, hoy?,
/// pendientes_resumen?, modo_editable}`. `modo` desconocido (`desconocido`: la extensión de ese perfil nunca habló) → null.
/// `modo_editable`: v1.18 tiene `navegacion.modo` (la extensión lo aplica si está conectada). Admite también `perfiles` como mapa.
pub fn normalizar_estado_nav(d: &Value) -> Result<Value, String> {
    if !d.is_object() { return Err("navegacion.estado: la respuesta no es un objeto".into()); }
    let mut perfiles: Vec<Value> = vec![];
    let mut uno = |id: &str, x: &Value| {
        let id = linea(id, MAX_PERFIL);
        if id.is_empty() || perfiles.len() >= MAX_PERFILES || perfiles.iter().any(|p| p["perfil"] == id) { return; }
        let (m, n, h, nom) = if x.is_string() { (modo(Some(x)), None, None, None) }
            else { (modo(x.get("modo")), x.get("paginas").and_then(Value::as_u64), x.get("hoy").and_then(Value::as_u64), opt_linea(x.get("nombre").or(x.get("correo")), MAX_PERFIL)) };
        let cid = x.get("cliente_id").and_then(Value::as_str).filter(|c| c.starts_with("chrome:") && c.len() <= 120 && !c.chars().any(char::is_control));
        perfiles.push(json!({"perfil": id, "nombre": nom, "modo": m, "paginas": n, "hoy": h,
                             "conectado": x.get("conectado").and_then(Value::as_bool).unwrap_or(false), "cliente_id": cid,
                             "pausa_hasta": ts(x.get("pausa_hasta"))}));
    };
    match d.get("perfiles") {
        Some(Value::Array(a)) => for x in a { if let Some(id) = x.get("perfil").or(x.get("id")).and_then(Value::as_str) { uno(id, x) } },
        Some(Value::Object(m)) => for (k, x) in m { uno(k, x) },
        _ => {}
    }
    // también vale `modos: {perfil: modo}` (el contrato dice «modo por perfil»)
    if let Some(Value::Object(m)) = d.get("modos") { for (k, x) in m { uno(k, x) } }
    let total = d.get("paginas").or(d.get("total")).and_then(Value::as_u64);
    let hoy = d.get("hoy").or(d.get("paginas_hoy")).and_then(Value::as_u64);
    Ok(json!({"perfiles": perfiles, "paginas": total, "hoy": hoy, "pendientes_resumen": d.get("pendientes_resumen").and_then(Value::as_u64),
              "modo_editable": d.get("modo_editable").and_then(Value::as_bool).unwrap_or(true)}))
}
/// Evento `navegacion.nueva {pagina}` → `{pagina: Pagina, actualizada}` (o error si la página no vale).
pub fn normalizar_nueva_nav(d: &Value) -> Result<Value, String> {
    let p = d.get("pagina").and_then(pagina).ok_or("navegacion.nueva sin pagina válida")?;
    Ok(json!({"pagina": p, "actualizada": d.get("actualizada").or(d.get("repetida")).and_then(Value::as_bool).unwrap_or(false)}))
}
/// Evento `navegacion.olvidada {olvidadas, pagina_ids?, dominio?, todo?}` (la app quita esas páginas de la lista).
pub fn validar_olvidada_nav(d: &Value) -> Result<(), String> {
    let c = "navegacion.olvidada";
    d.get("olvidadas").and_then(Value::as_u64).ok_or(format!("{c} sin olvidadas (entero)"))?;
    if let Some(a) = d.get("pagina_ids").filter(|v| !v.is_null()) {
        let a = a.as_array().ok_or(format!("{c} pagina_ids no es una lista"))?;
        if a.iter().any(|i| !i.as_str().is_some_and(id_pagina_ok)) { return Err(format!("{c} pagina_id inválido")); }
    }
    if let Some(x) = d.get("dominio").filter(|v| !v.is_null()) { if !x.as_str().is_some_and(dominio_ok) { return Err(format!("{c} dominio inválido")); } }
    if let Some(x) = d.get("todo").filter(|v| !v.is_null()) { x.as_bool().ok_or(format!("{c} todo no es bool"))?; }
    Ok(())
}
/// Validación de los eventos `navegacion.*` (para `validar`).
pub fn validar_evento_nav(nombre: &str, d: &Value) -> Result<(), String> {
    match nombre {
        "navegacion.nueva" => normalizar_nueva_nav(d).map(|_| ()),
        "navegacion.olvidada" => validar_olvidada_nav(d),
        _ => Ok(()),   // otros eventos navegacion.* futuros: sin efecto en la app
    }
}

// -------------------------------------------------------------------------------------------------------------------
// F. Análisis en segundo plano: campos de la tarea v1.12 `tipo:"analisis"`
// -------------------------------------------------------------------------------------------------------------------
/// Campos aditivos de `tarea.*` (los valida `validar`; la webview los lee del evento): `etapa` (≤ 120), `etapa_n` ≤ `etapas` ≤ 50,
/// `progreso` 0–1, `artefacto_id` (id de artefacto v1.9) e `informe_ruta` (texto ≤ 1000). Uno mal formado tumba el evento.
pub fn validar_tarea_v118(nombre: &str, d: &Value) -> Result<(), String> {
    let c = nombre;
    if let Some(e) = d.get("etapa").filter(|v| !v.is_null()) {
        let e = e.as_str().ok_or(format!("{c} etapa no es texto"))?;
        if e.chars().count() > 120 || e.chars().any(char::is_control) { return Err(format!("{c} etapa inválida")); }
    }
    let n = |k: &str| -> Result<Option<u64>, String> { match d.get(k) { None | Some(Value::Null) => Ok(None), Some(v) => v.as_u64().filter(|x| *x <= 50).map(Some).ok_or(format!("{c} {k} no es un entero 0–50")) } };
    let (en, es) = (n("etapa_n")?, n("etapas")?);
    if let (Some(a), Some(b)) = (en, es) { if a > b { return Err(format!("{c} etapa_n > etapas")); } }
    if let Some(p) = d.get("progreso").filter(|v| !v.is_null()) {
        p.as_f64().filter(|x| (0.0..=1.0).contains(x)).ok_or(format!("{c} progreso fuera de 0..1"))?;
    }
    if let Some(a) = d.get("artefacto_id").filter(|v| !v.is_null()) {
        if !a.as_str().is_some_and(super::id_artefacto) { return Err(format!("{c} artefacto_id inválido")); }
    }
    if let Some(r) = d.get("informe_ruta").filter(|v| !v.is_null()) {
        let r = r.as_str().ok_or(format!("{c} informe_ruta no es texto"))?;
        if r.chars().count() > 1000 || r.chars().any(char::is_control) { return Err(format!("{c} informe_ruta inválida")); }
    }
    Ok(())
}
/// En `tarea.listar`: copia los campos del análisis (si son válidos) al elemento normalizado.
pub fn poner_analisis(o: &mut Map<String, Value>, x: &Value) {
    if validar_tarea_v118("tarea.listar", x).is_err() { return; }
    for k in ["etapa", "etapa_n", "etapas", "progreso", "artefacto_id", "informe_ruta", "via"] {
        if let Some(v) = x.get(k).filter(|v| !v.is_null()) {
            if k == "via" && !v.as_str().is_some_and(|s| s.len() <= 40 && s.chars().all(|c| c.is_ascii_lowercase() || c == '_')) { continue; }
            o.insert(k.into(), v.clone());
        }
    }
}
/// `tarea.pausar` / `tarea.reanudar`: solo `{tarea_id}` (sale) y `{ok, tarea_id?, estado?}` (entra).
pub fn validar_pausar_tarea(d: &Value, c: &str) -> Result<Value, String> {
    // solo análisis: id del esquema `k-<hex>`
    let id = d.get("tarea_id").and_then(Value::as_str).map(str::trim)
        .filter(|s| super::id_tarea_ok(s) && s.len() > 2 && s.starts_with("k-") && s[2..].chars().all(|c| c.is_ascii_hexdigit()))
        .ok_or(format!("{c} tarea_id inválido"))?;
    Ok(json!({"tarea_id": id}))
}
pub fn normalizar_pausar_tarea(d: &Value) -> Value {
    json!({"ok": d.get("ok").and_then(Value::as_bool).unwrap_or(false),
           "estado": d.get("estado").and_then(Value::as_str).filter(|e| e.len() <= 20 && e.chars().all(|c| c.is_ascii_lowercase() || c == '_'))})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{parse_linea, validar, cmd_hola, Grafo, TIPOS_NODO};

    fn ev(n: &str, d: Value) -> String { json!({"v":1,"tipo":"evento","nombre":n,"seq":1,"datos":d}).to_string() }

    /// Fixtures REALES del backend v1.18: JARVIS_FIXTURES o los de wt-nav / wt-app que traigan `evento.navegacion.nueva`.
    fn dir() -> Option<std::path::PathBuf> {
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let cands: Vec<std::path::PathBuf> = match std::env::var("JARVIS_FIXTURES") {
            Ok(v) => vec![v.into()],
            Err(_) => ["../../../wt-nav", "../../../wt-app"].iter().map(|r| base.join(r).join("jarvis/ipc/schema/fixtures/validos")).collect(),
        };
        cands.into_iter().find(|d| std::fs::read_dir(d).is_ok_and(|mut r| r.any(|e| e.is_ok_and(|e| e.file_name().to_string_lossy().contains("navegacion.nueva")))))
    }

    fn leer(d: &std::path::Path, n: &str) -> Value { serde_json::from_str(&std::fs::read_to_string(d.join(n)).unwrap_or_else(|e| panic!("{n}: {e}"))).unwrap() }

    #[test]
    fn fixtures_reales_v118() {
        let Some(d) = dir() else {
            assert!(std::env::var("JARVIS_FIXTURES_OBLIGATORIOS").is_err(), "no hay fixtures v1.18 (define JARVIS_FIXTURES)");
            eprintln!("AVISO: sin fixtures reales de v1.18 — prueba omitida");
            return;
        };
        // lo que sale: los cmd reales pasan nuestro filtro sin perder nada
        for n in ["cmd.navegacion.lista.json", "cmd.navegacion.olvidar.json", "cmd.navegacion.modo.json", "cmd.navegacion.estado.json"] {
            let c = leer(&d, n);
            let f = match c["nombre"].as_str().unwrap() {
                "navegacion.lista" => validar_lista_nav(&c["datos"]).unwrap(),
                "navegacion.olvidar" => validar_olvidar_nav(&c["datos"]).unwrap(),
                "navegacion.modo" => validar_modo_nav(&c["datos"]).unwrap(),
                _ => json!({}),
            };
            for (k, v) in c["datos"].as_object().unwrap() { assert_eq!(&f[k], v, "{n}: {k}"); }
        }
        for n in ["cmd.tarea.pausar.json", "cmd.tarea.reanudar.json"] {
            let c = leer(&d, n);
            assert_eq!(validar_pausar_tarea(&c["datos"], "x").unwrap(), c["datos"], "{n}");
        }
        // lo que entra
        let r = normalizar_lista_nav(&leer(&d, "resp.navegacion.lista.json")["datos"]).unwrap();
        let p = &r["paginas"][0];
        assert_eq!((p["pagina_id"].as_str(), p["dominio"].as_str(), p["visitas"].as_u64(), r["total"].as_u64()),
                   (Some("p-0123456789abcdef"), Some("docs.python.org"), Some(2), Some(1)));
        assert_eq!((p["nombre_perfil"].as_str(), p["temas"].as_array().unwrap().len()), (Some("Jeampier"), 3));
        assert!(p["fragmento"].as_str().unwrap().contains("[transacción]") && p["ultima_vez"].as_f64() == Some(1760603600.0));
        let e = normalizar_estado_nav(&leer(&d, "resp.navegacion.estado.json")["datos"]).unwrap();
        assert_eq!((e["hoy"].as_u64(), e["paginas"].as_u64(), e["pendientes_resumen"].as_u64()), (Some(7), Some(41), Some(2)));
        assert_eq!((e["perfiles"][0]["modo"].as_str(), e["perfiles"][0]["conectado"].as_bool(), e["perfiles"][0]["nombre"].as_str()), (Some("automatico"), Some(true), Some("Jeampier")));
        assert_eq!((e["perfiles"][1]["modo"].clone(), e["perfiles"][1]["cliente_id"].clone()), (Value::Null, Value::Null), "desconocido → null");
        assert_eq!(normalizar_modo_nav(&leer(&d, "resp.navegacion.modo.json")["datos"]), json!({"estado":"ok","mensaje":null}));
        assert_eq!(normalizar_olvidar_nav(&leer(&d, "resp.navegacion.olvidar.json")["datos"]), json!({"olvidadas":3}));
        assert_eq!(normalizar_pausar_tarea(&leer(&d, "resp.tarea.pausar.json")["datos"]), json!({"ok":true,"estado":"pausada"}));
        // eventos: navegacion.* y la tarea de análisis pasan la validación general
        for n in ["evento.navegacion.nueva.json", "evento.navegacion.olvidada.json", "evento.tarea.inicio.analisis.json",
                  "evento.tarea.progreso.etapa.json", "evento.tarea.fin.analisis.json"] {
            let s = parse_linea(&leer(&d, n).to_string()).unwrap_or_else(|e| panic!("{n}: {e}"));
            validar(&s).unwrap();
        }
        let s = parse_linea(&leer(&d, "evento.navegacion.nueva.json").to_string()).unwrap();
        assert_eq!((s.datos["pagina"]["titulo"].as_str(), s.datos["actualizada"].as_bool()), (Some("sqlite3 — DB-API 2.0 interface"), Some(false)));
        let s = parse_linea(&leer(&d, "evento.tarea.progreso.etapa.json").to_string()).unwrap();
        assert_eq!((s.datos["etapa_n"].as_u64(), s.datos["etapas"].as_u64(), s.datos["progreso"].as_f64()), (Some(2), Some(4), Some(0.35)));
        let s = parse_linea(&leer(&d, "evento.tarea.fin.analisis.json").to_string()).unwrap();
        assert_eq!(s.datos["artefacto_id"], "a-20261014-analisis");
        // el detalle de una página en el núcleo: forma v1.15 (temas y visitas como listas, abrir = la URL)
        let n = crate::normalizar_nodo(&leer(&d, "resp.memoria.nodo.pagina.json")["datos"], "pagina:p-0123456789abcdef").unwrap();
        assert_eq!(n["tipo"], "pagina");
        assert_eq!(n["bloques"].as_array().unwrap().len(), 2);
        assert!(n["acciones"].as_array().unwrap().iter().any(|a| a["tipo"] == "abrir" && a["ruta"] == "https://docs.python.org/3/library/sqlite3.html"));
        // el nodo de una tarea de análisis con su informe (aditivo: el backend aún no tiene fixture)
        let mut t = leer(&d, "resp.memoria.nodo.tarea.json")["datos"].clone();
        t["artefacto_id"] = json!("a-20261014-analisis");
        assert_eq!(crate::normalizar_nodo(&t, "x").unwrap()["artefacto_id"], "a-20261014-analisis");
        t["artefacto_id"] = json!("../../x");
        assert!(crate::normalizar_nodo(&t, "x").unwrap().get("artefacto_id").is_none());
        // inválidos del backend: el puente también los rechaza
        let inv = d.join("../invalidos");
        for (n, f) in [("navegacion_lista_limite_enorme.json", "lista"), ("navegacion_modo_sin_perfil.json", "modo"),
                       ("navegacion_olvidar_dos_objetivos.json", "olvidar"), ("navegacion_olvidar_todo_false.json", "olvidar"),
                       ("navegacion_nueva_pagina_id_mal.json", "nueva"), ("tarea_pausar_id_mal.json", "pausar")] {
            if !inv.join(n).is_file() { continue; }
            let v = leer(&inv, n);
            let malo = match f {
                "lista" => validar_lista_nav(&v["datos"]).is_err(), "modo" => validar_modo_nav(&v["datos"]).is_err(),
                "olvidar" => validar_olvidar_nav(&v["datos"]).is_err(), "pausar" => validar_pausar_tarea(&v["datos"], "x").is_err(),
                _ => parse_linea(&v.to_string()).is_err(),
            };
            assert!(malo, "{n} debería rechazarse");
        }
    }

    fn pag() -> Value {
        json!({"pagina_id":"p-0123456789abcdef","url":"https://docs.rs/serde/latest/serde/","titulo":"serde - Rust","dominio":"docs.rs",
               "perfil":"Profile 2","visitas":[1760400000.0, 1760450000.5],"resumen":"Documentación de serde.","temas":["Rust","Serialización","rust"],
               "ultima_vez":1760450000.5,"texto":"NO DEBE PASAR"})
    }

    #[test]
    fn pagina_normalizada() {
        let p = pagina(&pag()).unwrap();
        assert_eq!(p["pagina_id"], "p-0123456789abcdef");
        assert_eq!(p["visitas"], 2);
        assert_eq!(p["temas"], json!(["Rust", "Serialización"]), "sin repetir (sin distinguir mayúsculas)");
        assert_eq!(p["ultima_vez"], 1760450000.5);
        assert!(p.get("texto").is_none(), "el texto completo nunca pasa");
        assert_eq!(p["favicon"], Value::Null);
        // sin dominio: sale de la URL; URL peligrosa: fuera
        let mut x = pag(); x.as_object_mut().unwrap().remove("dominio"); x["url"] = json!("https://User@Ejemplo.COM:8443/a?b");
        assert_eq!(pagina(&x).unwrap()["dominio"], "ejemplo.com");
        let mut x = pag(); x["url"] = json!("javascript:alert(1)"); x["dominio"] = json!("../x");
        let p = pagina(&x).unwrap(); assert_eq!((p["url"].clone(), p["dominio"].clone()), (Value::Null, Value::Null));
        // ids malos o sin nada que mostrar: fuera
        for k in [json!({"pagina_id":"../etc","titulo":"x"}), json!({"pagina_id":"123","titulo":"x"}), json!({"pagina_id":"p-0123456789ABCDEF","titulo":"x"}), json!({"titulo":"x"}), json!({"pagina_id":"p-0000000000000001"}), json!("p-0000000000000001")] { assert!(pagina(&k).is_none(), "{k}"); }
        // visitas como número y milisegundos
        let p = pagina(&json!({"pagina_id":"p-0000000000000001","titulo":"T","visitas":5,"ultima_vez":1760450000500u64})).unwrap();
        assert_eq!((p["visitas"].as_u64(), p["ultima_vez"].as_f64()), (Some(5), Some(1760450000.5)));
        // favicons
        assert!(favicon_ok("https://docs.rs/favicon.ico") && favicon_ok("data:image/png;base64,iVBORw0KGgo="));
        for f in ["http://x.com/f.ico", "data:image/svg+xml;base64,PHN2Zz4=", "javascript:1", "file:///etc/passwd", "data:image/png;base64,<x>"] { assert!(!favicon_ok(f), "{f}"); }
        assert!(!favicon_ok(&format!("data:image/png;base64,{}", "A".repeat(MAX_FAVICON))));
        // títulos largos y con control
        let p = pagina(&json!({"pagina_id":"p-0000000000000002","titulo":format!("a\u{7}b   {}", "x".repeat(400))})).unwrap();
        assert!(p["titulo"].as_str().unwrap().starts_with("ab x") && p["titulo"].as_str().unwrap().chars().count() == MAX_TITULO);
    }

    #[test]
    fn lo_que_sale() {
        assert_eq!(validar_lista_nav(&json!({})).unwrap(), json!({"limite": 200}));
        assert_eq!(validar_lista_nav(&json!({"texto":"  pagos   yape ","desde":1760400000,"perfil":"Profile 2","limite":50,"otro":1})).unwrap(),
                   json!({"texto":"pagos yape","desde":1760400000.0,"perfil":"Profile 2","limite":50}));
        for d in [json!({"limite":0}), json!({"limite":201}), json!({"desde":-1}), json!({"texto":"x".repeat(201)}), json!({"texto":3})] { assert!(validar_lista_nav(&d).is_err(), "{d}"); }
        assert_eq!(validar_olvidar_nav(&json!({"pagina_id":"p-0000000000000001"})).unwrap(), json!({"pagina_id":"p-0000000000000001"}));
        assert_eq!(validar_olvidar_nav(&json!({"dominio":"Docs.RS"})).unwrap(), json!({"dominio":"docs.rs"}));
        assert_eq!(validar_olvidar_nav(&json!({"todo":true})).unwrap(), json!({"todo":true}));
        for d in [json!({}), json!({"todo":false}), json!({"pagina_id":"p-0000000000000001","dominio":"x.com"}), json!({"dominio":"a/b"}), json!({"pagina_id":"../x"})] { assert!(validar_olvidar_nav(&d).is_err(), "{d}"); }
        assert_eq!(validar_modo_nav(&json!({"perfil":"Profile 2","modo":"manual","x":1})).unwrap(), json!({"perfil":"Profile 2","modo":"manual"}));
        assert!(validar_modo_nav(&json!({"perfil":"Profile 2","modo":"siempre"})).is_err() && validar_modo_nav(&json!({"modo":"manual"})).is_err());
    }

    #[test]
    fn lo_que_entra() {
        let r = normalizar_lista_nav(&json!({"paginas":[pag(), pag(), {"titulo":"sin id"}], "total": 7})).unwrap();
        assert_eq!((r["paginas"].as_array().unwrap().len(), r["total"].as_u64()), (1, Some(7)));
        assert_eq!(descartadas_nav(&json!({"paginas":[pag(), {"titulo":"sin id"}]})), 1);
        assert!(normalizar_lista_nav(&json!({})).is_err());
        assert_eq!(normalizar_olvidar_nav(&json!({"olvidadas": 3})), json!({"olvidadas": 3}));
        assert_eq!(normalizar_olvidar_nav(&json!({})), json!({"olvidadas": 0}));
        let e = normalizar_estado_nav(&json!({"perfiles":[{"perfil":"Profile 2","modo":"Automático","paginas":12,"cliente_id":"gnome"},{"perfil":"Default","modo":"raro"}],"paginas":12,"hoy":4})).unwrap();
        assert_eq!(e["perfiles"][0]["modo"], "automatico");
        assert_eq!(e["perfiles"][0]["cliente_id"], Value::Null, "solo chrome:*");
        assert_eq!(e["perfiles"][1]["modo"], Value::Null);
        assert_eq!((e["hoy"].as_u64(), e["modo_editable"].as_bool()), (Some(4), Some(true)));
        let e = normalizar_estado_nav(&json!({"modos":{"Profile 2":"manual"}})).unwrap();
        assert_eq!(e["perfiles"][0], json!({"perfil":"Profile 2","nombre":null,"modo":"manual","paginas":null,"hoy":null,"conectado":false,"cliente_id":null,"pausa_hasta":null}));
        assert_eq!(normalizar_modo_nav(&json!({"estado":"no_disponible","mensaje":"Chrome de ese perfil no está abierto"}))["estado"], "no_disponible");
        assert_eq!(normalizar_modo_nav(&json!({"estado":"raro"}))["estado"], "error");
        // navegacion.olvidada y campos del análisis
        assert!(parse_linea(&ev("navegacion.olvidada", json!({"olvidadas":1,"pagina_ids":["p-0000000000000001"]}))).is_ok());
        for d in [json!({}), json!({"olvidadas":1,"pagina_ids":["../x"]}), json!({"olvidadas":1,"dominio":"a b"}), json!({"olvidadas":1,"todo":"si"})] {
            assert!(parse_linea(&ev("navegacion.olvidada", d.clone())).is_err(), "{d}");
        }
        let base = json!({"tarea_id":"k-1","fase":"etapa","etapa":"Recorriendo","etapa_n":2,"etapas":4,"progreso":0.5});
        assert!(parse_linea(&ev("tarea.progreso", base.clone())).is_ok());
        for (k, v) in [("progreso", json!(1.5)), ("etapa_n", json!(5)), ("etapas", json!(-1)), ("etapa", json!("a\u{7}b"))] {
            let mut d = base.clone(); d[k] = v.clone(); assert!(parse_linea(&ev("tarea.progreso", d)).is_err(), "{k}={v}");
        }
        assert!(parse_linea(&ev("tarea.fin", json!({"tarea_id":"k-1","resultado":"ok","resumen":"x","artefacto_id":"../../etc"}))).is_err());
        let l = crate::normalizar_listar_tareas(&json!({"en_curso":[{"tarea_id":"k-1","titulo":"Analizar: x","tipo":"analisis","estado":"pausada","etapa":"Leyendo","etapa_n":1,"etapas":4}],
            "recientes":[{"tarea_id":"k-2","titulo":"Analizar: y","tipo":"analisis","estado":"ok","resumen":"z","artefacto_id":"a-1"}]})).unwrap();
        assert_eq!((l["en_curso"][0]["estado"].as_str(), l["en_curso"][0]["etapa_n"].as_u64()), (Some("pausada"), Some(1)));
        assert_eq!(l["recientes"][0]["artefacto_id"], "a-1");
        assert_eq!(validar_pausar_tarea(&json!({"tarea_id":"k-0a1b","x":1}), "tarea.pausar").unwrap(), json!({"tarea_id":"k-0a1b"}));
        assert!(validar_pausar_tarea(&json!({"tarea_id":"../k"}), "tarea.pausar").is_err());
        // el evento: la página pasa normalizada y sin texto completo; una mala tumba el evento
        let s = parse_linea(&ev("navegacion.nueva", json!({"pagina": pag()}))).unwrap();
        assert!(s.datos["pagina"].get("texto").is_none() && s.datos["pagina"]["visitas"] == 2);
        assert!(parse_linea(&ev("navegacion.nueva", json!({"pagina": {"titulo":"x"}}))).is_err());
        assert!(parse_linea(&ev("navegacion.otra", json!({}))).is_ok());
    }

    #[test]
    fn grafo_hola_y_nodo() {
        assert!(TIPOS_NODO.contains(&"pagina") && TIPOS_NODO.contains(&"tema"));
        let g = Grafo::desde(&json!({"nodos":[{"id":"yo","tipo":"yo","etiqueta":"Tú"},{"id":"pagina:p-1","tipo":"pagina","etiqueta":"serde - Rust"},
            {"id":"tema:rust","tipo":"tema","etiqueta":"Rust"}],"aristas":[{"de":"pagina:p-1","a":"tema:rust","tipo":"tema"}]})).unwrap();
        assert_eq!((g.nodos.len(), g.aristas.len()), (3, 1));
        let h: Value = serde_json::from_str(&cmd_hola()).unwrap();
        assert!(h["datos"]["suscribir"].as_array().unwrap().iter().any(|x| x == "navegacion.*"));
    }
}
