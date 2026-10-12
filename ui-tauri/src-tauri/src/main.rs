//! ui-tauri: núcleo Rust lee bus-v1 (Unix socket JSONL) o el simulador interno y reenvía a la webview.
//! Variables: JARVIS_UI_SIM=1 (emisor interno 50 Hz), JARVIS_BUS_SOCK=<ruta>.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use ui_core::*;

#[derive(Clone, serde::Serialize)]
struct Evento { sobre: Sobre, t_recv_ns: u64, t_emit_ns: u64 }

#[tauri::command]
fn qs() -> String { std::env::var("JARVIS_UI_QS").unwrap_or_default() }

#[tauri::command]
fn mono_ns_cmd() -> u64 { mono_ns() }

#[tauri::command]
fn fps(v: f64, estado: String) { eprintln!("FPS {:.1} t_mono_ns={} estado={}", v, mono_ns(), estado); }

#[tauri::command]
fn latencia(muestras: Vec<f64>) {
    // la webview reporta (t_frame_presentado - t_mono_ns) en ms
    if muestras.is_empty() { return; }
    let mut m = muestras; m.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p = |q: f64| m[((m.len() - 1) as f64 * q).round() as usize];
    eprintln!("LATENCIA n={} p50={:.2}ms p95={:.2}ms max={:.2}ms", m.len(), p(0.5), p(0.95), m[m.len()-1]);
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![mono_ns_cmd, latencia, fps, qs])
        .setup(|app| {
            let h = app.handle().clone();
            let enviar = move |s: Sobre, t: u64| { let _ = h.emit("bus", Evento { sobre: s, t_recv_ns: t, t_emit_ns: mono_ns() }); };
            if std::env::var("JARVIS_UI_SIM").as_deref() == Ok("modulos") {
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
            } else if std::env::var("JARVIS_UI_SIM").as_deref() == Ok("1") {
                eprintln!("modo simulado 50 Hz");
                std::thread::spawn(move || {
                    let mut sim = Sim::new();
                    let mut prox = Instant::now();
                    loop {
                        for m in sim.tick() {
                            let t = mono_ns();
                            if let Ok(s) = parse_linea(&m.to_string()) { enviar(s, t); }
                        }
                        prox += Duration::from_millis(20);
                        std::thread::sleep(prox.saturating_duration_since(Instant::now()));
                    }
                });
            } else {
                let ruta = ruta_socket();
                std::thread::spawn(move || cliente_bus(ruta, enviar, |l| eprintln!("[bus] {l}")));
            }
            let _ = app.get_webview_window("main");
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error al iniciar tauri");
}
