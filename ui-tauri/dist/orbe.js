// v1.17 — Orbe vivo de la pantalla flotante (modo «mini»). Jeampier: «no tiene funcionalidad ni animación».
// Canvas 2D (la ventana mide 132 px: Three.js aquí sería un contexto WebGL más por un círculo). Cada estado se ve distinto:
//  · reposo: respira suave (el núcleo crece y mengua ~4 %, un arco gira despacio);
//  · escuchando: un anillo que sigue el nivel del micrófono (si llega `palabra.grabacion.nivel`; si no, un pulso) y ondas hacia fuera;
//  · pensando: partículas en órbita alrededor del núcleo (y un anillo discontinuo);
//  · hablando: el contorno del orbe es la onda de voz, con la envolvente `tts.envelope`;
//  · error: ámbar; apagado (sin backend): gris, quieto, con el símbolo de encendido; en pausa: tenue.
//  · «usando tu PC»: un arco ámbar alrededor (además de la insignia).
// Con «reducir animaciones» no hay movimiento propio: un fotograma quieto por estado (el nivel y la voz solo cambian el grosor del anillo).
// Las funciones puras (estadoOrbe, insignias, nivelDeDbfs, radioOnda) se prueban con `node tests/v117.test.mjs`.

export const COLORES = {
  reposo: [0, 212, 255], escuchando: [0, 229, 176], pensando: [120, 150, 255], hablando: [90, 225, 255],
  error: [232, 184, 74], apagado: [120, 132, 140], pausado: [150, 175, 190],
};
/** Estado visual del orbe a partir del de Jarvis (`estado.cambio`) y de la conexión. */
export function estadoOrbe({estado, conectado}) {
  if (!conectado) return 'apagado';
  switch (estado) {
    case 'escuchando': return 'escuchando';
    case 'pensando': return 'pensando';
    case 'hablando': return 'hablando';
    case 'error': case 'urgente': return 'error';
    case 'pausado': return 'pausado';
    default: return 'reposo';
  }
}
/** Insignias que se ven sobre el orbe. */
export function insignias({pendientes = 0, procesos = 0, manos = false, control = false}) {
  const v = [];
  if (pendientes > 0) v.push({k: 'conf', n: pendientes > 9 ? '9+' : String(pendientes), t: `${pendientes} ${pendientes === 1 ? 'aprobación pendiente' : 'aprobaciones pendientes'}`});
  if (procesos > 0) v.push({k: 'proc', n: procesos > 9 ? '9+' : String(procesos), t: `${procesos} ${procesos === 1 ? 'proceso corriendo' : 'procesos corriendo'}`});
  if (manos) v.push({k: 'manos', n: '', t: 'Manos libres activo'});
  if (control) v.push({k: 'pc', n: '', t: 'Jarvis está usando tu PC'});
  return v;
}
/** dBFS del micrófono → 0…1 (−60 dB = 0, −10 dB = 1). */
export function nivelDeDbfs(db) { const x = Number(db); return Number.isFinite(x) ? Math.max(0, Math.min(1, (x + 60) / 50)) : 0; }
/** Radio del contorno «hablando» en el ángulo i/n con la envolvente (últimos valores rms, 0…1). */
export function radioOnda(base, rms, i, n, t = 0) {
  if (!rms.length) return base;
  const k = rms.length, idx = Math.floor((i / n) * k) % k, v = rms[(idx + k - 1) % k] * 0.35 + rms[idx] * 0.65;
  return base * (1 + Math.min(0.32, v * 0.42) * (0.75 + 0.25 * Math.sin(i * 0.9 + t * 6)));
}
/** Frase para el globo: la última de Jarvis, en una línea y ≤ 140 caracteres. */
export function fraseCorta(s, max = 140) {
  const t = String(s || '').replace(/[`*_#>]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
}

const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

/** Dibuja un fotograma. `s`: {vis, t (s), nivel (0…1 o null), rms[], control, rm}. */
export function dibujarOrbe(ctx, W, s) {
  const c = W / 2, col = COLORES[s.vis] || COLORES.reposo, t = s.rm ? 0 : s.t, quieto = s.rm || s.vis === 'apagado';
  ctx.clearRect(0, 0, W, W);
  let R = W * 0.25;
  if (s.vis === 'reposo' || s.vis === 'pausado') R *= 1 + (quieto ? 0 : Math.sin(t * 1.25) * 0.045);
  if (s.vis === 'error') R *= 1 + (quieto ? 0 : Math.sin(t * 2.4) * 0.03);
  if (s.vis === 'hablando' && s.rms.length) R *= 1 + Math.min(0.12, s.rms[s.rms.length - 1] * 0.18);
  // halo
  const halo = ctx.createRadialGradient(c, c, R * 0.5, c, c, R * 2.0);
  halo.addColorStop(0, rgba(col, s.vis === 'apagado' ? 0.18 : 0.38)); halo.addColorStop(1, rgba(col, 0));
  ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(c, c, R * 2.0, 0, Math.PI * 2); ctx.fill();

  // contorno: onda de voz al hablar; círculo si no
  const n = 96;
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2, r = s.vis === 'hablando' ? radioOnda(R, s.rms, i, n, t) : R;
    const x = c + Math.cos(a) * r, y = c + Math.sin(a) * r;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.closePath();
  const nucleo = ctx.createRadialGradient(c - R * 0.3, c - R * 0.35, R * 0.1, c, c, R * 1.2);
  if (s.vis === 'apagado') { nucleo.addColorStop(0, 'rgba(170,180,186,.55)'); nucleo.addColorStop(1, 'rgba(40,46,52,.85)'); }
  else { nucleo.addColorStop(0, 'rgba(225,252,255,.97)'); nucleo.addColorStop(0.35, rgba(col, 0.9)); nucleo.addColorStop(1, rgba(col.map((x) => x * 0.25), 0.9)); }
  ctx.fillStyle = nucleo; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = rgba(col, 0.9); ctx.stroke();

  ctx.lineCap = 'round';
  switch (s.vis) {
    case 'reposo': case 'pausado': {
      ctx.strokeStyle = rgba(col, 0.7); ctx.lineWidth = 3;
      const a0 = t * 0.35;
      ctx.beginPath(); ctx.arc(c, c, R * 1.38, a0, a0 + Math.PI * 1.1); ctx.stroke();
      ctx.strokeStyle = rgba(COLORES.escuchando, 0.35); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(c, c, R * 1.55, -a0 * 0.7, -a0 * 0.7 + Math.PI * 0.6); ctx.stroke();
      break;
    }
    case 'escuchando': {
      const nivel = s.nivel != null ? s.nivel : (quieto ? 0.5 : 0.5 + 0.5 * Math.sin(t * 5));
      ctx.strokeStyle = rgba(col, 0.95); ctx.lineWidth = 2 + nivel * 7;
      ctx.beginPath(); ctx.arc(c, c, R * (1.28 + nivel * 0.22), 0, Math.PI * 2); ctx.stroke();
      if (!quieto) for (let k = 0; k < 2; k++) {   // ondas hacia fuera
        const f = ((t * 0.9) + k * 0.5) % 1;
        ctx.strokeStyle = rgba(col, 0.55 * (1 - f)); ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(c, c, R * (1.3 + f * 0.75), 0, Math.PI * 2); ctx.stroke();
      }
      break;
    }
    case 'pensando': {
      ctx.setLineDash([6, 8]); ctx.strokeStyle = rgba(col, 0.6); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(c, c, R * 1.42, t * 0.8, t * 0.8 + Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
      for (let k = 0; k < 14; k++) {   // partículas en órbita (radios y velocidades distintos, con estela)
        const rr = R * (1.25 + (k % 4) * 0.13), v = 0.9 + (k % 5) * 0.28, a = k * 2.399 + t * v * (k % 2 ? 1 : -1);
        for (let e = 0; e < (quieto ? 1 : 4); e++) {
          const ae = a - e * 0.09 * (k % 2 ? 1 : -1);
          ctx.fillStyle = rgba(e ? COLORES.reposo : [210, 225, 255], (1 - e / 4) * 0.85);
          ctx.beginPath(); ctx.arc(c + Math.cos(ae) * rr, c + Math.sin(ae) * rr, (2.6 - e * 0.5) * (W / 240), 0, Math.PI * 2); ctx.fill();
        }
      }
      break;
    }
    case 'hablando': {
      const v = s.rms.length ? s.rms[s.rms.length - 1] : 0;
      for (let k = 0; k < 3; k++) {
        const f = quieto ? k / 3 : ((t * 1.3) + k / 3) % 1;
        ctx.strokeStyle = rgba(col, (0.25 + v * 0.6) * (1 - f)); ctx.lineWidth = 2 + v * 3;
        ctx.beginPath(); ctx.arc(c, c, R * (1.25 + f * 0.8), 0, Math.PI * 2); ctx.stroke();
      }
      break;
    }
    case 'error': {
      ctx.strokeStyle = rgba(col, 0.9); ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(c, c, R * 1.38, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = 'rgba(30,18,0,.85)'; ctx.font = `700 ${Math.round(R * 0.9)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('!', c, c + R * 0.04);
      break;
    }
    case 'apagado': {   // símbolo de encendido
      ctx.strokeStyle = 'rgba(205,215,220,.9)'; ctx.lineWidth = W / 40;
      ctx.beginPath(); ctx.arc(c, c, R * 0.45, -Math.PI * 0.32, Math.PI * 1.32); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(c, c - R * 0.62); ctx.lineTo(c, c - R * 0.12); ctx.stroke();
      break;
    }
    default: break;
  }
  if (s.control && s.vis !== 'apagado') {   // «usando tu PC»: arco ámbar que gira
    ctx.strokeStyle = 'rgba(255,194,74,.9)'; ctx.lineWidth = 3;
    const a0 = quieto ? 0 : -t * 1.1;
    ctx.beginPath(); ctx.arc(c, c, R * 1.72, a0, a0 + Math.PI * 0.5); ctx.stroke();
    ctx.beginPath(); ctx.arc(c, c, R * 1.72, a0 + Math.PI, a0 + Math.PI * 1.5); ctx.stroke();
  }
}
/** Fotogramas por segundo según el estado: vivo a 30, atenuado respira a 10, quieto (rm/apagado) 0. */
export function fpsOrbe({vis, rm, atenuada, visible, mini}) {
  if (!visible || !mini || rm || vis === 'apagado') return 0;
  if (atenuada) return vis === 'reposo' || vis === 'pausado' ? 10 : 20;
  return 30;
}
