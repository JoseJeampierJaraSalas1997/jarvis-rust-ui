// v1.15 — Manos libres permanente (contrato app-v1 §v1.15 B): Jarvis escucha siempre y solo atiende la voz de Jeampier cuando le habla
// a él. La app pone un botón grande «Manos libres» en la barra principal (interruptor: `conversacion.continua.set {activo}`), sigue
// `conversacion.continua.estado {activo, preferido, motivo?}` (activo = escucha ahora; preferido = lo elegido; preferido sin activo = en
// pausa, con el motivo dicho en lenguaje humano) y deja un indicador persistente y discreto «Te escucho siempre» con un anillo que
// respira. `conversacion.continua.interrupcion` (habló encima de Jarvis) hace un destello sutil «Te escucho». El primer encendido
// muestra un aviso corto. Al conectar pregunta el estado (`conversacion.continua.estado {}`).
const CLAVE_AVISO = 'jarvis.manosLibres.avisoVisto';
export const AVISO_PRIMERA_VEZ = 'Te escucharé siempre y solo responderé a tu voz cuando me hables a mí. En reuniones me pauso solo. Di «Jarvis, silencio» para apagarlo.';

/** Pausas: por qué no escucha aunque lo hayas encendido. */
export const PAUSAS = {
  reunion: 'En pausa: estás en una reunión',
  palabra: 'En pausa: grabando tu palabra «Jarvis»',
  enrolamiento: 'En pausa: grabando tu perfil de voz',
  sin_perfil: 'En pausa: primero graba tu voz en Mi voz',
  no_disponible: 'En pausa: no está disponible ahora',
};
/** ¿La preferencia está encendida? (`preferido`; si el backend no lo manda: activo, o en una pausa conocida). */
export const encendido = (st) => !!st && (typeof st.preferido === 'boolean' ? st.preferido : (st.activo || !!PAUSAS[st.motivo]));
/** Vista del modo a partir del estado del backend: {modo: 'na'|'off'|'on'|'pausa', estado, indicador, titulo}. */
export function vistaManos(st) {
  if (!st) return {modo: 'na', estado: '', indicador: '', titulo: 'Manos libres: conversación sin decir «Jarvis»'};
  if (st.activo) return {modo: 'on', estado: 'Activo', indicador: 'Te escucho siempre',
    titulo: 'Manos libres activo: Jarvis te escucha siempre y solo responde a tu voz cuando le hablas. Pulsa para apagarlo.'};
  if (encendido(st)) {
    const ind = PAUSAS[st.motivo] || 'En pausa';
    return {modo: 'pausa', estado: 'En pausa', indicador: ind,
      titulo: `Manos libres ${ind.charAt(0).toLowerCase() + ind.slice(1)}${st.motivo === 'reunion' ? '; vuelve solo al terminar' : ''}. Pulsa para apagarlo.`};
  }
  return {modo: 'off', estado: 'Apagado', indicador: '', titulo: 'Activa manos libres: habla con Jarvis sin decir «Jarvis»'};
}
/** Aviso en la conversación cuando el backend cambia el modo por su cuenta (no por el botón). */
export function avisoCambio(antes, st) {
  if (!st || !antes) return null;
  if (st.motivo === 'reunion' && antes.motivo !== 'reunion' && encendido(st)) return 'Manos libres en pausa: empezó una reunión.';
  if (antes.motivo === 'reunion' && st.activo) return 'Terminó la reunión: vuelvo a escucharte siempre.';
  if (!encendido(st) && encendido(antes) && st.motivo === 'voz') return 'Manos libres apagado: me pediste silencio.';
  return null;
}
/** Mensaje de un error de `conversacion.continua.set` (`invalido` sin perfil de voz → cómo arreglarlo). */
export function errorSet(e) {
  const s = String(e), c = s.split(':')[0].trim(), msg = s.slice(s.indexOf(':') + 1).trim();
  if (c === 'invalido' && /perfil/i.test(msg)) return 'Primero graba tu voz en Mi voz: así sé que eres tú cuando te escucho siempre.';
  if (c === 'invalido' && msg) return 'No pude activar manos libres: ' + msg + '.';
  return null;
}
function leerVisto() { try { return localStorage.getItem(CLAVE_AVISO) === '1'; } catch { return false; } }
function marcarVisto() { try { localStorage.setItem(CLAVE_AVISO, '1'); } catch {} }

export function iniciarManos({cmd, errorLegible, aviso, log, prueba}) {
  const $ = (id) => document.getElementById(id);
  const btn = $('manos'), ind = $('mlind'), pop = $('ml-aviso');
  let st = null, conectado = false, enviando = false, soportado = null, visto = leerVisto(), focoAntes = null;

  function pintar() {
    const v = vistaManos(st);
    btn.dataset.e = v.modo;
    btn.hidden = soportado === false;
    btn.setAttribute('aria-checked', String(encendido(st)));
    btn.setAttribute('aria-disabled', String(!conectado || enviando));
    btn.title = v.titulo;
    btn.querySelector('.ml-est').textContent = v.estado;
    btn.querySelector('.ml-est').hidden = !v.estado;
    ind.hidden = !(conectado && (v.modo === 'on' || v.modo === 'pausa'));
    ind.dataset.e = v.modo;
    ind.querySelector('.ml-t').textContent = v.indicador;
    document.body.classList.toggle('manos-libres', v.modo === 'on');
  }
  function poner(nuevo, origen) {
    const antes = st;
    st = {activo: !!nuevo.activo, ...(typeof nuevo.preferido === 'boolean' ? {preferido: nuevo.preferido} : {}), ...(nuevo.motivo ? {motivo: nuevo.motivo} : {})};
    soportado = true;
    if (origen === 'evento') { const t = avisoCambio(antes, st); if (t) aviso(t, 'info'); }
    log && log(`manos libres ${origen}: activo=${st.activo}${'preferido' in st ? ' preferido=' + st.preferido : ''}${st.motivo ? ' motivo=' + st.motivo : ''} → ${vistaManos(st).modo}`);
    pintar();
  }
  async function consultar() {
    try { poner(await cmd('conversacion.continua.estado'), 'estado'); }
    catch (e) {
      const c = String(e).split(':')[0].trim();
      // sin el comando: el botón queda visible («apagado») hasta saber si el backend tiene el modo (evento o primer clic)
      if (c === 'desconocido') { if (!st) st = {activo: false}; soportado = null; }
      log && log(`conversacion.continua.estado error ${c}`);
      pintar();
    }
  }
  async function alternar() {
    if (!conectado || enviando) return;
    const quiere = !encendido(st);
    enviando = true; pintar();
    try {
      const r = await cmd('conversacion.continua.set', {activo: quiere});
      poner(r, 'set');
      if (encendido(st) && !visto) mostrarAviso();
    } catch (e) {
      const c = String(e).split(':')[0].trim();
      if (c === 'desconocido') { soportado = false; aviso('Esta versión de Jarvis aún no tiene el modo manos libres.', 'info'); }
      else aviso(errorSet(e) || 'No pude cambiar manos libres: ' + errorLegible(e));
      log && log(`conversacion.continua.set error ${c}`);
    } finally { enviando = false; pintar(); }
  }
  function mostrarAviso() {
    focoAntes = document.activeElement;
    pop.hidden = false;
    const r = btn.getBoundingClientRect();
    pop.style.left = Math.max(12, Math.min(innerWidth - pop.offsetWidth - 12, r.left + r.width / 2 - pop.offsetWidth / 2)) + 'px';
    pop.style.top = (r.bottom + 10) + 'px';
    $('ml-ok').focus();
    log && log('manos libres: aviso del primer encendido');
  }
  function cerrarAviso(apagar) {
    if (pop.hidden) return false;
    pop.hidden = true; visto = true; marcarVisto();
    (focoAntes && document.contains(focoAntes) ? focoAntes : btn).focus();
    if (apagar && encendido(st)) alternar();
    return true;
  }
  // interrupción: destello sutil «Te escucho» en el indicador (sin mover nada ni anunciarlo dos veces)
  let tDest = 0;
  function destello(turno) {
    log && log(`manos libres: interrupción del turno ${turno || '-'}`);
    if (ind.hidden) return;
    const t = ind.querySelector('.ml-t');
    ind.classList.remove('destello'); void ind.offsetWidth; ind.classList.add('destello');
    t.textContent = 'Te escucho';
    clearTimeout(tDest);
    tDest = setTimeout(() => { ind.classList.remove('destello'); pintar(); }, 1600);
  }
  btn.addEventListener('click', alternar);
  $('ml-ok').addEventListener('click', () => cerrarAviso(false));
  $('ml-apagar').addEventListener('click', () => cerrarAviso(true));
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cerrarAviso(false); }
    else if (e.key === 'Tab') {   // el foco no sale del aviso
      const f = [...pop.querySelectorAll('button')], i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1).focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  });

  function pruebaAccion(accion, arg) {
    switch (accion) {
      case 'clic': if (enviando || !conectado) return -1; btn.click(); return 600;
      case 'estado': return vistaManos(st).modo === arg ? 200 : -1;   // espera: na | off | on | pausa
      case 'aviso': return pop.hidden === (arg === '0') ? 200 : -1;     // espera a que el aviso esté (1) o no (0)
      case 'ok': $('ml-ok').click(); return 300;
      case 'interrupcion': destello('t-prueba'); return 300;
      case 'olvidar': try { localStorage.removeItem(CLAVE_AVISO); } catch {} visto = false; return 100;
      default: return 0;
    }
  }
  pintar();
  return {
    conexion(c) { conectado = c; if (c) consultar(); else pop.hidden = true; pintar(); },
    evento(nombre, d) {
      if (nombre === 'conversacion.continua.estado') poner(d, 'evento');
      else if (nombre === 'conversacion.continua.interrupcion') destello(d.turno_id);
    },
    avisoAbierto: () => !pop.hidden,
    cerrarAviso,
    estado: () => st,
    prueba: pruebaAccion,
  };
}
