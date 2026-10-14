// Panel «Mi voz» (contrato app-v1 §v1.1 y §v1.3): estado del perfil de voz (con seguridad/FAR/FRR si está calibrado),
// interruptor «Solo responder a mi voz», borrar el perfil y grabación guiada (enrolamiento.* + escucha.ptt): v1.3 en 8 pasos
// y 3 fases (frases cortas, lectura de párrafos, habla libre); con un backend v1.1 (`frases`), 5 frases cortas.
// v1.11: sección y vista «Palabra Jarvis» (palabra.js: palabra.* y despertar.set/estado).
// No toca audio: el backend graba.
import {iniciarPalabra} from './palabra.js';
const $ = (id) => document.getElementById(id);
const num = (x, d = 2) => Number(x).toLocaleString('es', {minimumFractionDigits: d, maximumFractionDigits: d});
const pct = (x) => Math.round(Math.max(0, Math.min(1, Number(x) || 0)) * 100) + ' %';
const REPITE = {
  sin_voz: ['no se oyó voz', 'Acércate al micrófono y habla con tu volumen normal.'],
  muy_corta: ['muy corta', 'Lee la frase completa antes de volver a pulsar.'],
  inconsistente: ['no parece la misma voz', 'Léela tú, con tu tono habitual y sin ruido de fondo.'],
};
// si el backend no manda enrolamiento.frase, no dejar el botón colgado (las grabaciones largas tardan más en analizarse)
const T_RESULTADO_MS = {frase: 10000, parrafo: 30000, libre: 30000};
// v1.3: fases del enrolamiento
const FASES = {
  frase: {n: 1, nombre: 'Frases cortas', unidad: 'Frase', art: 'a', listo: 'Grabar esta frase', repetir: 'Repetir la frase',
    inst: 'Pulsa el micrófono, lee la frase en voz alta con tu tono normal y vuelve a pulsar al terminar.'},
  parrafo: {n: 2, nombre: 'Lectura', unidad: 'Párrafo', art: 'o', listo: 'Grabar el párrafo', repetir: 'Repetir el párrafo',
    inst: 'Lee el párrafo completo a tu ritmo, como si se lo contaras a alguien. Pulsa el micrófono al empezar y otra vez al terminar.'},
  libre: {n: 3, nombre: 'Habla libre', unidad: 'Habla libre', art: 'a', listo: 'Empezar a hablar', repetir: 'Volver a intentarlo',
    inst: 'Habla con naturalidad, como en una conversación; no importa lo que digas ni si te trabas.'},
};
// motivos de repetición de las grabaciones largas (≥ 15 s de voz)
const REPITE_LARGO = {
  sin_voz: ['no se oyó voz', 'Acércate al micrófono y habla con tu volumen normal.'],
  muy_corta: ['faltó voz', 'Necesito al menos {min} de voz: sigue hablando hasta que la barra se ponga verde.'],
  inconsistente: ['no parece la misma voz', 'Hazlo tú, con tu tono habitual y sin ruido de fondo.'],
};
const segs = (x) => { const n = Math.max(0, Math.round(Number(x) || 0)); return n < 60 ? `${n} s` : `${Math.floor(n / 60)} min ${n % 60 ? (n % 60) + ' s' : ''}`.trim(); };
const reloj = (ms) => { const t = Math.floor(ms / 1000); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
/** Seguridad (1 − FAR)·100 sin redondear hacia arriba (99,96 → «99,9 %», FAR 0 → «≥ 99,9 %»). */
export function textoSeguridad(far) {
  if (far == null || far === '') return null;
  const f = Number(far);
  if (!Number.isFinite(f) || f < 0 || f > 1) return null;
  if (f < 0.001) return '≥ 99,9 %';
  return (Math.floor((1 - f) * 1000) / 10).toLocaleString('es', {minimumFractionDigits: 1, maximumFractionDigits: 1}) + ' %';
}
/** Porcentaje para tasas (FAR/FRR): aproximado («menos del 1 %» / «< 1 %» si corto, «~3 %») o exacto («0,4 %»). */
export function textoTasa(x, aprox = true, corto = false) {
  if (x == null || x === '') return null;
  const f = Number(x);
  if (!Number.isFinite(f) || f < 0 || f > 1) return null;
  if (aprox) return f < 0.005 ? (corto ? '< 1 %' : 'menos del 1 %') : `~${Math.round(f * 100)} %`;
  return (f * 100).toLocaleString('es', {maximumFractionDigits: f < 0.1 ? 1 : 0}) + ' %';
}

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
  // enrolamiento en curso: {sesion, total, pasos[{indice,fase,texto,min_voz_s}], v2, indice, fase: 'listo'|'grabando'|'analizando', hechas:Set}
  let enr = null, tGrab = 0, iGrab = 0, tRes = 0, ultimoFoco = null;
  let pal = null;   // v1.11 (se crea al final, cuando el panel ya está listo)

  const btn = $('voz'), dlg = $('pvoz'), velo = $('velo');

  // ---------- indicador de la cabecera ----------
  function indicador() {
    let e = 'sin', txt = 'Sin perfil', larga = 'sin perfil de voz';
    if (!conectado || !perfil) { e = 'na'; txt = '—'; larga = 'estado desconocido'; }
    else if (perfil.no_soportado || !perfil.modelo_ok) { e = 'na'; txt = 'No disponible'; larga = 'reconocimiento de voz no disponible'; }
    else if (perfil.existe && perfil.activo) { e = 'on'; txt = 'Activa'; larga = 'verificación de voz activa'; }
    else if (perfil.existe) { e = 'off'; txt = 'Desactivada'; larga = 'verificación de voz desactivada'; }
    if (enr) { e = 'rec'; txt = 'Grabando perfil'; larga = 'grabando tu perfil de voz'; }
    else if (pal && pal.grabando()) { e = 'rec'; txt = 'Grabando «Jarvis»'; larga = 'grabando la palabra Jarvis'; }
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
    } else if (!p.existe) {
      tit.textContent = 'Sin perfil de voz';
      sub.textContent = v13(p) ? 'Graba tu voz en 3 fases —frases cortas, lectura y habla libre— para que Jarvis la reconozca. Tarda unos 2 minutos.'
        : 'Graba 5 frases cortas para que Jarvis reconozca tu voz. Tarda menos de un minuto.';
    } else {
      tit.textContent = p.activo ? 'Verificación activa' : 'Verificación desactivada';
      const cal = calibrado(p);
      sub.textContent = (cal ? 'Perfil calibrado contra voces ajenas' : `Perfil guardado con ${p.frases} frases` + (p.umbral != null ? ` · umbral ${num(p.umbral)}` : ''))
        + '. ' + (p.activo ? 'Solo atiendo los turnos de voz que reconozco como tuyos.' : 'Ahora respondo a cualquier voz.');
    }
    // v1.3: seguridad / FAR / FRR del perfil y aviso de reenrolar
    const cal = !!(usable && p.existe && calibrado(p));
    $('vp-cal').hidden = !cal;
    if (cal) {
      $('vc-seg').textContent = textoSeguridad(p.far_estimado);
      $('vc-far').textContent = textoTasa(p.far_estimado, false);
      $('vc-frr').textContent = textoTasa(p.frr_estimado, true, true);
    }
    $('vp-reen').hidden = !(usable && p.existe && p.recomendado_reenrolar === true);
    const on = !!(usable && p.existe && p.activo);   // sin modelo la verificación no actúa aunque esté guardada como activa
    sw.setAttribute('aria-checked', String(on));
    sw.disabled = !usable || !p.existe || ocupadoCmd;
    $('vp-sw-d').textContent = p && p.existe ? 'Los mensajes escritos nunca se verifican.' : 'Disponible cuando grabes tu voz.';
    const g = $('vp-grabar');
    g.disabled = !usable || ocupadoCmd || opts.ocupado() || (pal && pal.grabando());
    g.querySelector('span').textContent = !(p && p.existe) ? 'Grabar mi voz' : p.recomendado_reenrolar ? 'Regrabar con el método nuevo' : 'Volver a grabar mi voz';
    g.title = opts.ocupado() ? 'Espera a que Jarvis termine el turno en curso' : '';
    $('vp-borrar').hidden = !(conectado && p && p.existe) || !$('vp-conf').hidden;
    $('vp-borrar').disabled = ocupadoCmd;
  }
  // el backend es v1.3 si perfil.estado trae alguno de sus campos (Rust los normaliza: null si no vinieron)
  const v13 = (p) => p && (p.version_enrolamiento != null || p.far_estimado != null || p.recomendado_reenrolar === true);
  const calibrado = (p) => p && textoSeguridad(p.far_estimado) != null && textoTasa(p.frr_estimado) != null;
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
    if (enr || ocupadoCmd || !perfil || perfil.no_soportado || !perfil.modelo_ok || pal.grabando()) return;
    ocupadoCmd = true; msgPerfil(''); pintar();
    try {
      const r = await cmd('enrolamiento.iniciar');
      const pasos = normalizarPasos(r);
      enr = {sesion: r.sesion_id, total: pasos.length, pasos, v2: pasos.some((x) => x.fase !== 'frase'), indice: 1, fase: 'listo', hechas: new Set(), ult: null};
      vista = 'enrol'; $('ve-frase').dataset.paso = ''; $('ve-res').textContent = ''; $('ve-res').className = 'vres';
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      msgPerfil(cod === 'invalido' ? 'El reconocimiento de voz no está disponible en esta PC.' : errorLegible(e), 'err');
    } finally { ocupadoCmd = false; pintar(); alCambiar(); if (enr) $('ve-mic').focus(); }
  }

  /** Pasos de la `resp` de enrolamiento.iniciar: `pasos` (v1.3, ya validados en Rust) o `frases` (v1.1). */
  function normalizarPasos(r) {
    const FASE = (f) => (FASES[f] ? f : 'frase');
    if (Array.isArray(r.pasos) && r.pasos.length) {
      return r.pasos.map((x, k) => ({indice: k + 1, fase: FASE(x.fase), texto: String(x.texto || ''),
        min_voz_s: Number(x.min_voz_s) >= 0 ? Number(x.min_voz_s) : (x.fase === 'frase' ? 1 : 15)}));
    }
    const fr = Array.isArray(r.frases) ? r.frases : [];
    const total = Number(r.total) || fr.length || 5;
    return Array.from({length: total}, (_, k) => ({indice: k + 1, fase: 'frase', texto: String(fr[k] || ''), min_voz_s: 1}));
  }
  const pasoDe = (i) => enr.pasos[Math.min(Math.max(i, 1), enr.pasos.length) - 1];
  /** Nombre del paso dentro de su fase: «Frase 2 de 5», «Párrafo 1 de 2», «Habla libre». */
  function nombrePaso(p, conTotal = true) {
    const mismos = enr.pasos.filter((x) => x.fase === p.fase), k = mismos.indexOf(p) + 1, F = FASES[p.fase];
    if (mismos.length <= 1) return F.unidad;
    return conTotal ? `${F.unidad} ${k} de ${mismos.length}` : `${F.unidad} ${k}`;
  }

  function pintarEnrol() {
    if (!enr) return;
    const i = Math.min(enr.indice, enr.total), p = pasoDe(i), F = FASES[p.fase];
    // cabecera de fases (solo en el enrolamiento v2)
    const fases = $('ve-fases');
    fases.hidden = !enr.v2;
    if (enr.v2) {
      [...fases.children].forEach((li) => {
        const f = li.dataset.f, idx = enr.pasos.filter((x) => x.fase === f).map((x) => x.indice);
        const hecha = idx.length > 0 && idx.every((n) => enr.hechas.has(n));
        li.dataset.e = f === p.fase ? 'actual' : hecha ? 'hecha' : '';
        if (f === p.fase) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      });
    }
    $('ve-n').textContent = enr.v2 ? `${nombrePaso(p)} · paso ${i}/${enr.total}` : `Frase ${i} de ${enr.total}`;
    const prog = $('ve-prog');
    prog.setAttribute('aria-valuenow', String(enr.hechas.size));
    prog.setAttribute('aria-valuemax', String(enr.total));
    prog.setAttribute('aria-valuetext', `${enr.hechas.size} de ${enr.total} grabaciones aceptadas`);
    if (prog.children.length !== enr.total) prog.innerHTML = '<i></i>'.repeat(enr.total);
    [...prog.children].forEach((el, k) => { el.className = enr.hechas.has(k + 1) ? 'hecha' : (k + 1 === i ? 'actual' : ''); });
    $('ve-inst').textContent = p.fase === 'frase' ? F.inst : `${F.inst} Necesito al menos ${segs(p.min_voz_s)} de voz.`;
    // texto a leer: frase grande; párrafo con interlineado amplio y scroll; habla libre = consigna
    const fr = $('ve-frase');
    fr.className = 'vfrase' + (p.fase === 'parrafo' ? ' largo' : p.fase === 'libre' ? ' libre' : '');
    if (fr.dataset.paso !== String(i)) {
      fr.dataset.paso = String(i);
      fr.scrollTop = 0;
      if (p.fase === 'libre') {
        fr.textContent = p.texto || 'Cuéntame qué hiciste hoy o en qué estás trabajando.';
        const sm = document.createElement('small');
        sm.textContent = `Habla unos 30 segundos (mínimo ${segs(p.min_voz_s)} de voz). Pulsa el micrófono para empezar y otra vez para terminar.`;
        fr.appendChild(sm);
      } else if (p.texto) fr.textContent = p.fase === 'frase' ? `«${p.texto}»` : p.texto;
      else fr.textContent = `${nombrePaso(p, false)}: di una frase cualquiera de unas 8 palabras.`;
    }
    // un párrafo largo con scroll es enfocable para desplazarlo con el teclado
    const desborda = fr.scrollHeight > fr.clientHeight + 2;
    if (desborda) { fr.tabIndex = 0; fr.setAttribute('aria-label', `Texto para leer (${nombrePaso(p, false)}), desplázalo si no cabe`); }
    else { fr.removeAttribute('tabindex'); fr.removeAttribute('aria-label'); }
    const mic = $('ve-mic'), l = $('ve-mic-l');
    mic.dataset.fase = enr.fase;
    mic.setAttribute('aria-pressed', String(enr.fase === 'grabando'));
    mic.disabled = enr.fase === 'analizando' || !conectado;
    const quien = nombrePaso(p, false).toLowerCase();
    l.textContent = enr.fase === 'grabando' ? 'Grabando… clic para terminar'
      : enr.fase === 'analizando' ? (p.fase === 'frase' ? 'Analizando la frase…' : 'Analizando la grabación…')
      : (enr.ult && !enr.ult.ok && enr.ult.indice === i ? F.repetir : F.listo);
    mic.setAttribute('aria-label', enr.fase === 'grabando' ? `Terminar de grabar: ${quien}` : `${F.listo}: ${quien}, paso ${i} de ${enr.total}`);
    // contador mientras graba y barra hacia min_voz_s (es tiempo de grabación; el backend mide solo la voz)
    const tb = $('ve-tiempo'), grab = enr.fase === 'grabando';
    tb.hidden = !grab;
    if (grab) {
      const ms = performance.now() - tGrab, min = Math.max(0.1, p.min_voz_s), ok = ms / 1000 >= min;
      $('ve-t').textContent = p.fase === 'frase' ? num(ms / 1000, 1) + ' s' : reloj(ms);
      $('ve-tb').style.width = Math.min(100, (ms / 1000 / min) * 100).toFixed(1) + '%';
      tb.dataset.ok = String(ok);
      $('ve-tmin').textContent = ok ? (p.fase === 'frase' ? '✓ listo' : '✓ suficiente · termina cuando quieras') : `mínimo ${segs(min)} de voz`;
    }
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
        const fase = pasoDe(enr.indice).fase;
        tRes = setTimeout(() => { if (enr && enr.fase === 'analizando') { enr.fase = 'listo'; resultado('No llegó el resultado de la grabación; vuelve a intentarlo.', 'err'); pintar(); } }, T_RESULTADO_MS[fase] || 10000);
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
    if (!(d.indice >= 1 && d.indice <= enr.total)) return;
    enr.ult = d;
    const p = pasoDe(d.indice), F = FASES[p.fase], nom = enr.v2 ? nombrePaso(p, false) : `Frase ${d.indice}`;
    const n = Number(d.segmentos);
    const extra = p.fase !== 'frase' && Number.isFinite(n) && n > 0 ? ` · ${n} segmento${n === 1 ? '' : 's'}` : '';
    if (d.ok) {
      enr.hechas.add(d.indice);
      const acept = `✓ ${nom} aceptad${F.art}`;
      resultado(`${acept}${extra} · calidad ${pct(d.calidad)}`, 'ok');
      // salto de fase: anunciar lo que viene
      const sig = enr.pasos.find((x) => !enr.hechas.has(x.indice));
      if (sig && sig.fase !== p.fase && enr.v2) resultado(`${acept}${extra} · calidad ${pct(d.calidad)}`, 'ok', `Fase ${FASES[sig.fase].n}: ${FASES[sig.fase].nombre.toLowerCase()}.`);
      enr.indice = sig ? sig.indice : enr.total;
      if (enr.hechas.size >= enr.total) {
        enr.fase = 'analizando';
        resultado(`${acept} · ${enr.v2 ? 'calibrando tu perfil con voces ajenas…' : 'guardando tu perfil…'}`, 'ok');
        pintar(); return;
      }
    } else {
      enr.indice = d.indice;
      const largo = p.fase !== 'frase';
      const [corto, ayuda] = (largo ? REPITE_LARGO : REPITE)[d.motivo]
        || ['no se pudo usar la grabación', largo ? 'Vuelve a intentarlo en un lugar silencioso.' : 'Vuelve a leer la frase.'];
      resultado(`Repite: ${corto}${extra ? extra.replace(' · ', ' (') + ' útiles)' : ''}`, 'rep', ayuda.replace('{min}', segs(p.min_voz_s)));
    }
    enr.fase = 'listo';
    pintar();
    if (abierto) $('ve-mic').focus();
  }

  function onFin(d) {
    if (!enr || d.sesion_id !== enr.sesion) return;
    clearTimeout(tRes); clearInterval(iGrab);
    const ok = !!d.ok, total = enr.total, v2 = enr.v2;
    enr = null; vista = 'fin';
    $('vfin').dataset.ok = String(ok);
    $('vf-tit').textContent = ok ? 'Listo: ya reconozco tu voz' : 'No se pudo guardar tu perfil';
    // v1.3: seguridad calibrada contra voces ajenas
    const seg = ok ? textoSeguridad(d.far_estimado) : null, frr = ok ? textoTasa(d.frr_estimado) : null;
    $('vf-seg').hidden = $('vf-expl').hidden = !(seg && frr);
    if (seg && frr) {
      $('vf-big').textContent = `Seguridad: ${seg}`;
      $('vf-frr').textContent = `Te rechazaría ${frr} de las veces`;
      const imp = Number(d.impostores);
      $('vf-imp').textContent = Number.isFinite(imp) && imp > 0 ? `Calibrado con ${imp} voces ajenas` : '';
      $('vf-sub').textContent = 'La verificación está activada: solo atenderé los turnos de voz que reconozca como tuyos. Si te rechaza, repite la orden.';
    } else {
      $('vf-sub').textContent = ok
        ? `Perfil guardado con ${total} ${v2 ? 'grabaciones' : 'frases'}` + (d.umbral != null ? ` · umbral de verificación ${num(d.umbral)}` : '')
          + '. La verificación está activada: solo atenderé los turnos de voz que reconozca como tuyos.'
        : 'Las grabaciones no bastaron para crear la huella. Prueba de nuevo en un lugar más silencioso.';
    }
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
    $('vpal').hidden = vista !== 'palabra';
    $('pvoz-t').textContent = vista === 'enrol' ? 'GRABAR MI VOZ' : vista === 'palabra' ? 'PALABRA JARVIS' : 'MI VOZ';
    dlg.dataset.vista = vista;
    pintarPerfil(); pintarEnrol();
    if (pal) pal.pintar();
  }
  function abrir() {
    if (abierto) return;
    abierto = true; ultimoFoco = document.activeElement;
    if (vista === 'fin' || (vista === 'palabra' && pal.volverSiVacia())) vista = 'perfil';
    msgPerfil(''); $('vp-conf').hidden = true;
    dlg.hidden = false; velo.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    pintar(); refrescar(); pal.refrescar();
    (enr ? $('ve-mic') : pal.grabando() ? pal.foco() : $('pvoz-x')).focus();
    alCambiar();
  }
  async function cerrar() {
    if (!abierto) return;
    if (enr) await cancelarEnrolamiento(false);
    if (pal.grabando()) await pal.cancelar(false);   // el entrenamiento sigue en segundo plano
    pal.cerrado();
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
      // v1.11.1: con la grabación de la palabra en curso, Esc = «Salir» (conserva lo grabado y vuelve al perfil)
      if (!$('vp-conf').hidden) noBorrar(); else if (pal.confAbierta()) pal.noBorrar(); else if (pal.grabando()) pal.cancelar(true); else cerrar();
    } else if (e.key === 'Tab') {
      const f = focusables(); if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    } else if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.code === 'Space' || e.key === ' ') && pal.enAuto() && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) {
      // v1.11.1: Espacio = pausar / reanudar la grabación manos libres (también con el foco en un botón: no lo activa)
      e.preventDefault(); e.stopPropagation(); pal.alternarPausa();
    } else if (e.ctrlKey && (e.code === 'Space' || e.key === ' ')) {
      e.preventDefault(); e.stopPropagation(); if (enr) alternarFrase(); else if (pal.grabando()) pal.alternar();
    }
  });
  // v1.11.1: el Espacio de pausar no debe además «pulsar» el botón con foco al soltarlo
  dlg.addEventListener('keyup', (e) => { if ((e.code === 'Space' || e.key === ' ') && !e.ctrlKey && pal.enAuto() && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) e.preventDefault(); });
  // el foco no se escapa del diálogo modal
  document.addEventListener('focusin', (e) => { if (abierto && !dlg.contains(e.target)) (focusables()[0] || dlg).focus(); });

  btn.addEventListener('click', () => (abierto ? cerrar() : abrir()));
  $('pvoz-x').addEventListener('click', cerrar);
  velo.addEventListener('click', () => { if ((!enr || enr.fase !== 'grabando') && !pal.micAbierto()) cerrar(); });
  $('vp-sw').addEventListener('click', () => activar($('vp-sw').getAttribute('aria-checked') !== 'true'));
  $('vp-grabar').addEventListener('click', iniciarEnrolamiento);
  $('vp-borrar').addEventListener('click', pedirBorrar);
  $('vp-no').addEventListener('click', noBorrar);
  $('vp-si').addEventListener('click', borrar);
  $('ve-mic').addEventListener('click', alternarFrase);
  $('ve-cancel').addEventListener('click', () => cancelarEnrolamiento(true));
  $('vf-ok').addEventListener('click', () => { vista = 'perfil'; pintar(); $('vp-grabar').focus(); });

  // v1.11: palabra «Jarvis» propia (sección del perfil y vista «palabra» de este mismo panel)
  pal = iniciarPalabra({cmd, errorLegible, alCambiar, ocupado: opts.ocupado, bloqueado: () => !!enr, log: opts.log,
    abierto: () => abierto, vista: () => vista, irA: (v) => { vista = v; pintar(); }});

  pintar();

  return {
    abierto: () => abierto,
    // la grabación de la palabra también usa escucha.ptt sin turno: para la app cuenta como «enrolando»
    enrolando: () => !!enr || pal.grabando(),
    analizando: () => (!!enr && enr.fase === 'analizando') || pal.analizando(),
    palabra: pal,
    abrir, cerrar, activar, alternarFrase, iniciarEnrolamiento, cancelarEnrolamiento,
    pedirBorrar,
    conexion(c) {
      conectado = c;
      if (!c && enr) { clearTimeout(tRes); clearInterval(iGrab); enr = null; vista = 'perfil'; msgPerfil('Se perdió la conexión con Jarvis; la grabación se canceló.', 'err'); }
      pal.conexion(c);
      if (c) refrescar(); else { perfil = null; pintar(); }
    },
    evento(nombre, d) {
      if (nombre === 'enrolamiento.frase') onFrase(d);
      else if (nombre === 'enrolamiento.fin') onFin(d);
      else if (nombre.startsWith('palabra.')) pal.evento(nombre, d);
    },
    /** La app avisa de un cambio de turno (para habilitar «Grabar mi voz»). */
    repintar: () => { if (abierto) pintar(); },
  };
}
