// GSettings tolerante a un esquema desfasado. Sin imports de GI: se prueba con Node en tests/ajustes.test.mjs.
// En Wayland GNOME Shell no recarga una extensión sin cerrar sesión, así que el JS nuevo puede encontrarse con el esquema compilado de
// antes (o con uno sin `glib-compile-schemas`). El Gio.Settings de GJS lanza «GSettings key … not found» si se pide una clave que el
// esquema cargado no tiene, y eso tumbaba enable() entero: el 14/10 la isla estuvo caída todo el día por `widget-plegado`.
// Aquí cada clave se comprueba antes con `settings_schema.has_key()`. Si falta, se usa su valor por defecto (avisando una vez en el
// log), y lo que se escriba vive solo en memoria, con su `changed::<clave>`, hasta la próxima sesión.

/** Claves y valores por defecto del esquema (schemas/…gschema.xml; tests/ajustes.test.mjs comprueba que coinciden). */
export const DEFECTOS = Object.freeze({
    'atajo': ['<Super>space'], 'forzar-atajo': false, 'auto-mostrar': true, 'ocultar-tras-ms': 4000, 'socket-ruta': '',
    'atencion-al-frente': true, 'app-comando': '',
    // v1.10 C — widget
    'widget-mostrar': true, 'widget-modo': 'encima', 'widget-ocultar-pantalla-completa': true, 'widget-opacidad': 92,
    'widget-x': -1, 'widget-y': -1, 'widget-plegado': false,
    // v1.17
    'medios-dir': '',
});

// sin defecto conocido: el cero de cada tipo
const CERO = {boolean: false, int: 0, string: '', strv: []};
const copia = v => Array.isArray(v) ? [...v] : v;

export class AjustesSeguros {
    /**
     * @param settings Gio.Settings de la extensión (o null si no se pudo cargar el esquema: todo queda en memoria)
     * @param defectos valores por defecto por clave
     * @param avisar función de log (una vez por clave que falte)
     */
    constructor(settings, defectos = DEFECTOS, avisar = m => console.warn(m)) {
        this.crudo = settings ?? null;   // el Gio.Settings real: Main.wm.addKeybinding lo necesita (solo con tiene())
        this._defectos = defectos; this._avisar = avisar;
        this._mem = new Map();            // valores escritos en claves que faltan
        this._sigs = new Map();           // id (negativo) → [clave, cb] de las claves que faltan
        this._n = 0; this._avisadas = new Set();
    }

    /** ¿El esquema cargado tiene la clave? */
    tiene(k) {
        try { return !!this.crudo?.settings_schema?.has_key(k); } catch (e) { return false; }
    }

    _leer(tipo, k) {
        if (this.tiene(k)) return this.crudo[`get_${tipo}`](k);
        if (!this._avisadas.has(k)) {
            this._avisadas.add(k);
            this._avisar(`[jarvis-overlay] el esquema cargado no tiene la clave '${k}' (¿esquema desfasado?): uso su valor por defecto. ` +
                'Compila los esquemas (glib-compile-schemas) y vuelve a iniciar sesión.');
        }
        if (this._mem.has(k)) return copia(this._mem.get(k));
        return copia(k in this._defectos ? this._defectos[k] : CERO[tipo]);
    }

    _escribir(tipo, k, v) {
        if (this.tiene(k)) return this.crudo[`set_${tipo}`](k, v);
        this._mem.set(k, copia(v));
        for (const [clave, cb] of [...this._sigs.values()]) if (clave === k) cb(this, k);
        return false;   // no se guardó en dconf
    }

    get_boolean(k) { return this._leer('boolean', k); }
    get_int(k) { return this._leer('int', k); }
    get_string(k) { return this._leer('string', k); }
    get_strv(k) { return this._leer('strv', k); }
    set_boolean(k, v) { return this._escribir('boolean', k, v); }
    set_int(k, v) { return this._escribir('int', k, v); }
    set_string(k, v) { return this._escribir('string', k, v); }
    set_strv(k, v) { return this._escribir('strv', k, v); }

    /** `changed::<clave>` de una clave que falta se atiende aquí (ids negativos: nunca chocan con los de GObject). */
    connect(senal, cb) {
        const k = senal.startsWith('changed::') ? senal.slice('changed::'.length) : null;
        if (this.crudo && (k === null || this.tiene(k))) return this.crudo.connect(senal, cb);
        const id = -(++this._n);
        this._sigs.set(id, [k, cb]);
        return id;
    }

    disconnect(id) {
        if (id < 0) this._sigs.delete(id);
        else this.crudo?.disconnect(id);
    }
}
