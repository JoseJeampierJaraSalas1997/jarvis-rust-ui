// Dirección A+B (base provisional hasta la spec de 3D y Diseño):
// A: esfera de 14k partículas cian/teal, aditiva, que respira con el RMS del TTS.
// B: grafo de memoria/acciones: nodos orbitales (uno por herramienta/acción) con aristas al núcleo, pulso al usarse.
import * as THREE from './three.module.min.js';
const T = window.__TAURI__;
const N = 14000, R = 2.5;
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'default' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(innerWidth, innerHeight); renderer.setClearColor(0x000000, 0);
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 100); cam.position.z = 8;
addEventListener('resize', () => { cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

// --- A: partículas ---
const pos = new Float32Array(N * 3), col = new Float32Array(N * 3), rnd = new Float32Array(N);
const c1 = new THREE.Color(0x00e5ff), c2 = new THREE.Color(0x14b8a6), c = new THREE.Color();
for (let i = 0; i < N; i++) {
  const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, r = R * (0.85 + Math.random() * 0.3), s = Math.sqrt(1 - u * u);
  pos.set([r * s * Math.cos(th), r * s * Math.sin(th), r * u], i * 3);
  c.copy(c1).lerp(c2, Math.random()); col.set([c.r, c.g, c.b], i * 3); rnd[i] = Math.random();
}
const g = new THREE.BufferGeometry();
g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('rnd', new THREE.BufferAttribute(rnd, 1));
const U = { uT: { value: 0 }, uRms: { value: 0 }, uB: { value: new THREE.Vector3() }, uEstado: { value: 0 } };
const mat = new THREE.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexColors: true,
  vertexShader: `attribute float rnd; uniform float uT,uRms,uEstado; uniform vec3 uB; varying vec3 vC; varying float vA;
  void main(){ vec3 p=position; float w=sin(uT*2.0+rnd*31.4)*0.03;
    float k=1.0+w+uRms*(0.25+0.35*rnd)+uB.x*0.08*sin(rnd*60.0+uT*6.0);
    p*=k; vec4 mv=modelViewMatrix*vec4(p,1.0); gl_Position=projectionMatrix*mv;
    gl_PointSize=(1.6+uRms*3.0+rnd)*(8.0/-mv.z); vC=color*(0.6+uRms*1.2+0.3*uEstado); vA=0.55+0.45*rnd; }`,
  fragmentShader: `varying vec3 vC; varying float vA; void main(){ float d=length(gl_PointCoord-0.5); if(d>0.5) discard; gl_FragColor=vec4(vC,vA*(1.0-d*2.0)); }` });
const pts = new THREE.Points(g, mat); scene.add(pts);

// --- B: grafo de memoria/acciones ---
const grafo = new THREE.Group(); scene.add(grafo);
const nodos = new Map(); const lineMat = new THREE.LineBasicMaterial({ color: 0x2dd4bf, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending });
function nodo(nombre) {
  if (nodos.has(nombre)) return nodos.get(nombre);
  const i = nodos.size, phi = i * 2.399963, y = 1 - ((i % 24) / 23) * 2, rr = 4.0;
  const p = new THREE.Vector3(Math.cos(phi) * Math.sqrt(1 - y * y) * rr, y * rr * 0.6, Math.sin(phi) * Math.sqrt(1 - y * y) * rr);
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 12), new THREE.MeshBasicMaterial({ color: 0x5eead4, transparent: true, opacity: 0.9 }));
  m.position.copy(p); grafo.add(m);
  const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), p]), lineMat.clone()); grafo.add(l);
  // arista al nodo previo (memoria encadenada)
  const prev = [...nodos.values()].at(-1);
  if (prev) grafo.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([prev.m.position, p]), lineMat));
  const n = { m, l, pulso: 0 }; nodos.set(nombre, n); return n;
}
['memoria', 'calendario', 'archivos'].forEach(nodo);

// --- estado + bus ---
const ESTADO = { inactivo: 0, escuchando: 0.4, pensando: 0.7, hablando: 1, urgente: 1, pausado: 0, error: 0.2 };
let estado = 'inactivo', rmsObj = 0, bandas = [0, 0, 0], offsetNs = 0, pendientes = [], lat = [], nEnv = 0;
const hud = document.getElementById('hud');
async function calibrar() { const a = performance.now(); const m = await T.core.invoke('mono_ns_cmd'); const b = performance.now(); offsetNs = m - ((a + b) / 2) * 1e6; }
const monoAhora = () => performance.now() * 1e6 + offsetNs;
if (T) {
  await calibrar(); setInterval(calibrar, 5000);
  T.event.listen('bus', ({ payload: { sobre } }) => {
    const d = sobre.datos || {};
    if (sobre.nombre === 'estado.cambio') estado = d.estado;
    else if (sobre.nombre === 'tts.envelope') {
      nEnv++; const f = d.frames.at(-1); rmsObj = f.rms; bandas = f.bandas || bandas;
      if (d.sim_pulso || f.rms >= 0.999) pendientes.push(f.t_mono_ns);
    } else if (sobre.nombre === 'turno.herramienta') nodo(d.herramienta).pulso = 1;
  });
}
let rms = 0, frames = 0, tFps = performance.now(), fps = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const t = now / 1000; U.uT.value = t;
  rms += ((estado === 'hablando' ? rmsObj : 0) - rms) * 0.5; // suavizado corto (≈1 frame)
  if (pendientes.length) rms = Math.max(rms, rmsObj);
  U.uRms.value = rms; U.uB.value.set(...bandas); U.uEstado.value += ((ESTADO[estado] ?? 0) - U.uEstado.value) * 0.1;
  pts.rotation.y = t * 0.1; pts.rotation.x = Math.sin(t * 0.05) * 0.1; grafo.rotation.y = -t * 0.05;
  for (const n of nodos.values()) { n.pulso *= 0.95; n.m.scale.setScalar(1 + n.pulso * 2); n.l.material.opacity = 0.2 + n.pulso * 0.8; }
  renderer.render(scene, cam);
  if (pendientes.length) { const ahora = monoAhora(); for (const tm of pendientes) lat.push((ahora - tm) / 1e6); pendientes = []; }
  if (lat.length >= 20 && T) { T.core.invoke('latencia', { muestras: lat }); lat = []; }
  frames++; if (now - tFps >= 1000) { fps = frames * 1000 / (now - tFps); frames = 0; tFps = now;
    hud.textContent = `fps ${fps.toFixed(1)} · estado ${estado} · env/s ${nEnv} · nodos ${nodos.size}`; nEnv = 0;
    if (T) T.core.invoke('latencia', { muestras: [] }); }
}
requestAnimationFrame(loop);
