# Jarvis: spec visual cerrada, Dirección A+B «Núcleo con grafo de memoria»

Área: 3D y Diseño Gráfico · 12-oct-2026 · Para: Arquitectura (7efe945d), Diseño y Creatividad, Orquestador
Prototipo de referencia: `direccion-AB/prototipo.html`, generado con `gen.py` a partir de `template.html` y `build.js`, builder `B.AB`. **Todo valor numérico de esta spec sale de ese código.** Cuando algo es una propuesta y no está en el prototipo, se marca **[propuesta]**.

## 1. Resumen y alcance
- Combina el **look de A**: esfera de partículas cian/teal en 3 capas, 4 órbitas con satélites, paleta cian/teal sobre negro y bloom. A eso suma el **comportamiento de B**: el grafo funciona como memoria, con 4 clústeres (memorias·Engram, herramientas, proyectos, personas) colocados alrededor de la esfera; al pensar hay ráfagas de sinapsis por las aristas, al hablar salen pulsos del núcleo y en acción se dibuja la ruta núcleo → herramienta → panel con Confirmar/Cancelar.
- Es **solo interno**: «JARVIS · INTERNO» aparece como etiqueta discreta. No hay nombre público, wordmark ni landing. **No se usa ningún asset ni fuente de Marvel**: nada de arco reactor, casco ni logo Stark. El emblema de la intro es propio (círculo, núcleo y 2 elipses).
- Destino: F1 = Tauri con webview y Three.js r160. Plan B = wgpu nativo (ver §8). La UI solo representa lo que le manda el núcleo Rust y no decide permisos.
- Fuera de alcance: morph de la intro a la esfera, gráficas de telemetría expandidas e historial de Neural Link.

## 2. Paleta y tipografía
| Token | Hex | Rol |
|---|---|---|
| bg | `#02050A` | Fondo y clear color |
| a1 | `#00D4FF` | Cian de marca: capa principal de partículas, aristas calientes, hubs y etiquetas de clúster |
| a2 | `#00E5B0` | Menta/teal: color secundario de capa, wake/listening y pulsos del grafo. **Compartido con la bandeja (Menta = escuchar)** |
| a3 | `#0088FF` | Azul de acento: speaking/acción, ondas, ruta de acción, nodo herramienta y botón Confirmar |
| a4 | `#FF4D5E` | Rojo de los satélites de órbita, solo como acento |
| dim | `#2A4A66` | Líneas de órbita (opacidad 0,35) |
| edge | `#0B2A44` | Arista en reposo; el `heat` la interpola hacia a1 |
| urg | `#FF6B4A` | **Urgente (bandeja)**: destello, banner, nodo ojo y borde de captura |
| err | `#E8B84A` | **Error (bandeja)**: nodo ámbar, hub de herramientas y aviso de telemetría >85 % |
| pause | `#F0A08C` | **Coral de pausado (bandeja)**: color del chip de estado |
| tx | `#E6FBFF` | Texto |
| panel / line | `rgba(4,14,24,.85)` / `rgba(0,212,255,.25)` | Paneles y bordes |

Los colores de estado (Menta, Urgente, Error y Coral) son los mismos que en la bandeja F1 Umbral, que sigue en mono simbólico. El destello de urgente está fijado en el shader como `vec3(1,.42,.29)` ≈ #FF6B4A.

Tipografía: Rajdhani y Exo 2 para la UI, Orbitron para la etiqueta de cabecera e IBM Plex Mono para datos y etiquetas de nodo. **Las cuatro tienen licencia SIL OFL 1.1.** El prototipo no las incrusta; las declara en CSS y cae a sans-serif. En producción hay que **empaquetarlas en local** (sin CDN, por privacidad).

## 3. Escena
- **Cámara**: PerspectiveCamera con fov 45°, near 0,1, far 100, en (0,0,9). El grupo `root` está en x = −1,7 para dejar sitio al panel lateral de 330 px.
- **Renderer**: antialias. pixelRatio = min(dpr, 2), o 1 en bajo consumo. Clear color = bg.
- **Esfera de partículas** (`THREE.Points` + ShaderMaterial, distribución Fibonacci `fib(n,r,jit)`):
  | Capa | layer | n | radio | jitter radial | banda que la mueve |
  |---|---|---|---|---|---|
  | Núcleo | 0 | 3.000 | 1,00 | 0,25 | graves (uB.x) |
  | Media | 1 | 5.000 | 1,60 | 0,06 | medios (uB.y) |
  | Cáscara | 2 | 6.000 | 2,05 | 0,02 | agudos (uB.z) |
  Total: **14.000**. uSize = 2,6, con `gl_PointSize = uSize·(1+band·1,5)·(8/−mv.z)`. Rotación en Y a la velocidad del estado (ver §4) y en X con `sin(t·0,1)·0,1`.
- **Órbitas** (4 elipses de 128 segmentos, rx y rz = rx·0,85):
  | # | rx | rot X | rot Z | velocidad (rad/s) |
  |---|---|---|---|---|
  | 1 | 2,6 | 0,35 | 0,2 | 0,35 |
  | 2 | 3,0 | −0,5 | −0,3 | 0,25 |
  | 3 | 3,4 | 1,2 | 0,1 | 0,18 |
  | 4 | 2,3 | −1,1 | 0,6 | 0,30 |
  Cada órbita lleva **3 satélites** (sprite radial a4, escala 0,16) desfasados 2,1 rad.
- **Grafo de memoria** (ver §9): 69 nodos. Cada nodo se dibuja como 8 partículas con dispersión de 0,035 (544 puntos, mismo shader, layer 1). Los hubs son sprites a1 de escala 0,3 · (1 + amp·0,5) y llevan etiquetas de texto (sprite de 1,3 × 0,24, Plex Mono 22 px, opacidad 0,75) 0,95 por encima de cada hub. Las aristas son `LineSegments` con color por vértice.
- **Pulsos**: un pool de 300 puntos (PointsMaterial a2, tamaño 0,12) que avanza por polilíneas a `dt·v·1,6` segmentos/s, con v aleatorio entre 0,8 y 1,6.
- **Ondas de habla**: 3 `RingGeometry(1, 1,02, 128)` con base 2,1 y fase `(t·0,6 + i/3) mod 1`. Escala `2,1·(1 + fase·1,2)` y opacidad `(1 − fase)·0,5·(0,4 + amp)`.
- **Nodo herramienta**: sprite a3 de escala 0,45, colocado en el nodo de herramientas más a la derecha + (0,7; 0,45; 0). **Nodo ojo**: sprite de ojo en urg, escala 0,55, en (0; 2,75; 0). **Nodo error**: sprite err de escala 0,4 sobre el hub de herramientas.
- **Blending**: todo es aditivo, con `depthWrite:false` y transparencia. El fragment del punto es un disco suave, `smoothstep(.5,0,d)` con alfa 0,85.
- **Bloom** (UnrealBloomPass): strength **0,8**, radius **0,4**, threshold **0,55**. Cadena: RenderPass → Bloom → OutputPass.

## 4. Estados (10)
Hay un fundido exponencial común sobre los uniforms: `k = 1 − exp(−dt/0,2·3)`, que equivale a unos 200 ms al 95 %. Los colores uCol/uCol2 cambian de golpe; el easing está en uSat y en la velocidad de las órbitas (`orbSp += (obj − orbSp)·0,05` por frame). Cada estado tiene **etiqueta de texto + icono SVG con forma propia** en el chip de cabecera, así que no depende del color.

| # | Estado | Icono / etiqueta | Uniforms y parámetros | Color (uCol / uCol2) | Movimiento | Entrada / salida |
|---|---|---|---|---|---|---|
| 1 | idle | anillo · «En reposo» | rot 0,05 rad/s; escala 1 + 0,03·sin(2πt/4,5); uSat → 1 | a1 / a2 | Respiración cada 4,5 s, órbitas a 1× | 200 ms, exp-out |
| 2 | wake | punto + anillo · «Te escucho…» | uPulse 0→1 en 0,4 s (anillo radial gaussiano hasta r = 3,5, amplitud 0,25) | a2 / a2 | 1 pulso | 150 ms (uPulse lineal 400 ms) |
| 3 | listening | barras · «Escuchando» | rot 0,03; orbSp → 0,25; heat de las aristas núcleo→hub = amp; audio de micrófono (§5) | a2 / a2 | La cáscara sigue la voz; órbitas frenadas | 200 ms, exp-out |
| 4 | thinking | 3 puntos · «Pensando» | rot 0,12; heat = 1 en **4 aristas aleatorias por frame**, decae ×0,93 por frame; 15 % de probabilidad por frame de un pulso que recorre 3 saltos desde el núcleo | a1 / a2 | Ráfagas de sinapsis | 200 ms |
| 5 | speaking | altavoz con ondas · «Hablando» | rot 0,07; audio de TTS; escala + amp·0,06; 3 ondas; pulso por 4 saltos con probabilidad amp·0,9; uPulse en pico (§5) | a1 / a3 | Pulsos salen del núcleo | 200 ms |
| 6 | acción | flecha a caja · «Acción · Archivos» | rot 0,06; heat = 1 en las aristas de la ruta BFS núcleo→herramienta; línea a3 con opacidad min(1, ts·3) (≈333 ms); 20 % de probabilidad por frame de un pulso por la ruta; panel anclado al nodo con **Confirmar / Cancelar** y línea guía discontinua (4 3) | a1 / a3; ruta a3 | Impulsos por la ruta | 250 ms (línea 333 ms lineal) |
| 7 | urgente | triángulo con «!» · «Urgente» + banner «⚠ URGENTE · audio cortado» | rot 0,09; `uFlash = max(0, 1 − ts/0,6) + 0,35`: **un solo destello de 0,6 s** y después un tinte fijo del 35 % hacia #FF6B4A; al salir baja a −3/s | a1 / a2 + flash | 1 destello, sin parpadeo | 150 ms / salida ≈ 450 ms lineal |
| 8 | pausado | candado · «Pausado · mic cerrado»; mic tachado; input «Solo teclado» | **t se congela** (dt = 0 en la escena, el tiempo no avanza); rot 0; **uSat → 0,30**; hubs y satélites a #8A9AA6; etiquetas al 0,35 | gris; chip Coral | Ninguno | 250 ms (exp, uSat) |
| 9 | error | X · «Error · modelo» + etiqueta «⨯ modelo caído · gemma» | orbSp → 0; rot 0; nodo err y hub de herramientas en err; aristas calientes → err; «[Reintentar]» en el chat | err / a2 | Órbitas detenidas | 200 ms |
| 10 | voz no reconocida | círculo con «?» · «Voz no reconocida»; cabecera «Desconocido» | uJit = 1 y uPulse 0→0,4 durante 0,35 s (vibración de ±0,03); vuelve sola a idle a los 1,2 s | a1 / a2 | 1 vibración | 150 ms |

**Nodo «ojo» (captura)** es un modificador que convive con cualquier estado: se activa con el evento `permission{capture:true}` (tecla O en el prototipo). Muestra el sprite de ojo en urg en (0; 2,75; 0) con la etiqueta «👁 captura activa · Detener», el chip de cabecera «👁 Captura: ventana · un uso [Detener]» con contorno warn y un **borde rojo de 2 px** alrededor de la región capturada. Desaparece en cuanto Rust revoca el permiso. La UI nunca lo activa por su cuenta.
Regla de UX: un solo efecto fuerte a la vez. Ondas solo en speaking; pulso radial solo en wake, noreco y los picos de speaking; destello solo en urgente.
El **modo Enfoque** (listening, speaking y wake) atenúa el panel lateral al 40 % con una transición de 200 ms.

## 5. Reacción al audio
- La fuente es una sola: **micrófono** en listening y wake, y **salida TTS** en speaking. Todo se procesa **en local**; ningún audio ni FFT sale de la máquina.
- En F1 el prototipo usa `AnalyserNode` con **fftSize 1024** y `smoothingTimeConstant = 0` (el suavizado es propio). En producción, Rust calcula las bandas (micrófono por cpal y TTS en el propio buffer de síntesis) y las emite en `audio_levels` a 30–60 Hz. **[propuesta]** Usar la misma FFT de 1024 con ventana Hann en Rust.
- **Bandas** (cada bin vale i·sr/1024):
  - **Graves** <250 Hz → uB.x (capa núcleo)
  - **Medios** 250 Hz–2 kHz → uB.y (capa media)
  - **Agudos** 2–6 kHz → uB.z (cáscara)
  - La banda de **250 Hz–4 kHz** de Marketing es la que fija la intensidad de los impulsos por arista. En el prototipo se usa `amp` como aproximación; **[propuesta]** emitirla como `mid_wide` en el payload.
- **Normalización**: media de bins/255, en un rango de 0 a 1. **Puerta de ruido**: si v < 0,04, cuenta como 0.
- **Envolvente**: attack **15 ms** y release **80 ms**, con `v += (x − v)·(x > v ? 1 − e^(−dt/0,015) : 1 − e^(−dt/0,080))`.
- `amp = min(1; 0,5·graves + 0,35·medios + 0,15·agudos)`.
- **Pico**: si `amp` sube más de 0,08 en un frame y han pasado más de 0,35 s desde el anterior, se dispara un pulso radial (uPulse 0→1 en 0,35 s). Se respeta el mínimo de 300 ms entre pulsos que pide la spec UX.
- **Mapeo**:
  - uB → desplazamiento por capa `p *= 1 + band·(0,10 + 0,12·layer)` y tamaño del punto ×(1 + band·1,5)
  - uAmp → escala de la esfera + amp·0,06, opacidad de las ondas y escala de los hubs
  - amp·0,9 → probabilidad de pulso por frame en speaking
  - amp → heat de las aristas del núcleo en listening
- **Sin audio** (simulado): sílabas de unos 9,3 rad/s por frases de unos 2,1 rad/s. Ganancia 0,5 en listening, 1 en speaking, 0,6 en urgente y 0,3 en acción.

## 6. Modo de bajo consumo (implementado: tecla **L**, `?low`)
| Parámetro | Normal | Bajo consumo |
|---|---|---|
| FPS objetivo | 60 (rAF) | **30** (cap en rAF, `LOW_FPS=30`) |
| Partículas de la esfera | 14.000 | **30 %, unas 4.200** (subconjunto estable por índice `i·7919 mod 100 < 30`, mismas 3 capas) |
| Bloom | 0,8 | **apagado** (`bloom.enabled=false`) |
| pixelRatio | min(dpr, 2) | **1** |
| Grafo, órbitas y pulsos | sí | sí (son baratos; estados intactos) |
| Ventana oculta | — | **cancelAnimationFrame** en `visibilitychange`; reanuda al volver |
| Indicador | — | Chip «⚡ Bajo consumo · 30 fps» |
Además hay un **fallback automático**: si los fps bajan de 40 durante 2 s, la esfera pasa a 5.000 partículas (`lite()`).
**Disparadores** (Rust emite `render_mode{low:true, reason}`; los umbrales son **[propuesta]**):
- Ventana minimizada u oculta: rAF parado y 0 fps.
- Batería: desenchufado o <30 %.
- Reducir movimiento: se activa el modo bajo más las reglas de §7.
- GPU ocupada por el LLM: Ollama/Gemma generando, o uso de GPU >85 % según NVML.
- Fps <40 sostenido.
**Presupuesto [propuesta, a medir]**: normal ≤15 % de GPU y ≤200 MB de VRAM; bajo consumo ≤5 % de GPU y ≤120 MB de VRAM en RTX 3060 a 1080p. La inferencia siempre tiene prioridad.
Captura: `direccion-AB/capturas/11-bajo-consumo.png` (también `direccion-A/capturas/11-bajo-consumo.png`).

## 7. Reducir movimiento y accesibilidad
- `prefers-reduced-motion` o `?rm`: `mot = 0`, así que la escena queda estática (dt de escena × 0), sin órbitas, sin pulsos, sin ondas y **sin intro**. Los estados se leen por color, icono y etiqueta. **[propuesta]** Activar también el bajo consumo.
- El estado nunca depende solo del color: chip con icono de forma propia + texto, y región `aria-live="polite"` en Neural Link con las respuestas.
- Contraste ≥4,5:1 para el texto sobre los paneles (tx #E6FBFF sobre panel rgba(4,14,24,.85)). No se pone texto pequeño sobre partículas; las etiquetas de nodo van con fondo de panel.
- Teclado: Tab, Enter y Esc (Esc salta la intro y cierra el panel). Los nodos llevan nombre accesible, por ejemplo «Acción: abrir carpeta Descargas, pendiente de confirmar».
- Urgente es un único destello de 0,6 s (no hay riesgo fotosensible); el resto son fundidos de 150 a 250 ms.

## 8. Guía de implementación
**Shaders (GLSL, en `template.html`):**
- Vertex: atributos `position`, `layer` y `seed`; uniforms `uT`, `uB`, `uAmp`, `uPulse`, `uJit`, `uSize`.
  - wobble = `sin(uT·1,4 + seed·2π)·0,015 + sin(uT·0,22 + seed·40)·0,02`
  - pulso = `exp(−((|p| − uPulse·3,5)·3)²)·0,25`
  - jitter = `uJit·sin(seed·90 + uT·60)·0,03`
- Fragment: uniforms `uCol`, `uCol2`, `uSat` y `uFlash`. Mezcla por capa/seed `mix(uCol, uCol2, step(1,5; vL)·0,7 + vS·0,2)`, luego el flash y por último la saturación con luma (0,3; 0,59; 0,11).
- Notas para WGSL: los uniforms van a un `struct Globals` en `@group(0) @binding(0)`, alineado a 16 bytes (vec3 + f32 de relleno). `gl_PointSize` no existe en wgpu, así que **cada partícula se dibuja como quad instanciado** (6 vértices × N instancias) expandido en el vertex shader, con `discard` por distancia en el fragment. `gl_PointCoord` pasa a ser el UV del quad. Blending aditivo con `BlendComponent{src:One, dst:One}`, sin escritura de profundidad. El bloom se hace con pase de umbral más blur gaussiano en mip-chain, igual que Unreal.

**Buffers:**
- Esfera: estática, `Float32 x3 + layer + seed`, unos 14k × 20 B ≈ 280 KB. El modo bajo usa un index buffer con el subconjunto.
- Nodos del grafo: buffer de instancias con `pos` y `tipo`.
- Aristas: buffer de líneas con color por vértice, que se reescribe cada frame (≤ unas 200 aristas). **[propuesta]** Pasar el `heat` por arista a un storage buffer de f32 y colorear en el shader.
- Pulsos: pool fijo de 300, actualizado en CPU (o con compute en wgpu).

**IPC Rust → UI** (Tauri `emit`, JSON):
| Evento | Payload | Frecuencia |
|---|---|---|
| `state_changed` | `{state:"idle"\|"wake"\|"listening"\|"thinking"\|"speaking"\|"accion"\|"urgente"\|"pausado"\|"error"\|"noreco", prev, reason?, ts_ms}` | por cambio |
| `audio_levels` | `{source:"mic"\|"tts", bass, mid, high, mid_wide, rms, ts_ms}` (0–1, puerta y suavizado en la UI) | 30–60 Hz |
| `action_node` | `{id, tool:"archivos"\|"navegador"\|"sistema"\|"orquestador", label, status:"pendiente"\|"ejecutando"\|"hecho"\|"fallido", target_node?, requires_confirm:true}` | por cambio |
| `graph_snapshot` / `graph_delta` | ver §9 | al abrir / por cambio |
| `permission` | `{mic:bool, capture:null\|{kind:"pantalla"\|"ventana"\|"region"\|"archivo", once:bool, region?}}` | por cambio |
| `speaker` | `{who:"jeampier"\|"invitado"\|"desconocido", name?, verified:bool}` | por cambio |
| `render_mode` | `{low:bool, reason:"hidden"\|"battery"\|"reduced_motion"\|"gpu_busy"\|"fps"}` | por cambio |
| `telemetry` | `{cpu, ram, disk, gpu}` en % | 1 Hz |
Comandos UI → Rust (`invoke`): `confirm_action{id}`, `cancel_action{id}`, `stop_capture{}` y `retry{}`. La confirmación por voz la valida Rust.

**Criterios de aceptación (a medir; los fps del prototipo no están validados, las capturas son de render por software):**
1. 60 fps p95 (frame ≤16,7 ms) en RTX 3060, Ubuntu 26.04, GNOME Wayland, a 1920×1080 y dpr 1, en los 10 estados, en Tauri (WebKitGTK) durante 60 s por estado.
2. Bajo consumo: 30 fps estables y ≤5 % de GPU; 0 frames con la ventana oculta.
3. Latencia de `audio_levels` a píxel ≤50 ms; la UI no bloquea el hilo de audio.
4. Con Gemma generando, el tiempo por token no empeora más de un 5 % con la ventana abierta en bajo consumo.
5. Si WebKitGTK no da 60 fps con bloom, se pasa al plan B (wgpu).

## 9. Modelo de datos del grafo (nuevo en A+B)
**Tipos de nodo** (clúster → hub y nodos hoja):
| Tipo | Clúster (prototipo) | Posición del hub | Nodos | Origen |
|---|---|---|---|---|
| `core` | núcleo | (0,0,0), la esfera misma | 1 | Rust |
| `memory` | memorias · Engram | (−2,3; 1,75; 0,3) | 22 | Engram, observaciones del proyecto `jeampier` |
| `tool` | herramientas | (2,45; 1,45; −0,2) | 16 | Registro de herramientas de Rust |
| `project` | proyectos | (−2,25; −1,8; 0,4) | 18 | Engram, `mem_list_projects` y topic keys |
| `person` | personas | (2,3; −1,75; 0,2) | 12 | Perfiles de voz enrolados y contactos (solo id y alias) |
- Las hojas se reparten dentro de un radio de 0,75, 0,65, 0,7 o 0,6 alrededor de su hub, con distribución `rand^0,6`. Luego pasan 60 iteraciones de repulsión con distancia mínima de 0,3 (los hubs quedan fijos). **[propuesta]** En producción, posición determinista por hash del id para que el grafo no «salte» entre sesiones.
- **Aristas**:
  - `kNN`: 3 vecinos dentro del clúster.
  - `tree`: cada nodo se une a su vecino anterior más cercano, lo que garantiza una ruta hasta el hub.
  - `core→hub`: sale de la superficie de la esfera (r 2,05).
  - Puentes entre clústeres: memorias↔proyectos y herramientas↔personas.
  - En datos reales: `relates_to` (relación de Engram), `uses` (proyecto→herramienta), `about` (memoria→persona/proyecto).
- **Rutas**: BFS en el grafo. La acción ilumina núcleo → hub → herramienta y de ahí va al panel.
- **Payload**: `graph_snapshot{nodes:[{id,type,label,weight,updated_at}], edges:[{a,b,kind}]}` al abrir el núcleo y `graph_delta{add_nodes, remove_ids, add_edges}` en cada cambio. `weight` (0–1) puede escalar el nodo **[propuesta]**. Las etiquetas son títulos cortos. **Nunca se mandan contenidos, contraseñas ni secretos**: solo ids y títulos, igual que en la regla de Engram.
- **Límites**: ≤ unos 30 nodos por clúster y **≤128 nodos visibles** en total (el prototipo usa 69). La selección es por recencia y peso, y el resto se agrega en un nodo «+N». Máximo 3 nodos de acción con panel abierto (el cuarto cierra el más antiguo); los nodos terminados se desvanecen a los 10 s. ≤300 pulsos activos.
- Con un invitado, los nodos `memory` y `person` se ocultan y los de acción salen bloqueados según los permisos que fije Jeampier. **[propuesta, coherente con UX §4]**

## 10. Apéndice: rutas
- Prototipo A+B: `/workspace/jarvis-ui-concepto/direccion-AB/prototipo.html` (teclas 1–9 y 0 para los estados, O ojo, M micrófono, **L bajo consumo**, I intro; parámetros `?state=`, `?eye`, `?rm`, `?low`, `?shot`)
- Capturas A+B: `direccion-AB/capturas/01-idle … 10-noreco.png` y `11-bajo-consumo.png`
- Prototipo A (base visual): `direccion-A/prototipo.html` y `direccion-A/capturas/01…11`
- Prototipo B (base de comportamiento): `direccion-B/prototipo.html`
- Generadores: `template.html`, `build.js` (`B.AB`), `gen.py`; capturas con `shot2.py` (A+B y bajo consumo) y `shot.py` (originales)
- Fuentes: `/workspace/jarvis-ui-neural/UX-GRAFO-NEURAL.md`, `/workspace/marketing/jarvis-ui-referencias.md`, `PROPUESTA.md`
