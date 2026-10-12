import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class JarvisOverlayPrefs extends ExtensionPreferences {
    fillPreferencesWindow(win) {
        const s = this.getSettings(), page = new Adw.PreferencesPage(), g = new Adw.PreferencesGroup({title: 'Jarvis Overlay'});
        const atajo = new Adw.EntryRow({title: 'Atajo (formato GTK, p. ej. <Super><Alt>j)', text: s.get_strv('atajo').join(',')});
        atajo.connect('apply', () => s.set_strv('atajo', atajo.text.split(',').map(x => x.trim()).filter(Boolean)));
        atajo.show_apply_button = true;
        g.add(atajo);
        for (const [k, t] of [['forzar-atajo', 'Registrar el atajo aunque choque con otro'], ['auto-mostrar', 'Mostrar al cambiar de estado']]) {
            const r = new Adw.SwitchRow({title: t}); s.bind(k, r, 'active', Gio.SettingsBindFlags.DEFAULT); g.add(r);
        }
        const sock = new Adw.EntryRow({title: 'Socket bus-v1 (vacío = predeterminado)', text: s.get_string('socket-ruta'), show_apply_button: true});
        sock.connect('apply', () => s.set_string('socket-ruta', sock.text)); g.add(sock);
        page.add(g); win.add(page);
    }
}
