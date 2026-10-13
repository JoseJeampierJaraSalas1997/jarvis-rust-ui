// node --test tests/isla.test.mjs — lógica pura de la isla (sin GNOME)
import test from 'node:test';
import assert from 'node:assert/strict';
import {ModeloIsla, interpretar, colaTexto, rmsAhora} from '../jarvis-overlay@jarvis.local/isla.js';

const ev = (nombre, datos) => interpretar({v: 1, tipo: 'evento', nombre, seq: 1, datos});

test('secuencia completa: despertar → escuchando → transcripción → pensando → hablando → fin', () => {
    const m = new ModeloIsla();
    assert.equal(m.fase, 'oculta');
    assert.ok(m.aplicar(ev('despertar.detectado', {frase: 'jarvis', confianza: 0.9})));
    assert.equal(m.fase, 'escuchando');
    m.aplicar(ev('turno.inicio', {turno_id: 't-1', activacion: 'oneshot'}));
    m.aplicar(ev('estado.cambio', {estado: 'escuchando', modo: 'wake', motivo: 'grabando'}));
    assert.equal(m.fase, 'escuchando');
    m.aplicar(ev('estado.cambio', {estado: 'pensando', motivo: 'transcribiendo'}));
    m.aplicar(ev('turno.transcripcion', {turno_id: 't-1', texto: '  ¿qué hora   es? ', stt_s: 0.4}));
    assert.equal(m.fase, 'pensando');
    assert.equal(m.transcripcion, '¿qué hora es?');
    m.aplicar(ev('estado.cambio', {estado: 'hablando'}));
    m.aplicar(ev('turno.oracion', {turno_id: 't-1', idx: 0, texto: 'Son las tres.', hablada: true}));
    m.aplicar(ev('turno.oracion', {turno_id: 't-1', idx: 1, texto: '```código```', hablada: false}));
    m.aplicar(ev('turno.oracion', {turno_id: 't-1', idx: 2, texto: 'Algo más.'}));   // backend < v1.2: sin campo
    assert.equal(m.respuesta, 'Son las tres. Algo más.');
    m.aplicar(ev('turno.fin', {turno_id: 't-1', resultado: 'ok'}));
    assert.equal(m.fase, 'fin');
    assert.equal(m.aplicar(ev('estado.cambio', {estado: 'inactivo'})), false);
});

test('manos libres: «escuchando» de espera no abre la isla; la grabación sí', () => {
    const m = new ModeloIsla();
    assert.equal(m.aplicar(ev('estado.cambio', {estado: 'escuchando', modo: 'manos_libres'})), false);
    assert.equal(m.fase, 'oculta');
    m.aplicar(ev('estado.cambio', {estado: 'escuchando', modo: 'manos_libres', motivo: 'grabando'}));
    assert.equal(m.fase, 'escuchando');
    m.aplicar(ev('estado.cambio', {estado: 'pensando'}));
    m.aplicar(ev('estado.cambio', {estado: 'escuchando', modo: 'manos_libres'}));   // vuelve a la espera
    assert.equal(m.fase, 'fin');
});

test('rechazos', () => {
    const m = new ModeloIsla();
    assert.equal(m.aplicar(ev('despertar.rechazado', {motivo: 'baja_confianza'})), false);
    assert.ok(m.aplicar(ev('despertar.rechazado', {motivo: 'voz_no_reconocida'})));
    assert.equal(m.fase, 'rechazado');
    const n = new ModeloIsla();
    n.aplicar(ev('despertar.detectado', {}));
    n.aplicar(ev('turno.fin', {turno_id: 't-2', resultado: 'rechazado', motivo: 'voz_no_reconocida'}));
    assert.equal(n.fase, 'rechazado');
});

test('turno vacío marca vacio; un turno nuevo limpia los textos', () => {
    const m = new ModeloIsla();
    m.aplicar(ev('despertar.detectado', {}));
    m.aplicar(ev('turno.inicio', {turno_id: 't-1'}));
    m.aplicar(ev('turno.transcripcion', {turno_id: 't-1', texto: 'hola'}));
    m.aplicar(ev('turno.fin', {turno_id: 't-1', resultado: 'vacio', motivo: 'sin_voz'}));
    assert.equal(m.fase, 'fin'); assert.ok(m.vacio);
    m.aplicar(ev('estado.cambio', {estado: 'escuchando', motivo: 'grabando'}));
    m.aplicar(ev('turno.inicio', {turno_id: 't-2'}));
    assert.equal(m.transcripcion, ''); assert.equal(m.fase, 'escuchando');
});

test('interpretar: versiones, respuestas y envelope', () => {
    assert.equal(interpretar({v: 2, tipo: 'evento', nombre: 'estado.cambio', datos: {estado: 'hablando'}}), null);
    assert.equal(interpretar({v: 1, tipo: 'resp', nombre: 'ping', datos: {}}), null);
    assert.deepEqual(interpretar({v: 1, tipo: 'error', nombre: 'hola', datos: {codigo: 'invalido'}}), {tipo: 'hola-error'});
    const e = ev('tts.envelope', {frames: [{t_mono_ns: 2e9, rms: 1.7}, {rms: 'x'}, {t_mono_ns: 3e9, rms: 0.2}]});
    assert.deepEqual(e.frames, [{t: 2e6, rms: 1}, {t: 3e6, rms: 0.2}]);
});

test('rmsAhora respeta la marca de tiempo y tolera relojes absurdos', () => {
    const cola = [{t: 1000, rms: 0.1}, {t: 2000, rms: 0.2}, {t: 5000, rms: 0.9}];
    assert.equal(rmsAhora(cola, 2500), 0.2);
    assert.equal(cola.length, 1);
    assert.equal(rmsAhora(cola, 2600), null);
    assert.equal(rmsAhora([{t: 9e12, rms: 0.5}], 1000), 0.5);
});

test('colaTexto conserva el final', () => {
    const t = 'a'.repeat(50) + ' ' + 'palabra '.repeat(40) + 'fin.';
    const c = colaTexto(t, 60);
    assert.ok(c.startsWith('…') && c.endsWith('fin.') && c.length <= 61);
    assert.equal(colaTexto('corto'), 'corto');
});
