// Jarvis Overlay (GNOME Shell 50, ESM). Overlay no interactivo (click-through) en Main.layoutManager.uiGroup,
// por encima de todas las ventanas y visible en todos los workspaces.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const ESTADOS = ['inactivo', 'escuchando', 'pensando', 'hablando', 'urgente', 'pausado', 'error'];
// archivo de icono (paquete «Umbral»): pensando -> procesando
const ICONO = {inactivo: 'inactivo', escuchando: 'escuchando', pensando: 'procesando', hablando: 'hablando',
    urgente: 'urgente', pausado: 'pausado', error: 'error'};
const ETIQUETA = {inactivo: 'Inactivo', escuchando: 'Escuchando…', pensando: 'Pensando…', hablando: 'Hablando',
    urgente: 'Urgente', pausado: 'Pausado', error: 'Error'};
const COLOR = {inactivo: '#00D4FF', escuchando: '#00E5B0', pensando: '#0088FF', hablando: '#00D4FF',
    urgente: '#FF6B4A', pausado: '#7a8a99', error: '#E8B84A'};

const DBUS_XML = `<node><interface name="local.jarvis.Overlay">
  <method name="SetEstado"><arg type="s" direction="in" name="estado"/></method>
  <method name="SetRms"><arg type="d" direction="in" name="rms"/></method>
  <method name="Mostrar"><arg type="b" direction="in" name="visible"/></method>
  <method name="Alternar"/>
  <property name="Estado" type="s" access="read"/>
  <property name="FuenteActiva" type="s" access="read"/>
</interface></node>`;

// Normaliza mensajes bus-v1 (y alias state_changed / rms) -> {estado} | {rms}
export function interpretar(obj) {
    if (!obj || typeof obj !== 'object') return null;
    const n = obj.nombre ?? obj.type ?? obj.event, d = obj.datos ?? obj.data ?? obj;
    if (obj.v !== undefined && obj.v !== 1) return null;
    if (n === 'estado.cambio' || n === 'state_changed') {
        const e = d.estado ?? d.state;
        return ESTADOS.includes(e) ? {estado: e} : null;
    }
    if (n === 'tts.envelope') {
        const f = Array.isArray(d.frames) && d.frames.length ? d.frames[d.frames.length - 1] : null;
        return f && typeof f.rms === 'number' ? {rms: Math.min(1, Math.max(0, f.rms))} : null;
    }
    if (n === 'rms' && typeof d.rms === 'number') return {rms: Math.min(1, Math.max(0, d.rms))};
    if (n === 'hola' && obj.tipo === 'resp' && d.estado?.estado) return ESTADOS.includes(d.estado.estado) ? {estado: d.estado.estado} : null;
    return null;
}

export default class JarvisOverlay extends Extension {
    enable() {
        this._s = this.getSettings();
        this._estado = 'inactivo'; this._rmsObj = 0; this._rms = 0; this._fuente = 'ninguna';
        this._construir();
        this._conectarAtajo();
        this._exportarDbus();
        this._backoff = 250; this._conectarBus();
        this._sigs = [this._s.connect('changed::atajo', () => this._conectarAtajo()),
            this._s.connect('changed::forzar-atajo', () => this._conectarAtajo()),
            this._s.connect('changed::socket-ruta', () => this._reconectar(0)),
            this._s.connect('changed::tamano', () => this._ubicar()),
            this._s.connect('changed::posicion', () => this._ubicar())];
        this._monSig = Main.layoutManager.connect('monitors-changed', () => this._ubicar());
    }

    disable() {
        this._sigs?.forEach(id => this._s.disconnect(id)); this._sigs = null;
        if (this._monSig) Main.layoutManager.disconnect(this._monSig); this._monSig = 0;
        if (this._atajoActivo) Main.wm.removeKeybinding('atajo'); this._atajoActivo = false;
        for (const k of ['_tAnim', '_tOcultar', '_tReco']) if (this[k]) { GLib.source_remove(this[k]); this[k] = 0; }
        this._cerrarBus();
        if (this._dbus) { this._dbus.unexport(); this._dbus = null; }
        if (this._nombreId) { Gio.bus_unown_name(this._nombreId); this._nombreId = 0; }
        this._raiz?.destroy(); this._raiz = null; this._s = null;
    }

    // ---------- UI ----------
    _construir() {
        this._raiz = new St.Widget({reactive: false, can_focus: false, track_hover: false, visible: false,
            layout_manager: new Clutter.BinLayout(), name: 'jarvis-overlay'});
        this._halo = new St.Widget({reactive: false, x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._icono = new St.Icon({reactive: false, x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._etq = new St.Label({reactive: false, x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.END,
            style: 'font-weight:600;font-size:13px;color:#E6FBFF;text-shadow:0 0 6px #00D4FF;'});
        this._raiz.add_child(this._halo); this._raiz.add_child(this._icono); this._raiz.add_child(this._etq);
        Main.layoutManager.uiGroup.add_child(this._raiz);   // sobre window_group: encima de cualquier ventana, todos los workspaces
        Main.layoutManager.uiGroup.set_child_above_sibling(this._raiz, null);
        this._ubicar(); this._pintarEstado();
    }

    _ubicar() {
        if (!this._raiz) return;
        const t = this._s.get_int('tamano'), m = Main.layoutManager.primaryMonitor; if (!m) return;
        const W = t * 1.6, H = t * 1.6 + 24;
        this._raiz.set_size(W, H);
        this._halo.set_size(t * 1.2, t * 1.2); this._halo.set_pivot_point(0.5, 0.5);
        this._icono.icon_size = t * 0.7;
        const pos = this._s.get_string('posicion');
        let x = m.x + (m.width - W) / 2, y = m.y + (m.height - H) / 2;
        if (pos === 'arriba') y = m.y + 48;
        if (pos === 'abajo-derecha') { x = m.x + m.width - W - 24; y = m.y + m.height - H - 24; }
        this._raiz.set_position(Math.round(x), Math.round(y));
    }

    _pintarEstado() {
        const e = this._estado, c = COLOR[e] ?? '#00D4FF';
        const f = Gio.File.new_for_path(`${this.path}/icons/tray-${ICONO[e]}-color-oscuro.svg`);
        this._icono.gicon = new Gio.FileIcon({file: f});
        this._etq.text = ETIQUETA[e] ?? e;
        this._halo.style = `border-radius:9999px;border:3px solid ${c};background-color:rgba(2,5,10,0.55);box-shadow:0 0 24px ${c};`;
    }

    _mostrar(v) {
        if (!this._raiz) return;
        if (v) {
            Main.layoutManager.uiGroup.set_child_above_sibling(this._raiz, null);
            this._raiz.show();
            if (!this._tAnim) this._tAnim = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => this._animar());
        } else {
            this._raiz.hide();
            if (this._tAnim) { GLib.source_remove(this._tAnim); this._tAnim = 0; }   // sin trabajo con el overlay oculto
        }
    }

    _animar() {
        // attack ~15 ms / release ~80 ms a 60 Hz (coef. por frame de 16 ms)
        const obj = this._estado === 'hablando' ? this._rmsObj : 0;
        const k = obj > this._rms ? 0.65 : 0.18;
        this._rms += (obj - this._rms) * k;
        const base = this._estado === 'pensando' ? 1 + 0.04 * Math.sin(GLib.get_monotonic_time() / 2e5) : 1;
        const s = base + this._rms * 0.35;
        this._halo.set_scale(s, s);
        this._halo.opacity = Math.round(150 + 105 * Math.min(1, this._rms * 1.5));
        return GLib.SOURCE_CONTINUE;
    }

    _aplicar(r) {
        if (!r) return;
        if (r.rms !== undefined) { this._rmsObj = r.rms; return; }
        if (r.estado && r.estado !== this._estado) {
            this._estado = r.estado; this._pintarEstado();
            if (this._tOcultar) { GLib.source_remove(this._tOcultar); this._tOcultar = 0; }
            if (this._s.get_boolean('auto-mostrar')) {
                if (r.estado !== 'inactivo') this._mostrar(true);
                else {
                    const ms = this._s.get_int('ocultar-tras-ms');
                    if (ms > 0) this._tOcultar = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { this._tOcultar = 0; this._mostrar(false); return GLib.SOURCE_REMOVE; });
                }
            }
        }
    }

    // ---------- Atajo ----------
    _conflictos(accels) {
        const norm = a => a.toLowerCase().replace(/\s/g, '');
        const objetivo = new Set(accels.map(norm)), hall = [];
        const revisar = (schema, key, etiqueta, path = null) => {
            try {
                const src = Gio.SettingsSchemaSource.get_default(); if (!src.lookup(schema, true)) return;
                const g = path ? new Gio.Settings({schema_id: schema, path}) : new Gio.Settings({schema_id: schema});
                const v = g.get_value(key).deepUnpack(); const arr = Array.isArray(v) ? v : [v];
                for (const a of arr) if (objetivo.has(norm(a))) hall.push(`${etiqueta} (${a})`);
            } catch (e) { /* esquema ausente */ }
        };
        for (const k of ['switch-input-source', 'switch-input-source-backward'])
            revisar('org.gnome.desktop.wm.keybindings', k, `wm.keybindings ${k}`);
        revisar('org.freedesktop.ibus.general.hotkey', 'triggers', 'IBus triggers');
        try {
            const mk = new Gio.Settings({schema_id: 'org.gnome.settings-daemon.plugins.media-keys'});
            for (const p of mk.get_strv('custom-keybindings'))
                revisar('org.gnome.settings-daemon.plugins.media-keys.custom-keybinding', 'binding', `atajo personalizado ${p}`, p);
        } catch (e) {}
        return hall;
    }

    _conectarAtajo() {
        if (this._atajoActivo) { Main.wm.removeKeybinding('atajo'); this._atajoActivo = false; }
        const accels = this._s.get_strv('atajo'); if (!accels.length) return;
        const c = this._conflictos(accels);
        this._conflictosAtajo = c;
        if (c.length && !this._s.get_boolean('forzar-atajo')) {
            console.warn(`[jarvis-overlay] atajo ${accels} NO registrado: choca con ${c.join(', ')}. Cambia 'atajo' o activa 'forzar-atajo'.`);
            return;
        }
        Main.wm.addKeybinding('atajo', this._s, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.ALL,
            () => this._mostrar(!this._raiz.visible));
        this._atajoActivo = true;
    }

    // ---------- Bus-v1 (Unix socket JSONL) ----------
    _ruta() {
        const r = this._s.get_string('socket-ruta');
        return r || GLib.build_filenamev([GLib.get_user_runtime_dir(), 'jarvis', 'bus-v1.sock']);
    }

    _conectarBus() {
        this._tReco = 0;
        const cli = new Gio.SocketClient();
        const addr = Gio.UnixSocketAddress.new(this._ruta());
        this._cancel = new Gio.Cancellable();
        cli.connect_async(addr, this._cancel, (c, res) => {
            try { this._conn = c.connect_finish(res); }
            catch (e) { this._fuente = 'dbus'; this._reconectar(); return; }
            this._backoff = 250; this._fuente = 'socket';
            const hola = JSON.stringify({v: 1, tipo: 'cmd', nombre: 'hola', id: 'overlay-hola-1',
                datos: {cliente: 'gnome-overlay', version: '1', v_soportadas: [1], suscribir: ['estado.*', 'tts.*']}}) + '\n';
            try { this._conn.get_output_stream().write_bytes(new GLib.Bytes(new TextEncoder().encode(hola)), null); } catch (e) {}
            this._in = new Gio.DataInputStream({base_stream: this._conn.get_input_stream()});
            this._leer();
        });
    }

    _leer() {
        if (!this._in) return;
        this._in.read_line_async(GLib.PRIORITY_DEFAULT, this._cancel, (s, res) => {
            let linea;
            try { [linea] = s.read_line_finish_utf8(res); } catch (e) { linea = null; }
            if (linea === null) { this._cerrarBus(); this._fuente = 'dbus'; this._reconectar(); return; }
            if (linea.length <= 65536) { try { this._aplicar(interpretar(JSON.parse(linea))); } catch (e) {} }
            this._leer();
        });
    }

    _cerrarBus() {
        this._cancel?.cancel(); this._cancel = null;
        try { this._conn?.close(null); } catch (e) {}
        this._conn = null; this._in = null;
    }

    _reconectar(ms) {
        if (!this._s) return;
        if (this._tReco) GLib.source_remove(this._tReco);
        if (ms === 0) this._cerrarBus();
        const t = ms ?? this._backoff; this._backoff = Math.min(this._backoff * 2, 5000);
        this._tReco = GLib.timeout_add(GLib.PRIORITY_DEFAULT, t, () => { this._conectarBus(); return GLib.SOURCE_REMOVE; });
    }

    // ---------- Fallback D-Bus (sesión): local.jarvis.Overlay ----------
    _exportarDbus() {
        const self = this;
        this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_XML, {
            SetEstado(e) { if (self._fuente !== 'socket') self._aplicar({estado: e}); },
            SetRms(r) { if (self._fuente !== 'socket') self._aplicar({rms: Math.min(1, Math.max(0, r))}); },
            Mostrar(v) { self._mostrar(v); },
            Alternar() { self._mostrar(!self._raiz.visible); },
            get Estado() { return self._estado; },
            get FuenteActiva() { return self._fuente; },
        });
        this._dbus.export(Gio.DBus.session, '/local/jarvis/Overlay');
        this._nombreId = Gio.bus_own_name(Gio.BusType.SESSION, 'local.jarvis.Overlay', Gio.BusNameOwnerFlags.NONE, null, null, null);
    }
}
