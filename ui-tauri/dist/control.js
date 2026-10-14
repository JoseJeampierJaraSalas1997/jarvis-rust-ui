// v1.17 — «Jarvis está usando tu PC / tu Chrome» (contrato app-v1 §v1.17, «Protocolo v1.17»).
// El backend no publica cuándo empieza o acaba el bucle de «usar la computadora» (`pc.usar`) ni una orden web suelta: lo que llega son
// las `ejecutor.accion` de tipo web | chrome | escritorio (en el bucle, con `paso`/`pasos_max`) y las tarjetas de OK con
// `origen: web|escritorio`. Con eso se deduce si Jarvis está actuando:
//  · un paso del bucle lo mantiene activo 45 s (gemma4 con visión tarda varios segundos por paso); el último paso (paso = pasos_max), 4 s;
//  · una acción web o de escritorio suelta, 12 s; abrir Chrome con un perfil, 8 s;
//  · mientras haya una tarjeta web/escritorio pendiente sigue activo (el bucle espera el OK);
//  · «Parar» → `pc.cancelar {}` → `{cancelado}`: corta el bucle y el backend retira las tarjetas pendientes (atencion.resuelta).
// La misma lógica (pura) la usa la pantalla flotante (holo.js). `node tests/v117.test.mjs` prueba las funciones puras.

export const VIDA_PASO_MS = 45000, VIDA_ULTIMO_PASO_MS = 4000, VIDA_ACCION_MS = 12000, VIDA_CHROME_MS = 8000;
export const TIPOS_CONTROL = ['web', 'chrome', 'escritorio'];

export function nuevoControl() { return {que: null, texto: '', paso: null, pasosMax: null, hasta: 0, pendientes: new Map(), bucle: false}; }

/** `ejecutor.accion` → el control se activa o se prolonga (devuelve true si cambió algo visible). */
export function alAccion(st, d, ahora) {
  if (!d || !TIPOS_CONTROL.includes(d.tipo)) return false;
  const paso = Number.isInteger(d.paso) && d.paso > 0 ? d.paso : null;
  const max = Number.isInteger(d.pasos_max) && d.pasos_max >= (paso || 1) ? d.pasos_max : null;
  if (paso) st.bucle = true;
  // el bucle de «usar la computadora» siempre es «tu PC» (aunque un paso sea en Chrome); fuera del bucle, según el tipo
  st.que = st.bucle || d.tipo === 'escritorio' ? 'pc' : 'chrome';
  st.texto = String(d.resumen || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  st.paso = paso; st.pasosMax = max;
  const vida = paso ? (max && paso >= max ? VIDA_ULTIMO_PASO_MS : VIDA_PASO_MS) : d.tipo === 'chrome' ? VIDA_CHROME_MS : VIDA_ACCION_MS;
  st.hasta = Math.max(paso ? 0 : st.hasta, ahora + vida);
  if (paso && max && paso >= max) st.bucle = false;
  return true;
}
/** `ejecutor.solicitud` web/escritorio: mientras espera el OK, Jarvis sigue «usando» (la tarjeta la pinta ejecutor.js). */
export function alSolicitud(st, d, ahora) {
  if (!d || (d.origen !== 'web' && d.origen !== 'escritorio')) return false;
  st.pendientes.set(d.solicitud_id, d.origen);
  // el escritorio (o el bucle) es «tu PC»; una tarjeta web sola, «tu Chrome» (sin rebajar un «tu PC» que ya estaba)
  if (d.origen === 'escritorio' || st.bucle) st.que = 'pc';
  else if (!st.que || !vigente(st, ahora)) st.que = 'chrome';
  st.texto = `Espera tu OK: ${String(d.comando || '').replace(/\s+/g, ' ').trim().slice(0, 160)}`;
  st.hasta = Math.max(st.hasta, ahora + VIDA_ACCION_MS);
  return true;
}
/** `atencion.resuelta {ref_id}`. */
export function alResuelta(st, ref, ahora) {
  if (!st.pendientes.delete(ref)) return false;
  st.hasta = Math.max(st.hasta, ahora + 3000);
  return true;
}
/** «Parar» (o `cancelado`): todo fuera. */
export function parar(st) { st.que = null; st.texto = ''; st.paso = st.pasosMax = null; st.hasta = 0; st.pendientes.clear(); st.bucle = false; }
export function vigente(st, ahora) { return !!st.que && (ahora < st.hasta || st.pendientes.size > 0); }
/** Lo que se lee: título, detalle y «Paso 3/25». */
export function textoControl(st) {
  const titulo = st.que === 'chrome' ? 'Jarvis está usando tu Chrome' : 'Jarvis está usando tu PC';
  const paso = st.paso ? (st.pasosMax ? `Paso ${st.paso}/${st.pasosMax}` : `Paso ${st.paso}`) : '';
  // «Paso 3/25: clic en «Guardar»» → el detalle sin el prefijo (el paso va aparte)
  const detalle = st.texto.replace(/^Paso\s+\d+(\/\d+)?:\s*/i, '');
  return {titulo, detalle, paso};
}

const ICO = {
  pc: '<rect x="1.8" y="2.5" width="12.4" height="8.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 13.8h5M8 11v2.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M7 5l3.6 2-1.6.4.9 1.8-.8.4-.9-1.8L7 9z" fill="currentColor"/>',
  chrome: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2.3" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 5.7h5.6M6 9.2L3.3 4.4M10 9.2l-2.8 4.8" stroke="currentColor" stroke-width="1.2"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/>',
};
export const icoControl = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICO[k] || ICO.pc}</svg>`;

/** Indicador de la ventana principal (#usando). */
export function iniciarControl({cmd, errorLegible, log, prueba, alCambiar}) {
  const el = document.getElementById('usando');
  const st = nuevoControl();
  let t = 0, parando = false, conectado = false, msg = '', tMsg = 0, nParar = 0;
  const q = (s) => el.querySelector(s);

  function pintar() {
    clearTimeout(t);
    const ahora = Date.now(), v = vigente(st, ahora) && conectado;
    el.hidden = !v && !msg;
    el.dataset.que = st.que || 'pc';
    el.dataset.e = msg ? 'msg' : parando ? 'parando' : 'activo';
    if (!el.hidden) {
      const x = textoControl(st);
      q('.us-ico').innerHTML = icoControl(st.que === 'chrome' ? 'chrome' : 'pc');
      q('.us-t').textContent = msg || x.titulo;
      q('.us-d').textContent = msg ? '' : x.detalle;
      q('.us-d').hidden = !!msg || !x.detalle;
      q('.us-p').textContent = msg ? '' : x.paso;
      q('.us-p').hidden = !!msg || !x.paso;
      const b = q('.us-parar');
      b.hidden = !!msg;
      b.disabled = parando || !conectado;
      b.lastChild.textContent = parando ? 'Parando…' : 'Parar';
    }
    // se vuelve a mirar cuando caduca (sin cronómetros si no hay nada)
    if (v) t = setTimeout(pintar, Math.max(250, Math.min(st.hasta - ahora + 50, 5000)));
    alCambiar?.(v ? {...textoControl(st), que: st.que} : null);
  }
  function aviso(texto, ms = 2600) { msg = texto; clearTimeout(tMsg); tMsg = setTimeout(() => { msg = ''; pintar(); }, ms); pintar(); }

  async function pararAhora() {
    if (parando) return;
    parando = true; nParar++; pintar();
    try {
      const r = await cmd('pc.cancelar', {});
      log && log(`pc.cancelar → cancelado=${r.cancelado}`);
      parar(st);
      aviso(r.cancelado ? 'Detenido: Jarvis dejó de usar tu PC.' : 'No había nada en marcha.');
    } catch (e) {
      const c = String(e).split(':')[0].trim();
      log && log(`pc.cancelar error ${c}`);
      if (c === 'desconocido') { parar(st); aviso('Esta versión de Jarvis no tiene «Parar»: dile «para».', 4000); }
      else aviso('No pude pararlo: ' + errorLegible(e), 4000);
    } finally { parando = false; pintar(); }
  }
  q('.us-parar').addEventListener('click', pararAhora);

  return {
    evento(n, d) {
      const ahora = Date.now();
      let cambio = false;
      if (n === 'ejecutor.accion') cambio = alAccion(st, d, ahora);
      else if (n === 'ejecutor.solicitud') cambio = alSolicitud(st, d, ahora);
      if (cambio) { msg = ''; log && log(`control ${st.que} ${textoControl(st).paso || '-'} «${st.texto.slice(0, 80)}»`); pintar(); }
    },
    resuelta(ref) { if (alResuelta(st, ref, Date.now())) pintar(); },
    conexion(c) { conectado = c; if (!c) parar(st); pintar(); },
    activo: () => vigente(st, Date.now()),
    parar: pararAhora,
    // autotest «!pc:<acción>[:arg]»: activo:1|0, que:pc|chrome, paso:n, parar, detenido
    prueba: prueba ? (accion, arg) => {
      switch (accion) {
        case 'activo': return vigente(st, Date.now()) === (arg !== '0') && !el.hidden === (arg !== '0') ? 200 : -1;
        case 'que': return st.que === arg ? 200 : -1;
        case 'paso': return st.paso >= Number(arg) ? 200 : -1;
        case 'parar': if (el.hidden) return -1; q('.us-parar').click(); return 400;
        case 'detenido': return nParar > 0 && !parando && !vigente(st, Date.now()) ? 200 : -1;
        default: return 0;
      }
    } : null,
  };
}
