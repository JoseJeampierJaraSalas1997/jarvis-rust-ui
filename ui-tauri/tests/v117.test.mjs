// node tests/v117.test.mjs — funciones puras de la v1.17: «usando tu PC» (control.js), «Volver a encender Jarvis» (encender.js),
// orbe vivo (orbe.js), tarjetas y líneas de la web y del escritorio (ejecutor.js) y el orbe atenuado que sigue pulsable (mediosutil.js).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {nuevoControl, alAccion, alSolicitud, alResuelta, parar, vigente, textoControl,
  VIDA_PASO_MS, VIDA_ULTIMO_PASO_MS, VIDA_ACCION_MS, VIDA_CHROME_MS} from '../dist/control.js';
import {fase, textoEncendiendo, errorEncender, ENCENDER_PLAZO_MS} from '../dist/encender.js';
import {estadoOrbe, insignias, nivelDeDbfs, radioOnda, fraseCorta, fpsOrbe, COLORES, dibujarOrbe} from '../dist/orbe.js';
import {esAccionPc, iconoAccion, tituloTarjeta, quienPidePc, motivoPc, continuaPasos, TITULO_ACCION, textoAccion} from '../dist/ejecutor.js';
import {estadoVisual} from '../dist/mediosutil.js';

// fixtures REALES del backend v1.17 (wt-control) si están
const FX = process.env.JARVIS_FIXTURES || new URL('../../../wt-control/jarvis/ipc/schema/fixtures/validos/', import.meta.url).pathname;
const fx = (n) => { try { return JSON.parse(readFileSync(FX + '/' + n, 'utf8')).datos; } catch { return null; } };
const solWeb = fx('evento.ejecutor.solicitud.web.json') || {solicitud_id: 'x-2b3c4d5e6f', comando: 'Clic en el botón «Enviar»', carpeta: 'Chrome · aybarsac.com · mail.google.com',
  destino: 'Chrome · aybarsac.com · mail.google.com', motivo: 'Envía un formulario o un mensaje', origen: 'web', tipo: 'web', pedido_por: 'hermes', especialista: 'secretario'};
const solEsc = fx('evento.ejecutor.solicitud.escritorio.json') || {solicitud_id: 'x-3c4d5e6f70', comando: 'Cerrar la ventana', carpeta: 'Ventana «Informe.odt» (LibreOffice Writer)',
  destino: 'Ventana «Informe.odt» (LibreOffice Writer)', motivo: 'Puede tener trabajo sin guardar', origen: 'escritorio', tipo: 'escritorio', pedido_por: 'jarvis'};
const accPaso = fx('evento.ejecutor.accion.paso.json') || {tipo: 'escritorio', resumen: 'Paso 3/25: clic en «Guardar»', paso: 3, pasos_max: 25};
const accWeb = fx('evento.ejecutor.accion.web.json') || {tipo: 'web', resumen: 'Leí la página «Bandeja de entrada»'};
console.log(fx('evento.ejecutor.solicitud.web.json') ? 'con fixtures reales v1.17 (' + FX + ')' : 'AVISO: sin fixtures reales; uso copias');

// ---------- control.js ----------
{
  const st = nuevoControl(), t0 = 1_000_000;
  assert.equal(vigente(st, t0), false);
  assert.equal(alAccion(st, {tipo: 'app', resumen: 'Abrí Spotify'}, t0), false, 'abrir una app no es «usar tu PC»');
  assert.equal(alAccion(st, {tipo: 'documento', resumen: 'Leí Informe.odt'}, t0), false, 'leer el documento tampoco');
  assert.ok(alAccion(st, accWeb, t0));
  assert.equal(st.que, 'chrome');
  assert.ok(vigente(st, t0 + VIDA_ACCION_MS - 1) && !vigente(st, t0 + VIDA_ACCION_MS + 1));
  assert.deepEqual(textoControl(st), {titulo: 'Jarvis está usando tu Chrome', detalle: accWeb.resumen, paso: ''});
  // un paso del bucle → «tu PC» con paso, y dura más
  assert.ok(alAccion(st, accPaso, t0 + 100));
  assert.equal(st.que, 'pc');
  assert.deepEqual(textoControl(st), {titulo: 'Jarvis está usando tu PC', detalle: 'clic en «Guardar»', paso: 'Paso 3/25'});
  assert.ok(vigente(st, t0 + 100 + VIDA_PASO_MS - 1));
  // dentro del bucle, una acción web sigue siendo «tu PC»
  alAccion(st, {tipo: 'web', resumen: 'Paso 4/25: clic en «Reportes»', paso: 4, pasos_max: 25}, t0 + 200);
  assert.equal(st.que, 'pc');
  // el último paso acaba pronto
  alAccion(st, {tipo: 'escritorio', resumen: 'Paso 25/25: listo', paso: 25, pasos_max: 25}, t0 + 300);
  assert.ok(vigente(st, t0 + 300 + VIDA_ULTIMO_PASO_MS - 1) && !vigente(st, t0 + 300 + VIDA_ULTIMO_PASO_MS + 1));
  // una tarjeta pendiente lo mantiene activo hasta que se resuelve
  const s2 = nuevoControl();
  assert.equal(alSolicitud(s2, {origen: 'jarvis', solicitud_id: 'x-1'}, t0), false, 'las de v1.14 no cuentan');
  assert.ok(alSolicitud(s2, solWeb, t0));
  assert.equal(s2.que, 'chrome');
  assert.match(textoControl(s2).detalle, /^Espera tu OK: Clic en el botón «Enviar»/);
  assert.ok(vigente(s2, t0 + 10 * 60_000), 'pendiente: sigue');
  assert.ok(alResuelta(s2, solWeb.solicitud_id, t0 + 1000));
  assert.ok(vigente(s2, t0 + 3500) && !vigente(s2, t0 + 1000 + VIDA_ACCION_MS + 5000));
  assert.equal(alResuelta(s2, 'x-otra', t0), false);
  alSolicitud(s2, solEsc, t0);
  assert.equal(s2.que, 'pc');
  parar(s2);
  assert.equal(vigente(s2, t0), false);
  // abrir Chrome con un perfil: corto
  const s3 = nuevoControl();
  alAccion(s3, {tipo: 'chrome', resumen: 'Abrí Chrome con tu perfil aybarsac.com'}, t0);
  assert.ok(vigente(s3, t0 + VIDA_CHROME_MS - 1) && !vigente(s3, t0 + VIDA_CHROME_MS + 1) && s3.que === 'chrome');
}

// ---------- encender.js ----------
{
  const b = {conectado: false, apagado: false, encendiendoDesde: 0, error: '', ahora: 100_000};
  assert.equal(fase({...b, conectado: true, apagado: true}), 'oculto');
  assert.equal(fase(b), 'reconectando', 'los primeros reintentos: el aviso pequeño');
  assert.equal(fase({...b, apagado: true}), 'apagado');
  assert.equal(fase({...b, apagado: true, encendiendoDesde: 90_000}), 'encendiendo');
  assert.equal(fase({...b, apagado: true, encendiendoDesde: 100_000 - ENCENDER_PLAZO_MS - 1}), 'tarda');
  assert.equal(fase({...b, apagado: true, error: 'x'}), 'error');
  assert.deepEqual(textoEncendiendo(4200), {t: 'Encendiendo… 4 s', pista: 'Arrancando el servicio de Jarvis.'});
  assert.match(textoEncendiendo(25_000).pista, /hasta un minuto/);
  assert.match(errorEncender('no_encontrado: no encuentro el lanzador /x/jarvis-app'), /No encuentro el lanzador de Jarvis \(no encuentro el lanzador \/x\/jarvis-app\)/);
  assert.equal(errorEncender('ocupado: ya lo estoy encendiendo'), 'Ya lo estoy encendiendo: espera unos segundos.');
  assert.equal(errorEncender('interno: no pude lanzar x: permiso'), 'No pude lanzarlo: no pude lanzar x: permiso');
}

// ---------- orbe.js ----------
{
  assert.equal(estadoOrbe({estado: 'hablando', conectado: false}), 'apagado');
  for (const [e, v] of [['inactivo', 'reposo'], ['escuchando', 'escuchando'], ['pensando', 'pensando'], ['hablando', 'hablando'], ['error', 'error'],
    ['urgente', 'error'], ['pausado', 'pausado'], ['raro', 'reposo']]) assert.equal(estadoOrbe({estado: e, conectado: true}), v, e);
  assert.deepEqual(COLORES.error, [232, 184, 74], 'error en ámbar');
  assert.deepEqual(insignias({}), []);
  const ins = insignias({pendientes: 12, procesos: 1, manos: true, control: true});
  assert.deepEqual(ins.map((x) => [x.k, x.n]), [['conf', '9+'], ['proc', '1'], ['manos', ''], ['pc', '']]);
  assert.equal(ins[1].t, '1 proceso corriendo');
  assert.equal(insignias({pendientes: 2}).at(0).t, '2 aprobaciones pendientes');
  assert.equal(nivelDeDbfs(-60), 0); assert.equal(nivelDeDbfs(-10), 1); assert.equal(nivelDeDbfs(-35), 0.5); assert.equal(nivelDeDbfs('x'), 0);
  assert.equal(radioOnda(50, [], 3, 96), 50);
  const r = radioOnda(50, [0, 1, 1, 1], 50, 96, 0);
  assert.ok(r > 50 && r <= 50 * 1.32, String(r));
  assert.equal(fraseCorta('  **Hola**,   soy `Jarvis`  '), 'Hola, soy Jarvis');
  assert.equal(fraseCorta('x'.repeat(200)).length, 140);
  assert.ok(fraseCorta('x'.repeat(200)).endsWith('…'));
  // fotogramas: vivo 30, atenuado respira a 10, quieto con reducir animaciones o apagado, nada si no se ve
  assert.equal(fpsOrbe({vis: 'reposo', rm: false, atenuada: false, visible: true, mini: true}), 30);
  assert.equal(fpsOrbe({vis: 'reposo', rm: false, atenuada: true, visible: true, mini: true}), 10);
  assert.equal(fpsOrbe({vis: 'hablando', rm: false, atenuada: true, visible: true, mini: true}), 20);
  assert.equal(fpsOrbe({vis: 'pensando', rm: true, atenuada: false, visible: true, mini: true}), 0, 'reducir animaciones: sin bucle');
  assert.equal(fpsOrbe({vis: 'apagado', rm: false, atenuada: false, visible: true, mini: true}), 0);
  assert.equal(fpsOrbe({vis: 'reposo', rm: false, atenuada: false, visible: false, mini: true}), 0);
  assert.equal(fpsOrbe({vis: 'reposo', rm: false, atenuada: false, visible: true, mini: false}), 0);
  // dibujar no revienta en ningún estado (contexto 2D de mentira que cuenta llamadas)
  const llamadas = {};
  const metodo = (k) => (k === 'createRadialGradient' ? () => ({addColorStop() {}}) : () => { llamadas[k] = (llamadas[k] || 0) + 1; });
  const ctx = new Proxy({}, {get: (o, k) => (k in o ? o[k] : metodo(k)), set: (o, k, v) => { o[k] = v; return true; }});
  for (const vis of Object.keys(COLORES)) for (const rm of [false, true]) dibujarOrbe(ctx, 240, {vis, t: 3.2, nivel: vis === 'escuchando' ? 0.7 : null, rms: [0.2, 0.5, 0.8], control: true, rm});
  assert.ok(llamadas.arc > 50 && llamadas.stroke > 20, JSON.stringify(llamadas));
}

// ---------- ejecutor.js (v1.17) ----------
{
  assert.ok(esAccionPc(solWeb) && esAccionPc(solEsc) && !esAccionPc({origen: 'hermes'}));
  assert.equal(iconoAccion(solWeb.comando, 'web'), 'enviar');
  assert.equal(iconoAccion('Enviar el formulario en aybarsac.com', 'web'), 'enviar');
  assert.equal(iconoAccion(solEsc.comando, 'escritorio'), 'cerrar');
  assert.equal(iconoAccion('Cerrar la ventana de LibreOffice con cambios', 'escritorio'), 'cerrar');
  assert.equal(iconoAccion('Pagar el pedido', 'web'), 'pagar');
  assert.equal(iconoAccion('Eliminar el correo', 'web'), 'borrar');
  assert.equal(iconoAccion('Descargar factura.pdf', 'web'), 'descargar');
  assert.equal(iconoAccion('Aceptar las cookies', 'web'), 'aceptar');
  assert.equal(iconoAccion('Clic en «Siguiente»', 'web'), 'clic');
  assert.equal(iconoAccion('Pulsar Supr', 'escritorio'), 'borrar');
  assert.deepEqual(tituloTarjeta(solWeb), {k: 'WEB · NECESITA TU OK', t: 'Jarvis quiere actuar en una web'});
  assert.deepEqual(tituloTarjeta(solEsc), {k: 'ESCRITORIO · NECESITA TU OK', t: 'Jarvis quiere actuar en tu escritorio'});
  assert.equal(tituloTarjeta({origen: 'hermes'}).t, 'Jarvis quiere ejecutar');
  assert.deepEqual(quienPidePc({...solWeb, especialista: undefined}, null), {texto: 'Jarvis', sub: 'su agente', color: null, icono: '', esp: false});
  assert.equal(quienPidePc(solWeb, (id) => ({nombre: 'Secretario', color: '#abc'})).texto, 'Secretario');
  assert.equal(quienPidePc(solEsc, null).sub, '');
  assert.equal(motivoPc(solWeb), solWeb.motivo);
  assert.match(motivoPc({origen: 'web', motivo: ''}), /no se puede deshacer/);
  assert.match(motivoPc({origen: 'escritorio'}), /escritorio/);
  for (const t of ['web', 'chrome', 'escritorio', 'documento']) assert.ok(TITULO_ACCION[t], t);
  assert.equal(textoAccion({tipo: 'chrome', resumen: 'Abrí Chrome con tu perfil aybarsac.com'}).resumen, 'Abrí Chrome con tu perfil aybarsac.com');
  const prev = {paso: 3, max: 25, t: 1000};
  assert.ok(continuaPasos(prev, {paso: 4, pasos_max: 25}, 2000));
  assert.ok(!continuaPasos(prev, {paso: 1, pasos_max: 25}, 2000), 'un bucle nuevo empieza otra línea');
  assert.ok(!continuaPasos(prev, {paso: 4, pasos_max: 10}, 2000));
  assert.ok(!continuaPasos(prev, {paso: 4, pasos_max: 25}, 1000 + 180001));
  assert.ok(!continuaPasos(null, {paso: 4}, 2000));
}

// ---------- mediosutil.js: el orbe atenuado sigue pulsable ----------
assert.deepEqual(estadoVisual({modo: 'mini', ultActividad: 0, ahora: 30000}), {atenuada: true, clicATraves: false});
assert.deepEqual(estadoVisual({modo: 'mini', ultActividad: 0, ahora: 30000, orbeFantasma: true}), {atenuada: true, clicATraves: true});

console.log('v1.17: OK (control, encender, orbe, tarjetas web/escritorio, pasos agrupados)');
