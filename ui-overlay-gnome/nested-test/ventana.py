#!/usr/bin/env python3
"""Ventana GTK4 de relleno para la prueba anidada: «app cualquiera» de fondo o la falsa app «Jarvis» (título)."""
import sys
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import Gtk

titulo = sys.argv[1] if len(sys.argv) > 1 else "Página de ejemplo"
css = Gtk.CssProvider()
css.load_from_string("window { background: linear-gradient(135deg, #f4f6fb, #dfe7f5); } "
                     ".t { font-size: 34px; font-weight: 700; color: #1d2a44; } .s { font-size: 16px; color: #4a5875; }")
Gtk.StyleContext.add_provider_for_display(__import__("gi.repository.Gdk", fromlist=["Gdk"]).Display.get_default(), css, 800)


def activar(app):
    w = Gtk.ApplicationWindow(application=app, title=titulo)
    w.set_default_size(1100, 560)
    caja = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12, margin_top=120, margin_start=80)
    a = Gtk.Label(label=titulo, xalign=0); a.add_css_class("t")
    b = Gtk.Label(label="Contenido de otra aplicación: la isla de Jarvis aparece encima, arriba al centro.", xalign=0); b.add_css_class("s")
    caja.append(a); caja.append(b); w.set_child(caja)
    w.maximize(); w.present()


app = Gtk.Application(application_id=None)
app.connect("activate", activar)
app.run([])
