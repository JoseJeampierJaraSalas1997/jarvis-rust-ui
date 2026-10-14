// node --test tests/isla.test.mjs — lógica pura de la isla (sin GNOME)
import test from 'node:test';
import assert from 'node:assert/strict';
import {ModeloIsla, interpretar, colaTexto, rmsAhora, mmss, claseAtencion, textoAtencion, CADUCA_EJECUTOR_S} from '../jarvis-overlay@jarvis.local/isla.js';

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

// ---------- v1.9: atención inmediata ----------
const aten = (tipo, ref, titulo) => ev('atencion.requerida', {tipo, ref_id: ref, titulo});

test('atención: píldora persistente hasta resolverse (archivos por su fin, sistema sin id, delegación por su progreso)', () => {
    const m = new ModeloIsla();
    assert.ok(m.aplicar(ev('archivos.eliminar.solicitud', {solicitud_id: 'elim-1', caduca_ts: 2e9})) === false);
    assert.ok(m.aplicar(aten('archivos.eliminar.solicitud', 'elim-1', 'Mover 4 elementos a la Papelera')));
    assert.equal(m.fase, 'atencion');
    assert.equal(m.textoAtencion, 'Necesito tu aprobación: Mover 4 elementos a la Papelera');
    assert.equal(m.proximaCaducidad, 2e9, 'usa la caducidad de la solicitud');
    m.aplicar(aten('sistema.cambio.solicitud', 'sis-1', 'Cambiar volumen salida'));
    m.aplicar(aten('delegacion.solicitud', 'sol-1', 'Crear la CLI de notas'));
    assert.equal(m.textoAtencion, 'Necesito tu aprobación (3): Crear la CLI de notas');
    // otra solicitud de archivos no la resuelve; la suya sí
    assert.equal(m.aplicar(ev('archivos.eliminar.fin', {solicitud_id: 'elim-9', eliminados: []})), false);
    assert.ok(m.aplicar(ev('archivos.eliminar.fin', {solicitud_id: 'elim-1', eliminados: [], fallidos: []})));
    assert.equal(m.pendientes.length, 2);
    m.aplicar(ev('sistema.cambio.fin', {ok: true, valor: 60}));          // sin solicitud_id: resuelve las de sistema
    m.aplicar(ev('delegacion.progreso', {delegacion_id: 'd', fase: 'inicio'}));
    assert.equal(m.pendientes.length, 0);
    assert.equal(m.fase, 'oculta');
});

test('atención: durante un turno espera y aparece al acabar; caduca sola; atencion.resuelta', () => {
    const m = new ModeloIsla();
    m.aplicar(ev('despertar.detectado', {turno_id: 't-1'}));
    m.aplicar(ev('estado.cambio', {estado: 'hablando'}));
    assert.equal(m.aplicar(aten('estudio.solicitud', 'est-1', 'Estudiar 12 840 archivos')), false, 'no interrumpe el turno');
    assert.equal(m.fase, 'hablando');
    m.aplicar(ev('turno.fin', {turno_id: 't-1', resultado: 'ok'}));
    m.descansar();   // fin de la fase de salida
    assert.equal(m.fase, 'atencion');
    assert.equal(m.aplicar(ev('estudio.progreso', {fase: 'inventario', hechos: 0, total: 9})), true);
    assert.equal(m.fase, 'oculta');
    // caducidad por defecto (10 min) sin solicitud conocida
    m.aplicar({...aten('sistema', 'sis-2', 'x'), ahoraS: 1000});
    assert.equal(m.proximaCaducidad, 1600);
    assert.equal(m.caducar(1599), false);
    assert.equal(m.caducar(1600), true);
    assert.equal(m.fase, 'oculta');
    m.aplicar(aten('sistema', 'sis-3', 'y'));
    assert.ok(m.aplicar(ev('atencion.resuelta', {ref_id: 'sis-3'})));
    assert.equal(m.fase, 'oculta');
});

test('atención: una pregunta se cierra con el turno siguiente (voz o texto); la reunión vuelve después', () => {
    const m = new ModeloIsla();
    m.aplicar(ev('reunion.estado', {reunion_id: 'r-1', activa: true, inicio_ts: 1, fuentes: {mic: true, sistema: true}}));
    assert.equal(m.fase, 'reunion');
    m.aplicar(ev('turno.pregunta', {turno_id: 't-5', pregunta_id: 'p-1', pregunta: '¿Cómo las organizo?', opciones: []}));
    assert.ok(m.aplicar({...aten('turno.pregunta', 'p-1', '¿Cómo las organizo?'), ahoraS: 0}));
    assert.equal(m.fase, 'atencion', 'la atención va por delante de la píldora de la reunión');
    assert.equal(m.textoAtencion, 'Tengo una pregunta: ¿Cómo las organizo?');
    assert.equal(m.proximaCaducidad, 300);
    m.aplicar(ev('turno.inicio', {turno_id: 't-5', activacion: 'texto'}));   // el mismo turno no la responde
    assert.equal(m.pendientes.length, 1);
    m.aplicar(ev('turno.inicio', {turno_id: 't-6', activacion: 'ptt'}));
    assert.equal(m.pendientes.length, 0);
    assert.equal(m.fase, 'reunion');
});

test('atención: interpretar valida y recorta; claseAtencion y textoAtencion', () => {
    assert.equal(ev('atencion.requerida', {tipo: 'delegacion.solicitud', titulo: 'x'}), null, 'sin ref_id');
    const e = ev('atencion.requerida', {tipo: 'delegacion.solicitud', ref_id: 's', titulo: '  Una   tarea ' + 'muy '.repeat(40)});
    assert.equal(e.clase, 'delegacion');
    assert.ok(e.titulo.length <= 60 && e.titulo.endsWith('…') && e.titulo.startsWith('Una tarea'));
    assert.equal(claseAtencion('turno.pregunta'), 'pregunta');
    assert.equal(claseAtencion('archivos.eliminar.solicitud'), 'archivos');
    assert.equal(textoAtencion([]), '');
    assert.equal(textoAtencion([{clase: 'estudio', titulo: ''}]), 'Necesito tu aprobación');
    assert.equal(ev('delegacion.solicitud', {solicitud_id: 's', caduca_ts: 'x'}), null);
});

// ---------------- v1.12: tareas en segundo plano ----------------
test('v1.12: la isla no muestra nada durante la tarea y destella «Tarea lista» al terminar bien (una vez)', () => {
    const m = new ModeloIsla();
    assert.equal(interpretar({v: 1, tipo: 'evento', nombre: 'tarea.inicio', datos: {tarea_id: 'k-1', titulo: 'Investigar'}}), null);
    assert.equal(interpretar({v: 1, tipo: 'evento', nombre: 'tarea.progreso', datos: {tarea_id: 'k-1', fase: 'herramienta'}}), null);
    assert.equal(m.fase, 'oculta');
    const fin = interpretar({v: 1, tipo: 'evento', nombre: 'tarea.fin', datos: {tarea_id: 'k-1', resultado: 'ok', resumen: 'x'}});
    assert.deepEqual(fin, {tipo: 'tarea-fin', id: 'k-1', resultado: 'ok'});
    assert.ok(m.aplicar(fin));
    assert.equal(m.fase, 'tarea');
    // el atencion.requerida de esa misma tarea no abre la píldora ámbar ni repite el destello
    const at = interpretar({v: 1, tipo: 'evento', nombre: 'atencion.requerida', datos: {tipo: 'tarea.fin', ref_id: 'k-1', titulo: 'Tarea lista: Investigar'}});
    assert.equal(at.tipo, 'tarea-fin');
    m.descansar();
    assert.equal(m.aplicar(at), false);
    assert.equal(m.fase, 'oculta');
    assert.equal(m.atencion.size, 0);
});

test('v1.12: error / cancelada / tiempo agotado no destellan', () => {
    const m = new ModeloIsla();
    for (const r of ['error', 'cancelada', 'tiempo_agotado'])
        assert.equal(m.aplicar(interpretar({v: 1, tipo: 'evento', nombre: 'tarea.fin', datos: {tarea_id: 'k-' + r, resultado: r, resumen: ''}})), false);
    assert.equal(m.fase, 'oculta');
});

test('v1.12: en reunión, silencio (sin destello); durante un turno, el destello espera al final', () => {
    const m = new ModeloIsla();
    m.aplicar(interpretar({v: 1, tipo: 'evento', nombre: 'reunion.estado', datos: {reunion_id: 'r-1', activa: true, inicio_ts: 1000}}));
    assert.equal(m.aplicar({tipo: 'tarea-fin', id: 'k-2', resultado: 'ok'}), false);
    assert.equal(m.fase, 'reunion');
    const t = new ModeloIsla();
    t.aplicar({tipo: 'estado', estado: 'escuchando', motivo: 'grabando'});
    assert.equal(t.aplicar({tipo: 'tarea-fin', id: 'k-3', resultado: 'ok'}), false);
    assert.equal(t.fase, 'escuchando');
    t.aplicar({tipo: 'estado', estado: 'inactivo'});
    assert.equal(t.fase, 'fin');
    t.descansar();
    assert.equal(t.fase, 'tarea');
    t.descansar();
    assert.equal(t.fase, 'oculta');
    // una aprobación pendiente sigue mandando tras el destello
    const a = new ModeloIsla();
    a.aplicar({tipo: 'atencion', ref: 's-1', clase: 'archivos', titulo: 'Borrar', ahoraS: 0});
    assert.ok(a.aplicar({tipo: 'tarea-fin', id: 'k-4', resultado: 'ok'}));
    assert.equal(a.fase, 'tarea');
    a.descansar();
    assert.equal(a.fase, 'atencion');
});

// ---------- v1.14: comando peligroso del ejecutor ----------
test('ejecutor: la solicitud abre la píldora de aprobación y se cierra con atencion.resuelta o al caducar', () => {
    const m = new ModeloIsla();
    assert.equal(claseAtencion('ejecutor.solicitud'), 'ejecutor');
    // sin caduca_ts (contrato: 5 min)
    const antes = Date.now() / 1000;
    assert.equal(m.aplicar(ev('ejecutor.solicitud', {solicitud_id: 'x-1', nonce: 'n', comando: 'rm -rf build', carpeta: '~/p', motivo: 'Borra', origen: 'jarvis'})), false);
    assert.ok(m.aplicar(aten('ejecutor.solicitud', 'x-1', 'Ejecutar: rm -rf build')));
    assert.equal(m.fase, 'atencion');
    assert.equal(m.textoAtencion, 'Necesito tu aprobación: Ejecutar: rm -rf build');
    assert.ok(Math.abs(m.proximaCaducidad - (antes + CADUCA_EJECUTOR_S)) < 5, 'caduca a los 5 min');
    assert.ok(m.aplicar(ev('atencion.resuelta', {ref_id: 'x-1'})));
    assert.equal(m.fase, 'oculta');
    // con caduca_ts: la usa
    m.aplicar(ev('ejecutor.solicitud', {solicitud_id: 'x-2', caduca_ts: 2e9}));
    m.aplicar(aten('ejecutor.solicitud', 'x-2', 'Ejecutar: git push'));
    assert.equal(m.proximaCaducidad, 2e9);
    // la atención llega antes que la solicitud: 5 min por defecto (no los 10 de otras clases)
    const m2 = new ModeloIsla();
    m2.aplicar(aten('ejecutor.solicitud', 'x-3', 'Ejecutar: kill 1'));
    assert.ok(m2.proximaCaducidad - Date.now() / 1000 <= CADUCA_EJECUTOR_S + 1);
    assert.equal(interpretar({v: 1, tipo: 'evento', nombre: 'ejecutor.solicitud', seq: 1, datos: {}}), null);
});
