// Escena A+B (spec SPEC-VISUAL-AB.md, builder B.AB del prototipo): esfera de 14k partículas en 3 capas,
// 4 órbitas con satélites, grafo de memoria en 4 clústeres, pulsos, ondas de habla y bloom.
// La app solo le dice el estado y le da las bandas de audio; la escena no decide nada.
import * as THREE from 'three';
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js';
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js';
import {UnrealBloomPass} from 'three/addons/postprocessing/UnrealBloomPass.js';
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js';

export const C={bg:'#02050A',a1:'#00D4FF',a2:'#00E5B0',a3:'#0088FF',a4:'#FF4D5E',dim:'#2A4A66',edge:'#0B2A44',urg:'#FF6B4A',err:'#E8B84A',pause:'#F0A08C'};

/*LIMITADOR-INI*/function crearLimitador(fps,tolMs){const iv=1000/fps;let acc=0,prev=-1;return{reset(){prev=-1},paso(ts){if(prev<0||ts-prev>250){prev=ts;acc=0;return true}acc+=ts-prev;prev=ts;if(acc+tolMs<iv)return false;acc-=iv;if(acc>iv)acc=0;return true}}}/*LIMITADOR-FIN*/

/**
 * opts: { contenedor, rm (reducir movimiento), low (bajo consumo), bandas(t,id) -> [graves,medios,agudos] 0..1 | null,
 *         reservaDerecha() -> px ocupados por el panel a la derecha, alFrame(dt) }
 * Estados de escena: idle | listening | thinking | speaking | urgente | pausado | error.
 */
export function iniciarEscena(opts){
 const RM=!!opts.rm;let LOW=!!opts.low;
 let id='idle',tState=0;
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
 const U={uT:{value:0},uB:{value:new THREE.Vector3()},uAmp:{value:0},uSat:{value:1},uCol:{value:new THREE.Color(C.a1)},uCol2:{value:new THREE.Color(C.a2)},uFlash:{value:0},uPulse:{value:0},uJit:{value:0},uSize:{value:2.6}};
 const PVS=`attribute float layer;attribute float seed;uniform float uT,uAmp,uPulse,uJit,uSize;uniform vec3 uB;varying float vL;varying float vS;
void main(){vec3 p=position;float bb=layer<.5?uB.x:(layer<1.5?uB.y:uB.z);
 float wob=sin(uT*1.4+seed*6.28)*0.015+sin(uT*0.22+seed*40.)*0.02;
 float pr=exp(-pow((length(p)-uPulse*3.5)*3.,2.))*step(0.01,uPulse)*0.25;
 p*=1.+wob+bb*(0.10+0.12*layer)+pr+uJit*sin(seed*90.+uT*60.)*0.03;
 vec4 mv=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*mv;gl_PointSize=uSize*(1.+bb*1.5)*(8./-mv.z);vL=layer;vS=seed;}`;
 const PFS=`uniform vec3 uCol,uCol2;uniform float uSat,uFlash;varying float vL;varying float vS;
void main(){vec2 c=gl_PointCoord-.5;float d=length(c);if(d>.5)discard;float a=smoothstep(.5,0.,d);
 vec3 col=mix(uCol,uCol2,step(1.5,vL)*.7+vS*.2);col=mix(col,vec3(1.,.42,.29),uFlash);
 float g=dot(col,vec3(.3,.59,.11));col=mix(vec3(g),col,uSat);gl_FragColor=vec4(col*a,a*0.85);}`;
 const pointsMat=()=>new THREE.ShaderMaterial({uniforms:U,vertexShader:PVS,fragmentShader:PFS,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending});
 function mkPoints(arr,layers){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(arr,3));g.setAttribute('layer',new THREE.Float32BufferAttribute(layers,1));g.setAttribute('seed',new THREE.Float32BufferAttribute(layers.map(()=>Math.random()),1));return new THREE.Points(g,pointsMat());}
 const lineMat=(c,o)=>new THREE.LineBasicMaterial({color:c,transparent:true,opacity:o,blending:THREE.AdditiveBlending,depthWrite:false});
 const pulses=[];let pulseMesh=null;
 function buildPulses(n,color,size){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(new Float32Array(n*3),3));
  pulseMesh=new THREE.Points(g,new THREE.PointsMaterial({color,size,transparent:true,blending:THREE.AdditiveBlending,depthWrite:false,sizeAttenuation:true}));root.add(pulseMesh);for(let i=0;i<n;i++)pulses.push({e:-1,t:0,v:1});}
 function spawnPulse(path){const p=pulses.find(p=>p.e<0);if(p){p.e=0;p.t=0;p.path=path;p.v=.8+Math.random()*.8}}
 function stepPulses(dt){const a=pulseMesh.geometry.attributes.position;pulses.forEach((p,i)=>{if(p.e<0){a.setXYZ(i,0,0,-999);return}p.t+=dt*p.v*1.6;
  const P=p.path,seg=Math.floor(p.t);if(seg>=P.length-1){p.e=-1;a.setXYZ(i,0,0,-999);return}const v=P[seg].clone().lerp(P[seg+1],p.t-seg);a.setXYZ(i,v.x,v.y,v.z)});a.needsUpdate=true;}
 function sprite(color,s){const c=document.createElement('canvas');c.width=c.height=64;const x=c.getContext('2d');const g=x.createRadialGradient(32,32,0,32,32,32);g.addColorStop(0,'#fff');g.addColorStop(.25,color);g.addColorStop(1,'rgba(0,0,0,0)');x.fillStyle=g;x.fillRect(0,0,64,64);
  const m=new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(c),blending:THREE.AdditiveBlending,depthWrite:false,transparent:true}));m.scale.setScalar(s);return m;}
 function lowIdx(g,on,frac=.3){const n=g.attributes.position.count;if(!on){g.setIndex(null);g.setDrawRange(0,Infinity);return}const ix=[];for(let i=0;i<n;i++)if((i*7919%100)<frac*100)ix.push(i);g.setIndex(ix);g.setDrawRange(0,Infinity);}
 function textSprite(txt,color){const c=document.createElement('canvas');c.width=256;c.height=48;const x=c.getContext('2d');x.font='600 22px "IBM Plex Mono",ui-monospace,monospace';x.fillStyle=color;x.textAlign='center';x.fillText(txt,128,32);
  const m=new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(c),transparent:true,depthWrite:false,opacity:.75}));m.scale.set(1.3,.24,1);return m;}
 function fib(n,r,jit){const a=[];for(let i=0;i<n;i++){const y=1-2*(i+.5)/n,rr=Math.sqrt(1-y*y),th=i*2.39996;const k=r*(1+(Math.random()-.5)*jit);a.push(Math.cos(th)*rr*k,y*k,Math.sin(th)*rr*k)}return a}
 function ellipse(rx,ry,n=128){const p=[];for(let i=0;i<=n;i++){const a=i/n*Math.PI*2;p.push(new THREE.Vector3(Math.cos(a)*rx,0,Math.sin(a)*ry))}return p}
 function ringsFX(color,base){const g=new THREE.Group();const rs=[];for(let i=0;i<3;i++){const m=new THREE.Mesh(new THREE.RingGeometry(1,1.02,128),new THREE.MeshBasicMaterial({color,transparent:true,opacity:0,blending:THREE.AdditiveBlending,depthWrite:false,side:2}));g.add(m);rs.push(m)}root.add(g);
  return(t,on,amp)=>{rs.forEach((m,i)=>{const ph=((t*.6+i/3)%1);m.scale.setScalar(base*(1+ph*1.2));m.material.opacity=on?(1-ph)*.5*(.4+amp):Math.max(0,m.material.opacity-.03)})};}

 // ---- A: esfera de partículas (3 capas, 14k) + órbitas ----
 const pos=[],lay=[];[[3000,1.0,.25,0],[5000,1.6,.06,1],[6000,2.05,.02,2]].forEach(([n,r,j,l])=>{const a=fib(n,r,j);pos.push(...a);for(let i=0;i<n;i++)lay.push(l)});
 const P=mkPoints(pos,lay);root.add(P);
 const orbs=[];[[2.6,.35,.2],[3.0,-.5,-.3],[3.4,1.2,.1],[2.3,-1.1,.6]].forEach(([rx,tx,tz],i)=>{const g=new THREE.Group();g.rotation.set(tx,0,tz);const pts=ellipse(rx,rx*.85);g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),lineMat(C.dim,.35)));
  const sats=[];for(let k=0;k<3;k++){const s=sprite(C.a4,.16);g.add(s);sats.push(s)}root.add(g);orbs.push({g,pts,sats,rx,sp:[.35,.25,.18,.3][i],ph:0})});
 // ---- B: grafo de memoria (núcleo + 4 clústeres) ----
 const CL=[['núcleo',[0,0,0],1,0],['memorias · engram',[-2.3,1.75,.3],22,.75],['herramientas',[2.45,1.45,-.2],16,.65],['proyectos',[-2.25,-1.8,.4],18,.7],['personas',[2.3,-1.75,.2],12,.6]];
 const nodes=[];CL.forEach(([n,c,k,r],ci)=>{const ctr=new THREE.Vector3(...c);for(let i=0;i<k;i++)nodes.push({p:i?ctr.clone().add(new THREE.Vector3().randomDirection().multiplyScalar(Math.random()**.6*r)):ctr.clone(),c:ci,hub:i==0})});
 for(let it=0;it<60;it++)for(let i=1;i<nodes.length;i++)for(let j=i+1;j<nodes.length;j++){const d=nodes[i].p.clone().sub(nodes[j].p);const l=d.length();if(l<.3){d.multiplyScalar((.3-l)*.5/l);if(!nodes[i].hub)nodes[i].p.add(d);if(!nodes[j].hub)nodes[j].p.sub(d)}}
 const edges=[];nodes.forEach((a,i)=>{if(!i)return;nodes.map((b,j)=>[a.p.distanceTo(b.p),j]).filter(x=>x[1]&&x[1]!=i&&nodes[x[1]].c==a.c).sort((x,y)=>x[0]-y[0]).slice(0,3).forEach(([d,j])=>{if(j>i)edges.push([i,j])})});
 nodes.forEach((a,i)=>{if(!i||a.hub)return;let best=-1,bd=1e9;for(let j=1;j<i;j++)if(nodes[j].c==a.c){const d=a.p.distanceTo(nodes[j].p);if(d<bd){bd=d;best=j}}if(best>0&&!edges.some(e=>e[0]==best&&e[1]==i))edges.push([best,i])});
 const hubIdx=CL.map((c,ci)=>nodes.findIndex(n=>n.c==ci&&n.hub));hubIdx.slice(1).forEach(h=>edges.push([0,h]));
 edges.push([hubIdx[1],hubIdx[3]],[hubIdx[2],hubIdx[4]]);
 const adj=nodes.map(()=>[]);edges.forEach(([a,b])=>{adj[a].push(b);adj[b].push(a)});
 const ep=[];edges.forEach(([a,b])=>{const pb=nodes[b].p;const pa=a==0?pb.clone().normalize().multiplyScalar(2.05):nodes[a].p;ep.push(pa,pb)});
 const eg=new THREE.BufferGeometry().setFromPoints(ep);const ecol=new Float32Array(ep.length*3);eg.setAttribute('color',new THREE.BufferAttribute(ecol,3));
 root.add(new THREE.LineSegments(eg,new THREE.LineBasicMaterial({vertexColors:true,transparent:true,blending:THREE.AdditiveBlending,depthWrite:false})));
 const npos=[],nl=[];nodes.forEach((n,i)=>{if(!i)return;for(let k=0;k<8;k++){const q=n.p.clone().add(new THREE.Vector3().randomDirection().multiplyScalar(.035));npos.push(q.x,q.y,q.z);nl.push(1)}});
 const NP=mkPoints(npos,nl);root.add(NP);
 const hubs=hubIdx.slice(1).map(h=>{const s=sprite(C.a1,.3);s.position.copy(nodes[h].p);root.add(s);return s});
 const labs=CL.slice(1).map(([n],i)=>{const s=textSprite(n,C.a1);s.position.copy(nodes[hubIdx[i+1]].p).add(new THREE.Vector3(0,.95,0));root.add(s);return s});
 buildPulses(300,C.a2,.12);
 const surf=v=>v.clone().normalize().multiplyScalar(2.05);
 const errNode=sprite(C.err,.4);errNode.position.copy(nodes[hubIdx[2]].p);root.add(errNode);errNode.visible=false;
 const heat=new Float32Array(edges.length);const rings=ringsFX(C.a3,2.1);let rot=0,orbSp=1;const ca=new THREE.Color(),cb=new THREE.Color();
 const walk=(n)=>{let x=0;const r=[];for(let s=0;s<n;s++){const nx=adj[x][Math.random()*adj[x].length|0];r.push(x==0?surf(nodes[nx].p):nodes[x].p);x=nx}r.push(nodes[x].p);return r};
 function update(dt,t,b,mot){
  const tgt={idle:.05,listening:.03,thinking:.12,speaking:.07,urgente:.09,error:0,pausado:0}[id]??.05;rot+=dt*tgt;P.rotation.y=rot;P.rotation.x=Math.sin(t*.1)*.1;
  const br=id=='idle'?.03*Math.sin(t*Math.PI*2/4.5):0;P.scale.setScalar(1+br+b.amp*.06);
  U.uCol.value.set(id=='error'?C.err:(id=='listening'?C.a2:C.a1));U.uCol2.value.set(id=='speaking'?C.a3:C.a2);
  orbSp+=((id=='listening'?.25:id=='error'?0:1)-orbSp)*.05;
  orbs.forEach(o=>{o.ph+=dt*o.sp*orbSp;o.sats.forEach((s,k)=>{const a=o.ph+k*2.1;s.position.set(Math.cos(a)*o.rx,0,Math.sin(a)*o.rx*.85)})});
  if(id=='thinking'&&mot){for(let k=0;k<4;k++)heat[Math.random()*edges.length|0]=1;if(Math.random()<.15)spawnPulse(walk(3))}
  if(id=='listening')edges.forEach((e,i)=>{if(e[0]==0)heat[i]=Math.max(heat[i],b.amp)});
  if(id=='speaking'&&mot&&Math.random()<b.amp*.9)spawnPulse(walk(4));
  ca.set(C.edge);cb.set(id=='error'?C.err:C.a1);
  edges.forEach((e,i)=>{if(dt)heat[i]*=0.93;const c=ca.clone().lerp(cb,Math.min(1,heat[i]+.25));const g=U.uSat.value;const l=(c.r+c.g+c.b)/3;c.setRGB(l+(c.r-l)*g,l+(c.g-l)*g,l+(c.b-l)*g);ecol.set([c.r,c.g,c.b,c.r,c.g,c.b],i*6)});eg.attributes.color.needsUpdate=true;
  const PZ=id=='pausado';orbs.forEach(o=>o.sats.forEach(s=>s.material.color.set(PZ?'#8A9AA6':'#FFFFFF')));
  hubs.forEach((h,i)=>{h.material.color.set(PZ?'#8A9AA6':id=='error'&&i==1?C.err:C.a1);h.scale.setScalar(.3*(1+b.amp*.5))});
  labs.forEach(l=>{l.material.opacity=PZ?.35:.75});
  errNode.visible=id=='error';
  rings(t,id=='speaking'&&mot,b.amp);}
 // ---------- encuadre: la escena se centra en el hueco que deja el panel ----------
 function encuadre(){
  cam.aspect=innerWidth/innerHeight;cam.updateProjectionMatrix();ren.setSize(innerWidth,innerHeight);comp.setSize(innerWidth,innerHeight);
  const visH=2*9*Math.tan(THREE.MathUtils.degToRad(22.5)),visW=visH*cam.aspect;
  const res=Math.min(innerWidth*.6,(opts.reservaDerecha&&opts.reservaDerecha())||0);const libre=innerWidth-res;
  const s=Math.min(1,(libre/innerWidth*visW)/8.2,visH/7.4);
  root.scale.setScalar(s);root.position.set(((libre/2)/innerWidth-.5)*visW,-.15*s,0);}
 addEventListener('resize',encuadre);encuadre();
 // ---------- bucle ----------
 const clock=new THREE.Clock();let t=0,lastAmp=0,peakT=9,frames=0,fpsT=0,lite=false;
 function loop(){const dt=Math.min(clock.getDelta(),.05);
  if(id!='pausado')t+=dt;tState+=dt;updBands(t,Math.max(dt,1/240));
  const k=1-Math.exp(-dt/0.2*3);
  U.uSat.value+=((id=='pausado'?.3:1)-U.uSat.value)*k;
  U.uFlash.value=id=='urgente'?Math.max(0,1-tState/0.6)+.35:Math.max(0,U.uFlash.value-dt*3);
  U.uPulse.value=0;
  if(id=='speaking'&&band.amp-lastAmp>0.08&&peakT>0.35)peakT=0;peakT+=dt;if(id=='speaking'&&peakT<.35)U.uPulse.value=peakT/.35;lastAmp=band.amp;
  U.uT.value=t;U.uB.value.set(band.b,band.m,band.h);U.uAmp.value=band.amp;
  const mot=RM?0:1;
  update(dt*mot*(id=='pausado'?0:1),t,band,mot);
  stepPulses(dt*mot);
  frames++;fpsT+=dt;if(fpsT>2){const f=frames/fpsT;frames=0;fpsT=0;if(f<40&&!lite&&!LOW){lite=true;P.geometry.setDrawRange(0,5000)}}
  comp.render();opts.alFrame&&opts.alFrame(dt);}
 const LIM=crearLimitador(30,2);let rafId=0;
 function run(ts){rafId=requestAnimationFrame(run);if(LOW&&!LIM.paso(ts))return;loop();}
 document.addEventListener('visibilitychange',()=>{if(document.hidden){cancelAnimationFrame(rafId);rafId=0;LIM.reset()}else if(!rafId){clock.getDelta();rafId=requestAnimationFrame(run)}});
 rafId=requestAnimationFrame(run);
 return{
  setEstado(n){if(n!==id){id=n;tState=0}},
  get estado(){return id},
  get amp(){return band.amp},
  encuadre,
  setLow(on){LOW=on;bloom.enabled=!on;ren.setPixelRatio(on?1:Math.min(devicePixelRatio,2));encuadre();lowIdx(P.geometry,on)}};
}
