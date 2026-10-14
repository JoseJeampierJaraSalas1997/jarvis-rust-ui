// node --test tests/widget.test.mjs — lógica pura del widget de escritorio (v1.10 C, sin GNOME)
import test from 'node:test';
import assert from 'node:assert/strict';
import {ModeloWidget, interpretarWidget, fechaHora, msHastaMinuto, recortar, sinMarkdown, estadoWidget, textoFlujo,
    posicionDefecto, ajustar, monitorDe, colocar, anclarEsquina, FLUJO_FIN_MS, AVISO_MS, MAX_JARVIS} from '../jarvis-overlay@jarvis.local/widget.js';
import {ModeloIsla, interpretar} from '../jarvis-overlay@jarvis.local/isla.js';

const evento = (nombre, datos) => ({v: 1, tipo: 'evento', nombre, seq: 1, datos});
const T0 = 1_760_000_000_000;

test('fecha y hora en español: «lun 13 oct · 15:42»', () => {
    assert.equal(fechaHora(new Date(2025, 9, 13, 15, 42, 7)), 'lun 13 oct · 15:42');
    assert.equal(fechaHora(new Date(2026, 0, 4, 9, 5)), 'dom 4 ene · 09:05');
    assert.equal(fechaHora(new Date(2026, 7, 19, 0, 0)), 'mié 19 ago · 00:00');
    assert.equal(fechaHora(new Date(2026, 1, 28, 23, 59)), 'sáb 28 feb · 23:59');
});

test('el reloj se alinea al cambio de minuto', () => {
    assert.equal(msHastaMinuto(new Date(2026, 9, 13, 15, 42, 0, 0)), 60050);
    assert.equal(msHastaMinuto(new Date(2026, 9, 13, 15, 42, 59, 900)), 150);
    assert.equal(msHastaMinuto(new Date(2026, 9, 13, 15, 42, 30, 250)), 29800);
});

test('recorte del último intercambio con elipsis', () => {
    assert.equal(recortar('  hola   qué tal ', 20), 'hola qué tal');
    const r = recortar('Mañana en Lima estará nublado por la mañana, con unos diecinueve grados y garúa por la tarde.', 40);
    assert.ok(r.length <= 40 && r.endsWith('…') && !r.includes(',…'), r);
    assert.equal(recortar('a'.repeat(50), 10), 'a'.repeat(9) + '…');
    assert.equal(recortar(undefined, 10), '');
});

test('sinMarkdown quita código y marcas', () => {
    assert.equal(sinMarkdown('## Hola\n**Listo**: mira `x` y [esto](http://a).\n```js\nlet a=1\n```\n- uno'), 'Hola Listo: mira x y esto. uno');
    assert.equal(sinMarkdown(null), '');
});

test('estado del widget: el «escuchando» de espera es reposo', () => {
    assert.equal(estadoWidget({estado: 'escuchando', modo: 'wake'}), 'inactivo');
    assert.equal(estadoWidget({estado: 'escuchando', modo: 'wake', motivo: 'grabando'}), 'escuchando');
    assert.equal(estadoWidget({estado: 'escuchando', modo: 'ptt'}), 'escuchando');
    assert.equal(estadoWidget({estado: 'pensando'}), 'pensando');
    assert.equal(estadoWidget({estado: 'error'}), 'inactivo');
});

test('secuencia: hola → escuchando → transcripción → respuesta → inactivo', () => {
    const w = new ModeloWidget();
    assert.equal(w.estado, 'desconectado');
    assert.ok(w.mensaje({v: 1, tipo: 'resp', nombre: 'hola', ref: 'isla-hola-1', datos: {estado: {estado: 'inactivo', modo: 'wake'}}}));
    assert.equal(w.estado, 'inactivo');
    assert.equal(w.mensaje(evento('estado.cambio', {estado: 'escuchando', modo: 'wake'})), false, 'espera del wake');
    assert.ok(w.mensaje(evento('estado.cambio', {estado: 'escuchando', modo: 'wake', motivo: 'grabando'})));
    assert.ok(w.activo);
    w.mensaje(evento('turno.inicio', {turno_id: 't-1', activacion: 'oneshot'}));
    assert.ok(w.mensaje(evento('turno.transcripcion', {turno_id: 't-1', texto: '¿Qué  tiempo hará mañana?'})));
    assert.equal(w.tu, '¿Qué tiempo hará mañana?');
    w.mensaje(evento('estado.cambio', {estado: 'hablando'}));
    w.mensaje(evento('turno.oracion', {turno_id: 't-1', idx: 0, texto: 'Mañana estará nublado.', hablada: true}));
    w.mensaje(evento('turno.oracion', {turno_id: 't-1', idx: 1, texto: '```tabla```', hablada: false}));
    w.mensaje(evento('turno.oracion', {turno_id: 't-1', idx: 2, texto: 'Lleva paraguas por si acaso, que en la tarde puede caer una garúa ligera.'}));
    assert.ok(w.jarvis.startsWith('Mañana estará nublado. Lleva paraguas'));
    assert.ok(w.jarvis.length <= MAX_JARVIS && w.jarvis.endsWith('…'));
    // la respuesta completa (sin markdown) sustituye a la de las oraciones
    assert.ok(w.mensaje(evento('turno.respuesta', {turno_id: 't-1', texto_completo: '**Nublado**, 19 °C.', hablado: 'x'})));
    assert.equal(w.jarvis, 'Nublado, 19 °C.');
    assert.equal(w.mensaje(evento('turno.respuesta', {turno_id: 't-0', texto_completo: 'otro turno'})), false);
    w.mensaje(evento('turno.fin', {turno_id: 't-1', resultado: 'ok'}));
    assert.ok(w.mensaje(evento('estado.cambio', {estado: 'inactivo'})));
    assert.equal(w.estado, 'inactivo'); assert.ok(!w.activo);
    // turno nuevo: la frase nueva limpia la respuesta anterior
    w.mensaje(evento('turno.transcripcion', {turno_id: 't-2', texto: 'gracias'}));
    assert.equal(w.tu, 'gracias'); assert.equal(w.jarvis, '');
    // un evento que no interesa no cambia nada (p. ej. el envelope del TTS)
    assert.equal(w.mensaje(evento('tts.envelope', {frames: [{rms: 0.4}]})), false);
});

test('aprobaciones pendientes: reutiliza ModeloIsla (requerida / su fin / atencion.resuelta)', () => {
    const w = new ModeloWidget();
    assert.ok(w.mensaje(evento('atencion.requerida', {tipo: 'archivos.eliminar.solicitud', ref_id: 'e-1', titulo: 'Mover 4 elementos'}), undefined, T0));
    assert.ok(w.mensaje(evento('atencion.requerida', {tipo: 'delegacion.solicitud', ref_id: 'd-1', titulo: 'CLI'}), undefined, T0));
    assert.equal(w.pendientes, 2);
    assert.ok(w.mensaje(evento('archivos.eliminar.fin', {solicitud_id: 'e-1'})));
    assert.equal(w.pendientes, 1);
    assert.ok(w.mensaje(evento('atencion.resuelta', {ref_id: 'd-1'})));
    assert.equal(w.pendientes, 0);
    // compartido con la isla de la extensión: no se aplica dos veces, se lee de ella
    const isla = new ModeloIsla();
    const c = new ModeloWidget(isla);
    const o = evento('atencion.requerida', {tipo: 'estudio.solicitud', ref_id: 'x-1', titulo: 'Estudiar'});
    isla.aplicar(interpretar(o));
    c.mensaje(o);
    assert.equal(c.pendientes, 1);
    isla.aplicar(interpretar(evento('estudio.progreso', {fase: 'inventario', hechos: 0, total: 10})));
    assert.equal(c.pendientes, 0);
});

test('progreso de flujo: paso N/M por ejecucion_id y fin que se quita solo', () => {
    const w = new ModeloWidget();
    const p = (paso, estado, extra = {}) => w.mensaje(evento('flujo.progreso', {ejecucion_id: 'x-1', flujo: 'Cierre del día', paso_id: paso, titulo: paso, estado, ...extra}), undefined, T0);
    for (const s of ['correo', 'agenda', 'resumen', 'enviar']) p(s, 'pendiente');
    assert.equal(w.textoFlujo, 'Flujo: Cierre del día · 4 pasos');
    p('correo', 'en_curso');
    assert.equal(w.textoFlujo, 'Flujo: Cierre del día · paso 1/4');
    p('correo', 'hecho'); p('agenda', 'en_curso');
    assert.equal(w.textoFlujo, 'Flujo: Cierre del día · paso 2/4');
    p('agenda', 'esperando_confirmacion');
    assert.equal(w.textoFlujo, 'Flujo: Cierre del día · paso 2/4 · espera tu confirmación');
    // otra ejecución más reciente pasa al frente; sin «pendiente» previos cuenta los vistos
    w.mensaje(evento('flujo.progreso', {ejecucion_id: 'x-2', flujo: 'Mañana', paso_id: 'a', titulo: 'A', estado: 'en_curso'}), undefined, T0 + 10);
    assert.equal(w.textoFlujo, 'Flujo: Mañana · paso 1/1');
    assert.ok(w.mensaje(evento('flujo.fin', {ejecucion_id: 'x-2', resultado: 'ok', resumen: 'x'}), undefined, T0 + 20));
    assert.equal(w.textoFlujo, 'Flujo: Mañana · terminado');
    assert.equal(w.proximoVencimiento, T0 + 20 + FLUJO_FIN_MS);
    assert.equal(w.caducar(T0 + 21), false);
    assert.ok(w.caducar(T0 + 20 + FLUJO_FIN_MS));
    assert.equal(w.textoFlujo, 'Flujo: Cierre del día · paso 2/4 · espera tu confirmación');
    assert.equal(w.mensaje(evento('flujo.fin', {ejecucion_id: 'desconocida', resultado: 'ok'})), false);
    assert.equal(interpretarWidget(evento('flujo.progreso', {ejecucion_id: 'x', flujo: 'f'})), null, 'sin paso_id');
    assert.equal(textoFlujo(null), '');
});

test('progreso de estudio y su fin', () => {
    const w = new ModeloWidget();
    w.mensaje(evento('estudio.progreso', {fase: 'extraccion', hechos: 42, total: 100, pausado: false}), undefined, T0);
    assert.equal(w.textoEstudio, 'Estudio: extracción · 42 %');
    w.mensaje(evento('estudio.progreso', {fase: 'resumen', hechos: 3, total: 0, pausado: true}), undefined, T0);
    assert.equal(w.textoEstudio, 'Estudio: resumen (en pausa)');
    w.mensaje(evento('estudio.fin', {n_archivos: 1, resultado: 'ok'}), undefined, T0);
    assert.equal(w.textoEstudio, 'Estudio terminado');
    assert.ok(w.caducar(T0 + 60000));
    assert.equal(w.textoEstudio, '');
});

test('reunión: «Reunión mm:ss» desde la isla', () => {
    const w = new ModeloWidget();
    w.mensaje(evento('reunion.estado', {reunion_id: 'r-1', activa: true, titulo: 'x', inicio_ts: 1000}));
    assert.equal(w.textoReunion(1192), 'Reunión 03:12');
    assert.equal(w.comandoReunion().nombre, 'reunion.terminar');
    w.mensaje(evento('reunion.fin', {reunion_id: 'r-1', duracion_s: 192, acta_ruta: '~/a.md'}));
    assert.equal(w.textoReunion(1200), '');
    assert.equal(w.comandoReunion().nombre, 'reunion.iniciar');
});

test('comandos con id único; resp y error (ocupado → aviso breve)', () => {
    const w = new ModeloWidget();
    const a = w.comando('escucha.ptt'), b = w.comando('escucha.ptt');
    assert.deepEqual(a, {v: 1, tipo: 'cmd', nombre: 'escucha.ptt', id: 'widget-ptt-1', datos: {}});
    assert.equal(b.id, 'widget-ptt-2');
    assert.ok(w.mensaje({v: 1, tipo: 'resp', nombre: 'escucha.ptt', ref: a.id, datos: {grabando: true}}));
    assert.ok(w.grabando);
    assert.equal(w.mensaje({v: 1, tipo: 'resp', nombre: 'escucha.ptt', ref: a.id, datos: {grabando: false}}), false, 'ref ya respondida');
    assert.ok(w.mensaje({v: 1, tipo: 'error', nombre: 'escucha.ptt', ref: b.id, datos: {codigo: 'ocupado', mensaje: 'x'}}, undefined, T0));
    assert.equal(w.aviso.texto, 'Jarvis está ocupado');
    assert.equal(w.proximoVencimiento, T0 + AVISO_MS);
    assert.ok(w.caducar(T0 + AVISO_MS));
    assert.equal(w.aviso, null);
    // el estado deja de ser «escuchando» → ya no graba
    w.mensaje(evento('estado.cambio', {estado: 'escuchando', modo: 'ptt'}));
    w.grabando = true;
    assert.ok(w.mensaje(evento('estado.cambio', {estado: 'pensando'})));
    assert.equal(w.grabando, false);
    const r = w.comando('reunion.iniciar');
    assert.equal(r.id, 'widget-reunion-3');
    w.mensaje({v: 1, tipo: 'error', nombre: 'reunion.iniciar', ref: r.id, datos: {codigo: 'ocupado'}}, undefined, T0);
    assert.equal(w.aviso.texto, 'Ya hay una reunión en curso');
    // respuestas que no son del widget se ignoran
    assert.equal(interpretarWidget({v: 1, tipo: 'resp', nombre: 'reunion.estado', ref: 'isla-reunion-1', datos: {}}), null);
});

test('desconexión: limpia lo que vive en el backend', () => {
    const w = new ModeloWidget();
    w.mensaje({v: 1, tipo: 'resp', nombre: 'hola', datos: {}});
    w.mensaje(evento('atencion.requerida', {tipo: 'turno.pregunta', ref_id: 'p-1', titulo: '¿?'}));
    w.mensaje(evento('flujo.progreso', {ejecucion_id: 'x', flujo: 'f', paso_id: 'a', estado: 'en_curso'}));
    w.mensaje(evento('estudio.progreso', {fase: 'inventario', hechos: 1, total: 2}));
    w.desconectado();
    assert.equal(w.estado, 'desconectado');
    assert.equal(w.pendientes, 0); assert.equal(w.flujo, null); assert.equal(w.estudio, null);
});

test('posición: por defecto abajo a la derecha del área de trabajo y ajuste al monitor', () => {
    const areas = [{x: 0, y: 32, width: 1280, height: 688}, {x: 1280, y: 0, width: 1920, height: 1080}];
    assert.deepEqual(posicionDefecto(areas[0], 300, 200), {x: 956, y: 496});
    assert.deepEqual(colocar(-1, -1, 300, 200, areas, 0), {x: 956, y: 496, monitor: 0});
    assert.deepEqual(colocar(-1, -1, 300, 200, areas, 1), {x: 2876, y: 856, monitor: 1});
    // guardada dentro: se respeta
    assert.deepEqual(colocar(100, 100, 300, 200, areas, 0), {x: 100, y: 100, monitor: 0});
    // se sale por abajo a la derecha del monitor 0 → se ajusta
    assert.deepEqual(colocar(1100, 650, 300, 200, areas, 0), {x: 980, y: 520, monitor: 0});
    // su centro cae en el monitor 1
    assert.deepEqual(colocar(1250, 900, 300, 200, areas, 0), {x: 1280, y: 880, monitor: 1});
    // el monitor 1 desaparece (monitors-changed): vuelve al 0
    assert.deepEqual(colocar(2000, 500, 300, 200, [areas[0]], 0), {x: 980, y: 500, monitor: 0});
    // no cabe: se pega a la esquina superior izquierda del área
    assert.deepEqual(ajustar(50, 50, 2000, 2000, areas[0]), {x: 0, y: 32});
    assert.equal(monitorDe(5000, 5000, 10, 10, areas, 0), 1);
    assert.deepEqual(colocar(10, 10, 60, 60, [], 0), {x: 10, y: 10, monitor: 0});
    // plegar conserva la esquina inferior derecha
    assert.deepEqual(anclarEsquina(956, 496, 300, 200, 60, 60), {x: 1196, y: 636});
});

// ---------------- v1.12: tareas en segundo plano ----------------
import {faseCorta, textoFinTarea, TAREA_FIN_MS} from '../jarvis-overlay@jarvis.local/widget.js';

test('v1.12: fila de la tarea en curso con título recortado, fase corta y cronómetro', () => {
    const w = new ModeloWidget();
    assert.ok(w.mensaje(evento('tarea.inicio', {tarea_id: 'k-1', titulo: 'Investiga los precios de tarjetas gráficas de segunda mano', tipo: 'agente'}), undefined, T0));
    assert.equal(w.textoTarea(T0 + 5000), 'Investiga los precios de… · trabajando · 00:05');
    w.mensaje(evento('tarea.progreso', {tarea_id: 'k-1', fase: 'herramienta', herramienta: 'web_search', detalle: 'x'}), undefined, T0 + 6000);
    assert.equal(w.textoTarea(T0 + 133000), 'Investiga los precios de… · web · 02:13');
    w.mensaje(evento('tarea.progreso', {tarea_id: 'k-1', fase: 'reintentando'}), undefined, T0 + 7000);
    assert.ok(w.textoTarea(T0 + 8000).includes('· reintentando ·'));
    // una segunda en cola: «(+1)» y sin cronómetro propio
    w.mensaje(evento('tarea.inicio', {tarea_id: 'k-2', titulo: 'Compara portátiles'}), undefined, T0 + 9000);
    w.mensaje(evento('tarea.progreso', {tarea_id: 'k-2', fase: 'en_cola'}), undefined, T0 + 9000);
    assert.ok(w.textoTarea(T0 + 10000).endsWith('(+1)'));
    assert.equal(w.tarea.titulo.startsWith('Investiga'), true);
});

test('v1.12: aviso al terminar (✓ / ✕) que caduca; un progreso tardío no la revive', () => {
    const w = new ModeloWidget();
    w.mensaje(evento('tarea.inicio', {tarea_id: 'k-1', titulo: 'Investiga precios'}), undefined, T0);
    assert.ok(w.mensaje(evento('tarea.fin', {tarea_id: 'k-1', resultado: 'ok', resumen: 'x'}), undefined, T0 + 1000));
    assert.equal(w.tarea, null);
    assert.deepEqual([w.tareaFin.texto, w.tareaFin.ok], ['✓ Tarea lista: Investiga precios', true]);
    assert.equal(w.proximoVencimiento, T0 + 1000 + TAREA_FIN_MS);
    assert.equal(w.mensaje(evento('tarea.progreso', {tarea_id: 'k-1', fase: 'redactando'}), undefined, T0 + 1500), false);
    assert.equal(w.tarea, null);
    assert.ok(w.caducar(T0 + 1000 + TAREA_FIN_MS));
    assert.equal(w.tareaFin, null);
    for (const [r, t] of [['error', '✕ La tarea falló'], ['tiempo_agotado', '✕ La tarea se cortó'], ['cancelada', '✕ Tarea cancelada'], ['raro', '✕ La tarea falló']])
        assert.equal(textoFinTarea(r, ''), t);
    w.mensaje(evento('tarea.fin', {tarea_id: 'k-9', resultado: 'tiempo_agotado', resumen: ''}), undefined, T0);
    assert.equal(w.tareaFin.ok, false);
});

test('v1.12: tarea.listar al conectar recupera la tarea en curso (y un error del comando no avisa)', () => {
    const w = new ModeloWidget();
    const c = w.comandoTareas();
    assert.equal(c.nombre, 'tarea.listar'); assert.ok(c.id.startsWith('widget-tareas-'));
    assert.ok(w.mensaje({v: 1, tipo: 'resp', nombre: 'tarea.listar', ref: c.id, datos: {en_curso: [
        {tarea_id: 'k-5', titulo: 'Revisar informe', estado: 'en_curso', fase: 'herramienta', herramienta: 'browser_navigate', inicio_ts: T0 / 1000 - 70},
        {titulo: 'sin id'}], recientes: []}}, undefined, T0));
    assert.equal(w.textoTarea(T0), 'Revisar informe · navegador · 01:10');
    const c2 = w.comandoTareas();
    assert.equal(w.mensaje({v: 1, tipo: 'error', nombre: 'tarea.listar', ref: c2.id, datos: {codigo: 'desconocido', mensaje: 'x'}}, undefined, T0), false);
    assert.equal(w.aviso, null);
    w.desconectado();
    assert.equal(w.tareas.size, 0);
});

test('v1.12: fase corta', () => {
    assert.equal(faseCorta({estado: 'en_cola'}), 'en cola');
    assert.equal(faseCorta({fase: 'herramienta', herramienta: 'file.read_file'}), 'archivos');
    assert.equal(faseCorta({fase: 'herramienta', herramienta: 'memory'}), 'memoria');
    assert.equal(faseCorta({fase: 'herramienta', herramienta: 'calculadora_rara'}), 'calculadora…');
    assert.equal(faseCorta({fase: 'redactando', herramienta: 'web'}), 'redactando');
    assert.equal(faseCorta({fase: 'preparando'}), 'preparando');
    assert.equal(faseCorta({fase: ''}), 'trabajando');
});

// ---------------- v1.13: equipo de especialistas ----------------
import {idEspecialistaOk, nombreDeId} from '../jarvis-overlay@jarvis.local/widget.js';

function conEquipo(w) {
    const c = w.comandoEquipo();
    assert.equal(c.nombre, 'equipo.listar'); assert.ok(c.id.startsWith('widget-equipo-'));
    w.mensaje({v: 1, tipo: 'resp', nombre: 'equipo.listar', ref: c.id, datos: {especialistas: [
        {id: 'investigador', nombre: 'Investigador', rol: 'x', icono: 'lupa', color: '#16A34A', skills: 2, estado: 'libre'},
        {id: 'marketing', nombre: 'Marketing', rol: 'x', icono: 'megafono', color: '#db2777', skills: 3, estado: 'libre'},
        {id: 'analista-aybar', nombre: 'Analista Aybar', rol: 'x', icono: 'grafico', color: 'rojo', skills: 4, estado: 'libre'},
        {id: '../malo', nombre: 'Malo', color: '#000000'}]}}, undefined, T0);
    return w;
}

test('v1.13: la fila de la tarea dice qué especialista trabaja, con su color', () => {
    const w = conEquipo(new ModeloWidget());
    assert.equal(w.equipo.size, 3);
    assert.deepEqual(w.especialista('investigador'), {nombre: 'Investigador', color: '#16a34a'});
    assert.equal(w.especialista('analista-aybar').color, null);   // color mal formado: sin color (gris lavanda por defecto)
    w.mensaje(evento('tarea.inicio', {tarea_id: 'k-1', titulo: 'Investigador: precios de paneles solares en Lima', tipo: 'agente',
        via: 'consultar_especialista', especialista: 'investigador'}), undefined, T0);
    w.mensaje(evento('tarea.progreso', {tarea_id: 'k-1', fase: 'herramienta', herramienta: 'web_search', especialista: 'investigador'}), undefined, T0 + 1000);
    const p = w.partesTarea(T0 + 72000);
    assert.equal(p.texto, 'Investigador · precios de paneles… · web');
    assert.equal(p.color, '#16a34a');
    assert.equal(p.crono, '01:12');
    // sin catálogo: el id legible
    const w2 = new ModeloWidget();
    w2.mensaje(evento('tarea.inicio', {tarea_id: 'k-2', titulo: 'Ing seguridad: claves', especialista: 'ing-seguridad'}), undefined, T0);
    assert.ok(w2.partesTarea(T0).texto.startsWith('Ing seguridad · claves'));
    assert.equal(w2.partesTarea(T0).color, null);
    // id con ruta: se ignora (la tarea se pinta como una normal)
    w2.mensaje(evento('tarea.inicio', {tarea_id: 'k-3', titulo: 'x', especialista: '../default'}), undefined, T0 - 5000);
    assert.equal(w2.tareas.get('k-3').esp, undefined);
});

test('v1.13: mesa — quién habla ahora (i/n) y la síntesis', () => {
    const w = conEquipo(new ModeloWidget());
    w.mensaje(evento('tarea.inicio', {tarea_id: 'k-5', titulo: 'Mesa (Analista Aybar, Marketing): ¿preventa?', via: 'mesa_especialistas',
        especialistas: ['analista-aybar', 'marketing']}), undefined, T0);
    assert.equal(w.partesTarea(T0).texto, 'Mesa de 2');
    w.mensaje(evento('tarea.progreso', {tarea_id: 'k-5', fase: 'ejecutando', especialista: 'marketing', especialistas: ['analista-aybar', 'marketing'],
        detalle: 'Consultando a Marketing (2/2)'}), undefined, T0 + 1000);
    assert.deepEqual([w.partesTarea(T0 + 2000).texto, w.partesTarea(T0 + 2000).color], ['Mesa: habla Marketing (2/2)', '#db2777']);
    w.mensaje(evento('tarea.progreso', {tarea_id: 'k-5', fase: 'ejecutando', especialistas: ['analista-aybar', 'marketing'], detalle: 'Jarvis prepara la síntesis'}), undefined, T0 + 3000);
    assert.deepEqual([w.partesTarea(T0 + 3000).texto, w.partesTarea(T0 + 3000).color], ['Mesa: síntesis', null]);
    // mesa de 5 (inválida): sin lista
    w.mensaje(evento('tarea.inicio', {tarea_id: 'k-6', titulo: 'x', especialistas: ['a', 'b', 'c', 'd', 'e']}), undefined, T0 + 4000);
    assert.equal(w.tareas.get('k-6').esps, undefined);
    // tarea.listar real (estado «ejecutando», especialista) al conectar
    const c = w.comandoTareas();
    w.mensaje({v: 1, tipo: 'resp', nombre: 'tarea.listar', ref: c.id, datos: {en_curso: [{tarea_id: 'k-7', titulo: 'Investigador: precios', tipo: 'agente',
        estado: 'ejecutando', inicio_ts: T0 / 1000 - 20, especialista: 'investigador'}], recientes: []}}, undefined, T0);
    assert.equal(w.partesTarea(T0).texto, 'Investigador · precios · trabajando');
    // un backend sin equipo.listar responde error: ni aviso ni cambio
    const c2 = w.comandoEquipo();
    assert.equal(w.mensaje({v: 1, tipo: 'error', nombre: 'equipo.listar', ref: c2.id, datos: {codigo: 'desconocido', mensaje: 'x'}}, undefined, T0), false);
    assert.equal(w.aviso, null);
    assert.ok(idEspecialistaOk('ing-qa') && !idEspecialistaOk('Ing') && !idEspecialistaOk('../x'));
    assert.equal(nombreDeId('ing-seguridad'), 'Ing seguridad');
});

test('v1.13: aviso de fin con el nombre del especialista o de la mesa', () => {
    const w = conEquipo(new ModeloWidget());
    w.mensaje(evento('tarea.inicio', {tarea_id: 'k-1', titulo: 'Investigador: x', especialista: 'investigador'}), undefined, T0);
    w.mensaje(evento('tarea.fin', {tarea_id: 'k-1', resultado: 'ok', resumen: 'x'}), undefined, T0);
    assert.equal(w.tareaFin.texto, '✓ Investigador respondió');
    w.mensaje(evento('tarea.inicio', {tarea_id: 'k-2', titulo: 'Marketing: x', especialista: 'marketing'}), undefined, T0);
    w.mensaje(evento('tarea.fin', {tarea_id: 'k-2', resultado: 'error', resumen: 'x'}), undefined, T0);
    assert.equal(w.tareaFin.texto, '✕ Marketing no pudo responder');
    w.mensaje(evento('tarea.inicio', {tarea_id: 'k-3', titulo: 'Mesa: x', via: 'mesa_especialistas', especialistas: ['marketing', 'investigador']}), undefined, T0);
    w.mensaje(evento('tarea.fin', {tarea_id: 'k-3', resultado: 'ok', resumen: 'x'}), undefined, T0);
    assert.equal(w.tareaFin.texto, '✓ La mesa terminó: síntesis lista');
    w.mensaje(evento('tarea.inicio', {tarea_id: 'k-4', titulo: 'Ordenar descargas'}), undefined, T0);
    w.mensaje(evento('tarea.fin', {tarea_id: 'k-4', resultado: 'ok', resumen: 'x'}), undefined, T0);
    assert.equal(w.tareaFin.texto, '✓ Tarea lista: Ordenar descargas');
});

test('v1.15: línea de manos libres («Te escucho siempre», pausa por reunión, apagado, estado al conectar)', async () => {
    const {continuaDe, textoContinua} = await import('../jarvis-overlay@jarvis.local/widget.js');
    const w = new ModeloWidget();
    assert.equal(w.textoContinua, '');
    assert.equal(w.mensaje(evento('conversacion.continua.estado', {activo: true, preferido: true}), undefined, T0), true);
    assert.equal(w.textoContinua, 'Te escucho siempre');
    assert.equal(w.mensaje(evento('conversacion.continua.estado', {activo: true, preferido: true}), undefined, T0), false, 'sin cambios: no repinta');
    w.mensaje(evento('conversacion.continua.estado', {activo: false, preferido: true, motivo: 'reunion'}), undefined, T0);
    assert.equal(w.textoContinua, 'En pausa: reunión');
    w.mensaje(evento('conversacion.continua.estado', {activo: false, preferido: false, motivo: 'voz'}), undefined, T0);
    assert.equal(w.textoContinua, '');
    // al conectar se pide el estado; la resp lo aplica y un error (backend anterior) se ignora sin aviso
    const c = w.comandoContinua();
    assert.equal(c.nombre, 'conversacion.continua.estado');
    assert.match(c.id, /^widget-continua-\d+$/);
    w.mensaje({v: 1, tipo: 'resp', nombre: c.nombre, ref: c.id, datos: {activo: false, preferido: true, motivo: 'sin_perfil'}}, undefined, T0);
    assert.equal(w.textoContinua, 'En pausa: falta tu perfil de voz');
    const c2 = w.comandoContinua();
    assert.equal(w.mensaje({v: 1, tipo: 'error', nombre: c2.nombre, ref: c2.id, datos: {codigo: 'desconocido', mensaje: 'x'}}, undefined, T0), false);
    assert.equal(w.aviso, null);
    // formas inválidas: se ignoran
    assert.equal(continuaDe({activo: 'si'}), null);
    assert.equal(textoContinua({activo: false, preferido: true, motivo: 'otro'}), 'Manos libres en pausa');
    w.desconectado();
    assert.equal(w.textoContinua, '');
});
