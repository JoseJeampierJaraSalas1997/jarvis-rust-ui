//! v1.13 — Equipo de especialistas (contrato app-v1 §v1.13). Cada especialista es un perfil de Hermes; Jarvis los coordina con dos
//! vías del router (`consultar_especialista`, `mesa_especialistas`) que corren como tareas en segundo plano (v1.12) y llevan el campo
//! `especialista` (consulta, o el que habla ahora en la mesa) y `especialistas` (mesa, 1–4).
//!
//! Aquí: validación de los ids y de la lista de la mesa (los usa `v112::TareaEv` y la normalización de `tarea.listar`), la respuesta de
//! `equipo.listar` (lo que sale va vacío) y los campos `icono`/`color` del nodo `especialista` de `memoria.grafo` (en lib.rs).
use super::{d_opt_txt, d_txt_lleno};
use serde_json::{json, Map, Value};

/// Estados de un especialista en `equipo.listar`.
pub const ESTADOS_ESPECIALISTA: &[&str] = &["libre", "trabajando", "en_cola"];
/// Vías del router de v1.13 (`turno.intencion.via`, `tarea.inicio.via`).
pub const VIAS_EQUIPO: &[&str] = &["consultar_especialista", "mesa_especialistas"];
/// Máximo de especialistas en una mesa (`EQUIPO_MESA_MAX` del backend).
pub const MESA_MAX: usize = 4;
const MAX_NOMBRE: usize = 60;
const MAX_ROL: usize = 160;
const MAX_ICONO: usize = 32;
const MAX_LISTA: usize = 64;

/// Id de perfil: `^[a-z0-9][a-z0-9_-]{0,63}$` (sin rutas, sin mayúsculas, sin espacios).
pub fn id_especialista_ok(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 64 && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'_' || *c == b'-')
}
/// Color `#rrggbb`.
pub fn color_ok(s: &str) -> bool { s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit()) }
/// Icono: una palabra (`grafico`, `megafono`, `lupa`…) de ≤ 32 caracteres, sin espacios ni caracteres de control.
pub fn icono_ok(s: &str) -> bool { !s.is_empty() && s.chars().count() <= MAX_ICONO && s.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-') }

/// `especialista` opcional (ausente o null → None; presente e inválido → error).
pub fn d_opt_especialista(d: &Value, c: &str) -> Result<Option<String>, String> {
    match d.get("especialista") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if id_especialista_ok(s) => Ok(Some(s.clone())),
        Some(_) => Err(format!("{c} especialista inválido")),
    }
}
/// `especialistas` opcional: lista de 1–4 ids válidos y distintos.
pub fn d_opt_especialistas(d: &Value, c: &str) -> Result<Option<Vec<String>>, String> {
    let a = match d.get("especialistas") {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::Array(a)) => a,
        Some(_) => return Err(format!("{c} especialistas no es una lista")),
    };
    if a.is_empty() || a.len() > MESA_MAX { return Err(format!("{c} especialistas: de 1 a {MESA_MAX}")); }
    let mut v: Vec<String> = vec![];
    for x in a {
        let s = x.as_str().filter(|s| id_especialista_ok(s)).ok_or(format!("{c} especialistas con un id inválido"))?;
        if v.iter().any(|y| y == s) { return Err(format!("{c} especialistas repetidos")); }
        v.push(s.to_string());
    }
    Ok(Some(v))
}
/// `via` opcional de `tarea.inicio` / `tarea_info`: slug corto (la UI conoce tarea_agente, recordar y las dos de v1.13).
pub fn d_opt_via(d: &Value, c: &str) -> Result<Option<String>, String> {
    match d_opt_txt(d, "via", c)?.map(str::trim) {
        None | Some("") => Ok(None),
        Some(v) if v.len() <= 40 && v.chars().all(|x| x.is_ascii_lowercase() || x.is_ascii_digit() || x == '_') => Ok(Some(v.into())),
        Some(_) => Err(format!("{c} via inválida")),
    }
}
/// Copia `especialista`, `especialistas` y `via` validados de `x` a `o` (para `tarea.listar`).
pub fn poner_equipo(o: &mut Map<String, Value>, x: &Value, c: &str) -> Result<(), String> {
    if let Some(e) = d_opt_especialista(x, c)? { o.insert("especialista".into(), e.into()); }
    if let Some(l) = d_opt_especialistas(x, c)? { o.insert("especialistas".into(), l.into()); }
    if let Some(v) = d_opt_via(x, c)? { o.insert("via".into(), v.into()); }
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------
// equipo.listar
// ---------------------------------------------------------------------------------------------------------------
fn linea(x: &Value, k: &str, c: &str, max: usize, lleno: bool) -> Result<String, String> {
    let t = if lleno { d_txt_lleno(x, k, c, usize::MAX)? } else { d_opt_txt(x, k, c)?.ok_or(format!("{c} sin {k}"))? };
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if lleno && t.is_empty() { return Err(format!("{c} {k} vacío")); }
    if t.chars().count() > max { return Err(format!("{c} {k} de más de {max} caracteres")); }
    Ok(t)
}
fn especialista(x: &Value, c: &str) -> Result<Value, String> {
    if !x.is_object() { return Err(format!("{c} elemento no es un objeto")); }
    let id = x.get("id").and_then(Value::as_str).filter(|s| id_especialista_ok(s)).ok_or(format!("{c} id inválido"))?;
    let icono = x.get("icono").and_then(Value::as_str).map(str::trim).filter(|s| icono_ok(s)).ok_or(format!("{c} {id} icono inválido"))?;
    let color = x.get("color").and_then(Value::as_str).filter(|s| color_ok(s)).ok_or(format!("{c} {id} color inválido"))?;
    let skills = x.get("skills").and_then(Value::as_u64).ok_or(format!("{c} {id} skills no es un entero >= 0"))?;
    let estado = x.get("estado").and_then(Value::as_str).filter(|s| ESTADOS_ESPECIALISTA.contains(s)).ok_or(format!("{c} {id} estado inválido"))?;
    let mut o = Map::new();
    o.insert("id".into(), id.into());
    o.insert("nombre".into(), linea(x, "nombre", c, MAX_NOMBRE, true)?.into());
    o.insert("rol".into(), linea(x, "rol", c, MAX_ROL, false)?.into());
    o.insert("icono".into(), icono.to_lowercase().into());
    o.insert("color".into(), color.to_lowercase().into());
    o.insert("skills".into(), skills.into());
    o.insert("estado".into(), estado.into());
    match x.get("tarea_id") {
        None | Some(Value::Null) => {}
        Some(Value::String(t)) if super::id_tarea_ok(t) && estado != "libre" => { o.insert("tarea_id".into(), t.as_str().into()); }
        Some(Value::String(_)) => {}   // libre con tarea_id: se ignora el id
        Some(_) => return Err(format!("{c} {id} tarea_id no es texto")),
    }
    Ok(Value::Object(o))
}
/// `equipo.listar` → `{especialistas: […]}` validado. La lista es obligatoria; un especialista mal formado (id con ruta, color que no
/// es `#rrggbb`, estado desconocido o ausente…) se descarta sin dejar el panel en blanco; ids repetidos: se queda el primero; ≤ 64.
pub fn normalizar_listar_equipo(d: &Value) -> Result<Value, String> {
    let c = "equipo.listar";
    let a = d.get("especialistas").and_then(Value::as_array).ok_or(format!("{c} sin especialistas (lista)"))?;
    let mut vistos = std::collections::HashSet::new();
    let v: Vec<Value> = a.iter().filter_map(|x| especialista(x, c).ok())
        .filter(|x| vistos.insert(x["id"].as_str().unwrap_or("").to_string())).take(MAX_LISTA).collect();
    Ok(json!({"especialistas": v}))
}
/// Descartados al normalizar (para el registro de depuración).
pub fn descartados_equipo(d: &Value) -> usize {
    let n = d.get("especialistas").and_then(Value::as_array).map_or(0, Vec::len);
    n.saturating_sub(normalizar_listar_equipo(d).map(|v| v["especialistas"].as_array().map_or(0, Vec::len)).unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{parse_linea, validar, Grafo, TareaEv, VIAS, TIPOS_NODO, normalizar_listar_tareas};

    // Fixtures REALES del backend (wt-app/jarvis/ipc/schema/fixtures). Otra ruta: JARVIS_FIXTURES=<dir>/validos.
    fn dir(sub: &str) -> std::path::PathBuf {
        let v = std::env::var("JARVIS_FIXTURES").map(std::path::PathBuf::from).unwrap_or_else(|_|
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../wt-app/jarvis/ipc/schema/fixtures/validos"));
        let d = if sub == "validos" { v } else { v.parent().unwrap().join(sub) };
        assert!(d.is_dir(), "no encuentro los fixtures del backend en {} (define JARVIS_FIXTURES)", d.display());
        d
    }
    fn fixture(sub: &str, n: &str) -> (crate::Sobre, Value) {
        let t = std::fs::read_to_string(dir(sub).join(n)).unwrap_or_else(|e| panic!("{n}: {e}"));
        let v: Value = serde_json::from_str(&t).unwrap();
        (serde_json::from_value(v.clone()).unwrap(), v)
    }
    fn lista(sub: &str, pref: &[&str]) -> Vec<String> {
        let mut v: Vec<_> = std::fs::read_dir(dir(sub)).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".json") && pref.iter().any(|p| n.starts_with(p))).collect();
        v.sort(); v
    }

    #[test]
    fn ids_colores_iconos() {
        for ok in ["analista-aybar", "ing-seguridad", "investigador", "a", "x_1", "0abc"] { assert!(id_especialista_ok(ok), "{ok}"); }
        for mal in ["", "../default", "Marketing", "-x", "_x", "con espacio", "a/b", &"a".repeat(65)] { assert!(!id_especialista_ok(mal), "{mal}"); }
        assert!(color_ok("#2563eb") && color_ok("#ABCDEF"));
        for mal in ["rojo", "#12345", "#1234567", "2563eb", "#gggggg"] { assert!(!color_ok(mal), "{mal}"); }
        assert!(icono_ok("megafono") && icono_ok("lupa") && !icono_ok("") && !icono_ok("dos palabras") && !icono_ok(&"x".repeat(33)));
    }

    #[test]
    fn fixtures_reales_equipo_y_tareas_validos() {
        // todos los eventos de tarea, turno.intencion de las vías nuevas y las resp de equipo/grafo/tareas parsean y validan
        let ns = lista("validos", &["evento.tarea.", "evento.turno.intencion.especialista", "evento.turno.intencion.mesa", "resp.equipo.",
                                    "cmd.equipo.", "resp.memoria.grafo.especialista", "resp.tarea.", "cmd.tarea.", "error.tarea."]);
        assert!(ns.len() >= 16, "pocos fixtures: {ns:?}");
        for n in &ns {
            let (_, v) = fixture("validos", n);
            let s = parse_linea(&v.to_string()).unwrap_or_else(|e| panic!("{n}: {e}"));
            validar(&s).unwrap_or_else(|e| panic!("{n}: {e}"));
            if s.tipo == "evento" && s.nombre.starts_with("tarea.") { assert!(TareaEv::desde(&s).is_some(), "{n}"); }
        }
        // consulta: especialista; mesa: especialistas + el que habla ahora
        let (s, _) = fixture("validos", "evento.tarea.inicio.especialista.json");
        let Some(TareaEv::Inicio(i)) = TareaEv::desde(&s) else { panic!() };
        assert_eq!((i.especialista.as_deref(), i.via.as_deref(), i.especialistas.as_ref()), (Some("investigador"), Some("consultar_especialista"), None));
        let (s, _) = fixture("validos", "evento.tarea.inicio.mesa.json");
        let Some(TareaEv::Inicio(i)) = TareaEv::desde(&s) else { panic!() };
        assert_eq!(i.especialistas.as_deref(), Some(&["analista-aybar".to_string(), "marketing".to_string()][..]));
        assert_eq!(i.via.as_deref(), Some("mesa_especialistas"));
        let (s, _) = fixture("validos", "evento.tarea.progreso.mesa.json");
        let Some(TareaEv::Progreso(p)) = TareaEv::desde(&s) else { panic!() };
        assert_eq!((p.especialista.as_deref(), p.especialistas.as_ref().map(Vec::len), p.detalle.as_deref()),
                   (Some("marketing"), Some(2), Some("Consultando a Marketing (2/2)")));
        let (s, _) = fixture("validos", "evento.tarea.fin.mesa.json");
        let Some(TareaEv::Fin(f)) = TareaEv::desde(&s) else { panic!() };
        assert_eq!(f.especialistas.as_ref().map(Vec::len), Some(2));
        assert!(f.texto_completo.as_deref().unwrap().contains("Acuerdos:") && f.resumen.starts_with("Conviene lanzar"));
        for n in ["evento.turno.intencion.especialista.json", "evento.turno.intencion.mesa.json"] {
            let (s, _) = fixture("validos", n);
            assert!(VIAS.contains(&s.datos["via"].as_str().unwrap()), "{n}");
        }
        // equipo.listar: los 3 especialistas pasan tal cual; vacío → lista vacía; lo que sale va vacío
        let (s, v) = fixture("validos", "resp.equipo.listar.json");
        let r = normalizar_listar_equipo(&s.datos).unwrap();
        assert_eq!(r["especialistas"], v["datos"]["especialistas"]);
        assert_eq!(r["especialistas"][0]["tarea_id"], "k-5e6f7a8b9c");
        assert_eq!(r["especialistas"][2].get("tarea_id"), None);
        let (s, _) = fixture("validos", "resp.equipo.listar.vacio.json");
        assert_eq!(normalizar_listar_equipo(&s.datos).unwrap(), json!({"especialistas": []}));
        // memoria.grafo con un especialista: icono y color llegan a la webview
        let (s, _) = fixture("validos", "resp.memoria.grafo.especialista.json");
        let g = Grafo::desde(&s.datos).unwrap();
        let e = g.nodos.iter().find(|n| n.tipo == "especialista").unwrap();
        assert_eq!((e.icono.as_deref(), e.color.as_deref(), e.etiqueta.as_str()), (Some("lupa"), Some("#16a34a"), "Investigador"));
        assert_eq!(g.aristas.len(), 2);
        assert!(TIPOS_NODO.contains(&"especialista"));
        // tarea.listar real: estado «ejecutando» (en_curso) y recientes con `estado` en vez de `resultado` NO se descartan
        let (s, _) = fixture("validos", "resp.tarea.listar.especialista.json");
        let r = normalizar_listar_tareas(&s.datos).unwrap();
        assert_eq!(r["en_curso"][0]["especialista"], "investigador");
        assert_eq!(r["en_curso"][0]["estado"], "en_curso");
        let (s, _) = fixture("validos", "resp.tarea.listar.json");
        let r = normalizar_listar_tareas(&s.datos).unwrap();
        assert_eq!((r["en_curso"].as_array().unwrap().len(), r["recientes"].as_array().unwrap().len()), (1, 1));
        assert_eq!(r["recientes"][0]["resultado"], "ok");
        assert_eq!(r["recientes"][0]["resumen"], "Tengo dos skills sobre reuniones.");
    }

    #[test]
    fn fixtures_reales_invalidos() {
        // eventos que la app rechaza (id con ruta, mesa de 5)
        for n in ["tarea_inicio_especialista_ruta.json", "tarea_inicio_mesa_cinco.json", "tarea_inicio_id_malo.json", "tarea_fin_resultado_desconocido.json",
                  "tarea_fin_sin_resumen.json", "tarea_progreso_fase_desconocida.json"] {
            let (_, v) = fixture("invalidos", n);
            let ok = parse_linea(&v.to_string());
            // fase desconocida: la app la muestra tal cual (el contrato no fija fases en la UI); el resto se rechaza
            if n == "tarea_progreso_fase_desconocida.json" { continue; }
            assert!(ok.is_err(), "{n} debió rechazarse");
        }
        // equipo.listar mal formado: el especialista se descarta (nunca se pinta un color o un estado desconocido)
        for n in ["equipo_listar_color_malo.json", "equipo_listar_estado_desconocido.json", "equipo_listar_sin_estado.json"] {
            let (s, _) = fixture("invalidos", n);
            assert_eq!(normalizar_listar_equipo(&s.datos).unwrap(), json!({"especialistas": []}), "{n}");
            assert_eq!(descartados_equipo(&s.datos), 1, "{n}");
        }
        // equipo.listar con datos: lo que sale hacia el backend va vacío (main.rs: `"equipo.listar" => json!({})`)
        let (s, _) = fixture("invalidos", "equipo_listar_con_datos.json");
        assert_eq!(s.datos, json!({"todos": true}));
        // una vía desconocida de turno.intencion no rompe la UI (se pinta genérica), pero no es una vía conocida
        let (s, v) = fixture("invalidos", "turno_intencion_via_equipo_desconocida.json");
        assert!(parse_linea(&v.to_string()).is_ok() && !VIAS.contains(&s.datos["via"].as_str().unwrap()));
    }

    #[test]
    fn listar_equipo_normaliza() {
        let r = normalizar_listar_equipo(&json!({"especialistas": [
            {"id":"marketing","nombre":"  Marketing  ","rol":"Campañas","icono":"Megafono","color":"#DB2777","skills":3,"estado":"en_cola","tarea_id":"k-5e6f7a8b9c","extra":1},
            {"id":"marketing","nombre":"Repetido","rol":"","icono":"x","color":"#000000","skills":0,"estado":"libre"},
            {"id":"lib","nombre":"Libre","rol":"","icono":"x","color":"#000000","skills":0,"estado":"libre","tarea_id":"k-1"},
            {"id":"sin-nombre","nombre":"  ","rol":"","icono":"x","color":"#000000","skills":0,"estado":"libre"},
            {"id":"neg","nombre":"N","rol":"","icono":"x","color":"#000000","skills":-1,"estado":"libre"},
            "texto"]})).unwrap();
        let e = r["especialistas"].as_array().unwrap();
        assert_eq!(e.len(), 2);
        assert_eq!(e[0], json!({"id":"marketing","nombre":"Marketing","rol":"Campañas","icono":"megafono","color":"#db2777","skills":3,"estado":"en_cola","tarea_id":"k-5e6f7a8b9c"}));
        assert_eq!(e[1].get("tarea_id"), None);
        assert!(normalizar_listar_equipo(&json!({})).is_err());
        assert!(normalizar_listar_equipo(&json!({"especialistas":"x"})).is_err());
        let muchos: Vec<Value> = (0..80).map(|i| json!({"id":format!("e{i}"),"nombre":"E","rol":"","icono":"x","color":"#000000","skills":0,"estado":"libre"})).collect();
        assert_eq!(normalizar_listar_equipo(&json!({"especialistas":muchos})).unwrap()["especialistas"].as_array().unwrap().len(), 64);
    }

    #[test]
    fn tareas_con_especialistas() {
        let ev = |n: &str, d: Value| json!({"v":1,"tipo":"evento","nombre":n,"seq":1,"datos":d}).to_string();
        for d in [json!({"tarea_id":"k-1","especialista":"Marketing"}), json!({"tarea_id":"k-1","especialista":3}),
                  json!({"tarea_id":"k-1","especialistas":[]}), json!({"tarea_id":"k-1","especialistas":["a","a"]}),
                  json!({"tarea_id":"k-1","especialistas":"a"}), json!({"tarea_id":"k-1","via":"con espacio"})] {
            assert!(parse_linea(&ev("tarea.inicio", d.clone())).is_err(), "{d}");
        }
        let s = parse_linea(&ev("tarea.progreso", json!({"tarea_id":"k-1","fase":"ejecutando","especialista":"ing-qa","especialistas":["ing-qa","producto"]}))).unwrap();
        let Some(TareaEv::Progreso(p)) = TareaEv::desde(&s) else { panic!() };
        assert_eq!(p.especialista.as_deref(), Some("ing-qa"));
        // tarea.listar: especialista(s) y vía pasan; un id inválido descarta el elemento
        let r = normalizar_listar_tareas(&json!({"en_curso":[
            {"tarea_id":"k-1","titulo":"Mesa","estado":"ejecutando","via":"mesa_especialistas","especialista":"marketing","especialistas":["analista-aybar","marketing"]},
            {"tarea_id":"k-2","titulo":"Mal","especialista":"../x"}],
            "recientes":[{"tarea_id":"k-3","titulo":"Inv","estado":"ok","resumen":"x","especialista":"investigador","via":"consultar_especialista"}]})).unwrap();
        assert_eq!(r["en_curso"].as_array().unwrap().len(), 1);
        assert_eq!(r["en_curso"][0]["especialistas"], json!(["analista-aybar","marketing"]));
        assert_eq!(r["en_curso"][0]["via"], "mesa_especialistas");
        assert_eq!((r["recientes"][0]["especialista"].as_str(), r["recientes"][0]["resultado"].as_str()), (Some("investigador"), Some("ok")));
        for v in VIAS_EQUIPO { assert!(VIAS.contains(v)); }
    }
}
