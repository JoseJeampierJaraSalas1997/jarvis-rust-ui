// v1.16 B — Control de la pantalla flotante desde la app principal.
// · Botón «Pantalla» de la cabecera: la muestra u oculta. Se lo pide al backend (`holo.mostrar` / `holo.ocultar` → `{visible, modo,
//   auto, motivo}`) y aplica su respuesta; con un backend sin v1.16 (`desconocido`) lo hace igual, en local.
// · Bus: el evento `holo.estado {visible, modo, auto?, motivo?, contenido?}` («Jarvis, ponte en pantalla» / «quita la pantalla») la abre o
//   la cierra (el contenido lo pinta la propia ventana holo). `holo.auto` vive en el backend (`holo.auto.set {activo}`); aquí se refleja
//   en la preferencia local. `conversacion.continua.estado {activo}` (v1.15) + `auto` → aparece sola al responder (turno.inicio /
//   oración / medios.mostrar) salvo que la hayas cerrado durante ese turno; al apagar el modo continuo se oculta si había salido sola.
//   La aparición automática y el atenuado a los 20 s corren aquí y en holo.js (el backend no los decide).
// · «holo-accion» (atajos de la ventana holo): confirmaciones pendientes → la tarjeta en la app; un medio → la galería en grande.
import {debeAparecer} from './mediosutil.js';

export function iniciarHoloCtl({T, cmd, log, prueba, medios, atencion, encender}) {
  const btn = document.getElementById('holob');
  let visible = false, modo = 'completo', auto = true, continua = false, sola = false, cerradaEnTurno = false;
  const inv = (c, a = {}) => T.core.invoke(c, a);

  function pintar() {
    btn.setAttribute('aria-pressed', String(visible));
    btn.dataset.e = visible ? (modo === 'mini' ? 'mini' : 'on') : continua && auto ? 'auto' : 'off';
    btn.title = visible ? 'Ocultar la pantalla flotante' : continua && auto ? 'Pantalla flotante: aparecerá sola al responder (manos libres)' : 'Mostrar la pantalla flotante (siempre encima)';
  }
  // El backend es la fuente de `holo.auto`; si responde con su estado, se aplica (modo incluido).
  async function aBackend(nombre, datos = {}) {
    try { const r = await cmd(nombre, datos); if (typeof r.auto === 'boolean' && r.auto !== auto) inv('holo_auto', {auto: r.auto}).catch(() => {}); return r; }
    catch (e) { log && log(`${nombre} error ${String(e).split(':')[0]}`); return null; }
  }
  async function abrir(origen, m = null) {
    try {
      if (origen === 'usuario') { const r = await aBackend('holo.mostrar', m ? {modo: m} : {}); if (r?.modo) m = m || r.modo; }
      const e = await inv('holo_abrir', m ? {modo: m} : {});
      sola = origen === 'auto';
      log && log(`holo abrir (${origen}) modo=${e.modo}`);
    } catch (e) { log && log(`holo abrir error ${e}`); }
  }
  async function ocultar(origen) {
    try { await inv('holo_ocultar'); } catch (e) { log && log(`holo ocultar error ${e}`); }
    sola = false;
    if (origen === 'usuario') { cerradaEnTurno = true; aBackend('holo.ocultar'); }
    log && log(`holo ocultar (${origen})`);
  }
  /** Cambia `holo.auto` (backend + espejo local). */
  async function ponerAuto(a) {
    await inv('holo_auto', {auto: a}).catch(() => {});
    try { await cmd('holo.auto.set', {activo: a}); } catch (e) { log && log(`holo.auto.set error ${String(e).split(':')[0]}`); }
    log && log(`holo auto=${a}`);
  }
  btn.addEventListener('click', () => (visible ? ocultar('usuario') : abrir('usuario')));

  function evento(n, d) {
    if (n === 'holo.estado') {
      if (typeof d.auto === 'boolean' && d.auto !== auto) inv('holo_auto', {auto: d.auto}).catch(() => {});
      if (d.motivo === 'app' && d.visible === visible) return;   // eco de lo que ya hizo esta app
      if (d.visible && !visible) abrir('voz', d.modo || null);
      else if (d.visible && d.modo && d.modo !== modo) inv('holo_modo', {modo: d.modo}).catch(() => {});
      else if (!d.visible && visible) ocultar('voz');
      return;
    }
    if (n === 'holo.mostrar') { if (!visible || (d.modo && d.modo !== modo)) abrir('voz', d.modo || null); return; }
    if (n === 'holo.ocultar') { if (visible) ocultar('voz'); return; }
    if (n === 'conversacion.continua.estado') {
      const antes = continua; continua = !!d.activo;
      if (antes !== continua) log && log(`holo continua=${continua}`);
      if (!continua && sola && visible) ocultar('auto');
      pintar(); return;
    }
    if (n === 'turno.fin') { cerradaEnTurno = false; return; }
    if (debeAparecer({continua, auto, visible, cerradaEnTurno}, n)) abrir('auto');
  }

  // ---- pruebas: «!holo:<acción>[:arg]». Locales: abrir[:modo], ocultar, modo:m, visible:0|1, auto:0|1, boton. El resto se pide a la
  // ventana holo (captura:sufijo, atenuada, nitida, clic:0|1, texto:t, medios:n, proceso, conf:n, confclic, mediosclic, tecla:k,
  // envejecer, orbe) y se espera su respuesta («holo-prueba-ok»).
  const respuestas = new Map(), enviadas = new Set();
  let nid = 0;
  function remoto(accion, arg) {
    const k = `${accion}:${arg}`;
    if (respuestas.has(k)) { const ms = respuestas.get(k); respuestas.delete(k); enviadas.delete(k); return ms < 0 ? -1 : ms; }
    if (!enviadas.has(k)) {
      enviadas.add(k);
      const id = `${k}#${++nid}`;
      pendientesId.set(id, k);
      T.event.emitTo('holo', 'holo-prueba', {id, accion, arg});
    }
    return -1;
  }
  const pendientesId = new Map();
  function pasoPrueba(accion, arg) {
    switch (accion) {
      case 'abrir': abrir('usuario', arg || null); return 900;
      case 'ocultar': ocultar('usuario'); return 600;
      case 'boton': btn.click(); return 900;
      case 'modo': inv('holo_modo', {modo: arg}); return 700;
      case 'visible': if (visible !== (arg === '1')) return -1; log && log(`prueba holo visible=${visible} modo=${modo}`); return 300;
      case 'auto': ponerAuto(arg === '1'); return 400;
      case 'marca': log && log(`MARCA ${arg}`); return 2500;   // el guion de capturas hace aquí la captura del escritorio anidado
      default: return remoto(accion, arg);
    }
  }

  (async () => {
    await T.event.listen('holo-control', ({payload: e}) => {
      const antes = `${visible}/${modo}`;
      visible = !!e.visible; modo = e.modo || modo; auto = e.auto !== false;
      if (antes !== `${visible}/${modo}`) log && log(`holo estado visible=${visible} modo=${modo} auto=${auto}`);
      pintar();
    });
    await T.event.listen('holo-accion', ({payload: a}) => {
      log && log(`holo accion ${a?.accion}`);
      if (a?.accion === 'medio' && a.medio_id) medios.verMedio(String(a.medio_id));
      else if (a?.accion === 'confirmaciones' && a.ref_id) atencion({tipo: a.tipo, ref_id: a.ref_id});
      else if (a?.accion === 'encender') encender?.();   // v1.17: el orbe apagado → la tarjeta con el botón (no se pulsa sola)
    });
    await T.event.listen('holo-auto', ({payload: a}) => ponerAuto(!!a));   // botón AUTO de la ventana holo
    await T.event.listen('holo-prueba-ok', ({payload: {id, ms}}) => {
      const k = pendientesId.get(id); if (!k) return;
      pendientesId.delete(id); respuestas.set(k, ms);
    });
    try { const e = await inv('holo_estado'); visible = !!e.visible; modo = e.modo; auto = e.auto !== false; } catch { /* sin holo */ }
    pintar();
  })();

  /** Al conectar: el estado del backend (auto y, si la pidió por voz antes de abrir la app, visible). */
  async function conexion(c) {
    if (!c) return;
    try { const c2 = await cmd('conversacion.continua.estado', {}); continua = !!c2.activo; pintar(); } catch { /* backend sin v1.15 */ }
    const r = await aBackend('holo.estado');
    if (r?.visible && !visible) abrir('voz', r.modo);
  }
  return {evento, conexion, abierta: () => visible, prueba: prueba ? pasoPrueba : null};
}
