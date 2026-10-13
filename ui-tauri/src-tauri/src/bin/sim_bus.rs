//! Servidor de bus simulado: escucha en JARVIS_BUS_SOCK (por defecto $XDG_RUNTIME_DIR/jarvis/bus-v1-sim.sock,
//! NUNCA el socket real) y emite eventos bus-v1 a 50 Hz a cada cliente.
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::time::Duration;
fn main() {
    let ruta = std::env::var("JARVIS_BUS_SOCK").map(std::path::PathBuf::from).unwrap_or_else(|_| {
        let rt = std::env::var("XDG_RUNTIME_DIR").unwrap_or_else(|_| "/tmp".into());
        std::path::PathBuf::from(rt).join("jarvis/bus-v1-sim.sock")
    });
    if let Some(d) = ruta.parent() { std::fs::create_dir_all(d).unwrap(); let _ = std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700)); }
    let _ = std::fs::remove_file(&ruta);
    let l = UnixListener::bind(&ruta).expect("bind");
    std::fs::set_permissions(&ruta, std::fs::Permissions::from_mode(0o600)).unwrap();
    eprintln!("sim-bus en {}", ruta.display());
    for c in l.incoming() {
        let Ok(mut c) = c else { continue };
        std::thread::spawn(move || {
            let modulos = std::env::var("SIM_MODO").as_deref() == Ok("modulos");
            let mut sim = ui_core::Sim::ciclico();
            let mut simm = ui_core::SimModulos::new();
            let paso = Duration::from_millis(20);
            let mut prox = std::time::Instant::now();
            loop {
                let msgs = if modulos { simm.tick() } else { sim.tick() };
                for m in msgs { if c.write_all((m.to_string() + "\n").as_bytes()).is_err() { return; } }
                prox += paso;
                std::thread::sleep(prox.saturating_duration_since(std::time::Instant::now()));
            }
        });
    }
}
