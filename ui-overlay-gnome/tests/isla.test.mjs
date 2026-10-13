// node --test tests/isla.test.mjs — lógica pura de la isla (sin GNOME)
import test from 'node:test';
import assert from 'node:assert/strict';
import {ModeloIsla, interpretar, colaTexto, rmsAhora, mmss} from '../jarvis-overlay@jarvis.local/isla.js';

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

// ---------- v1.8: acompañante de reuniones ----------
const EST = {reunion_id: 'r-a1b2c3', activa: true, titulo: 'Pagos', inicio_ts: 1000, fuentes: {mic: true, sistema: true}, aviso_consentimiento: true};

test('reunión: la píldora queda en reposo y vuelve tras un turno silencioso', () => {
    const m = new ModeloIsla();
    assert.ok(m.aplicar(ev('reunion.estado', EST)));
    assert.equal(m.fase, 'reunion');
    assert.equal(m.segundosReunion(1192.5), 192.5);
    // la transcripción y las notas no tocan la isla
    assert.equal(interpretar({v: 1, tipo: 'evento', nombre: 'reunion.transcripcion', datos: {reunion_id: 'r-a1b2c3', texto: 'hola'}}), null);
    assert.equal(interpretar({v: 1, tipo: 'evento', nombre: 'reunion.notas', datos: {reunion_id: 'r-a1b2c3', markdown: '#'}}), null);
    // pregunta por voz durante la reunión: respuesta con hablada:false → se muestra
    m.aplicar(ev('despertar.detectado', {turno_id: 't-9'}));
    assert.equal(m.fase, 'escuchando');
    m.aplicar(ev('turno.inicio', {turno_id: 't-9', activacion: 'oneshot'}));
    m.aplicar(ev('estado.cambio', {estado: 'pensando'}));
    m.aplicar(ev('turno.oracion', {turno_id: 't-9', idx: 0, texto: 'Quedasteis en el día 22.', hablada: false}));
    assert.equal(m.respuesta, 'Quedasteis en el día 22.');
    m.aplicar(ev('turno.fin', {turno_id: 't-9', resultado: 'ok'}));
    assert.equal(m.fase, 'fin');
    m.descansar();
    assert.equal(m.fase, 'reunion');
    assert.equal(m.respuesta, '');
});

test('fuera de reunión las oraciones no habladas siguen sin mostrarse', () => {
    const m = new ModeloIsla();
    m.aplicar(ev('despertar.detectado', {}));
    m.aplicar(ev('turno.inicio', {turno_id: 't-1'}));
    m.aplicar(ev('turno.oracion', {turno_id: 't-1', idx: 0, texto: '```tabla```', hablada: false}));
    assert.equal(m.respuesta, '');
});

test('consejos: solo la prioridad 1 expande, y nunca encima de un turno', () => {
    const m = new ModeloIsla();
    m.aplicar(ev('reunion.estado', EST));
    const c = (p, extra = {}) => ev('reunion.consejo', {reunion_id: 'r-a1b2c3', consejo_id: 'c-1', tipo: 'riesgo', texto: ' El 22  depende del banco. ', prioridad: p, ...extra});
    assert.equal(m.aplicar(c(2)), false);
    assert.equal(m.fase, 'reunion');
    assert.ok(m.aplicar(c(1)));
    assert.equal(m.fase, 'consejo');
    assert.deepEqual(m.consejo, {clase: 'riesgo', texto: 'El 22 depende del banco.', id: 'c-1'});
    m.descansar();
    assert.equal(m.fase, 'reunion');
    assert.equal(m.aplicar(c(1, {reunion_id: 'r-otra'})), false, 'consejo de otra reunión');
    assert.equal(interpretar({v: 1, tipo: 'evento', nombre: 'reunion.consejo', datos: {texto: 'x', prioridad: 7}}), null);
    assert.equal(interpretar({v: 1, tipo: 'evento', nombre: 'reunion.consejo', datos: {texto: '', prioridad: 1}}), null);
    // tipo desconocido → se muestra como pregunta
    assert.equal(c(1, {tipo: 'otro'}).clase, 'pregunta');
    m.aplicar(ev('estado.cambio', {estado: 'escuchando', motivo: 'grabando'}));
    assert.equal(m.fase, 'escuchando');
    assert.equal(m.aplicar(c(1)), false);
    assert.equal(m.fase, 'escuchando');
});

test('fin de la reunión: «acta guardada» y luego oculta; estado inactivo sin fin también cierra', () => {
    const m = new ModeloIsla();
    m.aplicar(ev('reunion.estado', EST));
    assert.ok(m.aplicar(ev('reunion.fin', {reunion_id: 'r-a1b2c3', acta_ruta: '~/Documentos/Jarvis/Reuniones/a.md', duracion_s: 125.4, n_segmentos: 24})));
    assert.equal(m.fase, 'acta');
    assert.deepEqual(m.actaFin, {duracion: 125.4, acta: true});
    m.descansar();
    assert.equal(m.fase, 'oculta');
    assert.equal(m.reunion, null);
    const n = new ModeloIsla();
    n.aplicar(ev('reunion.estado', EST));
    assert.ok(n.aplicar(ev('reunion.estado', {activa: false})));
    assert.equal(n.fase, 'oculta');
    // la resp de reunion.estado (al conectar) se interpreta como un estado inicial
    const r = interpretar({v: 1, tipo: 'resp', nombre: 'reunion.estado', ref: 'isla-reunion-1', datos: EST});
    assert.equal(r.tipo, 'reunion'); assert.ok(r.inicial && r.activa); assert.equal(r.inicioTs, 1000);
    assert.equal(interpretar({v: 1, tipo: 'evento', nombre: 'reunion.estado', datos: {activa: true}}), null, 'activa sin id');
});

test('mmss', () => {
    assert.equal(mmss(0), '00:00');
    assert.equal(mmss(192.7), '03:12');
    assert.equal(mmss(3723), '1:02:03');
});
