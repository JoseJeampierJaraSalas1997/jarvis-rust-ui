//! Núcleo IPC bus-v1 (sin dependencias de Tauri): tipos, validación ligera,
//! cliente Unix socket JSONL con reconexión y emisor simulado de tts.envelope a 50 Hz.
//! Esquema: wt-backend/jarvis/ipc/schema/bus-v1.schema.json
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::time::Duration;

pub const ESTADOS: &[&str] = &["inactivo", "escuchando", "pensando", "hablando", "urgente", "pausado", "error"];
pub const MAX_LINEA: usize = 64 * 1024;

/// Reloj monotónico del sistema (CLOCK_MONOTONIC), mismo reloj que `t_mono_ns` del backend.
pub fn mono_ns() -> u64 {
    let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts) };
    ts.tv_sec as u64 * 1_000_000_000 + ts.tv_nsec as u64
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sobre {
    pub v: u32,
    pub tipo: String,
    pub nombre: String,
    #[serde(skip_serializing_if = "Option::is_none")] pub id: Option<String>,
    #[serde(rename = "ref", skip_serializing_if = "Option::is_none")] pub ref_: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub ts: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub seq: Option<u64>,
    #[serde(default)] pub datos: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrameEnv { pub t_mono_ns: u64, pub rms: f64, #[serde(default)] pub bandas: Vec<f64> }

/// Validación ligera de lo que la UI consume (el esquema completo lo valida el backend/pytest).
pub fn validar(s: &Sobre) -> Result<(), String> {
    if s.v != 1 { return Err(format!("v={} no soportada", s.v)); }
    match s.tipo.as_str() {
        "evento" | "resp" | "error" | "cmd" => {}
        t => return Err(format!("tipo desconocido {t}")),
    }
    if s.tipo == "cmd" && s.id.is_none() { return Err("cmd sin id".into()); }
    if (s.tipo == "resp" || s.tipo == "error") && s.ref_.is_none() { return Err(format!("{} sin ref", s.tipo)); }
    if s.tipo == "evento" {
        match s.nombre.as_str() {
            "estado.cambio" => {
                let e = s.datos.get("estado").and_then(|v| v.as_str()).ok_or("estado.cambio sin estado")?;
                if !ESTADOS.contains(&e) { return Err(format!("estado inválido {e}")); }
            }
            "tts.envelope" => {
                let fr: Vec<FrameEnv> = serde_json::from_value(s.datos.get("frames").cloned().unwrap_or(Value::Null))
                    .map_err(|e| format!("frames: {e}"))?;
                for f in &fr {
                    if !(0.0..=1.0).contains(&f.rms) { return Err(format!("rms fuera de rango {}", f.rms)); }
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub fn parse_linea(l: &str) -> Result<Sobre, String> {
    if l.len() > MAX_LINEA { return Err("línea > 64 KiB".into()); }
    let s: Sobre = serde_json::from_str(l).map_err(|e| e.to_string())?;
    validar(&s)?;
    Ok(s)
}

pub fn ruta_socket() -> PathBuf {
    if let Ok(p) = std::env::var("JARVIS_BUS_SOCK") { return p.into(); }
    let rt = std::env::var("XDG_RUNTIME_DIR").unwrap_or_else(|_| "/tmp".into());
    PathBuf::from(rt).join("jarvis/bus-v1.sock")
}

pub fn cmd_hola() -> String {
    json!({"v":1,"tipo":"cmd","nombre":"hola","id":"ui-hola-1",
           "datos":{"cliente":"ui-rust","version":env!("CARGO_PKG_VERSION"),"v_soportadas":[1],
                    "suscribir":["estado.*","tts.*","turno.*"]}}).to_string()
}

/// Bucle cliente: conecta, envía `hola`, lee JSONL y entrega (sobre, t_recv_mono_ns). Backoff 250 ms → 5 s.
pub fn cliente_bus<F: FnMut(Sobre, u64)>(ruta: PathBuf, mut on: F, mut log: impl FnMut(String)) -> ! {
    let mut espera = Duration::from_millis(250);
    loop {
        match UnixStream::connect(&ruta) {
            Ok(mut st) => {
                espera = Duration::from_millis(250);
                log(format!("conectado a {}", ruta.display()));
                let _ = st.write_all((cmd_hola() + "\n").as_bytes());
                for linea in BufReader::new(st).lines() {
                    let Ok(l) = linea else { break };
                    let t = mono_ns();
                    match parse_linea(&l) { Ok(s) => on(s, t), Err(e) => log(format!("descartado: {e}")) }
                }
                log("desconectado".into());
            }
            Err(e) => log(format!("sin bus ({e}); reintento en {:?}", espera)),
        }
        std::thread::sleep(espera);
        espera = (espera * 2).min(Duration::from_secs(5));
    }
}

/// Generador simulado: estado.cambio cíclico, turno.herramienta y tts.envelope a 50 Hz
/// (1 frame por mensaje, t_mono_ns = ahora + latencia_salida). Pulso escalón cada 2 s para medir latencia.
pub struct Sim { seq: u64, t0: u64, ultimo_estado: &'static str, n: u64 }
impl Sim {
    pub fn new() -> Self { Self { seq: 0, t0: mono_ns(), ultimo_estado: "", n: 0 } }
    fn sobre(&mut self, nombre: &str, datos: Value) -> Value {
        self.seq += 1;
        let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64();
        json!({"v":1,"tipo":"evento","nombre":nombre,"ts":ts,"seq":self.seq,"datos":datos})
    }
    /// Llamar cada 20 ms. Devuelve los mensajes a emitir.
    pub fn tick(&mut self) -> Vec<Value> {
        let ahora = mono_ns();
        let t = (ahora - self.t0) as f64 / 1e9;
        let ciclo = t % 12.0;
        let estado = if ciclo < 3.0 { "escuchando" } else if ciclo < 5.0 { "pensando" } else if ciclo < 11.0 { "hablando" } else { "inactivo" };
        let mut out = vec![];
        if estado != self.ultimo_estado {
            self.ultimo_estado = estado;
            out.push(self.sobre("estado.cambio", json!({"estado":estado,"modo":"ptt","motivo":"sim"})));
            if estado == "pensando" {
                let h = ["abrir_app","buscar_memoria","leer_archivo","clima"][(self.n as usize) % 4];
                self.n += 1;
                out.push(self.sobre("turno.herramienta", json!({"turno_id":format!("t-{}",self.n),"herramienta":h,"clase":"C1","fase":"ok",
                    "args_hash":format!("sha256:{}", "ab".repeat(32)),"args_resumen":"sim"})));
            }
        }
        if estado == "hablando" {
            // pulso escalón (rms=1.0) en los primeros 60 ms de cada segundo par -> marcador de latencia
            let pulso = (t as u64) % 2 == 0 && t.fract() < 0.06;
            let rms = if pulso { 1.0 } else { (0.25 + 0.2 * (t * 7.0).sin() * (t * 2.3).sin()).clamp(0.0, 1.0) };
            let b = [ (0.5 + 0.4 * (t * 3.0).sin()).abs().min(1.0), (0.3 + 0.3 * (t * 5.0).cos()).abs().min(1.0), (0.1 + 0.1 * (t * 11.0).sin()).abs().min(1.0) ];
            out.push(self.sobre("tts.envelope", json!({"turno_id":format!("t-{}",self.n),"oracion_id":format!("t-{}.o0",self.n),
                "hz":50,"latencia_salida_ns":0,"frames":[{"t_mono_ns":ahora,"rms":rms,"bandas":b}],"sim_pulso":pulso})));
        }
        out
    }
}
impl Default for Sim { fn default() -> Self { Self::new() } }

#[cfg(test)]
mod tests {
    use super::*;
    fn dir() -> PathBuf {
        std::env::var("BUS_FIXTURES").map(PathBuf::from).unwrap_or_else(|_|
            PathBuf::from(std::env::var("HOME").unwrap()).join("jarvis-personal/wt-backend/jarvis/ipc/schema/fixtures"))
    }
    #[test]
    fn fixtures_validos_parsean() {
        for e in std::fs::read_dir(dir().join("validos")).unwrap() {
            let p = e.unwrap().path();
            let txt = std::fs::read_to_string(&p).unwrap();
            let v: Value = serde_json::from_str(&txt).unwrap();
            parse_linea(&v.to_string()).unwrap_or_else(|e| panic!("{}: {e}", p.display()));
        }
    }
    #[test]
    fn invalidos_que_la_ui_debe_rechazar() {
        for f in ["cmd_sin_id.json","envelope_rms_fuera.json","error_sin_ref.json","estado_invalido.json"] {
            let txt = std::fs::read_to_string(dir().join("invalidos").join(f)).unwrap();
            let v: Value = serde_json::from_str(&txt).unwrap();
            assert!(parse_linea(&v.to_string()).is_err(), "{f} debió rechazarse");
        }
    }
    #[test]
    fn sim_valido() {
        let mut s = Sim::new();
        for _ in 0..10 { for m in s.tick() { parse_linea(&m.to_string()).unwrap(); } }
    }
}
