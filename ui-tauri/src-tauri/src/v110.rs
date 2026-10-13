//! v1.10 — Elegir las carpetas del estudio y flujos de trabajo (contrato app-v1 §v1.10 A y B).
//! Validación ligera de lo que entra (eventos y `resp`) y filtro de lo que sale hacia el backend (`enviar_cmd`).
use super::{d_opt_txt, d_txt, d_txt_lleno, id_artefacto, id_corto};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;

// ---------------------------------------------------------------------------------------------------------------
// A. Estudio por carpetas
// ---------------------------------------------------------------------------------------------------------------
/// Máximo de carpetas que la UI lista (el resto se descarta).
pub const MAX_CARPETAS: usize = 200;
/// Máximo de nombres de proyecto por carpeta (contrato: ≤ 8).
pub const MAX_PROYECTOS_CARPETA: usize = 8;

/// Ruta de carpeta RELATIVA a `~` (`Documentos`, `Proyectos/pagos`; `.` = archivos sueltos de `~`): sin `/` inicial, `~`,
/// `..`, segmentos vacíos ni caracteres de control.
pub fn ruta_relativa_carpeta(r: &str) -> bool {
    if r == "." { return true; }
    !r.is_empty() && r.chars().count() <= 1024 && !r.starts_with('/') && !r.starts_with('~') && !r.ends_with('/')
        && !r.split('/').any(|x| x.is_empty() || x == ".." || x == ".") && !r.chars().any(char::is_control)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CarpetaEstudio { pub ruta: String, pub n_archivos: u64, pub bytes: u64, pub n_proyectos: u64, pub proyectos: Vec<String>, pub seleccionada: bool }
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
        let seleccionada = match d.get("seleccionada") { None | Some(Value::Null) => false, Some(v) => v.as_bool().ok_or(format!("{c} seleccionada no es bool"))? };
        Ok(CarpetaEstudio { ruta: ruta.into(), n_archivos: u("n_archivos")?, bytes: u("bytes")?, n_proyectos, proyectos, seleccionada })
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

// ---------------------------------------------------------------------------------------------------------------
// B. Flujos de trabajo
// ---------------------------------------------------------------------------------------------------------------
/// Acciones de un paso: una vía existente del router (contrato §v1.10 B).
pub const ACCIONES_FLUJO: &[&str] = &["buscar_web", "tarea_agente", "crear_artefacto", "delegar_desarrollo", "info_sistema", "cambiar_ajuste",
                                      "ver_pantalla", "recordar", "consultar_conocimiento", "reunion_iniciar", "conversar"];
pub const TIPOS_PARAMETRO: &[&str] = &["texto", "numero", "fecha", "opcion"];
pub const ESTADOS_PASO: &[&str] = &["pendiente", "en_curso", "esperando_confirmacion", "hecho", "error", "omitido"];
pub const RESULTADOS_FLUJO: &[&str] = &["ok", "parcial", "cancelado", "error"];
pub const MAX_PASOS: usize = 40;
pub const MAX_PARAMETROS: usize = 12;
pub const MAX_FRASES: usize = 20;
pub const MAX_FLUJOS: usize = 300;

fn txt_limpio(s: &str) -> String { s.split_whitespace().collect::<Vec<_>>().join(" ") }
/// Texto multilínea (instrucciones, descripción): sin controles salvo `\n`/`\t`, recortado.
fn multilinea(d: &Value, k: &str, c: &str, min: usize, max: usize) -> Result<String, String> {
    let t = match d.get(k) { None | Some(Value::Null) if min == 0 => "", _ => d_txt(d, k, c)? }.trim();
    let n = t.chars().count();
    if n < min || n > max { return Err(format!("{c} {k} con {n} caracteres ({min}..{max})")); }
    if t.chars().any(|x| x.is_control() && x != '\n' && x != '\t') { return Err(format!("{c} {k} con caracteres de control")); }
    Ok(t.into())
}
/// Nombre de parámetro (se usa en las plantillas `{nombre}`): letras/dígitos (también acentuados) o `_`, 1..40.
pub fn nombre_parametro(s: &str) -> bool { !s.is_empty() && s.chars().count() <= 40 && s.chars().all(|c| c.is_alphanumeric() || c == '_') }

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
/// Fecha de creación/actualización: segundos UNIX o texto ISO corto; otra cosa → null.
fn marca_tiempo(d: &Value, k: &str) -> Value {
    match d.get(k) {
        Some(v @ Value::Number(n)) if n.as_f64().is_some_and(|x| x.is_finite() && x >= 0.0) => v.clone(),
        Some(Value::String(s)) if !s.is_empty() && s.len() <= 40 && !s.chars().any(char::is_control) => json!(s),
        _ => Value::Null,
    }
}
impl Flujo {
    /// Valida un flujo completo (borrador, `flujo.leer` y el editado que sale en `flujo.guardar`).
    pub fn desde(d: &Value) -> Result<Flujo, String> {
        let c = "flujo";
        if !d.is_object() { return Err(format!("{c} no es un objeto")); }
        let nombre = txt_limpio(d_txt_lleno(d, "nombre", c, 120)?);
        let descripcion = multilinea(d, "descripcion", c, 0, 1000)?;
        let fr = lista(d, "frases", c)?;
        if fr.len() > MAX_FRASES { return Err(format!("{c} con más de {MAX_FRASES} frases")); }
        let mut vistas = HashSet::new();
        let frases = fr.iter().map(|x| x.as_str().map(txt_limpio).filter(|s| !s.is_empty() && s.chars().count() <= 200 && !s.chars().any(char::is_control))
            .ok_or(format!("{c} frase vacía, larga o que no es texto"))).collect::<Result<Vec<_>, String>>()?
            .into_iter().filter(|s| vistas.insert(s.to_lowercase())).collect();
        let ps = lista(d, "parametros", c)?;
        if ps.len() > MAX_PARAMETROS { return Err(format!("{c} con más de {MAX_PARAMETROS} parámetros")); }
        let mut nombres = HashSet::new();
        let mut parametros = vec![];
        for p in ps {
            let cp = "flujo.parametros";
            let nombre = d_txt(p, "nombre", cp)?.trim();
            if !nombre_parametro(nombre) || !nombres.insert(nombre.to_string()) { return Err(format!("{cp} nombre inválido o repetido")); }
            let pregunta = txt_limpio(d_txt_lleno(p, "pregunta", cp, 300)?);
            let tipo = d_opt_txt(p, "tipo", cp)?.unwrap_or("texto");
            if !TIPOS_PARAMETRO.contains(&tipo) { return Err(format!("{cp} tipo inválido {tipo}")); }
            let opciones = lista(p, "opciones", cp)?.iter().map(|o| o.as_str().map(txt_limpio).filter(|s| !s.is_empty() && s.chars().count() <= 100)
                .ok_or(format!("{cp} opción inválida"))).collect::<Result<Vec<_>, String>>()?;
            if opciones.len() > 20 { return Err(format!("{cp} con más de 20 opciones")); }
            if tipo == "opcion" && opciones.is_empty() { return Err(format!("{cp} de tipo opcion sin opciones")); }
            parametros.push(ParametroFlujo { nombre: nombre.into(), pregunta, tipo: tipo.into(), opciones: if tipo == "opcion" { opciones } else { vec![] } });
        }
        let pa = lista(d, "pasos", c)?;
        if pa.is_empty() || pa.len() > MAX_PASOS { return Err(format!("{c} con {} pasos (1..{MAX_PASOS})", pa.len())); }
        let mut ids = HashSet::new();
        let mut pasos = vec![];
        for p in pa {
            let cp = "flujo.pasos";
            let id = d_txt(p, "id", cp)?.trim();
            if !id_corto(id) || !ids.insert(id.to_string()) { return Err(format!("{cp} id inválido o repetido")); }
            let accion = d_txt(p, "accion", cp)?.trim();
            if !ACCIONES_FLUJO.contains(&accion) { return Err(format!("{cp} acción desconocida {accion}")); }
            let confirmar = match p.get("confirmar") { None | Some(Value::Null) => false, Some(v) => v.as_bool().ok_or(format!("{cp} confirmar no es bool"))? };
            pasos.push(PasoFlujo { id: id.into(), titulo: txt_limpio(d_txt_lleno(p, "titulo", cp, 200)?), accion: accion.into(),
                                   instruccion: multilinea(p, "instruccion", cp, 1, 4000)?, confirmar });
        }
        Ok(Flujo { nombre, descripcion, frases, parametros, pasos, creado: marca_tiempo(d, "creado"), actualizado: marca_tiempo(d, "actualizado") })
    }
}
/// Id de flujo (slug del archivo) o de ejecución: `[A-Za-z0-9_.-]{1,128}`.
fn d_id_flujo(d: &Value, k: &str, c: &str) -> Result<String, String> {
    let v = d_txt(d, k, c)?.trim();
    if !id_artefacto(v) { return Err(format!("{c} {k} inválido")); }
    Ok(v.into())
}

/// `flujo.borrador {flujo_id, flujo}`: Jarvis armó un flujo tras la entrevista; solo se guarda con `flujo.guardar`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BorradorFlujo { pub flujo_id: String, pub flujo: Flujo }
/// `flujo.progreso {ejecucion_id, flujo, paso_id, titulo, estado, detalle?}` (+ `indice`/`total` opcionales).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ProgresoFlujo { pub ejecucion_id: String, pub flujo: String, pub paso_id: String, pub titulo: String, pub estado: String,
                           #[serde(skip_serializing_if = "Option::is_none")] pub detalle: Option<String>,
                           #[serde(skip_serializing_if = "Option::is_none")] pub indice: Option<u64>,
                           #[serde(skip_serializing_if = "Option::is_none")] pub total: Option<u64> }
impl ProgresoFlujo {
    pub fn desde(d: &Value) -> Result<ProgresoFlujo, String> {
        let c = "flujo.progreso";
        let estado = d_txt(d, "estado", c)?;
        if !ESTADOS_PASO.contains(&estado) { return Err(format!("{c} estado inválido {estado}")); }
        let paso_id = d_txt(d, "paso_id", c)?.trim();
        if !id_corto(paso_id) { return Err(format!("{c} paso_id inválido")); }
        let detalle = d_opt_txt(d, "detalle", c)?.map(txt_limpio).filter(|s| !s.is_empty()).map(|s| s.chars().take(500).collect());
        let n = |k: &str| d.get(k).and_then(|v| v.as_u64());
        let (indice, total) = (n("indice"), n("total"));
        if let (Some(i), Some(t)) = (indice, total) { if i > t { return Err(format!("{c} indice > total")); } }
        Ok(ProgresoFlujo { ejecucion_id: d_id_flujo(d, "ejecucion_id", c)?, flujo: txt_limpio(d_txt_lleno(d, "flujo", c, 160)?), paso_id: paso_id.into(),
                           titulo: txt_limpio(d_txt_lleno(d, "titulo", c, 200)?), estado: estado.into(), detalle, indice, total })
    }
}
/// `flujo.fin {ejecucion_id, resultado, resumen}`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FinFlujo { pub ejecucion_id: String, pub resultado: String, pub resumen: String }
impl FinFlujo {
    pub fn desde(d: &Value) -> Result<FinFlujo, String> {
        let c = "flujo.fin";
        let resultado = d_txt(d, "resultado", c)?;
        if !RESULTADOS_FLUJO.contains(&resultado) { return Err(format!("{c} resultado inválido {resultado}")); }
        Ok(FinFlujo { ejecucion_id: d_id_flujo(d, "ejecucion_id", c)?, resultado: resultado.into(), resumen: multilinea(d, "resumen", c, 0, 8000)? })
    }
}
/// Eventos `flujo.*`.
#[derive(Debug, Clone, PartialEq)]
pub enum FlujoEv { Borrador(BorradorFlujo), Progreso(ProgresoFlujo), Fin(FinFlujo) }
impl FlujoEv {
    pub fn validar(nombre: &str, d: &Value) -> Result<Option<FlujoEv>, String> {
        Ok(Some(match nombre {
            "flujo.borrador" => {
                let c = "flujo.borrador";
                FlujoEv::Borrador(BorradorFlujo { flujo_id: d_id_flujo(d, "flujo_id", c)?, flujo: Flujo::desde(d.get("flujo").unwrap_or(&Value::Null))? })
            }
            "flujo.progreso" => FlujoEv::Progreso(ProgresoFlujo::desde(d)?),
            "flujo.fin" => FlujoEv::Fin(FinFlujo::desde(d)?),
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
        let n_pasos = d.get("n_pasos").and_then(|v| v.as_u64()).ok_or(format!("{c} sin n_pasos (entero)"))?;
        Ok(ResumenFlujo { flujo_id: d_id_flujo(d, "flujo_id", c)?, nombre: txt_limpio(d_txt_lleno(d, "nombre", c, 120)?),
                          descripcion: multilinea(d, "descripcion", c, 0, 1000)?, n_pasos, frases })
    }
}
/// `resp` de `flujo.listar` → `{"flujos":[…]}` (las entradas mal formadas o repetidas se descartan, ordenadas por nombre).
pub fn normalizar_flujos(d: &Value) -> Result<Value, String> {
    let l = d.get("flujos").and_then(|v| v.as_array()).ok_or("flujo.listar sin flujos (lista)")?;
    let mut vistos = HashSet::new();
    let mut v: Vec<ResumenFlujo> = l.iter().filter_map(|x| ResumenFlujo::desde(x).ok()).filter(|f| vistos.insert(f.flujo_id.clone())).collect();
    v.sort_by(|a, b| a.nombre.to_lowercase().cmp(&b.nombre.to_lowercase()));
    v.truncate(MAX_FLUJOS);
    Ok(json!({"flujos": v}))
}
/// `resp` de `flujo.leer` → `{flujo_id, flujo}` (acepta `{flujo_id, flujo}` o el flujo directamente).
pub fn normalizar_leer_flujo(d: &Value, flujo_id: &str) -> Result<Value, String> {
    let f = d.get("flujo").filter(|v| v.is_object()).unwrap_or(d);
    Ok(json!({"flujo_id": d.get("flujo_id").and_then(|v| v.as_str()).filter(|s| id_artefacto(s)).unwrap_or(flujo_id), "flujo": Flujo::desde(f)?}))
}
/// Datos de `flujo.leer`, `flujo.borrar` y `flujo.ejecutar`: solo `flujo_id`.
pub fn validar_id_flujo(d: &Value, c: &str) -> Result<Value, String> { Ok(json!({"flujo_id": d_id_flujo(d, "flujo_id", c)?})) }
/// Datos de `flujo.cancelar`: solo `ejecucion_id`.
pub fn validar_cancelar_flujo(d: &Value) -> Result<Value, String> { Ok(json!({"ejecucion_id": d_id_flujo(d, "ejecucion_id", "flujo.cancelar")?})) }
/// Datos de `flujo.guardar`: `flujo_id`, `aprobado` explícito y, solo al aprobar, el `flujo` editado (validado y normalizado).
pub fn validar_guardar_flujo(d: &Value) -> Result<Value, String> {
    let c = "flujo.guardar";
    let flujo_id = d_id_flujo(d, "flujo_id", c)?;
    let aprobado = d.get("aprobado").and_then(|v| v.as_bool()).ok_or(format!("{c} sin aprobado (bool)"))?;
    let mut out = json!({"flujo_id": flujo_id, "aprobado": aprobado});
    if aprobado {
        if let Some(f) = d.get("flujo").filter(|v| !v.is_null()) {
            let mut f = serde_json::to_value(Flujo::desde(f)?).map_err(|e| e.to_string())?;
            if let Some(o) = f.as_object_mut() { o.remove("creado"); o.remove("actualizado"); }   // las fechas las pone el backend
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

    #[test]
    fn flujos_eventos() {
        let s = parse_linea(&ev("flujo.borrador", json!({"flujo_id":"cierre-del-dia","flujo":flujo_ok()}))).unwrap();
        let Some(Aviso::Flujo(FlujoEv::Borrador(b))) = SesionF1::default().procesar(&s).pop() else { panic!() };
        assert_eq!((b.flujo.pasos.len(), b.flujo.parametros[1].opciones.len(), b.flujo.pasos[1].confirmar), (2, 2, true));
        let malos = [("nombre", json!("")), ("pasos", json!([])), ("frases", json!("x")),
                     ("parametros", json!([{"nombre":"a b","pregunta":"?","tipo":"texto"}])),
                     ("parametros", json!([{"nombre":"x","pregunta":"?","tipo":"opcion"}])),
                     ("parametros", json!([{"nombre":"x","pregunta":"?","tipo":"color"}])),
                     ("pasos", json!([{"id":"p1","titulo":"t","accion":"rm_rf","instruccion":"x"}])),
                     ("pasos", json!([{"id":"p1","titulo":"t","accion":"conversar","instruccion":""}])),
                     ("pasos", json!([{"id":"p1","titulo":"t","accion":"conversar","instruccion":"x"},{"id":"p1","titulo":"u","accion":"conversar","instruccion":"y"}]))];
        for (k, v) in malos {
            let mut f = flujo_ok(); f[k] = v.clone();
            assert!(parse_linea(&ev("flujo.borrador", json!({"flujo_id":"x","flujo":f}))).is_err(), "{k}={v}");
        }
        assert!(parse_linea(&ev("flujo.borrador", json!({"flujo_id":"../x","flujo":flujo_ok()}))).is_err());
        let p = json!({"ejecucion_id":"fe-1","flujo":"Cierre del día","paso_id":"p1","titulo":"Revisar pendientes","estado":"en_curso","detalle":"Buscando…"});
        let s = parse_linea(&ev("flujo.progreso", p.clone())).unwrap();
        assert!(matches!(FlujoEv::desde(&s), Some(FlujoEv::Progreso(ProgresoFlujo { ref estado, .. })) if estado == "en_curso"));
        for e in ESTADOS_PASO { let mut q = p.clone(); q["estado"] = json!(e); assert!(parse_linea(&ev("flujo.progreso", q)).is_ok(), "{e}"); }
        for (k, v) in [("estado", json!("corriendo")), ("ejecucion_id", json!("")), ("paso_id", json!("p 1")), ("titulo", json!(""))] {
            let mut q = p.clone(); q[k] = v; assert!(parse_linea(&ev("flujo.progreso", q)).is_err(), "{k}");
        }
        let s = parse_linea(&ev("flujo.fin", json!({"ejecucion_id":"fe-1","resultado":"parcial","resumen":"Hice 4 de 5 pasos."}))).unwrap();
        assert!(matches!(FlujoEv::desde(&s), Some(FlujoEv::Fin(FinFlujo { ref resultado, .. })) if resultado == "parcial"));
        assert!(parse_linea(&ev("flujo.fin", json!({"ejecucion_id":"fe-1","resultado":"quizas","resumen":""}))).is_err());
        // suscripción, vías y atención
        assert!(cmd_hola().contains("\"flujo.*\""));
        for v in ["flujo_crear", "flujo_ejecutar", "flujo_listar", "flujo_editar"] { assert!(VIAS.contains(&v), "{v}"); }
        assert!(TIPOS_ATENCION.contains(&"flujo"));
    }

    #[test]
    fn flujos_comandos() {
        let l = normalizar_flujos(&json!({"flujos":[{"flujo_id":"zeta","nombre":"Zeta","descripcion":"","n_pasos":2,"frases":["z"]},
            {"flujo_id":"cierre","nombre":"Cierre del día","descripcion":"d","n_pasos":5,"frases":["cierre del día"]},
            {"flujo_id":"cierre","nombre":"Repetido","descripcion":"","n_pasos":1,"frases":[]},
            {"flujo_id":"malo","nombre":"","n_pasos":1}]})).unwrap();
        let ids: Vec<&str> = l["flujos"].as_array().unwrap().iter().map(|x| x["flujo_id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["cierre", "zeta"]);
        assert!(normalizar_flujos(&json!({})).is_err());
        let r = normalizar_leer_flujo(&flujo_ok(), "cierre").unwrap();
        assert_eq!(r["flujo_id"], "cierre");
        assert_eq!(normalizar_leer_flujo(&json!({"flujo_id":"otro","flujo":flujo_ok()}), "cierre").unwrap()["flujo_id"], "otro");
        assert_eq!(validar_id_flujo(&json!({"flujo_id":"cierre","x":1}), "flujo.borrar").unwrap(), json!({"flujo_id":"cierre"}));
        assert!(validar_id_flujo(&json!({"flujo_id":"a/b"}), "flujo.leer").is_err());
        assert_eq!(validar_cancelar_flujo(&json!({"ejecucion_id":"fe-1"})).unwrap(), json!({"ejecucion_id":"fe-1"}));
        // guardar: el flujo editado solo sale al aprobar, validado y sin las fechas
        let g = validar_guardar_flujo(&json!({"flujo_id":"cierre","aprobado":true,"flujo":flujo_ok(),"otro":1})).unwrap();
        assert_eq!(g["flujo"]["pasos"].as_array().unwrap().len(), 2);
        assert!(g["flujo"].get("creado").is_none() && g.get("otro").is_none());
        assert_eq!(validar_guardar_flujo(&json!({"flujo_id":"cierre","aprobado":false,"flujo":flujo_ok()})).unwrap(), json!({"flujo_id":"cierre","aprobado":false}));
        let mut malo = flujo_ok(); malo["pasos"][0]["accion"] = json!("borrar_todo");
        assert!(validar_guardar_flujo(&json!({"flujo_id":"cierre","aprobado":true,"flujo":malo})).is_err());
        assert!(validar_guardar_flujo(&json!({"flujo_id":"cierre"})).is_err());
    }
}
