// Palabra «Jarvis» propia (contrato app-v1 §v1.11), dentro del panel «Mi voz».
// · Sección «Palabra Jarvis» de la vista del perfil: estado (sin modelo / grabado / entrenando / modelo listo con métricas /
//   activada), por qué entrenar, «Entrenar con mi voz», interruptor «Activar palabra Jarvis» (`despertar.set {activo}`) y
//   «Borrar grabaciones» (`palabra.muestras.borrar`) con confirmación anti-clic (clics sintéticos ignorados, botón armado a 1,2 s).
// · Vista «palabra» del panel: grabación guiada (`palabra.grabacion.iniciar` + `escucha.ptt` por repetición, eventos
//   `palabra.grabacion.muestra` / `.fin`), pasos agrupados por tipo (positivos «di Jarvis» / negativos «no digas Jarvis»),
//   entrenamiento (`palabra.entrenar` → `palabra.entrenamiento` → `palabra.modelo`) y resultado en lenguaje claro.
// `palabra.estado` (lo que la sección pinta al abrir el panel) NO está en el contrato v1.11: si el backend no lo conoce
// (`desconocido`), la sección se apoya en `despertar.estado` y en lo que pasó en esta sesión de la app.
// v1.11.1 (contrato §v1.11.1, «manos libres»): «Entrenar con mi voz» abre una pantalla de inicio (3 pasos, ~5 min, consejos) y
// «Empezar» pide `palabra.grabacion.iniciar {"modo":"auto"}`. El backend conduce la sesión: `palabra.grabacion.esperando` →
// círculo verde «Habla ahora»; `palabra.grabacion.muestra` → azul «Te escuché ✓» o ámbar con su `mensaje` y «Repite»;
// `palabra.grabacion.nivel` → medidor de volumen con zona ideal. Pausar/Reanudar (Espacio) y Salir (Esc, conserva lo grabado).
// «ocupado» nunca se muestra como error: se cancela el turno (`turno.cancelar`) y se reintenta con un aviso suave.
// Compatibilidad: si en ESPERA_AUTO_MS no llega ningún `esperando` (backend v1.11), se sigue con el flujo PTT de antes.
// No toca audio: el backend graba. Todo el texto entra con textContent.
const $ = (id) => document.getElementById(id);
const ARMADO_MS = 1200;             // «Sí, borrar» no responde hasta pasado este tiempo
const T_RESULTADO_MS = {positivo: 10000, negativo: 30000};
export const ESPERA_AUTO_MS = 4500;  // sin `palabra.grabacion.esperando` en este tiempo → backend v1.11 (flujo PTT)
const REINTENTOS_OCUPADO = 5;        // «ocupado» al empezar: cancelar el turno y reintentar (backend v1.11)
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
// El veredicto exige ≤ 0,5/h en total Y en conversación con confusores: se muestra el peor de los dos.
export function peorFalsos(met) {
  const v = [met?.falsos_h, met?.falsos_h_conv].filter(x => typeof x === "number");
  return v.length ? Math.max(...v) : undefined;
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

// ---------- v1.11.1: textos y medidor ----------
/** Mensajes humanos del contrato §v1.11.1 para el `motivo` de una toma fallida (si el backend no manda `mensaje`). */
export const MENSAJES_MOTIVO = {
  sin_voz: 'No te oí. Habla cuando el círculo esté verde.',
  saturada: 'Muy fuerte: aléjate un poco del micrófono o habla más suave.',
  muy_corta: 'Muy corto: di la palabra completa.',
  muy_larga: 'Demasiado largo: di solo lo que aparece en pantalla.',
  ruido: 'Hay mucho ruido de fondo: prueba en un lugar más silencioso.',
  dijo_jarvis: 'Se oyó «Jarvis»: en este paso no lo digas, lee el texto tal cual.',
  sin_jarvis: 'No oí «Jarvis»: dilo en la toma.',
};
MENSAJES_MOTIVO.con_jarvis = MENSAJES_MOTIVO.dijo_jarvis;
/** Explicación de una toma fallida: el `mensaje` del backend si viene; si no, la del contrato; si el motivo es nuevo, una genérica. */
export function mensajeToma(d, tipo) {
  const m = String(d?.mensaje || '').trim();
  if (m) return m;
  if (d?.motivo === 'sin_voz' && tipo === 'negativo') return 'No te oí. Empieza a leer cuando el círculo esté verde.';
  if (d?.motivo === 'muy_corta' && tipo === 'negativo') return 'Muy corto: sigue leyendo hasta el final del texto.';
  return MENSAJES_MOTIVO[d?.motivo] || (tipo === 'negativo' ? 'No pude usar esa lectura. Vuelve a leer el texto.' : 'No pude usar esa toma. Repítela.');
}
/** Escala del medidor: −60 dBFS (vacío) … 0 dBFS (lleno). Zona ideal: NIVEL.bajo … NIVEL.alto. */
export const NIVEL = {piso: -60, bajo: -36, alto: -6};
export const posNivel = (db) => { const x = db == null || db === '' ? NaN : Number(db); return Number.isFinite(x) ? Math.max(0, Math.min(1, (x - NIVEL.piso) / -NIVEL.piso)) : 0; };
/** Zona de un nivel: «alto» (cerca de saturar), «ideal», «bajo» (voz débil) o «silencio» (sin voz). */
export function zonaNivel(db, voz) {
  const x = db == null || db === '' ? NaN : Number(db);
  if (!Number.isFinite(x)) return 'silencio';
  if (x > NIVEL.alto) return 'alto';
  if (!voz) return 'silencio';
  return x < NIVEL.bajo ? 'bajo' : 'ideal';
}
/**
 * Aviso del medidor a partir de las últimas zonas (más reciente al final). `esperaBajo`: el paso pide hablar bajito o de lejos,
 * así que «bajo» no se avisa. Devuelve [zona que pinta, texto] — sin aviso si no hay una tendencia clara (evita parpadeos).
 */
export function avisoNivel(zonas, esperaBajo = false) {
  const z = zonas.slice(-8), n = (k) => z.filter((x) => x === k).length;
  if (n('alto') >= 2) return ['alto', 'Demasiado alto: aléjate un poco o habla más suave'];
  const voz = z.filter((x) => x !== 'silencio');
  if (voz.length >= 4 && n('bajo') >= voz.length * 0.75) return ['bajo', esperaBajo ? 'Bajito, como pide este paso' : 'Muy bajo: acércate un poco o habla con tu voz normal'];
  if (voz.length >= 2) return ['ideal', 'Bien, en la zona ideal'];
  return [z.length ? z[z.length - 1] : 'silencio', ''];
}
/** ¿El consejo del paso pide hablar bajito o de lejos? (entonces un nivel bajo es lo esperado) */
export const pasoBajito = (consejo, subtipo) => subtipo === 'bajito' || subtipo === 'lejos' || /baj|susurr|lej|\b2\s?m/i.test(String(consejo || ''));
/**
 * Frase de una toma: si el texto trae varias órdenes separadas por « · » («Jarvis, apaga la luz · pon música · …»),
 * cada repetición muestra una («Jarvis, pon música» en la 2.ª). Sin « · », el texto tal cual.
 */
export function fraseToma(texto, rep, textos) {
  // backend real (v1.11.1): paso «orden» con texto «Jarvis, <orden>» y la lista en `textos`
  if (Array.isArray(textos) && textos.length) return String(textos[(Math.max(1, Number(rep) || 1) - 1) % textos.length]).trim();
  const t = String(texto || '').trim(), m = t.match(/^([^,]{1,40}),\s*(.+)$/);
  if (!m || !m[2].includes(' · ')) return t;
  const ops = m[2].split(' · ').map((x) => x.trim()).filter(Boolean);
  return `${m[1]}, ${ops[(Math.max(1, Number(rep) || 1) - 1) % ops.length]}`;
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
  let tGrab = 0, iGrab = 0, tRes = 0, armadoBorrar = 0, tArmado = 0, tFallback = 0, iTick = 0;
  const espera = (ms) => new Promise((r) => setTimeout(r, ms));
  const codigo = (e) => String(e).split(':')[0].trim();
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
    const met = m?.ok && m.metricas, r = met && textoRecall(met.recall_holdout), f = met && textoFalsos(peorFalsos(met));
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
    // v1.11.1: un turno en curso ya no bloquea (al empezar se cancela); solo el enrolamiento, otra grabación o el entrenamiento
    const g = $('vpal-grabar'), bloq = !conectado || noDisp || ocupadoCmd || !!ses || entrenando() || opts.bloqueado();
    g.disabled = bloq;
    g.querySelector('span').textContent = m && !(m.ok && m.activable) ? 'Grabar más y reentrenar' : m ? 'Volver a entrenar' : 'Entrenar con mi voz';
    g.title = opts.bloqueado() ? 'Termina antes la grabación de tu perfil de voz' : '';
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
  /** «Entrenar con mi voz»: pantalla de inicio (qué va a pasar, cuánto tarda, consejos y «Empezar»). */
  function abrirIntro() {
    if (ses || !conectado || opts.bloqueado() || entrenando()) return;
    sub = 'intro'; msg(''); introMsg('');
    opts.irA('palabra');
    if (opts.abierto()) $('pl-empezar').focus();
  }
  function introMsg(t, clase = '') { const m = $('pl-intro-msg'); m.className = 'vmsg ' + clase; m.textContent = t; }
  /** `palabra.grabacion.iniciar` sin mostrar nunca «ocupado»: con un backend v1.11 que lo devuelve (había un turno), cancela el
   *  turno y reintenta con un aviso suave. Si el backend no acepta `modo` (invalido), reintenta sin él (flujo PTT). */
  async function pedirInicio() {
    let datos = {modo: 'auto'};
    for (let k = 0; ; k++) {
      try { return {r: await cmd('palabra.grabacion.iniciar', datos), modo: datos.modo || null}; }
      catch (e) {
        const cod = codigo(e);
        if (cod === 'invalido' && datos.modo) { log('palabra.grabacion.iniciar: el backend no acepta modo; sigo sin él'); datos = {}; continue; }
        if (cod !== 'ocupado' || k >= REINTENTOS_OCUPADO) throw e;
        introMsg('Un momento… Jarvis está terminando lo que hacía.', 'suave');
        log(`palabra.grabacion.iniciar ocupado → turno.cancelar y reintento ${k + 1}`);
        try { await cmd('turno.cancelar'); } catch (_) { /* puede que ya no hubiera turno */ }
        await espera(600 + 300 * k);
        if (!conectado) throw e;
      }
    }
  }
  async function iniciar() {
    if (ses || ocupadoCmd || !conectado || opts.bloqueado() || entrenando()) return;
    ocupadoCmd = true; msg(''); introMsg(''); pintar();
    try {
      const {r} = await pedirInicio();
      const pasos = r.pasos.map((p) => ({...p, texto: String(p.texto || ''), consejo: p.consejo || ''}));
      ses = {id: r.sesion_id, pasos, total: r.total || pasos.reduce((a, p) => a + p.repeticiones, 0), grupos: agruparPasos(pasos),
        hechas: new Map(pasos.map((p) => [p.indice, new Set()])), fase: 'listo', ult: null,
        // v1.11.1: modo «auto» (manos libres) | «ptt» (v1.11) | «espera» (aún no se sabe: esperando el primer `esperando`)
        modo: r.modo === 'ptt' ? 'ptt' : r.modo === 'auto' ? 'auto' : 'espera', hechasBk: null, actual: null, tHablar: 0, zonas: [], volVisto: false, pausado: false,
        repite: '', nota: '', cmdPausa: false};
      if (ses.modo === 'auto') { ses.fase = 'espera'; log('palabra: sesión manos libres (confirmada por el backend)'); }
      if (ses.modo === 'espera') {
        ses.fase = 'espera';
        clearTimeout(tFallback);
        tFallback = setTimeout(() => {
          if (!ses || ses.modo !== 'espera') return;
          ses.modo = 'ptt'; ses.fase = 'listo';
          log('palabra: sin palabra.grabacion.esperando → flujo PTT (backend v1.11)');
          pintar(); if (opts.abierto() && opts.vista() === 'palabra') $('pl-mic').focus();
        }, ESPERA_AUTO_MS);
      }
      sub = 'grabar'; finGrab = null; resultado = resultado && !resultado.ok ? null : resultado;
      $('pl-texto').dataset.paso = ''; $('pl-di-p').dataset.paso = ''; res('', '');
      construirSegs();
      log(`palabra.grabacion.iniciar ${ses.id} pasos=${pasos.length} total=${ses.total} modo=${r.modo || '?'}`);
      opts.irA('palabra');
    } catch (e) {
      const cod = codigo(e);
      const t = cod === 'desconocido' ? 'Esta versión de Jarvis aún no puede entrenar la palabra.'
        : cod === 'ocupado' ? 'Jarvis sigue terminando otra cosa. Espera unos segundos y pulsa «Empezar» de nuevo.' : errorLegible(e);
      if (sub === 'intro' && opts.vista() === 'palabra') introMsg(t, cod === 'ocupado' ? 'suave' : 'err'); else msg(t, cod === 'ocupado' ? '' : 'err');
    } finally { ocupadoCmd = false; pintar(); alCambiar(); if (ses && opts.abierto()) foco().focus(); }
  }
  /** Elemento que recibe el foco durante la sesión. */
  const foco = () => (ses && ses.modo !== 'ptt' ? ($('pl-pausa').disabled ? $('pl-salir') : $('pl-pausa')) : $('pl-mic'));
  /** Si el foco se quedó fuera de la sesión (en el body o en un botón ya oculto), lo devuelve a ella. */
  function recolocarFoco() {
    if (!ses || !opts.abierto() || opts.vista() !== 'palabra') return;
    const a = document.activeElement, cont = ses.modo === 'ptt' ? $('pl-grabar') : $('pl-auto');
    if (!a || a === document.body || !cont.contains(a) || a.offsetParent === null || a.disabled) foco().focus();
  }
  const nOk = () => [...ses.hechas.values()].reduce((a, s) => a + s.size, 0);
  const pasoActual = () => ses.pasos.find((p) => ses.hechas.get(p.indice).size < p.repeticiones) || ses.pasos[ses.pasos.length - 1];
  const repActual = (p) => Math.min(p.repeticiones, ses.hechas.get(p.indice).size + 1);

  /** Barra por fases: un segmento por paso, ancho proporcional a sus repeticiones. */
  function construirSegs() {
    const c = $('pl-segs');
    c.innerHTML = '';
    for (const p of ses.pasos) {
      const i = document.createElement('i');
      i.dataset.t = p.tipo; i.style.flexGrow = String(p.tipo === 'negativo' ? Math.max(3, p.repeticiones * 3) : p.repeticiones);
      c.appendChild(i);
    }
  }
  function pintarAuto() {
    // «hechas» del backend (v1.11.1 real) manda sobre la cuenta local
    const p = pasoAct(), a = ses.actual, tipo = a?.tipo || p.tipo, neg = tipo === 'negativo', ok = Number.isFinite(ses.hechasBk) ? ses.hechasBk : nOk();
    const rep = a && a.indice === p.indice ? a.repeticion : repActual(p);
    $('pl-auto').dataset.tipo = tipo;
    // progreso: «Toma 7 de 44» (en «Te escuché» cuenta la que acaba de entrar)
    const toma = ses.fase === 'ok' ? Math.max(1, ok) : Math.min(ses.total, ok + 1);
    $('pl-toma').textContent = `Toma ${toma} de ${ses.total}`;
    const g = ses.grupos.find((x) => x.tipo === p.tipo), kg = ses.grupos.indexOf(g), k = g.pasos.indexOf(p) + 1;
    $('pl-parte').textContent = `Parte ${kg + 1} de ${ses.grupos.length} · ${neg ? 'Habla sin decir «Jarvis»' : 'Di «Jarvis»'}`;
    $('pl-sub').textContent = `Paso ${k} de ${g.pasos.length}` + (p.repeticiones > 1 ? ` · repetición ${Math.min(rep, p.repeticiones)} de ${p.repeticiones}` : '');
    const segsEl = $('pl-segs');
    [...segsEl.children].forEach((el, i) => {
      const x = ses.pasos[i], h = ses.hechas.get(x.indice).size;
      el.style.setProperty('--p', ((h / x.repeticiones) * 100).toFixed(1) + '%');
      el.dataset.e = x === p ? 'actual' : h >= x.repeticiones ? 'hecha' : '';
    });
    segsEl.setAttribute('aria-valuenow', String(ok)); segsEl.setAttribute('aria-valuemax', String(ses.total));
    segsEl.setAttribute('aria-valuetext', `${ok} de ${ses.total} tomas aceptadas`);
    // qué decir
    const texto = a && a.indice === p.indice ? a.texto : p.texto, largo = String(texto).length > 100;
    $('pl-a-aviso').hidden = !neg;
    $('pl-a-aviso').textContent = largo ? 'Léelo con tu voz normal; NO digas «Jarvis»' : 'Habla con tu voz normal; NO digas «Jarvis»';
    $('pl-di').hidden = neg;
    $('pl-di-p').hidden = !neg;
    if (neg) {
      const dp = $('pl-di-p');
      dp.className = 'vfrase pltexto ' + (largo ? 'largo' : 'libre');
      if (dp.dataset.paso !== String(p.indice)) { dp.dataset.paso = String(p.indice); dp.scrollTop = 0; dp.textContent = texto; }
      if (dp.scrollHeight > dp.clientHeight + 2) { dp.tabIndex = 0; dp.setAttribute('aria-label', 'Texto para leer, desplázalo si no cabe'); } else { dp.removeAttribute('tabindex'); dp.removeAttribute('aria-label'); }
    } else {
      // el texto de `esperando` ya es el de esta repetición; sin él, la lista `textos` del paso
      const f = a && a.indice === p.indice && a.texto && !/<orden>/.test(a.texto) ? fraseToma(a.texto, rep) : fraseToma(texto, rep, p.textos);
      $('pl-di-t').textContent = f;
      $('pl-di-t').classList.toggle('largo', f.length > 14);
    }
    const consejo = (a && a.indice === p.indice ? a.consejo : p.consejo) || '';
    $('pl-a-consejo').hidden = !consejo;
    $('pl-a-consejo-t').textContent = consejo;
    // estado (círculo + texto que se anuncia)
    const fin = !ses.pasos.some((x) => ses.hechas.get(x.indice).size < x.repeticiones);
    const sig = !fin && pasoActual(), cambio = sig && sig.tipo !== p.tipo;
    let l, sub = '';
    switch (ses.fase) {
      case 'espera': l = 'Prepárate…'; sub = 'Empezamos en un momento. Cuando el círculo se ponga verde, habla.'; break;
      case 'prep': l = 'Prepárate…'; sub = ses.repite ? 'Vamos a repetir esa toma.' : neg ? 'Ten el texto a mano: empieza a leer cuando el círculo esté verde.' : 'Cuando el círculo se ponga verde, habla.'; break;
      case 'hablar': l = 'Habla ahora'; sub = ses.repite ? `Repite: ${ses.repite}` : neg ? (largo ? 'Lee el texto de arriba en voz alta.' : 'Habla de lo que quieras, sin decir «Jarvis».') : `Di «${$('pl-di-t').textContent}»`; break;
      case 'ok': l = neg ? 'Listo ✓' : 'Te escuché ✓';
        sub = fin ? 'Era la última toma. Guardando…' : cambio ? (sig.tipo === 'negativo' ? 'Ahora, sin decir «Jarvis»: vas a leer un texto.' : 'Ahora vuelve a decir «Jarvis».')
          : sig !== p ? `Siguiente paso: ${sig.consejo || 'cambia la forma de decirlo'}` : 'Prepárate para la siguiente.'; break;
      case 'rep': l = 'Repite'; sub = ses.repite; break;
      case 'pausa': l = 'En pausa'; sub = 'Pulsa «Reanudar» (o Espacio) cuando quieras seguir. No se pierde nada.'; break;
      default: l = 'Prepárate…';
    }
    const circ = $('pl-circ');
    circ.dataset.e = ses.fase;
    circ.closest('.plestado').dataset.e = ses.fase;
    if ($('pl-circ-l').textContent !== l) $('pl-circ-l').textContent = l;
    if ($('pl-circ-s').textContent !== sub) $('pl-circ-s').textContent = sub;
    pintarCrono();
    pintarVol(ses.ultDb ?? null, ses.ultZ || 'silencio');
    // botones
    const pb = $('pl-pausa');
    // durante el comando NO se deshabilita: el botón tiene el foco y, deshabilitado, lo perdería (y Espacio dejaría de llegar)
    pb.disabled = !conectado || ses.modo !== 'auto' || fin;
    pb.setAttribute('aria-busy', String(!!ses.cmdPausa));
    $('pl-pausa-l').textContent = ses.pausado ? 'Reanudar' : 'Pausar';
    pb.setAttribute('aria-pressed', String(ses.pausado));
    pb.title = ses.pausado ? 'Reanudar (Espacio)' : 'Pausar (Espacio)';
    $('pl-salir').title = 'Salir (Esc): lo grabado se conserva';
    const nota = $('pl-a-nota');
    nota.className = 'vmsg plnota' + (ses.nota ? ' suave' : '');
    if (nota.textContent !== ses.nota) nota.textContent = ses.nota;
  }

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
    $('pl-ptt-nota').hidden = ses.modo !== 'ptt';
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
    if (!ses || ses.modo !== 'ptt' || ses.fase === 'analizando' || !conectado) return;
    $('pl-mic').disabled = true;
    try {
      let r;
      try { r = await cmd('escucha.ptt'); }
      catch (e) {
        // v1.11.1: «ocupado» (Jarvis respondía un turno) no es un error para la persona: cancelo el turno y reintento una vez
        if (codigo(e) !== 'ocupado' || ses.fase === 'grabando') throw e;
        res('Un momento…', '');
        log('palabra: escucha.ptt ocupado → turno.cancelar y reintento');
        try { await cmd('turno.cancelar'); } catch (_) { /* nada que cancelar */ }
        await espera(700);
        if (!ses) return;
        try { r = await cmd('escucha.ptt'); }
        catch (e2) { if (codigo(e2) === 'ocupado') { res('Jarvis aún está terminando; pulsa «Grabar» otra vez en un momento.', ''); return; } throw e2; }
      }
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
    finally { pintar(); }
  }

  // ---------- v1.11.1: sesión manos libres ----------
  /** Pasa la sesión a «auto» (llegó un evento que solo manda un backend v1.11.1). */
  function aAuto() {
    if (!ses || ses.modo === 'auto') return;
    if (ses.modo === 'ptt' && ses.fase === 'grabando') return;   // con un PTT abierto no cambio de flujo
    const antes = ses.modo;
    clearTimeout(tFallback); ses.modo = 'auto'; if (ses.fase === 'listo' || ses.fase === 'espera') ses.fase = 'prep';
    log(`palabra: sesión manos libres${antes === 'ptt' ? ' (tras caer a PTT)' : ''}`);
    requestAnimationFrame(recolocarFoco);
  }
  /** Paso de la toma actual: el que dijo el backend en `esperando` o, si aún no habló, el primero sin completar. */
  const pasoAct = () => (ses.actual && ses.pasos.find((x) => x.indice === ses.actual.indice)) || pasoActual();
  function onEsperando(d) {
    if (!ses || d.sesion_id !== ses.id) return;
    const p = ses.pasos.find((x) => x.indice === d.indice);
    if (!p) return;
    aAuto();
    if (ses.modo !== 'auto') return;
    // el texto del evento manda (el backend puede variar la orden en cada repetición)
    ses.actual = {indice: d.indice, repeticion: d.repeticion, texto: d.texto || p.texto, consejo: d.consejo ?? p.consejo, tipo: d.tipo || p.tipo,
      subtipo: d.subtipo || p.subtipo};
    if (Number.isFinite(d.hechas)) ses.hechasBk = d.hechas;
    ses.zonas = []; ses.ultDb = null; ses.ultZ = 'silencio'; ses.tHablar = performance.now();
    ses.fase = ses.pausado ? 'pausa' : 'hablar';
    clearInterval(iTick); iTick = setInterval(tick, 250);
    log(`palabra.grabacion.esperando paso ${d.indice} rep ${d.repeticion}/${d.total_rep ?? p.repeticiones}`);
    pintar();
    requestAnimationFrame(recolocarFoco);
  }
  let ultVol = 0;
  function onNivel(d) {
    if (!ses || (d.sesion_id && d.sesion_id !== ses.id)) return;
    if (ses.modo === 'espera') aAuto();
    if (ses.modo !== 'auto') return;
    const z = zonaNivel(d.dbfs, d.voz);
    ses.ultDb = d.dbfs; ses.ultZ = z;
    if (ses.fase === 'hablar') { ses.zonas.push(z); if (ses.zonas.length > 12) ses.zonas.shift(); }
    if (!ses.volVisto) { ses.volVisto = true; log('palabra.grabacion.nivel: medidor activo'); }
    // el medidor se pinta aparte (10 Hz) para no repintar toda la vista
    const now = performance.now();
    if (now - ultVol < 60) return;
    ultVol = now;
    pintarVol(d.dbfs, z);
  }
  function pintarVol(db, z) {
    const v = $('pl-vol');
    v.hidden = !ses || !ses.volVisto || ses.modo !== 'auto';
    if (v.hidden) return;
    const activa = ses.fase === 'hablar';
    $('pl-vol-i').style.width = activa && db != null ? (posNivel(db) * 100).toFixed(1) + '%' : '0%';
    const [zona, t] = activa ? avisoNivel(ses.zonas, pasoBajito(ses.actual?.consejo ?? pasoAct().consejo, ses.actual?.subtipo ?? pasoAct().subtipo)) : ['silencio', ''];
    v.dataset.zona = activa ? (zona === 'silencio' ? z : zona) : 'silencio';
    const txt = activa ? (t || (z === 'silencio' ? 'Esperando tu voz…' : '')) : ses.fase === 'pausa' ? 'En pausa' : '';
    if ($('pl-vol-t').textContent !== txt) {
      $('pl-vol-t').textContent = txt;
      if (zona === 'alto' && t) log('palabra: aviso de volumen alto');
    }
  }
  /** Cronómetro de los pasos negativos (lectura / habla libre) mientras se habla. */
  function tick() {
    if (!ses || ses.modo !== 'auto') { clearInterval(iTick); return; }
    pintarCrono();
  }
  function pintarCrono() {
    const p = pasoAct(), neg = (ses.actual?.tipo || p.tipo) === 'negativo', c = $('pl-crono');
    c.hidden = !(neg && (ses.fase === 'hablar' || ses.fase === 'pausa'));
    if (c.hidden) return;
    const ms = ses.fase === 'hablar' ? performance.now() - ses.tHablar : 0, obj = Number(p.duracion_s) || 0, ok = obj ? ms / 1000 >= obj : false;
    $('pl-crono-t').textContent = reloj(ms);
    $('pl-crono-o').textContent = obj ? (ok ? '✓ suficiente · termina la frase y calla un momento' : `de unos ${segs(obj)} · al terminar, quédate en silencio`)
      : 'Al terminar, quédate en silencio un momento';
    c.dataset.ok = String(ok);
    $('pl-crono-b').style.width = obj ? Math.min(100, (ms / 1000 / obj) * 100).toFixed(1) + '%' : '0%';
  }
  async function alternarPausa() {
    if (!ses || ses.modo !== 'auto' || ses.cmdPausa || !conectado) return;
    const pausar = !ses.pausado;
    ses.cmdPausa = true; pintar();
    try {
      const r = await cmd(pausar ? 'palabra.grabacion.pausar' : 'palabra.grabacion.reanudar');
      if (!ses) return;
      ses.pausado = !!r.pausado; ses.nota = '';
      if (Number.isFinite(r.hechas)) ses.hechasBk = r.hechas;
      ses.fase = ses.pausado ? 'pausa' : 'prep';
      log(`palabra.grabacion.${pausar ? 'pausar' : 'reanudar'} → pausado=${ses.pausado}`);
    } catch (e) {
      if (!ses) return;
      ses.nota = codigo(e) === 'desconocido' ? 'Esta versión de Jarvis no puede pausar. Usa «Salir»: lo grabado se conserva.' : errorLegible(e);
    } finally { if (ses) ses.cmdPausa = false; pintar(); recolocarFoco(); }
  }
  function onMuestraAuto(d, p) {
    clearInterval(iTick);
    ses.ult = d; ses.nota = '';
    const tipo = ses.actual?.tipo || p.tipo;
    if (Number.isFinite(d.hechas)) ses.hechasBk = d.hechas;
    if (d.ok) {
      ses.hechas.get(p.indice).add(Math.min(d.repeticion, p.repeticiones));
      ses.fase = 'ok'; ses.repite = '';
    } else {
      ses.fase = 'rep'; ses.repite = mensajeToma(d, tipo);
    }
    log(`palabra.grabacion.muestra paso ${d.indice} rep ${d.repeticion} → ${d.ok ? 'ok' : d.motivo || 'repite'}`);
    pintar();
  }

  function onMuestra(d) {
    if (!ses || d.sesion_id !== ses.id) return;
    const p = ses.pasos.find((x) => x.indice === d.indice);
    if (!p) return;
    if (ses.modo === 'espera') aAuto();
    if (ses.modo === 'auto') return onMuestraAuto(d, p);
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
    clearTimeout(tRes); clearInterval(iGrab); clearInterval(iTick); clearTimeout(tFallback);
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
    clearTimeout(tRes); clearInterval(iGrab); clearInterval(iTick); clearTimeout(tFallback);
    const id = ses.id, n = nOk(); ses = null; sub = 'grabar';
    try { await cmd('palabra.grabacion.cancelar', {sesion_id: id}); } catch (_) { /* best-effort: fuera del contrato v1.11 */ }
    msg(n ? `Saliste de la grabación. Tus ${n} tomas se conservan en esta PC: puedes seguir otro día o entrenar con lo que hay.`
      : 'Saliste de la grabación. Puedes empezar cuando quieras.', '');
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
    const box = $('pl-result'), met = m.ok && m.metricas, r = met && textoRecall(met.recall_holdout), f = met && textoFalsos(peorFalsos(met));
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
    const auto = !!ses && ses.modo !== 'ptt';
    $('pl-intro').hidden = sub !== 'intro';
    if (sub === 'intro') $('pl-empezar').disabled = ocupadoCmd || !conectado || opts.bloqueado() || entrenando();
    $('pl-auto').hidden = !(sub === 'grabar' && auto);
    $('pl-grabar').hidden = !(sub === 'grabar' && ses && !auto);
    $('pl-grupos').hidden = !(sub === 'grabar' && ses && !auto);
    $('pl-listo').hidden = sub !== 'listo';
    $('pl-entreno').hidden = sub !== 'entrenando';
    $('pl-result').hidden = sub !== 'resultado';
    if (sub === 'grabar' && ses) { if (auto) pintarAuto(); else pintarGrabar(); }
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
  $('vpal-grabar').addEventListener('click', abrirIntro);
  $('pl-empezar').addEventListener('click', iniciar);
  $('pl-intro-no').addEventListener('click', () => { sub = 'grabar'; opts.irA('perfil'); $('vpal-grabar').focus(); });
  $('pl-pausa').addEventListener('click', alternarPausa);
  $('pl-salir').addEventListener('click', () => cancelar(true));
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
  $('pl-mas').addEventListener('click', () => { resultado = resultado?.ok ? resultado : null; sub = 'grabar'; abrirIntro(); });
  $('pl-ok').addEventListener('click', () => { sub = 'grabar'; opts.irA('perfil'); $('vpal-grabar').focus(); });

  // ---------- pruebas (solo JARVIS_UI_AUTOTEST) ----------
  function pasoPrueba(accion, arg) {
    switch (accion) {
      // v1.11.1: «grabar» = abrir la pantalla de inicio y pulsar «Empezar»; «intro» y «empezar» por separado
      case 'grabar': if ($('vpal-grabar').disabled) return -1; abrirIntro(); iniciar(); return 600;
      case 'intro': if ($('vpal-grabar').disabled) return -1; abrirIntro(); return 400;
      case 'empezar': if ($('pl-intro').hidden || $('pl-empezar').disabled) return -1; $('pl-empezar').click(); return 300;
      case 'modo': return ses && ses.modo === arg ? 150 : -1;                        // modo:auto | modo:ptt
      case 'estado': return ses && ses.modo === 'auto' && ses.fase === arg ? 50 : -1;  // estado:prep|hablar|ok|rep|pausa
      case 'toma': return ses && nOk() >= (Number(arg) || 0) ? 50 : -1;               // toma:n (n tomas aceptadas)
      case 'motivo': return ses && ses.fase === 'rep' && ses.ult?.motivo === arg ? 50 : -1;
      case 'zona': return ses && $('pl-vol').dataset.zona === arg && !$('pl-vol').hidden ? 50 : -1;
      case 'pausar': if (!ses || ses.modo !== 'auto' || ses.pausado || ses.cmdPausa) return -1; alternarPausa(); return 400;
      case 'reanudar': if (!ses || !ses.pausado || ses.cmdPausa) return -1; alternarPausa(); return 300;
      case 'salir': if (!ses) return -1; cancelar(true); return 500;
      case 'mic': if (!ses || ses.modo !== 'ptt' || ses.fase === 'analizando') return -1; alternar(); return 150;
      // una repetición completa: abre, espera arg ms (por defecto 500) y cierra cuando llegue el resultado
      // (sin arg: 500 ms en un positivo, 2600 ms en un negativo, que en la escala del bus falso equivale a leer el texto)
      case 'rep': { if (!ses || ses.modo !== 'ptt' || ses.fase !== 'listo') return -1; const ms = Number(arg) || (pasoActual().tipo === 'negativo' ? 2600 : 500);
        alternar(); setTimeout(() => { if (ses && ses.fase === 'grabando') alternar(); }, ms); return ms + 200; }
      case 'listo': return ses && ses.modo === 'ptt' && ses.fase === 'listo' ? 100 : -1;
      // en manos libres, «paso»/«tipo» esperan a que se esté hablando en ese paso
      case 'paso': return ses && pasoAct().indice >= (Number(arg) || 1) && (ses.fase === 'listo' || ses.fase === 'hablar') ? 150 : -1;
      case 'tipo': return ses && pasoAct().tipo === arg && (ses.fase === 'listo' || ses.fase === 'hablar') ? 150 : -1;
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
    // en manos libres el micrófono está «abierto» toda la sesión (un clic fuera del panel no la corta)
    micAbierto: () => !!ses && (ses.modo !== 'ptt' || ses.fase === 'grabando'),
    /** v1.11.1: sesión manos libres en curso (Espacio pausa / reanuda). */
    enAuto: () => !!ses && ses.modo === 'auto',
    alternarPausa,
    foco: () => foco(),
    analizando: () => !!ses && ses.fase === 'analizando',
    confAbierta: () => !$('vpal-conf').hidden,
    activa: () => !!ses || entrenando() || sub === 'resultado' || sub === 'listo',
    alternar, cancelar, iniciar, noBorrar, refrescar, pintar,
    /** Al abrir el panel: si la vista «palabra» ya no tiene nada que mostrar, vuelve al perfil. */
    volverSiVacia() { if (!ses && !entrenando() && sub !== 'listo' && sub !== 'resultado') return true; return false; },
    cerrado() { $('vpal-conf').hidden = true; if (!ses && !entrenando() && (sub === 'resultado' || sub === 'intro')) sub = 'grabar'; },
    conexion(c) {
      conectado = c;
      if (!c && ses) { clearTimeout(tRes); clearInterval(iGrab); clearInterval(iTick); clearTimeout(tFallback); ses = null; sub = 'grabar'; msg('Se perdió la conexión con Jarvis; la grabación se interrumpió.', 'err'); if (opts.vista() === 'palabra') opts.irA('perfil'); }
      if (!c) { ent = null; est = null; desp = null; pintar(); } else refrescar();
    },
    evento(nombre, d) {
      if (nombre === 'palabra.grabacion.nivel') onNivel(d);
      else if (nombre === 'palabra.grabacion.esperando') onEsperando(d);
      else if (nombre === 'palabra.grabacion.muestra') onMuestra(d);
      else if (nombre === 'palabra.grabacion.fin') onFinGrabacion(d);
      else if (nombre === 'palabra.entrenamiento') onEntrenamiento(d);
      else if (nombre === 'palabra.modelo') onModelo(d);
    },
    prueba: pasoPrueba,
  };
}
