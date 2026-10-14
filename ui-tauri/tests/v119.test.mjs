// node tests/v119.test.mjs — funciones puras de la v1.19 «Escucha lo que yo escucho»: interruptor «Escucha» de la cabecera y tarjetas
// `escucha.tarjeta` en la conversación (escucha.js) y tareas `tipo:"escucha"` con etapas en el panel de tareas (tareas.js).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {vistaEscucha, encendida, queSuena, tituloEscucha, avisoCambio, avisoTrasPedir, sonandoDePista, TIPOS_TARJETA, etiquetaTipo,
  dominioDe, nuevoMazo, ponerTarjeta, ocultas, VISIBLES, MAX_TARJETAS, textoPista, textoOlvidada} from '../dist/escucha.js';
import {esAnalisis, esEscucha, conEtapas, avanceAnalisis} from '../dist/tareas.js';

// fixtures REALES del backend v1.19 (wt-escucha) si están
const FX = process.env.JARVIS_FIXTURES || new URL('../../../wt-escucha/jarvis/ipc/schema/fixtures/validos/', import.meta.url).pathname;
const fx = (n) => { try { return JSON.parse(readFileSync(FX + '/' + n, 'utf8')).datos; } catch { return null; } };
const estPausa = fx('evento.escucha.estado.json') || {continua: true, estado: 'pausada_reunion', desde: 1760599400, historial: true, songrec: true,
  sonando: {fuente: 'chrome', app: 'Google Chrome', estado: 'reproduciendo', titulo: 'Not Afraid', artista: 'Eminem', tipo: 'musica', url: 'https://youtube.com/watch?v=j5-yKhDd64s'}, pistas_hoy: 14};
const estOn = fx('resp.escucha.estado.json') || {...estPausa, estado: 'escuchando'};
const estTope = fx('evento.escucha.estado.tope.json') || {continua: false, estado: 'apagada', desde: null, sonando: null, pistas_hoy: 22, motivo: 'tope', mensaje: 'La escucha continua se apagó sola tras 4 h.'};
const estNoDisp = fx('resp.escucha.continua.no_disponible.json') || {continua: false, estado: 'apagada', sonando: {app: 'Spotify', estado: 'pausado', titulo: 'Mockingbird', artista: 'Eminem'},
  motivo: 'no_disponible', mensaje: 'No encuentro el monitor de audio (pw-record o la salida por defecto).'};
const tarCancion = fx('evento.escucha.tarjeta.json') || {tarjeta_id: 't-8d2e4f6a0b', ts: 1760600000, tipo: 'cancion', titulo: 'Not Afraid — Eminem', texto: 'Suena en Chrome.', pista_id: 's-4b1d9e0a7c3f5e21', hablada: false};
const tarReco = fx('evento.escucha.tarjeta.recomendacion.json') || {tarjeta_id: 't-1a3c5e7f92', ts: 1760600030, tipo: 'recomendacion', titulo: 'Si te gusta «Not Afraid»', texto: 'x',
  pista_id: 's-4b1d9e0a7c3f5e21', recomendaciones: [{titulo: 'Eminem — Till I Collapse', motivo: 'm', url: 'https://youtube.com/results?search_query=eminem+till+i+collapse'}], fuentes: ['https://es.wikipedia.org/wiki/Not_Afraid'], hablada: true};
const pistaEv = fx('evento.escucha.sonando.json')?.pista || {pista_id: 's-4b1d9e0a7c3f5e21', titulo: 'Not Afraid', artista: 'Eminem', app: 'Google Chrome', tipo: 'musica', fin_ts: null};
const progEsc = fx('evento.tarea.progreso.escucha.json') || {tarea_id: 'k-5e1c0a9b2f', fase: 'etapa', etapa: 'Reconociendo', etapa_n: 2, etapas: 4, progreso: 0.4, detalle: 'Metadatos de Chrome'};
const iniEsc = fx('evento.tarea.inicio.escucha.json') || {tarea_id: 'k-5e1c0a9b2f', titulo: 'Analizar lo que suena', tipo: 'escucha', via: 'escucha_analizar'};
console.log(fx('evento.escucha.tarjeta.json') ? 'con fixtures reales v1.19 (' + FX + ')' : 'AVISO: sin fixtures reales; uso copias');

// ---------- interruptor de la cabecera ----------
let v = vistaEscucha(estOn);
assert.deepEqual([v.modo, v.estado, v.checked], ['on', 'Escuchando', true]);
v = vistaEscucha(estPausa);
assert.deepEqual([v.modo, v.estado, v.checked], ['pausa', 'Pausada: reunión', true], 'en pausa sigue encendida (aria-checked)');
v = vistaEscucha(estTope);
assert.deepEqual([v.modo, v.estado, v.checked], ['off', 'Se apagó sola', false], 'el interruptor explica el tope');
v = vistaEscucha(estNoDisp);
assert.deepEqual([v.modo, v.estado, v.checked], ['off', 'No disponible', false], 'y por qué no se pudo encender');
assert.equal(vistaEscucha({continua: false, estado: 'apagada', motivo: 'error'}).estado, 'Falló la captura');
assert.equal(vistaEscucha({continua: false, estado: 'apagada'}).estado, '');
v = vistaEscucha(null);
assert.deepEqual([v.modo, v.checked], ['na', false]);
assert.ok(encendida(estOn) && encendida(estPausa) && !encendida(estTope) && !encendida(null));

// lo que suena (para el title)
assert.equal(queSuena(estOn.sonando), '«Not Afraid» de Eminem en Google Chrome');
assert.equal(queSuena({titulo: 'Arquitectura hexagonal', app: 'Google Chrome', estado: 'reproduciendo'}), '«Arquitectura hexagonal» en Google Chrome');
assert.equal(queSuena({app: 'Spotify', estado: 'reproduciendo'}), 'Algo suena en Spotify');
assert.equal(queSuena({titulo: 'Mockingbird', artista: 'Eminem', app: 'Spotify', estado: 'pausado'}), '«Mockingbird» de Eminem en Spotify (en pausa)');
assert.equal(queSuena(null), '');
assert.equal(queSuena({}), '');
let t = tituloEscucha(estOn);
assert.match(t, /^Escucha continua encendida/);
assert.match(t, /Suena: «Not Afraid» de Eminem en Google Chrome\./);
assert.match(t, /nunca guarda audio/);
assert.match(t, /Pulsa para apagarla\.$/);
assert.match(tituloEscucha(estPausa), /en pausa mientras dura la reunión/i);
assert.match(tituloEscucha({continua: false, estado: 'apagada', sonando: null}), /Pulsa para encenderla\.$/);
assert.doesNotMatch(tituloEscucha({continua: false, estado: 'apagada', sonando: null}), /Suena:/);
assert.match(tituloEscucha(null), /Escucha/);
assert.match(tituloEscucha(estTope), /^Escucha continua apagada: se apagó sola tras 4 h\./, 'tope (mensaje del backend)');
assert.match(tituloEscucha({continua: false, estado: 'apagada', motivo: 'tope'}), /se apagó sola tras 4 h\./);
assert.match(tituloEscucha(estNoDisp), /no está disponible: No encuentro el monitor de audio/, 'no_disponible: el motivo del backend');
assert.match(tituloEscucha(estNoDisp), /Suena: «Mockingbird» de Eminem en Spotify \(en pausa\)\./);

// avisos en la conversación
assert.equal(avisoCambio(estOn, estPausa), 'Escucha en pausa: empezó una reunión.');
assert.equal(avisoCambio(estPausa, estOn), 'Terminó la reunión: vuelvo a escuchar lo que suena.');
assert.equal(avisoCambio(estOn, estTope), null, 'el apagado por tope ya lo cuenta su tarjeta «aviso»');
assert.equal(avisoCambio(null, estOn), null);
assert.equal(avisoTrasPedir(true, estNoDisp), estNoDisp.mensaje, 'no pudo encenderse: el motivo del backend');
assert.equal(avisoTrasPedir(true, {continua: false, estado: 'apagada'}), 'No pude encender la escucha.');
assert.equal(avisoTrasPedir(true, estOn), null);
assert.equal(avisoTrasPedir(false, estTope), null);
// escucha.sonando → lo que suena (la pista abierta; una cerrada no cambia nada)
assert.deepEqual(sonandoDePista(pistaEv), {titulo: 'Not Afraid', artista: 'Eminem', app: 'Google Chrome', tipo: 'musica', estado: 'reproduciendo'});
assert.equal(sonandoDePista({...pistaEv, fin_ts: 1760600100}), null);

// ---------- tarjetas ----------
assert.deepEqual(Object.keys(TIPOS_TARJETA), ['cancion', 'contenido', 'recomendacion', 'aviso']);
for (const k of Object.keys(TIPOS_TARJETA)) assert.ok(TIPOS_TARJETA[k].ico.includes('<') && TIPOS_TARJETA[k].etq, k);
assert.equal(etiquetaTipo('recomendacion'), 'RECOMENDACIONES');
assert.equal(etiquetaTipo('raro'), 'ESCUCHA');
assert.equal(dominioDe('https://www.es.wikipedia.org/wiki/Not_Afraid'), 'es.wikipedia.org');
assert.equal(dominioDe('javascript:alert(1)'), '');
assert.equal(textoPista('cancion'), 'Volver a ponerla');
assert.equal(textoPista('contenido'), 'Abrir donde sonó');
assert.equal(textoOlvidada({olvidadas: 412, todo: true}), 'Olvidé todo lo que escuchaste (412 pistas).');
assert.equal(textoOlvidada({olvidadas: 1, todo: true}), 'Olvidé todo lo que escuchaste (1 pista).');
assert.equal(textoOlvidada({olvidadas: 3}), null, 'solo el olvido total limpia las tarjetas');

// mazo: agrupa las tarjetas seguidas, actualiza la misma, la misma canción seguida se sustituye y hay un tope
const T = (id, o = {}) => ({tarjeta_id: id, tipo: 'contenido', titulo: id, texto: '', pista_id: null, recomendaciones: [], fuentes: [], hablada: false, ...o});
let m = nuevoMazo(), r;
r = ponerTarjeta(m, tarCancion, {pegado: false}); m = r.mazo;
assert.deepEqual([r.accion, m.grupos.length, r.quitadas], ['grupo', 1, []]);
r = ponerTarjeta(m, tarReco, {pegado: true}); m = r.mazo;
assert.deepEqual([r.accion, m.grupos.length, m.grupos[0].tarjetas.length], ['agregar', 1, 2], 'seguidas: el mismo grupo');
r = ponerTarjeta(m, {...tarReco, titulo: 'cambiada'}, {pegado: false}); m = r.mazo;
assert.deepEqual([r.accion, m.grupos.length, m.grupos[0].tarjetas[1].titulo], ['actualizar', 1, 'cambiada'], 'mismo id: se actualiza en su sitio');
r = ponerTarjeta(m, T('t-0000000001'), {pegado: false}); m = r.mazo;
assert.deepEqual([r.accion, m.grupos.length], ['grupo', 2], 'hubo conversación en medio: grupo nuevo');
r = ponerTarjeta(m, T('t-0000000002', {tipo: 'cancion', pista_id: 's-0000000000000001'}), {pegado: true}); m = r.mazo;
r = ponerTarjeta(m, T('t-0000000003', {tipo: 'cancion', pista_id: 's-0000000000000001'}), {pegado: true}); m = r.mazo;
assert.deepEqual([r.accion, r.quitadas, m.grupos[1].tarjetas.map((x) => x.tarjeta_id)], ['sustituir', ['t-0000000002'], ['t-0000000001', 't-0000000003']],
  'la misma canción otra vez, seguida: sustituye a la anterior');
assert.equal(m.grupos[0].tarjetas.length, 2, 'el mazo de antes no se tocó (inmutable)');
// tope global: se van las más viejas (y su grupo si se queda vacío)
let m2 = nuevoMazo(), quitadas = [], gq = [];
for (let i = 0; i < MAX_TARJETAS + 3; i++) {
  const x = ponerTarjeta(m2, T(`t-${String(i).padStart(10, '0')}`), {pegado: i % 5 !== 0});
  m2 = x.mazo; quitadas.push(...x.quitadas); gq.push(...x.gruposQuitados);
}
assert.equal(m2.grupos.reduce((a, g) => a + g.tarjetas.length, 0), MAX_TARJETAS);
assert.deepEqual(quitadas, ['t-0000000000', 't-0000000001', 't-0000000002']);
assert.ok(!m2.grupos.some((g) => !g.tarjetas.length), 'sin grupos vacíos');
assert.ok(ponerTarjeta(nuevoMazo(), T('t-0000000009'), {pegado: true}).accion === 'grupo', 'pegado sin grupos: grupo nuevo');
// cuántas se pliegan en un grupo
assert.equal(VISIBLES, 3);
assert.equal(ocultas({tarjetas: [1, 2, 3, 4, 5]}, false), 2);
assert.equal(ocultas({tarjetas: [1, 2, 3, 4, 5]}, true), 0);
assert.equal(ocultas({tarjetas: [1, 2]}, false), 0);

// ---------- tareas.js: análisis de lo que suena (tarea `tipo:"escucha"`) ----------
assert.ok(esEscucha({tipo: iniEsc.tipo}) && esEscucha({via: iniEsc.via}) && !esEscucha({tipo: 'analisis'}) && !esEscucha({tipo: 'escuchar'}));
assert.ok(conEtapas({tipo: 'escucha'}) && conEtapas({tipo: 'analisis'}) && !conEtapas({tipo: 'agente'}));
assert.ok(!esAnalisis({tipo: 'escucha'}), 'la pausa y el informe siguen siendo solo del análisis de v1.18');
let a = avanceAnalisis({tipo: 'escucha', etapa: progEsc.etapa, etapaN: progEsc.etapa_n, etapas: progEsc.etapas, progreso: progEsc.progreso, detalle: progEsc.detalle});
assert.deepEqual([a.etapa, a.pct, a.extra], ['Etapa 2/4 · Reconociendo', 40, ''], 'sin «Páginas n/m»: el detalle va aparte');
assert.equal(avanceAnalisis({tipo: 'escucha'}).etapa, 'Preparando la escucha');
assert.equal(avanceAnalisis({tipo: 'analisis'}).etapa, 'Preparando el análisis');

console.log('v1.19: OK (interruptor: vistas, lo que suena, title, avisos; tarjetas: tipos, mazo agrupado con tope, olvido; tareas escucha con etapas)');
