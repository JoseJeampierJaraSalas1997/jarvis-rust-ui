// node --test tests/escucha.test.mjs — v1.19 «Escucha lo que yo escucho» en la isla y el widget (lógica pura, sin GNOME)
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ModeloIsla, interpretar, escuchaDe, textoEscuchaIsla} from '../jarvis-overlay@jarvis.local/isla.js';
import {ModeloWidget, textoEscucha} from '../jarvis-overlay@jarvis.local/widget.js';

// fixtures REALES del backend v1.19 (wt-escucha) si están
const FX = process.env.JARVIS_FIXTURES || new URL('../../../wt-escucha/jarvis/ipc/schema/fixtures/validos/', import.meta.url).pathname;
const fx = (n, def) => { try { return JSON.parse(readFileSync(FX + '/' + n, 'utf8')).datos; } catch { return def; } };
const ON = fx('resp.escucha.estado.json', {continua: true, estado: 'escuchando', desde: 1, historial: true, songrec: true,
    sonando: {fuente: 'chrome', app: 'Google Chrome', estado: 'reproduciendo', titulo: 'Not Afraid', artista: 'Eminem', tipo: 'musica', clave: 'abcdef'}, pistas_hoy: 14});
const PAUSA = fx('evento.escucha.estado.json', {...ON, estado: 'pausada_reunion'});
const TOPE = fx('evento.escucha.estado.tope.json', {continua: false, estado: 'apagada', desde: null, historial: true, songrec: true, sonando: null, pistas_hoy: 22,
    motivo: 'tope', mensaje: 'La escucha continua se apagó sola tras 4 h.'});
const NO_DISP = fx('resp.escucha.continua.no_disponible.json', {continua: false, estado: 'apagada', sonando: null, pistas_hoy: 3, motivo: 'no_disponible',
    mensaje: 'No encuentro el monitor de audio (pw-record o la salida por defecto).'});
const evento = (nombre, datos) => ({v: 1, tipo: 'evento', nombre, seq: 1, datos});
const ev = (nombre, datos) => interpretar(evento(nombre, datos));
const T0 = 1_760_000_000_000;

test('v1.19 isla: escucha.estado → {continua, estado, app}; también la resp de escucha.estado / escucha.continua', () => {
    assert.deepEqual(ev('escucha.estado', ON), {tipo: 'escucha', continua: true, estado: 'escuchando', app: 'Google Chrome', motivo: null});
    assert.deepEqual(ev('escucha.estado', TOPE), {tipo: 'escucha', continua: false, estado: 'apagada', app: '', motivo: 'tope'});
    for (const n of ['escucha.estado', 'escucha.continua']) {
        const e = interpretar({v: 1, tipo: 'resp', nombre: n, ref: 'widget-escucha-1', datos: ON});
        assert.equal(e.tipo, 'escucha'); assert.equal(e.inicial, true);
    }
    // formas inválidas o ajenas: nada
    assert.equal(escuchaDe({estado: 'escuchando'}), null, 'sin continua');
    assert.equal(escuchaDe({continua: true, estado: 'oyendo'}), null);
    assert.equal(ev('escucha.tarjeta', {tarjeta_id: 't-0123456789', tipo: 'cancion', titulo: 'x'}), null, 'las tarjetas no son de la isla');
    assert.equal(interpretar({v: 1, tipo: 'resp', nombre: 'escucha.ptt', ref: 'widget-ptt-1', datos: {grabando: true}}), null, 'el PTT no cambia');
    assert.equal(textoEscuchaIsla({app: 'Spotify'}), 'Escuchando · Spotify');
    assert.equal(textoEscuchaIsla({app: ''}), 'Escuchando');
});

test('v1.19 isla: píldora «Escuchando» persistente (reposo), por debajo de la atención y de la reunión', () => {
    const m = new ModeloIsla();
    assert.equal(m.aplicar(ev('escucha.estado', ON)), true);
    assert.equal(m.fase, 'escucha'); assert.equal(m.reposo, 'escucha');
    assert.equal(m.textoEscucha, 'Escuchando · Google Chrome');
    // un turno la tapa y, al acabar, vuelve
    m.aplicar(ev('estado.cambio', {estado: 'escuchando', motivo: 'grabando'}));
    assert.equal(m.fase, 'escuchando');
    m.aplicar(ev('turno.fin', {turno_id: 't-1', resultado: 'ok'}));
    assert.equal(m.fase, 'fin');
    m.descansar();
    assert.equal(m.fase, 'escucha');
    // una reunión: la escucha se pausa (pausada_reunion) y manda la píldora de la reunión; al terminar, vuelve «Escuchando»
    m.aplicar(ev('reunion.estado', {activa: true, reunion_id: 'r-1', titulo: 'x', inicio_ts: 1}));
    assert.equal(m.fase, 'reunion');
    m.aplicar(ev('escucha.estado', PAUSA));
    assert.equal(m.fase, 'reunion'); assert.equal(m.escuchando, false);
    m.aplicar(ev('reunion.estado', {activa: false, reunion_id: 'r-1'}));
    assert.equal(m.fase, 'oculta');
    assert.equal(m.aplicar(ev('escucha.estado', ON)), true);
    assert.equal(m.fase, 'escucha');
    // una aprobación pendiente va por delante; al resolverse, vuelve a la de la escucha
    m.aplicar({...ev('atencion.requerida', {tipo: 'delegacion.solicitud', ref_id: 'd-1', titulo: 'x'}), ahoraS: 100});
    assert.equal(m.fase, 'atencion');
    m.aplicar(ev('atencion.resuelta', {ref_id: 'd-1'}));
    assert.equal(m.fase, 'escucha');
    // «Tarea lista» destella y vuelve
    assert.equal(m.aplicar(ev('tarea.fin', {tarea_id: 'k-1', resultado: 'ok', resumen: 'x'})), true);
    assert.equal(m.fase, 'tarea'); m.descansar(); assert.equal(m.fase, 'escucha');
    // cambia la app: repinta; apagada: se va
    assert.equal(m.aplicar(ev('escucha.estado', {...ON, sonando: {...ON.sonando, app: 'Spotify'}})), true);
    assert.equal(m.textoEscucha, 'Escuchando · Spotify');
    assert.equal(m.aplicar(ev('escucha.estado', ON)), true);
    assert.equal(m.aplicar(ev('escucha.estado', ON)), false, 'sin cambios: no repinta');
    assert.equal(m.aplicar(ev('escucha.estado', TOPE)), true);
    assert.equal(m.fase, 'oculta');
    assert.equal(m.libre, true);
});

test('v1.19 widget: línea «Escuchando», botón alternable escucha.continua y estado al conectar', () => {
    const w = new ModeloWidget();
    assert.equal(w.textoEscucha, ''); assert.equal(w.escuchaSoportada, null);
    // al conectar pide el estado; con la resp, el botón aparece (backend con v1.19)
    const c = w.comandoEstadoEscucha();
    assert.deepEqual([c.nombre, c.datos], ['escucha.estado', {}]); assert.match(c.id, /^widget-escucha-\d+$/);
    assert.equal(w.mensaje({v: 1, tipo: 'resp', nombre: c.nombre, ref: c.id, datos: ON}, undefined, T0), true);
    assert.equal(w.escuchaSoportada, true);
    assert.equal(w.textoEscucha, 'Escuchando lo que suena · Google Chrome');
    assert.equal(w.escuchaEncendida, true);
    // el botón alterna: encendida → pide apagarla
    let b = w.comandoEscucha();
    assert.deepEqual([b.nombre, b.datos], ['escucha.continua', {activa: false}]);
    w.mensaje({v: 1, tipo: 'resp', nombre: b.nombre, ref: b.id, datos: TOPE}, undefined, T0);
    assert.equal(w.escuchaEncendida, false); assert.equal(w.textoEscucha, '');
    assert.equal(w.aviso, null, 'apagarla y quedar apagada: sin aviso');
    // pedir encenderla sin monitor de audio: queda apagada y avisa con el motivo del backend
    b = w.comandoEscucha();
    assert.deepEqual(b.datos, {activa: true});
    w.mensaje({v: 1, tipo: 'resp', nombre: b.nombre, ref: b.id, datos: NO_DISP}, undefined, T0);
    assert.equal(w.aviso.texto, NO_DISP.mensaje);
    // en pausa por una reunión: la línea lo dice y el botón sigue «encendido»
    w.mensaje(evento('escucha.estado', PAUSA), undefined, T0);
    assert.equal(w.textoEscucha, 'Escucha en pausa: reunión'); assert.equal(w.escuchaEncendida, true);
    // un error del comando: aviso breve
    b = w.comandoEscucha();
    w.mensaje({v: 1, tipo: 'error', nombre: b.nombre, ref: b.id, datos: {codigo: 'interno', mensaje: 'x'}}, undefined, T0);
    assert.equal(w.aviso.texto, 'No se pudo cambiar la escucha');
    // sin backend: nada encendido
    w.desconectado();
    assert.equal(w.textoEscucha, ''); assert.equal(w.escuchaEncendida, false);
    assert.equal(textoEscucha({continua: true, estado: 'escuchando', app: ''}), 'Escuchando lo que suena');
});

test('v1.19 widget: backend sin escucha.* → el botón no aparece (sin aviso)', () => {
    const w = new ModeloWidget();
    const c = w.comandoEstadoEscucha();
    assert.equal(w.mensaje({v: 1, tipo: 'error', nombre: c.nombre, ref: c.id, datos: {codigo: 'desconocido', mensaje: 'x'}}, undefined, T0), true);
    assert.equal(w.escuchaSoportada, false);
    assert.equal(w.aviso, null);
});
