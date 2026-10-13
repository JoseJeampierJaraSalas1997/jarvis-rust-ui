//! v1.10 — Elegir las carpetas del estudio y flujos de trabajo (contrato app-v1 §v1.10 A y B).
//! Validación ligera de lo que entra (eventos y `resp`) y filtro de lo que sale hacia el backend (`enviar_cmd`).
use super::{d_opt_txt, d_txt, d_txt_lleno};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;

// ---------------------------------------------------------------------------------------------------------------
// A. Estudio por carpetas
// ---------------------------------------------------------------------------------------------------------------
/// Máximo de carpetas que la UI lista (el resto se descarta). Backend: `ESTUDIO_MAX_CARPETAS_LISTA` = 300 (esquema `maxItems: 300`).
pub const MAX_CARPETAS: usize = 300;
/// Motivos por los que una carpeta va sin marcar (`estudio.solicitud.carpetas[].motivo`, esquema v1.10 A).
pub const MOTIVOS_CARPETA: &[&str] = &["descargas", "worktrees", "respaldo", "temporal", "aplicaciones", "enorme"];
/// Máximo de nombres de proyecto por carpeta (contrato: ≤ 8).
pub const MAX_PROYECTOS_CARPETA: usize = 8;

/// Ruta de carpeta RELATIVA a `~` (`Documentos`, `Proyectos/pagos`; `.` = archivos sueltos de `~`): sin `/` inicial, `~`,
/// segmentos vacíos ni tramos ocultos (que empiecen por `.`, lo que incluye `..`), `\\` ni caracteres de control
/// (patrón del esquema: `^(\.|(?![/~])(?!.*(?:^|/)\.)[^\u0000\\\n]+)$`).
pub fn ruta_relativa_carpeta(r: &str) -> bool {
    if r == "." { return true; }
    !r.is_empty() && r.chars().count() <= 1024 && !r.starts_with('/') && !r.starts_with('~') && !r.ends_with('/') && !r.contains('\\')
        && !r.split('/').any(|x| x.is_empty() || x.starts_with('.')) && !r.chars().any(char::is_control)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CarpetaEstudio { pub ruta: String, pub n_archivos: u64, pub bytes: u64, pub n_proyectos: u64, pub proyectos: Vec<String>, pub seleccionada: bool,
                            /// solo los archivos sueltos de esa carpeta (sus subcarpetas son entradas propias)
                            #[serde(skip_serializing_if = "std::ops::Not::not")] pub solo_raiz: bool,
                            /// por qué va sin marcar (`MOTIVOS_CARPETA`; uno desconocido se descarta)
                            #[serde(skip_serializing_if = "Option::is_none")] pub motivo: Option<String> }
impl CarpetaEstudio {
    pub fn desde(d: &Value) -> Result<CarpetaEstudio, String> {
        let c = "estudio.solicitud.carpetas";
        let ruta = d_txt(d, "ruta", c)?.trim();
        if !ruta_relativa_carpeta(ruta) { return Err(format!("{c} ruta inválida (relativa a ~)")); }
        let u = |k: &str| d.get(k).and_then(|v| v.as_u64()).ok_or(format!("{c} sin {k} (entero >= 0)"));
        let proyectos: Vec<String> = match d.get("proyectos") {
            None | Some(Value::Null) => vec![],
            Some(v) => v.as_array().ok_or(format!("{c} proyectos no es una lista"))?.iter()
                .filter_map(|p| p.as_str().map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ")))
                .filter(|s| !s.is_empty() && s.chars().count() <= 120 && !s.chars().any(char::is_control))
                .take(MAX_PROYECTOS_CARPETA).collect(),
        };
        let n_proyectos = d.get("n_proyectos").and_then(|v| v.as_u64()).unwrap_or(proyectos.len() as u64).max(proyectos.len() as u64);
        let b = |k: &str| match d.get(k) { None | Some(Value::Null) => Ok(false), Some(v) => v.as_bool().ok_or(format!("{c} {k} no es bool")) };
        let motivo = d_opt_txt(d, "motivo", c)?.map(str::trim).filter(|m| MOTIVOS_CARPETA.contains(m)).map(String::from);
        Ok(CarpetaEstudio { ruta: ruta.into(), n_archivos: u("n_archivos")?, bytes: u("bytes")?, n_proyectos, proyectos, seleccionada: b("seleccionada")?,
                            solo_raiz: b("solo_raiz")?, motivo })
    }
}
/// `carpetas` de `estudio.solicitud`: lista (las entradas mal formadas o repetidas se descartan; ≤ 200). Ausente → `None`.
pub fn carpetas_estudio(d: &Value) -> Result<Option<Vec<CarpetaEstudio>>, String> {
    match d.get("carpetas") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(l)) => {
            let mut vistas = HashSet::new();
            Ok(Some(l.iter().filter_map(|x| CarpetaEstudio::desde(x).ok()).filter(|x| vistas.insert(x.ruta.clone())).take(MAX_CARPETAS).collect()))
        }
        Some(_) => Err("estudio.solicitud carpetas no es una lista".into()),
    }
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Exclusion { pub motivo: String, pub n: u64 }
/// `excluidas_resumen`: lista `[{motivo, n|conteo}]` o mapa `{motivo: n}` → lista normalizada (motivo id corto o texto ≤ 80).
/// Nunca lleva rutas: un motivo con `/` se descarta.
pub fn excluidas_resumen(d: &Value) -> Vec<Exclusion> {
    let ok = |m: &str| { let m = m.trim(); !m.is_empty() && m.chars().count() <= 80 && !m.contains('/') && !m.chars().any(char::is_control) };
    let mut v: Vec<Exclusion> = match d.get("excluidas_resumen") {
        Some(Value::Array(l)) => l.iter().filter_map(|x| {
            let m = x.get("motivo").and_then(|v| v.as_str())?;
            let n = ["n", "conteo", "cantidad", "n_archivos"].iter().find_map(|k| x.get(*k).and_then(|v| v.as_u64()))?;
            ok(m).then(|| Exclusion { motivo: m.trim().into(), n })
        }).collect(),
        Some(Value::Object(o)) => o.iter().filter_map(|(m, n)| Some(Exclusion { motivo: m.trim().into(), n: n.as_u64()? }).filter(|_| ok(m))).collect(),
        _ => vec![],
    };
    v.truncate(30);
    v
}
/// Datos de `estudio.responder`: `solicitud_id`, `nonce`, `aprobado` explícito y, al aprobar, `carpetas` (rutas relativas a `~`,
/// 1..200, sin repetir). Aprobar con la lista vacía es inválido (la UI no lo permite). Al cancelar no salen carpetas.
pub fn validar_responder_estudio(d: &Value) -> Result<Value, String> {
    let c = "estudio.responder";
    let id = d_txt_lleno(d, "solicitud_id", c, 200)?;
    let nonce = d_txt_lleno(d, "nonce", c, 512)?;
    let aprobado = d.get("aprobado").and_then(|v| v.as_bool()).ok_or(format!("{c} sin aprobado (bool)"))?;
    let mut out = json!({"solicitud_id": id, "nonce": nonce, "aprobado": aprobado});
    match d.get("carpetas") {
        None | Some(Value::Null) => {}
        _ if !aprobado => {}
        Some(Value::Array(l)) => {
            if l.is_empty() { return Err(format!("{c} sin ninguna carpeta elegida")); }
            if l.len() > MAX_CARPETAS { return Err(format!("{c} con más de {MAX_CARPETAS} carpetas")); }
            let mut vistas = HashSet::new();
            let v = l.iter().map(|x| x.as_str().map(str::trim).filter(|r| ruta_relativa_carpeta(r) && vistas.insert(r.to_string()))
                .map(String::from).ok_or(format!("{c} carpeta inválida o repetida"))).collect::<Result<Vec<_>, String>>()?;
            out["carpetas"] = json!(v);
        }
        Some(_) => return Err(format!("{c} carpetas no es una lista")),
    }
    Ok(out)
}

/// `resp` de `estudio.responder` → `{iniciado, eta_min?, n_archivos?, n_proyectos?, carpetas?}` (v1.10 A: ETA y conteos
/// recalculados para las carpetas elegidas; al rechazar, `{iniciado:false}`). Un backend v1.9 respondía `{}`: se deja así.
pub fn normalizar_resp_estudio(d: &Value) -> Result<Value, String> {
    let c = "estudio.responder";
    let o = match d { Value::Null => return Ok(json!({})), Value::Object(o) => o, _ => return Err(format!("{c} respuesta no es un objeto")) };
    let mut out = serde_json::Map::new();
    match o.get("iniciado") {
        None | Some(Value::Null) => {}
        Some(v) => { out.insert("iniciado".into(), json!(v.as_bool().ok_or(format!("{c} iniciado no es bool"))?)); }
    }
    if let Some(e) = o.get("eta_min").and_then(|v| v.as_f64()).filter(|x| x.is_finite() && *x >= 0.0) { out.insert("eta_min".into(), json!(e)); }
    for k in ["n_archivos", "n_proyectos"] { if let Some(n) = o.get(k).and_then(|v| v.as_u64()) { out.insert(k.into(), json!(n)); } }
    if let Some(l) = o.get("carpetas").and_then(|v| v.as_array()) {
        let mut vistas = HashSet::new();
        let v: Vec<&str> = l.iter().filter_map(|x| x.as_str()).filter(|r| ruta_relativa_carpeta(r) && vistas.insert(r.to_string())).take(MAX_CARPETAS).collect();
        out.insert("carpetas".into(), json!(v));
    }
    Ok(Value::Object(out))
}

// ---------------------------------------------------------------------------------------------------------------
// B. Flujos de trabajo (forma exacta: `jarvis/flujos.py` y `bus-v1.schema.json` §v1.10 B)
// ---------------------------------------------------------------------------------------------------------------
/// Acciones de un paso: una vía existente del router (lista blanca del contrato §v1.10 B).
pub const ACCIONES_FLUJO: &[&str] = &["buscar_web", "tarea_agente", "crear_artefacto", "delegar_desarrollo", "info_sistema", "cambiar_ajuste",
                                      "ver_pantalla", "recordar", "consultar_conocimiento", "reunion_iniciar", "conversar"];
pub const TIPOS_PARAMETRO: &[&str] = &["texto", "numero", "fecha", "opcion"];
pub const ESTADOS_PASO: &[&str] = &["pendiente", "en_curso", "esperando_confirmacion", "hecho", "error", "omitido"];
pub const RESULTADOS_FLUJO: &[&str] = &["ok", "parcial", "cancelado", "error"];
pub const MODOS_BORRADOR: &[&str] = &["crear", "editar"];
/// Qué espera una ejecución (`flujo.estado.en_curso.esperando` / `flujo.listar.en_curso.esperando`; `""` = nada).
pub const ESPERAS_FLUJO: &[&str] = &["", "parametro", "confirmar", "error", "solicitud", "elegir", "continuar"];
// Límites del backend (`flujos.py`: NOMBRE_MAX… y `config.FLUJO_MAX_*`), iguales a los del esquema `$defs/flujo`.
pub const MAX_PASOS: usize = 20;
pub const MAX_PARAMETROS: usize = 8;
pub const MAX_FRASES: usize = 8;
pub const MAX_FLUJOS: usize = 300;
pub const NOMBRE_MAX: usize = 80;
pub const DESCRIPCION_MAX: usize = 500;
pub const FRASE_MAX: usize = 120;
pub const PREGUNTA_MAX: usize = 300;
pub const TITULO_MAX: usize = 120;
pub const INSTRUCCION_MAX: usize = 2000;
pub const OPCION_MAX: usize = 80;
pub const OPCIONES_MIN: usize = 2;
pub const OPCIONES_MAX: usize = 4;
pub const DETALLE_MAX: usize = 200;
pub const RESUMEN_MAX: usize = 2000;

fn txt_limpio(s: &str) -> String { s.split_whitespace().collect::<Vec<_>>().join(" ") }
/// Texto multilínea (instrucciones, descripción): sin controles salvo `\n`/`\t`, recortado.
fn multilinea(d: &Value, k: &str, c: &str, min: usize, max: usize) -> Result<String, String> {
    let t = match d.get(k) { None | Some(Value::Null) if min == 0 => "", _ => d_txt(d, k, c)? }.trim();
    let n = t.chars().count();
    if n < min || n > max { return Err(format!("{c} {k} con {n} caracteres ({min}..{max})")); }
    if t.chars().any(|x| x.is_control() && x != '\n' && x != '\t') { return Err(format!("{c} {k} con caracteres de control")); }
    Ok(t.into())
}
fn recortar(s: &str, n: usize) -> String { if s.chars().count() <= n { s.into() } else { s.chars().take(n - 1).collect::<String>().trim_end().to_string() + "…" } }
fn ascii_patron(s: &str, primero: impl Fn(char) -> bool, resto: impl Fn(char) -> bool, max: usize) -> bool {
    let mut it = s.chars();
    it.next().is_some_and(&primero) && s.len() <= max && it.all(resto)
}
/// Nombre de parámetro (marcador `{nombre}`): `^[a-z_][a-z0-9_]{0,31}$`.
pub fn nombre_parametro(s: &str) -> bool {
    ascii_patron(s, |c| c.is_ascii_lowercase() || c == '_', |c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_', 32)
}
/// Id de paso: `^[a-z0-9][a-z0-9_-]{0,31}$`.
pub fn id_paso(s: &str) -> bool {
    ascii_patron(s, |c| c.is_ascii_lowercase() || c.is_ascii_digit(), |c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-', 32)
}
/// Id de flujo (slug del archivo `<flujo_id>.yaml`): `^[a-z0-9][a-z0-9-]{0,59}$`. Nada de rutas.
pub fn id_flujo(s: &str) -> bool {
    ascii_patron(s, |c| c.is_ascii_lowercase() || c.is_ascii_digit(), |c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-', 60)
}
/// `<prefijo>-<hex 6..32>`: ids de ejecución (`e-…`) y de solicitud de borrado (`s-…`).
fn id_hex(s: &str, prefijo: &str) -> bool {
    s.strip_prefix(prefijo).and_then(|x| x.strip_prefix('-')).is_some_and(|h| (6..=32).contains(&h.len()) && h.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c)))
}
/// Id de ejecución: `^e-[0-9a-f]{6,32}$`.
pub fn id_ejecucion(s: &str) -> bool { id_hex(s, "e") }
/// Id de una solicitud de borrado: `^s-[0-9a-f]{6,32}$`.
pub fn id_solicitud(s: &str) -> bool { id_hex(s, "s") }

/// Marcadores `{…}` de una instrucción, como `flujos.marcadores`: `{{`/`}}` son llaves literales; `{x}` un marcador; una llave
/// suelta o vacía → error.
pub fn marcadores(t: &str) -> Result<Vec<String>, String> {
    let c: Vec<char> = t.chars().collect();
    let (mut out, mut i) = (vec![], 0);
    while i < c.len() {
        match c[i] {
            '{' if c.get(i + 1) == Some(&'{') => i += 2,
            '}' if c.get(i + 1) == Some(&'}') => i += 2,
            '{' => {
                let j = c[i + 1..].iter().position(|x| *x == '{' || *x == '}').map(|p| p + i + 1);
                match j {
                    Some(j) if c[j] == '}' => {
                        let m: String = c[i + 1..j].iter().collect::<String>().trim().to_string();
                        if m.is_empty() { return Err("llave vacía en una instrucción (usa {{ o }} para una llave)".into()); }
                        out.push(m);
                        i = j + 1;
                    }
                    _ => return Err("llave suelta en una instrucción (usa {{ o }} para una llave)".into()),
                }
            }
            '}' => return Err("llave suelta en una instrucción (usa {{ o }} para una llave)".into()),
            _ => i += 1,
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ParametroFlujo { pub nombre: String, pub pregunta: String, pub tipo: String,
                            #[serde(skip_serializing_if = "Vec::is_empty")] pub opciones: Vec<String> }
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PasoFlujo { pub id: String, pub titulo: String, pub accion: String, pub instruccion: String, pub confirmar: bool }
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Flujo { pub nombre: String, pub descripcion: String, pub frases: Vec<String>, pub parametros: Vec<ParametroFlujo>, pub pasos: Vec<PasoFlujo>,
                   #[serde(skip_serializing_if = "Value::is_null")] pub creado: Value,
                   #[serde(skip_serializing_if = "Value::is_null")] pub actualizado: Value }
fn lista<'a>(d: &'a Value, k: &str, c: &str) -> Result<&'a [Value], String> {
    match d.get(k) { None | Some(Value::Null) => Ok(&[]), Some(Value::Array(a)) => Ok(a), Some(_) => Err(format!("{c} {k} no es una lista")) }
}
/// Fecha de creación/actualización: ISO (`2026-10-13T10:00:00-05:00`, la del backend) o segundos UNIX; otra cosa → null.
fn marca_tiempo(d: &Value, k: &str) -> Value {
    match d.get(k) {
        Some(v @ Value::Number(n)) if n.as_f64().is_some_and(|x| x.is_finite() && x >= 0.0) => v.clone(),
        Some(Value::String(s)) if !s.trim().is_empty() && s.len() <= 40 && !s.chars().any(char::is_control) => json!(s.trim()),
        _ => Value::Null,
    }
}
/// Texto de una línea obligatorio (espacios colapsados, como `flujos._texto`) de 1..max caracteres.
fn linea(d: &Value, k: &str, c: &str, max: usize) -> Result<String, String> {
    let t = txt_limpio(d_txt(d, k, c)?);
    let n = t.chars().count();
    if n == 0 || n > max { return Err(format!("{c} {k} con {n} caracteres (1..{max})")); }
    Ok(t)
}
impl Flujo {
    /// Valida un flujo completo (borrador, `flujo.leer` y el editado que sale en `flujo.guardar`) con las reglas de
    /// `flujos.validar_flujo`: límites, lista blanca de acciones, ids, opciones 2..4 solo en `opcion` y plantillas (`{param}`
    /// declarado y `{resultado.<id>}` de un paso ANTERIOR). No detecta secretos (`parece_secreto`): eso lo hace el backend.
    pub fn desde(d: &Value) -> Result<Flujo, String> {
        let c = "flujo";
        if !d.is_object() { return Err(format!("{c} no es un objeto")); }
        let nombre = linea(d, "nombre", c, NOMBRE_MAX)?;
        let descripcion = multilinea(d, "descripcion", c, 0, DESCRIPCION_MAX)?;
        let fr = lista(d, "frases", c)?;
        if fr.len() > MAX_FRASES { return Err(format!("{c} con más de {MAX_FRASES} frases")); }
        let mut vistas = HashSet::new();
        let frases = fr.iter().map(|x| x.as_str().map(txt_limpio).filter(|s| !s.is_empty() && s.chars().count() <= FRASE_MAX)
            .ok_or(format!("{c} frase vacía, de más de {FRASE_MAX} caracteres o que no es texto"))).collect::<Result<Vec<_>, String>>()?
            .into_iter().filter(|s| vistas.insert(s.to_lowercase())).collect();
        let ps = lista(d, "parametros", c)?;
        if ps.len() > MAX_PARAMETROS { return Err(format!("{c} con más de {MAX_PARAMETROS} parámetros")); }
        let mut nombres = HashSet::new();
        let mut parametros = vec![];
        for p in ps {
            let cp = "flujo.parametros";
            let nombre = d_txt(p, "nombre", cp)?;
            if !nombre_parametro(nombre) || !nombres.insert(nombre.to_string()) { return Err(format!("{cp} nombre inválido o repetido")); }
            let pregunta = linea(p, "pregunta", cp, PREGUNTA_MAX)?;
            let tipo = d_opt_txt(p, "tipo", cp)?.unwrap_or("texto");
            if !TIPOS_PARAMETRO.contains(&tipo) { return Err(format!("{cp} tipo inválido {tipo}")); }
            let opciones = lista(p, "opciones", cp)?.iter().map(|o| o.as_str().map(txt_limpio).filter(|s| !s.is_empty() && s.chars().count() <= OPCION_MAX)
                .ok_or(format!("{cp} opción inválida"))).collect::<Result<Vec<_>, String>>()?;
            if tipo == "opcion" {
                let mut v = HashSet::new();
                if !(OPCIONES_MIN..=OPCIONES_MAX).contains(&opciones.len()) { return Err(format!("{cp} de tipo opcion con {} opciones ({OPCIONES_MIN}..{OPCIONES_MAX})", opciones.len())); }
                if !opciones.iter().all(|o| v.insert(o.to_lowercase())) { return Err(format!("{cp} opciones repetidas")); }
            } else if !opciones.is_empty() { return Err(format!("{cp} opciones solo para tipo opcion")); }
            parametros.push(ParametroFlujo { nombre: nombre.into(), pregunta, tipo: tipo.into(), opciones });
        }
        let pa = lista(d, "pasos", c)?;
        if pa.is_empty() || pa.len() > MAX_PASOS { return Err(format!("{c} con {} pasos (1..{MAX_PASOS})", pa.len())); }
        let mut previos: Vec<String> = vec![];
        let mut pasos = vec![];
        for p in pa {
            let cp = "flujo.pasos";
            let id = d_txt(p, "id", cp)?;
            if !id_paso(id) || previos.iter().any(|x| x == id) { return Err(format!("{cp} id inválido o repetido")); }
            let accion = d_txt(p, "accion", cp)?;
            if !ACCIONES_FLUJO.contains(&accion) { return Err(format!("{cp} acción no permitida {accion}")); }
            let confirmar = match p.get("confirmar") { None | Some(Value::Null) => false, Some(v) => v.as_bool().ok_or(format!("{cp} confirmar no es bool"))? };
            let instruccion = multilinea(p, "instruccion", cp, 1, INSTRUCCION_MAX)?;
            for m in marcadores(&instruccion).map_err(|e| format!("{cp} {e}"))? {
                match m.strip_prefix("resultado.") {
                    Some(r) if !previos.iter().any(|x| x == r) => return Err(format!("{cp} {{{m}}} no es un paso anterior")),
                    None if !nombres.contains(&m) => return Err(format!("{cp} {{{m}}} no es un parámetro declarado")),
                    _ => {}
                }
            }
            pasos.push(PasoFlujo { id: id.into(), titulo: linea(p, "titulo", cp, TITULO_MAX)?, accion: accion.into(), instruccion, confirmar });
            previos.push(id.into());
        }
        Ok(Flujo { nombre, descripcion, frases, parametros, pasos, creado: marca_tiempo(d, "creado"), actualizado: marca_tiempo(d, "actualizado") })
    }
}
fn d_con(d: &Value, k: &str, c: &str, ok: fn(&str) -> bool) -> Result<String, String> {
    let v = d_txt(d, k, c)?;
    if !ok(v) { return Err(format!("{c} {k} inválido")); }
    Ok(v.into())
}
fn d_caduca(d: &Value, c: &str) -> Result<f64, String> {
    d.get("caduca_ts").and_then(|v| v.as_f64()).filter(|x| *x > 0.0 && x.is_finite()).ok_or(format!("{c} sin caduca_ts (ts > 0)"))
}
/// Nonce de un solo uso (`secrets.token_urlsafe(24)`; esquema `minLength: 16`).
fn d_nonce(d: &Value, c: &str) -> Result<String, String> {
    let n = d_txt(d, "nonce", c)?;
    if n.chars().count() < 16 || n.len() > 512 || n.chars().any(|x| x.is_control() || x.is_whitespace()) { return Err(format!("{c} nonce inválido")); }
    Ok(n.into())
}
/// Opcional: si viene y vale, `Some`; si viene vacío o mal formado, `None` (campos aditivos).
fn opt_id(d: &Value, k: &str, ok: fn(&str) -> bool) -> Option<String> { d.get(k).and_then(|v| v.as_str()).filter(|s| ok(s)).map(String::from) }

/// `flujo.borrador {flujo_id, nonce, flujo, modo?, caduca_ts}`: Jarvis armó (o editó) un flujo; solo se guarda con
/// `flujo.guardar {flujo_id, nonce, aprobado, flujo?}` antes de `caduca_ts` (30 min).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BorradorFlujo { pub flujo_id: String, pub nonce: String, pub flujo: Flujo,
                           #[serde(skip_serializing_if = "Option::is_none")] pub modo: Option<String>, pub caduca_ts: f64 }
impl BorradorFlujo {
    pub fn desde(d: &Value) -> Result<BorradorFlujo, String> {
        let c = "flujo.borrador";
        let modo = d_opt_txt(d, "modo", c)?.filter(|m| MODOS_BORRADOR.contains(m)).map(String::from);
        Ok(BorradorFlujo { flujo_id: d_con(d, "flujo_id", c, id_flujo)?, nonce: d_nonce(d, c)?, flujo: Flujo::desde(d.get("flujo").unwrap_or(&Value::Null))?,
                           modo, caduca_ts: d_caduca(d, c)? })
    }
}
/// `flujo.borrar.solicitud {solicitud_id, nonce, flujo_id, nombre, caduca_ts}`: confirmar el borrado (10 min, un solo uso)
/// con `flujo.borrar {solicitud_id, nonce, aprobado}`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BorrarFlujoSolicitud { pub solicitud_id: String, pub nonce: String, pub flujo_id: String, pub nombre: String, pub caduca_ts: f64 }
impl BorrarFlujoSolicitud {
    pub fn desde(d: &Value) -> Result<BorrarFlujoSolicitud, String> {
        let c = "flujo.borrar.solicitud";
        Ok(BorrarFlujoSolicitud { solicitud_id: d_con(d, "solicitud_id", c, id_solicitud)?, nonce: d_nonce(d, c)?, flujo_id: d_con(d, "flujo_id", c, id_flujo)?,
                                  nombre: linea(d, "nombre", c, 200)?, caduca_ts: d_caduca(d, c)? })
    }
}
/// `flujo.progreso {ejecucion_id, flujo, paso_id, titulo, estado, detalle?, flujo_id?, indice?, total?}`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ProgresoFlujo { pub ejecucion_id: String, pub flujo: String, pub paso_id: String, pub titulo: String, pub estado: String,
                           #[serde(skip_serializing_if = "Option::is_none")] pub detalle: Option<String>,
                           #[serde(skip_serializing_if = "Option::is_none")] pub flujo_id: Option<String>,
                           #[serde(skip_serializing_if = "Option::is_none")] pub indice: Option<u64>,
                           #[serde(skip_serializing_if = "Option::is_none")] pub total: Option<u64> }
impl ProgresoFlujo {
    pub fn desde(d: &Value) -> Result<ProgresoFlujo, String> {
        let c = "flujo.progreso";
        let estado = d_txt(d, "estado", c)?;
        if !ESTADOS_PASO.contains(&estado) { return Err(format!("{c} estado inválido {estado}")); }
        let paso_id = d_txt(d, "paso_id", c)?;
        if !id_paso(paso_id) { return Err(format!("{c} paso_id inválido")); }
        let detalle = d_opt_txt(d, "detalle", c)?.map(txt_limpio).filter(|s| !s.is_empty()).map(|s| recortar(&s, DETALLE_MAX));
        let n = |k: &str| d.get(k).and_then(|v| v.as_u64()).filter(|x| *x >= 1);
        let (indice, total) = (n("indice"), n("total"));
        if let (Some(i), Some(t)) = (indice, total) { if i > t { return Err(format!("{c} indice > total")); } }
        Ok(ProgresoFlujo { ejecucion_id: d_con(d, "ejecucion_id", c, id_ejecucion)?, flujo: linea(d, "flujo", c, 200)?, paso_id: paso_id.into(),
                           titulo: linea(d, "titulo", c, 200)?, estado: estado.into(), detalle, flujo_id: opt_id(d, "flujo_id", id_flujo), indice, total })
    }
}
/// `flujo.fin {ejecucion_id, resultado, resumen, flujo?, flujo_id?, duracion_s?}`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FinFlujo { pub ejecucion_id: String, pub resultado: String, pub resumen: String,
                      #[serde(skip_serializing_if = "Option::is_none")] pub flujo: Option<String>,
                      #[serde(skip_serializing_if = "Option::is_none")] pub flujo_id: Option<String>,
                      #[serde(skip_serializing_if = "Option::is_none")] pub duracion_s: Option<f64> }
impl FinFlujo {
    pub fn desde(d: &Value) -> Result<FinFlujo, String> {
        let c = "flujo.fin";
        let resultado = d_txt(d, "resultado", c)?;
        if !RESULTADOS_FLUJO.contains(&resultado) { return Err(format!("{c} resultado inválido {resultado}")); }
        let resumen = d_txt(d, "resumen", c)?.trim();
        if resumen.chars().any(|x| x.is_control() && x != '\n' && x != '\t') { return Err(format!("{c} resumen con caracteres de control")); }
        Ok(FinFlujo { ejecucion_id: d_con(d, "ejecucion_id", c, id_ejecucion)?, resultado: resultado.into(), resumen: recortar(resumen, RESUMEN_MAX),
                      flujo: d_opt_txt(d, "flujo", c)?.map(txt_limpio).filter(|s| !s.is_empty()).map(|s| recortar(&s, 200)),
                      flujo_id: opt_id(d, "flujo_id", id_flujo), duracion_s: d.get("duracion_s").and_then(|v| v.as_f64()).filter(|x| x.is_finite() && *x >= 0.0) })
    }
}
/// Eventos `flujo.*`.
#[derive(Debug, Clone, PartialEq)]
pub enum FlujoEv { Borrador(BorradorFlujo), Progreso(ProgresoFlujo), Fin(FinFlujo), BorrarSolicitud(BorrarFlujoSolicitud) }
impl FlujoEv {
    pub fn validar(nombre: &str, d: &Value) -> Result<Option<FlujoEv>, String> {
        Ok(Some(match nombre {
            "flujo.borrador" => FlujoEv::Borrador(BorradorFlujo::desde(d)?),
            "flujo.progreso" => FlujoEv::Progreso(ProgresoFlujo::desde(d)?),
            "flujo.fin" => FlujoEv::Fin(FinFlujo::desde(d)?),
            "flujo.borrar.solicitud" => FlujoEv::BorrarSolicitud(BorrarFlujoSolicitud::desde(d)?),
            _ => return Ok(None),
        }))
    }
    pub fn desde(s: &super::Sobre) -> Option<FlujoEv> { if s.tipo != "evento" { return None; } FlujoEv::validar(&s.nombre, &s.datos).ok().flatten() }
}

/// Entrada de `flujo.listar`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ResumenFlujo { pub flujo_id: String, pub nombre: String, pub descripcion: String, pub n_pasos: u64, pub frases: Vec<String> }
impl ResumenFlujo {
    pub fn desde(d: &Value) -> Result<ResumenFlujo, String> {
        let c = "flujo.listar";
        let frases = lista(d, "frases", c)?.iter().filter_map(|x| x.as_str().map(txt_limpio)).filter(|s| !s.is_empty() && s.chars().count() <= 200)
            .take(MAX_FRASES).collect();
        let n_pasos = d.get("n_pasos").and_then(|v| v.as_u64()).filter(|n| *n >= 1).ok_or(format!("{c} sin n_pasos (entero >= 1)"))?;
        Ok(ResumenFlujo { flujo_id: d_con(d, "flujo_id", c, id_flujo)?, nombre: linea(d, "nombre", c, 200)?,
                          descripcion: multilinea(d, "descripcion", c, 0, 1000)?, n_pasos, frases })
    }
}
fn esperando(d: &Value) -> String { d.get("esperando").and_then(|v| v.as_str()).filter(|e| ESPERAS_FLUJO.contains(e)).unwrap_or("").into() }
/// `en_curso` de `flujo.listar`: `{ejecucion_id, flujo_id?, flujo, paso?, total?, esperando?}` (mal formado → se ignora).
fn en_curso_listar(d: &Value) -> Option<Value> {
    let c = "flujo.listar.en_curso";
    let eid = d_con(d, "ejecucion_id", c, id_ejecucion).ok()?;
    let n = |k: &str| d.get(k).and_then(|v| v.as_u64()).filter(|x| *x >= 1);
    let mut v = json!({"ejecucion_id": eid, "flujo": linea(d, "flujo", c, 200).ok()?, "esperando": esperando(d)});
    if let Some(f) = opt_id(d, "flujo_id", id_flujo) { v["flujo_id"] = json!(f); }
    if let Some(p) = n("paso") { v["paso"] = json!(p); }
    if let Some(t) = n("total") { v["total"] = json!(t); }
    Some(v)
}
/// `resp` de `flujo.listar` → `{"flujos":[…], "en_curso"?}` (entradas mal formadas o repetidas descartadas, ordenadas por nombre).
pub fn normalizar_flujos(d: &Value) -> Result<Value, String> {
    let l = d.get("flujos").and_then(|v| v.as_array()).ok_or("flujo.listar sin flujos (lista)")?;
    let mut vistos = HashSet::new();
    let mut v: Vec<ResumenFlujo> = l.iter().filter_map(|x| ResumenFlujo::desde(x).ok()).filter(|f| vistos.insert(f.flujo_id.clone())).collect();
    v.sort_by(|a, b| a.nombre.to_lowercase().cmp(&b.nombre.to_lowercase()));
    v.truncate(MAX_FLUJOS);
    let mut out = json!({"flujos": v});
    if let Some(e) = d.get("en_curso").and_then(en_curso_listar) { out["en_curso"] = e; }
    Ok(out)
}
/// `resp` de `flujo.leer` → `{flujo_id, flujo}` (acepta `{flujo_id, flujo}` o el flujo directamente).
pub fn normalizar_leer_flujo(d: &Value, flujo_id: &str) -> Result<Value, String> {
    let f = d.get("flujo").filter(|v| v.is_object()).unwrap_or(d);
    Ok(json!({"flujo_id": opt_id(d, "flujo_id", id_flujo).unwrap_or_else(|| flujo_id.into()), "flujo": Flujo::desde(f)?}))
}
/// `resp` de `flujo.guardar` → `{guardado, flujo_id}` (el `flujo_id` puede cambiar: un flujo nuevo cuyo slug ya existe).
pub fn normalizar_guardar_flujo(d: &Value, flujo_id: &str) -> Result<Value, String> {
    let c = "flujo.guardar";
    let g = d.get("guardado").and_then(|v| v.as_bool()).ok_or(format!("{c} sin guardado (bool)"))?;
    Ok(json!({"guardado": g, "flujo_id": opt_id(d, "flujo_id", id_flujo).unwrap_or_else(|| flujo_id.into())}))
}
/// `resp` de `flujo.borrar`: fase 1 `{solicitud_id, pendiente:true}` (llega `flujo.borrar.solicitud`) o fase 2 `{borrado, flujo_id}`.
pub fn normalizar_borrar_flujo(d: &Value) -> Result<Value, String> {
    let c = "flujo.borrar";
    if d.get("pendiente").is_some() || d.get("solicitud_id").is_some() {
        let p = d.get("pendiente").and_then(|v| v.as_bool()).ok_or(format!("{c} pendiente no es bool"))?;
        return Ok(json!({"solicitud_id": d_con(d, "solicitud_id", c, id_solicitud)?, "pendiente": p}));
    }
    let b = d.get("borrado").and_then(|v| v.as_bool()).ok_or(format!("{c} sin borrado (bool) ni solicitud_id"))?;
    Ok(json!({"borrado": b, "flujo_id": d_con(d, "flujo_id", c, id_flujo)?}))
}
/// `resp` de `flujo.ejecutar` → `{ejecucion_id}`.
pub fn normalizar_ejecutar_flujo(d: &Value) -> Result<Value, String> { Ok(json!({"ejecucion_id": d_con(d, "ejecucion_id", "flujo.ejecutar", id_ejecucion)?})) }
/// `resp` de `flujo.cancelar` → `{cancelado, ejecucion_id?}` (`cancelado:false` = no había esa ejecución en curso).
pub fn normalizar_cancelar_flujo(d: &Value) -> Result<Value, String> {
    let c = "flujo.cancelar";
    let mut v = json!({"cancelado": d.get("cancelado").and_then(|v| v.as_bool()).ok_or(format!("{c} sin cancelado (bool)"))?});
    if let Some(e) = opt_id(d, "ejecucion_id", id_ejecucion) { v["ejecucion_id"] = json!(e); }
    Ok(v)
}
/// `resp` de `flujo.estado` → `{en_curso: null}` o `{en_curso: {ejecucion_id, flujo, flujo_id?, pasos:[{paso_id, titulo, estado}],
/// paso_actual: id|null, esperando}}`: la app recupera la ejecución tras (re)conectar.
pub fn normalizar_estado_flujo(d: &Value) -> Result<Value, String> {
    let c = "flujo.estado";
    let e = match d.get("en_curso") { None | Some(Value::Null) => return Ok(json!({"en_curso": null})), Some(e) => e };
    let l = e.get("pasos").and_then(|v| v.as_array()).filter(|l| !l.is_empty() && l.len() <= MAX_PASOS).ok_or(format!("{c} sin pasos (1..{MAX_PASOS})"))?;
    let mut ids = HashSet::new();
    let pasos = l.iter().map(|p| {
        let id = d_con(p, "paso_id", c, id_paso)?;
        let est = d_txt(p, "estado", c)?;
        if !ESTADOS_PASO.contains(&est) { return Err(format!("{c} estado inválido {est}")); }
        if !ids.insert(id.clone()) { return Err(format!("{c} paso_id repetido")); }
        Ok(json!({"paso_id": id, "titulo": linea(p, "titulo", c, 200)?, "estado": est}))
    }).collect::<Result<Vec<_>, String>>()?;
    let actual = match e.get("paso_actual") {
        None | Some(Value::Null) => Value::Null,
        Some(v) => { let s = v.as_str().filter(|s| ids.contains(*s)).ok_or(format!("{c} paso_actual no es un paso de la lista"))?; json!(s) }
    };
    let mut v = json!({"ejecucion_id": d_con(e, "ejecucion_id", c, id_ejecucion)?, "flujo": linea(e, "flujo", c, 200)?, "pasos": pasos,
                       "paso_actual": actual, "esperando": esperando(e)});
    if let Some(f) = opt_id(e, "flujo_id", id_flujo) { v["flujo_id"] = json!(f); }
    Ok(json!({"en_curso": v}))
}

/// Datos de `flujo.leer` y `flujo.ejecutar`: solo `flujo_id`.
pub fn validar_id_flujo(d: &Value, c: &str) -> Result<Value, String> { Ok(json!({"flujo_id": d_con(d, "flujo_id", c, id_flujo)?})) }
/// Datos de `flujo.borrar`, en dos fases: `{flujo_id}` (pedir el borrado) o `{solicitud_id, nonce, aprobado}` (confirmarlo desde la
/// tarjeta: el `aprobado` siempre explícito). Nunca ambos.
pub fn validar_borrar_flujo(d: &Value) -> Result<Value, String> {
    let c = "flujo.borrar";
    match d.get("solicitud_id") {
        None | Some(Value::Null) => validar_id_flujo(d, c),
        Some(_) => {
            let aprobado = d.get("aprobado").and_then(|v| v.as_bool()).ok_or(format!("{c} sin aprobado (bool)"))?;
            Ok(json!({"solicitud_id": d_con(d, "solicitud_id", c, id_solicitud)?, "nonce": d_nonce(d, c)?, "aprobado": aprobado}))
        }
    }
}
/// Datos de `flujo.cancelar`: `ejecucion_id` (opcional en el contrato: sin él, la que esté en curso).
pub fn validar_cancelar_flujo(d: &Value) -> Result<Value, String> {
    match d.get("ejecucion_id") {
        None | Some(Value::Null) => Ok(json!({})),
        Some(_) => Ok(json!({"ejecucion_id": d_con(d, "ejecucion_id", "flujo.cancelar", id_ejecucion)?})),
    }
}
/// Datos de `flujo.guardar`: `flujo_id`, `nonce` del borrador (obligatorio), `aprobado` explícito y, solo al aprobar, el `flujo`
/// editado (validado y normalizado con las reglas del backend; sin `creado`/`actualizado`, que pone el backend).
pub fn validar_guardar_flujo(d: &Value) -> Result<Value, String> {
    let c = "flujo.guardar";
    let flujo_id = d_con(d, "flujo_id", c, id_flujo)?;
    let nonce = d_nonce(d, c)?;
    let aprobado = d.get("aprobado").and_then(|v| v.as_bool()).ok_or(format!("{c} sin aprobado (bool)"))?;
    let mut out = json!({"flujo_id": flujo_id, "nonce": nonce, "aprobado": aprobado});
    if aprobado {
        if let Some(f) = d.get("flujo").filter(|v| !v.is_null()) {
            let mut f = serde_json::to_value(Flujo::desde(f)?).map_err(|e| e.to_string())?;
            if let Some(o) = f.as_object_mut() { o.remove("creado"); o.remove("actualizado"); }
            out["flujo"] = f;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{parse_linea, Aviso, SesionF1, EstudioEv, SolicitudEstudio, cmd_hola, VIAS, TIPOS_ATENCION};

    fn ev(nombre: &str, datos: Value) -> String { json!({"v":1,"tipo":"evento","nombre":nombre,"seq":1,"datos":datos}).to_string() }
    fn carpetas() -> Value {
        json!([{"ruta":"Documentos","n_archivos":1240,"bytes":320000000u64,"n_proyectos":0,"proyectos":[],"seleccionada":true},
               {"ruta":"Proyectos/pagos","n_archivos":800,"bytes":12000000,"n_proyectos":3,"proyectos":["pagos","pagos-admin","sdk"],"seleccionada":true},
               {"ruta":"Descargas","n_archivos":5100,"bytes":2100000000u64,"n_proyectos":1,"proyectos":["demo"],"seleccionada":false}])
    }
    fn sol() -> Value {
        json!({"solicitud_id":"est-1","nonce":"n0","n_archivos":7140,"bytes":2432000000u64,"n_proyectos":4,"eta_min":42.5,"caduca_ts":1760380000.0,
               "carpetas": carpetas(), "excluidas_resumen":[{"motivo":"sensibles","n":14},{"motivo":"ocultas","n":3120}]})
    }
    fn flujo_ok() -> Value {
        json!({"nombre":"Cierre del día","descripcion":"Repaso y plan de mañana","frases":["cierre del día","cierra mi día"],
               "parametros":[{"nombre":"fecha","pregunta":"¿De qué día?","tipo":"fecha"},{"nombre":"tono","pregunta":"¿Qué tono?","tipo":"opcion","opciones":["breve","detallado"]}],
               "pasos":[{"id":"p1","titulo":"Revisar pendientes","accion":"consultar_conocimiento","instruccion":"Lista lo pendiente del {fecha}","confirmar":false},
                        {"id":"p2","titulo":"Informe","accion":"crear_artefacto","instruccion":"Documento {tono} con {resultado.p1}","confirmar":true}],
               "creado":1760380000.0})
    }

    #[test]
    fn estudio_carpetas() {
        let s = parse_linea(&ev("estudio.solicitud", sol())).unwrap();
        let Some(Aviso::Estudio(EstudioEv::Solicitud(x))) = SesionF1::default().procesar(&s).pop() else { panic!() };
        let c = x.carpetas.as_ref().unwrap();
        assert_eq!(c.len(), 3);
        assert_eq!((c[1].ruta.as_str(), c[1].n_proyectos, c[1].proyectos.len(), c[2].seleccionada), ("Proyectos/pagos", 3, 3, false));
        assert_eq!(x.excluidas_resumen, vec![Exclusion { motivo: "sensibles".into(), n: 14 }, Exclusion { motivo: "ocultas".into(), n: 3120 }]);
        // compatibilidad: sin carpetas (formato v1.9)
        let mut v19 = sol(); v19.as_object_mut().unwrap().remove("carpetas"); v19.as_object_mut().unwrap().remove("excluidas_resumen");
        let x = SolicitudEstudio::desde(&v19).unwrap();
        assert!(x.carpetas.is_none() && x.excluidas_resumen.is_empty());
        // entradas malas: se descartan (ruta absoluta, ~, .., repetida, sin n_archivos); la lista que no es lista invalida el evento
        let mut d = sol();
        d["carpetas"] = json!([{"ruta":"/etc","n_archivos":1,"bytes":1},{"ruta":"~/x","n_archivos":1,"bytes":1},{"ruta":"a/../b","n_archivos":1,"bytes":1},
                               {"ruta":"Documentos","bytes":1},{"ruta":"Música","n_archivos":2,"bytes":3},{"ruta":"Música","n_archivos":2,"bytes":3},
                               {"ruta":".","n_archivos":5,"bytes":9,"proyectos":["a","b","c","d","e","f","g","h","i","j"]}]);
        let x = SolicitudEstudio::desde(&d).unwrap();
        let c = x.carpetas.unwrap();
        assert_eq!(c.iter().map(|x| x.ruta.as_str()).collect::<Vec<_>>(), ["Música", "."]);
        assert_eq!((c[1].proyectos.len(), c[1].n_proyectos), (8, 8), "≤ 8 nombres; n_proyectos nunca menor que la lista");
        d["carpetas"] = json!("Documentos");
        assert!(parse_linea(&ev("estudio.solicitud", d)).is_err());
        // excluidas como mapa; motivos con ruta se descartan
        let mut d = sol(); d["excluidas_resumen"] = json!({"cachés": 40, "/home/x/.ssh": 2, "binarios": 7});
        let e = SolicitudEstudio::desde(&d).unwrap().excluidas_resumen;
        assert_eq!(e.len(), 2);
        assert!(e.iter().all(|x| !x.motivo.contains('/')));
    }

    #[test]
    fn estudio_responder_carpetas() {
        let ok = validar_responder_estudio(&json!({"solicitud_id":"est-1","nonce":"n","aprobado":true,"carpetas":["Documentos","Proyectos/pagos"],"extra":1})).unwrap();
        assert_eq!(ok, json!({"solicitud_id":"est-1","nonce":"n","aprobado":true,"carpetas":["Documentos","Proyectos/pagos"]}));
        // sin carpetas (formato v1.9): solo id/nonce/aprobado
        assert_eq!(validar_responder_estudio(&json!({"solicitud_id":"est-1","nonce":"n","aprobado":true})).unwrap(),
                   json!({"solicitud_id":"est-1","nonce":"n","aprobado":true}));
        // al cancelar no salen carpetas
        assert_eq!(validar_responder_estudio(&json!({"solicitud_id":"est-1","nonce":"n","aprobado":false,"carpetas":["Documentos"]})).unwrap(),
                   json!({"solicitud_id":"est-1","nonce":"n","aprobado":false}));
        for malo in [json!([]), json!(["/etc"]), json!(["~/Documentos"]), json!(["a/../b"]), json!(["Docs","Docs"]), json!("Documentos"), json!([3])] {
            assert!(validar_responder_estudio(&json!({"solicitud_id":"est-1","nonce":"n","aprobado":true,"carpetas":malo})).is_err(), "{malo}");
        }
        assert!(validar_responder_estudio(&json!({"solicitud_id":"est-1","nonce":"n"})).is_err());
    }

    const NONCE: &str = "q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6";
    fn borrador(f: Value) -> Value { json!({"flujo_id":"cierre-del-dia","nonce":NONCE,"flujo":f,"modo":"crear","caduca_ts":1760401800.2}) }

    #[test]
    fn flujos_eventos() {
        let s = parse_linea(&ev("flujo.borrador", borrador(flujo_ok()))).unwrap();
        let Some(Aviso::Flujo(FlujoEv::Borrador(b))) = SesionF1::default().procesar(&s).pop() else { panic!() };
        assert_eq!((b.flujo.pasos.len(), b.flujo.parametros[1].opciones.len(), b.flujo.pasos[1].confirmar), (2, 2, true));
        assert_eq!((b.nonce.as_str(), b.modo.as_deref(), b.caduca_ts), (NONCE, Some("crear"), 1760401800.2));
        // nonce y caduca_ts obligatorios (el backend exige el nonce en flujo.guardar)
        for k in ["nonce", "caduca_ts", "flujo_id"] {
            let mut d = borrador(flujo_ok()); d.as_object_mut().unwrap().remove(k);
            assert!(parse_linea(&ev("flujo.borrador", d)).is_err(), "sin {k}");
        }
        let mut d = borrador(flujo_ok()); d["nonce"] = json!("corto");
        assert!(parse_linea(&ev("flujo.borrador", d)).is_err());
        let malos = [("nombre", json!("")), ("nombre", json!("x".repeat(81))), ("pasos", json!([])), ("frases", json!("x")),
                     ("frases", json!((0..9).map(|i| format!("f{i}")).collect::<Vec<_>>())),
                     ("parametros", json!([{"nombre":"a b","pregunta":"?","tipo":"texto"}])),
                     ("parametros", json!([{"nombre":"Tema","pregunta":"?","tipo":"texto"}])),
                     ("parametros", json!([{"nombre":"x","pregunta":"?","tipo":"opcion"}])),
                     ("parametros", json!([{"nombre":"x","pregunta":"?","tipo":"opcion","opciones":["solo una"]}])),
                     ("parametros", json!([{"nombre":"x","pregunta":"?","tipo":"opcion","opciones":["a","b","c","d","e"]}])),
                     ("parametros", json!([{"nombre":"x","pregunta":"?","tipo":"texto","opciones":["a","b"]}])),
                     ("parametros", json!([{"nombre":"x","pregunta":"?","tipo":"color"}])),
                     ("pasos", json!([{"id":"p1","titulo":"t","accion":"rm_rf","instruccion":"x"}])),
                     ("pasos", json!([{"id":"p1","titulo":"t","accion":"eliminar_archivos","instruccion":"x"}])),
                     ("pasos", json!([{"id":"P1","titulo":"t","accion":"conversar","instruccion":"x"}])),
                     ("pasos", json!([{"id":"p1","titulo":"t","accion":"conversar","instruccion":""}])),
                     ("pasos", json!([{"id":"p1","titulo":"t","accion":"conversar","instruccion":"x".repeat(2001)}])),
                     ("pasos", json!([{"id":"p1","titulo":"t","accion":"conversar","instruccion":"x"},{"id":"p1","titulo":"u","accion":"conversar","instruccion":"y"}])),
                     ("pasos", json!((0..21).map(|i| json!({"id":format!("p{i}"),"titulo":"t","accion":"conversar","instruccion":"x"})).collect::<Vec<_>>()))];
        for (k, v) in malos {
            let mut f = flujo_ok(); f[k] = v.clone();
            assert!(parse_linea(&ev("flujo.borrador", borrador(f))).is_err(), "{k}={v}");
        }
        let mut d = borrador(flujo_ok()); d["flujo_id"] = json!("../x");
        assert!(parse_linea(&ev("flujo.borrador", d)).is_err());
        let p = json!({"ejecucion_id":"e-3fa2b1c4d5","flujo":"Cierre del día","flujo_id":"cierre","paso_id":"p1","titulo":"Revisar pendientes","estado":"en_curso",
                       "detalle":"Buscando…","indice":1,"total":3});
        let s = parse_linea(&ev("flujo.progreso", p.clone())).unwrap();
        assert!(matches!(FlujoEv::desde(&s), Some(FlujoEv::Progreso(ProgresoFlujo { ref estado, ref flujo_id, .. })) if estado == "en_curso" && flujo_id.as_deref() == Some("cierre")));
        for e in ESTADOS_PASO { let mut q = p.clone(); q["estado"] = json!(e); assert!(parse_linea(&ev("flujo.progreso", q)).is_ok(), "{e}"); }
        for (k, v) in [("estado", json!("corriendo")), ("ejecucion_id", json!("")), ("ejecucion_id", json!("fe-1")), ("paso_id", json!("p 1")),
                       ("titulo", json!("")), ("indice", json!(4))] {
            let mut q = p.clone(); q[k] = v; assert!(parse_linea(&ev("flujo.progreso", q)).is_err(), "{k}");
        }
        let mut q = p.clone(); q["detalle"] = json!("x".repeat(500));
        assert_eq!(ProgresoFlujo::desde(&q).unwrap().detalle.unwrap().chars().count(), DETALLE_MAX, "detalle ≤ 200");
        let s = parse_linea(&ev("flujo.fin", json!({"ejecucion_id":"e-3fa2b1c4d5","resultado":"parcial","resumen":"Hice 4 de 5 pasos.","flujo":"Cierre","duracion_s":4.5}))).unwrap();
        assert!(matches!(FlujoEv::desde(&s), Some(FlujoEv::Fin(FinFlujo { ref resultado, duracion_s: Some(_), .. })) if resultado == "parcial"));
        assert!(parse_linea(&ev("flujo.fin", json!({"ejecucion_id":"e-3fa2b1c4d5","resultado":"quizas","resumen":""}))).is_err());
        // solicitud de borrado
        let b = json!({"solicitud_id":"s-9a8b7c6d5e","nonce":NONCE,"flujo_id":"cierre-del-dia","nombre":"Cierre del día","caduca_ts":1760400600.2});
        let s = parse_linea(&ev("flujo.borrar.solicitud", b.clone())).unwrap();
        assert!(matches!(FlujoEv::desde(&s), Some(FlujoEv::BorrarSolicitud(BorrarFlujoSolicitud { ref nombre, .. })) if nombre == "Cierre del día"));
        for (k, v) in [("solicitud_id", json!("sol-1")), ("nonce", json!("x")), ("flujo_id", json!("a/b")), ("nombre", json!("")), ("caduca_ts", json!(0))] {
            let mut q = b.clone(); q[k] = v; assert!(parse_linea(&ev("flujo.borrar.solicitud", q)).is_err(), "{k}");
        }
        // suscripción, vías y atención
        assert!(cmd_hola().contains("\"flujo.*\""));
        for v in ["flujo_crear", "flujo_ejecutar", "flujo_listar", "flujo_editar"] { assert!(VIAS.contains(&v), "{v}"); }
        assert!(TIPOS_ATENCION.contains(&"flujo"));
        assert_eq!(crate::clase_atencion("flujo.borrar.solicitud"), "flujo");
    }

    #[test]
    fn plantillas_como_el_backend() {
        assert_eq!(marcadores("Busca {tema} y {resultado.p1}; {{literal}}").unwrap(), ["tema", "resultado.p1"]);
        for malo in ["{", "}", "a { b", "{}", "{ }", "x}y", "{a{b}"] { assert!(marcadores(malo).is_err(), "{malo}"); }
        let con = |instr: &str, i: usize| { let mut f = flujo_ok(); f["pasos"][i]["instruccion"] = json!(instr); Flujo::desde(&f) };
        assert!(con("Lista lo de {fecha} con {{llaves}}", 0).is_ok());
        assert!(con("Usa {desconocido}", 0).is_err(), "parámetro no declarado");
        assert!(con("Usa {resultado.p2}", 0).is_err(), "resultado de un paso posterior");
        assert!(con("Usa {resultado.p1}", 1).is_ok());
        assert!(con("Llave suelta {", 1).is_err());
    }

    #[test]
    fn flujos_comandos() {
        let l = normalizar_flujos(&json!({"flujos":[{"flujo_id":"zeta","nombre":"Zeta","descripcion":"","n_pasos":2,"frases":["z"]},
            {"flujo_id":"cierre","nombre":"Cierre del día","descripcion":"d","n_pasos":5,"frases":["cierre del día"]},
            {"flujo_id":"cierre","nombre":"Repetido","descripcion":"","n_pasos":1,"frases":[]},
            {"flujo_id":"malo","nombre":"","n_pasos":1}, {"flujo_id":"Mayus","nombre":"M","descripcion":"","n_pasos":1,"frases":[]}],
            "en_curso":{"ejecucion_id":"e-3fa2b1c4d5","flujo_id":"cierre","flujo":"Cierre del día","paso":2,"total":3,"esperando":"solicitud"}})).unwrap();
        let ids: Vec<&str> = l["flujos"].as_array().unwrap().iter().map(|x| x["flujo_id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["cierre", "zeta"]);
        assert_eq!(l["en_curso"]["esperando"], "solicitud");
        assert!(normalizar_flujos(&json!({"flujos":[],"en_curso":{"ejecucion_id":"x"}})).unwrap().get("en_curso").is_none());
        assert!(normalizar_flujos(&json!({})).is_err());
        let r = normalizar_leer_flujo(&flujo_ok(), "cierre").unwrap();
        assert_eq!(r["flujo_id"], "cierre");
        assert_eq!(normalizar_leer_flujo(&json!({"flujo_id":"otro","flujo":flujo_ok()}), "cierre").unwrap()["flujo_id"], "otro");
        assert_eq!(validar_id_flujo(&json!({"flujo_id":"cierre","x":1}), "flujo.ejecutar").unwrap(), json!({"flujo_id":"cierre"}));
        assert!(validar_id_flujo(&json!({"flujo_id":"a/b"}), "flujo.leer").is_err());
        // cancelar: ejecucion_id opcional
        assert_eq!(validar_cancelar_flujo(&json!({"ejecucion_id":"e-0a1b2c"})).unwrap(), json!({"ejecucion_id":"e-0a1b2c"}));
        assert_eq!(validar_cancelar_flujo(&json!({})).unwrap(), json!({}));
        assert!(validar_cancelar_flujo(&json!({"ejecucion_id":"fe-1"})).is_err());
        // borrar en dos fases
        assert_eq!(validar_borrar_flujo(&json!({"flujo_id":"cierre","nonce":"x"})).unwrap(), json!({"flujo_id":"cierre"}));
        assert_eq!(validar_borrar_flujo(&json!({"solicitud_id":"s-9a8b7c6d5e","nonce":NONCE,"aprobado":false,"flujo_id":"cierre"})).unwrap(),
                   json!({"solicitud_id":"s-9a8b7c6d5e","nonce":NONCE,"aprobado":false}));
        assert!(validar_borrar_flujo(&json!({"solicitud_id":"s-9a8b7c6d5e","nonce":NONCE})).is_err(), "aprobado explícito");
        assert!(validar_borrar_flujo(&json!({"solicitud_id":"s-9a8b7c6d5e","aprobado":true})).is_err(), "sin nonce");
        assert_eq!(normalizar_borrar_flujo(&json!({"solicitud_id":"s-9a8b7c6d5e","pendiente":true})).unwrap()["pendiente"], true);
        assert_eq!(normalizar_borrar_flujo(&json!({"borrado":false,"flujo_id":"cierre"})).unwrap(), json!({"borrado":false,"flujo_id":"cierre"}));
        assert!(normalizar_borrar_flujo(&json!({"borrado":true})).is_err());
        assert!(normalizar_borrar_flujo(&json!({})).is_err());
        // guardar: nonce obligatorio; el flujo editado solo sale al aprobar, validado y sin las fechas
        let g = validar_guardar_flujo(&json!({"flujo_id":"cierre","nonce":NONCE,"aprobado":true,"flujo":flujo_ok(),"otro":1})).unwrap();
        assert_eq!((g["nonce"].as_str(), g["flujo"]["pasos"].as_array().unwrap().len()), (Some(NONCE), 2));
        assert!(g["flujo"].get("creado").is_none() && g.get("otro").is_none());
        assert_eq!(validar_guardar_flujo(&json!({"flujo_id":"cierre","nonce":NONCE,"aprobado":false,"flujo":flujo_ok()})).unwrap(),
                   json!({"flujo_id":"cierre","nonce":NONCE,"aprobado":false}));
        assert!(validar_guardar_flujo(&json!({"flujo_id":"cierre","aprobado":true})).is_err(), "sin nonce");
        let mut malo = flujo_ok(); malo["pasos"][0]["accion"] = json!("borrar_todo");
        assert!(validar_guardar_flujo(&json!({"flujo_id":"cierre","nonce":NONCE,"aprobado":true,"flujo":malo})).is_err());
        assert!(validar_guardar_flujo(&json!({"flujo_id":"cierre","nonce":NONCE})).is_err());
        assert_eq!(normalizar_guardar_flujo(&json!({"guardado":true,"flujo_id":"cierre-2"}), "cierre").unwrap()["flujo_id"], "cierre-2");
        assert!(normalizar_guardar_flujo(&json!({}), "cierre").is_err());
        // ejecutar / cancelar / estado
        assert_eq!(normalizar_ejecutar_flujo(&json!({"ejecucion_id":"e-3fa2b1c4d5"})).unwrap(), json!({"ejecucion_id":"e-3fa2b1c4d5"}));
        assert!(normalizar_ejecutar_flujo(&json!({})).is_err());
        assert_eq!(normalizar_cancelar_flujo(&json!({"cancelado":false})).unwrap(), json!({"cancelado":false}));
        assert_eq!(normalizar_estado_flujo(&json!({"en_curso":null})).unwrap(), json!({"en_curso":null}));
        let e = json!({"en_curso":{"ejecucion_id":"e-3fa2b1c4d5","flujo":"X","flujo_id":"x","pasos":[{"paso_id":"p1","titulo":"A","estado":"hecho"},
                       {"paso_id":"p2","titulo":"B","estado":"pendiente"}],"paso_actual":"p2","esperando":"parametro"}});
        assert_eq!(normalizar_estado_flujo(&e).unwrap()["en_curso"]["paso_actual"], "p2");
        for (k, v) in [("paso_actual", json!("p9")), ("pasos", json!([])), ("ejecucion_id", json!("x"))] {
            let mut m = e.clone(); m["en_curso"][k] = v; assert!(normalizar_estado_flujo(&m).is_err(), "{k}");
        }
        let mut m = e.clone(); m["en_curso"]["esperando"] = json!("otra");
        assert_eq!(normalizar_estado_flujo(&m).unwrap()["en_curso"]["esperando"], "");
    }

    #[test]
    fn estudio_resp_responder() {
        assert_eq!(normalizar_resp_estudio(&json!({"iniciado":false})).unwrap(), json!({"iniciado":false}));
        assert_eq!(normalizar_resp_estudio(&json!({})).unwrap(), json!({}));
        let r = normalizar_resp_estudio(&json!({"iniciado":true,"eta_min":23,"n_archivos":1555,"n_proyectos":27,"carpetas":[".","Documentos","/etc",".ssh","Documentos"]})).unwrap();
        assert_eq!(r, json!({"iniciado":true,"eta_min":23.0,"n_archivos":1555,"n_proyectos":27,"carpetas":[".","Documentos"]}));
        assert!(normalizar_resp_estudio(&json!({"iniciado":"si"})).is_err());
        assert!(!ruta_relativa_carpeta(".ssh") && !ruta_relativa_carpeta("Documentos/.git") && !ruta_relativa_carpeta("a\\b") && ruta_relativa_carpeta("."));
    }

    // -----------------------------------------------------------------------------------------------------------
    // Fixtures REALES del backend (`wt-app/jarvis/ipc/schema/fixtures/validos/`): todo lo de flujos y del estudio debe pasar la
    // validación de la app tal cual. Otra ruta: JARVIS_FIXTURES=<dir>.
    // -----------------------------------------------------------------------------------------------------------
    fn dir_fixtures() -> std::path::PathBuf {
        let d = std::env::var("JARVIS_FIXTURES").map(std::path::PathBuf::from).unwrap_or_else(|_|
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../wt-app/jarvis/ipc/schema/fixtures/validos"));
        assert!(d.is_dir(), "no encuentro los fixtures del backend en {} (define JARVIS_FIXTURES)", d.display());
        d
    }
    fn fixtures(pref: &[&str]) -> Vec<(String, crate::Sobre, String)> {
        let mut v: Vec<_> = std::fs::read_dir(dir_fixtures()).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".json") && pref.iter().any(|p| n.starts_with(p))).collect();
        v.sort();
        v.into_iter().map(|n| {
            let t = std::fs::read_to_string(dir_fixtures().join(&n)).unwrap();
            let linea = serde_json::to_string(&serde_json::from_str::<Value>(&t).unwrap()).unwrap();
            let s = parse_linea(&linea).unwrap_or_else(|e| panic!("{n}: {e}"));
            (n, s, linea)
        }).collect()
    }

    #[test]
    fn fixtures_reales_eventos() {
        let fx = fixtures(&["evento.flujo.", "evento.estudio.", "evento.turno.pregunta", "evento.turno.inicio", "evento.atencion.", "evento.turno.intencion.flujo"]);
        assert!(fx.len() >= 20, "pocos fixtures: {}", fx.len());
        let mut vistos = HashSet::new();
        for (n, s, _) in &fx {
            assert!(crate::validar(s).is_ok(), "{n}");
            vistos.insert(s.nombre.clone());
            match s.nombre.as_str() {
                x if x.starts_with("flujo.") => assert!(FlujoEv::desde(s).is_some(), "{n}: evento de flujo no reconocido"),
                x if x.starts_with("estudio.") => assert!(crate::EstudioEv::desde(s).is_some(), "{n}"),
                "turno.pregunta" => { crate::Pregunta::desde(&s.datos).unwrap(); }
                "atencion.requerida" => { crate::Atencion::desde(&s.datos).unwrap(); }
                _ => {}
            }
        }
        for e in ["flujo.borrador", "flujo.progreso", "flujo.fin", "flujo.borrar.solicitud", "estudio.solicitud", "turno.pregunta", "turno.inicio"] {
            assert!(vistos.contains(e), "falta un fixture de {e}");
        }
        // detalles que la UI usa
        let uno = |n: &str| fx.iter().find(|x| x.0 == n).unwrap_or_else(|| panic!("falta {n}")).1.clone();
        let Some(FlujoEv::Borrador(b)) = FlujoEv::desde(&uno("evento.flujo.borrador.json")) else { panic!() };
        assert!(b.nonce.len() >= 16 && b.caduca_ts > 0.0 && b.modo.as_deref() == Some("crear") && b.flujo.pasos.len() == 3);
        let Some(FlujoEv::BorrarSolicitud(x)) = FlujoEv::desde(&uno("evento.flujo.borrar.solicitud.json")) else { panic!() };
        assert_eq!((x.solicitud_id.as_str(), x.flujo_id.as_str()), ("s-9a8b7c6d5e", "cierre-del-dia"));
        let Some(FlujoEv::Fin(f)) = FlujoEv::desde(&uno("evento.flujo.fin.json")) else { panic!() };
        assert_eq!((f.flujo_id.as_deref(), f.duracion_s), (Some("cierre-del-dia"), Some(42.5)));
        assert_eq!(crate::Pregunta::desde(&uno("evento.turno.pregunta.flujo.json").datos).unwrap().origen.as_deref(), Some("flujo"));
        assert_eq!(uno("evento.turno.inicio.flujo.json").datos["activacion"], "flujo");
        assert!(crate::ACTIVACIONES.contains(&"flujo"));
        let a = crate::Atencion::desde(&uno("evento.atencion.requerida.flujo.json").datos).unwrap();
        assert_eq!((a.clase.as_str(), a.ref_id.as_str()), ("flujo", "cierre-del-dia"));
        let Some(crate::EstudioEv::Solicitud(s)) = crate::EstudioEv::desde(&uno("evento.estudio.solicitud.carpetas.json")) else { panic!() };
        let c = s.carpetas.unwrap();
        assert_eq!(c.len(), 7, "ninguna carpeta del fixture se descarta");
        assert!(c[0].solo_raiz && c[1].motivo.as_deref() == Some("descargas") && c[6].motivo.as_deref() == Some("respaldo"));
        assert_eq!(s.excluidas_resumen.len(), 4);
        let Some(crate::EstudioEv::Fin(f)) = crate::EstudioEv::desde(&uno("evento.estudio.fin.cancelado.json")) else { panic!() };
        assert_eq!(f.resultado.as_deref(), Some("cancelado"));
    }

    #[test]
    fn fixtures_reales_resp_y_cmd() {
        // respuestas: la normalización de enviar_cmd acepta todas y no pierde lo que la UI usa
        for (n, s, _) in fixtures(&["resp.flujo.", "resp.estudio."]) {
            let d = &s.datos;
            let r = match s.nombre.as_str() {
                "flujo.listar" => normalizar_flujos(d),
                "flujo.leer" => normalizar_leer_flujo(d, "x"),
                "flujo.guardar" => normalizar_guardar_flujo(d, "x"),
                "flujo.borrar" => normalizar_borrar_flujo(d),
                "flujo.ejecutar" => normalizar_ejecutar_flujo(d),
                "flujo.cancelar" => normalizar_cancelar_flujo(d),
                "flujo.estado" => normalizar_estado_flujo(d),
                "estudio.responder" => normalizar_resp_estudio(d),
                "estudio.estado" => crate::normalizar_estado_estudio(d),
                _ => Ok(d.clone()),
            }.unwrap_or_else(|e| panic!("{n}: {e}"));
            match n.as_str() {
                "resp.flujo.listar.json" => { assert_eq!(r["flujos"].as_array().unwrap().len(), 1); assert_eq!(r["en_curso"]["esperando"], "solicitud"); }
                "resp.flujo.leer.json" => assert_eq!(r["flujo"]["creado"], "2026-10-13T10:00:00-05:00"),
                "resp.flujo.estado.json" => { assert_eq!(r["en_curso"]["pasos"].as_array().unwrap().len(), 3); assert_eq!(r["en_curso"]["esperando"], "confirmar"); }
                "resp.flujo.borrar.pendiente.json" => assert_eq!(r, json!({"solicitud_id":"s-9a8b7c6d5e","pendiente":true})),
                "resp.estudio.responder.carpetas.json" => assert_eq!(r["carpetas"].as_array().unwrap().len(), 3),
                "resp.estudio.estado.json" => assert_eq!(r["activo"], true),
                _ => {}
            }
        }
        // comandos: lo que la app enviaría con esos datos sale igual que el fixture (mismos campos, ninguno perdido)
        for (n, s, _) in fixtures(&["cmd.flujo.", "cmd.estudio.responder"]) {
            let d = &s.datos;
            let out = match s.nombre.as_str() {
                "flujo.guardar" => validar_guardar_flujo(d),
                "flujo.borrar" => validar_borrar_flujo(d),
                "flujo.leer" | "flujo.ejecutar" => validar_id_flujo(d, &s.nombre),
                "flujo.cancelar" => validar_cancelar_flujo(d),
                "flujo.listar" | "flujo.estado" => Ok(json!({})),
                "estudio.responder" => validar_responder_estudio(d),
                x => panic!("{n}: comando sin filtro en la app ({x})"),
            }.unwrap_or_else(|e| panic!("{n}: {e}"));
            let mut esperado = d.clone();
            if let Some(f) = esperado.get_mut("flujo") { *f = serde_json::to_value(Flujo::desde(f).unwrap()).unwrap(); }
            assert_eq!(out, esperado, "{n}");
        }
        // errores de los fixtures: códigos que la UI sabe tratar
        for (n, s, _) in fixtures(&["error.flujo.", "error.estudio."]) {
            assert!(["invalido", "ocupado"].contains(&s.datos["codigo"].as_str().unwrap()), "{n}");
        }
    }
}
