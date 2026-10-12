// gjs -m tests/limitador.test.mjs : prueba el limitador EXACTO extraído de dist/index.html (sin GPU)
import GLib from 'gi://GLib';
const [, b] = GLib.file_get_contents('dist/index.html');
const src = new TextDecoder().decode(b).match(/\/\*LIMITADOR-INI\*\/([\s\S]*?)\/\*LIMITADOR-FIN\*\//)[1];
const crearLimitador = new Function(src + '; return crearLimitador;')();
let fallos = 0;
function sim(hz, jitterMs, seg, fps = 30) {
  const L = crearLimitador(fps, 2); let ts = 1000, n = 0, s = 12345;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 - 0.5; };
  const frames = Math.round(seg * hz);
  for (let i = 0; i < frames; i++) { ts += 1000 / hz + rnd() * 2 * jitterMs; if (L.paso(ts)) n++; }
  return n / seg;
}
for (const [hz, j] of [[60, 0], [60, 1.5], [59.94, 0.5], [75, 0.5], [120, 0.5], [144, 1], [165, 1], [240, 0.5], [30, 0.5]]) {
  const f = sim(hz, j, 60), ok = Math.abs(f - Math.min(30, hz)) <= 1.0;
  if (!ok) fallos++;
  print(`${ok ? 'OK ' : 'FALLO'} ${hz} Hz jitter ±${j} ms -> ${f.toFixed(2)} fps`);
}
// limitador anterior, como referencia
const viejo = (hz) => { let last = 0, n = 0, ts = 1000; for (let i = 0; i < hz * 60; i++) { ts += 1000 / hz; if (ts - last < 1000 / 30 - 1) continue; last = ts; n++; } return n / 60; };
print(`referencia limitador viejo a 60 Hz sin jitter: ${viejo(60).toFixed(2)} fps`);
{ let s=12345; const rnd=()=>{s=(s*1103515245+12345)%2147483648;return s/2147483648-0.5;};
  for (const j of [0.5,1.5]) { let last=0,n=0,ts=1000; for(let i=0;i<3600;i++){ts+=1000/60+rnd()*2*j; if(ts-last<1000/30-1)continue; last=ts;n++;} print(`referencia limitador viejo a 60 Hz jitter ±${j} ms: ${(n/60).toFixed(2)} fps`);} }
// reanudación tras ventana oculta: 1 s de hueco no debe provocar ráfaga
{ const L = crearLimitador(30, 2); let ts = 0, n = 0; for (let i = 0; i < 60; i++) { ts += 16.667; L.paso(ts); } ts += 1000; L.reset(); let r = 0; for (let i = 0; i < 6; i++) { ts += 16.667; if (L.paso(ts)) r++; } const ok = r <= 4; if (!ok) fallos++; print(`${ok ? 'OK ' : 'FALLO'} tras hueco de 1 s: ${r} frames en 100 ms`); }
print(fallos ? `${fallos} FALLOS` : 'TODO OK'); if (fallos) imports.system?.exit?.(1);
