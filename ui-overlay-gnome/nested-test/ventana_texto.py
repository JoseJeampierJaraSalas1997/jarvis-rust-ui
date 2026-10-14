#!/usr/bin/env python3
"""v1.17 B — ventana GTK4 de prueba para el control del escritorio (solo en el shell anidado).

Un área de texto que vuelca su estado a un JSON en cada cambio: el texto, los clics (x, y, botón) y el desplazamiento acumulado.
Así el guion comprueba lo que de verdad le llegó a una app (tildes, ñ, mayúsculas, símbolos, saltos de línea, clics, rueda).

Uso: ventana_texto.py --titulo T --salida estado.json [--app-id ID] [--sin-im]
  --sin-im: GTK sin el método de entrada de Wayland (text-input) → la extensión tiene que teclear tecla a tecla con keyvals.
"""
import argparse, json, os

P = argparse.ArgumentParser()
P.add_argument("--titulo", required=True)
P.add_argument("--salida", required=True)
P.add_argument("--app-id", default=None)
P.add_argument("--sin-im", action="store_true")
A = P.parse_args()
if A.sin_im:
    os.environ["GTK_IM_MODULE"] = "gtk-im-context-simple"

import gi  # noqa: E402
gi.require_version("Gtk", "4.0")
from gi.repository import Gtk, GLib  # noqa: E402

estado = {"texto": "", "clics": [], "scroll_dy": 0.0, "scroll_dx": 0.0, "teclas": 0}


def volcar():
    tmp = A.salida + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(estado, f, ensure_ascii=False)
    os.replace(tmp, A.salida)


def activar(app):
    w = Gtk.ApplicationWindow(application=app, title=A.titulo)
    w.set_default_size(900, 520)
    caja = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6, margin_top=12, margin_start=12, margin_end=12, margin_bottom=12)
    lbl = Gtk.Label(label=A.titulo, xalign=0)
    tv = Gtk.TextView(monospace=False, wrap_mode=Gtk.WrapMode.WORD_CHAR)
    sw = Gtk.ScrolledWindow(vexpand=True)
    sw.set_child(tv)
    # relleno para poder desplazar
    zona = Gtk.Label(label="\n".join(f"línea de relleno {i}" for i in range(200)), xalign=0)
    sw2 = Gtk.ScrolledWindow(vexpand=True)
    sw2.set_child(zona)
    caja.append(lbl); caja.append(sw); caja.append(sw2)
    w.set_child(caja)
    buf = tv.get_buffer()

    def cambio(b):
        estado["texto"] = b.get_text(b.get_start_iter(), b.get_end_iter(), True)
        volcar()
    buf.connect("changed", cambio)

    clic = Gtk.GestureClick(button=0)
    clic.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)

    def pulsado(g, n, x, y):
        estado["clics"].append([round(x), round(y), g.get_current_button(), n]); volcar()
    clic.connect("pressed", pulsado)
    w.add_controller(clic)

    def scroll(c, dx, dy):
        estado["scroll_dx"] += dx; estado["scroll_dy"] += dy; volcar()
        return False
    sc = Gtk.EventControllerScroll(flags=Gtk.EventControllerScrollFlags.BOTH_AXES)
    sc.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
    sc.connect("scroll", scroll)
    sw2.add_controller(sc)

    tecla = Gtk.EventControllerKey()
    tecla.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)

    def kp(c, kv, kc, st):
        estado["teclas"] += 1; volcar(); return False
    tecla.connect("key-pressed", kp)
    w.add_controller(tecla)

    w.present()
    tv.grab_focus()
    volcar()


app = Gtk.Application(application_id=A.app_id)
app.connect("activate", activar)
app.run([])
