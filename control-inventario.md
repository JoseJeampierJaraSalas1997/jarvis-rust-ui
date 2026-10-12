# Inventario control PC (solo lectura) — 2026-10-12
Ubuntu 26.04.1 LTS · GNOME Shell 50.1 · XDG_SESSION_TYPE=wayland
xdg-desktop-portal 1.21.1 · xdg-desktop-portal-gnome 50.0 · -gtk 1.15.3

## Portales (org.freedesktop.portal.Desktop)
- RemoteDesktop v2, AvailableDeviceTypes=7 (teclado|puntero|touch)
- ScreenCast v5, AvailableSourceTypes=7 (monitor|ventana|virtual), CursorModes=7
- GlobalShortcuts v1
- InputCapture v1, SupportedCapabilities=15
- Además: Clipboard v1, Screenshot v2, Notification v3, etc.

## Mutter directo
org.gnome.Mutter.RemoteDesktop Version=1 (SupportedDeviceTypes=7), org.gnome.Mutter.ScreenCast Version=4, org.gnome.Mutter.InputCapture, org.gnome.Shell.Introspect/Screenshot/Screencast.

## libei
libei1, libeis1, liboeffis1 1.5.0-3 (runtime; sin paquetes -dev).

## ydotool
No instalado (tampoco wtype/dotool). /dev/uinput root:root 0660 + ACL user:jp_admin:rw- (acceso uinput SIN root ya disponible, probablemente ACL de logind/uaccess). jp_admin no está en grupo input.

## AT-SPI
org.a11y.Bus activo (unix:/run/user/1000/at-spi/bus); toolkit-accessibility=false.

## Rust
rustc/cargo NO instalados.

## Atajos (no tocar)
- custom0 'Jarvis PTT' <Super>space -> ~/jarvis-personal/app/.venv/bin/jarvis-ctl ptt
- custom1 'Jarvis escucha (manos libres)' <Control><Alt>j -> jarvis-ctl escucha
