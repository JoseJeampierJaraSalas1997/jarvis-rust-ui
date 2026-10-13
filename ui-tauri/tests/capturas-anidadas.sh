#!/bin/bash
# Capturas de la app Jarvis SIN tocar la sesión gráfica real (ni su foco, ni su teclado, ni su D-Bus):
#  - GNOME Shell 50 headless anidado (--headless --virtual-monitor) con su propia sesión D-Bus (dbus-run-session);
#  - XDG_* propios en un directorio temporal (cachés/almacenamiento de WebKit incluidos) y runtime propio
#    ($XDG_RUNTIME_DIR/japp-XXXXXX), así que el socket real $XDG_RUNTIME_DIR/jarvis/bus-v1.sock nunca se toca;
#  - sin DISPLAY ni WAYLAND_DISPLAY de la sesión real: la ventana solo existe dentro del shell anidado;
#  - bus falso (tests/bus_falso.py) en un socket del runtime temporal.
# La app guarda sus capturas con el snapshot de WebKit (JARVIS_UI_CAPTURA, pasos «!captura:x» del autotest) y el escritorio
# anidado se captura con org.gnome.Shell.Screenshot de la sesión D-Bus aislada (extensión unsafe_mode SOLO en el entorno temporal).
# Uso: tests/capturas-anidadas.sh DIR_CAPTURAS [PREFIJO]        (APP_TMP=dir para el estado temporal)
#      GUION=capturas_v110.py tests/capturas-anidadas.sh DIR v110   (v1.10: carpetas del estudio y flujos)
set -uo pipefail
T=$(cd "$(dirname "$0")" && pwd); UI=$T/..
BIN=$UI/src-tauri/target/release/ui-tauri
CAP=${1:?uso: capturas-anidadas.sh DIR_CAPTURAS [PREFIJO]}; PRE=${2:-v19}; mkdir -p "$CAP"; CAP=$(cd "$CAP" && pwd)
[ -x "$BIN" ] || { echo "falta $BIN (cargo build --release)"; exit 1; }
W=${APP_TMP:-$(mktemp -d -t jarvis-app-XXXXXX)}; mkdir -p "$W"
rm -rf "$W/data" "$W/config" "$W/cache" "$W/state"
mkdir -p "$W/data/gnome-shell/extensions" "$W/config/glib-2.0/settings" "$W/cache" "$W/state"
RUN=$(mktemp -d -p "${XDG_RUNTIME_DIR:-/tmp}" japp-XXXXXX); chmod 700 "$RUN"
trap 'fusermount3 -u "$RUN/doc" 2>/dev/null; fusermount -u "$RUN/doc" 2>/dev/null; sleep 0.5; rm -rf "$RUN"' EXIT
U=$W/data/gnome-shell/extensions/jarvis-test-unsafe@jarvis.local; mkdir -p "$U"
echo '{"uuid":"jarvis-test-unsafe@jarvis.local","name":"SOLO PRUEBA anidada: unsafe_mode","description":"Solo para el shell headless de prueba","shell-version":["50"]}' > "$U/metadata.json"
echo "import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
export default class T extends Extension { enable(){ global.context.unsafe_mode = true; } disable(){ global.context.unsafe_mode = false; } }" > "$U/extension.js"
# copia de la isla de ESTE repo (nunca la instalada en ~/.local), apuntando al bus falso
cp -r "$UI/../ui-overlay-gnome/jarvis-overlay@jarvis.local" "$W/data/gnome-shell/extensions/"
glib-compile-schemas "$W/data/gnome-shell/extensions/jarvis-overlay@jarvis.local/schemas"
cat > "$W/config/glib-2.0/settings/keyfile" <<KF
[org/gnome/shell]
enabled-extensions=['jarvis-overlay@jarvis.local', 'jarvis-test-unsafe@jarvis.local']
disable-user-extensions=false
welcome-dialog-last-shown-version='999'

[org/gnome/desktop/interface]
color-scheme='prefer-dark'

[org/gnome/shell/extensions/jarvis-overlay]
socket-ruta='$RUN/jarvis/bus-app-test.sock'
app-comando='touch $W/clic-isla'
KF
export XDG_DATA_HOME=$W/data XDG_CONFIG_HOME=$W/config XDG_RUNTIME_DIR=$RUN XDG_CACHE_HOME=$W/cache XDG_STATE_HOME=$W/state GSETTINGS_BACKEND=keyfile
unset WAYLAND_DISPLAY DISPLAY DBUS_SESSION_BUS_ADDRESS
export T W CAP PRE BIN GUION SOCK=$RUN/jarvis/bus-app-test.sock
dbus-run-session -- bash -c '
  nice -n 10 gnome-shell --headless --wayland --no-x11 --virtual-monitor 1440x900 --wayland-display jarvis-app-0 > "$W/shell.log" 2>&1 & S=$!
  for i in $(seq 1 40); do gdbus introspect --session --dest org.gnome.Shell --object-path /org/gnome/Shell >/dev/null 2>&1 && break; sleep 0.5; done
  sleep 2
  export WAYLAND_DISPLAY=jarvis-app-0 GDK_BACKEND=wayland GDK_DEBUG=no-portals GTK_A11Y=none WEBKIT_DISABLE_DMABUF_RENDERER=1 __NV_DISABLE_EXPLICIT_SYNC=1
  python3 "$T/${GUION:-capturas_v19.py}" 2>&1 | tee "$W/guion.log"
  kill $S; for i in $(seq 1 20); do kill -0 $S 2>/dev/null || break; sleep 0.25; done; kill -9 $S 2>/dev/null; true
'
echo "estado temporal: $W"
