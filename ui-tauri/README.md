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
La app pone `WEBKIT_DISABLE_DMABUF_RENDERER=1` antes de iniciar GTK si no viene definida (el proceso web de WebKitGTK se caía en el driver
EGL de NVIDIA; `=0` para probar con el renderer DMA-BUF). Si aun así el proceso web muere (`web-process-terminated`), la ventana recarga
la vista, como mucho 3 veces por minuto, y lo deja en stderr (`UI webview main: el proceso web se cayó; recargo la vista (1/3 en 60 s)`).
Ver `src-tauri/src/estabilidad.rs`.

**Mi voz** (contrato app-v1 §v1.1): botón en la cabecera con el estado del perfil (sin perfil / activa / desactivada /
no disponible). Abre un panel modal con `perfil.estado`, el interruptor «Solo responder a mi voz» (`perfil.activar`),
«Borrar mi perfil» con confirmación (`perfil.borrar`) y la grabación guiada de 5 frases (`enrolamiento.iniciar`, micrófono
= `escucha.ptt` abrir/cerrar, resultado por frase en `aria-live`, `enrolamiento.cancelar`, pantalla final con el umbral).
Esc cierra el panel (y cancela una grabación en curso), Tab no sale del panel, Ctrl+Espacio graba la frase.
En la conversación: «✓ tu voz» en los turnos de voz verificados (`turno.hablante`) y el aviso «No reconocí tu voz» en los
rechazados (`turno.fin` `rechazado`, sin transcripción); la similitud/umbral solo se muestran con `JARVIS_UI_DEBUG=1`.

**Mi voz v2** (contrato app-v1 §v1.3, enrolamiento largo calibrado): `enrolamiento.iniciar` devuelve `pasos` (8 en 3 fases)
y la grabación guiada los muestra con cabecera de fase («1 · Frases cortas», «2 · Lectura», «3 · Habla libre», ✓ al completar
cada una), «Párrafo 1 de 2 · paso 6/8» y barra de 8 pasos; la frase en grande, el párrafo con interlineado amplio y scroll
(enfocable si no cabe) y la consigna de habla libre. Mientras graba: contador (`0:04`) y barra hacia `min_voz_s` (se pone
verde al llegar: «✓ suficiente · termina cuando quieras»; es tiempo de grabación, el backend mide solo la voz). Resultado por
paso: «✓ Párrafo 1 aceptado · 17 segmentos · calidad 82 %» o «Repite: …» con ayuda (motivos desconocidos → mensaje genérico).
Pantalla final: «Seguridad: 99,6 %» = `(1 − far_estimado)·100` (sin redondear hacia arriba; FAR < 0,1 % → «≥ 99,9 %»),
«Te rechazaría ~3 % de las veces» (`frr_estimado`), «Calibrado con N voces ajenas» y una nota de por qué la similitud nunca
llega a 0,95. El panel muestra Seguridad / FAR / FRR del perfil y, con `recomendado_reenrolar`, un aviso y el botón «Regrabar
con el método nuevo». En la conversación: «✓ tu voz · 99 %» con `turno.hablante.confianza` (truncada). Compatibilidad: un
backend v1.1 (`frases`, sin calibración ni confianza) sigue funcionando con el flujo de 5 frases y las marcas de antes.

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

**Delegar desarrollo a Claude Code** (contrato app-v1 §v1.4, `dist/deleg.js`): al llegar `delegacion.solicitud` aparece en la
conversación una **tarjeta de confirmación** (nodo de acción azul): título, instrucción completa en markdown seguro (botón
«Editar» → textarea con contador; «Listo» / «Descartar cambios»; marca «EDITADA»), destino («Proyecto nuevo» en
`~/jarvis-proyectos/…` o «Repo existente» con un selector filtrable alimentado por `proyectos.listar`; el repo propuesto por Jarvis
viene preseleccionado), rama, directorio, permisos permitidos/prohibidos (plegable) y cuenta atrás de caducidad (ámbar el último
minuto). **Nunca se auto-confirma**: «Confirmar» solo responde a un clic real o a Enter/Espacio con el foco puesto en él (los clics
sintéticos `isTrusted:false` se ignoran), se arma 1,2 s después de aparecer y no recibe el foco automáticamente. Confirmar manda
`delegacion.responder` con el `nonce` y, si cambiaron, la `instruccion` y el `destino`; Cancelar manda `aprobado:false`. Al caducar
(o si el backend responde `invalido`) la tarjeta queda deshabilitada con «no se ejecutó nada»; `ocupado` → aviso y sigue pendiente.
**En curso**: tira HUD arriba a la izquierda (la escena se encoge para dejarle sitio) con fase, herramienta actual + detalle de
`delegacion.progreso`, las 3 herramientas anteriores, cronómetro, rama y **Detener** con confirmación (`delegacion.cancelar`); la
cabecera muestra «Desarrollo 03:12». Con `delegacion.fin`: la tira pasa a ✓ Terminada / Error / Cancelada / Tiempo agotado (15 s,
«Ver resultado») y en la conversación aparece la tarjeta de resultado: resumen en markdown, rama, ruta con «Copiar ruta», commits
(sha corto + mensaje) y nº de archivos. **Historial**: botón «Desarrollo» de la cabecera → panel modal con `delegacion.listar`
(en curso + historial, resultado, fecha, destino, rama, resumen y commits plegables; Esc cierra, Tab no sale). Al conectar se pide
`delegacion.listar` para recuperar una delegación en curso. En el grafo, `tarea` ▲ naranja (sector junto a los proyectos) con su
leyenda; la vía `delegar_desarrollo` se etiqueta «Desarrollo».

**¿Qué estoy viendo?** (contrato app-v1 §v1.6): la vía `ver_pantalla` se etiqueta «Pantalla». Durante el turno, la línea del
agente muestra «Capturando tu pantalla…» / «Leyendo la ventana activa…» con un chip por herramienta (`captura_pantalla`,
`leer_ventana` en paralelo: en curso, ✓ hecho o ✕ con el motivo legible, p. ej. «pantalla: permiso denegado»). Con
`turno.vision` aparece al pie de la burbuja una marca discreta con lo que vio Jarvis, nunca la imagen ni el texto:
«Vio tu pantalla · Firefox · github.com · 1568×441» o «Leyó la ventana · Firefox · es.wikipedia.org · solo texto» (title: la
imagen no se guarda).

**Archivos y navegador de Hermes** (§v1.7): la línea del agente traduce las herramientas (`dist/agente.js`): `read_file` «Leyendo
archivo…», `write_file` «Escribiendo archivo…», `patch` «Editando archivo…», `search_files` «Buscando archivos…», `browser_navigate`
«Navegando…», `browser_snapshot` «Leyendo la página…», `browser_click` «Haciendo clic en la página…», etc. (otros `browser_*` →
«Usando el navegador…»; acepta prefijos como `file.read_file`). Chips por familia (archivo ámbar, navegador verde, visión violeta)
con su estado; los `detalle` `running|completed` no se muestran como texto.

**Eliminar con confirmación** (§v1.7, `dist/archivos.js`): al llegar `archivos.eliminar.solicitud` aparece una tarjeta roja/ámbar
(vía «Eliminar»): «Jarvis quiere mover N elementos a la Papelera», el motivo, el aviso «Se moverán a la Papelera (puedes
recuperarlos)», la lista (nombre, carpeta que lo contiene, tipo, tamaño legible en unidades SI y nº de elementos de las carpetas;
más de 8 → «Ver los N restantes») con el total, y la cuenta atrás. **«Mover a la Papelera» nunca se activa solo**: igual que
Confirmar en la delegación, solo responde a un clic real (o Enter/Espacio con el foco puesto), se arma 1,2 s después de aparecer y
no recibe el foco. Manda `archivos.eliminar.responder {solicitud_id, nonce, aprobado:true}`; «Cancelar» → `aprobado:false` («no
se movió nada»). Caducada o `invalido` → tarjeta deshabilitada. Con la `resp` o con `archivos.eliminar.fin` (lo primero que
llegue, sin duplicar) aparece la tarjeta de resultado: «En la Papelera» y «No se pudo mover» con el motivo legible (`no_existe` →
«ya no existe», `sensible` → «ruta protegida…», `fuera_de_casa`…).

**Acompañante de reuniones** (§v1.8, `dist/reunion.js`): botón «Reunión» en la cabecera. Sin reunión abre un popover con el
título opcional (≤ 120) y «Empezar» → `reunion.iniciar`; con reunión, «Reunión 03:12» en rojo y, al pulsarlo (o «Terminar» en el
panel), confirmación → `reunion.terminar` (si tarda más que el timeout del comando se sigue esperando a `reunion.fin`). También
entra por voz (llega `reunion.estado` activa) y al conectar se pide `reunion.estado` para recuperar una reunión en curso.
**Modo reunión**: la esfera (y el grafo) se encoge en la franja de arriba (`reservaAbajo` en `escena.js`) y aparece el panel con
cabecera (● rojo, título, cronómetro, chips Micrófono / Sistema y, si falta el sistema, el aviso con el motivo `sin_monitor` /
`monitor_caido`) y tres columnas —o pestañas con contador de novedades si el panel mide < 760 px—: **Transcripción en vivo**
(`reunion.transcripcion` por `seg_id`, «Tú» azul / «Otros» verde, marca mm:ss, los trozos seguidos del mismo hablante se agrupan;
auto-scroll que se pausa al subir y botón «↓ N nuevos»), **Notas** (`reunion.notas`: markdown seguro que se reemplaza sin perder
el scroll, «actualizadas HH:MM», listas de tareas `- [ ]` como casillas y «Actualizar» → `reunion.notas`) y **Consejos**
(`reunion.consejo`: tarjeta compacta por tipo —pregunta, riesgo, aclarar, dato que falta, compromiso sin dueño— con icono y color,
prioridad Alta/Media/Baja, la más reciente arriba, «Hecho» la descarta; máx. 30). Con `aviso_consentimiento`, el banner «Avisa a los
participantes de que Jarvis está tomando notas» (descartable, una vez por reunión). Las respuestas a preguntas durante la reunión
salen en la conversación como siempre (el backend no las habla). Con `reunion.fin` se sale del modo reunión y aparece en la
conversación la tarjeta del **acta**: título, duración, nº de segmentos, ruta con «Copiar ruta» (sin ruta → «No se pudo escribir el
acta»; `tope`/`parada` se explican). Vías `reunion_iniciar` / `reunion_terminar` → «Reunión» / «Fin de reunión».

**v1.9 — artefactos, atención, preguntas, sistema y estudio** (§v1.9):
- **Artefactos** (`dist/artefactos.js`): con `artefacto.listo` aparece en la conversación una tarjeta violeta con tipo (Página /
  Documento / Tabla / Diagrama), título, origen («Jarvis» o «Claude Code» si salió de una delegación), tamaño, ruta, una vista previa y
  «Ver en grande», «Abrir carpeta» (copia la ruta de la carpeta) y «Copiar» (el contenido). El **visor** (modal grande, Esc cierra, Tab
  no sale) muestra el HTML en un `<iframe sandbox="allow-scripts">` **sin `allow-same-origin`** (origen opaco: no ve la app, ni Tauri,
  ni almacenamiento) cargado por `srcdoc` con una **CSP que bloquea toda la red** (`default-src 'none'`, solo scripts/estilos inline y
  `data:`; sin `connect-src`, formularios ni `<base>`; se quitan los `<meta refresh>`), insertada SIEMPRE como primer elemento del
  documento; «Código» enseña la fuente. El Markdown va con `md.js`. Además el núcleo bloquea cualquier navegación de la webview o de un
  iframe fuera de `tauri://`/`about:` (guardia de navegación en `main.rs`). Botón «Artefactos» de la cabecera → panel con
  `artefacto.listar` (filtro) que abre el visor. El contenido se pide con `artefacto.leer` (≤ 2 MB) y se guarda en memoria.
- **Atención inmediata**: con `atencion.requerida {tipo, ref_id, titulo}` la app llama a `traer_al_frente` (des-minimizar, mostrar,
  `set_focus` y `request_user_attention`), cierra los paneles modales, desplaza la conversación hasta la tarjeta de esa solicitud
  (delegación, eliminación, ajuste, estudio o pregunta) y la resalta en ámbar ~3 s; el foco va al título, nunca al botón de confirmar.
  Si el aviso llega antes que la solicitud se reintenta 6 s. En GNOME/Wayland una app no puede quitarse el minimizado ni robar el foco:
  allí lo hace la isla (`atencion-al-frente`, ver `ui-overlay-gnome`), y sin isla queda el aviso «Jarvis está listo» del sistema.
- **Preguntas** (`dist/pregunta.js`): `turno.pregunta` → tarjeta azul bajo la burbuja de Jarvis con las opciones como botones (simple:
  un clic responde; múltiple: se marcan y «Responder (n)») y un campo libre → `pregunta.responder {pregunta_id, respuesta}`; `invalido` →
  «ya no está pendiente». Responder hablando o escribiendo en la caja normal también la cierra («✓ Respondiste en la conversación: …») con el
  siguiente turno (< 5 min). Solo clics reales (isTrusted).
- **Sistema** (`dist/sistema.js`): la vía `info_sistema` se etiqueta «Sistema» y `cambiar_ajuste` «Ajuste del sistema». Con
  `sistema.cambio.solicitud` aparece una tarjeta teal: ajuste (volumen de salida/entrada, silenciar, brillo, tema, luz nocturna, no
  molestar; uno desconocido se nombra tal cual), «valor actual → nuevo» (porcentajes, Activado/Desactivado, Claro/Oscuro), cuenta atrás y
  Confirmar / Cancelar con el mismo anti-clic accidental que la delegación (`dist/solicitud.js`: armado 1,2 s, sin foco automático, clics
  sintéticos ignorados) → `sistema.cambio.responder {solicitud_id, nonce, aprobado}`. `sistema.cambio.fin {ok, valor}` (o la `resp` si ya
  trae `ok`) → «✓ Hecho — Volumen de salida: 65 %» en la tarjeta y una línea en la conversación, o «No se pudo cambiar… (motivo)».
- **Estudio de carpetas** (`dist/estudio.js`): `estudio.solicitud` → tarjeta dorada con archivos, tamaño, proyectos y tiempo estimado,
  qué se excluye y el aviso «Todo se queda en esta PC» → «Empezar a estudiar» (anti-clic accidental) → `estudio.responder`. Panel HUD abajo a
  la izquierda con `estudio.progreso`: fase legible, barra y %, «n de N», ruta actual (relativa), «En pausa» (turno, reunión o pausa del
  usuario), Pausar/Reanudar y Cancelar con confirmación (`estudio.pausar|reanudar|cancelar`); «−» lo oculta (sigue en segundo plano) y el
  chip «Estudio 42 %» de la cabecera lo vuelve a mostrar. Con `estudio.fin` el panel pasa a ✓ (20 s) y queda en la conversación el resumen
  (archivos, proyectos, fragmentos, duración; `motivo:"cancelado"` → «Estudio cancelado»). Al conectar se pide `estudio.estado`. La
  leyenda del grafo sube para no quedar debajo del panel.
- **Grafo**: tipos nuevos `tema` ★ rosa, `persona` (silueta) verde lima y `documento` (hoja) gris azulado, con su sector y su leyenda
  (solo aparecen en la leyenda cuando hay alguno, tras el estudio). Vías nuevas etiquetadas: Artefacto, Pregunta, Sistema, Ajuste del
  sistema, Estudio y Conocimiento.

**v1.10 — elegir las carpetas del estudio y flujos de trabajo** (§v1.10 A y B):
- **Estudio por carpetas** (`dist/estudio.js`): si `estudio.solicitud` trae `carpetas`, la tarjeta dorada pasa a «¿Qué carpetas quieres que
  estudie?» con la lista (casilla, `~/ruta`, nº de archivos, tamaño y los proyectos como chips —≤ 8 y «+N»—), marcadas las que propone Jarvis
  (`seleccionada`), «Marcar todo» / «Ninguna» y el contador «4 de 7 marcadas». Archivos, tamaño, proyectos y **tiempo estimado** se recalculan al
  marcar (la ETA del backend repartida por peso: archivos + 40 × proyectos; si la `resp` de `estudio.responder` trae `eta_min`, se muestra esa).
  `excluidas_resumen` va en un `<details>` plegable («Qué no se estudia · N archivos excluidos», motivo legible y conteo). «Empezar a estudiar»
  (mismo anti-clic de `solicitud.js`) manda `estudio.responder {solicitud_id, nonce, aprobado, carpetas:[rutas marcadas]}` y está deshabilitado
  con «Marca al menos una carpeta» si no hay ninguna; tras responder, las casillas quedan bloqueadas. Sin `carpetas` (backend v1.9) la tarjeta es
  la de antes y no sale `carpetas`.
- **Flujos** (`dist/flujos.js`, `dist/v110.css`, color lima): botón **«Flujos»** en la cabecera → panel con `flujo.listar` (nombre, nº de pasos,
  descripción y frases como «chips»), por flujo **Ejecutar** (`flujo.ejecutar {flujo_id}`; si el backend responde `desconocido`, se le pide por
  texto «Ejecuta mi flujo «X»», la vía `flujo_ejecutar` del contrato), **Ver** (`flujo.leer`: parámetros y pasos numerados con su acción, la
  instrucción y «confirma antes») y **Borrar** (confirmación en línea, solo clic real → `flujo.borrar`); «Nuevo flujo» le pide a Jarvis que te
  entreviste. `flujo.borrador` → **tarjeta editable** en la conversación: nombre, descripción, frases (separadas por «;»), la pregunta y el tipo
  de cada parámetro, y los pasos numerados (título, acción —las 11 vías del contrato—, instrucción con `{parametro}` / `{resultado.<id>}`,
  «Preguntarme antes de este paso», subir/bajar/quitar, «Añadir paso»). Errores que impiden guardar (sin nombre, paso sin título o instrucción,
  opción sin opciones) y avisos (marcador que no es un parámetro o un paso anterior); marca «EDITADO». **Guardar flujo** (solo clic real, armado
  1,2 s, sin foco automático) → `flujo.guardar {flujo_id, aprobado:true, flujo?}` (el flujo solo sale si lo editaste); **Descartar** →
  `aprobado:false`. **Ejecución**: con `flujo.progreso` aparece un panel HUD abajo a la izquierda (encima del del estudio si están los dos):
  nombre, «paso 2 de 5», barra y la lista de pasos con icono y color por estado (pendiente, en curso girando, esperando tu confirmación ámbar,
  hecho, error con el detalle, omitido tachado) y el **paso actual destacado**; los pasos que aún no empezaron se toman del flujo guardado
  (`flujo.leer`). **Cancelar** con confirmación → `flujo.cancelar {ejecucion_id}`; «−» lo oculta y el chip «Flujo 2/5» de la cabecera lo
  vuelve a mostrar. `flujo.fin` → ✓ / ◐ parcial / ■ cancelado / ✕ error, el resumen, y en la conversación la tarjeta del resultado (resumen en
  markdown seguro, pasos con su estado, «4 de 5 pasos · 1 min 12 s»). Los parámetros y el «¿sigo con el paso N?» llegan como `turno.pregunta`
  (tarjeta de preguntas de la v1.9). `atencion.requerida` de tipo `flujo.borrador` resalta la tarjeta del borrador. Vías etiquetadas: Flujo
  nuevo, Flujo, Flujos, Editar flujo.

**v1.12 — tareas del agente en segundo plano** (§v1.12; `dist/tareas.js`, `dist/v112.css`, color lavanda):
- **Chip «Tareas N»** en la cabecera (N = en curso, incluidas las que esperan en la cola; punto verde si hay resultados sin ver) → panel
  con `tarea.listar`: **en curso** (título, herramienta actual en palabras —«Buscando en la web…»— o la fase —«Se cortó la conexión:
  reintentando», «En cola…»—, detalle y cronómetro) con **Cancelar** y confirmación en línea («Lo que el agente ya haya hecho no se
  deshace» · Seguir / Sí, cancelar) → `tarea.cancelar {tarea_id}`; **recientes** con insignia (✓ LISTA, ✕ ERROR, ⏱ SIN RESPUESTA,
  ■ CANCELADA), el resumen, «hace 5 min · duró 2 min 11 s» y **Ver respuesta** (abre `texto_completo` en el lector con md.js).
- **Conversación**: la burbuja de Jarvis del turno que lanzó la tarea muestra **«En segundo plano…»** con el título, el progreso en vivo
  (`tarea.progreso`) y el cronómetro; al `tarea.fin` se completa con el resultado y el resumen. Error y tiempo agotado se explican en
  lenguaje claro (un resumen técnico —traza, `ReadTimeout`, `finish_reason`— no se pinta: va al `title`). Qué burbuja: la del
  `turno_id` si el backend lo manda en `tarea.inicio` (aditivo, propuesto); si no, el último turno de vía `tarea_agente`/`recordar` de los
  últimos 60 s sin tarea; si no, el turno en curso; y si no hay ninguno, una burbuja propia. `atencion.requerida {tipo:"tarea.fin"}`
  trae la ventana al frente y resalta esa burbuja. El cronómetro es un único `setInterval` de 1 s que solo existe con tareas en curso.
- **Abrir desde la extensión**: la extensión deja `$XDG_RUNTIME_DIR/jarvis-ui/abrir-panel` = `{"panel":"tareas","ts"}` y enfoca o lanza la
  app; la app lo lee (y borra) al arrancar y cada vez que gana el foco (comando `pedido_panel`, solo si tiene ≤ 30 s).

**v1.13 — equipo de especialistas** (§v1.13; `dist/equipo.js`, `dist/especialistas.js`, `dist/v113.css`; cada especialista con su color):
- **Botón «Equipo»** en la cabecera (punto del color del que trabaja) → panel con `equipo.listar`: tarjetas agrupadas en **Negocio, Día a
  día, Creatividad, Ingeniería** (y Otros: por id conocido, `ing-*`, icono o rol) con icono (palabra del perfil → trazo SVG propio; desconocido
  → persona), nombre, rol, nº de skills y estado **Libre / Trabajando: <tarea> / En cola**. **Preguntar** cierra el panel, pone «@id » en la
  caja de texto y la enfoca (la mención explícita del backend es `@id`: coincide con el nombre en los de una palabra). **Mesa**: modo
  selección (casilla en cada tarjeta, 2–4), pedido y **Convocar mesa** → `texto.enviar` con «Mesa con @a, @b y @c: <pedido>» (el backend
  reconoce las menciones y la palabra «mesa»). Sin especialistas: cómo crearlos; backend sin `equipo.listar`: el botón no aparece.
- **Autocompletar «@»** en la caja de texto (listbox ARIA, `aria-activedescendant`): ↑/↓, Intro o Tab elige, Esc cierra (capturados en el
  formulario antes del Intro = enviar y del Esc = detener); filtra por id, nombre, palabra o rol, sin tildes.
- **Conversación**: vías `consultar_especialista` (Especialista) y `mesa_especialistas` (Mesa); la burbuja de la tarea dice quién trabaja
  («Investigador está trabajando…», avatar, nombre en su color, rol; la cabecera de la burbuja lleva su nombre) y al terminar «Investigador
  respondió» + resumen + Ver respuesta. **Mesa**: participantes en orden (✓ ya habló · ● habla ahora, de `tarea.progreso.especialista`),
  «Consultando a Marketing (2/3)», «Jarvis prepara la síntesis…» y al final **SÍNTESIS** (primera frase) + «Ver síntesis y respuestas»
  (`texto_completo` en el lector). El aviso hablado «Investigador respondió. …» (frase de sistema) también se marca con su color.
  El panel de tareas muestra el especialista (o los de la mesa) bajo el título.
- **Grafo**: nodos `especialista` (sector propio arriba) con su color en la esfera y su icono en la etiqueta y en el detalle; leyenda
  «Equipo N»; sus tareas recientes son nodos `tarea` enlazados.

**v1.14 — ejecutar: apps, comandos y proyectos** (§v1.14; `dist/ejecutor.js`, `dist/v114.css`; «todo libre salvo lo peligroso»: decide
el backend, la app enseña y confirma):
- **Tarjeta «Jarvis quiere ejecutar»** (`ejecutor.solicitud`, roja): quién lo pide (Jarvis, «Jarvis · su agente» si viene de Hermes, o el
  especialista con su icono y color), el comando en monoespaciado (multilínea, con «Copiar»), la carpeta y **«Por qué te lo pregunto»** con el
  motivo humano del backend; cuenta atrás (5 min, o `caduca_ts` si llega). **Rechazar / Permitir** → `ejecutor.responder {solicitud_id,
  nonce, aprobar}`. Anti-aprobación por error: «Rechazar» recibe el foco al aparecer (Intro = rechazar; no se le quita a quien escribe en la
  caja) y también al resaltarla con `atencion.requerida`; «Permitir» es el último botón, tarda 2 s en armarse, ignora clics sintéticos y nunca
  recibe el foco solo. Con `atencion.resuelta` la tarjeta **se pliega** a una línea («Permitiste ejecutar: `git push…`», «Rechazaste: …»,
  «Caducó sin respuesta (no se ejecutó)», «Respondida desde otro sitio»); si la respuesta aún viaja, se pliega al llegar.
- **Panel «Procesos»** (chip con el nº de corriendo, verde): `ejecutor.procesos` al conectar y al abrir; `ejecutor.proceso` en vivo. Cada
  proceso: nombre, carpeta, estado (Corriendo · Terminó bien · Terminó con código N · Falló (código N) · Detenido) con su color, comando,
  **Abrir <host:puerto>** si hay URL (→ `ejecutor.abrir_url {proceso_id}`: la abre el backend; la webview nunca navega), **Detener** (→
  `ejecutor.detener`). **Consola**: al desplegar, `ejecutor.suscribir` (si la `resp` trae `lineas`, se pintan) y `ejecutor.salida` en vivo,
  sin ANSI, con autoseguimiento (se suelta al subir: «Ir al final») y **tope de 2000 líneas**; plegar, abrir otra o cerrar el panel →
  `ejecutor.desuscribir`. Backend sin `ejecutor.procesos`: el chip no aparece.
- **Conversación**: `ejecutor.accion` → una línea compacta «▸ Abrí Spotify», «▸ Ejecuté `git status` (código 0)» (los `…` como código,
  creados como nodos; código ≠ 0 en rojo). La isla GNOME muestra la píldora «Necesito tu aprobación: Ejecutar: …» (caduca a los 5 min).

**Consumo (v1.13, `dist/fotogramas.js`)**: la esfera ya no se pinta siempre a 60 fps. Ventana oculta → 0 (bucle parado); sin foco y en
reposo (inactivo, pausado, error) → 0 (queda el último fotograma); reposo con foco → 20 fps y, si nadie toca la app en 30 s, 12 fps;
pensando → 30; escuchando / hablando / urgente → 60 (también sin foco: Jarvis contesta mientras miras otra ventana). «Reducir animaciones»:
imagen fija en reposo y ≤ 30 activa; bajo consumo ≤ 30. Tras cada cambio se pintan 1,5 s más (las transiciones terminan). Por debajo de
60 fps el bucle espera con `setTimeout` (no pide un rAF por refresco). Foco: `onFocusChanged` de Tauri + focus/blur; minimizada:
`isMinimized`/`isVisible` cada 2 s (en Wayland el cliente no sabe que está minimizado: ahí lo cubre la pérdida de foco). Medición headless:
`GUION=medir_cpu.py tests/capturas-anidadas.sh DIR PREFIJO`.

**Centro del grafo funcional (v1.15, `dist/nodo.js`)**: clic en un nodo → las partículas de la esfera se condensan en el marco de un
panel holográfico en el centro (`escena.condensar`: ~60 % recorren el borde y reaccionan a la voz, el resto queda tenue dentro) con el
detalle de `memoria.nodo {id}`: tipo, título, subtítulo y fecha; resumen; bloques (conversación en burbujas tú / Jarvis con las
herramientas en una línea discreta y «N mensajes anteriores omitidos», texto en markdown seguro con su título, listas, archivos —carpeta
recortada, nombre siempre visible— y commits); chips de **relacionados** navegables (el centro cambia a ese nodo); el nodo y sus
relacionados se resaltan en el grafo. Acciones: **Escúchalo** (`memoria.nodo.narrar`; «Preparando el resumen…», onda de voz que sigue la
envolvente real del TTS y **Detener** = `turno.cancelar`; el texto de `memoria.nodo.narracion` queda en el panel), **Preguntar sobre
esto** (rellena la caja con el `contexto` del backend), **Abrir** (se le pide a Jarvis por texto «Abre <ruta>», vía v1.14) y **Continuar**
(sin comando en el backend todavía: deja en la caja «Continuemos la conversación «…»: »). Se cierra con Esc, la ✕ o un clic en la escena
fuera del panel (no al hacer clic en el chat); la esfera vuelve. Scroll propio con teclado, `role=dialog` no modal, foco al título al abrir
y de vuelta al cerrar; «reducir animaciones» sin transiciones. Sin backend v1.15 (`desconocido`) o con `invalido`: lo que trae el nodo
del grafo (etiqueta, detalle y vecinos) y solo «Preguntar». El turno de la narración (activación `narracion`) no pinta «Escuchando…».

**Manos libres permanente (v1.15, `dist/manos.js`)**: interruptor grande «Manos libres» en la cabecera (`role=switch`,
`conversacion.continua.set {activo}`; al conectar `conversacion.continua.estado {}`), con el estado del evento
`conversacion.continua.estado {activo, preferido, motivo?}`: activo → «Te escucho siempre» con un anillo que respira en la cabecera del
panel de conversación; preferido sin activo → **En pausa** con el motivo en lenguaje humano («En pausa: estás en una reunión», «…grabando
tu palabra», «…primero graba tu voz en Mi voz»…). Avisos en la conversación cuando cambia solo (empezó / terminó la reunión, «me pediste
silencio»). `invalido` sin perfil → «Primero graba tu voz en Mi voz…». `conversacion.continua.interrupcion` → destello sutil «Te escucho».
Primer encendido: aviso corto («Te escucharé siempre…»; Entendido / Apagar; se recuerda en `localStorage`). Backend sin el modo → el botón
desaparece al probarlo.

Controles: Enter envía, Shift+Enter salto de línea; micrófono = `escucha.ptt` (clic abre, clic otra vez cierra y procesa;
**Ctrl+Espacio** dentro de la app); **Detener** / Esc = `turno.cancelar` mientras piensa o habla. Sin bus: banner
«Jarvis no está en ejecución», controles deshabilitados y reconexión automática (250 ms → 5 s).

**v1.16 — galería multimedia holográfica y pantalla flotante** (§v1.16; `dist/medios.js`, `dist/galeria3d.js`, `dist/mediosutil.js`,
`dist/v116.css`, `dist/holoctl.js`, ventana `dist/holo.html|holo.js|holo.css`; Rust `src-tauri/src/v116.rs` y `holo.rs`):
- **Medios** (botón de la cabecera): capa sobre la escena (la conversación sigue a la derecha) con un **carrusel 3D en arco** (Three.js):
  tarjetas flotantes con la miniatura como textura, esquinas redondeadas, borde y halo cian, líneas de escaneo, polvo y anillos HUD, leve
  parallax con el ratón y flotación (30 fps en reposo; con «reducir movimiento» no flota ni anima). Clic en la del centro (o Intro) →
  **visor a pantalla**: imagen original, **video con controles** (Range: se puede adelantar), web como tarjeta (la app no navega: «Copiar
  enlace»), «Pantalla completa» (F). Filtros: tipo (chips con recuento), fecha (hoy, ayer, 7 y 30 días), origen y búsqueda (sin tildes, por
  título, nombre, dominio y origen). Teclado: ← → (RePág/AvPág, Inicio/Fin), Intro, «/» busca, Esc cierra (visor → galería). Sin WebGL: rejilla.
- `medios.mostrar {medio_ids, disposicion, titulo?}` (voz: «enséñame la captura de ayer») → la misma capa solo con esos medios («Jarvis te
  muestra 1 medio · de ayer» + «Ver todos»); `disposicion:"uno"` abre el visor directo. `medios.ocultar` la cierra. `medios.nuevo` refresca.
- Backend sin v1.16 (`desconocido`): aviso amable en la sección («Galería aún no disponible…»).
- Reutilizable: `pintarTiraMedios({contenedor, medio_ids, cmd, abrirGaleria})` (export de `medios.js`) o `medios.tira(contenedor, ids)`: tira
  de miniaturas para el bloque `{"tipo":"medios","medio_ids":[…]}` de `memoria.nodo` (v1.15); clic → galería ampliada en ese medio.
- **Protocolo `jarvis-medio://`** (`holo::protocolo` + `v116::responder_medio`): la webview nunca carga rutas. Solo se sirve
  `jarvis-medio://localhost/<id>/miniatura` = `<medios>/miniaturas/<id>.webp` (id `^m-[0-9a-f]{16}$`, sin seguir enlaces: ni el archivo ni
  la carpeta, `O_NOFOLLOW`) y `jarvis-medio://localhost/<id>` = la `ruta_local` que devolvió `medios.obtener` para ESE id (mapa en memoria,
  ≤ 4000), revalidada (absoluta, sin `..`, archivo regular, extensión de imagen/video sin SVG, fuera de `.ssh`/`.gnupg`/llaveros/`.hermes`/
  perfiles de navegador…, dentro de `~`, la carpeta de medios, `/tmp`, `/media`, `/mnt`). Todo lo demás: 404. Con `Range` (206/416) y CORS
  (`Access-Control-Allow-Origin: *`; el esquema se registra como CORS en WebKit para poder usar las miniaturas como texturas WebGL).
  Carpeta de medios: `$JARVIS_MEDIOS_DIR` o `~/.local/share/jarvis/medios`. **Video**: WebKitGTK reproduce con GStreamer (`webkitwebsrc`),
  que no carga medios de un esquema propio ni de un `blob:` de la página (FormatError / MEDIA_ERR_SRC_NOT_SUPPORTED, visto con `GST_DEBUG`);
  por eso el puente sirve los videos registrados por `http://127.0.0.1:<puerto>/<secreto 128 bits>/<id>` (`medio_video_url`, solo
  loopback, solo GET/HEAD, mismo mapa y misma validación, con Range). Imágenes y miniaturas siguen por `jarvis-medio://`. La CSP de la app es `null` (no hace falta añadir `jarvis-medio:`;
  si algún día se pone, `img-src`/`media-src` deben incluirlo).
- **Pantalla flotante** (ventana `holo`, creada en tiempo de ejecución): transparente, sin decoración, fuera de la barra de tareas, siempre
  encima, en todos los escritorios, sin robar el foco, título `jarvis-holo`. Muestra la respuesta en curso (lo que dijiste, el texto oración a
  oración y al final en markdown seguro, con la **onda de voz** de `tts.envelope`), medios (`medios.mostrar` / `contenido.tipo:"medios"`;
  clic → galería), resultados de búsqueda, el proceso levantado de v1.14 (`ejecutor.proceso`: nombre, estado, URL) y las confirmaciones
  pendientes (`atencion.requerida`, `ejecutor.solicitud`) con «Revisar en Jarvis ›» (trae la app y resalta la tarjeta). Modos «completo»
  (redimensionable desde la esquina) y «mini» (orbe animado; clic → completo). Se arrastra por la cabecera o el orbe; Esc / × la ocultan;
  AUTO = `holo.auto`. **Se atenúa a los 20 s** sin actividad; atenuada en modo orbe deja **pasar los clics** (input region vacía).
  Modo, tamaño y (en X11) posición en `$XDG_CONFIG_HOME/jarvis-ui/holo.json`; en Wayland la posición la recuerda la extensión.
- Control (`holoctl.js`): botón «Pantalla» (→ `holo.mostrar` / `holo.ocultar` al backend, que responde `{visible, modo, auto, motivo}`; sin
  backend v1.16 se hace en local); evento `holo.estado {visible, modo, auto, motivo?, contenido?}` (voz: «ponte en pantalla» / «quita la
  pantalla»); `holo.auto.set {activo}`; con `conversacion.continua.estado {activo:true}` (v1.15) + `auto`, **aparece sola** al responder
  (salvo que la cierres en ese turno) y se oculta al apagar el modo continuo si salió sola. Vías nuevas: `mostrar_medios` («Medios»),
  `holo_mostrar` / `holo_ocultar` («Pantalla» / «Quitar pantalla»).
- Límites en GNOME Wayland: ver `ui-overlay-gnome/README.md` § v1.16 (siempre encima, stick y posición los pone la extensión; sin ella la
  ventana es una normal más).

### v1.17 — control total, orbe vivo, una sola instancia y «Volver a encender Jarvis»
- **Tarjetas de OK de la web y del escritorio** (`ejecutor.solicitud` con `origen:"web"|"escritorio"`, misma tarjeta que v1.14 en
  `ejecutor.js`): «WEB · NECESITA TU OK» (azul) / «ESCRITORIO · NECESITA TU OK» (violeta), icono según la acción (enviar, cerrar, pagar,
  borrar, descargar, aceptar, ajuste, clic), el texto de la acción en grande (`comando`: «Enviar el formulario en aybarsac.com»), el destino
  (`destino`, o `carpeta` si falta), quién lo pidió (`pedido_por` / especialista) y la captura si llega un `medio_id` (aditivo, propuesto: el
  backend aún no lo manda). Permitir / Rechazar → `ejecutor.responder` como siempre; plegada: «Permitiste: … · destino».
- **Acciones libres** (`ejecutor.accion` tipo `web|chrome|escritorio|documento`) → «▸ Abrí Chrome con tu perfil aybarsac.com», «▸ Hice
  clic en "Reportes"» (color por tipo). Los pasos de «usar la computadora» (`paso`/`pasos_max`) van en **una** línea que se actualiza
  («▸ Paso 3/25 · clic en «Guardar»», «ver N pasos»).
- **«Jarvis está usando tu PC / tu Chrome»** (`control.js`, `#usando`): se deduce de esas acciones (un paso lo mantiene 45 s, el último 4 s,
  una acción suelta 12 s, abrir Chrome 8 s) y de las tarjetas web/escritorio pendientes. «Parar» → `pc.cancelar {}` → `{cancelado}`.
  También en la pantalla flotante (franja con «PARAR» en el panel; insignia y arco ámbar en el orbe).
- **Orbe vivo** (`orbe.js`, ventana `holo` en modo mini, canvas 2D): reposo respira; escuchando con anillo al nivel del micrófono
  (`palabra.grabacion.nivel` si llega; si no, pulso) y ondas; pensando con partículas en órbita; hablando con el contorno hecho de la
  envolvente `tts.envelope`; error ámbar; apagado gris con el símbolo de encendido; pausado tenue. 30 fps vivo, 10–20 atenuado, 0 con
  «reducir animaciones» (un fotograma por cambio de estado; el nivel y la voz a 4 fps). Insignias: aprobaciones pendientes, procesos
  corriendo, manos libres, usando tu PC. Al pasar el ratón: la última frase de Jarvis (dentro del orbe y como tooltip). **Clic** → panel;
  **mantener pulsado** (550 ms) → `escucha.ptt` hasta soltar; botón del micrófono → PTT; **doble clic** (o tecla «o») → la app principal;
  arrastrar → mover. **Cambio respecto a v1.16**: el orbe atenuado ya no deja pasar los clics (con la región de entrada vacía no se podía
  pulsar ni despertar: parte del «no tiene funcionalidad»); se queda al 60 % de opacidad. `estadoVisual({orbeFantasma:true})` lo recupera.
- **Cerrar y reabrir**: cerrar la ventana principal oculta la `holo` y termina la app (antes la `holo` mantenía vivo el proceso).
  **Una sola instancia** (`src-tauri/src/instancia.rs`, sin `tauri-plugin-single-instance`, que no está offline): socket
  `$XDG_RUNTIME_DIR/jarvis/ui.sock` (0600, `SO_PEERCRED` mismo UID, toma bajo `flock` de `ui.lock`); una segunda instancia manda `mostrar`,
  la primera muestra/des-minimiza/enfoca su ventana y la segunda sale con 0. Al arrancar se cierra el descriptor heredado del candado del
  lanzador (`…/jarvis-app.lock`): con él abierto, relanzar desde el menú salía en silencio (`flock -n 9 || exit 0`). Solo en modo bus (los
  simuladores de medida pueden ir en paralelo).
- **Backend caído** (`encender.js`, `#apagado`): sin conexión y ≥ 3 reintentos fallidos (`estado_backend`) → «Jarvis está apagado» con
  **«Volver a encender Jarvis»**. SOLO al pulsarlo (un clic sintético no vale; nunca automático; ≥ 15 s entre dos) el núcleo
  (`encender_jarvis`) ejecuta el lanzador con `--solo-backend`, desacoplado (grupo propio, sin E/S). «Encendiendo… N s» → al reconectar
  «Jarvis está de vuelta»; a los 2 min sin conexión, «aún no responde» y reintentar. Sin sudo, sin tocar otros servicios. El orbe se pone
  gris y su panel lleva a la app (no enciende desde la `holo`).

### v1.19 — «Escucha lo que yo escucho»
- **Interruptor «Escucha»** en la cabecera (`escucha.js`, `#escb`, `role="switch"`, mismo patrón y estilo que «Manos libres», en violeta) →
  `escucha.continua {activa}`. Refleja `escucha.estado` (lo pide al conectar): apagada; escuchando, con un punto que late (quieto con «reducir
  animaciones»); «Pausada: reunión». Apagada por un motivo del backend lo dice: «Se apagó sola» (tope de 4 h), «No disponible» (sin monitor de
  audio: además, aviso con su mensaje al intentar encenderla), «Falló la captura». El `title` dice qué suena («Suena: «Not Afraid» de Eminem en
  Google Chrome»). Backend sin `escucha.*` (`desconocido`) → no aparece.
- **Tarjetas `escucha.tarjeta`** en la conversación: icono por tipo (canción, lo que escuché, recomendaciones, aviso), hora, título, texto,
  hasta 6 recomendaciones (con URL: «Abrir» → se le pide a Jarvis «Abre <url>», como en Navegación), fuentes por dominio, «Volver a ponerla» /
  «Abrir donde sonó» → `escucha.abrir {pista_id}` (con su mensaje) y la marca «Te lo dije en voz alta» si `hablada`. No se apilan: las seguidas
  van en un grupo «Escuchando contigo» que enseña las 3 últimas («Ver N anteriores»), la misma tarjeta se actualiza, la misma canción seguida
  sustituye a la anterior y hay como mucho 24 (se van las más viejas). `escucha.olvidada {todo:true}` las quita.
- **Tareas `tipo:"escucha"`** (vía `escucha_analizar`): misma barra y «Etapa n/4 · Reconociendo» que los análisis de v1.18 (`tareas.js`:
  `conEtapas`), sin pausa ni informe. Vías nuevas con su chip: `que_suena`, `escucha_analizar`, `escucha_continua`, `escucha_buscar`,
  `escucha_recomendar`.
- **Rust** (`v119.rs`): valida lo que sale (`escucha.continua {activa}`, `historial` con texto ≤ 500 / tipo / limite 1–200, `analizar` 5–120 s y
  pedido ≤ 500, `abrir` y `olvidar` con exactamente una forma) y normaliza lo que entra (estado coherente —apagada ⇔ `continua:false`—, pista,
  tarjeta recortada con URLs solo http/https e ids con su patrón). `hola` se suscribe a `escucha.*`; `escucha.ptt`/`escucha.oneshot` siguen igual.

## Variables
| Variable | Efecto |
|---|---|
| `JARVIS_BUS_SOCK` | Ruta del socket (por defecto `$XDG_RUNTIME_DIR/jarvis/bus-v1.sock`, sin fallback a /tmp) |
| `JARVIS_MEDIOS_DIR` | v1.16: carpeta de medios del backend (miniaturas que sirve `jarvis-medio://`); por defecto `~/.local/share/jarvis/medios` |
| `JARVIS_UI_SIM` | `1` conversación simulada · `ciclo` turnos en bucle (medir, `medir.sh`) · `modulos` simulador de módulos |
| `JARVIS_UI_DEBUG=1` | HUD de fps/latencia y logs `FPS`/`LATENCIA`/`UI turno …` en stderr (textos solo con `JARVIS_DEBUG_TEXT=1`) |
| `JARVIS_UI_QS` | Abre otra página/consulta (p. ej. `/prototipo-ab.html` = prototipo visual con teclas 1–0) |
| `JARVIS_UI_AUTOTEST` | Solo pruebas: pasos `texto|!mic|!detener|!esperar:ms|!captura:sufijo` que la UI ejecuta al conectar; Mi voz: `!voz`, `!enrolar`, `!frase`, `!activar:0/1`, `!borrar`, `!cerrarvoz`, `!tecla:Escape`; v1.2: `!libre` (espera a que acabe el turno), `!tip:<id>` (fija el detalle de un nodo), `!soltar`, `!grafo` (vuelve a pedirlo), `!lector`, `!cerrarlector`; v1.4: `!deleg:<acción>[:arg]` (`solicitud` espera la tarjeta, `editar`, `escribir:<texto>`, `listo`, `existente`, `nuevo`, `filtro:<t>`, `repo:<n>`, `permisos`, `ver[:destino|fin]`, `confirmar`, `cancelar`, `caducada`, `progreso[:n]`, `detener`, `detener-si`, `fin`, `resultado`, `cerrartira`), `!desarrollo`, `!cerrardesarrollo`; v1.7: `!arch:<acción>` (`solicitud` espera la tarjeta armada, `ver`, `sintetico` = clic sintético que debe ignorarse, `confirmar`, `cancelar`, `caducada`, `fin`, `resultado`). `!deleg:confirmar` y `!arch:confirmar` son los ÚNICOS caminos sin clic y solo existen con esta variable; v1.8: `!reu:<acción>[:arg]` (`abrir`, `titulo:<t>`, `iniciar`, `activa`, `segs:N`, `consejos:N`, `notas`, `arriba`, `abajo`, `hecho[:tipo]`, `pestanas:0/1`, `pestana:trans/notas/cons`, `consent`, `descartar`, `pedirnotas`, `terminar`, `acta`); v1.9: `!art:<acción>[:arg]` (`listo`, `ver`, `abrir[:id]`, `codigo`, `cerrar`, `panel`, `cerrarpanel`, `n:N`),
`!preg:<acción>[:arg]` (`pregunta`, `opcion:i`, `enviar`, `libre:<t>`, `escribir:<t>`, `respondida`, `sintetico`), `!sis:<acción>` (`solicitud`,
`sintetico`, `confirmar`, `cancelar`, `fin`, `ver`), `!est:<acción>` (`solicitud`, `confirmar`, `cancelar`, `progreso`, `mitad`, `pausado`, `pausar`,
`reanudar`, `detener`, `detener-si`, `fin`) y `!aten` (espera a que se haya atendido un `atencion.requerida`). `!sis:confirmar`, `!est:confirmar` y
`!preg:opcion` equivalen al clic del usuario y solo existen con esta variable; v1.10: `!est:carpetas|marcar:i|todas|ninguna|abrirexcl|ver|bloqueada` y `!flu:<acción>[:arg]` (`panel`, `cerrarpanel`, `lista`, `ver:i`, `borrar:i`, `borrar-si`, `ejecutar:i`, `borrador`, `verborrador`, `editar[:t]`, `confirmarpaso:i`, `sintetico`, `guardar`, `descartar`, `guardado`, `progreso`, `paso:n`, `esperando`, `detener`, `detener-si`, `fin`); `!flu:guardar` y `!flu:borrar-si` equivalen al clic y solo existen con esta variable; v1.12: `!tar:<acción>[:arg]` (`panel`, `cerrarpanel`, `curso[:n]`, `cola`, `herramienta[:h]`, `fase:f`, `fin[:resultado]`, `nfin:n`, `cancelar[:i]`, `cancelar-no`, `cancelar-si`, `ver[:i]`, `verburbuja`, `burbuja`) y `!pedido` (consulta `pedido_panel`); v1.13: `!tar:habla:id|sintesis`, `!equ:<acción>[:arg]` (`panel`, `cerrarpanel`, `cargado[:n]`, `estado:id,est`, `preguntar:id`, `mesa`, `elegir:id`, `pedido:<t>`, `convocar`, `escribir:<t>`, `ac[:n]`, `tecla:<key>`, `caja:<t>`, `vaciar`) y `!ventana:sinfoco|foco` (simula el foco: el shell headless no tiene teclado) |
| `JARVIS_UI_LANZADOR` | v1.17: lanzador de «Volver a encender Jarvis» (pruebas: uno falso). Por defecto `~/jarvis-personal/wt-app/scripts/jarvis-app` |
| `JARVIS_UI_REDUCIR_ANIMACIONES=1` | v1.17: fuerza «reducir animaciones» (además de prefers-reduced-motion) |
| `JARVIS_UI_INSTANCIA_SOCK` | v1.17: socket de instancia única (por defecto `$XDG_RUNTIME_DIR/jarvis/ui.sock`) |
| `WEBKIT_DISABLE_DMABUF_RENDERER` | Si falta, la app la pone a `1` (caídas del proceso web en el driver EGL de NVIDIA); definida (p. ej. `0`) se respeta |
| `JARVIS_UI_CAPTURA` (+`_MS`) | Solo pruebas: guarda la ventana en PPM (snapshot de WebKit) tras el primer turno o a los N ms; con pasos `!captura:x` → `<ruta>-x.ppm` |

## Núcleo Rust (`src-tauri/src/lib.rs`, `main.rs`)
- v1.14 (`src-tauri/src/v114.rs`): `hola` también suscribe `ejecutor.*`. `EjecutorEv` valida `ejecutor.solicitud` (ids sin rutas, nonce ≤ 512,
  comando ≤ 8000 sin caracteres de control salvo `\n`/`\t`, carpeta y motivo obligatorios, `origen` hermes|jarvis, `especialista` válido,
  `caduca_ts` aditivo), `ejecutor.proceso` (estado corriendo|terminado|fallo|detenido, `codigo` entero, `url` solo http/https sin espacios ni
  `<>"'\``; sin `nombre` → el comando), `ejecutor.salida` (≤ 50 líneas de ≤ 16 KiB) y `ejecutor.accion` (app|abrir|comando, resumen ≤ 600,
  `codigo` entero). Lo que sale: `ejecutor.responder` SOLO `{solicitud_id, nonce, aprobar}`, `ejecutor.procesos` vacío y
  `detener|suscribir|desuscribir|abrir_url` SOLO `{proceso_id}`. `normalizar_procesos` descarta los mal formados (≤ 100) y
  `normalizar_suscribir` deja ≤ 2000 líneas. Pruebas con los fixtures reales (`JARVIS_FIXTURES`, o los de `wt-ejecutar`/`wt-app` que tengan
  `ejecutor.*`; sin ellos la prueba avisa y se omite salvo con `JARVIS_FIXTURES_OBLIGATORIOS=1`).
- v1.13 (`src-tauri/src/v113.rs`): `equipo.listar` sale vacío y su respuesta se normaliza (id `^[a-z0-9][a-z0-9_-]{0,63}$`, nombre ≤ 60, rol ≤ 160,
  icono palabra ≤ 32, color `#rrggbb`, skills entero ≥ 0, estado libre|trabajando|en_cola, `tarea_id` solo si no está libre; mal formados
  descartados, ≤ 64). `tarea.inicio|progreso|fin` y `tarea.listar` admiten `especialista` (id válido), `especialistas` (1–4, distintos) y
  `via`; un id con ruta o una mesa de 5 se rechazan. Vías `consultar_especialista`/`mesa_especialistas`; nodo `especialista` con `icono` y
  `color` (inválidos → se omiten). Arreglo de v1.12 visto con los fixtures reales: `tarea.listar` del backend manda `estado: "ejecutando"`
  en curso y `estado` (no `resultado`) en recientes: antes se descartaban; ahora se aceptan. Id de tarea: solo letras, cifras, `-` y `_`
  (`../k-1` se rechaza). Pruebas con los fixtures reales de `wt-app/jarvis/ipc/schema/fixtures` (válidos e inválidos; `JARVIS_FIXTURES`).
- v1.12 (`src-tauri/src/v112.rs`): `hola` también suscribe `tarea.*`. `TareaEv` valida `tarea.inicio` (id sin espacios ≤ 100, título ≤ 300
  —sin título, «Tarea»—, `tipo` slug, `turno_id`/`inicio_ts` aditivos), `tarea.progreso` (`fase` ≤ 80, `herramienta` ≤ 120, `detalle` ≤ 2000)
  y `tarea.fin` (`resultado` ok|error|cancelada|tiempo_agotado, `resumen` obligatorio ≤ 4000, `texto_completo` ≤ 1 MB, `duracion_s`). A
  `tarea.listar` sale `{}` y a `tarea.cancelar` solo `{tarea_id}`; `normalizar_listar_tareas` descarta elementos mal formados o repetidos
  (≤ 50 por lista) y `normalizar_cancelar_tarea` da `{cancelada}`. `pedido_panel` (main.rs) lee el pedido de la extensión.
- v1.10 (`src-tauri/src/v110.rs`): `hola` también suscribe `flujo.*`; `VIAS` añade `flujo_crear|ejecutar|listar|editar`; `TIPOS_ATENCION`
  añade `flujo`. `estudio.solicitud` admite `carpetas` (`CarpetaEstudio`: ruta RELATIVA a `~` —`.` = sueltos—, sin `/` inicial, `~`, `..` ni
  segmentos vacíos; enteros; ≤ 8 proyectos; las entradas malas o repetidas se descartan, ≤ 200; si no es una lista el evento se rechaza) y
  `excluidas_resumen` (lista `{motivo, n}` o mapa; motivos con `/` se descartan). `estudio.responder` deja salir `carpetas` solo al aprobar
  (`validar_responder_estudio`: 1..200 rutas relativas válidas sin repetir; lista vacía → `invalido`). `validar` revisa `flujo.borrador`
  (`Flujo`: nombre 1..120, descripción ≤ 1000, ≤ 20 frases, ≤ 12 parámetros con nombre `[letras|dígitos|_]` único, tipo
  `texto|numero|fecha|opcion` —opción exige opciones—, 1..40 pasos con id corto único, acción de la lista del contrato, instrucción 1..4000,
  `confirmar` bool), `flujo.progreso` (estado `pendiente|en_curso|esperando_confirmacion|hecho|error|omitido`, ids, `indice ≤ total`) y
  `flujo.fin` (resultado `ok|parcial|cancelado|error`) → `Aviso::Flujo`. `enviar_cmd`: `flujo.listar` vacío, `flujo.leer|borrar|ejecutar` solo
  `flujo_id`, `flujo.cancelar` solo `ejecucion_id`, `flujo.guardar` id + `aprobado` + (al aprobar) el flujo validado sin fechas; las `resp`
  se normalizan (`normalizar_flujos`: descarta malas/repetidas y ordena por nombre; `normalizar_leer_flujo`).
- v1.9: `hola` también suscribe `artefacto.* atencion.* sistema.* estudio.*`; `VIAS` añade `crear_artefacto`, `preguntar`, `info_sistema`,
  `cambiar_ajuste`, `estudiar_carpetas`, `consultar_conocimiento`; `TIPOS_NODO` añade `tema`, `persona`, `documento`. `validar` revisa
  `artefacto.listo` (`Artefacto`: id `[A-Za-z0-9_.-]{1,128}`, título 1..300, tipo `pagina|documento|tabla|diagrama`, formato `html|md` con
  la extensión de la ruta a juego, origen `jarvis|delegacion`, ruta mostrable sin `..`, `bytes` entero, `creado_ts` opcional),
  `atencion.requerida` (`Atencion`: tipo corto, `ref_id` ≤ 200, título ≤ 300; `clase_atencion` lo reduce a delegacion/archivos/sistema/
  estudio/pregunta) y `atencion.resuelta`, `turno.pregunta` (`Pregunta`: ≤ 4 opciones no vacías ni repetidas, sin opciones → campo libre
  obligatorio y nunca múltiple), `sistema.cambio.solicitud` (`SolicitudSistema`: ajuste id corto, valores número/bool/texto ≤ 64/null,
  `valor_nuevo` obligatorio) y `sistema.cambio.fin` (`FinSistema`), `estudio.solicitud|progreso|fin` (`actual` solo como ruta RELATIVA:
  absoluta, `~` o con `..` se descarta; `hechos` ≤ `total`). `parse_linea` deja pasar de 64 KiB (hasta 6 MiB) solo la `resp` de
  `artefacto.leer`. `enviar_cmd`: de `artefacto.leer` solo sale el id; de `pregunta.responder` el id y la respuesta (texto 1..2000 o 1..4
  opciones); de `sistema.cambio.responder` y `estudio.responder` solo id/nonce/aprobado; `artefacto.listar`, `estudio.estado|pausar|
  reanudar|cancelar` van vacíos; las `resp` se validan (`normalizar_artefactos`: descarta las malas y repetidas, del más reciente al más
  antiguo; `normalizar_leer_artefacto` ≤ 2 MB; `normalizar_resp_sistema`; `normalizar_estado_estudio`). Comando `traer_al_frente` y
  plugin «guardia-navegacion» (`on_navigation`: solo `tauri:`, `http(s)://tauri.localhost` y `about:`; lo demás se bloquea y se registra
  «UI navegación BLOQUEADA»). El simulador interno (`JARVIS_UI_SIM=1`) aún no imita la v1.9: usar el bus falso.
- v1.8: `hola` también suscribe `reunion.*`; `VIAS` añade `reunion_iniciar`/`reunion_terminar`. `validar` revisa `reunion.estado`
  (`EstadoReunion`: `activa` bool; activa exige `reunion_id`, `inicio_ts` > 0 y `fuentes {mic, sistema}`; título ≤ 120;
  `aviso_consentimiento` bool; sin reunión basta `{"activa": false}`), `reunion.transcripcion` (`SegmentoReunion`: hablante
  `tu|otros`, texto 1..4000, `t_fin` ≥ `t_ini` ≥ 0), `reunion.notas` (markdown ≤ 60 000, `ts`), `reunion.consejo` (tipo
  `pregunta|riesgo|aclarar|dato|compromiso`, texto 1..500, prioridad entera 1..3) y `reunion.fin` (`acta_ruta` vacía o `~/`/absoluta
  sin `..`, `duracion_s` ≥ 0, `n_segmentos` entero) → `Aviso::Reunion`; ids `[A-Za-z0-9_.-]{1,64}`. `enviar_cmd`: de
  `reunion.iniciar` solo sale `titulo` (espacios normalizados, ≤ 120, vacío → `{}`), `terminar`/`estado`/`notas` van vacíos; las
  `resp` se validan (`reunion_id`, `acta_ruta`, estado y notas). Simulador: `reunion.*` con un guion de ~1 min (10 trozos, 2 notas,
  4 consejos) y, durante la reunión, respuestas con `hablada:false` sin «hablando» ni envelope.
- v1.6/v1.7: `hola` también suscribe `archivos.*`; `VIAS` añade `ver_pantalla` y `eliminar_archivos`. `validar` revisa
  `turno.vision` (`Vision`: fuente `portal|atspi`, `ancho`/`alto` enteros 0..100000 —`portal` exige tamaño—, `app` texto,
  `url_host` SOLO host: con ruta, consulta o espacios se rechaza) → `Turno::Vision`; `archivos.eliminar.solicitud`
  (`SolicitudEliminar`: id/nonce no vacíos, motivo ≤ 2000, 1..500 archivos con ruta absoluta o `~/` sin `..` ni repetidas, tipo
  `archivo|carpeta`, `tam_bytes` y `n_items` enteros ≥ 0, `caduca_ts` > 0) y `archivos.eliminar.fin` (`ResultadoEliminar`) →
  `Aviso::Archivos`. `enviar_cmd` deja salir de `archivos.eliminar.responder` solo `solicitud_id`/`nonce`/`aprobado` explícito
  (`validar_responder_eliminar`, nunca rutas) y valida la `resp` (`normalizar_resultado_eliminar`; `{}` al cancelar).
  Simulador: «pantalla / qué estoy viendo / lo que veo» → visión (con «texto» → captura denegada, solo texto); «archivo / carpeta /
  lee …» → `search_files`, `read_file`, `patch`; «navega / página» → `browser_*`; «borra / elimina / papelera» → solicitud de 4
  elementos (`~/Escritorio/temp.txt` falla con `no_existe`) y `archivos.eliminar.fin`.
- v1.4: `hola` también suscribe `delegacion.*`. `validar` revisa `delegacion.solicitud` (`SolicitudDeleg`: ids/nonce no vacíos,
  título ≤ 300, instrucción 1..20 000, destino `nuevo|existente` con ruta y rama git válida, permisos como listas de texto,
  `caduca_ts` > 0), `delegacion.progreso` (fase `inicio|herramienta|texto|fin`) y `delegacion.fin` (`FinDeleg`: resultado
  `ok|error|cancelada|tiempo_agotado`, commits con sha hex, `archivos_cambiados` entero, `duracion_s` ≥ 0) → `Aviso::Delegacion`.
  `enviar_cmd` filtra lo que sale (`validar_responder`: solo `solicitud_id`/`nonce`/`aprobado` explícito/`instruccion`/`destino`,
  `existente` exige `repo`; `validar_cancelar_deleg`) y normaliza lo que entra (`normalizar_listado`: historial del más reciente al
  más antiguo, entradas malas descartadas; `normalizar_proyectos`: rutas absolutas o `~/`, tipo `repo|jarvis`, sin duplicados).
  `TIPOS_NODO` añade `tarea`. Simulador: «desarrolla…/desarróllame…/claude…» → solicitud (repo existente si se nombra uno de
  `proyectos.listar`; «caduca» → 20 s), progreso con 6 herramientas en ~20 s, fin con 3 commits, nodos proyecto + tarea en el grafo,
  cancelación e historial.
- v1.3: `enviar_cmd` normaliza la `resp` de `enrolamiento.iniciar` (`InicioEnrol`: siempre `pasos` validados —fase
  frase|parrafo|libre, índices 1..n, texto, `min_voz_s` 0–600 o el de la fase—, también desde `frases` v1.1) y la de
  `perfil.estado` (`normalizar_perfil`: `far_estimado`/`frr_estimado` en 0..1 o `null`, `version_enrolamiento`,
  `recomendado_reenrolar` por defecto `false`). Eventos: `enrolamiento.frase` `fase`/`segmentos`, `enrolamiento.fin`
  `far_estimado`/`frr_estimado`/`impostores` (tipo `Calibracion`), `turno.hablante` `confianza`; todos opcionales (un backend
  v1.1 no los manda) y, si vienen, validados. El `motivo` de `enrolamiento.frase` ya solo se exige como texto.
- Cliente bus-v1: `hola` (suscribe `estado.* tts.* turno.* enrolamiento.* memoria.*`), reconexión, validación ligera (incl. `turno.inicio/transcripcion/oracion/fin`,
  `turno.fin` `rechazado`, `turno.hablante`, `enrolamiento.frase/fin`, v1.2 `turno.intencion/agente/respuesta`, `memoria.cambio`;
  tipos `Turno`, `Enrolamiento`, `Aviso::MemoriaCambio` y `Grafo` — la `resp` de `memoria.grafo` se valida en `enviar_cmd`),
  detección de huecos de `seq` y cambio de sesión. Emite a la webview `bus` (`{sobre,t_recv_ns,t_emit_ns}`) y `conexion` (`{conectado}`).
- `Conexion`: escritor compartido (`try_clone`) + mapa de pendientes por `id`; comando Tauri `enviar_cmd(nombre, datos)` → `resp.datos`
  o error `"<codigo>: <mensaje>"` (`desconectado`, `timeout` 5 s, `ocupado`, `invalido`, `desconocido`).
- `Sim`: simulador de conversación (también responde a `texto.enviar`, `escucha.ptt`, `turno.cancelar`). v1.1: `perfil.*` y
  `enrolamiento.*` (v1.3: 8 pasos; arranca sin perfil; el paso 3 falla una vez con `sin_voz` y el 7 con `muy_corta`; al
  terminar, calibración FAR 0,4 % / FRR 3,1 % / 99 voces ajenas; `turno.hablante` con `confianza`); con el perfil activo los turnos de voz
  alternan verificado / rechazado. v1.2: `memoria.grafo` (8 nodos de ejemplo) y router por palabras en `texto.enviar`:
  «recuerda que…» → recordar (nodo nuevo + `memoria.cambio`), «busca…»/«web» → buscar_web con progreso del agente,
  «código» → respuesta con bloque de código; todos los turnos emiten `turno.intencion` y `turno.respuesta`.

## Pruebas
- v1.14: `cargo test` (`v114::tests`: fixtures reales, solicitud/proceso/salida/acción válidos e inválidos, filtro de salida, normalización,
  hola); `node tests/v114.test.mjs` (estados, quién lo pide, caducidad, ANSI, tope de 2000, `código`, orden); `python3 tests/bus_falso.py --probar`
  incluye `probar_v114` (abrir app, comando libre, peligroso rechazado y aprobado con especialista, prohibido, caducidad, proceso con URL, salida
  solo suscrito, detener, fallo); bus falso: `--con-procesos`, `--caduca-ejecutor S`, `--escala-proceso F`; «abre X», «ejecuta `cmd`» («… caduca»
  → 12 s, «… desarrollador» → especialista), «levanta el proyecto X» («… ruidoso» → 2600 líneas, «… que falla»). Capturas:
  `GUION=capturas_v114.py tests/capturas-anidadas.sh DIR v114`. Autotest `!eje:<acción>[:arg]` (`solicitud`, `nsol:n`, `foco`, `ver`, `fondo`,
  `permitir`, `rechazar`, `intro`, `sintetico`, `copiar`, `caducada`, `plegada`, `panel`, `cerrarpanel`, `procesos:n`, `url`, `estado:i,e`,
  `consola:i`, `lineas:n`, `subir`, `detener:i`, `abrir:i`, `accion:n`); `!eje:permitir` equivale al clic y solo existe con `JARVIS_UI_AUTOTEST`.
- v1.12: `cargo test` (`v112::tests`: hola, eventos válidos/inválidos, salida de cancelar, listar, pedido de panel); `node tests/v112.test.mjs`
  (fases, progreso, explicaciones en lenguaje claro, duraciones, «hace…»); `python3 tests/bus_falso.py --probar` incluye `probar_v112`
  (turno libre, cola, cancelar en cola y en curso, ok + atención, error, tiempo agotado); bus falso: `--con-tareas`, `--tarea-en-curso`,
  `--tarea-sin-turno`, `--escala-tarea F`. Capturas: `GUION=capturas_v112.py tests/capturas-anidadas.sh DIR v112`.
- `cargo test` (en `src-tauri`): fixtures de wt-backend, eventos `turno.*`, eventos de voz v1.1 y de cerebro v1.2 (válidos e
  inválidos), validación/normalización de `memoria.grafo`, casado de respuestas por `ref`, timeout/desconexión, simulador
  (conversación, enrolamiento, verificación y router v1.2).
- `python3 tests/bus_falso.py --probar`: autoprueba del bus falso (incluye enrolamiento y verificación). Opciones del servidor:
  `--con-perfil` (arranca con perfil activo y calibrado), `--perfil-v1` (perfil antiguo con `recomendado_reenrolar`),
  `--enrol-v1` (imita un backend v1.1: `frases`, sin calibración ni confianza), `--sin-modelo` (`modelo_ok:false`).
  v1.3: enrolamiento de 8 pasos; en párrafo/habla libre (escala de pruebas) < 2,0 s de grabación → `muy_corta`. En el enrolamiento: grabación < 0,4 s →
  `sin_voz`, < 1,0 s → `muy_corta`, la 4.ª frase falla una vez con `inconsistente`; con perfil activo los turnos de voz
  alternan verificado / rechazado. v1.2: `--grafo vacio|ejemplo|grande` (solo «yo», 8 o 60 nodos) y el mismo router que el
  simulador (recordar / búsqueda web ~4 s con `turno.agente` / respuesta con código). `gjs -m tests/limitador.test.mjs`: limitador de 30 fps.
- `node tests/voz.test.mjs`: formato de la seguridad / FAR / FRR (sin calibración → no se muestra nada).
- `node tests/md.test.mjs`: markdown seguro (estructura, código, tablas, HTML crudo que queda como texto).
- `node tests/deleg.test.mjs`: cronómetro, duraciones, slug de la rama y fechas de la delegación.
- v1.4 en `cargo test`: eventos `delegacion.*` válidos/inválidos, `validar_responder`, listados y simulador de punta a punta
  (solicitud, nonce, edición + destino existente, ocupado, progreso, fin con commits, grafo, cancelación, caducidad, rechazo).
  En `bus_falso.py`: el mismo flujo (`--probar`), `--con-historial` (4 delegaciones pasadas y sus nodos `tarea`) y `--caduca S`.
- v1.6/v1.7 en `cargo test`: `turno.vision` válido/inválido (host con ruta → rechazado), `archivos.eliminar.*` válidos/inválidos,
  lo que sale en `archivos.eliminar.responder`, y el simulador (visión, archivos, navegador, eliminar: nonce, un solo uso, cancelar,
  caducidad). En `bus_falso.py --probar`: los mismos flujos (también `--caduca` y «caduca» → 20 s para la eliminación).
- `node tests/agente.test.mjs`: textos de herramientas (archivos, navegador, visión), estados y la marca de visión.
- `node tests/archivos.test.mjs`: tamaño legible, nº de elementos, resumen, motivos de fallo y rutas.
- v1.8 en `cargo test`: `reunion.*` válidos/inválidos (también uno futuro, que se deja pasar), lo que sale en `reunion.iniciar`, las
  `resp` y el simulador (guion ordenado y válido, ocupado, pregunta silenciosa, terminar con acta y fin). En `bus_falso.py --probar`:
  guion de ~2 min acelerado (24 trozos tú/otros, 3 notas, 6 consejos de los 5 tipos y prioridades 1–3), ocupado/invalido, pregunta
  en silencio, terminar → acta + fin + estado inactivo, por voz («acompáñame en la reunión» / «termina la reunión») y cierre
  automático (`--reunion-auto-fin`, motivo `tope`) sin audio del sistema (`--sin-sistema`). `--escala-reunion F` acelera el guion.
- v1.9 en `cargo test`: `v19_artefactos` (válidos/inválidos, listar ordenado y sin repetidos, leer ≤ 2 MB, líneas grandes solo para
  `artefacto.leer`), `v19_atencion_y_preguntas` (clases, inválidos, `pregunta.responder`, suscripciones, vías y tipos de nodo nuevos),
  `v19_sistema` y `v19_estudio`. En `bus_falso.py --probar` (`tests/bus_falso_v19.py`): artefactos de los 4 tipos y uno de ~300 KB, el de la
  delegación (origen `delegacion`), preguntas simple/múltiple/libre (por botón y por el turno siguiente), info del sistema, ajustes
  confirmado/cancelado/fallido y fuera de la lista blanca, estudio con pausa por turno y del usuario, fin con nodos tema/persona/documento y
  cancelación; `atencion.requerida` en cada solicitud. Opciones nuevas: `--con-artefactos`, `--escala-estudio F`, `--atencion-tras S`.
- `node tests/v19.test.mjs`: CSP y `prepararHtml` (la CSP siempre primero, sin `refresh`/`<base>`), rutas y fechas de artefactos,
  respuestas de preguntas y cierre por turno, valores legibles de ajustes, %/ETA/rutas/fases del estudio.
- **v1.19**: `cargo test --lib v119` (con los fixtures reales de `wt-escucha` —o `JARVIS_FIXTURES`—: válidos aceptados, inválidos rechazados o
  recortados); `node tests/v119.test.mjs` (interruptor, title, avisos, mazo de tarjetas, tareas de escucha); `python3 tests/bus_falso.py --probar`
  incluye `probar_v119`; bus falso: `--con-escucha`, `--sin-v119`, `--escucha-sin-monitor`, `--escala-escucha F`; «escucha conmigo», «deja de
  escuchar», «analiza lo que estoy escuchando», «¿qué suena?». Autotest `!esc:<acción>[:arg]` (`switch`, `oculto`, `estado:na|off|on|pausa`,
  `clic`, `title`, `tarjetas:n`, `grupos:n`, `abrir[:i]`, `pista`, `mas`, `info`).
- **v1.15**: `node tests/v115.test.mjs`; Rust `cargo test --lib v115` con los fixtures reales de `wt-manos` (o `JARVIS_FIXTURES_V115`);
  bus falso `bus_falso_v115.py` (`memoria.nodo` por tipo, narración con turno `narracion`, `conversacion.continua.*` con pausa por reunión,
  «Jarvis, silencio», «interrumpe»; `--continua-activa`, `--continua-sin-perfil`, `--sin-v115`); capturas
  `GUION=capturas_v115.py tests/capturas-anidadas.sh DIR v115` (autotest `!nodo:` y `!man:`; 29 comprobaciones).
- **Capturas sin tocar la sesión real**: `tests/capturas-anidadas.sh DIR [PREFIJO]` arranca un GNOME Shell 50 **headless** con su propia
  sesión D-Bus, XDG y runtime temporales (la isla de este repo copiada y apuntando al bus falso), y dentro la app con el autotest
  (`tests/capturas_v19.py`): A) artefactos, preguntas, sistema y estudio con capturas `PREFIJO-NN-*.png` (snapshot de WebKit) y un
  servidor en 127.0.0.1:59999 que comprueba que la página del artefacto no logra salir a la red; B) la app minimizada dentro del shell
  anidado + `--atencion-tras` → la ventana vuelve al frente con la tarjeta resaltada y la píldora ámbar aparece al cambiar de ventana.
- v1.10 en `cargo test` (`v110::tests`): carpetas válidas/descartadas, excluidas en lista o mapa, compatibilidad sin carpetas, lo que sale en
  `estudio.responder`, `flujo.*` válidos/inválidos, listar/leer/guardar/cancelar y suscripción/vías/atención. En `bus_falso.py --probar`
  (`tests/bus_falso_v110.py`): carpetas (marcadas por defecto, validación contra el inventario, ETA recalculada, formato v1.9 con
  `--estudio-sin-carpetas`), crear un flujo por la entrevista (respuesta por botón y por texto) → borrador → guardar editado / descartar, un
  solo uso, ejecutar por texto y con `flujo.ejecutar` (parámetro, confirmación «Sáltalo» → parcial, error → reintentar → ok), cancelar y borrar.
  Opciones nuevas: `--con-flujos` (3 flujos), `--escala-flujo F`, `--estudio-sin-carpetas`. `node tests/v110.test.mjs`: totales y ETA de lo
  marcado, motivos, marcadores, frases, validación, ids, forma canónica y progreso de los pasos. Capturas:
  `GUION=capturas_v110.py tests/capturas-anidadas.sh DIR v110` (mismo GNOME headless aislado; autotest `!est:carpetas|marcar:i|todas|ninguna|
  abrirexcl|ver|bloqueada` y `!flu:…`, ver la tabla de variables).
- v1.16 en `cargo test` (`v116::tests`): ids y fechas ISO, rutas servibles/sensibles/enlaces, protocolo (miniatura sí, enlazada no; original
  solo tras `medios.obtener`; Range 206/416; URLs inventadas 404), lista/obtener normalizados, lo que sale, eventos y **todos los fixtures
  reales** de wt-media (`JARVIS_FIXTURES_V116` para otra ruta: válidos aceptados; inválidos rechazados). `bus_falso.py --probar`
  (`tests/bus_falso_v116.py`): medios sintéticos, filtros, obtener, voz → `medios.mostrar`, `holo.*`. `node tests/v116.test.mjs`: filtros,
  fechas, arco, teclado, aparición automática, atenuado/clic a través, onda, procesos. Capturas: `GUION=capturas_v116.py
  tests/capturas-anidadas.sh DIR v116` (galería, visor, video, filtros, voz, ventana holo completa/orbe/atenuada/oculta, siempre encima
  comprobado con Shell.Eval en mutter; segunda pasada sin backend v1.16).
- **v1.17**: `cargo test` (`v117::tests` con los fixtures reales de `wt-control` —o `JARVIS_FIXTURES`—: tarjetas web/escritorio, pasos,
  `pc.cancelar`, `web.clientes`, `escritorio.estado`, instancia y encender; `v114::tests` acepta los nuevos orígenes y tipos);
  `node tests/v117.test.mjs` (control, encender, orbe, iconos/títulos/pasos de las tarjetas); `python3 tests/bus_falso.py --probar` incluye
  `probar_v117` y `probar_caida` (`--caer-tras S`: el backend se cae solo); bus falso: `--sin-v117`, `--escala-pc F`, `--caer-tras S`.
  Capturas: `GUION=capturas_v117.py tests/capturas-anidadas.sh DIR v117` (control total, orbe en cada estado, backend caído con lanzador
  FALSO, segunda instancia, cerrar la principal, reducir animaciones). Autotest: `!pc:activo:1|0|que:pc|chrome|paso:n|parar|detenido`,
  `!apagado:visible|sintetico|encender|encendiendo|conectado` (corren sin bus), `!inst:ocultar`, `!inst:visible:0|1`, `!eje:origen:web|
  grupo:n|verpasos`, `!holo:estado:<e>|vis:<v>|nivel:x|hover:1|frase:t|ins:a,b|largo|doble|clic1|mic|usando:1|parar|fps`.
- `node tests/reunion.test.mjs`: tipos y prioridades de consejo, cronómetro, marcas de tiempo, aviso de fuentes, resumen del acta y
  orden/duplicados de consejos. `node tests/md.test.mjs` cubre también las listas de tareas.
