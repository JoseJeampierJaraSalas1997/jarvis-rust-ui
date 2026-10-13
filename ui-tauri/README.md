# Jarvis — app de escritorio (Tauri 2, HUD A+B)

Ventana «Jarvis» (1280×820, redimensionable) para conversar con Jarvis por texto o micrófono:
esfera de 14k partículas (spec `SPEC-VISUAL-AB.md`) reactiva a `estado.cambio` y `tts.envelope`, rodeada por el **grafo real
de memoria** (v1.2, `memoria.grafo`),
panel de conversación HUD (burbujas usuario/Jarvis, oración a oración), barra de entrada y estado/conexión.
Contrato consumido: bus-v1 F1 + app-v1 (`wt-app/docs/ipc/contrato-f1.md`, `contrato-app-v1.md`).

## Uso
```bash
cd ui-tauri/src-tauri && cargo build --release        # binario: src-tauri/target/release/ui-tauri
# contra el backend real (JARVIS_BUS_V1=1 en el backend): $XDG_RUNTIME_DIR/jarvis/bus-v1.sock
__NV_DISABLE_EXPLICIT_SYNC=1 ./target/release/ui-tauri
# sin backend: conversación de ejemplo y respuestas simuladas
__NV_DISABLE_EXPLICIT_SYNC=1 JARVIS_UI_SIM=1 ./target/release/ui-tauri
# contra el bus falso de pruebas (socket propio, nunca el real)
python3 ../tests/bus_falso.py &      # $XDG_RUNTIME_DIR/jarvis/bus-app-test.sock
__NV_DISABLE_EXPLICIT_SYNC=1 JARVIS_BUS_SOCK=$XDG_RUNTIME_DIR/jarvis/bus-app-test.sock ./target/release/ui-tauri
```
Si WebKit falla en NVIDIA/Wayland, añadir `WEBKIT_DISABLE_DMABUF_RENDERER=1`.

**Mi voz** (contrato app-v1 §v1.1): botón en la cabecera con el estado del perfil (sin perfil / activa / desactivada /
no disponible). Abre un panel modal con `perfil.estado`, el interruptor «Solo responder a mi voz» (`perfil.activar`),
«Borrar mi perfil» con confirmación (`perfil.borrar`) y la grabación guiada de 5 frases (`enrolamiento.iniciar`, micrófono
= `escucha.ptt` abrir/cerrar, resultado por frase en `aria-live`, `enrolamiento.cancelar`, pantalla final con el umbral).
Esc cierra el panel (y cancela una grabación en curso), Tab no sale del panel, Ctrl+Espacio graba la frase.
En la conversación: «✓ tu voz» en los turnos de voz verificados (`turno.hablante`) y el aviso «No reconocí tu voz» en los
rechazados (`turno.fin` `rechazado`, sin transcripción); la similitud/umbral solo se muestran con `JARVIS_UI_DEBUG=1`.

**Cerebro** (contrato app-v1 §v1.2): ya no hay nodos decorativos. Al conectar y en cada `memoria.cambio` la UI pide
`memoria.grafo` (validado/normalizado en Rust: tipo de nodo conocido, aristas colgantes descartadas, máx. 400 nodos) y dibuja
solo esos nodos: «yo» en el núcleo y, en sectores fijos alrededor (proyectos arriba, skills a la derecha, sesiones abajo,
datos a la izquierda; 1–3 anillos según densidad), `dato` ● teal, `skill` ◆ ámbar, `sesion` ■ azul, `proyecto` ⬢ violeta.
Aristas reales: rectas desde la esfera para «yo», arcos orbitales entre los demás. Etiquetas DOM colocadas sin solaparse por
prioridad (las que no caben se ocultan y salen al pasar el ratón); hover = vista previa del `detalle`, clic = panel fijado
(Esc / clic fuera lo cierra); leyenda «LO QUE SÉ» con recuentos. Grafo con solo «yo» → «Aún no sé mucho de ti — dime
“recuerda que…”». Backend sin `memoria.grafo` (`desconocido`) → sin grafo. Los nodos nuevos destellan y lanzan un pulso.
En la conversación: etiqueta de vía (`turno.intencion`: Conversación / Memoria / Búsqueda web / Tarea; también se aceptan
las vías del esquema general `chat|tool|gramatica|aclarar`), línea de progreso del agente durante `turno.agente`
(«Buscando en la web…» + herramienta + detalle; desaparece con `fase:"fin"`/`turno.fin`) y, al llegar `turno.respuesta`,
la burbuja se sustituye por `texto_completo` en **markdown seguro** (`md.js`: DOM con textContent, sin HTML crudo; código
monoespaciado con scroll horizontal y «Copiar»; enlaces no navegables con la URL en el title). Respuestas con código o
largas: burbuja ancha, «Ver en grande» (lector modal, Esc cierra) y «Copiar todo»; se desplaza a su inicio.

Controles: Enter envía, Shift+Enter salto de línea; micrófono = `escucha.ptt` (clic abre, clic otra vez cierra y procesa;
**Ctrl+Espacio** dentro de la app); **Detener** / Esc = `turno.cancelar` mientras piensa o habla. Sin bus: banner
«Jarvis no está en ejecución», controles deshabilitados y reconexión automática (250 ms → 5 s).

## Variables
| Variable | Efecto |
|---|---|
| `JARVIS_BUS_SOCK` | Ruta del socket (por defecto `$XDG_RUNTIME_DIR/jarvis/bus-v1.sock`, sin fallback a /tmp) |
| `JARVIS_UI_SIM` | `1` conversación simulada · `ciclo` turnos en bucle (medir, `medir.sh`) · `modulos` simulador de módulos |
| `JARVIS_UI_DEBUG=1` | HUD de fps/latencia y logs `FPS`/`LATENCIA`/`UI turno …` en stderr (textos solo con `JARVIS_DEBUG_TEXT=1`) |
| `JARVIS_UI_QS` | Abre otra página/consulta (p. ej. `/prototipo-ab.html` = prototipo visual con teclas 1–0) |
| `JARVIS_UI_AUTOTEST` | Solo pruebas: pasos `texto|!mic|!detener|!esperar:ms|!captura:sufijo` que la UI ejecuta al conectar; Mi voz: `!voz`, `!enrolar`, `!frase`, `!activar:0/1`, `!borrar`, `!cerrarvoz`, `!tecla:Escape`; v1.2: `!libre` (espera a que acabe el turno), `!tip:<id>` (fija el detalle de un nodo), `!soltar`, `!grafo` (vuelve a pedirlo), `!lector`, `!cerrarlector` |
| `JARVIS_UI_CAPTURA` (+`_MS`) | Solo pruebas: guarda la ventana en PPM (snapshot de WebKit) tras el primer turno o a los N ms; con pasos `!captura:x` → `<ruta>-x.ppm` |

## Núcleo Rust (`src-tauri/src/lib.rs`, `main.rs`)
- Cliente bus-v1: `hola` (suscribe `estado.* tts.* turno.* enrolamiento.* memoria.*`), reconexión, validación ligera (incl. `turno.inicio/transcripcion/oracion/fin`,
  `turno.fin` `rechazado`, `turno.hablante`, `enrolamiento.frase/fin`, v1.2 `turno.intencion/agente/respuesta`, `memoria.cambio`;
  tipos `Turno`, `Enrolamiento`, `Aviso::MemoriaCambio` y `Grafo` — la `resp` de `memoria.grafo` se valida en `enviar_cmd`),
  detección de huecos de `seq` y cambio de sesión. Emite a la webview `bus` (`{sobre,t_recv_ns,t_emit_ns}`) y `conexion` (`{conectado}`).
- `Conexion`: escritor compartido (`try_clone`) + mapa de pendientes por `id`; comando Tauri `enviar_cmd(nombre, datos)` → `resp.datos`
  o error `"<codigo>: <mensaje>"` (`desconectado`, `timeout` 5 s, `ocupado`, `invalido`, `desconocido`).
- `Sim`: simulador de conversación (también responde a `texto.enviar`, `escucha.ptt`, `turno.cancelar`). v1.1: `perfil.*` y
  `enrolamiento.*` (arranca sin perfil; la 3.ª frase falla una vez con `sin_voz`); con el perfil activo los turnos de voz
  alternan verificado / rechazado. v1.2: `memoria.grafo` (8 nodos de ejemplo) y router por palabras en `texto.enviar`:
  «recuerda que…» → recordar (nodo nuevo + `memoria.cambio`), «busca…»/«web» → buscar_web con progreso del agente,
  «código» → respuesta con bloque de código; todos los turnos emiten `turno.intencion` y `turno.respuesta`.

## Pruebas
- `cargo test` (en `src-tauri`): fixtures de wt-backend, eventos `turno.*`, eventos de voz v1.1 y de cerebro v1.2 (válidos e
  inválidos), validación/normalización de `memoria.grafo`, casado de respuestas por `ref`, timeout/desconexión, simulador
  (conversación, enrolamiento, verificación y router v1.2).
- `python3 tests/bus_falso.py --probar`: autoprueba del bus falso (incluye enrolamiento y verificación). Opciones del servidor:
  `--con-perfil` (arranca con perfil activo), `--sin-modelo` (`modelo_ok:false`). En el enrolamiento: grabación < 0,4 s →
  `sin_voz`, < 1,0 s → `muy_corta`, la 4.ª frase falla una vez con `inconsistente`; con perfil activo los turnos de voz
  alternan verificado / rechazado. v1.2: `--grafo vacio|ejemplo|grande` (solo «yo», 8 o 60 nodos) y el mismo router que el
  simulador (recordar / búsqueda web ~4 s con `turno.agente` / respuesta con código). `gjs -m tests/limitador.test.mjs`: limitador de 30 fps.
- `node tests/md.test.mjs`: markdown seguro (estructura, código, tablas, HTML crudo que queda como texto).
