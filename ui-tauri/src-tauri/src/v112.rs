//! v1.12 — Tareas del agente en segundo plano (contrato app-v1 §v1.12).
//! Validación ligera de lo que entra (eventos `tarea.*` y las `resp` de `tarea.listar` / `tarea.cancelar`) y filtro de lo que sale
//! hacia el backend (`enviar_cmd`): a `tarea.listar` no sale nada (`{}`) y a `tarea.cancelar` solo `{"tarea_id"}`.
//!
//! Campos ADITIVOS que la UI acepta si el backend los manda (el contrato v1.12 no los exige): `turno_id` en `tarea.inicio` y en los
//! elementos de `en_curso` (para pintar el progreso en la burbuja del turno que lanzó la tarea), `inicio_ts` (cronómetro),
//! `transcurrido_s`, `estado` (`en_curso`|`en_cola`), `duracion_s`, `fin_ts`. Sin ellos la UI sigue funcionando.
use super::{d_opt_txt, d_txt, d_txt_lleno};
use super::v113::{d_opt_especialista, d_opt_especialistas, d_opt_via, poner_equipo};
use serde::Serialize;
use serde_json::{json, Map, Value};

/// Resultados de `tarea.fin` (contrato §v1.12).
pub const RESULTADOS_TAREA: &[&str] = &["ok", "error", "cancelada", "tiempo_agotado"];
/// Estado de una tarea de `en_curso` (aditivo: la cola es de ≤ 3; la que espera turno va `en_cola`). El backend real (`tarea_info`)
/// manda `ejecutando`, que la UI trata como `en_curso`.
/// v1.18: un análisis puede estar `pausada` (`tarea.pausar`).
pub const ESTADOS_TAREA: &[&str] = &["en_curso", "en_cola", "ejecutando", "pausada"];
const MAX_ID: usize = 100;
const MAX_TITULO: usize = 300;
const MAX_FASE: usize = 80;
const MAX_HERR: usize = 120;
const MAX_DETALLE: usize = 2000;
const MAX_RESUMEN: usize = 4000;
/// La respuesta completa se pinta con md.js (como `turno.respuesta`); tope generoso, como el contenido de un artefacto.
pub const MAX_TEXTO_COMPLETO: usize = 1_000_000;
const MAX_LISTA: usize = 50;

/// Id de tarea (`k-<hex>` en el backend; aquí basta con un id corto de letras, cifras, `-` y `_`: nada de rutas como `../k-1`).
pub fn id_tarea_ok(s: &str) -> bool {
    !s.is_empty() && s.chars().count() <= MAX_ID && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}
fn d_id(d: &Value, k: &str, c: &str) -> Result<String, String> {
    let v = d_txt_lleno(d, k, c, MAX_ID)?.trim();
    if !id_tarea_ok(v) { return Err(format!("{c} {k} inválido")); }
    Ok(v.to_string())
}
fn d_opt_id(d: &Value, k: &str, c: &str) -> Result<Option<String>, String> {
    match d_opt_txt(d, k, c)?.map(str::trim) {
        None | Some("") => Ok(None),
        Some(v) if id_tarea_ok(v) => Ok(Some(v.to_string())),
        Some(_) => Err(format!("{c} {k} inválido")),
    }
}
/// Texto opcional de una línea (espacios colapsados), ≤ `max`; vacío → None. Más largo → error.
fn d_linea(d: &Value, k: &str, c: &str, max: usize) -> Result<Option<String>, String> {
    let Some(t) = d_opt_txt(d, k, c)? else { return Ok(None) };
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.chars().count() > max { return Err(format!("{c} {k} de más de {max} caracteres")); }
    Ok(if t.is_empty() { None } else { Some(t) })
}
/// Número opcional `>= 0` y finito.
fn d_opt_pos(d: &Value, k: &str, c: &str) -> Result<Option<f64>, String> {
    match d.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_f64().filter(|x| x.is_finite() && *x >= 0.0).map(Some).ok_or(format!("{c} {k} no es un número >= 0")),
    }
}
/// Tipo de tarea (`agente`, `recordar`…): slug corto; ausente → `agente`.
fn d_tipo(d: &Value, c: &str) -> Result<String, String> {
    match d_opt_txt(d, "tipo", c)?.map(str::trim) {
        None | Some("") => Ok("agente".into()),
        Some(t) if t.len() <= 40 && t.chars().all(|x| x.is_ascii_alphanumeric() || "._-".contains(x)) => Ok(t.into()),
        Some(_) => Err(format!("{c} tipo inválido")),
    }
}
fn titulo(d: &Value, c: &str) -> Result<String, String> {
    Ok(d_linea(d, "titulo", c, MAX_TITULO)?.unwrap_or_else(|| "Tarea".into()))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct InicioTarea { pub tarea_id: String, pub titulo: String, pub tipo: String,
                         pub turno_id: Option<String>, pub inicio_ts: Option<f64>,
                         /// v1.13: vía (`consultar_especialista`, `mesa_especialistas`…), especialista y mesa
                         pub via: Option<String>, pub especialista: Option<String>, pub especialistas: Option<Vec<String>> }
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ProgresoTarea { pub tarea_id: String, pub fase: String, pub herramienta: Option<String>, pub detalle: Option<String>,
                           /// v1.13: en la mesa, el que habla ahora
                           pub especialista: Option<String>, pub especialistas: Option<Vec<String>> }
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FinTarea { pub tarea_id: String, pub resultado: String, pub resumen: String, pub texto_completo: Option<String>,
                      pub duracion_s: Option<f64>, pub especialista: Option<String>, pub especialistas: Option<Vec<String>> }

/// Eventos `tarea.*` (contrato app-v1 §v1.12).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub enum TareaEv { Inicio(InicioTarea), Progreso(ProgresoTarea), Fin(FinTarea) }

fn fase(d: &Value, c: &str) -> Result<String, String> {
    let f = d_txt_lleno(d, "fase", c, MAX_FASE)?.trim().to_string();
    if f.chars().any(char::is_control) { return Err(format!("{c} fase inválida")); }
    Ok(f)
}
fn resultado(d: &Value, c: &str) -> Result<String, String> {
    let r = d_txt(d, "resultado", c)?.trim();
    if !RESULTADOS_TAREA.contains(&r) { return Err(format!("{c} resultado inválido {r}")); }
    Ok(r.into())
}
/// Resumen: texto obligatorio (puede venir vacío) ≤ MAX_RESUMEN.
fn resumen(d: &Value, c: &str) -> Result<String, String> {
    let r = d_txt(d, "resumen", c)?.trim();
    if r.chars().count() > MAX_RESUMEN { return Err(format!("{c} resumen de más de {MAX_RESUMEN} caracteres")); }
    Ok(r.into())
}
fn texto_completo(d: &Value, c: &str) -> Result<Option<String>, String> {
    match d_opt_txt(d, "texto_completo", c)? {
        Some(t) if t.len() > MAX_TEXTO_COMPLETO => Err(format!("{c} texto_completo de más de {MAX_TEXTO_COMPLETO} bytes")),
        Some(t) if t.trim().is_empty() => Ok(None),
        t => Ok(t.map(String::from)),
    }
}

impl TareaEv {
    pub fn validar(nombre: &str, d: &Value) -> Result<Option<TareaEv>, String> {
        let c = nombre;
        if !d.is_object() { return Err(format!("{c} con datos no objeto")); }
        Ok(Some(match nombre {
            "tarea.inicio" => TareaEv::Inicio(InicioTarea { tarea_id: d_id(d, "tarea_id", c)?, titulo: titulo(d, c)?, tipo: d_tipo(d, c)?,
                turno_id: d_opt_id(d, "turno_id", c)?, inicio_ts: d_opt_pos(d, "inicio_ts", c)?,
                via: d_opt_via(d, c)?, especialista: d_opt_especialista(d, c)?, especialistas: d_opt_especialistas(d, c)? }),
            "tarea.progreso" => TareaEv::Progreso(ProgresoTarea { tarea_id: d_id(d, "tarea_id", c)?, fase: fase(d, c)?,
                herramienta: d_linea(d, "herramienta", c, MAX_HERR)?, detalle: d_linea(d, "detalle", c, MAX_DETALLE)?,
                especialista: d_opt_especialista(d, c)?, especialistas: d_opt_especialistas(d, c)? }),
            "tarea.fin" => TareaEv::Fin(FinTarea { tarea_id: d_id(d, "tarea_id", c)?, resultado: resultado(d, c)?, resumen: resumen(d, c)?,
                texto_completo: texto_completo(d, c)?, duracion_s: d_opt_pos(d, "duracion_s", c)?,
                especialista: d_opt_especialista(d, c)?, especialistas: d_opt_especialistas(d, c)? }),
            _ => return Ok(None),
        }))
    }
    pub fn desde(s: &super::Sobre) -> Option<TareaEv> { if s.tipo != "evento" { return None; } TareaEv::validar(&s.nombre, &s.datos).ok().flatten() }
}

// ---------------------------------------------------------------------------------------------------------------
// Lo que sale hacia el backend
// ---------------------------------------------------------------------------------------------------------------
/// `tarea.cancelar`: solo `{"tarea_id"}`.
pub fn validar_cancelar_tarea(d: &Value) -> Result<Value, String> {
    Ok(json!({"tarea_id": d_id(d, "tarea_id", "tarea.cancelar")?}))
}

// ---------------------------------------------------------------------------------------------------------------
// Respuestas
// ---------------------------------------------------------------------------------------------------------------
fn objeto<'a>(d: &'a Value, c: &str) -> Result<&'a Map<String, Value>, String> { d.as_object().ok_or(format!("{c} respuesta no es un objeto")) }
fn poner(o: &mut Map<String, Value>, k: &str, v: Option<impl Into<Value>>) { if let Some(v) = v { o.insert(k.into(), v.into()); } }

fn en_curso(x: &Value, c: &str) -> Result<Value, String> {
    if !x.is_object() { return Err(format!("{c} elemento no es un objeto")); }
    let mut o = Map::new();
    o.insert("tarea_id".into(), d_id(x, "tarea_id", c)?.into());
    o.insert("titulo".into(), titulo(x, c)?.into());
    o.insert("tipo".into(), d_tipo(x, c)?.into());
    let estado = match d_opt_txt(x, "estado", c)?.map(str::trim) {
        None | Some("") | Some("ejecutando") => "en_curso".to_string(),
        Some(e) if ESTADOS_TAREA.contains(&e) => e.to_string(),
        Some(e) => return Err(format!("{c} estado inválido {e}")),
    };
    o.insert("estado".into(), estado.into());
    let f = match x.get("fase") { None | Some(Value::Null) => None, Some(_) => Some(fase(x, c)?) };
    poner(&mut o, "fase", f);
    poner(&mut o, "herramienta", d_linea(x, "herramienta", c, MAX_HERR)?);
    poner(&mut o, "detalle", d_linea(x, "detalle", c, MAX_DETALLE)?);
    poner(&mut o, "turno_id", d_opt_id(x, "turno_id", c)?);
    poner(&mut o, "inicio_ts", d_opt_pos(x, "inicio_ts", c)?);
    poner(&mut o, "transcurrido_s", d_opt_pos(x, "transcurrido_s", c)?);
    poner(&mut o, "creada_ts", d_opt_pos(x, "creada_ts", c)?);
    poner_equipo(&mut o, x, c)?;   // v1.13
    super::poner_analisis(&mut o, x);   // v1.18: etapa y progreso del análisis
    Ok(Value::Object(o))
}
fn reciente(x: &Value, c: &str) -> Result<Value, String> {
    if !x.is_object() { return Err(format!("{c} elemento no es un objeto")); }
    let mut o = Map::new();
    o.insert("tarea_id".into(), d_id(x, "tarea_id", c)?.into());
    o.insert("titulo".into(), titulo(x, c)?.into());
    o.insert("tipo".into(), d_tipo(x, c)?.into());
    // el backend real (`tarea_info`) manda el resultado en `estado` (ok|error|cancelada|tiempo_agotado)
    let r = if x.get("resultado").is_some_and(|v| !v.is_null()) { resultado(x, c)? } else {
        let e = d_txt(x, "estado", c)?.trim();
        if !RESULTADOS_TAREA.contains(&e) { return Err(format!("{c} estado inválido {e}")); }
        e.to_string() };
    o.insert("resultado".into(), r.into());
    o.insert("resumen".into(), match x.get("resumen") { None | Some(Value::Null) => String::new(), Some(_) => resumen(x, c)? }.into());
    poner(&mut o, "texto_completo", texto_completo(x, c)?);
    for k in ["inicio_ts", "fin_ts", "duracion_s"] { poner(&mut o, k, d_opt_pos(x, k, c)?); }
    poner_equipo(&mut o, x, c)?;   // v1.13
    super::poner_analisis(&mut o, x);   // v1.18: el informe del análisis (artefacto_id)
    Ok(Value::Object(o))
}
/// `tarea.listar` → `{en_curso: […], recientes: […]}`. Una lista ausente es vacía; los elementos mal formados se descartan (como
/// los flujos): una tarea rara no deja el panel en blanco. Ids repetidos: se queda el primero. Como mucho 50 por lista.
pub fn normalizar_listar_tareas(d: &Value) -> Result<Value, String> {
    let c = "tarea.listar";
    let o = objeto(d, c)?;
    let lista = |k: &str, f: &dyn Fn(&Value, &str) -> Result<Value, String>| -> Result<Vec<Value>, String> {
        let arr = match o.get(k) { None | Some(Value::Null) => return Ok(vec![]), Some(Value::Array(a)) => a, Some(_) => return Err(format!("{c} {k} no es una lista")) };
        let mut vistos = std::collections::HashSet::new();
        Ok(arr.iter().filter_map(|x| f(x, &format!("{c} {k}")).ok())
            .filter(|v| vistos.insert(v["tarea_id"].as_str().unwrap_or("").to_string())).take(MAX_LISTA).collect())
    };
    Ok(json!({"en_curso": lista("en_curso", &en_curso)?, "recientes": lista("recientes", &reciente)?}))
}
/// `tarea.cancelar` → `{cancelada: bool}` (una respuesta sin el campo, p. ej. `{}`, cuenta como aceptada).
pub fn normalizar_cancelar_tarea(d: &Value) -> Result<Value, String> {
    let c = "tarea.cancelar";
    if d.is_null() { return Ok(json!({"cancelada": true})); }
    let o = objeto(d, c)?;
    let v = ["cancelada", "cancelado", "ok"].iter().find_map(|k| o.get(*k)).map(|v| v.as_bool().ok_or(format!("{c} cancelada no es bool")))
        .transpose()?.unwrap_or(true);
    Ok(json!({"cancelada": v}))
}

/// Paneles que la extensión puede pedir abrir (`pedido_panel` de main.rs).
pub const PANELES_PEDIBLES: &[&str] = &["tareas"];
/// `{"panel":"tareas","ts":<s UNIX>}` → `Some("tareas")` si el panel es conocido y el pedido tiene ≤ 30 s (o hasta 5 s «del futuro»).
pub fn panel_pedido(txt: &str, ahora_s: f64) -> Option<String> {
    if txt.len() > 1024 { return None; }
    let v: Value = serde_json::from_str(txt).ok()?;
    let p = v.get("panel")?.as_str()?.trim();
    let ts = v.get("ts")?.as_f64()?;
    (PANELES_PEDIBLES.contains(&p) && ts.is_finite() && ahora_s - ts <= 30.0 && ts - ahora_s <= 5.0).then(|| p.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{cmd_hola, parse_linea};

    fn ev(nombre: &str, datos: Value) -> String { json!({"v":1,"tipo":"evento","nombre":nombre,"seq":1,"datos":datos}).to_string() }

    #[test]
    fn hola_suscribe_tarea() {
        let v: Value = serde_json::from_str(&cmd_hola()).unwrap();
        assert!(v["datos"]["suscribir"].as_array().unwrap().iter().any(|x| x == "tarea.*"));
    }

    #[test]
    fn eventos_validos() {
        let p = |n: &str, d: Value| { let s = parse_linea(&ev(n, d)).unwrap(); TareaEv::desde(&s).unwrap() };
        assert_eq!(p("tarea.inicio", json!({"tarea_id":"k-3fa9","titulo":"  Investigar   precios de GPUs ","tipo":"agente"})),
                   TareaEv::Inicio(InicioTarea { tarea_id: "k-3fa9".into(), titulo: "Investigar precios de GPUs".into(), tipo: "agente".into(),
                                                 turno_id: None, inicio_ts: None, via: None, especialista: None, especialistas: None }));
        // aditivos: turno_id e inicio_ts; sin tipo → agente; sin título → «Tarea»
        let TareaEv::Inicio(i) = p("tarea.inicio", json!({"tarea_id":"k-1","turno_id":"t-4","inicio_ts":1760390000.5})) else { panic!() };
        assert_eq!((i.titulo.as_str(), i.tipo.as_str(), i.turno_id.as_deref(), i.inicio_ts), ("Tarea", "agente", Some("t-4"), Some(1760390000.5)));
        assert_eq!(p("tarea.progreso", json!({"tarea_id":"k-1","fase":"herramienta","herramienta":"web_search","detalle":"buscando: rtx"})),
                   TareaEv::Progreso(ProgresoTarea { tarea_id: "k-1".into(), fase: "herramienta".into(), herramienta: Some("web_search".into()),
                                                     detalle: Some("buscando: rtx".into()), especialista: None, especialistas: None }));
        let TareaEv::Progreso(g) = p("tarea.progreso", json!({"tarea_id":"k-1","fase":"pensando","herramienta":null,"detalle":""})) else { panic!() };
        assert_eq!((g.herramienta, g.detalle), (None, None));
        for r in RESULTADOS_TAREA {
            let TareaEv::Fin(f) = p("tarea.fin", json!({"tarea_id":"k-1","resultado":r,"resumen":"x"})) else { panic!() };
            assert_eq!(f.resultado, *r);
        }
        let TareaEv::Fin(f) = p("tarea.fin", json!({"tarea_id":"k-1","resultado":"ok","resumen":"Encontré 3 ofertas.","texto_completo":"# Ofertas\n- a","duracion_s":131})) else { panic!() };
        assert_eq!((f.texto_completo.as_deref(), f.duracion_s), (Some("# Ofertas\n- a"), Some(131.0)));
        let TareaEv::Fin(f) = p("tarea.fin", json!({"tarea_id":"k-1","resultado":"cancelada","resumen":"","texto_completo":"  "})) else { panic!() };
        assert_eq!((f.resumen.as_str(), f.texto_completo), ("", None));
        // otros tarea.* (versiones futuras) no se validan
        assert!(TareaEv::validar("tarea.otro", &json!({})).unwrap().is_none());
    }

    #[test]
    fn eventos_invalidos() {
        let largo = "x".repeat(MAX_TEXTO_COMPLETO + 1);
        for (n, d) in [
            ("tarea.inicio", json!({"titulo":"x"})),
            ("tarea.inicio", json!({"tarea_id":"","titulo":"x"})),
            ("tarea.inicio", json!({"tarea_id":"k 1","titulo":"x"})),
            ("tarea.inicio", json!({"tarea_id":"k-1","titulo":"x".repeat(301)})),
            ("tarea.inicio", json!({"tarea_id":"k-1","tipo":"con espacios"})),
            ("tarea.inicio", json!({"tarea_id":"k-1","inicio_ts":-4})),
            ("tarea.progreso", json!({"tarea_id":"k-1"})),
            ("tarea.progreso", json!({"tarea_id":"k-1","fase":"  "})),
            ("tarea.progreso", json!({"tarea_id":"k-1","fase":"x","herramienta":3})),
            ("tarea.progreso", json!({"tarea_id":"k-1","fase":"x","detalle":"y".repeat(2001)})),
            ("tarea.fin", json!({"tarea_id":"k-1","resultado":"bien","resumen":"x"})),
            ("tarea.fin", json!({"tarea_id":"k-1","resultado":"ok"})),
            ("tarea.fin", json!({"tarea_id":"k-1","resultado":"ok","resumen":"x","texto_completo":largo})),
            ("tarea.fin", json!({"tarea_id":"k-1","resultado":"ok","resumen":"x","duracion_s":"mucho"})),
            ("tarea.fin", json!("k-1")),
        ] {
            assert!(parse_linea(&ev(n, d.clone())).is_err(), "{n} {}", d.to_string().chars().take(80).collect::<String>());
        }
    }

    #[test]
    fn salida_cancelar() {
        assert_eq!(validar_cancelar_tarea(&json!({"tarea_id":"k-3fa9","motivo":"x","ruta":"/etc"})).unwrap(), json!({"tarea_id":"k-3fa9"}));
        assert!(validar_cancelar_tarea(&json!({})).is_err());
        assert!(validar_cancelar_tarea(&json!({"tarea_id":"k 1"})).is_err());
        assert!(validar_cancelar_tarea(&json!({"tarea_id":3})).is_err());
        assert_eq!(normalizar_cancelar_tarea(&json!({"cancelada":true})).unwrap(), json!({"cancelada":true}));
        assert_eq!(normalizar_cancelar_tarea(&json!({"cancelada":false})).unwrap(), json!({"cancelada":false}));
        assert_eq!(normalizar_cancelar_tarea(&json!({})).unwrap(), json!({"cancelada":true}));
        assert_eq!(normalizar_cancelar_tarea(&Value::Null).unwrap(), json!({"cancelada":true}));
        assert!(normalizar_cancelar_tarea(&json!({"cancelada":"si"})).is_err());
        assert!(normalizar_cancelar_tarea(&json!([1])).is_err());
    }

    #[test]
    fn pedido_de_panel() {
        assert_eq!(panel_pedido(r#"{"panel":"tareas","ts":1000}"#, 1010.0).as_deref(), Some("tareas"));
        assert_eq!(panel_pedido(r#"{"panel":"tareas","ts":1000}"#, 1031.0), None);   // viejo
        assert_eq!(panel_pedido(r#"{"panel":"tareas","ts":1010}"#, 1000.0), None);   // del futuro
        assert_eq!(panel_pedido(r#"{"panel":"ajustes","ts":1000}"#, 1000.0), None);  // panel desconocido
        assert_eq!(panel_pedido(r#"{"panel":"tareas"}"#, 1000.0), None);
        assert_eq!(panel_pedido("tareas", 1000.0), None);
    }

    #[test]
    fn listar() {
        let r = normalizar_listar_tareas(&json!({
            "en_curso": [
                {"tarea_id":"k-1","titulo":"Investigar GPUs","tipo":"agente","fase":"herramienta","herramienta":"web_search","inicio_ts":1760390000,"turno_id":"t-3"},
                {"tarea_id":"k-2","titulo":"Resumir notas","estado":"en_cola"},
                {"tarea_id":"k-1","titulo":"repetida"},
                {"titulo":"sin id"},
                {"tarea_id":"k-3","estado":"rara"},
                "texto"],
            "recientes": [
                {"tarea_id":"k-0","titulo":"Ordenar descargas","resultado":"ok","resumen":"Moví 12 archivos.","texto_completo":"## Hecho","duracion_s":95},
                {"tarea_id":"k-9","titulo":"Algo","resultado":"tiempo_agotado","resumen":null},
                {"tarea_id":"k-8","titulo":"Mal","resultado":"quizas","resumen":"x"}],
            "otro": 1})).unwrap();
        let ec = r["en_curso"].as_array().unwrap();
        assert_eq!(ec.len(), 2);
        assert_eq!(ec[0], json!({"tarea_id":"k-1","titulo":"Investigar GPUs","tipo":"agente","estado":"en_curso","fase":"herramienta",
                                 "herramienta":"web_search","turno_id":"t-3","inicio_ts":1760390000.0}));
        assert_eq!(ec[1], json!({"tarea_id":"k-2","titulo":"Resumir notas","tipo":"agente","estado":"en_cola"}));
        let re = r["recientes"].as_array().unwrap();
        assert_eq!(re.len(), 2);
        assert_eq!((re[0]["texto_completo"].as_str(), re[0]["duracion_s"].as_f64()), (Some("## Hecho"), Some(95.0)));
        assert_eq!((re[1]["resultado"].as_str(), re[1]["resumen"].as_str()), (Some("tiempo_agotado"), Some("")));
        // listas ausentes → vacías; tipos incorrectos → error
        assert_eq!(normalizar_listar_tareas(&json!({})).unwrap(), json!({"en_curso":[],"recientes":[]}));
        assert!(normalizar_listar_tareas(&json!({"en_curso":"x"})).is_err());
        assert!(normalizar_listar_tareas(&json!([])).is_err());
        // como mucho 50
        let muchas: Vec<Value> = (0..80).map(|i| json!({"tarea_id":format!("k-{i}"),"titulo":"t","resultado":"ok","resumen":""})).collect();
        assert_eq!(normalizar_listar_tareas(&json!({"recientes":muchas})).unwrap()["recientes"].as_array().unwrap().len(), 50);
    }
}
