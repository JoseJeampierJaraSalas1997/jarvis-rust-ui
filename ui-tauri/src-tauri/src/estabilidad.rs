//! Estabilidad de la webview (WebKitGTK) en Linux. Entre el 12 y el 14/10 el proceso web de WebKitGTK se cayó 168 veces dentro del
//! driver EGL de NVIDIA (`libnvidia-eglcore.so.595.91.07`), al abrir, cerrar o reiniciar la app. Dos defensas:
//! - `fijar_entorno_webkit`: `WEBKIT_DISABLE_DMABUF_RENDERER=1` antes de iniciar GTK, si no viene ya definida (así se puede probar
//!   con `=0`). El lanzador también la pone; esto cubre los arranques que no pasan por él.
//! - `LimiteRecargas`: si aun así el proceso web muere (`web-process-terminated`), main.rs recarga la vista, como mucho
//!   `RECARGAS_MAX` veces por `RECARGAS_VENTANA`, para no entrar en bucle con un driver que se cae nada más arrancar.
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// Variables de entorno para WebKitGTK (nombre, valor) que se ponen si faltan.
pub const ENTORNO_WEBKIT: &[(&str, &str)] = &[("WEBKIT_DISABLE_DMABUF_RENDERER", "1")];
/// Como mucho tantas recargas por caída del proceso web…
pub const RECARGAS_MAX: usize = 3;
/// …en esta ventana deslizante.
pub const RECARGAS_VENTANA: Duration = Duration::from_secs(60);
/// Espera entre la caída y la recarga (que el proceso caído termine de irse).
pub const RECARGA_ESPERA: Duration = Duration::from_millis(500);

/// Pone `k=v` si `k` no está definida (una definida, aunque esté vacía, se respeta). Devuelve si la puso.
pub fn fijar_si_falta(k: &str, v: &str) -> bool {
    if std::env::var_os(k).is_some() { return false; }
    std::env::set_var(k, v);
    true
}

/// Pone las de `ENTORNO_WEBKIT` que falten y devuelve sus nombres. Al principio de main: antes de iniciar GTK y de crear hilos.
pub fn fijar_entorno_webkit() -> Vec<&'static str> {
    ENTORNO_WEBKIT.iter().filter(|(k, v)| fijar_si_falta(k, v)).map(|(k, _)| *k).collect()
}

/// Límite de recargas en una ventana deslizante: como mucho `max` en `ventana`.
pub struct LimiteRecargas { max: usize, ventana: Duration, marcas: VecDeque<Instant> }

impl LimiteRecargas {
    pub fn new(max: usize, ventana: Duration) -> Self { LimiteRecargas { max, ventana, marcas: VecDeque::new() } }
    /// ¿Se puede recargar en `ahora`? Si sí, cuenta esta recarga.
    pub fn permitir(&mut self, ahora: Instant) -> bool {
        while self.marcas.front().is_some_and(|t| ahora.saturating_duration_since(*t) >= self.ventana) { self.marcas.pop_front(); }
        if self.marcas.len() >= self.max { return false; }
        self.marcas.push_back(ahora);
        true
    }
    /// Recargas contadas dentro de la ventana (tras el último `permitir`).
    pub fn recientes(&self) -> usize { self.marcas.len() }
}

impl Default for LimiteRecargas {
    fn default() -> Self { LimiteRecargas::new(RECARGAS_MAX, RECARGAS_VENTANA) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fija_la_variable_solo_si_falta() {
        let k = "JARVIS_PRUEBA_ESTABILIDAD_FALTA";
        std::env::remove_var(k);
        assert!(fijar_si_falta(k, "1"));
        assert_eq!(std::env::var(k).as_deref(), Ok("1"));
        assert!(!fijar_si_falta(k, "2"), "ya definida");
        assert_eq!(std::env::var(k).as_deref(), Ok("1"));
        let k0 = "JARVIS_PRUEBA_ESTABILIDAD_CERO";
        std::env::set_var(k0, "0");
        assert!(!fijar_si_falta(k0, "1"), "una definida a mano (=0) se respeta");
        assert_eq!(std::env::var(k0).as_deref(), Ok("0"));
        std::env::set_var(k0, "");
        assert!(!fijar_si_falta(k0, "1"), "vacía también cuenta como definida");
        std::env::remove_var(k); std::env::remove_var(k0);
    }

    #[test]
    fn entorno_webkit_desactiva_el_renderer_dmabuf() {
        assert!(ENTORNO_WEBKIT.contains(&("WEBKIT_DISABLE_DMABUF_RENDERER", "1")));
        // la única prueba que toca WEBKIT_*: las demás usan nombres propios
        let k = "WEBKIT_DISABLE_DMABUF_RENDERER";
        let antes = std::env::var_os(k);
        std::env::remove_var(k);
        assert_eq!(fijar_entorno_webkit(), vec![k]);
        assert_eq!(std::env::var(k).as_deref(), Ok("1"));
        assert!(fijar_entorno_webkit().is_empty(), "la segunda vez ya está");
        match antes { Some(v) => std::env::set_var(k, v), None => std::env::remove_var(k) }
    }

    #[test]
    fn como_mucho_tres_recargas_por_minuto() {
        let t0 = Instant::now();
        let s = |n: u64| t0 + Duration::from_secs(n);
        let mut l = LimiteRecargas::default();
        assert!(l.permitir(s(0)));
        assert!(l.permitir(s(1)));
        assert!(l.permitir(s(2)));
        assert_eq!(l.recientes(), 3);
        assert!(!l.permitir(s(3)), "la cuarta en el mismo minuto, no");
        assert!(!l.permitir(s(59)));
        assert_eq!(l.recientes(), 3, "las denegadas no cuentan");
        assert!(l.permitir(s(60)), "a los 60 s de la primera vuelve a haber hueco");
        assert!(!l.permitir(s(60)));
        assert!(l.permitir(s(62)), "ventana deslizante: ya salieron las de 1 y 2 s");
        assert_eq!(l.recientes(), 2);
    }

    #[test]
    fn una_caida_suelta_de_vez_en_cuando_siempre_se_recarga() {
        let t0 = Instant::now();
        let mut l = LimiteRecargas::default();
        for i in 0..20 { assert!(l.permitir(t0 + Duration::from_secs(25 * i)), "caída {i}"); }
        assert!(l.recientes() <= RECARGAS_MAX);
    }

    #[test]
    fn limite_configurable() {
        let t0 = Instant::now();
        let mut l = LimiteRecargas::new(1, Duration::from_secs(10));
        assert!(l.permitir(t0));
        assert!(!l.permitir(t0 + Duration::from_secs(9)));
        assert!(l.permitir(t0 + Duration::from_secs(10)));
        let mut cero = LimiteRecargas::new(0, Duration::from_secs(10));
        assert!(!cero.permitir(t0), "max 0: nunca recarga");
    }
}
