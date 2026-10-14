//! v1.17 — Control total en la app (contrato app-v1 §v1.17, «Protocolo v1.17»): tarjetas de OK de la web y del escritorio,
//! indicador «Jarvis está usando tu PC / tu Chrome» con «Parar» (`pc.cancelar`) y las acciones libres en el chat. Además, lo que
//! pidió Jeampier el 14/10: una sola instancia (relanzar = mostrar la ventana) y «Volver a encender Jarvis» si el backend se cayó.
//!
//! Lo que entra (validado en `v114.rs`, que ya admite `origen: web|escritorio`, `tipo`, `destino`, `pedido_por` y los pasos de
//! `ejecutor.accion`). Aquí:
//! - lo que sale: `pc.cancelar` va vacío; `web.clientes` y `escritorio.estado` también;
//! - las respuestas: `pc.cancelar` → `{cancelado: bool}`; `web.clientes` → `{clientes: […]}` (los mal formados se descartan; la URL
//!   solo se muestra si es http/https); `escritorio.estado` → `{extension, atspi, acciones}`;
//! - una sola instancia: ruta del socket (`$XDG_RUNTIME_DIR/jarvis/ui.sock` o `JARVIS_UI_INSTANCIA_SOCK`) y la línea del protocolo;
//! - el lanzador para «Volver a encender Jarvis» (`JARVIS_UI_LANZADOR` o `~/jarvis-personal/wt-app/scripts/jarvis-app`) y cuándo se
//!   da por apagado el backend (`backend_apagado`).
use super::v114::url_ok;
use serde_json::{json, Value};
use std::path::PathBuf;

/// Fallos seguidos de conexión al bus a partir de los cuales la app dice «Jarvis está apagado» (backoff 250 ms → 5 s: ~2 s).
pub const FALLOS_APAGADO: u32 = 3;
/// Entre dos «Volver a encender Jarvis» tiene que pasar al menos esto (doble clic, impaciencia).
pub const ENCENDER_MIN_S: u64 = 15;
/// Lo único que entiende el socket de instancia (una línea, ≤ 64 bytes).
pub const LINEA_MOSTRAR: &str = "mostrar";
const MAX_CLIENTES: usize = 20;

/// Ruta del socket de instancia única: `JARVIS_UI_INSTANCIA_SOCK` o `$XDG_RUNTIME_DIR/jarvis/ui.sock`.
pub fn ruta_instancia() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("JARVIS_UI_INSTANCIA_SOCK") { if !p.is_empty() { return Some(p.into()); } }
    std::env::var("XDG_RUNTIME_DIR").ok().filter(|r| !r.is_empty()).map(|rt| PathBuf::from(rt).join("jarvis/ui.sock"))
}
/// La segunda instancia manda `mostrar\n`; cualquier otra cosa se ignora.
pub fn linea_instancia(l: &str) -> Option<&'static str> { if l.trim() == LINEA_MOSTRAR { Some(LINEA_MOSTRAR) } else { None } }

/// Lanzador de «Volver a encender Jarvis»: `JARVIS_UI_LANZADOR` (pruebas: uno falso) o el de la app (`wt-app/scripts/jarvis-app`).
pub fn ruta_lanzador() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("JARVIS_UI_LANZADOR") { if !p.is_empty() { return Some(p.into()); } }
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join("jarvis-personal/wt-app/scripts/jarvis-app"))
}
/// ¿Se da por apagado el backend? Sin conexión y `fallos` reintentos fallidos seguidos.
pub fn backend_apagado(conectado: bool, fallos: u32) -> bool { !conectado && fallos >= FALLOS_APAGADO }

/// ¿Se puede lanzar ya? (`desde_ultimo_s` = None si nunca se lanzó).
pub fn puede_encender(conectado: bool, desde_ultimo_s: Option<u64>) -> Result<(), String> {
    if conectado { return Err("invalido: Jarvis ya está encendido".into()); }
    if desde_ultimo_s.is_some_and(|s| s < ENCENDER_MIN_S) { return Err("ocupado: ya lo estoy encendiendo".into()); }
    Ok(())
}

/// Respuesta de `pc.cancelar` → `{cancelado: bool}` (si falta, false).
pub fn normalizar_cancelar_pc(d: &Value) -> Value { json!({"cancelado": d.get("cancelado").and_then(Value::as_bool).unwrap_or(false)}) }

fn txt_corto(v: Option<&Value>, max: usize) -> Option<String> {
    let s = v?.as_str()?.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.is_empty() || s.chars().any(char::is_control) { return None; }
    Some(s.chars().take(max).collect())
}
/// `web.clientes` → `{clientes:[{cliente_id, perfil, nombre, enfocada, pestana?:{id, url?, titulo}}]}`. Uno sin `cliente_id`
/// `chrome:…` se descarta; la URL de la pestaña solo pasa si es http/https mostrable.
pub fn normalizar_clientes_web(d: &Value) -> Result<Value, String> {
    let a = d.get("clientes").and_then(Value::as_array).ok_or("web.clientes sin clientes (lista)")?;
    let v: Vec<Value> = a.iter().filter_map(|c| {
        let id = c.get("cliente_id")?.as_str()?;
        if !id.starts_with("chrome:") || id.len() > 120 || id.chars().any(char::is_control) { return None; }
        let mut o = json!({"cliente_id": id, "perfil": txt_corto(c.get("perfil"), 120), "nombre": txt_corto(c.get("nombre"), 120),
                           "enfocada": c.get("enfocada").and_then(Value::as_bool).unwrap_or(false)});
        if let Some(p) = c.get("pestana").filter(|p| p.is_object()) {
            let url = p.get("url").and_then(Value::as_str).filter(|u| url_ok(u));
            o["pestana"] = json!({"id": p.get("id").and_then(Value::as_i64), "url": url, "titulo": txt_corto(p.get("titulo"), 200)});
        }
        Some(o)
    }).take(MAX_CLIENTES).collect();
    Ok(json!({"clientes": v}))
}
/// `escritorio.estado` → `{extension, atspi, acciones}` (acciones: solo nombres cortos `[a-z_]`).
pub fn normalizar_estado_escritorio(d: &Value) -> Value {
    let acciones: Vec<&str> = d.get("acciones").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 32 && s.chars().all(|c| c.is_ascii_lowercase() || c == '_')).take(40).collect()).unwrap_or_default();
    json!({"extension": d.get("extension").and_then(Value::as_bool).unwrap_or(false),
           "atspi": d.get("atspi").and_then(Value::as_bool).unwrap_or(false), "acciones": acciones})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{parse_linea, validar, EjecutorEv};

    /// Fixtures REALES del backend v1.17: JARVIS_FIXTURES o el primero de wt-control / wt-app que traiga `ejecutor.solicitud.web`.
    fn dir() -> Option<std::path::PathBuf> {
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let cands: Vec<std::path::PathBuf> = match std::env::var("JARVIS_FIXTURES") {
            Ok(v) => vec![v.into()],
            Err(_) => ["../../../wt-control", "../../../wt-app"].iter().map(|r| base.join(r).join("jarvis/ipc/schema/fixtures/validos")).collect(),
        };
        cands.into_iter().find(|d| d.join("evento.ejecutor.solicitud.web.json").is_file())
    }
    fn leer(d: &std::path::Path, n: &str) -> Value { serde_json::from_str(&std::fs::read_to_string(d.join(n)).unwrap_or_else(|e| panic!("{n}: {e}"))).unwrap() }
    fn ev(n: &str, d: Value) -> String { json!({"v":1,"tipo":"evento","nombre":n,"seq":1,"datos":d}).to_string() }

    #[test]
    fn fixtures_reales_v117() {
        let Some(d) = dir() else {
            assert!(std::env::var("JARVIS_FIXTURES_OBLIGATORIOS").is_err(), "no hay fixtures v1.17 (define JARVIS_FIXTURES)");
            eprintln!("AVISO: sin fixtures reales de v1.17 — prueba omitida");
            return;
        };
        // tarjetas de OK de la web y del escritorio
        for (n, origen, destino) in [("evento.ejecutor.solicitud.web.json", "web", "Chrome · aybarsac.com · mail.google.com"),
                                     ("evento.ejecutor.solicitud.escritorio.json", "escritorio", "Ventana «Informe.odt» (LibreOffice Writer)")] {
            let s = parse_linea(&leer(&d, n).to_string()).unwrap_or_else(|e| panic!("{n}: {e}"));
            validar(&s).unwrap();
            let Some(EjecutorEv::Solicitud(x)) = EjecutorEv::desde(&s) else { panic!("{n}: no es una solicitud") };
            assert_eq!((x.origen.as_str(), x.tipo.as_deref(), x.destino.as_deref()), (origen, Some(origen), Some(destino)), "{n}");
            assert!(x.pedido_por.is_some() && !x.comando.is_empty() && x.caduca_ts.is_some(), "{n}");
        }
        let s = parse_linea(&leer(&d, "evento.ejecutor.solicitud.web.json").to_string()).unwrap();
        let Some(EjecutorEv::Solicitud(x)) = EjecutorEv::desde(&s) else { panic!() };
        assert_eq!((x.comando.as_str(), x.pedido_por.as_deref(), x.especialista.as_deref()), ("Clic en el botón «Enviar»", Some("hermes"), Some("secretario")));
        // las v1.14 siguen igual
        for n in ["evento.ejecutor.solicitud.json", "evento.ejecutor.solicitud.jarvis.json"] {
            let s = parse_linea(&leer(&d, n).to_string()).unwrap();
            let Some(EjecutorEv::Solicitud(x)) = EjecutorEv::desde(&s) else { panic!("{n}") };
            assert_eq!(x.tipo.as_deref(), Some("ejecutar"), "{n}");
        }
        // acciones libres: web y pasos de «usar la computadora»
        let s = parse_linea(&leer(&d, "evento.ejecutor.accion.web.json").to_string()).unwrap();
        let Some(EjecutorEv::Accion(a)) = EjecutorEv::desde(&s) else { panic!() };
        assert_eq!((a.tipo.as_str(), a.resumen.as_str(), a.paso), ("web", "Leí la página «Bandeja de entrada»", None));
        let s = parse_linea(&leer(&d, "evento.ejecutor.accion.paso.json").to_string()).unwrap();
        let Some(EjecutorEv::Accion(a)) = EjecutorEv::desde(&s) else { panic!() };
        assert_eq!((a.tipo.as_str(), a.paso, a.pasos_max), ("escritorio", Some(3), Some(25)));
        // pc.cancelar: sale vacío; la resp real se normaliza igual
        let c = leer(&d, "cmd.pc.cancelar.json");
        assert_eq!(c["datos"], json!({}));
        assert_eq!(normalizar_cancelar_pc(&leer(&d, "resp.pc.cancelar.json")["datos"]), json!({"cancelado": true}));
        // web.clientes y escritorio.estado
        let r = normalizar_clientes_web(&leer(&d, "resp.web.clientes.json")["datos"]).unwrap();
        assert_eq!(r["clientes"][0]["cliente_id"], "chrome:Profile 2");
        assert_eq!(r["clientes"][0]["pestana"]["url"], "https://ejemplo.com/");
        let e = normalizar_estado_escritorio(&leer(&d, "resp.escritorio.estado.json")["datos"]);
        assert_eq!((e["extension"].as_bool(), e["acciones"].as_array().unwrap().len()), (Some(true), 11));
        // todos los eventos v1.17 que la app puede ver pasan la validación general (los que no son para la app: sin efecto)
        for n in std::fs::read_dir(&d).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with("evento.") && n.ends_with(".json")) {
            let s = parse_linea(&leer(&d, &n).to_string()).unwrap_or_else(|e| panic!("{n}: {e}"));
            validar(&s).unwrap_or_else(|e| panic!("{n}: {e}"));
        }
    }

    #[test]
    fn solicitud_v117_campos() {
        let base = json!({"solicitud_id":"x-2b3c4d5e6f","nonce":"Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0LzXc","comando":"Enviar el formulario",
                          "carpeta":"Chrome · aybarsac.com","destino":"Chrome · aybarsac.com","motivo":"","origen":"web","tipo":"web","pedido_por":"jarvis"});
        let Some(EjecutorEv::Solicitud(x)) = EjecutorEv::desde(&parse_linea(&ev("ejecutor.solicitud", base.clone())).unwrap()) else { panic!() };
        assert_eq!((x.motivo.as_str(), x.medio_id), ("", None), "motivo vacío vale en web/escritorio");
        let mut m = base.clone(); m["medio_id"] = json!("m-0c0a000000000001"); m["tipo"] = json!("futuro");
        let Some(EjecutorEv::Solicitud(x)) = EjecutorEv::desde(&parse_linea(&ev("ejecutor.solicitud", m)).unwrap()) else { panic!() };
        assert_eq!((x.medio_id.as_deref(), x.tipo), (Some("m-0c0a000000000001"), None), "tipo desconocido se ignora");
        for (k, v) in [("medio_id", json!("/home/x/.ssh/id")), ("pedido_por", json!("web")), ("origen", json!("chrome")), ("comando", json!(""))] {
            let mut d = base.clone(); d[k] = v.clone();
            assert!(parse_linea(&ev("ejecutor.solicitud", d)).is_err(), "{k}={v}");
        }
        // motivo vacío en una de v1.14: se sigue rechazando
        let mut d = base.clone(); d["origen"] = json!("hermes");
        assert!(parse_linea(&ev("ejecutor.solicitud", d)).is_err());
        // destino con espacios raros: se normaliza y se recorta
        let mut d = base.clone(); d["destino"] = json!(format!("  Chrome   ·  {}", "x".repeat(400)));
        let Some(EjecutorEv::Solicitud(x)) = EjecutorEv::desde(&parse_linea(&ev("ejecutor.solicitud", d)).unwrap()) else { panic!() };
        assert!(x.destino.as_deref().unwrap().starts_with("Chrome · x") && x.destino.unwrap().chars().count() == 300);
    }

    #[test]
    fn accion_pasos() {
        let ok = |d: Value| match EjecutorEv::desde(&parse_linea(&ev("ejecutor.accion", d)).unwrap()) { Some(EjecutorEv::Accion(a)) => (a.paso, a.pasos_max), _ => panic!() };
        assert_eq!(ok(json!({"tipo":"escritorio","resumen":"Paso 1/25: x","paso":1,"pasos_max":25})), (Some(1), Some(25)));
        assert_eq!(ok(json!({"tipo":"escritorio","resumen":"x","paso":30,"pasos_max":25})), (None, None), "incoherentes: se ignoran");
        for d in [json!({"tipo":"web","resumen":"x","paso":"3"}), json!({"tipo":"web","resumen":"x","paso":0}), json!({"tipo":"web","resumen":"x","pasos_max":101})] {
            assert!(parse_linea(&ev("ejecutor.accion", d.clone())).is_err(), "{d}");
        }
        for t in ["web", "escritorio", "documento", "chrome"] { assert!(parse_linea(&ev("ejecutor.accion", json!({"tipo":t,"resumen":"x"}))).is_ok(), "{t}"); }
        assert!(parse_linea(&ev("ejecutor.accion", json!({"tipo":"raton","resumen":"x"}))).is_err());
    }

    #[test]
    fn respuestas_y_normalizacion() {
        assert_eq!(normalizar_cancelar_pc(&json!({})), json!({"cancelado": false}));
        assert_eq!(normalizar_cancelar_pc(&json!({"cancelado": "si"})), json!({"cancelado": false}));
        let r = normalizar_clientes_web(&json!({"clientes":[
            {"cliente_id":"chrome:Profile 2","perfil":"Profile 2","nombre":"aybarsac.com","enfocada":true,"pestana":{"id":3,"url":"javascript:alert(1)","titulo":"T"}},
            {"cliente_id":"gnome","perfil":"x"}, {"perfil":"sin id"}, "texto",
            {"cliente_id":"chrome:desconocido-1","perfil":null,"nombre":null,"enfocada":false}]})).unwrap();
        let c = r["clientes"].as_array().unwrap();
        assert_eq!(c.len(), 2);
        assert_eq!((c[0]["pestana"]["url"].clone(), c[0]["pestana"]["titulo"].clone()), (Value::Null, json!("T")));
        assert_eq!((c[1]["perfil"].clone(), c[1]["enfocada"].clone()), (Value::Null, json!(false)));
        assert!(normalizar_clientes_web(&json!({})).is_err());
        let e = normalizar_estado_escritorio(&json!({"extension":true,"acciones":["clic","../x","ventanas",3]}));
        assert_eq!(e, json!({"extension":true,"atspi":false,"acciones":["clic","ventanas"]}));
    }

    #[test]
    fn instancia_y_encender() {
        assert_eq!(linea_instancia("mostrar\n"), Some("mostrar"));
        assert_eq!(linea_instancia("mostrar; rm -rf ~"), None);
        assert_eq!(linea_instancia(""), None);
        assert!(!backend_apagado(true, 99) && !backend_apagado(false, FALLOS_APAGADO - 1) && backend_apagado(false, FALLOS_APAGADO));
        assert!(puede_encender(true, None).unwrap_err().starts_with("invalido"));
        assert!(puede_encender(false, Some(3)).unwrap_err().starts_with("ocupado"));
        assert!(puede_encender(false, Some(ENCENDER_MIN_S)).is_ok() && puede_encender(false, None).is_ok());
    }
}
