#!/bin/bash
# Prueba anidada AISLADA (XDG_* y GSettings propios; no toca la sesión real)
T=$(cd "$(dirname "$0")" && pwd); B=$T/../../ui-tauri/src-tauri/target/release/sim-bus
export XDG_DATA_HOME=$T/data XDG_CONFIG_HOME=$T/config XDG_RUNTIME_DIR=$T/run XDG_CACHE_HOME=$T/cache XDG_STATE_HOME=$T/state GSETTINGS_BACKEND=keyfile
unset WAYLAND_DISPLAY DISPLAY
shot(){ gdbus call --session --dest org.gnome.Shell.Screenshot --object-path /org/gnome/Shell/Screenshot --method org.gnome.Shell.Screenshot.Screenshot false false "$T/capturas/$1.png" >/dev/null 2>>$T/shot.err; echo "captura $1 $(date +%T.%N|cut -c1-12)"; }
ov(){ gdbus call --session --dest local.jarvis.Overlay --object-path /local/jarvis/Overlay --method local.jarvis.Overlay.$1 "${@:2}"; }
prop(){ gdbus call --session --dest local.jarvis.Overlay --object-path /local/jarvis/Overlay --method org.freedesktop.DBus.Properties.Get local.jarvis.Overlay $1; }
nice -n 19 gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x720 --wayland-display jarvis-test-0 > $T/shell.log 2>&1 & S=$!
for i in $(seq 1 30); do gdbus introspect --session --dest local.jarvis.Overlay --object-path /local/jarvis/Overlay >/dev/null 2>&1 && break; sleep 0.5; done
echo "fuente inicial: $(prop FuenteActiva)"
# 1) Fallback D-Bus (sin socket)
ov SetEstado escuchando; sleep 0.6; shot 01-dbus-escuchando
ov SetEstado pensando; sleep 0.6; shot 02-dbus-pensando
ov SetEstado hablando; ov SetRms 0.9; sleep 0.4; shot 03-dbus-hablando-rms09
ov SetRms 0.0; sleep 0.6; shot 04-dbus-hablando-rms0
ov SetEstado inactivo
# 2) Socket JSONL con sim-bus (ciclo: escuchando 0-3 s, pensando 3-5 s, hablando 5-11 s)
JARVIS_BUS_SOCK=$T/run/jarvis/bus-v1-sim.sock $B > $T/sim.log 2>&1 & SB=$!
sleep 6; echo "fuente con sim-bus: $(prop FuenteActiva) estado: $(prop Estado)"
# esperar al inicio de un ciclo
for i in $(seq 1 60); do prop Estado | grep -q escuchando && break; sleep 0.2; done; sleep 0.4; shot 05-sock-escuchando
for i in $(seq 1 60); do prop Estado | grep -q pensando && break; sleep 0.2; done; sleep 0.8; shot 06-sock-pensando
for i in $(seq 1 60); do prop Estado | grep -q hablando && break; sleep 0.2; done; sleep 1.5; shot 07-sock-hablando
kill $SB; sleep 1; echo "fuente tras matar sim-bus: $(prop FuenteActiva)"
grep -iE 'jarvis|JS ERROR|error' $T/shell.log | grep -v 'gnome-remote' | head -20
kill $S; sleep 2; kill -9 $S 2>/dev/null; true
