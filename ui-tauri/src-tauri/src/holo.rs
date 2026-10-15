//! v1.16 — Ventana `holo` (pantalla flotante holográfica) y protocolo `jarvis-medio://`.
//!
//! La ventana se crea en tiempo de ejecución la primera vez que hace falta: transparente, sin decoración, fuera de la barra de tareas,
//! siempre encima, en todos los escritorios y sin robar el foco; título `jarvis-holo` (la extensión GNOME la reconoce por él y le aplica
//! `make_above()` + `stick()`, porque en GNOME Wayland «siempre encima» de Tauri no se cumple: ver ui-overlay-gnome/README.md).
//! Modos «completo» (tamaño redimensionable y guardado) y «mini» (orbe de 132 px). Modo, tamaño, posición (si el compositor la da: X11)
//! y `holo.auto` se guardan en `$XDG_CONFIG_HOME/jarvis-ui/holo.json`. Clic a través (`set_ignore_cursor_events`): tao lo hace con
//! `gdk_window_input_shape_combine_region` (región de entrada de 1×1 px), que en Wayland es `wl_surface.set_input_region`.
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use ui_core::*;

pub const ETIQUETA: &str = "holo";
pub const TITULO: &str = "jarvis-holo";

pub struct EstadoHolo { prefs: Mutex<PrefsHolo>, guardado: Mutex<Instant>, clic: Mutex<bool>, creando: Mutex<()> }
impl EstadoHolo {
    pub fn new() -> Self { EstadoHolo { prefs: Mutex::new(leer_prefs_holo()), guardado: Mutex::new(Instant::now()), clic: Mutex::new(false), creando: Mutex::new(()) } }
}

fn debug() -> bool { matches!(std::env::var("JARVIS_UI_DEBUG").as_deref(), Ok("1") | Ok("true")) }

/// El protocolo propio solo vale con CORS habilitado (las texturas WebGL de la galería piden la imagen con `crossOrigin`).
#[cfg(target_os = "linux")]
pub fn permitir_cors(w: &WebviewWindow) {
    let _ = w.with_webview(|pw| {
        use webkit2gtk::{SecurityManagerExt, WebContextExt, WebViewExt};
        if let Some(sm) = pw.inner().context().and_then(|c| c.security_manager()) { sm.register_uri_scheme_as_cors_enabled(ESQUEMA_MEDIO); }
    });
}
#[cfg(not(target_os = "linux"))]
pub fn permitir_cors(_w: &WebviewWindow) {}

/// Manejador de `jarvis-medio://localhost/<id>[/miniatura]` (ver `ui_core::v116`): miniaturas de la carpeta de medios y originales
/// registrados por una respuesta `medios.obtener`; todo lo demás, 404.
pub fn protocolo(uri: String, rango: Option<String>) -> tauri::http::Response<Vec<u8>> {
    let medios = dir_medios();
    let (st, h, b) = { let m = mapa().lock().unwrap(); responder_medio(&m, medios.as_deref(), &uri, rango.as_deref()) };
    if debug() { eprintln!("UI jarvis-medio {st} {}", if uri.ends_with("/miniatura") { "miniatura" } else { "original" }); }
    let mut r = tauri::http::Response::builder().status(st);
    for (k, v) in h { r = r.header(k, v); }
    r.body(b).unwrap_or_else(|_| tauri::http::Response::builder().status(500).body(Vec::new()).unwrap())
}

fn estado(app: &AppHandle) -> Value { estado_con(app, None) }
/// `visible` explícito justo después de show()/hide(): is_visible() puede devolver aún el valor anterior (va por el hilo de GTK).
fn estado_con(app: &AppHandle, visible: Option<bool>) -> Value {
    let st = app.state::<EstadoHolo>();
    let p = st.prefs.lock().unwrap().clone();
    let visible = visible.unwrap_or_else(|| app.get_webview_window(ETIQUETA).and_then(|w| w.is_visible().ok()).unwrap_or(false));
    json!({"visible": visible, "modo": p.modo, "auto": p.auto, "clic_a_traves": *st.clic.lock().unwrap()})
}
fn avisar(app: &AppHandle) { let e = estado(app); let _ = app.emit("holo-control", e); }

fn guardar(app: &AppHandle, forzar: bool) {
    let st = app.state::<EstadoHolo>();
    let mut g = st.guardado.lock().unwrap();
    if !forzar && g.elapsed() < Duration::from_millis(400) { return; }
    *g = Instant::now();
    let p = st.prefs.lock().unwrap().clone();
    if let Err(e) = guardar_prefs_holo(&p) { eprintln!("UI holo: no pude guardar la posición: {e}"); }
}

fn aplicar_modo(w: &WebviewWindow, p: &PrefsHolo) {
    let (ancho, alto) = p.tam();
    let mini = p.modo == "mini";
    // primero quitar el mínimo (si no, GTK no deja bajar de 280×200 al pasar a orbe), luego el tamaño y al final el mínimo del modo
    let _ = w.set_min_size(None::<tauri::LogicalSize<f64>>);
    let _ = w.set_resizable(true);
    let _ = w.set_size(tauri::LogicalSize::new(ancho as f64, alto as f64));
    if !mini { let _ = w.set_min_size(Some(tauri::LogicalSize::new(280.0, 200.0))); }
    if debug() { eprintln!("UI holo tamaño {ancho}x{alto}"); }
}

fn ventana(app: &AppHandle) -> Result<WebviewWindow, String> {
    // el botón y un holo.estado pueden pedirla a la vez: una sola creación
    let st = app.state::<EstadoHolo>();
    let _una = st.creando.lock().unwrap();
    if let Some(w) = app.get_webview_window(ETIQUETA) { return Ok(w); }
    let p = app.state::<EstadoHolo>().prefs.lock().unwrap().clone();
    let (ancho, alto) = p.tam();
    let mut b = WebviewWindowBuilder::new(app, ETIQUETA, WebviewUrl::App("holo.html".into()))
        .title(TITULO).inner_size(ancho as f64, alto as f64).decorations(false).transparent(true).shadow(false)
        .always_on_top(true).visible_on_all_workspaces(true).skip_taskbar(true).focused(false).focusable(false).visible(false)
        .resizable(p.modo != "mini");
    if let (Some(x), Some(y)) = (p.x, p.y) { b = b.position(x as f64, y as f64); }
    let w = b.build().map_err(|e| format!("interno: {e}"))?;
    permitir_cors(&w);
    crate::vigilar_proceso_web(&w);   // también tiene su proceso web
    let h = app.clone();
    w.on_window_event(move |ev| match ev {
        tauri::WindowEvent::Moved(pos) => {
            // En Wayland el compositor no da la posición (llega 0,0): ahí la recuerda la extensión GNOME.
            if pos.x == 0 && pos.y == 0 { return; }
            let Some(w) = h.get_webview_window(ETIQUETA) else { return };
            let f = w.scale_factor().unwrap_or(1.0);
            let l = pos.to_logical::<f64>(f);
            { let st = h.state::<EstadoHolo>(); let mut p = st.prefs.lock().unwrap(); p.x = Some(l.x as i32); p.y = Some(l.y as i32); }
            guardar(&h, false);
        }
        tauri::WindowEvent::Resized(t) => {
            let Some(w) = h.get_webview_window(ETIQUETA) else { return };
            let f = w.scale_factor().unwrap_or(1.0);
            let l = t.to_logical::<f64>(f);
            {
                let st = h.state::<EstadoHolo>();
                let mut p = st.prefs.lock().unwrap();
                if p.modo != "completo" || l.width < 280.0 || l.height < 200.0 { return; }
                p.ancho = (l.width as u32).clamp(280, 1600); p.alto = (l.height as u32).clamp(200, 1400);
            }
            guardar(&h, false);
        }
        _ => {}
    });
    if debug() { eprintln!("UI holo creada {ancho}x{alto} modo={}", p.modo); }
    Ok(w)
}

/// Muestra la pantalla flotante (la crea si hace falta) en el modo pedido o en el guardado. No le da el foco.
#[tauri::command]
pub async fn holo_abrir(app: AppHandle, modo: Option<String>) -> Result<Value, String> {
    let w = ventana(&app)?;
    let p = {
        let st = app.state::<EstadoHolo>();
        let mut p = st.prefs.lock().unwrap();
        if let Some(m) = modo.filter(|m| MODOS_HOLO.contains(&m.as_str())) { p.modo = m; }
        p.clone()
    };
    aplicar_modo(&w, &p);
    // Se mapea SIN aceptar el foco: si no, mutter (prevención de robo de foco) avisa «“jarvis-holo” está preparado». Un momento después
    // vuelve a aceptarlo (para Esc y los botones con el teclado tras un clic).
    let _ = w.set_focusable(false);
    let _ = w.show();
    let w2 = w.clone();
    std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(900)); let _ = w2.set_focusable(true); });
    let _ = w.set_always_on_top(true);
    guardar(&app, true);
    let e = estado_con(&app, Some(true));
    if debug() { eprintln!("UI holo abrir {e}"); }
    let _ = app.emit("holo-control", e.clone());
    Ok(e)
}
#[tauri::command]
pub async fn holo_ocultar(app: AppHandle) -> Result<Value, String> {
    if let Some(w) = app.get_webview_window(ETIQUETA) {
        let _ = w.set_ignore_cursor_events(false);
        *app.state::<EstadoHolo>().clic.lock().unwrap() = false;
        let _ = w.hide();
    }
    guardar(&app, true);
    let e = estado_con(&app, Some(false));
    if debug() { eprintln!("UI holo ocultar {e}"); }
    let _ = app.emit("holo-control", e.clone());
    Ok(e)
}
#[tauri::command]
pub async fn holo_modo(app: AppHandle, modo: String) -> Result<Value, String> {
    if !MODOS_HOLO.contains(&modo.as_str()) { return Err("invalido: modo".into()); }
    let p = { let st = app.state::<EstadoHolo>(); let mut p = st.prefs.lock().unwrap(); p.modo = modo; p.clone() };
    if let Some(w) = app.get_webview_window(ETIQUETA) { aplicar_modo(&w, &p); }
    guardar(&app, true);
    let e = estado(&app);
    if debug() { eprintln!("UI holo modo {e}"); }
    let _ = app.emit("holo-control", e.clone());
    Ok(e)
}
/// Clic a través (solo tiene sentido atenuada en modo orbe): la ventana deja de recibir el ratón.
#[tauri::command]
pub fn holo_clic_a_traves(app: AppHandle, activo: bool) -> Result<Value, String> {
    let w = app.get_webview_window(ETIQUETA).ok_or("invalido: sin ventana holo")?;
    w.set_ignore_cursor_events(activo).map_err(|e| format!("interno: {e}"))?;
    *app.state::<EstadoHolo>().clic.lock().unwrap() = activo;
    if debug() { eprintln!("UI holo clic_a_traves={activo} ok"); }
    avisar(&app);
    Ok(json!({"clic_a_traves": activo}))
}
#[tauri::command]
pub fn holo_estado(app: AppHandle) -> Value { estado(&app) }
/// Lee o cambia la preferencia `holo.auto`.
#[tauri::command]
pub fn holo_auto(app: AppHandle, auto: Option<bool>) -> Value {
    if let Some(a) = auto { app.state::<EstadoHolo>().prefs.lock().unwrap().auto = a; guardar(&app, true); avisar(&app); }
    estado(&app)
}
/// Arrastrar la pantalla (xdg_toplevel.move en Wayland: funciona aunque el compositor no diga dónde quedó).
#[tauri::command]
pub fn holo_arrastrar(win: WebviewWindow) -> Result<(), String> { win.start_dragging().map_err(|e| e.to_string()) }
// Redimensionar: desde la webview con `getCurrentWindow().startResizeDragging('SouthEast')` (capabilities/holo.json): tauri 2.12 no
// expone `ResizeDirection` fuera de tauri-runtime.
/// Atajo de la pantalla flotante a la app principal (confirmaciones pendientes, ver en grande…): la trae al frente y le pasa la acción.
#[tauri::command]
pub fn holo_principal(app: AppHandle, accion: Value) -> Result<(), String> {
    let w = app.get_webview_window("main").ok_or("sin ventana principal")?;
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
    let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
    if debug() { eprintln!("UI holo → principal {accion}"); }
    app.emit_to("main", "holo-accion", accion).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------------------------------------------
// v1.16: video por HTTP de loopback
// ---------------------------------------------------------------------------------------------------------------
// WebKitGTK reproduce video con GStreamer (webkitwebsrc), que NO carga medios de un esquema propio (`jarvis-medio://` → FormatError,
// MEDIA_ERR_SRC_NOT_SUPPORTED) ni de un blob: de esa página (comprobado en el shell anidado con GST_DEBUG). Para el video el puente
// sirve lo MISMO que el protocolo (solo ids registrados por `medios.obtener`, con Range) en `http://127.0.0.1:<puerto>/<secreto>/<id>`:
// solo en loopback, secreto aleatorio de 128 bits por ejecución, solo GET/HEAD, sin listar nada. Se arranca la primera vez que hace falta.
struct Loopback { base: String }
fn loopback() -> Option<&'static Loopback> {
    static L: std::sync::OnceLock<Option<Loopback>> = std::sync::OnceLock::new();
    L.get_or_init(|| {
        let srv = std::net::TcpListener::bind(("127.0.0.1", 0)).ok()?;
        let puerto = srv.local_addr().ok()?.port();
        let mut b = [0u8; 16];
        use std::io::Read;
        std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).ok()?;
        let secreto: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let pref = format!("/{secreto}/");
        std::thread::spawn(move || {
            for c in srv.incoming().flatten() {
                let pref = pref.clone();
                std::thread::spawn(move || { let _ = atender_loopback(c, &pref); });
            }
        });
        if debug() { eprintln!("UI video loopback en 127.0.0.1:{puerto}"); }
        Some(Loopback { base: format!("http://127.0.0.1:{puerto}/{secreto}/") })
    }).as_ref()
}
fn atender_loopback(mut c: std::net::TcpStream, pref: &str) -> std::io::Result<()> {
    use std::io::{BufRead, BufReader, Write};
    c.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut r = BufReader::new(c.try_clone()?);
    loop {
        let mut linea = String::new();
        if r.read_line(&mut linea)? == 0 { return Ok(()); }
        let mut rango = None;
        loop {
            let mut h = String::new();
            if r.read_line(&mut h)? == 0 || h.trim().is_empty() { break; }
            if h.len() > 8192 { return Ok(()); }
            if let Some((k, v)) = h.split_once(':') { if k.trim().eq_ignore_ascii_case("range") { rango = Some(v.trim().to_string()); } }
        }
        let mut p = linea.split_whitespace();
        let (metodo, ruta) = (p.next().unwrap_or(""), p.next().unwrap_or(""));
        let id = ruta.strip_prefix(pref).filter(|id| id_medio_ok(id));
        let (st, hs, cuerpo) = match (metodo, id) {
            ("GET" | "HEAD", Some(id)) => {
                let m = mapa().lock().unwrap();
                // solo originales registrados (nunca miniaturas ni nada fuera del mapa)
                responder_medio(&m, None, &url_medio(id), rango.as_deref())
            }
            _ => (404, vec![], vec![]),
        };
        let mut cab = format!("HTTP/1.1 {st} {}\r\nConnection: keep-alive\r\n", if st < 300 { "OK" } else { "Error" });
        for (k, v) in &hs { if *k != "Content-Length" { cab.push_str(&format!("{k}: {v}\r\n")); } }
        cab.push_str(&format!("Content-Length: {}\r\n\r\n", cuerpo.len()));
        c.write_all(cab.as_bytes())?;
        if metodo != "HEAD" { c.write_all(&cuerpo)?; }
        if debug() { eprintln!("UI video loopback {st}"); }
    }
}
/// URL de loopback para reproducir un video ya registrado por `medios.obtener` (o error si no lo está).
#[tauri::command]
pub fn medio_video_url(medio_id: String) -> Result<String, String> {
    if !id_medio_ok(&medio_id) || mapa().lock().unwrap().resolver(&medio_id).is_none() { return Err("invalido: medio no registrado".into()); }
    let l = loopback().ok_or("interno: no pude abrir el servidor de video local")?;
    Ok(format!("{}{medio_id}", l.base))
}
