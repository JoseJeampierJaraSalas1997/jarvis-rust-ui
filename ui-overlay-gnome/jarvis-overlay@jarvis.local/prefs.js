import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {DEFECTOS} from './ajustes.js';

export default class JarvisOverlayPrefs extends ExtensionPreferences {
    fillPreferencesWindow(win) {
        const s = this.getSettings(), page = new Adw.PreferencesPage(), g = new Adw.PreferencesGroup({title: 'Jarvis Isla'});
        // Con un esquema desfasado (sin recompilar) s.bind() y s.get_*() lanzan: las filas de las claves que falten no se ponen
        const hay = k => s.settings_schema.has_key(k), faltan = Object.keys(DEFECTOS).filter(k => !hay(k));
        if (faltan.length) g.description = `Esquema desfasado (faltan ${faltan.join(', ')}): compílalo con glib-compile-schemas y vuelve a iniciar sesión.`;
        if (hay('atajo')) {
            const atajo = new Adw.EntryRow({title: 'Atajo (formato GTK, p. ej. <Super><Alt>j)', text: s.get_strv('atajo').join(','), show_apply_button: true});
            atajo.connect('apply', () => s.set_strv('atajo', atajo.text.split(',').map(x => x.trim()).filter(Boolean)));
            g.add(atajo);
        }
        for (const [k, t] of [['forzar-atajo', 'Registrar el atajo aunque choque con otro'], ['auto-mostrar', 'Mostrar la isla al hablar con Jarvis'],
            ['atencion-al-frente', 'Traer Jarvis al frente cuando necesita tu aprobación']].filter(([k]) => hay(k))) {
            const r = new Adw.SwitchRow({title: t}); s.bind(k, r, 'active', Gio.SettingsBindFlags.DEFAULT); g.add(r);
        }
        for (const [k, t] of [['socket-ruta', 'Socket bus-v1 (vacío = predeterminado)'], ['app-comando', 'Comando al hacer clic (vacío = jarvis-app)']].filter(([k]) => hay(k))) {
            const e = new Adw.EntryRow({title: t, text: s.get_string(k), show_apply_button: true});
            e.connect('apply', () => s.set_string(k, e.text)); g.add(e);
        }
        page.add(g);

        // v1.10 C — widget de escritorio
        const w = new Adw.PreferencesGroup({title: 'Widget de escritorio',
            description: 'Tarjeta con el orbe, la hora, el último intercambio, las aprobaciones pendientes y el progreso. Arrástrala para moverla.'});
        const interruptor = (k, t) => { if (!hay(k)) return; const r = new Adw.SwitchRow({title: t}); s.bind(k, r, 'active', Gio.SettingsBindFlags.DEFAULT); w.add(r); };
        interruptor('widget-mostrar', 'Mostrar el widget');
        if (hay('widget-modo')) {
            const MODOS = [['encima', 'Siempre encima de las ventanas'], ['escritorio', 'Solo en el escritorio (debajo de las ventanas)']];
            const modo = new Adw.ComboRow({title: 'Dónde se ve', model: Gtk.StringList.new(MODOS.map(m => m[1]))});
            const leerModo = () => { modo.selected = Math.max(0, MODOS.findIndex(m => m[0] === s.get_string('widget-modo'))); };
            leerModo();
            modo.connect('notify::selected', () => { const v = MODOS[modo.selected]?.[0]; if (v && v !== s.get_string('widget-modo')) s.set_string('widget-modo', v); });
            s.connect('changed::widget-modo', leerModo);
            w.add(modo);
        }
        interruptor('widget-ocultar-pantalla-completa', 'Ocultarlo con una app a pantalla completa');
        interruptor('widget-plegado', 'Plegado a una burbuja');
        if (hay('widget-opacidad')) {
            const op = Adw.SpinRow.new_with_range(30, 100, 1);
            op.title = 'Opacidad (%)';
            s.bind('widget-opacidad', op, 'value', Gio.SettingsBindFlags.DEFAULT); w.add(op);
        }
        if (hay('widget-x') && hay('widget-y')) {
            const pos = new Adw.ActionRow({title: 'Posición', subtitle: 'Vuelve a la esquina inferior derecha del monitor principal'});
            const btn = new Gtk.Button({label: 'Restablecer', valign: Gtk.Align.CENTER});
            btn.connect('clicked', () => { s.set_int('widget-x', -1); s.set_int('widget-y', -1); });
            pos.add_suffix(btn); w.add(pos);
        }
        page.add(w);
        win.add(page);
    }
}
