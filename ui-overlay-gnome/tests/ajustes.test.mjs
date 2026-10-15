// node --test tests/ajustes.test.mjs — GSettings con un esquema desfasado (14/10: «GSettings key widget-plegado not found» tumbó la
// isla todo el día). Gio.Settings falso que se porta como el de GJS: con una clave que el esquema cargado no tiene, lanza.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {AjustesSeguros, DEFECTOS} from '../jarvis-overlay@jarvis.local/ajustes.js';

const DIR = new URL('../jarvis-overlay@jarvis.local/', import.meta.url);
const leer = n => readFileSync(new URL(n, DIR), 'utf8');

// Claves y defectos del esquema de verdad (schemas/*.gschema.xml)
function esquemaXml() {
    const xml = leer('schemas/org.gnome.shell.extensions.jarvis-overlay.gschema.xml');
    const ent = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const out = {};
    for (const [, nombre, tipo, cuerpo] of xml.matchAll(/<key name="([^"]+)" type="([^"]+)">([\s\S]*?)<\/key>/g)) {
        const d = ent(cuerpo.match(/<default>([\s\S]*?)<\/default>/)[1].trim());
        out[nombre] = tipo === 'b' ? d === 'true' : tipo === 'i' ? parseInt(d, 10) : tipo === 's' ? d.slice(1, -1)
            : JSON.parse(d.replace(/'/g, '"'));
    }
    return out;
}

/** Gio.Settings falso: `settings_schema.has_key`, get_/set_ que lanzan como GJS si falta la clave, connect/disconnect/emit. */
function gsettingsFalso(claves, valores = {}) {
    const v = {...valores}, sig = new Map(); let n = 0;
    const comprobar = k => { if (!claves.includes(k)) throw new Error(`GSettings key ${k} not found in schema org.gnome.shell.extensions.jarvis-overlay`); };
    const emitir = k => { for (const [s, cb] of sig.values()) if (s === `changed::${k}`) cb(g, k); };
    const g = {
        settings_schema: {has_key: k => claves.includes(k)},
        connect: (s, cb) => { sig.set(++n, [s, cb]); return n; },
        disconnect: id => sig.delete(id),
        conectadas: () => sig.size,
    };
    for (const t of ['boolean', 'int', 'string', 'strv']) {
        g[`get_${t}`] = k => { comprobar(k); return k in v ? v[k] : DEFECTOS[k]; };
        g[`set_${t}`] = (k, x) => { comprobar(k); v[k] = x; emitir(k); return true; };
    }
    return g;
}

test('DEFECTOS = las claves y los valores por defecto del esquema', () => {
    assert.deepEqual({...DEFECTOS}, esquemaXml());
});

test('esquema desfasado (sin widget-plegado ni medios-dir): lee el defecto sin lanzar y avisa una vez por clave', () => {
    const viejo = Object.keys(DEFECTOS).filter(k => !['widget-plegado', 'medios-dir'].includes(k));
    const g = gsettingsFalso(viejo, {'widget-opacidad': 70});
    assert.throws(() => g.get_boolean('widget-plegado'), /GSettings key widget-plegado not found/, 'el falso se porta como GJS');
    const avisos = [];
    const s = new AjustesSeguros(g, DEFECTOS, m => avisos.push(m));
    assert.equal(s.get_boolean('widget-plegado'), false);
    assert.equal(s.get_boolean('widget-plegado'), false);
    assert.equal(s.get_string('medios-dir'), '');
    assert.equal(s.get_int('widget-opacidad'), 70, 'las que sí están van al GSettings');
    assert.ok(s.tiene('widget-opacidad') && !s.tiene('widget-plegado'));
    assert.equal(avisos.length, 2, avisos.join('\n'));
    assert.ok(avisos[0].includes('widget-plegado') && /iniciar sesión/.test(avisos[0]), avisos[0]);
});

test('escribir una clave que falta: queda en memoria y avisa a quien escucha changed::clave', () => {
    const g = gsettingsFalso(Object.keys(DEFECTOS).filter(k => k !== 'widget-plegado'));
    const s = new AjustesSeguros(g, DEFECTOS, () => {});
    const vistos = [];
    const id = s.connect('changed::widget-plegado', (_s, k) => vistos.push(k));
    assert.equal(g.conectadas(), 0, 'no se conecta al GSettings una clave que no tiene');
    assert.doesNotThrow(() => s.set_boolean('widget-plegado', true));
    assert.equal(s.get_boolean('widget-plegado'), true);
    assert.deepEqual(vistos, ['widget-plegado']);
    s.disconnect(id);
    s.set_boolean('widget-plegado', false);
    assert.deepEqual(vistos, ['widget-plegado'], 'desconectado');
    assert.equal(s.get_boolean('widget-plegado'), false);
});

test('claves presentes: lectura, escritura y señales van al GSettings de verdad', () => {
    const g = gsettingsFalso(Object.keys(DEFECTOS));
    const s = new AjustesSeguros(g, DEFECTOS, () => assert.fail('no debe avisar'));
    const vistos = [];
    const id = s.connect('changed::widget-x', () => vistos.push('x'));
    assert.equal(g.conectadas(), 1);
    s.set_int('widget-x', 120);
    assert.equal(g.get_int('widget-x'), 120);
    assert.equal(s.get_int('widget-x'), 120);
    assert.deepEqual(vistos, ['x']);
    s.disconnect(id);
    assert.equal(g.conectadas(), 0);
    assert.deepEqual(s.get_strv('atajo'), ['<Super>space']);
    assert.equal(s.crudo, g, 'el GSettings real sigue a mano (Main.wm.addKeybinding lo necesita)');
});

test('sin esquema (getSettings falló): todo por defecto, en memoria', () => {
    const s = new AjustesSeguros(null, DEFECTOS, () => {});
    assert.ok(!s.tiene('atajo'));
    const a = s.get_strv('atajo');
    assert.deepEqual(a, ['<Super>space']);
    a.push('<Super>j');
    assert.deepEqual(s.get_strv('atajo'), ['<Super>space'], 'devuelve una copia');
    assert.equal(s.get_boolean('auto-mostrar'), true);
    assert.equal(s.get_int('ocultar-tras-ms'), 4000);
    assert.equal(s.get_string('widget-modo'), 'encima');
    s.set_int('widget-y', 40);
    assert.equal(s.get_int('widget-y'), 40);
    assert.equal(s.get_boolean('no-existe'), false, 'una clave sin defecto conocido → el cero de su tipo');
});

test('todas las claves que usa la extensión tienen defecto y están en el esquema', () => {
    const xml = esquemaXml(), usadas = new Set();
    for (const f of ['extension.js', 'vista-widget.js', 'control.js']) {
        const src = leer(f);
        for (const [, k] of src.matchAll(/_s\??\.(?:get|set)_(?:boolean|int|string|strv)\('([^']+)'/g)) usadas.add(k);
        for (const [, k] of src.matchAll(/'changed::([a-z-]+)'/g)) usadas.add(k);
        const claves = src.match(/const CLAVES = \[([^\]]*)\]/);
        if (claves) for (const [, k] of claves[1].matchAll(/'([^']+)'/g)) usadas.add(k);
    }
    assert.ok(usadas.has('widget-plegado') && usadas.has('atajo') && usadas.has('medios-dir'), [...usadas].join(' '));
    for (const k of usadas) {
        assert.ok(k in DEFECTOS, `sin defecto: ${k}`);
        assert.ok(k in xml, `no está en el esquema: ${k}`);
    }
});

test('la extensión lee GSettings solo a través de AjustesSeguros', () => {
    const ext = leer('extension.js');
    assert.match(ext, /this\._s = new AjustesSeguros\(/);
    assert.doesNotMatch(ext, /this\._s = this\.getSettings\(\)/);
    // mutter lee la clave del atajo con la API de C (sin comprobarla): solo se le pasa el GSettings real si la tiene
    assert.match(ext, /if \(!this\._s\.tiene\('atajo'\)\)/);
    assert.match(ext, /addKeybinding\('atajo', this\._s\.crudo,/);
    const prefs = leer('prefs.js');
    assert.match(prefs, /settings_schema\.has_key\(/, 'las preferencias se saltan las claves que falten');
});
