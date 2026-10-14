// v1.17 — «Jarvis está apagado» y «Volver a encender Jarvis» (incidente 14/10: el «Detener» del dock apagó jarvis-voz).
// · Sin conexión, la app pregunta al núcleo (`estado_backend`) cada segundo; con FALLOS_APAGADO reintentos fallidos seguidos dice
//   claramente «Jarvis está apagado» (en vez del aviso pequeño de «reintentando…») con el botón «Volver a encender Jarvis».
// · El botón (y SOLO el botón: nunca de forma automática; un clic sintético no vale) llama a `encender_jarvis`, que ejecuta el lanzador
//   de la app con `--solo-backend`. Mientras tanto: «Encendiendo…» con los segundos; al reconectar, «Jarvis está de vuelta». Si en 2 min
//   no conecta, lo dice y deja reintentar. Autorizado por Jeampier («B, sí claro, ese va»).
// Funciones puras probadas en `node tests/v117.test.mjs`.

export const ENCENDER_PLAZO_MS = 120000;
export const POLL_MS = 1000;

/** Fase visible a partir del estado del núcleo y de lo que hizo el usuario. */
export function fase({conectado, apagado, encendiendoDesde, error, ahora}) {
  if (conectado) return 'oculto';
  if (error) return 'error';
  if (encendiendoDesde) return ahora - encendiendoDesde > ENCENDER_PLAZO_MS ? 'tarda' : 'encendiendo';
  return apagado ? 'apagado' : 'reconectando';
}
/** «Encendiendo… 12 s» (y una pista a partir de 20 s: la voz tarda en cargar). */
export function textoEncendiendo(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return {t: `Encendiendo… ${s} s`, pista: s >= 20 ? 'Cargar la voz y el modelo puede tardar hasta un minuto.' : 'Arrancando el servicio de Jarvis.'};
}
/** Errores del núcleo → texto. */
export function errorEncender(e) {
  const s = String(e), c = s.split(':')[0].trim(), resto = s.slice(s.indexOf(':') + 1).trim();
  if (c === 'no_encontrado') return `No encuentro el lanzador de Jarvis (${resto}).`;
  if (c === 'ocupado') return 'Ya lo estoy encendiendo: espera unos segundos.';
  if (c === 'invalido') return resto || 'No se puede encender ahora.';
  return 'No pude lanzarlo: ' + (resto || s);
}

export function iniciarEncender({T, log, prueba, alVolver}) {
  const card = document.getElementById('apagado'), pill = document.getElementById('sinbus');
  const q = (s) => card.querySelector(s);
  let conectado = false, apagado = false, encendiendoDesde = 0, error = '', poll = 0, tick = 0, nLanzado = 0, faseAct = 'oculto';
  const inv = (c) => T ? T.core.invoke(c) : Promise.reject('desconectado');

  function pintar() {
    const f = fase({conectado, apagado, encendiendoDesde, error, ahora: Date.now()});
    if (f !== faseAct) { log && log(`encender fase ${faseAct} → ${f}`); faseAct = f; }
    card.hidden = f === 'oculto' || f === 'reconectando';
    pill.hidden = f !== 'reconectando';
    card.dataset.f = f;
    const b = q('#ap-btn'), m = q('.ap-msg');
    b.hidden = f === 'encendiendo';
    b.lastChild.textContent = f === 'apagado' ? 'Volver a encender Jarvis' : 'Intentar de nuevo';
    q('.ap-giro').hidden = f !== 'encendiendo';
    if (f === 'apagado') {
      q('.ap-t').textContent = 'Jarvis está apagado';
      q('.ap-d').textContent = 'La app no encuentra el servicio de Jarvis (jarvis-voz): puede que se haya detenido.';
      m.textContent = 'Solo se enciende si tú lo pides.';
    } else if (f === 'encendiendo') {
      const x = textoEncendiendo(Date.now() - encendiendoDesde);
      q('.ap-t').textContent = x.t; q('.ap-d').textContent = x.pista; m.textContent = '';
    } else if (f === 'tarda') {
      q('.ap-t').textContent = 'Jarvis aún no responde';
      q('.ap-d').textContent = 'Lo lancé pero no se conecta. Puedes intentarlo otra vez o revisar «systemctl --user status jarvis-voz».';
      m.textContent = '';
    } else if (f === 'error') {
      q('.ap-t').textContent = 'Jarvis está apagado';
      q('.ap-d').textContent = 'La app no encuentra el servicio de Jarvis (jarvis-voz).';
      m.textContent = error;
    }
    clearInterval(tick);
    if (f === 'encendiendo') tick = setInterval(pintar, 1000);
  }
  async function consultar() {
    try {
      const r = await inv('estado_backend');
      if (r.conectado) return;   // lo dirá el evento «conexion»
      if (r.apagado !== apagado) { apagado = r.apagado; log && log(`encender: backend ${apagado ? 'apagado' : 'reintentando'} (fallos=${r.fallos}, lanzador=${r.lanzador})`); pintar(); }
    } catch (e) { log && log(`estado_backend error ${e}`); }
  }
  async function encender(origen) {
    if (conectado || encendiendoDesde) return;
    error = '';
    log && log(`encender: pulsado (${origen})`);
    try {
      const r = await T.core.invoke('encender_jarvis');
      encendiendoDesde = Date.now(); nLanzado++;
      log && log(`encender: lanzador en marcha pid=${r.pid}`);
    } catch (e) { error = errorEncender(e); log && log(`encender error ${String(e).split(':')[0]}`); }
    pintar();
  }
  // SOLO un clic de verdad (o la tecla sobre el botón, que también es de confianza); nunca uno fabricado por la página
  q('#ap-btn').addEventListener('click', (e) => { if (!e.isTrusted) { log && log('encender: clic sintético ignorado'); return; } encender('botón'); });

  return {
    conexion(c) {
      const antes = conectado;
      conectado = c;
      clearInterval(poll);
      if (c) {
        if (!antes && (encendiendoDesde || apagado)) { log && log(`encender: conectado de nuevo${encendiendoDesde ? ` tras ${Math.round((Date.now() - encendiendoDesde) / 1000)} s` : ''}`); alVolver?.(!!encendiendoDesde); }
        apagado = false; encendiendoDesde = 0; error = '';
      } else { poll = setInterval(consultar, POLL_MS); consultar(); }
      pintar();
    },
    /** La pantalla flotante pidió verlo: se resalta el botón (no se pulsa). */
    resaltar() { if (card.hidden) return; card.classList.remove('ap-resalte'); void card.offsetWidth; card.classList.add('ap-resalte'); q('#ap-btn')?.focus({preventScroll: true}); },
    apagado: () => faseAct === 'apagado' || faseAct === 'error' || faseAct === 'tarda',
    // autotest «!apagado:<acción>»: visible (espera la tarjeta), encender (equivale al clic del usuario), sintetico (clic fabricado:
    // no debe lanzar nada), encendiendo, conectado
    prueba: prueba ? (accion) => {
      switch (accion) {
        case 'visible': return faseAct === 'apagado' ? 300 : -1;
        case 'sintetico': q('#ap-btn').click(); setTimeout(() => log && log(`encender: tras clic sintético lanzados=${nLanzado}`), 200); return 500;
        case 'encender': if (faseAct !== 'apagado' && faseAct !== 'tarda' && faseAct !== 'error') return -1; encender('prueba'); return 300;
        case 'encendiendo': return faseAct === 'encendiendo' ? 300 : -1;
        case 'conectado': return conectado ? 300 : -1;
        default: return 0;
      }
    } : null,
  };
}
