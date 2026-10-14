#!/bin/bash
# Prueba de la isla en GNOME Shell 50 headless, TOTALMENTE AISLADA de la sesión real:
#  - sesión D-Bus propia (dbus-run-session): no choca con org.gnome.Shell ni con local.jarvis.Overlay reales
#  - XDG_* y GSettings (keyfile) propios en un directorio temporal; copia de la extensión (no toca ~/.local)
#  - bus falso en un socket propio (nunca $XDG_RUNTIME_DIR/jarvis/bus-v1.sock)
# Uso: nested-test/probar-isla.sh [DIR_CAPTURAS] [--solo-v19|--solo-v110|--solo-v112|--solo-v113|--solo-v115]      (ISLA_TMP=dir para el estado temporal)
set -uo pipefail
T=$(cd "$(dirname "$0")" && pwd); EXT=$T/../jarvis-overlay@jarvis.local
CAP=${1:-$T/capturas}; mkdir -p "$CAP"; EXTRA=${2:-}
# v1.10: solo el widget → capturas con prefijo v110-widget-
[ "$EXTRA" = "--solo-v110" ] && EXTRA="--solo-v110 --prefijo v110-widget-"
# v1.12: solo las tareas en segundo plano → capturas con prefijo v112-
[ "$EXTRA" = "--solo-v112" ] && EXTRA="--solo-v112 --prefijo v112-isla-"
# v1.13: solo el especialista en la fila de tarea del widget → capturas con prefijo v113-isla-
[ "$EXTRA" = "--solo-v113" ] && EXTRA="--solo-v113 --prefijo v113-isla-"
# v1.15: solo la línea de manos libres del widget → capturas con prefijo v115-isla-
[ "$EXTRA" = "--solo-v115" ] && EXTRA="--solo-v115 --prefijo v115-isla-"
W=${ISLA_TMP:-$(mktemp -d -t jarvis-isla-XXXXXX)}; mkdir -p "$W"
rm -rf "$W/data" "$W/config" "$W/cache" "$W/state"
mkdir -p "$W/data/gnome-shell/extensions" "$W/config/glib-2.0/settings" "$W/cache" "$W/state"
# runtime corto (AF_UNIX ≤ 108 bytes): subdirectorio propio, NUNCA $XDG_RUNTIME_DIR/jarvis
RUN=$(mktemp -d -p "${XDG_RUNTIME_DIR:-/tmp}" jisla-XXXXXX); chmod 700 "$RUN"
trap 'fusermount3 -u "$RUN/doc" 2>/dev/null; fusermount -u "$RUN/doc" 2>/dev/null; sleep 0.5; rm -rf "$RUN"' EXIT
cp -r "$EXT" "$W/data/gnome-shell/extensions/"
glib-compile-schemas "$W/data/gnome-shell/extensions/jarvis-overlay@jarvis.local/schemas"
# extensión SOLO de prueba: unsafe_mode para poder usar Screenshot/Eval desde gdbus en la sesión aislada
U=$W/data/gnome-shell/extensions/jarvis-test-unsafe@jarvis.local; mkdir -p "$U"
echo '{"uuid":"jarvis-test-unsafe@jarvis.local","name":"SOLO PRUEBA anidada: unsafe_mode","description":"Solo para el shell headless de prueba","shell-version":["50"]}' > "$U/metadata.json"
echo "import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
export default class T extends Extension { enable(){ global.context.unsafe_mode = true; } disable(){ global.context.unsafe_mode = false; } }" > "$U/extension.js"
SOCK=$RUN/jarvis/bus-isla-prueba.sock; MARCA=$W/clic-ok; rm -f "$MARCA"
cat > "$W/config/glib-2.0/settings/keyfile" <<KF
[org/gnome/shell]
enabled-extensions=['jarvis-overlay@jarvis.local', 'jarvis-test-unsafe@jarvis.local']
disable-user-extensions=false
welcome-dialog-last-shown-version='999'

[org/gnome/shell/extensions/jarvis-overlay]
socket-ruta='$SOCK'
app-comando='touch $MARCA'
KF
export XDG_DATA_HOME=$W/data XDG_CONFIG_HOME=$W/config XDG_RUNTIME_DIR=$RUN XDG_CACHE_HOME=$W/cache XDG_STATE_HOME=$W/state GSETTINGS_BACKEND=keyfile
unset WAYLAND_DISPLAY DISPLAY DBUS_SESSION_BUS_ADDRESS
export T W CAP SOCK MARCA EXTRA
dbus-run-session -- bash -c '
  nice -n 10 gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x720 --wayland-display jarvis-isla-0 > "$W/shell.log" 2>&1 & S=$!
  for i in $(seq 1 40); do gdbus introspect --session --dest local.jarvis.Overlay --object-path /local/jarvis/Overlay >/dev/null 2>&1 && break; sleep 0.5; done
  export WAYLAND_DISPLAY=jarvis-isla-0 GDK_BACKEND=wayland GDK_DEBUG=no-portals GTK_A11Y=none
  python3 "$T/ventana.py" "Navegador — página de ejemplo" >/dev/null 2>&1 & V=$!
  sleep 2
  python3 "$T/bus_isla.py" --sock "$SOCK" --capturas "$CAP" --ventana-jarvis "python3 $T/ventana.py Jarvis" --clic-marca "$MARCA" \
    --schemas "$W/data/gnome-shell/extensions/jarvis-overlay@jarvis.local/schemas" $EXTRA 2>&1 | tee "$W/guion.log"
  kill $V 2>/dev/null
  kill $S; for i in $(seq 1 20); do kill -0 $S 2>/dev/null || break; sleep 0.25; done; kill -9 $S 2>/dev/null; true
'
echo "--- shell.log (jarvis / errores JS) ---"
grep -iE "jarvis|JS ERROR|JS WARNING|Gjs-CRITICAL" "$W/shell.log" | grep -v "jarvis-isla-0" | head -40
# privacidad: ningún texto del usuario/respuesta debe aparecer en el log del shell
if grep -qiE "paraguas|nublado|Qué tiempo" "$W/shell.log"; then echo "FALLO privacidad: hay texto del turno en shell.log"; else echo "OK   privacidad: shell.log sin textos del turno"; fi
echo "estado temporal: $W"
