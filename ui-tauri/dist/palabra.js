// Palabra «Jarvis» propia (contrato app-v1 §v1.11), dentro del panel «Mi voz».
// · Sección «Palabra Jarvis» de la vista del perfil: estado (sin modelo / grabado / entrenando / modelo listo con métricas /
//   activada), por qué entrenar, «Entrenar con mi voz», interruptor «Activar palabra Jarvis» (`despertar.set {activo}`) y
//   «Borrar grabaciones» (`palabra.muestras.borrar`) con confirmación anti-clic (clics sintéticos ignorados, botón armado a 1,2 s).
// · Vista «palabra» del panel: grabación guiada (`palabra.grabacion.iniciar` + `escucha.ptt` por repetición, eventos
//   `palabra.grabacion.muestra` / `.fin`), pasos agrupados por tipo (positivos «di Jarvis» / negativos «no digas Jarvis»),
//   entrenamiento (`palabra.entrenar` → `palabra.entrenamiento` → `palabra.modelo`) y resultado en lenguaje claro.
// `palabra.estado` (lo que la sección pinta al abrir el panel) NO está en el contrato v1.11: si el backend no lo conoce
// (`desconocido`), la sección se apoya en `despertar.estado` y en lo que pasó en esta sesión de la app.
// No toca audio: el backend graba. Todo el texto entra con textContent.
const $ = (id) => document.getElementById(id);
const ARMADO_MS = 1200;             // «Sí, borrar» no responde hasta pasado este tiempo
const T_RESULTADO_MS = {positivo: 10000, negativo: 30000};
export const MIN_RECALL = 0.85, MAX_FALSOS_H = 0.5;   // criterio de «activable» del contrato (lo decide el backend)

const pct = (x) => Math.round(Math.max(0, Math.min(1, Number(x) || 0)) * 100);
const dec = (x, d = 1) => Number(x).toLocaleString('es', {minimumFractionDigits: 0, maximumFractionDigits: d});
const reloj = (ms) => { const t = Math.floor(ms / 1000); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
export const segs = (x) => { const n = Math.max(0, Math.round(Number(x) || 0)); return n < 60 ? `${n} s` : `${Math.floor(n / 60)} min${n % 60 ? ' ' + (n % 60) + ' s' : ''}`; };

/** Recall en lenguaje claro: «92 %» y «Te responde 92 de cada 100 veces que dices «Jarvis»». */
export function textoRecall(r) {
  const f = Number(r);
  if (r == null || r === '' || !Number.isFinite(f) || f < 0 || f > 1) return null;
  const p = pct(f);
  return {corto: `${p} %`, claro: p >= 100 ? 'Te respondió todas las veces que dijiste «Jarvis» en la prueba' : `Te responde ${p} de cada 100 veces que dices «Jarvis»`};
}
/** Falsas alarmas por hora en lenguaje claro: 0 → «ninguna», 0,22 → «~1 vez cada 5 horas», 1,4 → «~1,4 veces por hora». */
export function textoFalsos(f) {
  const x = Number(f);
  if (f == null || f === '' || !Number.isFinite(x) || x < 0) return null;
  if (x < 0.01) return {corto: '0 / h', claro: 'Ninguna activación por error en las horas de conversación de prueba'};
  if (x < 1) {
    const h = Math.round(1 / x);
    return {corto: `${dec(x, 2)} / h`, claro: h <= 1 ? 'Se activaría por error ~1 vez por hora de conversación' : `Se activaría por error ~1 vez cada ${h} horas de conversación`};
  }
  return {corto: `${dec(x)} / h`, claro: `Se activaría por error ~${dec(x)} veces por hora de conversación`};
}
const FASES = {preparando: 'Preparando tus grabaciones', caracteristicas: 'Analizando tu voz', aumentos: 'Creando variaciones (ruido, eco, distancia)',
  entrenando: 'Entrenando el detector', validando: 'Midiendo aciertos y falsas alarmas', exportando: 'Guardando el modelo'};
/** Nombre legible de una fase del entrenamiento (desconocida: «mi_fase» → «Mi fase»). */
export function nombreFase(f) {
  const s = String(f || '').trim();
  if (FASES[s]) return FASES[s];
  const t = s.replace(/[_-]+/g, ' ');
  return t ? t[0].toUpperCase() + t.slice(1) : 'Entrenando';
}
/** Progreso 0..1 (el backend podría mandarlo en 0..100). */
export const normProgreso = (p) => { const x = Number(p) || 0; return Math.max(0, Math.min(1, x > 1 ? x / 100 : x)); };
/** Pasos agrupados por tipo, en orden de aparición: [{tipo, pasos:[…]}] (positivos y negativos, cada tipo una vez). */
export function agruparPasos(pasos) {
  const g = [];
  for (const p of pasos || []) { let x = g.find((y) => y.tipo === p.tipo); if (!x) g.push(x = {tipo: p.tipo, pasos: []}); x.pasos.push(p); }
  return g;
}
const MOTIVOS = {
  sin_voz: ['no se oyó voz', {positivo: 'Habla un poco más fuerte o acércate (salvo en el paso «lejos»).', negativo: 'Acércate al micrófono y lee con tu volumen normal.'}],
  muy_corta: ['muy corta', {positivo: 'Pulsa, di la frase completa y vuelve a pulsar.', negativo: 'Sigue leyendo hasta el final antes de volver a pulsar.'}],
  muy_larga: ['demasiado larga', {positivo: 'Pulsa, di solo la frase y vuelve a pulsar enseguida.', negativo: 'Vuelve a pulsar al terminar el texto.'}],
  saturada: ['el audio se saturó', {positivo: 'Habla un poco más bajo o aléjate del micrófono.', negativo: 'Habla un poco más bajo o aléjate del micrófono.'}],
  ruido: ['había mucho ruido', {positivo: 'Prueba en un momento más tranquilo.', negativo: 'Prueba en un momento más tranquilo.'}],
  dijo_jarvis: ['se oyó «Jarvis»', {positivo: '', negativo: 'En este paso no digas «Jarvis»: lee el texto tal cual.'}],
  sin_jarvis: ['no se oyó «Jarvis»', {positivo: 'Asegúrate de decir «Jarvis» en la grabación.', negativo: ''}],
};
MOTIVOS.con_jarvis = MOTIVOS.dijo_jarvis;
/** Texto del resultado de una repetición fallida: [corto, ayuda]. */
export function motivoMuestra(m, tipo) {
  const x = MOTIVOS[m];
  if (!x) return ['no se pudo usar la grabación', tipo === 'negativo' ? 'Vuelve a leer el texto en un lugar tranquilo.' : 'Vuelve a decir la frase.'];
  return [x[0], x[1][tipo] || x[1].positivo || x[1].negativo];
}

/**
 * opts: { cmd, errorLegible, abierto(), vista(), irA(vista) (cambia la vista del panel y repinta), alCambiar(), ocupado() (turno en
 * curso), bloqueado() (enrolamiento de voz en curso), log? (depuración) }
 */
export function iniciarPalabra(opts) {
  const {cmd, errorLegible, alCambiar} = opts;
  let conectado = false, soportaEstado = true, ocupadoCmd = false;
  // est: palabra.estado normalizado ({modelo, muestras, entrenando}) o null; desp: despertar.estado o null (o {no_soportado})
  let est = null, desp = null;
  // ses: grabación en curso {id, pasos, total, grupos, hechas: Map(indice → Set(rep)), fase: listo|grabando|analizando, ult}
  let ses = null, sub = 'grabar', finGrab = null, ent = null, resultado = null, grabadoAqui = false;
  let tGrab = 0, iGrab = 0, tRes = 0, armadoBorrar = 0, tArmado = 0;
  const log = (l) => opts.log && opts.log(l);

  // ---------- estado ----------
  const modelo = () => (resultado || est?.modelo || null);
  const entrenando = () => !!ent || !!est?.entrenando;
  const activa = () => !!(desp && desp.activo && (desp.detector === 'propio' || (modelo()?.activable && desp.detector == null)));
  const hayMuestras = () => grabadoAqui || !!(est?.muestras && est.muestras.n_positivos > 0) || (!soportaEstado && conectado);

  async function refrescar() {
    if (!conectado) { est = null; desp = null; pintar(); return; }
    try { est = await cmd('palabra.estado'); soportaEstado = true; }
    catch (e) { const cod = String(e).split(':')[0].trim(); if (cod === 'desconocido') soportaEstado = false; est = null; }
    try { desp = await cmd('despertar.estado'); }
    catch (e) { const cod = String(e).split(':')[0].trim(); desp = cod === 'desconocido' ? {no_soportado: true} : null; }
    if (est?.entrenando && !ent) ent = {trabajo_id: null, fase: 'entrenando', progreso: 0};
    if (est && !est.entrenando && ent && !ent.trabajo_id) ent = null;
    pintar();
  }
  function msg(t, clase = '') { const m = $('vpal-msg'); m.className = 'vmsg ' + clase; m.textContent = t; }

  // ---------- sección del perfil ----------
  function pintarSeccion() {
    const chip = $('vpal-chip'), tit = $('vpal-tit'), txt = $('vpal-txt'), m = modelo();
    let e = 'sin', c = 'Sin modelo';
    const noDisp = !conectado || desp?.no_soportado;
    if (!conectado) { e = 'na'; c = '—'; }
    else if (desp?.no_soportado) { e = 'na'; c = 'No disponible'; }
    else if (ses) { e = 'rec'; c = 'Grabando'; }
    else if (entrenando()) { e = 'ent'; c = `Entrenando${ent ? ' · ' + pct(normProgreso(ent.progreso)) + ' %' : ''}`; }
    else if (m?.ok && m.activable && activa()) { e = 'on'; c = 'Activada'; }
    else if (m?.ok && m.activable) { e = 'listo'; c = 'Modelo listo'; }
    else if (m && (!m.ok || !m.activable)) { e = 'mal'; c = m.ok ? 'Poco fiable' : 'Falló el entrenamiento'; }
    else if (hayMuestras() && (grabadoAqui || est?.muestras)) { e = 'grab'; c = 'Grabado, sin entrenar'; }
    chip.dataset.e = e; chip.textContent = c;
    $('vpal-sec').dataset.e = e;
    // título y explicación
    if (!conectado) { tit.textContent = 'Jarvis no está en ejecución'; txt.textContent = 'Abre Jarvis para entrenar la palabra con tu voz.'; }
    else if (desp?.no_soportado) { tit.textContent = 'No disponible en esta versión'; txt.textContent = 'Esta versión de Jarvis no admite la palabra de activación.'; }
    else if (entrenando()) { tit.textContent = 'Entrenando con tu voz…'; txt.textContent = `${nombreFase(ent?.fase)}. Puedes cerrar este panel: te aviso aquí cuando termine.`; }
    else if (m?.ok && m.activable) {
      tit.textContent = activa() ? 'Jarvis te escucha cuando dices su nombre' : 'Tu modelo está listo';
      txt.textContent = activa() ? 'Usa el detector entrenado con tu voz. Puedes desactivarlo cuando quieras.' : 'Actívalo para que «Jarvis» funcione sin pulsar el micrófono.';
    } else if (m) {
      tit.textContent = m.ok ? 'Aún no es lo bastante fiable' : 'No se pudo entrenar';
      txt.textContent = m.ok ? `Para activarla hace falta que te reconozca al menos ${pct(MIN_RECALL)} de cada 100 veces y no más de una falsa alarma cada ${Math.round(1 / MAX_FALSOS_H)} horas. Graba más muestras y vuelve a entrenar.`
        : `${m.motivo ? m.motivo.replace(/\.?$/, '. ') : ''}Vuelve a grabar y entrenar.`;
    } else {
      tit.textContent = '¿Por qué entrenarla?';
      txt.textContent = 'El detector genérico confunde «Jarvis» con palabras parecidas en una conversación (Javier, archivo, servicio…) y se activa solo. Con unas 50 grabaciones de tu voz (unos 5 minutos) aprende a distinguirlo.'
        + (desp?.activo && desp.detector && desp.detector !== 'propio' ? ' Ahora mismo escucha con el detector genérico.' : '');
    }
    // métricas del modelo
    const met = m?.ok && m.metricas, r = met && textoRecall(met.recall_holdout), f = met && textoFalsos(met.falsos_h);
    $('vpal-met').hidden = !(r && f) || entrenando();
    if (r && f) { $('vpm-r').textContent = r.corto; $('vpm-rc').textContent = r.claro; $('vpm-f').textContent = f.corto; $('vpm-fc').textContent = f.claro; }
    // barra de entrenamiento
    $('vpal-ent').hidden = !entrenando();
    if (entrenando()) pintarBarra($('vpal-ent'), ent?.progreso || 0, nombreFase(ent?.fase));
    // interruptor (solo con un modelo activable)
    const sw = $('vpal-sw');
    $('vpal-act').hidden = !(m?.ok && m.activable) || entrenando();
    sw.setAttribute('aria-checked', String(activa()));
    sw.disabled = !conectado || ocupadoCmd || !desp || desp.no_soportado || desp.disponible === false;
    $('vpal-sw-d').textContent = desp?.disponible === false ? 'El detector no está disponible en esta PC.' : 'Se apaga solo durante las reuniones.';
    // botones
    const g = $('vpal-grabar'), bloq = !conectado || noDisp || ocupadoCmd || !!ses || entrenando() || opts.bloqueado() || opts.ocupado();
    g.disabled = bloq;
    g.querySelector('span').textContent = m && !(m.ok && m.activable) ? 'Grabar más y reentrenar' : m ? 'Volver a entrenar' : 'Entrenar con mi voz';
    g.title = opts.ocupado() ? 'Espera a que Jarvis termine el turno en curso' : opts.bloqueado() ? 'Termina antes la grabación de tu perfil de voz' : '';
    // entrenar con lo ya grabado (si el backend dice que hay muestras y no hay modelo)
    const yaGrab = !!(est?.muestras?.n_positivos) && !m && !entrenando() && !ses;
    $('vpal-solo').hidden = !yaGrab;
    $('vpal-solo').disabled = bloq;
    const conf = !$('vpal-conf').hidden;
    $('vpal-borrar').hidden = !(conectado && !noDisp && hayMuestras()) || conf;
    $('vpal-borrar').disabled = ocupadoCmd || !!ses || entrenando();
    if (conf) { const si = $('vpal-si'), listo = performance.now() >= armadoBorrar; si.disabled = !listo || ocupadoCmd; si.dataset.armado = String(listo); }
  }
  function pintarBarra(el, p, fase) {
    const x = normProgreso(p);
    el.querySelector('.plb-f').textContent = fase;
    el.querySelector('.plb-p').textContent = `${pct(x)} %`;
    el.querySelector('.plb i').style.width = (x * 100).toFixed(1) + '%';
    const bar = el.querySelector('.plb');
    bar.setAttribute('aria-valuenow', String(pct(x)));
    bar.setAttribute('aria-valuetext', `${fase}: ${pct(x)} %`);
  }

  // ---------- activar / borrar ----------
  async function activar(valor) {
    if (ocupadoCmd || !conectado) return;
    ocupadoCmd = true; pintar();
    try {
      const r = await cmd('despertar.set', {activo: !!valor});
      desp = {...(desp || {}), activo: !!r.activo, detector: r.activo ? 'propio' : desp?.detector ?? null};
      try { desp = await cmd('despertar.estado'); } catch (_) { /* con lo que dijo despertar.set basta */ }
      msg(r.activo ? 'Listo: di «Jarvis» y te escucho, sin pulsar nada.' : 'Palabra desactivada: usa el micrófono para hablarme.', 'ok');
      log(`despertar.set activo=${!!r.activo} detector=${desp?.detector ?? '-'}`);
    } catch (e) { msg(errorLegible(e), 'err'); }
    finally { ocupadoCmd = false; pintar(); }
  }
  function pedirBorrar() {
    $('vpal-conf').hidden = false; armadoBorrar = performance.now() + ARMADO_MS;
    clearTimeout(tArmado); tArmado = setTimeout(pintar, ARMADO_MS + 30);
    pintar(); $('vpal-no').focus();
  }
  function noBorrar() { $('vpal-conf').hidden = true; pintar(); if (!$('vpal-borrar').hidden) $('vpal-borrar').focus(); }
  async function borrar() {
    if (performance.now() < armadoBorrar || ocupadoCmd) return;
    ocupadoCmd = true; $('vpal-conf').hidden = true; pintar();
    try {
      const r = await cmd('palabra.muestras.borrar');
      grabadoAqui = false;
      const n = Number(r.borradas);
      msg(Number.isFinite(n) ? (n > 0 ? `Borradas ${n} grabaciones.${modelo()?.ok ? ' El modelo entrenado sigue funcionando.' : ''}` : 'No había grabaciones guardadas.')
        : 'Grabaciones borradas.', 'ok');
      log(`palabra.muestras.borrar borradas=${Number.isFinite(n) ? n : '?'}`);
    } catch (e) { msg(errorLegible(e), 'err'); }
    finally { ocupadoCmd = false; await refrescar(); $('vpal-grabar').focus(); }
  }

  // ---------- grabación guiada ----------
  async function iniciar() {
    if (ses || ocupadoCmd || !conectado || opts.bloqueado() || entrenando()) return;
    ocupadoCmd = true; msg(''); pintar();
    try {
      const r = await cmd('palabra.grabacion.iniciar');
      const pasos = r.pasos.map((p) => ({...p, texto: String(p.texto || ''), consejo: p.consejo || ''}));
      ses = {id: r.sesion_id, pasos, total: r.total || pasos.reduce((a, p) => a + p.repeticiones, 0), grupos: agruparPasos(pasos),
        hechas: new Map(pasos.map((p) => [p.indice, new Set()])), fase: 'listo', ult: null};
      sub = 'grabar'; finGrab = null; resultado = resultado && !resultado.ok ? null : resultado;
      $('pl-texto').dataset.paso = ''; res('', '');
      log(`palabra.grabacion.iniciar ${ses.id} pasos=${pasos.length} total=${ses.total}`);
      opts.irA('palabra');
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      msg(cod === 'desconocido' ? 'Esta versión de Jarvis aún no puede entrenar la palabra.' : errorLegible(e), 'err');
    } finally { ocupadoCmd = false; pintar(); alCambiar(); if (ses && opts.abierto()) $('pl-mic').focus(); }
  }
  const nOk = () => [...ses.hechas.values()].reduce((a, s) => a + s.size, 0);
  const pasoActual = () => ses.pasos.find((p) => ses.hechas.get(p.indice).size < p.repeticiones) || ses.pasos[ses.pasos.length - 1];
  const repActual = (p) => Math.min(p.repeticiones, ses.hechas.get(p.indice).size + 1);

  function pintarGrabar() {
    if (!ses) return;
    const p = pasoActual(), rep = repActual(p), neg = p.tipo === 'negativo';
    // partes (agrupadas por tipo)
    const gr = $('pl-grupos');
    gr.innerHTML = '';
    ses.grupos.forEach((g, k) => {
      const li = document.createElement('li'), hecho = g.pasos.every((x) => ses.hechas.get(x.indice).size >= x.repeticiones);
      li.dataset.t = g.tipo;
      li.dataset.e = g.tipo === p.tipo ? 'actual' : hecho ? 'hecha' : '';
      if (g.tipo === p.tipo) li.setAttribute('aria-current', 'step');
      const n = g.pasos.reduce((a, x) => a + x.repeticiones, 0);
      li.textContent = `${k + 1} · ${g.tipo === 'negativo' ? 'Habla sin decir «Jarvis»' : 'Di «Jarvis»'} (${n === g.pasos.length ? n + (n === 1 ? ' texto' : ' textos') : n + ' grabaciones'})`;
      gr.appendChild(li);
    });
    // pasos de la parte actual
    const g = ses.grupos.find((x) => x.tipo === p.tipo), k = g.pasos.indexOf(p) + 1;
    const ch = $('pl-pasos');
    ch.innerHTML = '';
    for (const x of g.pasos) {
      const i = document.createElement('i'), h = ses.hechas.get(x.indice).size;
      i.className = h >= x.repeticiones ? 'hecha' : x === p ? 'actual' : '';
      i.title = `Paso ${x.indice}: ${x.consejo || x.texto}`.slice(0, 160);
      ch.appendChild(i);
    }
    $('pl-paso').textContent = `Paso ${k} de ${g.pasos.length}${ses.grupos.length > 1 ? ` · parte ${ses.grupos.indexOf(g) + 1}` : ''}`;
    $('pl-rep').textContent = p.repeticiones > 1 ? `Repetición ${rep}/${p.repeticiones}` : neg ? 'Una sola grabación' : 'Una vez';
    $('pl-rep').hidden = false;
    // texto
    const av = $('pl-aviso'), largo = p.texto.length > 100;
    av.hidden = !neg;
    av.textContent = largo ? 'Ahora lee este texto normal (no digas Jarvis)' : 'Ahora habla con normalidad (no digas Jarvis)';
    const t = $('pl-texto');
    t.className = 'vfrase pltexto' + (neg ? (largo ? ' largo' : ' libre') : '');
    if (t.dataset.paso !== String(p.indice)) { t.dataset.paso = String(p.indice); t.scrollTop = 0; t.textContent = neg ? p.texto : `«${p.texto}»`; }
    const desborda = t.scrollHeight > t.clientHeight + 2;
    if (desborda) { t.tabIndex = 0; t.setAttribute('aria-label', 'Texto para leer, desplázalo si no cabe'); } else { t.removeAttribute('tabindex'); t.removeAttribute('aria-label'); }
    $('pl-consejo').hidden = !p.consejo;
    $('pl-consejo-t').textContent = p.consejo;
    // micrófono
    const mic = $('pl-mic');
    mic.dataset.fase = ses.fase;
    mic.setAttribute('aria-pressed', String(ses.fase === 'grabando'));
    mic.disabled = ses.fase === 'analizando' || !conectado;
    const listo = neg ? (largo ? 'Empezar a leer' : 'Empezar a hablar') : 'Grabar';
    const repite = ses.ult && !ses.ult.ok && ses.ult.indice === p.indice;
    $('pl-mic-l').textContent = ses.fase === 'grabando' ? 'Grabando… clic para terminar' : ses.fase === 'analizando' ? 'Comprobando…' : repite ? 'Repetir' : listo;
    mic.setAttribute('aria-label', ses.fase === 'grabando' ? 'Terminar la grabación' : `${listo}: paso ${p.indice}, repetición ${rep} de ${p.repeticiones}`);
    const tb = $('pl-tiempo'), grab = ses.fase === 'grabando';
    tb.hidden = !grab;
    if (grab) {
      const ms = performance.now() - tGrab, obj = neg ? Number(p.duracion_s) || 0 : 0;
      $('pl-t').textContent = neg ? reloj(ms) : dec(ms / 1000, 1) + ' s';
      tb.dataset.ok = String(obj ? ms / 1000 >= obj : ms > 400);
      $('pl-tb').style.width = obj ? Math.min(100, (ms / 1000 / obj) * 100).toFixed(1) + '%' : '0%';
      $('pl-tbar').hidden = !obj;
      $('pl-tmin').textContent = obj ? (ms / 1000 >= obj ? '✓ suficiente · termina cuando quieras' : `unos ${segs(obj)}`) : '';
    }
    // progreso total
    const ok = nOk(), x = ses.total ? ok / ses.total : 0, bar = $('pl-prog');
    bar.querySelector('i').style.width = (x * 100).toFixed(1) + '%';
    bar.setAttribute('aria-valuenow', String(ok)); bar.setAttribute('aria-valuemax', String(ses.total));
    bar.setAttribute('aria-valuetext', `${ok} de ${ses.total} grabaciones`);
    $('pl-prog-t').textContent = `${ok} de ${ses.total} grabaciones`;
  }
  function res(t, clase, ayuda = '') {
    const el = $('pl-res');
    el.className = 'vres ' + clase;
    el.innerHTML = t ? '<span class="vres-t"></span>' + (ayuda ? '<small></small>' : '') : '';
    if (t) el.querySelector('.vres-t').textContent = t;
    if (ayuda) el.querySelector('small').textContent = ayuda;
  }

  async function alternar() {
    if (!ses || ses.fase === 'analizando' || !conectado) return;
    $('pl-mic').disabled = true;
    try {
      const r = await cmd('escucha.ptt');
      if (!ses) return;
      if (r.grabando) {
        ses.fase = 'grabando'; tGrab = performance.now();
        clearInterval(iGrab); iGrab = setInterval(pintarGrabar, 100);
        res('', '');
      } else {
        clearInterval(iGrab); ses.fase = 'analizando'; clearTimeout(tRes);
        const tipo = pasoActual().tipo;
        tRes = setTimeout(() => { if (ses && ses.fase === 'analizando') { ses.fase = 'listo'; res('No llegó el resultado de la grabación; vuelve a intentarlo.', 'err'); pintar(); } }, T_RESULTADO_MS[tipo] || 10000);
      }
    } catch (e) { if (ses) { ses.fase = 'listo'; res(errorLegible(e), 'err'); } }
    pintar();
  }

  function onMuestra(d) {
    if (!ses || d.sesion_id !== ses.id) return;
    const p = ses.pasos.find((x) => x.indice === d.indice);
    if (!p) return;
    clearTimeout(tRes); clearInterval(iGrab);
    ses.ult = d;
    if (d.ok) {
      ses.hechas.get(p.indice).add(Math.min(d.repeticion, p.repeticiones));   // un evento repetido no cuenta dos veces
      const sig = ses.pasos.find((x) => ses.hechas.get(x.indice).size < x.repeticiones);
      if (!sig) { ses.fase = 'analizando'; res('✓ Última grabación aceptada · guardando…', 'ok'); pintar(); return; }
      const cambio = sig.tipo !== p.tipo ? (sig.tipo === 'negativo' ? 'Ahora, sin decir «Jarvis»: unas grabaciones de habla normal.' : 'Ahora vuelve a decir «Jarvis».')
        : sig !== p ? `Siguiente paso: ${sig.consejo || 'cambia la forma de decirlo'}` : '';
      res(p.repeticiones > 1 ? `✓ Repetición ${Math.min(d.repeticion, p.repeticiones)}/${p.repeticiones} aceptada` : '✓ Grabación aceptada', 'ok', cambio);
    } else {
      const [corto, ayuda] = motivoMuestra(d.motivo, p.tipo);
      res(`Repite: ${corto}`, 'rep', ayuda);
    }
    ses.fase = 'listo';
    pintar();
    if (opts.abierto() && opts.vista() === 'palabra') $('pl-mic').focus();
  }
  function onFinGrabacion(d) {
    if (!ses || d.sesion_id !== ses.id) return;
    clearTimeout(tRes); clearInterval(iGrab);
    ses = null; sub = 'listo'; grabadoAqui = true;
    finGrab = {n_positivos: Number(d.n_positivos) || 0, n_negativos_s: Number(d.n_negativos_s) || 0};
    est = est ? {...est, muestras: {...finGrab}} : est;
    $('pl-listo-sub').textContent = `${finGrab.n_positivos} veces «Jarvis» y ${segs(finGrab.n_negativos_s)} de habla normal. El audio se queda en esta PC y solo sirve para entrenar.`;
    log(`palabra.grabacion.fin positivos=${finGrab.n_positivos} negativos_s=${finGrab.n_negativos_s}`);
    pintar(); alCambiar();
    if (opts.abierto()) $('pl-entrenar').focus();
  }
  async function cancelar(volver = true) {
    if (!ses) return;
    clearTimeout(tRes); clearInterval(iGrab);
    const id = ses.id; ses = null; sub = 'grabar';
    try { await cmd('palabra.grabacion.cancelar', {sesion_id: id}); } catch (_) { /* best-effort: fuera del contrato v1.11 */ }
    msg('Grabación cancelada. Lo ya grabado se queda en esta PC hasta que lo borres.', '');
    log(`palabra.grabacion.cancelar ${id}`);
    if (volver) opts.irA('perfil'); else pintar();
    alCambiar(); refrescar();
    if (volver && opts.abierto()) $('vpal-grabar').focus();
  }

  // ---------- entrenamiento ----------
  async function entrenar() {
    if (entrenando() || ocupadoCmd || !conectado) return;
    ocupadoCmd = true; pintar();
    try {
      const r = await cmd('palabra.entrenar');
      ent = {trabajo_id: r.trabajo_id, fase: 'preparando', progreso: 0};
      resultado = null; sub = 'entrenando';
      log(`palabra.entrenar → ${r.trabajo_id}`);
      if (opts.vista() !== 'palabra') opts.irA('palabra');
    } catch (e) {
      const cod = String(e).split(':')[0].trim();
      const t = cod === 'invalido' ? `No puedo entrenar todavía: ${String(e).slice(String(e).indexOf(':') + 1).trim() || 'faltan grabaciones'}.` : errorLegible(e);
      if (opts.vista() === 'palabra') { $('pl-listo-msg').textContent = t; } else msg(t, 'err');
    } finally { ocupadoCmd = false; pintar(); if (sub === 'entrenando' && opts.abierto()) $('pl-ent-h').focus(); }
  }
  function onEntrenamiento(d) {
    if (ent && ent.trabajo_id && d.trabajo_id && d.trabajo_id !== ent.trabajo_id) return;
    ent = {trabajo_id: ent?.trabajo_id || d.trabajo_id || null, fase: d.fase, progreso: Math.max(normProgreso(d.progreso), ent ? normProgreso(ent.progreso) : 0)};
    if (opts.vista() === 'palabra' && sub !== 'entrenando' && !ses) sub = 'entrenando';
    pintar();
  }
  function onModelo(d) {
    if (ent && ent.trabajo_id && d.trabajo_id && d.trabajo_id !== ent.trabajo_id) return;
    ent = null; resultado = d;
    est = est ? {...est, modelo: d, entrenando: false} : est;
    log(`palabra.modelo ok=${d.ok} activable=${d.activable}${d.metricas ? ` recall=${d.metricas.recall_holdout} falsos_h=${d.metricas.falsos_h}` : ''}`);
    if (opts.vista() === 'palabra' && !ses) sub = 'resultado';
    pintarResultado();
    pintar(); alCambiar();
    if (opts.abierto() && opts.vista() === 'palabra' && sub === 'resultado') $('pl-res-h').focus();
    else if (!opts.vista || opts.vista() === 'perfil') msg(d.ok && d.activable ? 'Tu palabra «Jarvis» está lista para activarse.' : 'Terminó el entrenamiento: mira el resultado.', d.ok && d.activable ? 'ok' : '');
  }
  function pintarResultado() {
    const m = resultado || modelo();
    if (!m) return;
    const box = $('pl-result'), met = m.ok && m.metricas, r = met && textoRecall(met.recall_holdout), f = met && textoFalsos(met.falsos_h);
    box.dataset.ok = String(!!(m.ok && m.activable));
    $('pl-res-h').textContent = !m.ok ? 'No se pudo entrenar' : m.activable ? 'Tu palabra «Jarvis» está lista' : 'Aún no es lo bastante fiable';
    $('pl-met').hidden = !(r && f);
    if (r && f) { $('plm-r').textContent = r.corto; $('plm-rc').textContent = r.claro; $('plm-f').textContent = f.corto; $('plm-fc').textContent = f.claro; }
    $('pl-res-sub').textContent = !m.ok ? `${m.motivo ? m.motivo.replace(/\.?$/, '. ') : ''}Puedes grabar de nuevo e intentarlo otra vez.`
      : m.activable ? 'Medido con grabaciones tuyas que el modelo no vio al entrenar y con horas de conversación y TV de fondo.'
      : `No la activo así: se colaría en tus conversaciones o no te haría caso. Para activarla hace falta reconocerte al menos ${pct(MIN_RECALL)} de cada 100 veces y no más de una falsa alarma cada ${Math.round(1 / MAX_FALSOS_H)} horas. Grabar más (en otros momentos del día, con otro tono) suele mejorarlo.`;
    $('pl-res-act').hidden = !(m.ok && m.activable);
    $('pl-mas').hidden = !!(m.ok && m.activable);
  }

  // ---------- vista ----------
  function pintarVista() {
    if (opts.vista() !== 'palabra') return;
    if (ses) sub = 'grabar';
    else if (entrenando()) sub = 'entrenando';
    $('pl-grabar').hidden = sub !== 'grabar';
    $('pl-grupos').hidden = sub !== 'grabar';
    $('pl-listo').hidden = sub !== 'listo';
    $('pl-entreno').hidden = sub !== 'entrenando';
    $('pl-result').hidden = sub !== 'resultado';
    if (sub === 'grabar') pintarGrabar();
    if (sub === 'listo') { $('pl-entrenar').disabled = ocupadoCmd || !conectado; }
    if (sub === 'entrenando') pintarBarra($('pl-entreno'), ent?.progreso || 0, nombreFase(ent?.fase));
    if (sub === 'resultado') {
      pintarResultado();
      const sw = $('pl-sw');
      sw.setAttribute('aria-checked', String(activa()));
      sw.disabled = !conectado || ocupadoCmd || !desp || desp.no_soportado || desp.disponible === false;
    }
  }
  function pintar() { pintarSeccion(); pintarVista(); }

  // ---------- eventos del DOM ----------
  $('vpal-grabar').addEventListener('click', iniciar);
  $('vpal-solo').addEventListener('click', entrenar);
  $('vpal-sw').addEventListener('click', () => activar($('vpal-sw').getAttribute('aria-checked') !== 'true'));
  $('pl-sw').addEventListener('click', () => activar($('pl-sw').getAttribute('aria-checked') !== 'true'));
  $('vpal-borrar').addEventListener('click', pedirBorrar);
  $('vpal-no').addEventListener('click', noBorrar);
  // anti-clic: solo clics reales y con el botón armado
  $('vpal-si').addEventListener('click', (e) => { if (!e.isTrusted) { log('palabra.muestras.borrar clic sintético ignorado'); return; } borrar(); });
  $('pl-mic').addEventListener('click', alternar);
  $('pl-cancel').addEventListener('click', () => cancelar(true));
  $('pl-entrenar').addEventListener('click', entrenar);
  $('pl-luego').addEventListener('click', () => { sub = 'grabar'; opts.irA('perfil'); $('vpal-grabar').focus(); });
  $('pl-ent-cerrar').addEventListener('click', () => { opts.irA('perfil'); });
  $('pl-mas').addEventListener('click', () => { resultado = resultado?.ok ? resultado : null; opts.irA('perfil'); iniciar(); });
  $('pl-ok').addEventListener('click', () => { sub = 'grabar'; opts.irA('perfil'); $('vpal-grabar').focus(); });

  // ---------- pruebas (solo JARVIS_UI_AUTOTEST) ----------
  function pasoPrueba(accion, arg) {
    switch (accion) {
      case 'grabar': if ($('vpal-grabar').disabled) return -1; iniciar(); return 600;
      case 'mic': if (!ses || ses.fase === 'analizando') return -1; alternar(); return 150;
      // una repetición completa: abre, espera arg ms (por defecto 500) y cierra cuando llegue el resultado
      // (sin arg: 500 ms en un positivo, 2600 ms en un negativo, que en la escala del bus falso equivale a leer el texto)
      case 'rep': { if (!ses || ses.fase !== 'listo') return -1; const ms = Number(arg) || (pasoActual().tipo === 'negativo' ? 2600 : 500);
        alternar(); setTimeout(() => { if (ses && ses.fase === 'grabando') alternar(); }, ms); return ms + 200; }
      case 'listo': return ses && ses.fase === 'listo' ? 100 : -1;
      case 'paso': return ses && pasoActual().indice >= (Number(arg) || 1) && ses.fase === 'listo' ? 150 : -1;
      case 'tipo': return ses && pasoActual().tipo === arg && ses.fase === 'listo' ? 150 : -1;
      case 'grabado': return !ses && sub === 'listo' ? 200 : -1;
      case 'entrenar': entrenar(); return 500;
      case 'entrenando': return ent && normProgreso(ent.progreso) >= (Number(arg) || 0) ? 150 : -1;
      case 'resultado': return resultado ? 300 : -1;
      case 'activar': if (!$('pl-sw').offsetParent && !$('vpal-sw').offsetParent) return -1; activar(arg !== '0'); return 600;
      case 'perfil': opts.irA('perfil'); return 300;
      case 'borrar': if ($('vpal-borrar').hidden) return -1; pedirBorrar(); return 300;
      // con el botón ya armado: el clic sintético (isTrusted:false) no debe borrar nada
      case 'borrar-sintetico': if (performance.now() < armadoBorrar || $('vpal-si').disabled) return -1; $('vpal-si').click(); setTimeout(() => log(`palabra.muestras.borrar tras clic sintético: confirmación ${$('vpal-conf').hidden ? 'cerrada' : 'abierta'}`), 200); return 400;
      case 'borrar-si': if (performance.now() < armadoBorrar) return -1; borrar(); return 700;
      case 'cancelar': cancelar(true); return 400;
      case 'scroll': { const p = $('pvoz'); p.scrollTop = arg === 'fin' ? p.scrollHeight : Number(arg) || 0; return 200; }
      default: return 0;
    }
  }

  return {
    grabando: () => !!ses,
    micAbierto: () => !!ses && ses.fase === 'grabando',
    analizando: () => !!ses && ses.fase === 'analizando',
    confAbierta: () => !$('vpal-conf').hidden,
    activa: () => !!ses || entrenando() || sub === 'resultado' || sub === 'listo',
    alternar, cancelar, iniciar, noBorrar, refrescar, pintar,
    /** Al abrir el panel: si la vista «palabra» ya no tiene nada que mostrar, vuelve al perfil. */
    volverSiVacia() { if (!ses && !entrenando() && sub !== 'listo' && sub !== 'resultado') return true; return false; },
    cerrado() { $('vpal-conf').hidden = true; if (!ses && !entrenando() && (sub === 'resultado')) sub = 'grabar'; },
    conexion(c) {
      conectado = c;
      if (!c && ses) { clearTimeout(tRes); clearInterval(iGrab); ses = null; sub = 'grabar'; msg('Se perdió la conexión con Jarvis; la grabación se interrumpió.', 'err'); if (opts.vista() === 'palabra') opts.irA('perfil'); }
      if (!c) { ent = null; est = null; desp = null; pintar(); } else refrescar();
    },
    evento(nombre, d) {
      if (nombre === 'palabra.grabacion.muestra') onMuestra(d);
      else if (nombre === 'palabra.grabacion.fin') onFinGrabacion(d);
      else if (nombre === 'palabra.entrenamiento') onEntrenamiento(d);
      else if (nombre === 'palabra.modelo') onModelo(d);
    },
    prueba: pasoPrueba,
  };
}
