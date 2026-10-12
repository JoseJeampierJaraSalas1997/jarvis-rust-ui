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
    fn sim_modulos_valido() {
        let mut s = SimModulos::new();
        for _ in 0..10 { for m in s.tick() { parse_linea(&m.to_string()).unwrap(); } }
    }
    #[test]
    fn sim_valido() {
        let mut s = Sim::new();
        for _ in 0..10 { for m in s.tick() { parse_linea(&m.to_string()).unwrap(); } }
    }
}

/// Simulador de los módulos de entrenamiento/prueba (PROPUESTA, nombres aún no en bus-v1.schema.json):
/// mic.nivel 50 Hz, calibracion.*, estado.cambio, turno.resultado, enrolamiento.*. Ciclo de 30 s.
pub struct SimModulos { seq: u64, t0: u64, fase: &'static str, turno: u64, enr: u32 }
impl SimModulos {
    pub fn new() -> Self { Self { seq: 0, t0: mono_ns(), fase: "", turno: 0, enr: 0 } }
    fn ev(&mut self, nombre: &str, datos: Value) -> Value {
        self.seq += 1;
        let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64();
        json!({"v":1,"tipo":"evento","nombre":nombre,"ts":ts,"seq":self.seq,"datos":datos})
    }
    pub fn tick(&mut self) -> Vec<Value> {
        let ahora = mono_ns(); let t = (ahora - self.t0) as f64 / 1e9; let c = t % 30.0; let mut o = vec![];
        let fase = if c < 8.0 { "mic" } else if c < 18.0 { "turno" } else { "enrol" };
        let voz = (0.5 + 0.5 * (t * 1.7).sin()).powi(3);
        let rms = (0.02 + 0.6 * voz * (0.7 + 0.3 * (t * 23.0).sin())).clamp(0.0, 1.0);
        let pico = (rms * 1.4).min(1.0);
        let db = 20.0 * rms.max(1e-4).log10();
        if fase != self.fase {
            self.fase = fase;
            match fase {
                "mic" => o.push(self.ev("calibracion.inicio", json!({"sesion_id":"cal-1","duracion_ms":8000,"objetivo_dbfs":[-30.0,-12.0]}))),
                "turno" => o.push(self.ev("calibracion.resultado", json!({"sesion_id":"cal-1","ok":true,"ruido_dbfs":-52.3,"voz_dbfs":-18.4,"snr_db":33.9,"clip_pct":0.0,"umbral_vad":0.012,"ganancia_sugerida_db":0.0,"sim":true}))),
                _ => { self.enr = 0; o.push(self.ev("enrolamiento.inicio", json!({"sesion_id":"enr-1","perfil":"jeampier","frases_total":5}))) }
            }
        }
        // mic.nivel: siempre a 50 Hz durante las pruebas (el backend lo emite solo con una suscripción activa)
        o.push(self.ev("mic.nivel", json!({"hz":50,"frames":[{"t_mono_ns":ahora,"rms":rms,"pico":pico,"dbfs":(db*10.0).round()/10.0,"vad":rms>0.05,"clip":false}]})));
        if fase == "turno" {
            let k = c - 8.0; let sub = k % 5.0;
            let e = if sub < 1.5 { "escuchando" } else if sub < 2.5 { "pensando" } else if sub < 4.5 { "hablando" } else { "inactivo" };
            let clave = (k / 5.0) as u64;
            if sub < 0.02 { self.turno += 1; o.push(self.ev("estado.cambio", json!({"estado":"escuchando","modo": if clave % 2 == 0 {"ptt"} else {"oneshot"},"motivo":"sim"}))); }
            if (sub - 1.5).abs() < 0.011 { o.push(self.ev("estado.cambio", json!({"estado":"pensando","modo":"ptt","motivo":"sim"}))); }
            if (sub - 2.5).abs() < 0.011 { o.push(self.ev("estado.cambio", json!({"estado":"hablando","modo":"ptt","motivo":"sim"}))); }
            if (sub - 4.5).abs() < 0.011 {
                o.push(self.ev("estado.cambio", json!({"estado":"inactivo","modo":"ptt","motivo":"sim"})));
                let ok = self.turno % 4 != 0;
                o.push(self.ev("turno.resultado", json!({"turno_id":format!("t-{}",self.turno),"modo": if clave % 2 == 0 {"ptt"} else {"oneshot"},
                    "ok":ok,"transcripcion": if ok {"¿qué hora es?"} else {""},"motivo_fallo": if ok {Value::Null} else {json!("sin_voz")},
                    "lat_ms":{"stt":180,"llm_primer_token":420,"tts_primer_audio":260,"total":980},"sim":true})));
            }
            let _ = e;
        }
        if fase == "enrol" {
            let k = c - 18.0; let n = (k / 2.4) as u32;
            if n > self.enr && self.enr < 5 {
                self.enr += 1;
                o.push(self.ev("enrolamiento.frase", json!({"sesion_id":"enr-1","indice":self.enr,"total":5,"texto":"Jarvis, abre el calendario","ok":true,"calidad":0.82,"motivo":Value::Null})));
                if self.enr == 5 { o.push(self.ev("enrolamiento.fin", json!({"sesion_id":"enr-1","ok":true,"perfil":"jeampier","umbral_verificacion":0.71,"sim":true}))); }
            }
        }
        o
    }
}
impl Default for SimModulos { fn default() -> Self { Self::new() } }
