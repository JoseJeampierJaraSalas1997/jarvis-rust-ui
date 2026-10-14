// Escena A+B (spec SPEC-VISUAL-AB.md): esfera de 14k partículas en 3 capas reactiva al audio, ondas de habla y bloom,
// y el grafo REAL de memoria (v1.2, `memoria.grafo`): solo los nodos/aristas que manda el backend, con pulsos.
// La app solo le dice el estado y le da las bandas de audio; la escena no decide nada.
import * as THREE from 'three';
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js';
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js';
import {UnrealBloomPass} from 'three/addons/postprocessing/UnrealBloomPass.js';
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js';
import {fpsObjetivo, FPS} from './fotogramas.js';

export const C={bg:'#02050A',a1:'#00D4FF',a2:'#00E5B0',a3:'#0088FF',a4:'#FF4D5E',dim:'#2A4A66',edge:'#0B2A44',urg:'#FF6B4A',err:'#E8B84A',pause:'#F0A08C'};

// limitador por acumulación (v1.x; desde v1.13 el bucle espera con setTimeout y ya no lo usa: se conserva con su prueba gjs)
/*LIMITADOR-INI*/function crearLimitador(fps,tolMs){const iv=1000/fps;let acc=0,prev=-1;return{reset(){prev=-1},paso(ts){if(prev<0||ts-prev>250){prev=ts;acc=0;return true}acc+=ts-prev;prev=ts;if(acc+tolMs<iv)return false;acc-=iv;if(acc>iv)acc=0;return true}}}/*LIMITADOR-FIN*/

/**
 * opts: { contenedor, rm (reducir movimiento), low (bajo consumo), bandas(t,id) -> [graves,medios,agudos] 0..1 | null,
 *         reservaDerecha() -> px ocupados por el panel a la derecha, reservaArriba() -> px ocupados arriba (v1.4),
 *         reservaAbajo() -> px ocupados abajo (v1.8, modo reunión), alFrame(dt), alLayout() (cambió el encuadre o el grafo) }
 * Estados de escena: idle | listening | thinking | speaking | urgente | pausado | error.
 */
export function iniciarEscena(opts){
 const RM=!!opts.rm;let LOW=!!opts.low;
 let id='idle',tState=0,alCambio=null;   // alCambio: v1.13, despierta el bucle si estaba parado
 // ---------- audio → bandas con envolvente (spec §5) ----------
 const band={b:0,m:0,h:0,amp:0};
 function rawBands(t){
  const r=opts.bandas&&opts.bandas(t,id);if(r)return r;
  let g=0;if(id=='listening')g=.5;if(id=='speaking')g=1;if(id=='urgente')g=.6;if(!g)return[0,0,0];
  const syl=Math.max(0,Math.sin(t*9.3))*Math.max(0,Math.sin(t*2.1+1))**.5;
  const n=(a)=>.5+.5*Math.sin(t*a)*Math.sin(t*a*1.37+2);
  return[g*syl*(.6+.4*n(3)),g*syl*n(7),g*syl*n(17)*.8];}
 function updBands(t,dt){const AT=1-Math.exp(-dt/0.015),RL=1-Math.exp(-dt/0.080);const r=rawBands(t);
  ['b','m','h'].forEach((k,i)=>{const v=r[i]<0.04?0:r[i];band[k]+=(v-band[k])*(v>band[k]?AT:RL)});band.amp=Math.min(1,band.b*.5+band.m*.35+band.h*.15);}
 // ---------- three ----------
 const ren=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
 ren.setPixelRatio(LOW?1:Math.min(devicePixelRatio,2));ren.setSize(innerWidth,innerHeight);opts.contenedor.prepend(ren.domElement);
 ren.domElement.setAttribute('aria-hidden','true');
 ren.setClearColor(new THREE.Color(C.bg),1);
 const scene=new THREE.Scene();scene.background=new THREE.Color(C.bg);const cam=new THREE.PerspectiveCamera(45,innerWidth/innerHeight,.1,100);cam.position.set(0,0,9);
 const comp=new EffectComposer(ren);comp.addPass(new RenderPass(scene,cam));const bloom=new UnrealBloomPass(new THREE.Vector2(innerWidth,innerHeight),0.8,.4,.55);comp.addPass(bloom);comp.addPass(new OutputPass());
 bloom.enabled=!LOW;
 const root=new THREE.Group();scene.add(root);
 const U={uT:{value:0},uB:{value:new THREE.Vector3()},uAmp:{value:0},uSat:{value:1},uCol:{value:new THREE.Color(C.a1)},uCol2:{value:new THREE.Color(C.a2)},uFlash:{value:0},uPulse:{value:0},uJit:{value:0},uSize:{value:2.6},
  uCond:{value:0},uRect:{value:new THREE.Vector2(2,2)},uOff:{value:new THREE.Vector2(0,0)}};   // v1.15: condensación en el panel del centro
 // v1.15: con uCond → 1 las partículas se condensan en el marco del panel del centro (rectángulo uRect, medio ancho/alto en unidades de vista,
// desplazado uOff desde el centro de la esfera): ~60 % recorren el borde despacio (marco holográfico) y el resto queda tenue dentro.
const PVS=`attribute float layer;attribute float seed;uniform float uT,uAmp,uPulse,uJit,uSize,uCond;uniform vec3 uB;uniform vec2 uRect,uOff;varying float vL;varying float vS;varying float vK;
void main(){vec3 p=position;float bb=layer<.5?uB.x:(layer<1.5?uB.y:uB.z);
 float wob=sin(uT*1.4+seed*6.28)*0.015+sin(uT*0.22+seed*40.)*0.02;
 float pr=exp(-pow((length(p)-uPulse*3.5)*3.,2.))*step(0.01,uPulse)*0.25;
 p*=1.+wob+bb*(0.10+0.12*layer)+pr+uJit*sin(seed*90.+uT*60.)*0.03;
 vec4 mv=modelViewMatrix*vec4(p,1.);vK=1.;
 if(uCond>0.001){vec4 c0=modelViewMatrix*vec4(0.,0.,0.,1.);float s1=fract(seed*7.31+layer*.13),s2=fract(seed*13.7+layer*.37);vec2 q;
  if(s1<.6){float t=fract(s2+uT*.006*(.5+seed))*4.;q=t<1.?vec2(t*2.-1.,-1.):t<2.?vec2(1.,(t-1.)*2.-1.):t<3.?vec2(1.-(t-2.)*2.,1.):vec2(-1.,1.-(t-3.)*2.);
   q+=(vec2(fract(seed*91.7),fract(seed*53.1))-.5)*.035*(1.+bb*3.);}
  else{q=vec2(s2*2.-1.,fract(seed*31.3)*2.-1.)*.97;vK=.22;}
  vec3 tg=c0.xyz+vec3(uOff+q*uRect,0.);float e=uCond*uCond*(3.-2.*uCond);
  mv.xyz=mix(mv.xyz,tg,e);vK=mix(1.,vK,e);}
 gl_Position=projectionMatrix*mv;gl_PointSize=uSize*(1.+bb*1.5)*(8./-mv.z)*mix(1.,.72,uCond);vL=layer;vS=seed;}`;
 const PFS=`uniform vec3 uCol,uCol2;uniform float uSat,uFlash;varying float vL;varying float vS;varying float vK;
void main(){vec2 c=gl_PointCoord-.5;float d=length(c);if(d>.5)discard;float a=smoothstep(.5,0.,d)*vK;
 vec3 col=mix(uCol,uCol2,step(1.5,vL)*.7+vS*.2);col=mix(col,vec3(1.,.42,.29),uFlash);
 float g=dot(col,vec3(.3,.59,.11));col=mix(vec3(g),col,uSat);gl_FragColor=vec4(col*a,a*0.85);}`;
 const pointsMat=()=>new THREE.ShaderMaterial({uniforms:U,vertexShader:PVS,fragmentShader:PFS,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending});
 function mkPoints(arr,layers){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(arr,3));g.setAttribute('layer',new THREE.Float32BufferAttribute(layers,1));g.setAttribute('seed',new THREE.Float32BufferAttribute(layers.map(()=>Math.random()),1));return new THREE.Points(g,pointsMat());}
 const pulses=[];let pulseMesh=null;
 function buildPulses(n,color,size){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(new Float32Array(n*3),3));
  pulseMesh=new THREE.Points(g,new THREE.PointsMaterial({color,size,transparent:true,blending:THREE.AdditiveBlending,depthWrite:false,sizeAttenuation:true}));root.add(pulseMesh);for(let i=0;i<n;i++)pulses.push({e:-1,t:0,v:1});}
 function spawnPulse(path){const p=pulses.find(p=>p.e<0);if(p){p.e=0;p.t=0;p.path=path;p.v=.8+Math.random()*.8}}
 function stepPulses(dt){const a=pulseMesh.geometry.attributes.position;pulses.forEach((p,i)=>{if(p.e<0){a.setXYZ(i,0,0,-999);return}p.t+=dt*p.v*1.4*Math.max(1,(p.path.length-1)*.5);
  const P=p.path,seg=Math.floor(p.t);if(seg>=P.length-1){p.e=-1;a.setXYZ(i,0,0,-999);return}const v=P[seg].clone().lerp(P[seg+1],p.t-seg);a.setXYZ(i,v.x,v.y,v.z)});a.needsUpdate=true;}
 function lowIdx(g,on,frac=.3){const n=g.attributes.position.count;if(!on){g.setIndex(null);g.setDrawRange(0,Infinity);return}const ix=[];for(let i=0;i<n;i++)if((i*7919%100)<frac*100)ix.push(i);g.setIndex(ix);g.setDrawRange(0,Infinity);}
 function fib(n,r,jit){const a=[];for(let i=0;i<n;i++){const y=1-2*(i+.5)/n,rr=Math.sqrt(1-y*y),th=i*2.39996;const k=r*(1+(Math.random()-.5)*jit);a.push(Math.cos(th)*rr*k,y*k,Math.sin(th)*rr*k)}return a}
 function ringsFX(color,base){const g=new THREE.Group();const rs=[];for(let i=0;i<3;i++){const m=new THREE.Mesh(new THREE.RingGeometry(1,1.02,128),new THREE.MeshBasicMaterial({color,transparent:true,opacity:0,blending:THREE.AdditiveBlending,depthWrite:false,side:2}));g.add(m);rs.push(m)}root.add(g);
  return(t,on,amp)=>{rs.forEach((m,i)=>{const ph=((t*.6+i/3)%1);m.scale.setScalar(base*(1+ph*1.2));m.material.opacity=on?(1-ph)*.5*(.4+amp):Math.max(0,m.material.opacity-.03)})};}

 // ---- A: esfera de partículas (3 capas, 14k) ----
 const pos=[],lay=[];[[3000,1.0,.25,0],[5000,1.6,.06,1],[6000,2.05,.02,2]].forEach(([n,r,j,l])=>{const a=fib(n,r,j);pos.push(...a);for(let i=0;i<n;i++)lay.push(l)});
 const P=mkPoints(pos,lay);root.add(P);
 // ---- B: grafo REAL de memoria (memoria.grafo): «yo» en el núcleo, el resto en anillos alrededor ----
 // Disposición determinista (mismo grafo → mismas posiciones): un sector angular por tipo, en el plano de la
 // pantalla (no rota) para que las etiquetas no bailen; con muchos nodos se reparten en 2–3 anillos.
 const TIPOS={yo:{col:'#E6FBFF',forma:'yo',tam:.5},proyecto:{col:'#B48CFF',forma:'hex',tam:.3},skill:{col:'#FFC24A',forma:'rombo',tam:.24},
  sesion:{col:'#6FA8FF',forma:'cuadro',tam:.2},dato:{col:C.a2,forma:'circulo',tam:.22},tarea:{col:'#FF8A5B',forma:'tri',tam:.24},
  tema:{col:'#FF6FB5',forma:'estrella',tam:.24},persona:{col:'#9BE36B',forma:'persona',tam:.22},documento:{col:'#C9D6DF',forma:'doc',tam:.2},   // v1.9: estudio de carpetas
  especialista:{col:'#8FB4FF',forma:'equipo',tam:.3},   // v1.13: equipo (cada nodo con su color: n.color)
  pagina:{col:'#4FC8FF',forma:'globo',tam:.2}};   // v1.18: páginas que navegaste (junto a sus temas)
 const ORDEN=['especialista','proyecto','tarea','tema','pagina','skill','sesion','dato','documento','persona'];   // sectores en sentido horario desde arriba (v1.4: tareas junto a sus proyectos)
 const RS=2.12;                                      // las aristas de «yo» salen de la superficie de la esfera
 const texForma={};
 function formaTex(f){if(texForma[f])return texForma[f];const c=document.createElement('canvas');c.width=c.height=64;const x=c.getContext('2d');
  const g=x.createRadialGradient(32,32,0,32,32,32);g.addColorStop(0,'rgba(255,255,255,.55)');g.addColorStop(.45,'rgba(255,255,255,.12)');g.addColorStop(1,'rgba(255,255,255,0)');x.fillStyle=g;x.fillRect(0,0,64,64);
  x.fillStyle='#fff';x.strokeStyle='#fff';x.lineWidth=3;x.beginPath();
  if(f=='circulo')x.arc(32,32,10,0,7);
  else if(f=='rombo'){x.moveTo(32,19);x.lineTo(45,32);x.lineTo(32,45);x.lineTo(19,32);x.closePath()}
  else if(f=='cuadro')x.rect(22,22,20,20);
  else if(f=='tri'){x.moveTo(32,18);x.lineTo(45,43);x.lineTo(19,43);x.closePath()}
  else if(f=='hex'){for(let i=0;i<6;i++){const a=i/6*Math.PI*2+Math.PI/6;x.lineTo(32+Math.cos(a)*13,32+Math.sin(a)*13)}x.closePath()}
  else if(f=='estrella'){for(let i=0;i<10;i++){const a=i/10*Math.PI*2-Math.PI/2,r=i%2?6:14;x.lineTo(32+Math.cos(a)*r,32+Math.sin(a)*r)}x.closePath()}
  else if(f=='persona'){x.arc(32,24,6.5,0,7);x.moveTo(20,45);x.arc(32,45,12,Math.PI,0)}
  else if(f=='doc'){x.moveTo(23,18);x.lineTo(36,18);x.lineTo(42,24);x.lineTo(42,46);x.lineTo(23,46);x.closePath()}
  else if(f=='globo'){x.arc(32,32,12,0,7);x.stroke();x.beginPath();x.lineWidth=2.2;x.moveTo(20,32);x.lineTo(44,32);x.ellipse(32,32,5,12,0,0,7);x.stroke();x.beginPath();x.arc(32,32,3.5,0,7)}
  else if(f=='equipo'){x.arc(32,32,13,0,7);x.stroke();x.beginPath();x.arc(32,28,4.5,0,7);x.moveTo(23.5,40);x.arc(32,40,8.5,Math.PI,0)}
  if(f=='yo'){x.arc(32,32,15,0,7);x.stroke();x.beginPath();x.arc(32,32,6,0,7);x.fill()}else x.fill();
  return texForma[f]=new THREE.CanvasTexture(c);}
 const G={grupo:new THREE.Group(),nodos:[],idx:new Map(),aristas:[],R:0,hover:null,vecinos:new Set(),eg:null,ecol:null,guias:[]};
 root.add(G.grupo);
 // v1.15: condensación de la esfera en el panel del centro (cond.obj 0|1; transición ~0,7 s, inmediata con «reducir animaciones»)
 const cond={v:0,obj:0,w:0,h:0,x:0,y:0};
 function disponer(nodos){
  const otros=nodos.filter(n=>n.tipo!='yo');const N=otros.length;const pos=new Map();let rmax=0;
  nodos.filter(n=>n.tipo=='yo').forEach(n=>pos.set(n.id,new THREE.Vector3(0,0,0)));
  if(!N)return{pos,rmax};
  const grupos=ORDEN.map(t=>otros.filter(n=>n.tipo==t)).filter(g=>g.length);
  const gap=grupos.length>1?.22:0,peso=g=>Math.max(g.length,Math.min(3,N/4));const tot=grupos.reduce((s,g)=>s+peso(g),0);
  const libre=Math.PI*2-gap*grupos.length;let a0=Math.PI/2+gap/2;
  const R0=2.62,PASO=.5;
  grupos.forEach(g=>{const span=libre*peso(g)/tot;const n=g.length;
   const sep=span/n*R0;const k=sep>.62?1:(sep>.34?2:3);const radios=k==1?[2.95]:k==2?[R0,R0+PASO]:[R0,R0+PASO*.9,R0+PASO*1.8];
   g.forEach((nd,i)=>{const a=a0-span*(i+.5)/n;const r=radios[i%k];rmax=Math.max(rmax,r);pos.set(nd.id,new THREE.Vector3(Math.cos(a)*r,Math.sin(a)*r,0))});
   a0-=span+gap;});
  return{pos,rmax};}
 function limpiarGrafo(){G.grupo.clear();G.nodos=[];G.idx.clear();G.aristas=[];G.eg=null;G.ecol=null;G.guias=[];}
 function setGrafo(g){
  const antes=new Set(G.nodos.map(n=>n.id));const habia=G.nodos.length>0;
  G.grupo.traverse(o=>{o.geometry&&o.geometry.dispose();o.material&&o.material.dispose()});
  limpiarGrafo();
  if(!g||!g.nodos||!g.nodos.length){G.R=0;encuadre();return}
  const {pos,rmax}=disponer(g.nodos);G.R=rmax;
  g.nodos.forEach(n=>{const T0=TIPOS[n.tipo]||TIPOS.dato;const T=n.tipo=='especialista'&&/^#[0-9a-f]{6}$/i.test(n.color||'')?{...T0,col:n.color}:T0;
   const s=new THREE.Sprite(new THREE.SpriteMaterial({map:formaTex(T.forma),color:new THREE.Color(T.col),blending:THREE.AdditiveBlending,depthWrite:false,depthTest:false,transparent:true}));
   s.position.copy(pos.get(n.id));s.scale.setScalar(T.tam);s.renderOrder=5;G.grupo.add(s);
   const nd={id:n.id,tipo:n.tipo,p:s.position,s,T,nuevo:habia&&!antes.has(n.id)?1:0,fase:(G.nodos.length*1.7)%6.28,ar:[]};G.idx.set(n.id,G.nodos.length);G.nodos.push(nd);});
  // aristas: desde «yo» rectas que salen de la superficie; entre otros nodos, curvas que rodean la esfera
  const P3=[],COL=[];
  (g.aristas||[]).forEach(e=>{const ia=G.idx.get(e.de),ib=G.idx.get(e.a);if(ia==null||ib==null)return;
   let A=G.nodos[ia],B=G.nodos[ib];if(B.tipo=='yo'){[A,B]=[B,A]}
   let pts;
   if(A.tipo=='yo')pts=[B.p.clone().normalize().multiplyScalar(RS),B.p.clone()];
   else{// arco «orbital»: interpola ángulo y radio por el camino corto, abombado hacia fuera
    const ra=A.p.length(),rb=B.p.length(),ta=Math.atan2(A.p.y,A.p.x);let d=Math.atan2(B.p.y,B.p.x)-ta;
    while(d>Math.PI)d-=Math.PI*2;while(d<-Math.PI)d+=Math.PI*2;
    const n=Math.max(6,Math.ceil(Math.abs(d)/.1)),bump=Math.min(.42,.1+Math.abs(d)*.11);pts=[];
    for(let i=0;i<=n;i++){const f=i/n,a=ta+d*f,r=ra+(rb-ra)*f+bump*Math.sin(Math.PI*f);pts.push(new THREE.Vector3(Math.cos(a)*r,Math.sin(a)*r,0))}}
   const ar={a:G.nodos.indexOf(A),b:G.nodos.indexOf(B),v0:P3.length,pts,yo:A.tipo=='yo',heat:0,cA:new THREE.Color(A.tipo=='yo'?B.T.col:A.T.col),cB:new THREE.Color(B.T.col)};
   for(let i=0;i<pts.length-1;i++)P3.push(pts[i],pts[i+1]);ar.nv=P3.length-ar.v0;G.aristas.push(ar);A.ar.push(ar);B.ar.push(ar);});
  if(P3.length){const eg=new THREE.BufferGeometry().setFromPoints(P3);G.ecol=new Float32Array(P3.length*3);eg.setAttribute('color',new THREE.BufferAttribute(G.ecol,3));G.eg=eg;
   const ls=new THREE.LineSegments(eg,new THREE.LineBasicMaterial({vertexColors:true,transparent:true,blending:THREE.AdditiveBlending,depthWrite:false}));ls.renderOrder=4;G.grupo.add(ls);}
  // guías: anillos muy tenues en los radios usados
  [...new Set([...pos.values()].map(v=>+v.length().toFixed(2)).filter(r=>r>0))].forEach(r=>{const m=new THREE.Mesh(new THREE.RingGeometry(r-.004,r+.004,160),new THREE.MeshBasicMaterial({color:C.a1,transparent:true,opacity:.07,blending:THREE.AdditiveBlending,depthWrite:false}));G.grupo.add(m);G.guias.push(m)});
  setHover(G.hover&&G.idx.has(G.hover)?G.hover:null);
  G.nodos.forEach(n=>{if(n.nuevo)n.ar.forEach(a=>{if(a.yo)spawnPulse(a.pts)})});
  encuadre();}
 function setHover(id){G.hover=id;G.vecinos=new Set();if(id!=null){const n=G.nodos[G.idx.get(id)];if(n)n.ar.forEach(a=>{G.vecinos.add(G.nodos[a.a].id);G.vecinos.add(G.nodos[a.b].id)})}}
 buildPulses(160,C.a2,.11);
 const rings=ringsFX(C.a3,2.1);let rot=0;const ca=new THREE.Color(),cb=new THREE.Color(),cErr=new THREE.Color(C.err),cGris=new THREE.Color('#8A9AA6');
 function update(dt,t,b,mot){
  const tgt={idle:.05,listening:.03,thinking:.12,speaking:.07,urgente:.09,error:0,pausado:0}[id]??.05;rot+=dt*tgt;P.rotation.y=rot;P.rotation.x=Math.sin(t*.1)*.1;
  const br=id=='idle'?.03*Math.sin(t*Math.PI*2/4.5):0;P.scale.setScalar(1+br+b.amp*.06);
  U.uCol.value.set(id=='error'?C.err:(id=='listening'?C.a2:C.a1));U.uCol2.value.set(id=='speaking'?C.a3:C.a2);
  const AR=G.aristas,PZ=id=='pausado',ER=id=='error';
  if(AR.length){
   if(id=='thinking'&&mot){if(Math.random()<.5)AR[Math.random()*AR.length|0].heat=1;if(Math.random()<.12)spawnPulse(AR[Math.random()*AR.length|0].pts)}
   if(id=='listening')AR.forEach(a=>{if(a.yo)a.heat=Math.max(a.heat,b.amp*.8)});
   if(id=='speaking'&&mot&&Math.random()<b.amp*.5){const a=AR[Math.random()*AR.length|0];if(a.yo)spawnPulse(a.pts)}
  }
  const hv=G.hover!=null;
  AR.forEach(a=>{if(dt)a.heat*=0.93;const foco=hv&&(G.nodos[a.a].id==G.hover||G.nodos[a.b].id==G.hover);
   const base=hv?(foco?.95:.07):(a.yo?.26:.3);const k=Math.min(1,base+a.heat*.6);
   for(let i=0;i<a.nv;i++){const f=a.nv>1?i/(a.nv-1):0;ca.copy(a.cA).lerp(a.cB,f);if(ER)ca.lerp(cErr,.7);if(PZ)ca.lerp(cGris,.8);
    if(a.yo)ca.multiplyScalar(.35+.65*f);ca.multiplyScalar(k);G.ecol.set([ca.r,ca.g,ca.b],(a.v0+i)*3)}});
  if(G.eg)G.eg.attributes.color.needsUpdate=true;
  G.nodos.forEach(n=>{if(n.nuevo>0)n.nuevo=Math.max(0,n.nuevo-dt*.35);const foco=!hv||n.id==G.hover||G.vecinos.has(n.id);
   const lat=mot?1+.06*Math.sin(t*1.3+n.fase):1;const big=n.id==G.hover?1.45:1;const amp=n.tipo=='yo'?1+b.amp*.6:1;
   n.s.scale.setScalar(n.T.tam*lat*big*amp*(1+n.nuevo*1.6));
   cb.set(n.T.col);if(ER)cb.lerp(cErr,.6);if(PZ)cb.lerp(cGris,.8);n.s.material.color.copy(cb);n.s.material.opacity=(foco?1:.3)*(PZ?.5:1);});
  G.guias.forEach(m=>m.material.opacity=hv?.04:.07);
  rings(t,id=='speaking'&&mot&&cond.v<.2,b.amp);}
 // ---------- encuadre: la escena se centra en el hueco que deja el panel ----------
 function encuadre(){
  cam.aspect=innerWidth/innerHeight;cam.updateProjectionMatrix();ren.setSize(innerWidth,innerHeight);comp.setSize(innerWidth,innerHeight);
  const visH=2*9*Math.tan(THREE.MathUtils.degToRad(22.5)),visW=visH*cam.aspect;
  const res=Math.min(innerWidth*.6,(opts.reservaDerecha&&opts.reservaDerecha())||0);const libre=innerWidth-res;
  // v1.4: franja ocupada arriba (tira de la delegación en curso): la escena se encoge y baja para no quedar debajo
  const arr=Math.min(innerHeight*.4,(opts.reservaArriba&&opts.reservaArriba())||0);
  // v1.8: franja ocupada abajo (panel del modo reunión): la esfera se encoge y sube a la franja libre de arriba
  const abj=Math.min(innerHeight*.8-arr,(opts.reservaAbajo&&opts.reservaAbajo())||0);const fH=Math.max(.12,(innerHeight-arr-abj)/innerHeight);
  // con grafo: anillos + margen para las etiquetas (≈1,4 u a cada lado); sin grafo, solo la esfera
  const ext=G.R?[2*G.R+2.9,2*G.R+1.2]:[8.2,7.4];
  const s=Math.min(1,(libre/innerWidth*visW)/ext[0],visH*fH/ext[1]);
  root.scale.setScalar(s);root.position.set(((libre/2)/innerWidth-.5)*visW,-.15*s-((arr-abj)/2)/innerHeight*visH,0);root.updateMatrixWorld(true);
  if(cond.obj||cond.v)rectCond();opts.alLayout&&opts.alLayout();alCambio&&alCambio();}
 // posiciones en píxeles CSS de los nodos (para etiquetas, tooltip y hover en el DOM)
 const vtmp=new THREE.Vector3();
 function aPantalla(v){vtmp.copy(v).applyMatrix4(root.matrixWorld).project(cam);return{x:(vtmp.x+1)/2*innerWidth,y:(1-vtmp.y)/2*innerHeight}}
 function posiciones(){return G.nodos.map(n=>({id:n.id,tipo:n.tipo,...aPantalla(n.p)}))}
 function centro(){const c=aPantalla(new THREE.Vector3(0,0,0)),e=aPantalla(new THREE.Vector3(2.05,0,0));return{x:c.x,y:c.y,r:Math.abs(e.x-c.x)}}
 addEventListener('resize',encuadre);encuadre();
 // ---------- bucle ----------
 function rectCond(){const visH=2*9*Math.tan(THREE.MathUtils.degToRad(22.5)),k=visH/innerHeight,c=aPantalla(new THREE.Vector3(0,0,0));
  U.uRect.value.set(cond.w/2*k,cond.h/2*k);U.uOff.value.set((cond.x-c.x)*k,-(cond.y-c.y)*k);}
 const clock=new THREE.Clock();let t=0,lastAmp=0,peakT=9,frames=0,fpsT=0,lite=false;
 function loop(){const dt=Math.min(clock.getDelta(),.05);
  if(id!='pausado')t+=dt;tState+=dt;updBands(t,Math.max(dt,1/240));
  const k=1-Math.exp(-dt/0.2*3);
  U.uSat.value+=((id=='pausado'?.3:1)-U.uSat.value)*k;
  U.uFlash.value=id=='urgente'?Math.max(0,1-tState/0.6)+.35:Math.max(0,U.uFlash.value-dt*3);
  U.uPulse.value=0;
  if(id=='speaking'&&band.amp-lastAmp>0.08&&peakT>0.35)peakT=0;peakT+=dt;if(id=='speaking'&&peakT<.35)U.uPulse.value=peakT/.35;lastAmp=band.amp;
  U.uT.value=t;U.uB.value.set(band.b,band.m,band.h);U.uAmp.value=band.amp;
  if(cond.v!==cond.obj){cond.v=RM?cond.obj:cond.v+Math.sign(cond.obj-cond.v)*Math.min(Math.abs(cond.obj-cond.v),dt/0.7);}U.uCond.value=cond.v;
  const mot=RM?0:1;
  update(dt*mot*(id=='pausado'?0:1),t,band,mot);
  stepPulses(dt*mot);
  frames++;fpsT+=dt;if(fpsT>2){const f=frames/fpsT;frames=0;fpsT=0;if(fpsObj>=58&&f<40&&!lite&&!LOW){lite=true;P.geometry.setDrawRange(0,5000)}}
  comp.render();opts.alFrame&&opts.alFrame(dt);}
 // v1.13 (consumo): fotogramas según el estado y la ventana (fotogramas.js). Por debajo de 58 fps NO se pide requestAnimationFrame en
 // cada refresco (el bucle ni se despierta): se espera con setTimeout hasta el siguiente fotograma y solo entonces se pide uno. 0 fps = bucle parado con el último fotograma quieto. Tras cada cambio (estado, grafo, encuadre,
 // resaltado, ventana) se sigue pintando ASENTAR ms a ritmo de reposo para que las transiciones terminen antes de parar.
 const ASENTAR=1500;const ven={foco:true,oculta:false,quieto:false,visible:!document.hidden};let fpsObj=-1,rafId=0,tId=0,hasta=0,ult=0;
 const objetivo=()=>{const f=fpsObjetivo({estado:id,foco:ven.foco,visible:ven.visible,rm:RM,low:LOW,quieto:ven.quieto});return f>0||!ven.visible?f:(performance.now()<hasta?FPS.reposo:0)};
 const pidiendo=()=>rafId||tId;
 function parar(){if(rafId)cancelAnimationFrame(rafId);if(tId)clearTimeout(tId);rafId=tId=0}
 function programar(){const f=fpsObj;if(f<=0||pidiendo())return;
  if(f>=58){rafId=requestAnimationFrame(run);return}
  const espera=Math.max(0,1000/f-(performance.now()-ult)-3);   // −3 ms: el rAF que sigue cae en el próximo refresco
  tId=setTimeout(()=>{tId=0;rafId=requestAnimationFrame(run)},espera);}
 function run(){rafId=0;const f=objetivo();if(f!==fpsObj)fijarFps(f);if(f<=0)return;ult=performance.now();loop();programar();}
 function fijarFps(f){if(f===fpsObj)return;const antes=fpsObj;fpsObj=f;frames=0;fpsT=0;opts.alFps&&opts.alFps(f,antes);
  if(f<=0){parar();return}
  if(antes<=0)clock.getDelta();
  if(tId&&f>=58){parar()}   // de lento a 60: no esperar al temporizador
  programar();}
 function replanificar(asentar){if(asentar&&ven.visible)hasta=performance.now()+ASENTAR;fijarFps(objetivo());programar();}
 document.addEventListener('visibilitychange',()=>{ven.visible=!document.hidden&&!ven.oculta;replanificar(true)});
 alCambio=()=>replanificar(true);replanificar(true);
 return{
  setEstado(n){if(n!==id){id=n;tState=0;replanificar(true)}},
  /** v1.13: foco / visibilidad de la ventana (app.js: eventos de Tauri y del documento) y «quieto» (nadie toca la app). */
  setVentana({foco,oculta,quieto}){const k=()=>ven.foco+'/'+ven.visible+'/'+ven.quieto,a=k();if(foco!=null)ven.foco=!!foco;if(oculta!=null)ven.oculta=!!oculta;if(quieto!=null)ven.quieto=!!quieto;
   ven.visible=!document.hidden&&!ven.oculta;if(a!==k())replanificar(quieto==null)},
  /** v1.13: pinta unos fotogramas aunque esté parada (p. ej. cambió algo que se ve). */
  despertar(){replanificar(true)},
  get fps(){return fpsObj},
  get estado(){return id},
  get amp(){return band.amp},
  encuadre,
  setGrafo,posiciones,centro,
  resaltar(id,extra){setHover(id);if(id!=null&&extra)for(const x of extra)if(G.idx.has(x))G.vecinos.add(x);replanificar(true)},
  /** v1.15: condensa las partículas en el marco de un panel de w×h px centrado en (x, y) px (on=false: vuelve a la esfera). */
  condensar(on,r){if(r){cond.w=r.w;cond.h=r.h;cond.x=r.x;cond.y=r.y;rectCond()}cond.obj=on?1:0;replanificar(true)},
  get condensada(){return cond.v},
  setLow(on){LOW=on;bloom.enabled=!on;ren.setPixelRatio(on?1:Math.min(devicePixelRatio,2));encuadre();lowIdx(P.geometry,on);replanificar(true)}};
}
