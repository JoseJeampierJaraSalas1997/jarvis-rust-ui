# Propuesta: módulos de entrenamiento y prueba (UI A+B) y eventos IPC v1

Estado: propuesta para Ing. Backend e Integración y Arquitectura. **Ningún evento nuevo está todavía en `bus-v1.schema.json`.** El mock en Tauri A+B usa estos nombres con datos simulados (`sim-bus` con `SIM_MODO=modulos`).

## Módulos
1. **Prueba de micrófono:**
   - Vúmetro en vivo de los últimos 3 s en dBFS, pico con caída lenta, VAD y zona objetivo sombreada.
   - Calibración guiada de 8 s: ruido de fondo, voz, SNR, clipping, umbral VAD y ganancia sugerida.
2. **Prueba de PTT y one-shot:**
   - Indicador de estado (escuchando, pensando, hablando) con los colores de la paleta.
   - Tabla de turnos con modo, OK/fallo, transcripción o motivo, y latencias por etapa.
3. **Enrolamiento de voz:**
   - Barra de N frases.
   - Frase actual a leer, calidad por frase y resultado final (perfil y umbral).

## Eventos (sobre bus-v1: `{v,tipo,nombre,id/ref,ts,seq,datos}`)
| nombre | tipo | frecuencia | datos |
|---|---|---|---|
| `mic.nivel` | evento | 50 Hz, solo con suscripción `mic.*` activa | `hz`, `frames[]: {t_mono_ns, rms 0..1, pico 0..1, dbfs, vad bool, clip bool}` |
| `estado.cambio` (ya existe = *state_changed*) | evento | por cambio | `estado` (enum v1), `modo`, `motivo` |
| `tts.envelope` (ya existe) | evento | 50 Hz | sin cambios |
| `turno.resultado` | evento | 1 por turno al cerrar | `turno_id`, `modo` ptt/oneshot, `ok`, `transcripcion`, `motivo_fallo` (sin_voz / stt_vacio / cancelado / error_llm / timeout / null), `lat_ms {stt, llm_primer_token, tts_primer_audio, total}` |
| `calibracion.inicio` | evento | 1 | `sesion_id`, `duracion_ms`, `objetivo_dbfs [min,max]` |
| `calibracion.resultado` | evento | 1 | `sesion_id`, `ok`, `ruido_dbfs`, `voz_dbfs`, `snr_db`, `clip_pct`, `umbral_vad`, `ganancia_sugerida_db` |
| `enrolamiento.inicio` | evento | 1 | `sesion_id`, `perfil`, `frases_total` |
| `enrolamiento.frase` | evento | por frase | `sesion_id`, `indice`, `total`, `texto`, `ok`, `calidad 0..1`, `motivo` |
| `enrolamiento.fin` | evento | 1 | `sesion_id`, `ok`, `perfil`, `umbral_verificacion` |
| `mic.prueba` | cmd | — | `{accion: iniciar / detener}` → resp `{ok}`; mientras dure, el backend emite `mic.nivel` |
| `calibracion.iniciar` | cmd | — | `{duracion_ms?}` → resp `{sesion_id}` |
| `enrolamiento.iniciar` / `enrolamiento.cancelar` | cmd | — | `{perfil}` / `{sesion_id}` → resp |

Notas de diseño:
- `mic.nivel` se manda con el mismo formato de frames que `tts.envelope` para reutilizar el código. Por defecto **no** se emite: sale solo durante la prueba o la calibración, por privacidad y carga.
- `turno.resultado` agrega lo que hoy está repartido en `turno.fin` y `turno.transcripcion`. Alternativa: extender `turno.fin` con `ok`, `motivo_fallo` y `lat_ms`. Lo decide Backend.
- La lista de motivos de fallo es una propuesta; hay que cerrarla con Calidad.
- Enrolamiento: el audio nunca viaja por el bus, y el backend guarda el perfil. Hay que coordinarlo con Seguridad: el permiso y que haga falta el PIN tecleado para re-enrolar.
- Todos los `cmd` nuevos, en clase C0 (UI local). `enrolamiento.iniciar`, en C1 (lo confirma Seguridad).

## Mock (compilado, NO medido)
- Página: `ui-tauri/dist/modulos.html` (paleta A+B, sin Three.js).
- Ejecutar con simulador interno: `JARVIS_UI_SIM=modulos JARVIS_UI_QS=/modulos.html ./src-tauri/target/release/ui-tauri`
- Con socket: `SIM_MODO=modulos JARVIS_BUS_SOCK=$XDG_RUNTIME_DIR/jarvis/bus-v1-sim.sock ./src-tauri/target/release/sim-bus` y luego la UI con `JARVIS_BUS_SOCK` apuntando a ese socket.
- Comprobado sin ventana: `cargo test` pasa 4/4 (fixtures válidos e inválidos, `sim_valido`, `sim_modulos_valido`). Leyendo el socket de sim-bus durante 2 s llegaron 101 `mic.nivel` (≈50,5 Hz) más `calibracion.inicio`.
- **NO VERIFICADO visualmente:** no abrí la ventana porque no hay ventana de GPU.
