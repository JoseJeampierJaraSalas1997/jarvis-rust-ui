// v1.16 — Carrusel holográfico en arco (Three.js) de la galería de medios.
// Tarjetas flotantes con la miniatura (servida por jarvis-medio://, con CORS para poder usarla como textura), esquinas redondeadas,
// borde y halo cian, líneas de escaneo sutiles y un leve parallax con el ratón. La tarjeta del centro va delante; clic en ella → ampliar;
// clic en otra → centrarla. Sin miniatura (o si no carga) la tarjeta dibuja su tipo y su título. Solo pinta mientras está visible y
// algo se mueve (animación del arco, parallax, flotación); con «reducir movimiento» no flota ni anima el paso.
import * as THREE from 'three';
import {posArco, TIPOS, dominio} from './mediosutil.js';

const ANCHO = 3.2, ALTO = 2.0;
const CIAN = new THREE.Color(0x00d4ff);
const VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FRAG_TARJETA = `
uniform sampler2D uMap; uniform vec2 uEsc; uniform vec2 uTam; uniform float uOp; uniform float uFoco; uniform float uHover; uniform float uT; uniform float uVideo;
varying vec2 vUv;
float rbox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
void main(){
  vec2 p = (vUv - 0.5) * uTam;
  float d = rbox(p, uTam * 0.5, 0.14);
  if (d > 0.0) discard;
  vec3 col = texture2D(uMap, (vUv - 0.5) * uEsc + 0.5).rgb;
  col = mix(col, col * vec3(0.78, 0.96, 1.06) + vec3(0.0, 0.015, 0.03), 0.35 * (1.0 - uFoco));
  col *= 0.95 + 0.05 * sin(vUv.y * uTam.y * 140.0 - uT * 3.0);
  float borde = smoothstep(-0.05, 0.0, d);
  col += vec3(0.0, 0.83, 1.0) * borde * (0.55 + 0.7 * max(uFoco, uHover));
  float esquina = smoothstep(0.30, 0.0, abs(abs(p.x) - uTam.x * 0.5 + 0.3) + abs(abs(p.y) - uTam.y * 0.5 + 0.3) - 0.3);
  col += vec3(0.0, 0.83, 1.0) * esquina * 0.25 * uFoco;
  if (uVideo > 0.5) {
    float r = length(p);
    float circ = smoothstep(0.36, 0.34, r) * smoothstep(0.28, 0.30, r);
    vec2 q = p * vec2(1.0, 1.15);
    float tri = step(-0.09, q.x) * step(q.x, 0.15) * step(abs(q.y), (0.15 - q.x) * 0.62);
    col = mix(col, col * 0.55, smoothstep(0.36, 0.3, r));
    col += vec3(0.6, 0.95, 1.0) * (circ * 0.9 + tri);
  }
  gl_FragColor = vec4(col, uOp * (0.86 + 0.14 * uFoco));
}`;
const FRAG_HALO = `
uniform vec2 uTam; uniform float uOp; uniform float uFoco; uniform float uHover; uniform vec3 uCol;
varying vec2 vUv;
float rbox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
void main(){
  vec2 p = (vUv - 0.5) * (uTam + 1.2);
  float d = rbox(p, uTam * 0.5, 0.14);
  float a = d < 0.0 ? 0.0 : exp(-d * 7.0) * (0.22 + 0.55 * max(uFoco, uHover));
  gl_FragColor = vec4(uCol * a, a * uOp);
}`;

function texturaRespaldo(m) {
  const c = document.createElement('canvas'); c.width = 640; c.height = 400;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 640, 400); gr.addColorStop(0, '#04202c'); gr.addColorStop(1, '#020a12');
  g.fillStyle = gr; g.fillRect(0, 0, 640, 400);
  g.strokeStyle = 'rgba(0,212,255,.18)'; g.lineWidth = 1;
  for (let x = 0; x < 640; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 400); g.stroke(); }
  for (let y = 0; y < 400; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(640, y); g.stroke(); }
  g.fillStyle = '#00d4ff'; g.font = '600 26px "Exo 2", Cantarell, sans-serif'; g.textAlign = 'center';
  g.fillText((TIPOS[m.tipo]?.etq || 'Medio').toUpperCase(), 320, 170);
  g.fillStyle = '#e6fbff'; g.font = '500 30px "Exo 2", Cantarell, sans-serif';
  const t = String(m.titulo || '').slice(0, 34) + (String(m.titulo || '').length > 34 ? '…' : '');
  g.fillText(t, 320, 222);
  if (m.url) { g.fillStyle = '#9fc3cf'; g.font = '22px "IBM Plex Mono", monospace'; g.fillText(dominio(m.url), 320, 262); }
  const tx = new THREE.CanvasTexture(c); tx.needsUpdate = true;
  return tx;
}

/**
 * @param o.contenedor elemento donde va el canvas (ocupa todo su tamaño)
 * @param o.alAmpliar (i) → clic en la tarjeta del centro
 * @param o.alCentro (i) → cambió la tarjeta del centro
 */
export function crearGaleria3D({contenedor, rm = false, alAmpliar, alCentro, log}) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({antialias: true, alpha: true, powerPreference: 'default'});
  } catch (e) { log && log(`galería sin WebGL: ${e}`); return null; }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);
  contenedor.appendChild(renderer.domElement);
  const escena = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  const objetivo = new THREE.Vector3(0, 0.05, -2.2);
  const loader = new THREE.TextureLoader(); loader.setCrossOrigin('anonymous');
  const geoT = new THREE.PlaneGeometry(ANCHO, ALTO), geoH = new THREE.PlaneGeometry(ANCHO + 1.2, ALTO + 1.2);

  // suelo HUD: anillos y rejilla tenue bajo el arco
  const suelo = new THREE.Group();
  for (const [r, op] of [[3.2, 0.35], [5.2, 0.18], [7.5, 0.1]]) {
    const pts = []; for (let i = 0; i <= 128; i++) { const a = i / 128 * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r)); }
    suelo.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({color: CIAN, transparent: true, opacity: op})));
  }
  suelo.position.set(0, -1.75, -4.2);
  escena.add(suelo);
  // polvo holográfico
  const N = 260, pp = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) pp.set([(Math.random() - 0.5) * 18, (Math.random() - 0.5) * 7, -Math.random() * 12], i * 3);
  const polvoGeo = new THREE.BufferGeometry(); polvoGeo.setAttribute('position', new THREE.BufferAttribute(pp, 3));
  const polvo = new THREE.Points(polvoGeo, new THREE.PointsMaterial({color: CIAN, size: 0.035, transparent: true, opacity: 0.45, depthWrite: false}));
  escena.add(polvo);

  let tarjetas = [], centro = 0, actual = 0, hover = -1, raton = {x: 0, y: 0}, suave = {x: 0, y: 0}, vivo = false, raf = 0, t0 = performance.now();
  let tUlt = 0;

  function tarjeta(m) {
    const u = {uMap: {value: null}, uEsc: {value: new THREE.Vector2(1, 1)}, uTam: {value: new THREE.Vector2(ANCHO, ALTO)}, uOp: {value: 1},
      uFoco: {value: 0}, uHover: {value: 0}, uT: {value: 0}, uVideo: {value: m.tipo === 'video' ? 1 : 0}};
    const mat = new THREE.ShaderMaterial({uniforms: u, vertexShader: VERT, fragmentShader: FRAG_TARJETA, transparent: true, depthWrite: false});
    const uh = {uTam: u.uTam, uOp: u.uOp, uFoco: u.uFoco, uHover: u.uHover, uCol: {value: CIAN}};
    const halo = new THREE.Mesh(geoH, new THREE.ShaderMaterial({uniforms: uh, vertexShader: VERT, fragmentShader: FRAG_HALO, transparent: true,
      depthWrite: false, blending: THREE.AdditiveBlending}));
    halo.position.z = -0.02;
    const malla = new THREE.Mesh(geoT, mat);
    const g = new THREE.Group(); g.add(halo); g.add(malla);
    const t = {m, g, malla, u, cargada: false, respaldo: null};
    malla.userData.t = t;
    u.uMap.value = t.respaldo = texturaRespaldo(m);
    escena.add(g);
    return t;
  }
  function cargar(t) {
    if (t.cargada || !t.m.mini) return;
    t.cargada = true;
    if (!cargar.n++) log && log('galería 3d: cargando miniaturas');
    loader.load(t.m.mini, (tx) => {
      if (!tarjetas.includes(t)) { tx.dispose(); return; }
      tx.minFilter = THREE.LinearFilter; tx.generateMipmaps = false;
      // «cover»: recorta para llenar 16:10 sin deformar
      const ar = tx.image.width / tx.image.height, art = ANCHO / ALTO;
      t.u.uEsc.value.set(ar > art ? art / ar : 1, ar > art ? 1 : ar / art);
      t.u.uMap.value = tx; t.respaldo?.dispose(); t.respaldo = null;
      despertar();
    }, undefined, (e) => { log && log(`galería: no cargó la miniatura de ${t.m.medio_id} (${e?.type || e?.message || e})`); });
  }

  cargar.n = 0;
  function colocar(dt) {
    const k = rm ? 1 : 1 - Math.exp(-dt * 9);
    actual += (centro - actual) * k;
    if (Math.abs(centro - actual) < 0.001) actual = centro;
    const tt = (performance.now() - t0) / 1000;
    for (let i = 0; i < tarjetas.length; i++) {
      const t = tarjetas[i], p = posArco(i, actual);
      t.g.visible = p.visible;
      if (!p.visible) continue;
      if (Math.abs(i - centro) < 7) cargar(t);
      const flota = rm ? 0 : Math.sin(tt * 0.9 + i * 1.3) * 0.045;
      t.g.position.set(p.x, p.y + flota, p.z - 2.2);
      t.g.rotation.y = p.rotY;
      const foco = Math.max(0, 1 - Math.abs(i - actual));
      t.g.scale.setScalar(p.escala * (1 + 0.1 * foco));
      t.u.uOp.value = p.opacidad; t.u.uFoco.value = foco; t.u.uT.value = tt;
      t.u.uHover.value += ((i === hover ? 1 : 0) - t.u.uHover.value) * Math.min(1, dt * 10);
      t.g.renderOrder = 100 - Math.round(Math.abs(i - actual) * 10);
    }
  }
  function cuadro(ahora) {
    raf = 0;
    if (!vivo) return;
    // en reposo (solo flota) basta con 30 fps
    if (tUlt && ahora - tUlt < 30 && Math.abs(centro - actual) < 0.001 && Math.abs(raton.x - suave.x) < 0.002) { raf = requestAnimationFrame(cuadro); return; }
    const dt = Math.min(0.05, (ahora - (tUlt || ahora)) / 1000); tUlt = ahora;
    suave.x += (raton.x - suave.x) * Math.min(1, dt * 4); suave.y += (raton.y - suave.y) * Math.min(1, dt * 4);
    cam.position.set(suave.x * 0.55, 0.35 + suave.y * 0.3, 4.6);
    cam.lookAt(objetivo);
    polvo.rotation.y += dt * 0.01;
    colocar(dt);
    renderer.render(escena, cam);
    const moviendo = Math.abs(centro - actual) > 0.001 || Math.abs(raton.x - suave.x) > 0.002 || Math.abs(raton.y - suave.y) > 0.002;
    if (moviendo || !rm) raf = requestAnimationFrame(cuadro);   // con «reducir movimiento» solo se pinta cuando algo cambia
  }
  function despertar() { if (vivo && !raf) { tUlt = 0; raf = requestAnimationFrame(cuadro); } }
  function medir() {
    const r = contenedor.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    renderer.setSize(r.width, r.height, false);
    renderer.domElement.style.width = r.width + 'px'; renderer.domElement.style.height = r.height + 'px';
    cam.aspect = r.width / r.height;
    cam.fov = cam.aspect < 1.2 ? 52 : 40;
    cam.updateProjectionMatrix();
    despertar();
  }
  const ro = new ResizeObserver(medir); ro.observe(contenedor);

  const ray = new THREE.Raycaster(), v2 = new THREE.Vector2();
  function tocada(e) {
    const r = renderer.domElement.getBoundingClientRect();
    v2.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(v2, cam);
    const hits = ray.intersectObjects(tarjetas.filter((t) => t.g.visible).map((t) => t.malla), false);
    return hits.length ? tarjetas.indexOf(hits[0].object.userData.t) : -1;
  }
  const el = renderer.domElement;
  el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect();
    raton = {x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -(((e.clientY - r.top) / r.height) * 2 - 1)};
    const h = tocada(e);
    if (h !== hover) { hover = h; el.style.cursor = h >= 0 ? 'pointer' : ''; }
    despertar();
  });
  el.addEventListener('pointerleave', () => { raton = {x: 0, y: 0}; hover = -1; despertar(); });
  el.addEventListener('click', (e) => {
    const i = tocada(e);
    if (i < 0) return;
    if (i === centro) alAmpliar && alAmpliar(i); else centrar(i);
  });
  el.addEventListener('wheel', (e) => { e.preventDefault(); centrar(centro + (e.deltaY > 0 || e.deltaX > 0 ? 1 : -1)); }, {passive: false});

  function centrar(i, inmediato = false) {
    if (!tarjetas.length) return;
    const n = Math.max(0, Math.min(tarjetas.length - 1, i));
    const cambio = n !== centro;
    centro = n; if (inmediato) actual = n;
    if (cambio && alCentro) alCentro(n);
    despertar();
  }
  function poner(medios, inicio = 0) {
    for (const t of tarjetas) { escena.remove(t.g); t.u.uMap.value?.dispose?.(); t.malla.material.dispose(); t.g.children[0].material.dispose(); }
    tarjetas = medios.map(tarjeta);
    hover = -1;
    centro = actual = Math.max(0, Math.min(medios.length - 1, inicio));
    if (alCentro && medios.length) alCentro(centro);
    despertar();
  }
  return {
    poner, centrar,
    centro: () => centro,
    activa(v) { vivo = !!v; if (vivo) { medir(); despertar(); } else if (raf) { cancelAnimationFrame(raf); raf = 0; } },
    /** Para las pruebas: cuántas miniaturas ya son textura. */
    cargadas: () => tarjetas.filter((t) => t.cargada && !t.respaldo).length,
    destruir() { vivo = false; ro.disconnect(); renderer.dispose(); el.remove(); },
  };
}
