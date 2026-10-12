# ui-tauri — prototipo UI 3D Jarvis (dirección A+B, base provisional)
- Núcleo Rust (`src-tauri/src/lib.rs`): bus-v1 (Unix socket JSONL, `$XDG_RUNTIME_DIR/jarvis/bus-v1.sock` o `JARVIS_BUS_SOCK`), `hola` con suscripción `estado.* tts.* turno.*`, reconexión 250 ms→5 s, validación ligera (v, tipo, ref/id, estado enum, rms 0..1). Reenvía a la webview con `emit("bus", {sobre, t_recv_ns, t_emit_ns})`.
- Simulador: `JARVIS_UI_SIM=1` (interno) o binario `sim-bus` (socket aparte `bus-v1-sim.sock`, nunca el real). tts.envelope 50 Hz con pulso escalón rms=1.0 cada 2 s para latencia.
- Webview: Three.js r169 vendorizado (sin node/npm). 14k partículas cian/teal + grafo de nodos de herramientas.
- Latencia: la webview calibra CLOCK_MONOTONIC vía `invoke`, mide frame presentado − t_mono_ns del pulso; el core imprime `LATENCIA p50/p95` en stderr.
- Tests: `cargo test` valida fixtures de wt-backend (válidos e inválidos relevantes).
- Ejecutar (NVIDIA/Wayland): `__NV_DISABLE_EXPLICIT_SYNC=1 JARVIS_UI_SIM=1 ./target/release/ui-tauri`; si falla, añadir `WEBKIT_DISABLE_DMABUF_RENDERER=1`.
