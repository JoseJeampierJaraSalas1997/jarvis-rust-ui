//! v1.17 — Una sola instancia de la app y «Volver a encender Jarvis».
//!
//! Incidente (14/10, Jeampier): probó el modo orbe, pasó a panel y cerró la ventana principal; la ventana `holo` mantuvo vivo el proceso
//! y, al abrir Jarvis otra vez desde el menú, no se abría nada. Dos causas:
//! 1. cerrar la principal no terminaba la app (arreglado en main.rs: cerrar la principal cierra la holo y sale);
//! 2. el lanzador `wt-app/scripts/jarvis-app` toma un `flock` sobre `$XDG_RUNTIME_DIR/jarvis-app.lock` y hace `exec` de la app: el
//!    candado queda abierto en ESTE proceso, así que un segundo lanzamiento salía en silencio (`flock -n 9 || exit 0`). Al arrancar se
//!    cierra ese descriptor heredado (`soltar_candado_lanzador`).
//!
//! Instancia única sin `tauri-plugin-single-instance` (no está en el registro de cargo offline; en Linux además arrastra zbus): socket
//! Unix `$XDG_RUNTIME_DIR/jarvis/ui.sock` (0600; `JARVIS_UI_INSTANCIA_SOCK` en pruebas). La segunda instancia se conecta, manda
//! `mostrar\n`, espera `ok\n` y sale; la primera muestra, des-minimiza y enfoca la ventana principal (en Wayland, si el compositor niega
//! el foco, pide atención). Solo se atiende a procesos del mismo usuario (`SO_PEERCRED`). La toma (conectar → limpiar un socket muerto
//! → `bind`) va bajo un `flock` de `ui.lock` para que dos lanzamientos a la vez no acaben ambos abiertos.
use std::io::{BufRead, BufReader, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{FileTypeExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use ui_core::{linea_instancia, ruta_instancia};

pub enum Instancia { Primera(UnixListener, PathBuf), Otra, Ninguna }

fn debug() -> bool { matches!(std::env::var("JARVIS_UI_DEBUG").as_deref(), Ok("1") | Ok("true")) }

/// Cierra los descriptores heredados que apuntan al candado del lanzador (`…/jarvis-app.lock`). Solo esos.
pub fn soltar_candado_lanzador() {
    let Ok(rd) = std::fs::read_dir("/proc/self/fd") else { return };
    let fds: Vec<i32> = rd.filter_map(|e| e.ok()).filter_map(|e| {
        let fd: i32 = e.file_name().to_str()?.parse().ok()?;
        if fd <= 2 { return None; }
        let destino = std::fs::read_link(e.path()).ok()?;
        (destino.file_name()? == "jarvis-app.lock").then_some(fd)
    }).collect();
    for fd in fds {
        // SAFETY: descriptor heredado del lanzador que este proceso no usa para nada más
        unsafe { libc::close(fd); }
        eprintln!("UI instancia: solté el candado del lanzador (fd {fd})");
    }
}

/// Pide a la instancia que escucha en `ruta` que se muestre. Ok si contestó `ok`.
fn pedir_mostrar(ruta: &Path) -> std::io::Result<()> {
    let mut s = UnixStream::connect(ruta)?;
    s.set_read_timeout(Some(Duration::from_secs(3)))?;
    s.set_write_timeout(Some(Duration::from_secs(2)))?;
    s.write_all(b"mostrar\n")?;
    let mut l = String::new();
    leer_linea(s, &mut l)?;
    if l.trim() == "ok" { Ok(()) } else { Err(std::io::Error::other(format!("respuesta inesperada {:?}", l.trim()))) }
}
/// Una línea de como mucho 64 bytes.
fn leer_linea<R: std::io::Read>(r: R, l: &mut String) -> std::io::Result<usize> { BufReader::new(std::io::Read::take(r, 64)).read_line(l) }

/// Candado corto para la toma (`ui.lock`, junto al socket).
struct Candado(std::fs::File);
impl Candado {
    fn tomar(dir: &Path) -> Option<Candado> {
        let f = std::fs::OpenOptions::new().create(true).truncate(false).write(true).mode(0o600).open(dir.join("ui.lock")).ok()?;
        // SAFETY: flock sobre un descriptor propio y válido
        (unsafe { libc::flock(f.as_raw_fd(), libc::LOCK_EX) } == 0).then_some(Candado(f))
    }
}
impl Drop for Candado { fn drop(&mut self) { unsafe { libc::flock(self.0.as_raw_fd(), libc::LOCK_UN); } } }

/// ¿Somos la primera? Si ya hay una (responde a `mostrar`), `Otra`. Si algo falla (sin runtime, ruta ocupada por algo que no es un
/// socket…), `Ninguna`: la app arranca igual, sin instancia única.
pub fn tomar() -> Instancia {
    let Some(ruta) = ruta_instancia() else { return Instancia::Ninguna };
    let Some(dir) = ruta.parent().map(Path::to_path_buf) else { return Instancia::Ninguna };
    if !dir.is_dir() {
        if std::fs::create_dir_all(&dir).is_err() { return Instancia::Ninguna; }
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    let _c = Candado::tomar(&dir);
    match pedir_mostrar(&ruta) {
        Ok(()) => return Instancia::Otra,
        Err(e) if ruta.exists() => {
            // hay un socket pero nadie contesta bien: si es un socket muerto (ECONNREFUSED) se quita; si contestó raro, no se toca
            let muerto = e.kind() == std::io::ErrorKind::ConnectionRefused;
            let es_socket = std::fs::symlink_metadata(&ruta).is_ok_and(|m| m.file_type().is_socket());
            if !(muerto && es_socket) { eprintln!("UI instancia: {} ocupada ({e}); sigo sin instancia única", ruta.display()); return Instancia::Ninguna; }
            let _ = std::fs::remove_file(&ruta);
        }
        Err(_) => {}
    }
    match UnixListener::bind(&ruta) {
        Ok(l) => {
            let _ = std::fs::set_permissions(&ruta, std::fs::Permissions::from_mode(0o600));
            if debug() { eprintln!("UI instancia: primera, escucho en {}", ruta.display()); }
            Instancia::Primera(l, ruta)
        }
        Err(e) => { eprintln!("UI instancia: no pude escuchar en {} ({e})", ruta.display()); Instancia::Ninguna }
    }
}

/// UID del otro extremo (SO_PEERCRED).
fn uid_par(s: &UnixStream) -> Option<u32> {
    let mut c: libc::ucred = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: getsockopt con un búfer del tamaño de ucred
    let r = unsafe { libc::getsockopt(s.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, &mut c as *mut _ as *mut libc::c_void, &mut len) };
    (r == 0).then_some(c.uid)
}

/// Muestra, des-minimiza y enfoca la ventana principal (y avisa a la webview).
pub fn mostrar_principal(app: &AppHandle, motivo: &str) {
    let Some(w) = app.get_webview_window("main") else { return };
    let minimizada = w.is_minimized().unwrap_or(false);
    let _ = w.unminimize();
    let _ = w.show();
    let foco = w.set_focus().is_ok();
    let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
    eprintln!("UI instancia: mostrar ({motivo}) minimizada={minimizada} foco={foco}");
    let _ = app.emit_to("main", "instancia", serde_json::json!({"motivo": motivo}));
}

/// Hilo que atiende a las segundas instancias.
pub fn escuchar(l: UnixListener, app: AppHandle) {
    std::thread::spawn(move || {
        let yo = unsafe { libc::getuid() };
        for s in l.incoming() {
            let Ok(s) = s else { continue };
            if uid_par(&s) != Some(yo) { eprintln!("UI instancia: conexión de otro usuario ignorada"); continue; }
            let _ = s.set_read_timeout(Some(Duration::from_secs(1)));
            let mut linea = String::new();
            let Ok(mut w) = s.try_clone() else { continue };
            if leer_linea(s, &mut linea).is_err() { continue; }
            if linea_instancia(&linea).is_some() {
                mostrar_principal(&app, "segunda instancia");
                let _ = w.write_all(b"ok\n");
            } else {
                let _ = w.write_all(b"no\n");
            }
        }
    });
}

/// «Volver a encender Jarvis»: ejecuta el lanzador con `--solo-backend`, desacoplado (grupo de procesos propio, sin entrada ni salida).
/// Devuelve el pid. El hilo que lo espera solo recoge el código (sin zombis).
pub fn lanzar(ruta: &Path) -> Result<u32, String> {
    let md = std::fs::metadata(ruta).map_err(|_| format!("no_encontrado: no encuentro el lanzador {}", ruta.display()))?;
    if !md.is_file() || md.permissions().mode() & 0o111 == 0 { return Err(format!("no_encontrado: {} no es un ejecutable", ruta.display())); }
    let mut c = std::process::Command::new(ruta);
    c.arg("--solo-backend").env("JARVIS_UI_DESDE_APP", "1")
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
        .process_group(0);
    let mut hijo = c.spawn().map_err(|e| format!("interno: no pude lanzar {}: {e}", ruta.display()))?;
    let pid = hijo.id();
    std::thread::spawn(move || { let r = hijo.wait(); if debug() { eprintln!("UI encender: el lanzador terminó ({r:?})"); } });
    Ok(pid)
}
