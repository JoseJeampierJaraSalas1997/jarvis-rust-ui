// Panel «Mi voz» (contrato app-v1 §v1.1): estado del perfil de voz, interruptor «Solo responder a mi voz»,
// borrar el perfil y grabación guiada de 5 frases (enrolamiento.* + escucha.ptt). No toca audio: el backend graba.
const $ = (id) => document.getElementById(id);
const num = (x, d = 2) => Number(x).toLocaleString('es', {minimumFractionDigits: d, maximumFractionDigits: d});
const pct = (x) => Math.round(Math.max(0, Math.min(1, Number(x) || 0)) * 100) + ' %';
const REPITE = {
  sin_voz: ['no se oyó voz', 'Acércate al micrófono y habla con tu volumen normal.'],
  muy_corta: ['muy corta', 'Lee la frase completa antes de volver a pulsar.'],
  inconsistente: ['no parece la misma voz', 'Léela tú, con tu tono habitual y sin ruido de fondo.'],
};
const T_RESULTADO_MS = 10000;   // si el backend no manda enrolamiento.frase, no dejar el botón colgado

/**
 * opts: { cmd(nombre, datos) → Promise, errorLegible(e), ocupado() (hay un turno en curso), alCambiar() (la app recalcula sus controles) }
 */
export function iniciarVoz(opts) {
  const {cmd, alCambiar} = opts;
  // `invalido` de perfil.* no es el error de texto de la app: muestra el mensaje del backend
  const errorLegible = (e) => {
    const s = String(e), i = s.indexOf(':'), cod = i < 0 ? s : s.slice(0, i).trim();
    return cod === 'invalido' ? `Jarvis no aceptó la acción${i < 0 ? '' : ': ' + s.slice(i + 1).trim()}` : opts.errorLegible(e);
  };
  let conectado = false, abierto = false, vista = 'perfil';
  // perfil: null = sin consultar; {no_soportado} si el backend no conoce perfil.estado
  let perfil = null, cargando = false, ocupadoCmd = false;
  // enrolamiento en curso: {sesion, total, frases[], indice, fase: 'listo'|'grabando'|'analizando', hechas:Set}
  let enr = null, tGrab = 0, iGrab = 0, tRes = 0, ultimoFoco = null;

  const btn = $('voz'), dlg = $('pvoz'), velo = $('velo');

  // ---------- indicador de la cabecera ----------
  function indicador() {
    let e = 'sin', txt = 'Sin perfil', larga = 'sin perfil de voz';
    if (!conectado || !perfil) { e = 'na'; txt = '—'; larga = 'estado desconocido'; }
    else if (perfil.no_soportado || !perfil.modelo_ok) { e = 'na'; txt = 'No disponible'; larga = 'reconocimiento de voz no disponible'; }
    else if (perfil.existe && perfil.activo) { e = 'on'; txt = 'Activa'; larga = 'verificación de voz activa'; }
    else if (perfil.existe) { e = 'off'; txt = 'Desactivada'; larga = 'verificación de voz desactivada'; }
    if (enr) { e = 'rec'; txt = 'Grabando perfil'; larga = 'grabando tu perfil de voz'; }
    btn.dataset.e = e;
    btn.querySelector('.vest').textContent = txt;
    btn.setAttribute('aria-label', `Mi voz: ${larga}`);
    btn.title = `Mi voz: ${larga}`;
  }

  // ---------- vista perfil ----------
  function pintarPerfil() {
    const tit = $('vp-tit'), sub = $('vp-sub'), sw = $('vp-sw');
    const p = perfil;
    const usable = conectado && p && !p.no_soportado && p.modelo_ok;
    $('vp-est').dataset.e = btn.dataset.e;
    if (!conectado) { tit.textContent = 'Jarvis no está en ejecución'; sub.textContent = 'Abre Jarvis para gestionar tu perfil de voz.'; }
    else if (!p) { tit.textContent = cargando ? 'Consultando tu perfil…' : 'Estado del perfil desconocido'; sub.textContent = ''; }
    else if (p.no_soportado) { tit.textContent = 'Reconocimiento de voz no disponible'; sub.textContent = 'Esta versión de Jarvis no admite el perfil de voz.'; }
    else if (!p.modelo_ok) {
      tit.textContent = 'Reconocimiento de voz no disponible';
      sub.textContent = 'Falta el modelo de voz en esta PC, así que Jarvis responde a cualquier voz.' + (p.existe ? ' Tu perfil sigue guardado.' : '');
    } else if (!p.existe) { tit.textContent = 'Sin perfil de voz'; sub.textContent = 'Graba 5 frases cortas para que Jarvis reconozca tu voz. Tarda menos de un minuto.'; }
    else {
      tit.textContent = p.activo ? 'Verificación activa' : 'Verificación desactivada';
      sub.textContent = `Perfil guardado con ${p.frases} frases` + (p.umbral != null ? ` · umbral ${num(p.umbral)}` : '') + '. '
        + (p.activo ? 'Solo atiendo los turnos de voz que reconozco como tuyos.' : 'Ahora respondo a cualquier voz.');
    }
    const on = !!(usable && p.existe && p.activo);   // sin modelo la verificación no actúa aunque esté guardada como activa
    sw.setAttribute('aria-checked', String(on));
    sw.disabled = !usable || !p.existe || ocupadoCmd;
    $('vp-sw-d').textContent = p && p.existe ? 'Los mensajes escritos nunca se verifican.' : 'Disponible cuando grabes tu voz.';
    const g = $('vp-grabar');
    g.disabled = !usable || ocupadoCmd || opts.ocupado();
    g.querySelector('span').textContent = p && p.existe ? 'Volver a grabar mi voz' : 'Grabar mi voz';
    g.title = opts.ocupado() ? 'Espera a que Jarvis termine el turno en curso' : '';
    $('vp-borrar').hidden = !(conectado && p && p.existe) || !$('vp-conf').hidden;
    $('vp-borrar').disabled = ocupadoCmd;
  }
  function msgPerfil(t, clase = '') { const m = $('vp-msg'); m.className = 'vmsg ' + clase; m.textContent = t; }

  async function refrescar() {
    if (!conectado) { perfil = null; pintar(); return; }
    cargando = true; pintar();
    try { perfil = await cmd('perfil.estado'); }
    catch (e) {
      const cod = String(e).split(':')[0].trim();
      perfil = cod === 'desconocido' ? {no_soportado: true} : null;
      if (!perfil) msgPerfil(errorLegible(e), 'err');
    } finally { cargando = false; pintar(); }
  }

  async function activar(valor) {
    if (!perfil || !perfil.existe || ocupadoCmd) return;
    ocupadoCmd = true; pintar();
    try {
      const r = await cmd('perfil.activar', {activo: !!valor});
      perfil = {...perfil, activo: !!r.activo};
      msgPerfil(r.activo ? 'Listo: solo responderé a tu voz.' : 'Listo: responderé a cualquier voz.', 'ok');
    } catch (e) { msgPerfil(errorLegible(e), 'err'); }
    finally { ocupadoCmd = false; pintar(); }
  }

  function pedirBorrar() { $('vp-conf').hidden = false; $('vp-borrar').hidden = true; $('vp-no').focus(); }
  function noBorrar() { $('vp-conf').hidden = true; pintar(); $('vp-borrar').focus(); }
  async function borrar() {
    ocupadoCmd = true; $('vp-conf').hidden = true; pintar();
    try {
      const r = await cmd('perfil.borrar');
      msgPerfil(r.borrado ? 'Perfil borrado. Jarvis vuelve a responder a cualquier voz.' : 'No había ningún perfil guardado.', 'ok');
    } catch (e) { msgPerfil(errorLegible(e), 'err'); }
    finally { ocupadoCmd = false; await refrescar(); $('vp-grabar').focus(); }
  }

  // ---------- grabación guiada ----------
  async function iniciarEnrolamiento() {
    if (enr || ocupadoCmd || !perfil || perfil.no_soportado || !perfil.modelo_ok) return;
    ocupadoCmd = true; msgPerfil(''); pintar();
    try {
      const r = await cmd('enrolamiento.iniciar');
      const total = Number(r.total) || 5;
      enr = {sesion: r.sesion_id, total, frases: Array.isArray(r.frases) ? r.frases : [], indice: 1, fase: 'listo', hechas: new Set(), ult: null};
      vista = 'enrol'; $('ve-res').textContent = ''; $('ve-res').className = 'vres';
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      msgPerfil(cod === 'invalido' ? 'El reconocimiento de voz no está disponible en esta PC.' : errorLegible(e), 'err');
    } finally { ocupadoCmd = false; pintar(); alCambiar(); if (enr) $('ve-mic').focus(); }
  }

  function pintarEnrol() {
    if (!enr) return;
    const i = Math.min(enr.indice, enr.total);
    $('ve-n').textContent = `Frase ${i} de ${enr.total}`;
    const prog = $('ve-prog');
    prog.setAttribute('aria-valuenow', String(enr.hechas.size));
    prog.setAttribute('aria-valuemax', String(enr.total));
    prog.setAttribute('aria-valuetext', `${enr.hechas.size} de ${enr.total} frases aceptadas`);
    const barra = prog;
    if (barra.children.length !== enr.total) barra.innerHTML = '<i></i>'.repeat(enr.total);
    [...barra.children].forEach((el, k) => { el.className = enr.hechas.has(k + 1) ? 'hecha' : (k + 1 === i ? 'actual' : ''); });
    $('ve-frase').textContent = enr.frases[i - 1] ? `«${enr.frases[i - 1]}»` : `Frase ${i}: di una frase cualquiera de unas 8 palabras.`;
    const mic = $('ve-mic'), l = $('ve-mic-l');
    mic.dataset.fase = enr.fase;
    mic.setAttribute('aria-pressed', String(enr.fase === 'grabando'));
    mic.disabled = enr.fase === 'analizando' || !conectado;
    l.textContent = enr.fase === 'grabando' ? 'Grabando… clic para terminar' : enr.fase === 'analizando' ? 'Analizando la frase…'
      : (enr.ult && !enr.ult.ok ? 'Repetir la frase' : 'Grabar esta frase');
    mic.setAttribute('aria-label', enr.fase === 'grabando' ? `Terminar de grabar la frase ${i}` : `Grabar la frase ${i} de ${enr.total}`);
    $('ve-t').textContent = enr.fase === 'grabando' ? num((performance.now() - tGrab) / 1000, 1) + ' s' : '';
  }

  async function alternarFrase() {
    if (!enr || enr.fase === 'analizando' || !conectado) return;
    $('ve-mic').disabled = true;
    try {
      const r = await cmd('escucha.ptt');
      if (!enr) return;
      if (r.grabando) {
        enr.fase = 'grabando'; tGrab = performance.now();
        clearInterval(iGrab); iGrab = setInterval(pintarEnrol, 100);
        $('ve-res').textContent = ''; $('ve-res').className = 'vres';
      } else {
        clearInterval(iGrab);
        enr.fase = 'analizando';
        clearTimeout(tRes);
        tRes = setTimeout(() => { if (enr && enr.fase === 'analizando') { enr.fase = 'listo'; resultado('No llegó el resultado de la frase; vuelve a grabarla.', 'err'); pintar(); } }, T_RESULTADO_MS);
      }
    } catch (e) {
      if (enr) { enr.fase = 'listo'; resultado(errorLegible(e), 'err'); }
    }
    pintar();
  }

  function resultado(texto, clase, ayuda = '') {
    const el = $('ve-res');
    el.className = 'vres ' + clase;
    el.innerHTML = '<span class="vres-t"></span>' + (ayuda ? '<small></small>' : '');
    el.querySelector('.vres-t').textContent = texto;
    if (ayuda) el.querySelector('small').textContent = ayuda;
  }

  function onFrase(d) {
    if (!enr || d.sesion_id !== enr.sesion) return;
    clearTimeout(tRes); clearInterval(iGrab);
    enr.total = Number(d.total) || enr.total;
    enr.ult = d;
    if (d.ok) {
      enr.hechas.add(d.indice);
      resultado(`✓ Frase ${d.indice} aceptada · calidad ${pct(d.calidad)}`, 'ok');
      enr.indice = Math.min(enr.total, d.indice + 1);
      if (enr.hechas.size >= enr.total) { enr.fase = 'analizando'; resultado(`✓ Frase ${d.indice} aceptada · guardando tu perfil…`, 'ok'); pintar(); return; }
    } else {
      enr.indice = d.indice;
      const [corto, ayuda] = REPITE[d.motivo] || ['no se pudo usar la grabación', 'Vuelve a leer la frase.'];
      resultado(`Repite: ${corto}`, 'rep', ayuda);
    }
    enr.fase = 'listo';
    pintar();
    if (abierto) $('ve-mic').focus();
  }

  function onFin(d) {
    if (!enr || d.sesion_id !== enr.sesion) return;
    clearTimeout(tRes); clearInterval(iGrab);
    const ok = !!d.ok, total = enr.total;
    enr = null; vista = 'fin';
    $('vfin').dataset.ok = String(ok);
    $('vf-tit').textContent = ok ? 'Listo: ya reconozco tu voz' : 'No se pudo guardar tu perfil';
    $('vf-sub').textContent = ok
      ? `Perfil guardado con ${total} frases · umbral de verificación ${num(d.umbral)}. La verificación está activada: solo atenderé los turnos de voz que reconozca como tuyos.`
      : 'Las grabaciones no bastaron para crear la huella. Prueba de nuevo en un lugar más silencioso.';
    $('vf-ok').textContent = ok ? 'Hecho' : 'Volver';
    pintar(); alCambiar();
    refrescar();
    if (abierto) $('vf-ok').focus();
  }

  async function cancelarEnrolamiento(volver = true) {
    if (!enr) return;
    clearTimeout(tRes); clearInterval(iGrab);
    enr = null; vista = 'perfil';
    try { await cmd('enrolamiento.cancelar'); } catch (_) { /* best-effort */ }
    msgPerfil('Grabación cancelada; no se guardó nada.', '');
    pintar(); alCambiar();
    if (volver && abierto) $('vp-grabar').focus();
  }

  // ---------- abrir / cerrar, foco y teclado ----------
  function pintar() {
    indicador();
    $('vperfil').hidden = vista !== 'perfil';
    $('venrol').hidden = vista !== 'enrol';
    $('vfin').hidden = vista !== 'fin';
    $('pvoz-t').textContent = vista === 'enrol' ? 'GRABAR MI VOZ' : 'MI VOZ';
    pintarPerfil(); pintarEnrol();
  }
  function abrir() {
    if (abierto) return;
    abierto = true; ultimoFoco = document.activeElement;
    if (vista === 'fin') vista = 'perfil';
    msgPerfil(''); $('vp-conf').hidden = true;
    dlg.hidden = false; velo.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    pintar(); refrescar();
    (enr ? $('ve-mic') : $('pvoz-x')).focus();
    alCambiar();
  }
  async function cerrar() {
    if (!abierto) return;
    if (enr) await cancelarEnrolamiento(false);
    abierto = false; vista = 'perfil';
    dlg.hidden = true; velo.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    (ultimoFoco && ultimoFoco.isConnected ? ultimoFoco : btn).focus();
    alCambiar();
  }
  const focusables = () => [...dlg.querySelectorAll('button,[href],input,textarea,[tabindex]:not([tabindex="-1"])')]
    .filter((el) => !el.disabled && el.offsetParent !== null);
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (!$('vp-conf').hidden) noBorrar(); else cerrar();
    } else if (e.key === 'Tab') {
      const f = focusables(); if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    } else if (e.ctrlKey && (e.code === 'Space' || e.key === ' ')) {
      e.preventDefault(); e.stopPropagation(); if (enr) alternarFrase();
    }
  });
  // el foco no se escapa del diálogo modal
  document.addEventListener('focusin', (e) => { if (abierto && !dlg.contains(e.target)) (focusables()[0] || dlg).focus(); });

  btn.addEventListener('click', () => (abierto ? cerrar() : abrir()));
  $('pvoz-x').addEventListener('click', cerrar);
  velo.addEventListener('click', () => { if (!enr || enr.fase !== 'grabando') cerrar(); });
  $('vp-sw').addEventListener('click', () => activar($('vp-sw').getAttribute('aria-checked') !== 'true'));
  $('vp-grabar').addEventListener('click', iniciarEnrolamiento);
  $('vp-borrar').addEventListener('click', pedirBorrar);
  $('vp-no').addEventListener('click', noBorrar);
  $('vp-si').addEventListener('click', borrar);
  $('ve-mic').addEventListener('click', alternarFrase);
  $('ve-cancel').addEventListener('click', () => cancelarEnrolamiento(true));
  $('vf-ok').addEventListener('click', () => { vista = 'perfil'; pintar(); $('vp-grabar').focus(); });

  pintar();

  return {
    abierto: () => abierto,
    enrolando: () => !!enr,
    analizando: () => !!enr && enr.fase === 'analizando',
    abrir, cerrar, activar, alternarFrase, iniciarEnrolamiento, cancelarEnrolamiento,
    pedirBorrar,
    conexion(c) {
      conectado = c;
      if (!c && enr) { clearTimeout(tRes); clearInterval(iGrab); enr = null; vista = 'perfil'; msgPerfil('Se perdió la conexión con Jarvis; la grabación se canceló.', 'err'); }
      if (c) refrescar(); else { perfil = null; pintar(); }
    },
    evento(nombre, d) {
      if (nombre === 'enrolamiento.frase') onFrase(d);
      else if (nombre === 'enrolamiento.fin') onFin(d);
    },
    /** La app avisa de un cambio de turno (para habilitar «Grabar mi voz»). */
    repintar: () => { if (abierto) pintar(); },
  };
}
