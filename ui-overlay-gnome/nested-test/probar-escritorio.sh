#!/bin/bash
# v1.17 B — prueba del control del escritorio en GNOME Shell 50 headless, TOTALMENTE AISLADA de la sesión real (como probar-isla.sh):
#  - sesión D-Bus propia (dbus-run-session); XDG_* y GSettings (keyfile) propios en un directorio temporal
#  - copia de la extensión (no toca ~/.local) y bus falso en un socket propio (nunca $XDG_RUNTIME_DIR/jarvis/bus-v1.sock)
#  - carpeta de medios temporal (gsettings medios-dir): las capturas nunca van a ~/.local/share/jarvis
#  - distribución de teclado latam (la de Jeampier) para probar el tecleo tecla a tecla
# Uso: nested-test/probar-escritorio.sh [DIR_CAPTURAS] [--editor] [--bloqueo]   (ESC_TMP=dir de estado; ESQUEMA_BUS=bus-v1.schema.json)
set -uo pipefail
T=$(cd "$(dirname "$0")" && pwd); EXT=$T/../jarvis-overlay@jarvis.local
CAP=${1:-$T/capturas}; mkdir -p "$CAP"; CAP=$(cd "$CAP" && pwd); shift || true; EXTRA="$*"
W=${ESC_TMP:-$(mktemp -d -t jarvis-escritorio-XXXXXX)}; mkdir -p "$W"
rm -rf "$W/data" "$W/config" "$W/cache" "$W/state" "$W/estado"
mkdir -p "$W/data/gnome-shell/extensions" "$W/config/glib-2.0/settings" "$W/cache" "$W/state" "$W/estado"
RUN=$(mktemp -d -p "${XDG_RUNTIME_DIR:-/tmp}" jesc-XXXXXX); chmod 700 "$RUN"
trap 'fusermount3 -u "$RUN/doc" 2>/dev/null; fusermount -u "$RUN/doc" 2>/dev/null; sleep 0.5; rm -rf "$RUN"' EXIT
cp -r "$EXT" "$W/data/gnome-shell/extensions/"
glib-compile-schemas "$W/data/gnome-shell/extensions/jarvis-overlay@jarvis.local/schemas"
# extensión SOLO de prueba: unsafe_mode para Screenshot/Eval desde gdbus en la sesión aislada (simular la Esc del usuario)
U=$W/data/gnome-shell/extensions/jarvis-test-unsafe@jarvis.local; mkdir -p "$U"
echo '{"uuid":"jarvis-test-unsafe@jarvis.local","name":"SOLO PRUEBA anidada: unsafe_mode","description":"Solo para el shell headless de prueba","shell-version":["50"]}' > "$U/metadata.json"
echo "import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
export default class T extends Extension { enable(){ global.context.unsafe_mode = true; } disable(){ global.context.unsafe_mode = false; } }" > "$U/extension.js"
SOCK=$RUN/jarvis/bus-escritorio-prueba.sock; MEDIOS=$W/medios
# esquema del backend (rama app/control-total) para validar cada mensaje; sin él, la prueba sigue sin validar
ESQUEMA=${ESQUEMA_BUS:-$T/../../../wt-control/jarvis/ipc/schema/bus-v1.schema.json}
cat > "$W/config/glib-2.0/settings/keyfile" <<KF
[org/gnome/shell]
enabled-extensions=['jarvis-overlay@jarvis.local', 'jarvis-test-unsafe@jarvis.local']
disable-user-extensions=false
welcome-dialog-last-shown-version='999'

[org/gnome/desktop/input-sources]
sources=[('xkb', 'latam')]

[org/gnome/shell/extensions/jarvis-overlay]
socket-ruta='$SOCK'
medios-dir='$MEDIOS'
app-comando='true'
widget-mostrar=false
KF
export XDG_DATA_HOME=$W/data XDG_CONFIG_HOME=$W/config XDG_RUNTIME_DIR=$RUN XDG_CACHE_HOME=$W/cache XDG_STATE_HOME=$W/state GSETTINGS_BACKEND=keyfile
unset WAYLAND_DISPLAY DISPLAY DBUS_SESSION_BUS_ADDRESS
export T W CAP SOCK MEDIOS EXTRA ESQUEMA
dbus-run-session -- bash -c '
  taskset -c 0,1 nice -n 19 gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x720 --wayland-display jarvis-esc-0 > "$W/shell.log" 2>&1 & S=$!
  for i in $(seq 1 60); do gdbus introspect --session --dest local.jarvis.Overlay --object-path /local/jarvis/Overlay >/dev/null 2>&1 && break; sleep 0.5; done
  export WAYLAND_DISPLAY=jarvis-esc-0 GDK_BACKEND=wayland GDK_DEBUG=no-portals GTK_A11Y=none
  taskset -c 0,1 nice -n 19 python3 "$T/bus_escritorio.py" --sock "$SOCK" --dir "$W/estado" --medios "$MEDIOS" --capturas "$CAP" --esquema "$ESQUEMA" $EXTRA 2>&1 | tee "$W/guion.log"
  kill $S; for i in $(seq 1 20); do kill -0 $S 2>/dev/null || break; sleep 0.25; done; kill -9 $S 2>/dev/null; true
'
echo "--- shell.log (jarvis / errores JS) ---"
grep -iE "jarvis|JS ERROR|JS WARNING|Gjs-CRITICAL|No keycode" "$W/shell.log" | grep -v "jarvis-esc-0" | head -40
# privacidad: ningún texto tecleado debe aparecer en el log del shell
if grep -qiE "ÑANDÚ|Reemplazado|hunter2|4111|canción" "$W/shell.log"; then echo "FALLO privacidad: hay texto tecleado en shell.log"; else echo "OK   privacidad: shell.log sin textos tecleados"; fi
echo "estado temporal: $W"
