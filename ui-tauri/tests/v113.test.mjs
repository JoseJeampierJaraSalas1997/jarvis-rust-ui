// node tests/v113.test.mjs — equipo de especialistas (contrato app-v1 §v1.13) y política de fotogramas (consumo de CPU)
import assert from 'node:assert/strict';
import {claveIcono, iconoSvg, colorDe, nombreDeId, grupoDe, agrupar, GRUPOS, textoEstado, tokenArroba, filtrar, insertarMencion,
  textoPreguntar, textoMesa} from '../dist/especialistas.js';
import {fpsObjetivo, FPS, QUIETO_MS, describir} from '../dist/fotogramas.js';
import {tituloEquipo, participantes} from '../dist/tareas.js';

// catálogo del bus falso (los 13 ids del contrato)
const E = (id, nombre, rol, icono, color, estado = 'libre') => ({id, nombre, rol, icono, color, skills: 2, estado});
const EQ = [
  E('analista-aybar', 'Analista Aybar', 'Analiza la operación, cartera e indicadores de AybarCorp', 'grafico', '#2563eb', 'trabajando'),
  E('marketing', 'Marketing', 'Campañas, contenidos y posicionamiento', 'megafono', '#db2777', 'en_cola'),
  E('producto', 'Producto', 'Prioriza, define requisitos y mide el impacto', 'brujula', '#7c3aed'),
  E('secretario', 'Secretario', 'Agenda, correos, recordatorios y actas', 'agenda', '#0d9488'),
  E('investigador', 'Investigador', 'Investiga en la web y resume con fuentes', 'lupa', '#16a34a'),
  E('creativo', 'Creativo', 'Ideas, nombres, guiones y conceptos visuales', 'pincel', '#f59e0b'),
  E('desarrollador', 'Desarrollador', 'Líder técnico: arquitectura y revisión', 'codigo', '#0ea5e9'),
  E('ing-frontend', 'Ingeniera Frontend', 'Interfaces web', 'pantalla', '#06b6d4'),
  E('ing-backend', 'Ingeniero Backend', 'APIs y servicios', 'servidor', '#6366f1'),
  E('ing-datos', 'Ingeniera de Datos', 'Modelos de datos y ETL', 'datos', '#14b8a6'),
  E('ing-devops', 'Ingeniero DevOps', 'Despliegues y nube', 'nube', '#64748b'),
  E('ing-seguridad', 'Ingeniera de Seguridad', 'Amenazas, secretos y permisos', 'escudo', '#dc2626'),
  E('ing-qa', 'Ingeniero QA', 'Pruebas y criterios de aceptación', 'lista', '#84cc16'),
];

// ---------- iconos, colores, nombres ----------
assert.equal(claveIcono('Megáfono'), 'megafono');
assert.equal(claveIcono('chart'), 'grafico');
assert.equal(claveIcono('desconocido'), 'persona');
assert.match(iconoSvg('lupa'), /^<svg class="eico" viewBox="0 0 16 16" aria-hidden="true">/);
assert.ok(!iconoSvg('<script>').includes('script'));
assert.equal(colorDe('#16A34A'), '#16a34a');
assert.equal(colorDe('rojo'), '#8fb4ff');
assert.equal(colorDe('#16a34a;background:url(x)'), '#8fb4ff');
assert.equal(nombreDeId('ing-seguridad'), 'Ing seguridad');

// ---------- grupos: Negocio, Día a día, Creatividad, Ingeniería ----------
const g = agrupar(EQ);
assert.deepEqual(g.map((x) => x.t), ['Negocio', 'Día a día', 'Creatividad', 'Ingeniería']);
assert.deepEqual(g[0].lista.map((e) => e.id), ['analista-aybar', 'marketing', 'producto']);
assert.deepEqual(g[1].lista.map((e) => e.id), ['secretario', 'investigador']);
assert.equal(g[3].lista.length, 7);
assert.equal(grupoDe({id: 'abogada', rol: 'Contratos y cumplimiento', icono: 'balanza'}), 'otros');
assert.equal(grupoDe({id: 'ventas-sur', rol: 'Ventas de la zona sur y clientes', icono: 'x'}), 'negocio');
assert.equal(grupoDe({id: 'disenadora', rol: 'Diseño visual y conceptos', icono: 'x'}), 'creatividad');
assert.equal(grupoDe({id: 'ing-movil', rol: 'Apps', icono: 'x'}), 'ingenieria');
assert.equal(GRUPOS.at(-1).t, 'Otros');

// ---------- estado con la tarea actual ----------
assert.equal(textoEstado({estado: 'libre'}, 'x'), 'Libre');
assert.equal(textoEstado({estado: 'trabajando'}, 'Investigador: precios de paneles solares en Lima'), 'Trabajando: precios de paneles solares en Lima');
assert.equal(textoEstado({estado: 'en_cola'}, ''), 'En cola');
assert.equal(textoEstado({estado: 'trabajando'}, 'Mesa (A, B): ' + 'x'.repeat(100)).length, 'Trabajando: '.length + 60);

// ---------- autocompletar «@» ----------
assert.deepEqual(tokenArroba('hola @inv', 9), {ini: 5, fin: 9, q: 'inv'});
assert.deepEqual(tokenArroba('@', 1), {ini: 0, fin: 1, q: ''});
assert.equal(tokenArroba('correo@dominio', 14), null);           // un correo no abre la lista
assert.equal(tokenArroba('hola @inv y más', 15), null);           // el cursor ya no está en la mención
assert.deepEqual(tokenArroba('¿@mar', 5), {ini: 1, fin: 5, q: 'mar'});
assert.deepEqual(tokenArroba('dile a @invxx resto', 11), {ini: 7, fin: 13, q: 'inv'});   // cursor en medio: se sustituye la palabra
assert.deepEqual(filtrar(EQ, 'inv').map((e) => e.id), ['investigador']);
assert.deepEqual(filtrar(EQ, 'seg').map((e) => e.id), ['ing-seguridad']);   // por una palabra del nombre / id
assert.deepEqual(filtrar(EQ, 'ing').map((e) => e.id).slice(0, 3), ['ing-frontend', 'ing-backend', 'ing-datos']);
assert.deepEqual(filtrar(EQ, 'análi').map((e) => e.id), ['analista-aybar']);   // sin tildes
assert.equal(filtrar(EQ, '').length, 8);
assert.equal(filtrar(EQ, 'zzz').length, 0);
assert.deepEqual(insertarMencion('hola @inv', tokenArroba('hola @inv', 9), 'investigador'), {texto: 'hola @investigador ', cursor: 19});
assert.deepEqual(insertarMencion('@ma precios', {ini: 0, fin: 3, q: 'ma'}, 'marketing'), {texto: '@marketing precios', cursor: 11});
// «Preguntar» y «Mesa»
assert.equal(textoPreguntar('', 'investigador'), '@investigador ');
assert.equal(textoPreguntar('precios de paneles', 'investigador'), '@investigador precios de paneles');
assert.equal(textoPreguntar('@investigador precios', 'investigador'), '@investigador precios');
assert.equal(textoMesa(['analista-aybar', 'marketing'], ' ¿lanzamos la  preventa? '), 'Mesa con @analista-aybar y @marketing: ¿lanzamos la preventa?');
assert.equal(textoMesa(['a', 'b', 'c'], 'x'), 'Mesa con @a, @b y @c: x');

// ---------- burbuja: quién responde ----------
const nom = (id) => EQ.find((e) => e.id === id)?.nombre || id;
assert.equal(tituloEquipo({esp: 'investigador', via: 'consultar_especialista', estado: 'en_curso', fin: null}, nom), 'Investigador está trabajando…');
assert.equal(tituloEquipo({esp: 'investigador', estado: 'en_cola', fin: null}, nom), 'Investigador: en cola…');
assert.equal(tituloEquipo({esp: 'investigador', fin: {resultado: 'ok'}}, nom), 'Investigador respondió');
assert.equal(tituloEquipo({esp: 'marketing', fin: {resultado: 'error'}}, nom), 'Marketing no pudo responder');
const mesa = {via: 'mesa_especialistas', esps: ['analista-aybar', 'marketing'], esp: 'marketing', hechos: new Set(['analista-aybar']), estado: 'en_curso', fin: null};
assert.equal(tituloEquipo(mesa, nom), 'Mesa · habla Marketing…');
assert.deepEqual(participantes(mesa), [{id: 'analista-aybar', e: 'hecho'}, {id: 'marketing', e: 'habla'}]);
assert.equal(tituloEquipo({...mesa, esp: null, sintesis: true}, nom), 'Jarvis prepara la síntesis…');
assert.equal(tituloEquipo({...mesa, fin: {resultado: 'ok'}}, nom), 'Síntesis de la mesa');
assert.deepEqual(participantes({...mesa, fin: {resultado: 'ok'}}).map((p) => p.e), ['hecho', 'hecho']);
assert.deepEqual(participantes({...mesa, esp: null, hechos: new Set(), fin: null}).map((p) => p.e), ['espera', 'espera']);

// ---------- fotogramas (consumo) ----------
assert.equal(fpsObjetivo({estado: 'idle'}), FPS.reposo);
assert.equal(FPS.reposo, 20);
assert.equal(fpsObjetivo({estado: 'idle', quieto: true}), 12);
assert.equal(fpsObjetivo({estado: 'idle', foco: false}), 0);             // sin foco y en reposo: parada
assert.equal(fpsObjetivo({estado: 'pausado'}), 20);
assert.equal(fpsObjetivo({estado: 'error', foco: false}), 0);
assert.equal(fpsObjetivo({estado: 'thinking'}), 30);
assert.equal(fpsObjetivo({estado: 'speaking'}), 60);
assert.equal(fpsObjetivo({estado: 'listening', foco: false}), 60);       // te contesta mientras miras otra ventana
assert.equal(fpsObjetivo({estado: 'speaking', visible: false}), 0);      // minimizada u oculta: nunca
assert.equal(fpsObjetivo({estado: 'idle', rm: true}), 0);                // reducir animaciones: imagen fija en reposo
assert.equal(fpsObjetivo({estado: 'speaking', rm: true}), 30);
assert.equal(fpsObjetivo({estado: 'speaking', low: true}), 30);
assert.equal(fpsObjetivo({estado: 'urgente'}), 60);
assert.equal(QUIETO_MS, 30000);
assert.equal(describir({estado: 'idle', foco: false, visible: true}), 'idle sin-foco → 0 fps');
console.log('v113.test: OK');
