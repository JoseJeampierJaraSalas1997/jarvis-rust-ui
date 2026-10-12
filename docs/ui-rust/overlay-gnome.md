# Overlay de Jarvis para GNOME Shell 50 (`jarvis-overlay@jarvis.local`)

Estado: instalada en `~/.local/share/gnome-shell/extensions/jarvis-overlay@jarvis.local` y **NO activada**. Probada en un gnome-shell 50.1 headless aislado. Fuente: `rust-bench/ui-overlay-gnome/` (rama `ui/overlay-gnome`).

## Activación (la hace Jeampier)
GNOME Shell en Wayland solo descubre extensiones nuevas al iniciar sesión:
1. Cerrar sesión y volver a entrar.
2. `gnome-extensions enable jarvis-overlay@jarvis.local`
3. Opcional: `gnome-extensions prefs jarvis-overlay@jarvis.local`
4. Desactivar: `gnome-extensions disable jarvis-overlay@jarvis.local`

## Qué hace
- Muestra un logo (iconos «Umbral», color-oscuro) con un halo y la etiqueta del estado: inactivo, escuchando, pensando, hablando, urgente, pausado o error.
- El halo escala con el RMS del TTS (attack ≈15 ms, release ≈80 ms). En «pensando» respira suavemente.
- Va en `Main.layoutManager.uiGroup`, por encima del `window_group`. Eso la pone encima de todas las ventanas y en todos los workspaces. Es `reactive:false`, así que los clics la atraviesan.
- **Fuente principal:** `$XDG_RUNTIME_DIR/jarvis/bus-v1.sock` (JSONL).
  - Envía `cmd hola` suscrito a `estado.*` y `tts.*`.
  - Consume `estado.cambio`, `tts.envelope` (último frame → rms) y la `resp hola` (estado inicial).
  - Acepta los alias `state_changed` y `rms`. Descarta líneas de más de 64 KiB y `v` ≠ 1.
  - Se reconecta con backoff de 250 ms a 5 s.
- **Fallback D-Bus de sesión:** nombre `local.jarvis.Overlay`, objeto `/local/jarvis/Overlay`.
  - Métodos: `SetEstado(s)`, `SetRms(d)`, `Mostrar(b)`, `Alternar()`.
  - Propiedades: `Estado`, `FuenteActiva` (socket/dbus).
  - `SetEstado` y `SetRms` se ignoran mientras el socket está conectado, para que no haya dos fuentes.
  - Ejemplo: `gdbus call --session --dest local.jarvis.Overlay --object-path /local/jarvis/Overlay --method local.jarvis.Overlay.SetEstado escuchando`
- Se muestra sola cuando el estado deja de ser `inactivo` (`auto-mostrar`). Se oculta `ocultar-tras-ms` (4000 ms) después de volver a inactivo. Con el overlay oculto no corre el temporizador de animación.

## Atajo (GSettings `org.gnome.shell.extensions.jarvis-overlay`)
- Claves:
  - `atajo` (as, por defecto `['<Super>space']`)
  - `forzar-atajo` (b, false)
  - `auto-mostrar`, `ocultar-tras-ms`, `socket-ruta`, `tamano`, `posicion` (centro / arriba / abajo-derecha)
- Al activarse busca choques en:
  - `org.gnome.desktop.wm.keybindings switch-input-source(-backward)`
  - `org.freedesktop.ibus.general.hotkey triggers`
  - los atajos personalizados de `media-keys`
- Si hay choque y `forzar-atajo=false`, **no registra el atajo**: lo anota en el journal y el overlay sigue funcionando con auto-mostrar. No se modifica ningún atajo del sistema.
- **Choques reales en la PC de Jeampier (18:50 PET):**
  - `<Super>space` ya es el atajo personalizado **«Jarvis PTT»** (`custom0`, ejecuta `jarvis-ctl ptt`) y el trigger de IBus.
  - `switch-input-source` está en `XF86Keyboard` y `-backward` en `<Shift><Super>space`, así que no chocan.
  - **Con la configuración por defecto la extensión NO registra Super+Space.** Es lo esperable: Super+Space lanza el PTT, el backend pasa a `escuchando` y el overlay aparece por auto-mostrar.
  - Si se quiere un atajo propio para mostrar/ocultar sin PTT: `gsettings --schemadir ~/.local/share/gnome-shell/extensions/jarvis-overlay@jarvis.local/schemas set org.gnome.shell.extensions.jarvis-overlay atajo "['<Super><Alt>j']"`

## Validación (sin tocar la sesión real)
`ui-overlay-gnome/nested-test/correr.sh`, lanzado con `dbus-run-session`:
- `gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x720`, con XDG_DATA/CONFIG/RUNTIME/CACHE/STATE propios y `GSETTINGS_BACKEND=keyfile`.
- Una extensión auxiliar solo de prueba (`jarvis-test-unsafe`, únicamente en ese árbol) activa `unsafe_mode` para poder capturar con `org.gnome.Shell.Screenshot`.
- `--devkit` no está disponible (falta `mutter-devkit`) y `--nested` ya no existe en GNOME 50.

Resultado del 12/10, 18:53 PET:
- La extensión carga sin errores JS.
- La fuente arranca en `dbus` y pasa a `socket` al conectar sim-bus. Al matar sim-bus vuelve a `dbus`.
- El chequeo de choque funcionó (en el keyfile aislado, `switch-input-source` vale `<Super>space` por defecto).
- Capturas en `nested-test/capturas/`:
  - 01 a 04: vía D-Bus (escuchando, pensando, hablando con rms 0.9 y con rms 0). El halo crece con el RMS.
  - 05 a 07: vía socket. **La 05 salió en «pensando» por el timing de la captura, así que no hay captura de «escuchando» por socket.**
  - `montaje.png` las reúne.

## Limitaciones / pendiente
- **NO VERIFICADO en la sesión real:**
  - Que quede por encima de apps a pantalla completa y de ventanas reales: el shell headless no tenía ventanas.
  - Multi-monitor y escalado fraccional.
  - Interacción con blur-my-shell, dash-to-dock y just-perfection.
- La extensión solo se carga tras volver a iniciar sesión (Wayland).
- El backend todavía no sirve `bus-v1.sock`: hoy no existe `/run/user/1000/jarvis/`. Hasta que exista, el overlay solo responde por D-Bus.
- La reacción al RMS viene de `tts.envelope`. Si el backend no la emite, el halo no se mueve.
- No muestra el mic en vivo (`mic.nivel`): queda propuesto en `PROPUESTA-modulos-entrenamiento.md`.
- Tiene pocos estilos (iconos SVG + halo CSS). La esfera de partículas A+B no cabe en St/Clutter sin un actor GL propio.
