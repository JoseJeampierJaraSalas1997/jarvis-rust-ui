// v1.9 — Controlador común de las tarjetas «confirmar / cancelar» (cambio de ajuste del sistema y estudio de carpetas;
// v1.10 borrado de flujos; v1.14 comandos peligrosos del ejecutor).
// Mismo patrón anti-clic accidental que la delegación (deleg.js) y la eliminación (archivos.js):
// · «Confirmar» solo responde a un clic real (o Enter/Espacio con el foco puesto en él): los clics sintéticos
//   (`isTrusted:false`) se ignoran; se arma ARMADO_MS después de aparecer y nunca recibe el foco automáticamente.
// · Cuenta atrás hasta `caduca_ts` (ámbar el último minuto); caducada o `invalido` → deshabilitada, «no se hizo nada».
// · `ocupado` u otros errores → aviso legible y sigue pendiente.
// La tarjeta trae su propio DOM con: .dc-reloj (svg + span), .so-si (svg + span), .so-no, .dc-sello, .dc-acc y .dc-msg.
import {mmss} from './deleg.js';

export const ARMADO_MS = 1200;
const AVISO_CADUCA_S = 60;

export function iniciarSolicitudes({cmd, errorLegible, log}) {
  const todas = new Set();
  let conectado = false;

  /** sol: {solicitud_id, nonce, caduca_ts}; nombre: comando que responde; textos: {si, enviando, sellos:{confirmada, rechazada, caducada, invalida}};
   *  alResp(c, r): resp de la aprobación; alPintar(c): extras.
   *  v1.10: extra(c) → campos que se añaden a la aprobación (p. ej. las carpetas elegidas del estudio);
   *  bloqueado(c) → true mientras no se pueda confirmar (p. ej. ninguna carpeta marcada).
   *  v1.14: campo → nombre del booleano de la respuesta (`aprobar` en ejecutor.responder; por defecto `aprobado`); armadoMs → espera
   *  antes de poder confirmar (más larga para un comando peligroso). */
  function nueva({sol, el, nombre, textos, alResp, alPintar, extra, bloqueado, campo = 'aprobado', armadoMs = ARMADO_MS}) {
    const c = {sol, el, id: sol.solicitud_id, nombre, textos, alResp, alPintar, extra, bloqueado, campo, estado: 'pendiente', armado: performance.now() + armadoMs, msg: '', msgTipo: ''};
    el.querySelector('.so-si').addEventListener('click', (e) => { if (!e.isTrusted) return; confirmar(c); });
    el.querySelector('.so-no').addEventListener('click', (e) => { if (!e.isTrusted) return; rechazar(c); });
    todas.add(c);
    pintar(c);
    setTimeout(() => pintar(c), armadoMs + 30);
    return c;
  }
  const restante = (c) => c.sol.caduca_ts - Date.now() / 1000;
  function pintar(c) {
    const el = c.el, q = (x) => el.querySelector(x), pend = c.estado === 'pendiente';
    el.dataset.e = c.estado;
    const r = restante(c), reloj = q('.dc-reloj');
    reloj.hidden = !pend && c.estado !== 'enviando';
    reloj.lastChild.textContent = r > 0 ? `caduca en ${mmss(r)}` : 'caducada';
    reloj.classList.toggle('urg', r <= AVISO_CADUCA_S);
    reloj.title = 'La solicitud caduca a las ' + new Date(c.sol.caduca_ts * 1000).toLocaleTimeString('es', {hour: '2-digit', minute: '2-digit'});
    const si = q('.so-si');
    si.disabled = !pend || !conectado || performance.now() < c.armado || !!(c.bloqueado && c.bloqueado(c));
    si.lastChild.textContent = c.estado === 'enviando' ? c.textos.enviando : c.textos.si;
    q('.so-no').disabled = !pend || !conectado;
    const sello = q('.dc-sello'), se = c.textos.sellos[c.estado];
    sello.hidden = !se;
    if (se) { sello.dataset.t = se[1]; sello.textContent = typeof se[0] === 'function' ? se[0](c) : se[0]; }
    q('.dc-acc').hidden = !!se;
    const msg = q('.dc-msg');
    msg.textContent = c.msg || (!conectado && pend ? 'Sin conexión con Jarvis.' : '');
    msg.dataset.t = c.msg ? c.msgTipo : 'info';
    c.alPintar && c.alPintar(c);
  }
  function caducar(c) {
    if (c.estado !== 'pendiente') return;
    c.estado = 'caducada'; c.msg = '';
    pintar(c);
    log && log(`${c.nombre} ${c.id} caducada`);
  }
  function fallo(c, e) {
    const cod = String(e).split(':')[0].trim();
    // v1.14: el ejecutor responde `expirado` a una solicitud caducada
    if (cod === 'expirado') { c.estado = 'caducada'; c.msg = ''; }
    else if (cod === 'invalido') { c.estado = restante(c) <= 0 ? 'caducada' : 'invalida'; c.msg = ''; }
    else { c.estado = 'pendiente'; c.msg = errorLegible(e); c.msgTipo = 'err'; }
    return cod;
  }
  async function confirmar(c) {
    if (c.estado !== 'pendiente' || !conectado || performance.now() < c.armado || (c.bloqueado && c.bloqueado(c))) return false;
    if (restante(c) <= 0) { caducar(c); return false; }
    c.estado = 'enviando'; c.msg = ''; pintar(c);
    try {
      const r = await cmd(c.nombre, {solicitud_id: c.sol.solicitud_id, nonce: c.sol.nonce, [c.campo]: true, ...(c.extra ? c.extra(c) : {})});
      if (c.estado === 'enviando') c.estado = 'confirmada';
      c.alResp && c.alResp(c, r || {});
      pintar(c);
      log && log(`${c.nombre} ${c.id} aprobado`);
      return true;
    } catch (e) {
      const cod = fallo(c, e);
      pintar(c);
      log && log(`${c.nombre} ${c.id} error ${cod}`);
      return false;
    }
  }
  async function rechazar(c) {
    if (c.estado !== 'pendiente' || !conectado) return;
    c.estado = 'enviando'; pintar(c);
    try { await cmd(c.nombre, {solicitud_id: c.sol.solicitud_id, nonce: c.sol.nonce, [c.campo]: false}); c.estado = 'rechazada'; }
    catch (e) { fallo(c, e); }
    pintar(c);
    log && log(`${c.nombre} ${c.id} cancelado → ${c.estado}`);
  }
  setInterval(() => {
    for (const c of todas) {
      if (c.estado !== 'pendiente') continue;
      if (restante(c) <= 0) caducar(c); else pintar(c);
    }
  }, 1000);
  return {
    nueva, pintar, confirmar, rechazar, restante,
    conexion(v) { conectado = v; for (const c of todas) pintar(c); },
  };
}
