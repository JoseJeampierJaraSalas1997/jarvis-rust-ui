//! Jarvis (app de escritorio): el núcleo Rust habla bus-v1 (Unix socket JSONL) o el simulador interno
//! y reenvía a la webview; la webview manda comandos con `enviar_cmd`.
//! Variables: JARVIS_BUS_SOCK=<ruta>, JARVIS_UI_SIM=1 (conversación simulada) | ciclo (turnos en bucle, para medir)
//! | modulos, JARVIS_UI_DEBUG=1 (HUD de fps/latencia), JARVIS_UI_CAPTURA=<ruta.ppm> (captura de la ventana tras
//! el primer turno, o a los JARVIS_UI_CAPTURA_MS ms; solo pruebas), JARVIS_UI_AUTOTEST=<texto> (la UI envía ese texto al conectar, solo pruebas).
//! WEBKIT_DISABLE_DMABUF_RENDERER: si no viene definida, la app la pone a 1 antes de iniciar GTK (ver `ui_core::estabilidad`).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, State};
use ui_core::*;
/// v1.16: ventana flotante `holo` y protocolo `jarvis-medio://`.
mod holo;
/// v1.17: una sola instancia (`ui.sock`), soltar el candado del lanzador y «Volver a encender Jarvis».
mod instancia;

#[derive(Clone, serde::Serialize)]
struct Evento { sobre: Sobre, t_recv_ns: u64, t_emit_ns: u64 }

enum Modo { Bus(Arc<Conexion>), Sim(Arc<Mutex<Sim>>), Modulos }
struct App { modo: Modo }
/// v1.17: cuándo se lanzó por última vez «Volver a encender Jarvis».
struct Encendido(Mutex<Option<Instant>>);
/// La app se está cerrando: una caída del proceso web ya no se recarga (ver `vigilar_proceso_web`).
static SALIENDO: AtomicBool = AtomicBool::new(false);

fn env_si(k: &str) -> bool { matches!(std::env::var(k).as_deref(), Ok("1") | Ok("true") | Ok("si") | Ok("sí")) }

#[tauri::command]
fn qs() -> String { std::env::var("JARVIS_UI_QS").unwrap_or_default() }

#[tauri::command]
fn config(app: State<'_, App>) -> Value {
    let modo = match app.modo { Modo::Bus(_) => "bus", Modo::Sim(_) => "sim", Modo::Modulos => "modulos" };
    json!({"modo": modo, "debug": env_si("JARVIS_UI_DEBUG"), "version": env!("CARGO_PKG_VERSION"),
           "autotest": std::env::var("JARVIS_UI_AUTOTEST").ok(), "debug_text": env_si("JARVIS_DEBUG_TEXT"), "captura": std::env::var("JARVIS_UI_CAPTURA").is_ok(), "reducir_animaciones": env_si("JARVIS_UI_REDUCIR_ANIMACIONES"),
           "captura_ms": std::env::var("JARVIS_UI_CAPTURA_MS").ok().and_then(|v| v.parse::<u64>().ok())})
}

#[tauri::command]
fn estado_conexion(app: State<'_, App>) -> bool {
    match &app.modo { Modo::Bus(c) => c.conectado(), _ => true }
}

/// Manda un comando al backend (o al simulador) y espera su `resp`/`error` (timeout 5 s).
/// Error: `"<codigo>: <mensaje>"` (`desconectado`, `timeout`, `ocupado`, `invalido`, `desconocido`…).
#[tauri::command]
async fn enviar_cmd(app: State<'_, App>, nombre: String, datos: Value) -> Result<Value, String> {
    // v1.4: lo que sale hacia la delegación se revisa aquí (solo los campos del contrato; nonce y aprobado explícitos)
    let datos = match nombre.as_str() {
        "delegacion.responder" => validar_responder(&datos).map_err(|e| format!("invalido: {e}"))?,
        "delegacion.cancelar" => validar_cancelar_deleg(&datos).map_err(|e| format!("invalido: {e}"))?,
        "delegacion.listar" | "proyectos.listar" => json!({}),
        // v1.7: a la eliminación solo salen solicitud_id, nonce y aprobado explícito (nunca rutas)
        "archivos.eliminar.responder" => validar_responder_eliminar(&datos).map_err(|e| format!("invalido: {e}"))?,
        // v1.8: a la reunión solo sale el título (opcional); terminar / estado / notas van vacíos
        "reunion.iniciar" => validar_iniciar_reunion(&datos).map_err(|e| format!("invalido: {e}"))?,
        "reunion.terminar" | "reunion.estado" | "reunion.notas" => json!({}),
        // v1.9: artefactos (solo el id), respuesta a una pregunta (id + respuesta), ajustes y estudio (id, nonce y aprobado)
        "artefacto.listar" | "estudio.estado" | "estudio.pausar" | "estudio.reanudar" | "estudio.cancelar" => json!({}),
        "artefacto.leer" => validar_leer_artefacto(&datos).map_err(|e| format!("invalido: {e}"))?,
        "pregunta.responder" => validar_responder_pregunta(&datos).map_err(|e| format!("invalido: {e}"))?,
        "sistema.cambio.responder" => validar_responder_solicitud(&datos, &nombre).map_err(|e| format!("invalido: {e}"))?,
        // v1.10: el estudio admite además las carpetas elegidas (rutas relativas a ~); flujos: solo ids y el flujo editado validado
        "estudio.responder" => validar_responder_estudio(&datos).map_err(|e| format!("invalido: {e}"))?,
        "flujo.listar" | "flujo.estado" => json!({}),
        "flujo.leer" | "flujo.ejecutar" => validar_id_flujo(&datos, &nombre).map_err(|e| format!("invalido: {e}"))?,
        // borrar en dos fases: {flujo_id} pide la solicitud; {solicitud_id, nonce, aprobado} la confirma desde la tarjeta
        "flujo.borrar" => validar_borrar_flujo(&datos).map_err(|e| format!("invalido: {e}"))?,
        "flujo.guardar" => validar_guardar_flujo(&datos).map_err(|e| format!("invalido: {e}"))?,
        "flujo.cancelar" => validar_cancelar_flujo(&datos).map_err(|e| format!("invalido: {e}"))?,
        // v1.11: grabación, entrenamiento, borrado y estado van vacíos; despertar.set solo {activo}; cancelar solo el sesion_id
        "palabra.entrenar" | "palabra.muestras.borrar" | "palabra.estado" | "despertar.estado" => json!({}),
        // v1.11.1: iniciar solo lleva el modo (auto | ptt); pausar y reanudar van vacíos
        "palabra.grabacion.iniciar" => validar_iniciar_palabra(&datos).map_err(|e| format!("invalido: {e}"))?,
        "palabra.grabacion.pausar" | "palabra.grabacion.reanudar" => json!({}),
        "palabra.grabacion.cancelar" => validar_cancelar_palabra(&datos).map_err(|e| format!("invalido: {e}"))?,
        "despertar.set" => validar_set_despertar(&datos).map_err(|e| format!("invalido: {e}"))?,
        // v1.12: listar va vacío; cancelar solo lleva el tarea_id
        "tarea.listar" => json!({}),
        "tarea.cancelar" => validar_cancelar_tarea(&datos).map_err(|e| format!("invalido: {e}"))?,
        // v1.13: equipo.listar va vacío
        "equipo.listar" => json!({}),
        // v1.14: ejecutor — responder solo {solicitud_id, nonce, aprobar}; procesos vacío; el resto solo {proceso_id}
        "ejecutor.responder" => validar_responder_ejecutor(&datos).map_err(|e| format!("invalido: {e}"))?,
        "ejecutor.procesos" => json!({}),
        "ejecutor.detener" | "ejecutor.suscribir" | "ejecutor.desuscribir" | "ejecutor.abrir_url" =>
            validar_id_proceso(&datos, &nombre).map_err(|e| format!("invalido: {e}"))?,
        // v1.15: detalle y narración de un nodo (solo el id); manos libres permanente (solo {activo}; el estado va vacío)
        "memoria.nodo" | "memoria.nodo.narrar" => validar_id_nodo(&datos, &nombre).map_err(|e| format!("invalido: {e}"))?,
        "conversacion.continua.set" => validar_set_continua(&datos).map_err(|e| format!("invalido: {e}"))?,
        "conversacion.continua.estado" => json!({}),
        // v1.16: galería (filtros validados; obtener solo el id) y pantalla flotante (contenido opcional)
        "medios.lista" => validar_lista_medios(&datos).map_err(|e| format!("invalido: {e}"))?,
        "medios.obtener" => validar_obtener_medio(&datos).map_err(|e| format!("invalido: {e}"))?,
        "holo.mostrar" => validar_holo_mostrar(&datos).map_err(|e| format!("invalido: {e}"))?,
        "holo.ocultar" | "holo.estado" => json!({}),
        "holo.auto.set" => validar_holo_auto(&datos).map_err(|e| format!("invalido: {e}"))?,
        // v1.17: «Parar» del indicador «usando tu PC» y estado del control (van vacíos)
        "pc.cancelar" | "web.clientes" | "escritorio.estado" => json!({}),
        // v1.18: memoria de navegación (filtros validados; olvidar: una sola de pagina_id, dominio o todo; modo por perfil)
        "navegacion.lista" => validar_lista_nav(&datos).map_err(|e| format!("invalido: {e}"))?,
        "navegacion.olvidar" => validar_olvidar_nav(&datos).map_err(|e| format!("invalido: {e}"))?,
        "navegacion.modo" => validar_modo_nav(&datos).map_err(|e| format!("invalido: {e}"))?,
        "navegacion.estado" => json!({}),
        "tarea.pausar" | "tarea.reanudar" => validar_pausar_tarea(&datos, &nombre).map_err(|e| format!("invalido: {e}"))?,
        // v1.19: escucha — estado vacío; continua solo {activa}; historial filtrado; analizar 5–120 s y pedido ≤ 500; abrir solo el
        // pista_id; olvidar: exactamente uno de pista_id, todo o desde+hasta
        "escucha.estado" => json!({}),
        "escucha.continua" => validar_continua_escucha(&datos).map_err(|e| format!("invalido: {e}"))?,
        "escucha.historial" => validar_historial_escucha(&datos).map_err(|e| format!("invalido: {e}"))?,
        "escucha.analizar" => validar_analizar_escucha(&datos).map_err(|e| format!("invalido: {e}"))?,
        "escucha.abrir" => validar_abrir_escucha(&datos).map_err(|e| format!("invalido: {e}"))?,
        "escucha.olvidar" => validar_olvidar_escucha(&datos).map_err(|e| format!("invalido: {e}"))?,
        _ => datos,
    };
    let flujo_id = datos.get("flujo_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let id_nodo = datos.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let medio_id = datos.get("medio_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let r = enviar_cmd_crudo(&app, nombre.clone(), datos).await?;
    // v1.10: todas las respuestas de flujos (y la del estudio por carpetas) validadas con la forma del backend real
    let n = |e: String| format!("invalido: {e}");
    match nombre.as_str() {
        "flujo.listar" => return normalizar_flujos(&r).map_err(n),
        "flujo.leer" => return normalizar_leer_flujo(&r, &flujo_id).map_err(n),
        "flujo.guardar" => return normalizar_guardar_flujo(&r, &flujo_id).map_err(n),
        "flujo.borrar" => return normalizar_borrar_flujo(&r).map_err(n),
        "flujo.ejecutar" => return normalizar_ejecutar_flujo(&r).map_err(n),
        "flujo.cancelar" => return normalizar_cancelar_flujo(&r).map_err(n),
        "flujo.estado" => return normalizar_estado_flujo(&r).map_err(n),
        "estudio.responder" => return normalizar_resp_estudio(&r).map_err(n),
        // v1.11: palabra «Jarvis» propia y despertar
        "palabra.grabacion.iniciar" => return InicioPalabra::desde(&r).and_then(|i| serde_json::to_value(i).map_err(|e| e.to_string())).map_err(n),
        "palabra.entrenar" => return normalizar_entrenar(&r).map_err(n),
        "palabra.muestras.borrar" => return normalizar_borrar_muestras(&r).map_err(n),
        "palabra.estado" => return normalizar_estado_palabra(&r).map_err(n),
        "palabra.grabacion.cancelar" => return Ok(if r.is_object() { r } else { json!({}) }),
        "palabra.grabacion.pausar" | "palabra.grabacion.reanudar" => return normalizar_pausa_palabra(&r, &nombre).map_err(n),
        "despertar.estado" => return normalizar_estado_despertar(&r).map_err(n),
        "despertar.set" => return normalizar_set_despertar(&r).map_err(n),
        // v1.12: tareas en segundo plano
        "tarea.listar" => return normalizar_listar_tareas(&r).map_err(n),
        "tarea.cancelar" => return normalizar_cancelar_tarea(&r).map_err(n),
        // v1.13: equipo de especialistas (los mal formados se descartan)
        // v1.16: medios. La webview solo carga URLs jarvis-medio:// (holo.rs): la miniatura de la carpeta de medios y el original cuya
        // ruta_local devolvió medios.obtener (validada y registrada aquí); si no pasa, `url: null` y el motivo.
        "medios.lista" => {
            let d = descartados_medios(&r);
            if d > 0 && env_si("JARVIS_UI_DEBUG") { eprintln!("UI medios.lista: {d} medios descartados"); }
            return normalizar_lista_medios(&r).map_err(n);
        }
        "medios.obtener" => {
            let o = normalizar_obtener_medio(&r, &medio_id, &mut mapa().lock().unwrap(), dir_medios().as_deref()).map_err(n)?;
            if env_si("JARVIS_UI_DEBUG") { eprintln!("UI medios.obtener {medio_id} url={} motivo={}", !o["url"].is_null(), o.get("motivo").and_then(|m| m.as_str()).unwrap_or("-")); }
            return Ok(o);
        }
        "holo.mostrar" | "holo.ocultar" | "holo.estado" => return estado_holo(&r, &nombre).map_err(n),
        "holo.auto.set" => return validar_holo_auto(&r).map_err(n),
        "equipo.listar" => {
            let d = descartados_equipo(&r);
            if d > 0 && env_si("JARVIS_UI_DEBUG") { eprintln!("UI equipo.listar: {d} especialistas descartados"); }
            return normalizar_listar_equipo(&r).map_err(n);
        }
        // v1.14: ejecutor (procesos mal formados descartados; la cola del log al suscribirse, validada)
        "ejecutor.procesos" => {
            let d = descartados_procesos(&r);
            if d > 0 && env_si("JARVIS_UI_DEBUG") { eprintln!("UI ejecutor.procesos: {d} procesos descartados"); }
            return normalizar_procesos(&r).map_err(n);
        }
        "ejecutor.suscribir" => return normalizar_suscribir(&r).map_err(n),
        "ejecutor.responder" | "ejecutor.detener" | "ejecutor.desuscribir" | "ejecutor.abrir_url" => return Ok(normalizar_objeto(&r)),
        // v1.15: detalle de nodo validado y recortado (bloques mal formados descartados), narración y modo continuo
        "memoria.nodo" => {
            let d = descartados_nodo(&r);
            if d > 0 && env_si("JARVIS_UI_DEBUG") { eprintln!("UI memoria.nodo: {d} bloques descartados"); }
            return normalizar_nodo(&r, &id_nodo).map_err(n);
        }
        "memoria.nodo.narrar" => return normalizar_narrar(&r).map_err(n),
        "conversacion.continua.set" | "conversacion.continua.estado" => return normalizar_continua(&r, &nombre).map_err(n),
        // v1.17
        "pc.cancelar" => return Ok(normalizar_cancelar_pc(&r)),
        "web.clientes" => return normalizar_clientes_web(&r).map_err(n),
        "escritorio.estado" => return Ok(normalizar_estado_escritorio(&r)),
        // v1.18
        "navegacion.lista" => {
            let d = descartadas_nav(&r);
            if d > 0 && env_si("JARVIS_UI_DEBUG") { eprintln!("UI navegacion.lista: {d} páginas descartadas"); }
            return normalizar_lista_nav(&r).map_err(n);
        }
        "navegacion.olvidar" => return Ok(normalizar_olvidar_nav(&r)),
        "navegacion.estado" => return normalizar_estado_nav(&r).map_err(n),
        "navegacion.modo" => return Ok(normalizar_modo_nav(&r)),
        "tarea.pausar" | "tarea.reanudar" => return Ok(normalizar_pausar_tarea(&r)),
        // v1.19
        "escucha.estado" => return normalizar_estado_escucha(&r).map_err(n),
        "escucha.continua" => return normalizar_continua_escucha(&r),   // el error ya lleva su código («no_disponible: …», «invalido: …»)
        "escucha.historial" => {
            let d = descartadas_escucha(&r);
            if d > 0 && env_si("JARVIS_UI_DEBUG") { eprintln!("UI escucha.historial: {d} pistas descartadas"); }
            return normalizar_historial_escucha(&r).map_err(n);
        }
        "escucha.analizar" | "escucha.abrir" => return Ok(normalizar_resultado_escucha(&r)),
        "escucha.olvidar" => return Ok(normalizar_olvidar_escucha(&r)),
        _ => {}
    }
    // v1.4: historial y repos llegan validados (entradas mal formadas descartadas)
    if nombre == "delegacion.listar" { return normalizar_listado(&r).map_err(|e| format!("invalido: {e}")); }
    if nombre == "proyectos.listar" { return normalizar_proyectos(&r).map_err(|e| format!("invalido: {e}")); }
    // v1.7: eliminados / fallidos validados
    if nombre == "archivos.eliminar.responder" { return normalizar_resultado_eliminar(&r).map_err(|e| format!("invalido: {e}")); }
    // v1.8: respuestas de la reunión validadas (id, ruta del acta, estado y notas)
    match nombre.as_str() {
        "reunion.iniciar" => return normalizar_inicio_reunion(&r).map_err(|e| format!("invalido: {e}")),
        "reunion.terminar" => return normalizar_terminar_reunion(&r).map_err(|e| format!("invalido: {e}")),
        "reunion.estado" => return EstadoReunion::desde(&r).and_then(|e| serde_json::to_value(e).map_err(|e| e.to_string())).map_err(|e| format!("invalido: {e}")),
        "reunion.notas" => return NotasReunion::desde(&r).and_then(|e| serde_json::to_value(e).map_err(|e| e.to_string())).map_err(|e| format!("invalido: {e}")),
        _ => {}
    }
    // v1.9: artefactos (lista y contenido ≤ 2 MB), resultado de un ajuste y estado del estudio, validados
    match nombre.as_str() {
        "artefacto.listar" => return normalizar_artefactos(&r).map_err(|e| format!("invalido: {e}")),
        "artefacto.leer" => return normalizar_leer_artefacto(&r).map_err(|e| format!("invalido: {e}")),
        "sistema.cambio.responder" => return normalizar_resp_sistema(&r).map_err(|e| format!("invalido: {e}")),
        "estudio.estado" => return normalizar_estado_estudio(&r).map_err(|e| format!("invalido: {e}")),
        "pregunta.responder" | "estudio.pausar" | "estudio.reanudar" | "estudio.cancelar" => return Ok(if r.is_object() { r } else { json!({}) }),
        _ => {}
    }
    // v1.2: el grafo de memoria llega validado y normalizado (aristas colgantes descartadas)
    if nombre == "memoria.grafo" {
        let g = Grafo::desde(&r).map_err(|e| format!("invalido: {e}"))?;
        if g.descartadas > 0 && env_si("JARVIS_UI_DEBUG") { eprintln!("UI memoria.grafo: {} aristas descartadas", g.descartadas); }
        return serde_json::to_value(g).map_err(|e| format!("interno: {e}"));
    }
    // v1.3: la grabación guiada siempre llega como `pasos` (también si el backend aún manda `frases` v1.1)
    if nombre == "enrolamiento.iniciar" {
        let i = InicioEnrol::desde(&r).map_err(|e| format!("invalido: {e}"))?;
        return serde_json::to_value(i).map_err(|e| format!("interno: {e}"));
    }
    // v1.3: seguridad/FAR/FRR del perfil y aviso de reenrolar, validados (un perfil v1.1 sigue valiendo)
    if nombre == "perfil.estado" { return normalizar_perfil(&r).map_err(|e| format!("invalido: {e}")); }
    Ok(r)
}

async fn enviar_cmd_crudo(app: &State<'_, App>, nombre: String, datos: Value) -> Result<Value, String> {
    match &app.modo {
        Modo::Bus(c) => {
            let c = c.clone();
            tauri::async_runtime::spawn_blocking(move || { let t = timeout_de(&nombre); c.enviar(&nombre, datos, t) })
                .await.map_err(|e| format!("interno: {e}"))?
        }
        Modo::Sim(s) => s.lock().unwrap().cmd(&nombre, &datos),
        Modo::Modulos => Err("desconocido: sin comandos en el simulador de módulos".into()),
    }
}

/// v1.17: ¿está el backend? `apagado` = sin conexión y `FALLOS_APAGADO` reintentos fallidos seguidos (la app enseña «Jarvis está
/// apagado» con el botón «Volver a encender Jarvis»). `lanzador` dice si existe el lanzador que usaría el botón.
#[tauri::command]
fn estado_backend(app: State<'_, App>) -> Value {
    let lanzador = ruta_lanzador().is_some_and(|r| r.is_file());
    match &app.modo {
        Modo::Bus(c) => { let (con, f) = (c.conectado(), c.fallos()); json!({"conectado": con, "fallos": f, "apagado": backend_apagado(con, f), "lanzador": lanzador}) }
        _ => json!({"conectado": true, "fallos": 0, "apagado": false, "lanzador": lanzador}),
    }
}

/// v1.17 («B, sí claro, ese va» — Jeampier, 14/10): SOLO al pulsar «Volver a encender Jarvis» (nunca solo). Ejecuta el lanzador de la
/// app con `--solo-backend` (arranca `jarvis-voz` con `systemd-run --user` si no está activo). Un lanzador que aún no conozca la opción
/// abre la app otra vez: esa segunda instancia solo le pide a esta que se muestre y sale (`instancia.rs`). Nada de sudo ni de tocar otros
/// servicios. Como mucho uno cada `ENCENDER_MIN_S` s y nunca si ya hay conexión.
#[tauri::command]
fn encender_jarvis(app: State<'_, App>, enc: State<'_, Encendido>) -> Result<Value, String> {
    let conectado = match &app.modo { Modo::Bus(c) => c.conectado(), _ => return Err("invalido: la app está en modo simulado".into()) };
    let mut ult = enc.0.lock().unwrap();
    puede_encender(conectado, ult.map(|t| t.elapsed().as_secs()))?;
    let ruta = ruta_lanzador().ok_or("no_encontrado: no sé dónde está el lanzador (sin HOME)")?;
    let pid = instancia::lanzar(&ruta)?;
    *ult = Some(Instant::now());
    eprintln!("UI encender: lanzado {} --solo-backend (pid {pid})", ruta.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
    Ok(json!({"lanzado": true, "pid": pid}))
}

/// Solo pruebas (JARVIS_UI_AUTOTEST): oculta la ventana principal para comprobar que relanzar la app la vuelve a mostrar.
#[tauri::command]
fn prueba_ocultar(win: tauri::WebviewWindow) -> Result<(), String> {
    if std::env::var("JARVIS_UI_AUTOTEST").is_err() { return Err("invalido: solo en pruebas".into()); }
    win.hide().map_err(|e| e.to_string())
}

#[tauri::command]
fn mono_ns_cmd() -> u64 { mono_ns() }

/// v1.9 (`atencion.requerida`): trae la ventana al frente — la des-minimiza, la muestra, pide el foco y, como en Wayland el
/// compositor puede negar el foco a una app que no lo tiene, además pide la atención del usuario (GNOME: «Jarvis está listo»).
#[tauri::command]
fn traer_al_frente(win: tauri::WebviewWindow) -> Result<Value, String> {
    let minimizada = win.is_minimized().unwrap_or(false);
    let _ = win.unminimize();
    let _ = win.show();
    let foco = win.set_focus().is_ok();
    let _ = win.request_user_attention(Some(tauri::UserAttentionType::Critical));
    if env_si("JARVIS_UI_DEBUG") { eprintln!("UI traer_al_frente minimizada={minimizada} set_focus={foco}"); }
    Ok(json!({"minimizada": minimizada, "foco": foco}))
}

/// v1.9: la webview (y los iframes de los artefactos) solo navegan dentro de la app: `tauri:`/`tauri.localhost` y `about:`
/// (`about:srcdoc` del visor). Cualquier otra navegación (http, https, data:, blob:, file:) se bloquea: un artefacto no puede
/// salir a la red cambiando de página. Las peticiones dentro de la página las corta la CSP del visor.
fn navegacion_permitida(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" | "about" => true,
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        _ => false,
    }
}

/// v1.12: la extensión GNOME (clic en la fila de tarea o en el aviso del widget) pide abrir la app en un panel dejando
/// `$XDG_RUNTIME_DIR/jarvis-ui/abrir-panel` = `{"panel":"tareas","ts":<s UNIX>}` antes de enfocar o lanzar la app. La webview lo
/// consulta al arrancar y cada vez que la ventana gana el foco: se lee UNA vez (se borra) y solo vale si es reciente (≤ 30 s) y el
/// panel es conocido. No es el socket del bus ni lleva datos del usuario.
#[tauri::command]
fn pedido_panel() -> Option<String> {
    let dir = std::env::var_os("XDG_RUNTIME_DIR")?;
    let ruta = std::path::Path::new(&dir).join("jarvis-ui").join("abrir-panel");
    let txt = std::fs::read_to_string(&ruta).ok()?;
    let _ = std::fs::remove_file(&ruta);
    let panel = panel_pedido(&txt, std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs_f64());
    if env_si("JARVIS_UI_DEBUG") { eprintln!("UI pedido_panel {:?}", panel); }
    panel
}

#[tauri::command]
fn fps(v: f64, estado: String) { eprintln!("FPS {:.1} t_mono_ns={} estado={}", v, mono_ns(), estado); }

/// Solo JARVIS_UI_DEBUG: resumen de la conversación que ve la UI (para verificar de punta a punta).
#[tauri::command]
fn log_ui(linea: String) { if env_si("JARVIS_UI_DEBUG") { eprintln!("UI {linea}"); } }

#[tauri::command]
fn latencia(muestras: Vec<f64>) {
    // la webview reporta (t_frame_presentado - t_mono_ns) en ms
    if muestras.is_empty() { return; }
    let mut m = muestras; m.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p = |q: f64| m[((m.len() - 1) as f64 * q).round() as usize];
    eprintln!("LATENCIA n={} p50={:.2}ms p95={:.2}ms max={:.2}ms", m.len(), p(0.5), p(0.95), m[m.len()-1]);
}

/// Ruta de captura: JARVIS_UI_CAPTURA, o con `-<sufijo>` antes de la extensión (sufijo saneado a [a-z0-9-]).
fn ruta_captura(base: &str, sufijo: Option<&str>) -> String {
    let suf: String = sufijo.unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(40).collect::<String>().to_lowercase();
    if suf.is_empty() { return base.to_string(); }
    let p = std::path::Path::new(base);
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    p.with_file_name(format!("{stem}-{suf}{ext}")).to_string_lossy().into_owned()
}

/// Captura la parte visible de la webview en JARVIS_UI_CAPTURA (PPM). Solo si la variable existe.
/// `sufijo` (autotest `!captura:<sufijo>`) permite varias capturas por ejecución.
#[tauri::command]
fn captura(win: tauri::WebviewWindow, sufijo: Option<String>) -> Result<(), String> {
    let base = std::env::var("JARVIS_UI_CAPTURA").map_err(|_| "captura desactivada".to_string())?;
    let ruta = ruta_captura(&base, sufijo.as_deref());
    #[cfg(target_os = "linux")]
    {
        win.with_webview(move |pw| {
            use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
            let wv = pw.inner();
            wv.snapshot(SnapshotRegion::Visible, SnapshotOptions::NONE, None::<&webkit2gtk::gio::Cancellable>, move |r| {
                let res = r.map_err(|e| e.to_string()).and_then(|s| guardar_ppm(s, &ruta));
                match res { Ok(()) => eprintln!("CAPTURA ok {ruta}"), Err(e) => eprintln!("CAPTURA error {e}") }
            });
        }).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    { let _ = (win, ruta); Err("captura solo en Linux".into()) }
}

#[cfg(target_os = "linux")]
fn guardar_ppm(s: cairo::Surface, ruta: &str) -> Result<(), String> {
    let mut img = cairo::ImageSurface::try_from(s).map_err(|_| "superficie no es imagen".to_string())?;
    let (w, h, st) = (img.width() as usize, img.height() as usize, img.stride() as usize);
    let d = img.data().map_err(|e| e.to_string())?;
    let mut out = format!("P6\n{w} {h}\n255\n").into_bytes();
    for y in 0..h { for x in 0..w { let p = &d[y * st + x * 4..y * st + x * 4 + 4]; out.extend_from_slice(&[p[2], p[1], p[0]]); } }
    std::fs::write(ruta, out).map_err(|e| e.to_string())
}

/// Si el proceso web de WebKitGTK muere (`web-process-terminated`; el 14/10, dentro del driver EGL de NVIDIA), recarga la vista al
/// cabo de `RECARGA_ESPERA`, como mucho `RECARGAS_MAX` veces por `RECARGAS_VENTANA` (`LimiteRecargas`), y lo deja en el log. No
/// recarga durante el cierre ni si lo terminó la propia app (`TerminatedByApi`). Una vez por ventana: la principal y la `holo`.
#[cfg(target_os = "linux")]
pub(crate) fn vigilar_proceso_web(w: &tauri::WebviewWindow) {
    let etiqueta = w.label().to_string();
    let r = w.with_webview(move |pw| {
        use webkit2gtk::{WebProcessTerminationReason as Motivo, WebViewExt};
        let limite = std::cell::RefCell::new(LimiteRecargas::default());
        pw.inner().connect_web_process_terminated(move |wv, motivo| {
            let (que, recargable) = match motivo {
                Motivo::Crashed => ("se cayó", true),
                Motivo::ExceededMemoryLimit => ("superó el límite de memoria", true),
                Motivo::TerminatedByApi => ("lo terminó la app", false),
                _ => ("terminó (motivo desconocido)", true),
            };
            if SALIENDO.load(Ordering::SeqCst) { eprintln!("UI webview {etiqueta}: el proceso web {que} durante el cierre; no recargo"); return; }
            if !recargable { eprintln!("UI webview {etiqueta}: el proceso web {que}; no recargo"); return; }
            let mut l = limite.borrow_mut();
            if !l.permitir(Instant::now()) {
                eprintln!("UI webview {etiqueta}: el proceso web {que}; NO recargo: ya van {RECARGAS_MAX} recargas en {} s", RECARGAS_VENTANA.as_secs());
                return;
            }
            eprintln!("UI webview {etiqueta}: el proceso web {que}; recargo la vista ({}/{RECARGAS_MAX} en {} s)", l.recientes(), RECARGAS_VENTANA.as_secs());
            let wv = wv.clone();
            webkit2gtk::glib::timeout_add_local_once(RECARGA_ESPERA, move || { if !SALIENDO.load(Ordering::SeqCst) { wv.reload(); } });
        });
    });
    if let Err(e) = r { eprintln!("UI webview: no pude vigilar el proceso web ({e})"); }
}
#[cfg(not(target_os = "linux"))]
pub(crate) fn vigilar_proceso_web(_w: &tauri::WebviewWindow) {}

fn main() {
    // Antes de iniciar GTK (y de crear hilos): sin el renderer DMA-BUF de WebKitGTK, que se caía en el driver EGL de NVIDIA
    let puestas = fijar_entorno_webkit();
    if !puestas.is_empty() && env_si("JARVIS_UI_DEBUG") { eprintln!("UI entorno WebKitGTK: {} (no venían del lanzador)", puestas.join(", ")); }
    // v1.17: el lanzador (`flock` + `exec`) nos deja su candado abierto; si lo guardáramos, relanzar desde el menú saldría sin hacer nada
    instancia::soltar_candado_lanzador();
    let sim = std::env::var("JARVIS_UI_SIM").unwrap_or_default();
    let modo = match sim.as_str() {
        "modulos" => Modo::Modulos,
        "1" => Modo::Sim(Arc::new(Mutex::new(Sim::new()))),
        "ciclo" => Modo::Sim(Arc::new(Mutex::new(Sim::ciclico()))),
        _ => Modo::Bus(Arc::new(Conexion::new())),
    };
    // v1.17: una sola instancia (solo la app de verdad; los simuladores de medida pueden ir en paralelo). Si ya hay una, le pide que se
    // muestre y sale.
    let unica = if matches!(modo, Modo::Bus(_)) {
        match instancia::tomar() {
            instancia::Instancia::Otra => { eprintln!("UI instancia: ya había una abierta; le pedí que se muestre y salgo"); return; }
            u => u,
        }
    } else { instancia::Instancia::Ninguna };
    let escucha = if let instancia::Instancia::Primera(l, _) = &unica { l.try_clone().ok() } else { None };
    let app = tauri::Builder::default()
        .manage(App { modo })
        .manage(Encendido(Mutex::new(None)))
        .manage(holo::EstadoHolo::new())
        // v1.16: miniaturas de la carpeta de medios y originales registrados por medios.obtener (holo::protocolo)
        .register_asynchronous_uri_scheme_protocol(ESQUEMA_MEDIO, |_ctx, req, responder| {
            let uri = req.uri().to_string();
            let rango = req.headers().get("range").and_then(|v| v.to_str().ok()).map(String::from);
            std::thread::spawn(move || responder.respond(holo::protocolo(uri, rango)));
        })
        .plugin(tauri::plugin::Builder::<tauri::Wry>::new("guardia-navegacion")
            .on_navigation(|_w, url| {
                let ok = navegacion_permitida(url);
                if !ok { eprintln!("UI navegación BLOQUEADA {}://{}", url.scheme(), url.host_str().unwrap_or("")); }
                ok
            }).build())
        .invoke_handler(tauri::generate_handler![mono_ns_cmd, latencia, fps, qs, config, estado_conexion, enviar_cmd, log_ui, captura, traer_al_frente, pedido_panel,
            holo::holo_abrir, holo::holo_ocultar, holo::holo_modo, holo::holo_clic_a_traves, holo::holo_estado, holo::holo_auto,
            holo::holo_arrastrar, holo::medio_video_url, holo::holo_principal, estado_backend, encender_jarvis, prueba_ocultar])
        // v1.17: cerrar la ventana principal cierra también la pantalla flotante y termina la app (antes la holo la mantenía viva y
        // relanzar no abría nada)
        .on_window_event(|w, ev| {
            if w.label() != "main" { return; }
            match ev {
                tauri::WindowEvent::CloseRequested { .. } => {
                    SALIENDO.store(true, Ordering::SeqCst);
                    if let Some(h) = w.app_handle().get_webview_window(holo::ETIQUETA) { let _ = h.hide(); }
                }
                tauri::WindowEvent::Destroyed => {
                    eprintln!("UI ventana principal cerrada: salgo (con la pantalla flotante)");
                    w.app_handle().exit(0);
                }
                _ => {}
            }
        })
        .setup(move |app| {
            let h = app.handle().clone();
            let enviar = move |s: Sobre, t: u64| { let _ = h.emit("bus", Evento { sobre: s, t_recv_ns: t, t_emit_ns: mono_ns() }); };
            let estado: State<'_, App> = app.state();
            match &estado.modo {
                Modo::Modulos => {
                    eprintln!("modo simulado módulos 50 Hz");
                    std::thread::spawn(move || {
                        let mut sim = SimModulos::new();
                        let mut prox = Instant::now();
                        loop {
                            for m in sim.tick() { let t = mono_ns(); if let Ok(s) = parse_linea(&m.to_string()) { enviar(s, t); } }
                            prox += Duration::from_millis(20);
                            std::thread::sleep(prox.saturating_duration_since(Instant::now()));
                        }
                    });
                }
                Modo::Sim(sim) => {
                    eprintln!("modo simulado: conversación de ejemplo + respuestas simuladas");
                    let sim = sim.clone();
                    std::thread::spawn(move || {
                        let mut prox = Instant::now();
                        loop {
                            let msgs = sim.lock().unwrap().tick();
                            for m in msgs {
                                let t = mono_ns();
                                if let Ok(s) = parse_linea(&m.to_string()) { enviar(s, t); }
                            }
                            prox += Duration::from_millis(20);
                            std::thread::sleep(prox.saturating_duration_since(Instant::now()));
                        }
                    });
                }
                Modo::Bus(con) => {
                    let Some(ruta) = ruta_socket() else {
                        eprintln!("[bus] sin XDG_RUNTIME_DIR ni JARVIS_BUS_SOCK: no hay ruta de socket");
                        return Ok(());
                    };
                    let con = con.clone();
                    let h2 = app.handle().clone();
                    std::thread::spawn(move || cliente_bus(ruta, con, enviar,
                        move |c| { let _ = h2.emit("conexion", json!({"conectado": c})); },
                        |l| eprintln!("[bus] {l}")));
                }
            }
            if let Some(w) = app.get_webview_window("main") { holo::permitir_cors(&w); vigilar_proceso_web(&w); }
            if let Some(l) = escucha { instancia::escuchar(l, app.handle().clone()); }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error al iniciar tauri");
    app.run(move |_h, ev| {
        if let tauri::RunEvent::ExitRequested { .. } = ev { SALIENDO.store(true, Ordering::SeqCst); }
        if let tauri::RunEvent::Exit = ev {
            SALIENDO.store(true, Ordering::SeqCst);
            if let instancia::Instancia::Primera(_, ruta) = &unica { let _ = std::fs::remove_file(ruta); }
        }
    });
}
