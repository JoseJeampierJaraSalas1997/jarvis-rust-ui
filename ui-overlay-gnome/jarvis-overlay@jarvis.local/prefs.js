import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class JarvisOverlayPrefs extends ExtensionPreferences {
    fillPreferencesWindow(win) {
        const s = this.getSettings(), page = new Adw.PreferencesPage(), g = new Adw.PreferencesGroup({title: 'Jarvis Isla'});
        const atajo = new Adw.EntryRow({title: 'Atajo (formato GTK, p. ej. <Super><Alt>j)', text: s.get_strv('atajo').join(','), show_apply_button: true});
        atajo.connect('apply', () => s.set_strv('atajo', atajo.text.split(',').map(x => x.trim()).filter(Boolean)));
        g.add(atajo);
        for (const [k, t] of [['forzar-atajo', 'Registrar el atajo aunque choque con otro'], ['auto-mostrar', 'Mostrar la isla al hablar con Jarvis'],
            ['atencion-al-frente', 'Traer Jarvis al frente cuando necesita tu aprobación']]) {
            const r = new Adw.SwitchRow({title: t}); s.bind(k, r, 'active', Gio.SettingsBindFlags.DEFAULT); g.add(r);
        }
        for (const [k, t] of [['socket-ruta', 'Socket bus-v1 (vacío = predeterminado)'], ['app-comando', 'Comando al hacer clic (vacío = jarvis-app)']]) {
            const e = new Adw.EntryRow({title: t, text: s.get_string(k), show_apply_button: true});
            e.connect('apply', () => s.set_string(k, e.text)); g.add(e);
        }
        page.add(g); win.add(page);
    }
}
