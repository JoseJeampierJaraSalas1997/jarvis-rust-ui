//! v1.11 — Palabra «Jarvis» entrenada con la voz del usuario (contrato app-v1 §v1.11).
//! Validación ligera de lo que entra (eventos `palabra.*` y `resp` de sus comandos y de `despertar.*`) y filtro de lo que sale
//! hacia el backend (`enviar_cmd`): a la grabación, al entrenamiento y al borrado no sale nada más que `{}` (o el id de sesión
//! al cancelar); a `despertar.set` solo `{"activo": bool}`.
use super::{d_opt_txt, d_txt_lleno};
use serde::Serialize;
use serde_json::{json, Map, Value};

/// Tipos de paso de `palabra.grabacion.iniciar` (positivo = decir «Jarvis»; negativo = hablar sin decirlo).
pub const TIPOS_PASO_PALABRA: &[&str] = &["positivo", "negativo"];
/// Máximo de pasos y de repeticiones por paso que la UI acepta (el contrato usa 8 pasos y ≤ 10 repeticiones).
pub const MAX_PASOS_PALABRA: usize = 40;
pub const MAX_REPETICIONES: u64 = 50;
const MAX_TEXTO_PASO: usize = 4000;
const MAX_CONSEJO: usize = 300;

/// Id corto (sesión, trabajo): texto no vacío ≤ 200 sin caracteres de control.
fn id_ok(s: &str) -> bool { !s.trim().is_empty() && s.chars().count() <= 200 && !s.chars().any(char::is_control) }
fn d_id(d: &Value, k: &str, c: &str) -> Result<String, String> {
    let v = d_txt_lleno(d, k, c, 200)?;
    if !id_ok(v) { return Err(format!("{c} {k} inválido")); }
    Ok(v.to_string())
}
fn d_u64(d: &Value, k: &str, c: &str) -> Result<u64, String> { d.get(k).and_then(|v| v.as_u64()).ok_or(format!("{c} sin {k} (entero >= 0)")) }
fn d_bool(d: &Value, k: &str, c: &str) -> Result<bool, String> { d.get(k).and_then(|v| v.as_bool()).ok_or(format!("{c} sin {k} (bool)")) }
/// Número opcional en `[min, max]`: ausente o `null` → `None`; fuera de rango o de otro tipo → error.
fn d_opt_num(d: &Value, k: &str, c: &str, min: f64, max: f64) -> Result<Option<f64>, String> {
    match d.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_f64().filter(|x| x.is_finite() && (min..=max).contains(x)).map(Some).ok_or(format!("{c} {k} fuera de rango")),
    }
}
/// Texto corto opcional, recortado; vacío → `None`.
fn d_corto(d: &Value, k: &str, c: &str, max: usize) -> Result<Option<String>, String> {
    Ok(d_opt_txt(d, k, c)?.map(str::trim).filter(|s| !s.is_empty()).map(|s| s.chars().take(max).collect()))
}

// ---------------------------------------------------------------------------------------------------------------
// Grabación guiada
// ---------------------------------------------------------------------------------------------------------------
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PasoPalabra { pub indice: u64, pub tipo: String, pub texto: String, pub repeticiones: u64,
                         #[serde(skip_serializing_if = "Option::is_none")] pub consejo: Option<String>,
                         /// duración orientativa de un paso largo (negativos: ~40 s de lectura, 30 s de habla libre), si el backend la da
                         #[serde(skip_serializing_if = "Option::is_none")] pub duracion_s: Option<f64> }
/// `resp.datos` de `palabra.grabacion.iniciar` normalizada: `total` = nº de grabaciones (suma de repeticiones).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct InicioPalabra { pub sesion_id: String, pub pasos: Vec<PasoPalabra>, pub total: u64 }
impl InicioPalabra {
    pub fn desde(d: &Value) -> Result<InicioPalabra, String> {
        let c = "palabra.grabacion.iniciar";
        let sesion_id = d_id(d, "sesion_id", c)?;
        let arr = d.get("pasos").and_then(|v| v.as_array()).filter(|a| !a.is_empty() && a.len() <= MAX_PASOS_PALABRA)
            .ok_or(format!("{c} pasos no es una lista de 1..{MAX_PASOS_PALABRA}"))?;
        let mut pasos = Vec::with_capacity(arr.len());
        for (k, p) in arr.iter().enumerate() {
            let cp = format!("{c} paso {}", k + 1);
            // el índice es la posición (1..n); si viene, tiene que coincidir
            let indice = match p.get("indice") { None | Some(Value::Null) => k as u64 + 1, Some(v) => v.as_u64().ok_or(format!("{cp} indice no es entero"))? };
            if indice != k as u64 + 1 { return Err(format!("{cp} con indice {indice}")); }
            let tipo = d_txt_lleno(p, "tipo", &cp, 20)?.trim();
            if !TIPOS_PASO_PALABRA.contains(&tipo) { return Err(format!("{cp} tipo inválido {tipo}")); }
            let texto = d_txt_lleno(p, "texto", &cp, MAX_TEXTO_PASO)?.trim();
            let repeticiones = match p.get("repeticiones") { None | Some(Value::Null) => 1, Some(v) => v.as_u64().ok_or(format!("{cp} repeticiones no es entero"))? };
            if !(1..=MAX_REPETICIONES).contains(&repeticiones) { return Err(format!("{cp} repeticiones fuera de 1..{MAX_REPETICIONES}")); }
            let consejo = d_corto(p, "consejo", &cp, MAX_CONSEJO)?;
            let duracion_s = d_opt_num(p, "duracion_s", &cp, 0.0, 600.0)?.or(d_opt_num(p, "min_voz_s", &cp, 0.0, 600.0)?);
            pasos.push(PasoPalabra { indice, tipo: tipo.into(), texto: texto.into(), repeticiones, consejo, duracion_s });
        }
        let total = pasos.iter().map(|p| p.repeticiones).sum();
        Ok(InicioPalabra { sesion_id, pasos, total })
    }
}

/// Eventos `palabra.*` (contrato app-v1 §v1.11).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub enum PalabraEv {
    /// Resultado de una grabación: con `ok:false` se repite la misma repetición (`motivo` libre: la UI explica los conocidos).
    Muestra { sesion_id: String, indice: u64, repeticion: u64, ok: bool, motivo: Option<String> },
    Fin { sesion_id: String, n_positivos: u64, n_negativos_s: f64 },
    /// Progreso del entrenamiento (`progreso` 0..1; se admite 0..100 y la UI lo normaliza).
    Entrenamiento { fase: String, progreso: f64, trabajo_id: Option<String> },
    Modelo(ModeloPalabra),
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MetricasPalabra { pub recall_holdout: f64, pub falsos_h: f64, pub umbral: Option<f64> }
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ModeloPalabra { pub ok: bool, pub metricas: Option<MetricasPalabra>, pub activable: bool,
                           pub motivo: Option<String>, pub trabajo_id: Option<String> }
impl MetricasPalabra {
    pub fn desde(d: &Value, c: &str) -> Result<MetricasPalabra, String> {
        let c = format!("{c} metricas");
        let recall_holdout = d_opt_num(d, "recall_holdout", &c, 0.0, 1.0)?.ok_or(format!("{c} sin recall_holdout (0..1)"))?;
        let falsos_h = d_opt_num(d, "falsos_h", &c, 0.0, 1e6)?.ok_or(format!("{c} sin falsos_h (>= 0)"))?;
        let umbral = d_opt_num(d, "umbral", &c, 0.0, 1.0)?;
        Ok(MetricasPalabra { recall_holdout, falsos_h, umbral })
    }
}
impl ModeloPalabra {
    /// `palabra.modelo {ok, metricas:{recall_holdout, falsos_h, umbral}, activable}`: con `ok:true` las métricas son obligatorias;
    /// `activable` solo vale `true` si el modelo está bien (un `activable:true` con `ok:false` se ignora).
    pub fn desde(d: &Value, c: &str) -> Result<ModeloPalabra, String> {
        let ok = d_bool(d, "ok", c)?;
        let metricas = match d.get("metricas") {
            None | Some(Value::Null) if !ok => None,
            None | Some(Value::Null) => return Err(format!("{c} ok sin metricas")),
            Some(m) if m.is_object() => Some(MetricasPalabra::desde(m, c)?),
            Some(_) => return Err(format!("{c} metricas no es un objeto")),
        };
        let activable = match d.get("activable") { None | Some(Value::Null) => false, Some(v) => v.as_bool().ok_or(format!("{c} activable no es bool"))? };
        Ok(ModeloPalabra { ok, metricas, activable: ok && activable, motivo: d_corto(d, "motivo", c, 300)?,
                           trabajo_id: d_corto(d, "trabajo_id", c, 200)? })
    }
}
impl PalabraEv {
    pub fn validar(nombre: &str, d: &Value) -> Result<Option<PalabraEv>, String> {
        let c = nombre;
        Ok(Some(match nombre {
            "palabra.grabacion.muestra" => {
                let indice = d_u64(d, "indice", c)?;
                let repeticion = d_u64(d, "repeticion", c)?;
                if indice < 1 || indice > MAX_PASOS_PALABRA as u64 { return Err(format!("{c} indice {indice} fuera de 1..{MAX_PASOS_PALABRA}")); }
                if repeticion < 1 || repeticion > MAX_REPETICIONES { return Err(format!("{c} repeticion {repeticion} fuera de 1..{MAX_REPETICIONES}")); }
                let motivo = match d_opt_txt(d, "motivo", c)? { Some(m) if m.trim().is_empty() => return Err(format!("{c} motivo vacío")), m => m.map(|m| m.trim().chars().take(80).collect()) };
                PalabraEv::Muestra { sesion_id: d_id(d, "sesion_id", c)?, indice, repeticion, ok: d_bool(d, "ok", c)?, motivo }
            }
            "palabra.grabacion.fin" => PalabraEv::Fin { sesion_id: d_id(d, "sesion_id", c)?, n_positivos: d_u64(d, "n_positivos", c)?,
                n_negativos_s: d_opt_num(d, "n_negativos_s", c, 0.0, 1e6)?.ok_or(format!("{c} sin n_negativos_s (>= 0)"))? },
            "palabra.entrenamiento" => {
                let fase = d_txt_lleno(d, "fase", c, 80)?.trim().to_string();
                if fase.chars().any(char::is_control) { return Err(format!("{c} fase inválida")); }
                let progreso = d_opt_num(d, "progreso", c, 0.0, 100.0)?.ok_or(format!("{c} sin progreso (0..1)"))?;
                PalabraEv::Entrenamiento { fase, progreso, trabajo_id: d_corto(d, "trabajo_id", c, 200)? }
            }
            "palabra.modelo" => PalabraEv::Modelo(ModeloPalabra::desde(d, c)?),
            _ => return Ok(None),
        }))
    }
    pub fn desde(s: &super::Sobre) -> Option<PalabraEv> { if s.tipo != "evento" { return None; } PalabraEv::validar(&s.nombre, &s.datos).ok().flatten() }
}

// ---------------------------------------------------------------------------------------------------------------
// Lo que sale hacia el backend
// ---------------------------------------------------------------------------------------------------------------
/// `despertar.set`: solo `{"activo": bool}` explícito.
pub fn validar_set_despertar(d: &Value) -> Result<Value, String> {
    let a = d.get("activo").and_then(|v| v.as_bool()).ok_or("despertar.set sin activo (bool)")?;
    Ok(json!({"activo": a}))
}
/// `palabra.grabacion.cancelar`: solo el `sesion_id` (best-effort: el contrato no lo exige, un backend sin él responde `desconocido`).
pub fn validar_cancelar_palabra(d: &Value) -> Result<Value, String> {
    Ok(json!({"sesion_id": d_id(d, "sesion_id", "palabra.grabacion.cancelar")?}))
}

// ---------------------------------------------------------------------------------------------------------------
// Respuestas
// ---------------------------------------------------------------------------------------------------------------
fn objeto<'a>(d: &'a Value, c: &str) -> Result<&'a Map<String, Value>, String> { d.as_object().ok_or(format!("{c} respuesta no es un objeto")) }

/// `palabra.entrenar` → `{trabajo_id}`.
pub fn normalizar_entrenar(d: &Value) -> Result<Value, String> { Ok(json!({"trabajo_id": d_id(d, "trabajo_id", "palabra.entrenar")?})) }

/// `despertar.estado` → `{activo, detector (texto|null), disponible (por defecto true)}`; `despertar.set` → `{activo}`.
pub fn normalizar_estado_despertar(d: &Value) -> Result<Value, String> {
    let c = "despertar.estado";
    objeto(d, c)?;
    let detector = d_corto(d, "detector", c, 40)?;
    let disponible = match d.get("disponible") { None | Some(Value::Null) => true, Some(v) => v.as_bool().ok_or(format!("{c} disponible no es bool"))? };
    Ok(json!({"activo": d_bool(d, "activo", c)?, "detector": detector, "disponible": disponible}))
}
pub fn normalizar_set_despertar(d: &Value) -> Result<Value, String> { Ok(json!({"activo": d_bool(d, "activo", "despertar.set")?})) }

/// `palabra.muestras.borrar` → `{borradas?: n}` (cuántas grabaciones borró, si lo dice). Respuesta vacía → `{}`.
pub fn normalizar_borrar_muestras(d: &Value) -> Result<Value, String> {
    let c = "palabra.muestras.borrar";
    if d.is_null() { return Ok(json!({})); }
    let o = objeto(d, c)?;
    let n = ["borradas", "n_borradas", "archivos", "n"].iter().find_map(|k| o.get(*k).and_then(|v| v.as_u64()));
    Ok(match n { Some(n) => json!({"borradas": n}), None => json!({}) })
}

/// `palabra.estado` (OPCIONAL, propuesto a backend; el contrato v1.11 no lo define): lo que la UI usa para pintar la sección al
/// abrir el panel → `{modelo: null|{ok, metricas, activable}, muestras: null|{n_positivos, n_negativos_s}, entrenando: bool}`.
/// Los trozos mal formados se descartan (null) en vez de rechazar la respuesta entera.
pub fn normalizar_estado_palabra(d: &Value) -> Result<Value, String> {
    let c = "palabra.estado";
    let o = objeto(d, c)?;
    let modelo = o.get("modelo").filter(|m| m.is_object()).and_then(|m| ModeloPalabra::desde(m, c).ok());
    let muestras = o.get("muestras").filter(|m| m.is_object()).and_then(|m| {
        let np = m.get("n_positivos").and_then(|v| v.as_u64())?;
        let nn = m.get("n_negativos_s").and_then(|v| v.as_f64()).filter(|x| x.is_finite() && *x >= 0.0).unwrap_or(0.0);
        Some(json!({"n_positivos": np, "n_negativos_s": nn}))
    });
    let entrenando = o.get("entrenando").and_then(|v| v.as_bool()).unwrap_or(false);
    Ok(json!({"modelo": modelo, "muestras": muestras, "entrenando": entrenando}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{parse_linea, cmd_hola};

    fn ev(nombre: &str, datos: Value) -> String { json!({"v":1,"tipo":"evento","nombre":nombre,"seq":1,"datos":datos}).to_string() }
    fn inicio() -> Value {
        json!({"sesion_id":"pal-1","total":8,"pasos":[
            {"indice":1,"tipo":"positivo","texto":"Jarvis","repeticiones":10,"consejo":"Con tu voz normal, a un metro"},
            {"indice":2,"tipo":"positivo","texto":"Jarvis","repeticiones":6,"consejo":"Aléjate ~2 m"},
            {"indice":3,"tipo":"negativo","texto":"Javier me dijo que el archivo del servicio…","repeticiones":1,"duracion_s":40},
            {"indice":4,"tipo":"negativo","texto":"Habla libremente","repeticiones":1,"consejo":null}]})
    }

    #[test]
    fn hola_suscribe_palabra() {
        let v: Value = serde_json::from_str(&cmd_hola()).unwrap();
        assert!(v["datos"]["suscribir"].as_array().unwrap().iter().any(|x| x == "palabra.*"));
    }

    #[test]
    fn inicio_valido() {
        let i = InicioPalabra::desde(&inicio()).unwrap();
        assert_eq!((i.sesion_id.as_str(), i.pasos.len(), i.total), ("pal-1", 4, 18));
        assert_eq!(i.pasos[1].consejo.as_deref(), Some("Aléjate ~2 m"));
        assert_eq!((i.pasos[2].duracion_s, i.pasos[3].consejo.clone()), (Some(40.0), None));
        // sin indice ni repeticiones: posición y 1 repetición
        let i = InicioPalabra::desde(&json!({"sesion_id":"p","pasos":[{"tipo":"negativo","texto":"Lee esto"}]})).unwrap();
        assert_eq!((i.pasos[0].indice, i.pasos[0].repeticiones, i.total), (1, 1, 1));
    }

    #[test]
    fn inicio_invalido() {
        let mal = |f: &dyn Fn(&mut Value)| { let mut d = inicio(); f(&mut d); InicioPalabra::desde(&d).is_err() };
        assert!(mal(&|d| { d["sesion_id"] = json!(""); }));
        assert!(mal(&|d| { d["pasos"] = json!([]); }));
        assert!(mal(&|d| { d["pasos"][0]["tipo"] = json!("neutro"); }));
        assert!(mal(&|d| { d["pasos"][1]["indice"] = json!(5); }));
        assert!(mal(&|d| { d["pasos"][0]["repeticiones"] = json!(0); }));
        assert!(mal(&|d| { d["pasos"][0]["repeticiones"] = json!(500); }));
        assert!(mal(&|d| { d["pasos"][0]["texto"] = json!("  "); }));
        assert!(mal(&|d| { d["pasos"][2]["duracion_s"] = json!(-3); }));
        assert!(mal(&|d| { d["pasos"] = json!((0..41).map(|_| json!({"tipo":"positivo","texto":"Jarvis"})).collect::<Vec<_>>()); }));
    }

    #[test]
    fn eventos_validos() {
        let p = |n: &str, d: Value| { let s = parse_linea(&ev(n, d)).unwrap(); PalabraEv::desde(&s).unwrap() };
        assert_eq!(p("palabra.grabacion.muestra", json!({"sesion_id":"pal-1","indice":2,"repeticion":3,"ok":false,"motivo":"sin_voz"})),
                   PalabraEv::Muestra { sesion_id: "pal-1".into(), indice: 2, repeticion: 3, ok: false, motivo: Some("sin_voz".into()) });
        assert_eq!(p("palabra.grabacion.muestra", json!({"sesion_id":"pal-1","indice":1,"repeticion":1,"ok":true,"motivo":null})),
                   PalabraEv::Muestra { sesion_id: "pal-1".into(), indice: 1, repeticion: 1, ok: true, motivo: None });
        assert_eq!(p("palabra.grabacion.fin", json!({"sesion_id":"pal-1","n_positivos":42,"n_negativos_s":71.5})),
                   PalabraEv::Fin { sesion_id: "pal-1".into(), n_positivos: 42, n_negativos_s: 71.5 });
        assert_eq!(p("palabra.entrenamiento", json!({"fase":"aumentos","progreso":0.4})),
                   PalabraEv::Entrenamiento { fase: "aumentos".into(), progreso: 0.4, trabajo_id: None });
        let PalabraEv::Modelo(m) = p("palabra.modelo", json!({"ok":true,"metricas":{"recall_holdout":0.91,"falsos_h":0.2,"umbral":0.63},"activable":true})) else { panic!() };
        assert!(m.ok && m.activable && m.metricas.as_ref().unwrap().recall_holdout == 0.91);
        // fallo: sin métricas; un activable:true con ok:false no activa nada
        let PalabraEv::Modelo(m) = p("palabra.modelo", json!({"ok":false,"activable":true,"motivo":"pocas muestras"})) else { panic!() };
        assert!(!m.ok && !m.activable && m.metricas.is_none() && m.motivo.as_deref() == Some("pocas muestras"));
        // otros palabra.* (versiones futuras) no se validan
        assert!(PalabraEv::validar("palabra.otro", &json!({})).unwrap().is_none());
    }

    #[test]
    fn eventos_invalidos() {
        for (n, d) in [
            ("palabra.grabacion.muestra", json!({"sesion_id":"p","indice":0,"repeticion":1,"ok":true})),
            ("palabra.grabacion.muestra", json!({"sesion_id":"p","indice":1,"repeticion":0,"ok":true})),
            ("palabra.grabacion.muestra", json!({"sesion_id":"p","indice":1,"repeticion":1})),
            ("palabra.grabacion.muestra", json!({"sesion_id":"","indice":1,"repeticion":1,"ok":true})),
            ("palabra.grabacion.muestra", json!({"sesion_id":"p","indice":1,"repeticion":1,"ok":false,"motivo":""})),
            ("palabra.grabacion.fin", json!({"sesion_id":"p","n_positivos":-1,"n_negativos_s":3})),
            ("palabra.grabacion.fin", json!({"sesion_id":"p","n_positivos":4})),
            ("palabra.entrenamiento", json!({"fase":"","progreso":0.1})),
            ("palabra.entrenamiento", json!({"fase":"x","progreso":140})),
            ("palabra.modelo", json!({"ok":true,"activable":true})),
            ("palabra.modelo", json!({"ok":true,"metricas":{"recall_holdout":1.4,"falsos_h":0.1}})),
            ("palabra.modelo", json!({"ok":true,"metricas":{"recall_holdout":0.9,"falsos_h":-1}})),
            ("palabra.modelo", json!({"ok":"si"})),
        ] {
            assert!(parse_linea(&ev(n, d.clone())).is_err(), "{n} {d}");
        }
    }

    #[test]
    fn salida_y_respuestas() {
        assert_eq!(validar_set_despertar(&json!({"activo":true,"detector":"vosk","x":1})).unwrap(), json!({"activo":true}));
        assert!(validar_set_despertar(&json!({"activo":"si"})).is_err());
        assert!(validar_set_despertar(&json!({})).is_err());
        assert_eq!(validar_cancelar_palabra(&json!({"sesion_id":"pal-1","otro":2})).unwrap(), json!({"sesion_id":"pal-1"}));
        assert!(validar_cancelar_palabra(&json!({})).is_err());
        assert_eq!(normalizar_entrenar(&json!({"trabajo_id":"ent-1","x":1})).unwrap(), json!({"trabajo_id":"ent-1"}));
        assert!(normalizar_entrenar(&json!({})).is_err());
        assert_eq!(normalizar_estado_despertar(&json!({"activo":true,"detector":"propio","ultimo_ts":3})).unwrap(),
                   json!({"activo":true,"detector":"propio","disponible":true}));
        assert_eq!(normalizar_estado_despertar(&json!({"activo":false,"detector":null,"disponible":false})).unwrap(),
                   json!({"activo":false,"detector":null,"disponible":false}));
        assert!(normalizar_estado_despertar(&json!({"detector":"vosk"})).is_err());
        assert_eq!(normalizar_set_despertar(&json!({"activo":true})).unwrap(), json!({"activo":true}));
        assert_eq!(normalizar_borrar_muestras(&json!({"borradas":57})).unwrap(), json!({"borradas":57}));
        assert_eq!(normalizar_borrar_muestras(&json!({})).unwrap(), json!({}));
        assert_eq!(normalizar_borrar_muestras(&Value::Null).unwrap(), json!({}));
        let e = normalizar_estado_palabra(&json!({"modelo":{"ok":true,"metricas":{"recall_holdout":0.9,"falsos_h":0.3},"activable":true},
                                                  "muestras":{"n_positivos":42,"n_negativos_s":70},"entrenando":false})).unwrap();
        assert_eq!((e["modelo"]["activable"].as_bool(), e["muestras"]["n_positivos"].as_u64()), (Some(true), Some(42)));
        let e = normalizar_estado_palabra(&json!({"modelo":{"ok":true},"muestras":"x"})).unwrap();
        assert_eq!(e, json!({"modelo":null,"muestras":null,"entrenando":false}));
    }
}
