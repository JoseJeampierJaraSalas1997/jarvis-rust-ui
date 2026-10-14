#!/usr/bin/env python3
"""Servidor bus-v1 FALSO para probar la app Jarvis sin backend (contrato F1 + app-v1).

Habla NDJSON en un socket Unix propio (por defecto $XDG_RUNTIME_DIR/jarvis/bus-app-test.sock) y se niega a usar
el socket real bus-v1.sock. Implementa: hola (suscripción por segmento, sesión), ping, estado.get,
texto.enviar (eco en 3 oraciones), escucha.ptt (alterna; grabaciones < 0,6 s dan turno.fin vacio/sin_voz),
turno.cancelar, y los eventos estado.cambio, turno.inicio/transcripcion/oracion/fin y tts.envelope (50 Hz, lotes de 5).
v1.1 (voz del usuario): perfil.estado/activar/borrar, enrolamiento.iniciar/cancelar y los eventos enrolamiento.frase/fin
y turno.hablante. Durante el enrolamiento, escucha.ptt graba muestras: < 0,4 s → sin_voz, < 1,0 s → muy_corta, la 4.ª
frase falla una vez con inconsistente; el resto se acepta. Con el perfil activo, los turnos de voz alternan verificado /
rechazado (turno.fin resultado "rechazado", motivo "voz_no_reconocida", sin transcripción).
v1.2 (cerebro): memoria.grafo (--grafo vacio|ejemplo|grande: solo «yo», 8 nodos o 60 nodos de ejemplo) y memoria.cambio;
texto.enviar pasa por un router falso que publica turno.intencion: «recuerda que …» → recordar (añade un dato al grafo y
emite memoria.cambio), «busca …»/«web» → buscar_web (turno.agente inicio/herramienta/fin durante ~4 s), «código» → respuesta
con un bloque de código; el resto → conversar (eco). Todos los turnos acaban con turno.respuesta (texto_completo + hablado).
v1.3 (enrolamiento largo calibrado): enrolamiento.iniciar devuelve 8 pasos en 3 fases (5 «frase», 2 «parrafo», 1 «libre»)
con min_voz_s; enrolamiento.frase añade fase y segmentos; en «parrafo»/«libre» (escala de pruebas) < 0,4 s → sin_voz y
< 2,0 s → muy_corta (equivale a los 15 s de voz del backend). enrolamiento.fin añade far_estimado 0,004, frr_estimado 0,031
e impostores 99; turno.hablante añade confianza; perfil.estado añade far_estimado, frr_estimado, version_enrolamiento y
recomendado_reenrolar. --perfil-v1 arranca con un perfil antiguo (5 frases, recomendado_reenrolar:true) y --enrol-v1 imita un
backend v1.1 (frases en vez de pasos, sin calibración ni confianza).
v1.4 (delegar desarrollo a Claude Code): «desarrolla …»/«desarróllame …»/«claude …» → turno.intencion delegar_desarrollo,
Jarvis dice «Te dejé la tarea en pantalla…» y publica delegacion.solicitud (nonce, destino nuevo o existente si se nombra un
repo de proyectos.listar, rama jarvis/<slug>-<AAAAMMDD-HHMM>, permisos, caduca_ts a --caduca s; con «caduca» en el texto, 20 s).
delegacion.responder (nonce/caducidad → invalido, otra en curso → ocupado; acepta instruccion y destino editados) arranca una
ejecución falsa: delegacion.progreso inicio → TodoWrite, Write, Write, Bash, texto, Edit, Bash → fin (~2,2 s por paso) y
delegacion.fin ok con 3 commits; añade al grafo el proyecto y la tarea (memoria.cambio) y al historial (delegacion.listar).
delegacion.cancelar → delegacion.fin cancelada. --con-historial arranca con 4 delegaciones pasadas (y sus nodos tarea).
v1.6 («¿qué estoy viendo?»): «pantalla»/«qué estoy viendo»/«lo que veo» → vía ver_pantalla, «Déjame ver.», turno.agente con
captura_pantalla y leer_ventana en paralelo (running → completed), turno.vision (portal 1568×441, Firefox, github.com) y la
respuesta; con «texto» en la petición la captura sale «denegado» y turno.vision es solo texto (atspi, 0×0).
v1.7 (archivos y navegador de Hermes): «archivo»/«carpeta» → tarea_agente con search_files, read_file y patch; «navega»/«página» →
browser_navigate, browser_snapshot, browser_click, browser_snapshot (running → completed). «borra»/«elimina»/«papelera» → vía
eliminar_archivos y archivos.eliminar.solicitud (4 elementos; nonce, caduca_ts a --caduca s, «caduca» → 20 s);
archivos.eliminar.responder (solo solicitud_id/nonce/aprobado; nonce o caducidad → invalido) → {eliminados, fallidos}
(~/Escritorio/temp.txt falla con no_existe) y el evento archivos.eliminar.fin. No toca ningún archivo.
v1.8 (acompañante de reuniones): reunion.iniciar {titulo?} → {reunion_id} (otra en curso → ocupado; título no texto o de más
de 120 → invalido), reunion.estado (activa, título, inicio_ts, fuentes mic/sistema, aviso_consentimiento:true), reunion.notas,
reunion.terminar → {acta_ruta} + reunion.fin (n_segmentos, duracion_s, motivo usuario) + reunion.estado activa:false. Al
iniciar se reproduce un guion de ~2 min: 24 trozos alternando «tu»/«otros», notas que se reemplazan 3 veces y 6 consejos de
los 5 tipos (prioridades 1–3). --escala-reunion F acelera o frena el guion; --sin-sistema arranca sin el audio del sistema
(motivo_sistema sin_monitor); --reunion-auto-fin cierra la reunión al acabar el guion (motivo tope). Durante la reunión las
respuestas salen solo en pantalla (turno.oracion hablada:false, sin «hablando» ni tts.envelope). «acompáñame en la reunión» /
«termina la reunión» → vías reunion_iniciar / reunion_terminar. No escribe el acta (la ruta es de ejemplo).
v1.9 y v1.10: ver bus_falso_v19.py (artefactos, preguntas, sistema, estudio, atención) y bus_falso_v110.py (carpetas del estudio
y flujos de trabajo: --con-flujos, --escala-flujo F, --estudio-sin-carpetas). v1.11: ver bus_falso_v111.py (palabra «Jarvis»
propia: --con-palabra, --palabra-no-activable, --escala-palabra F, --palabra-corta; v1.11.1 manos libres: --palabra-v111 (backend
anterior), --escala-auto F). v1.12: ver bus_falso_v112.py (tareas en segundo
plano: «investiga …» / «… en segundo plano»; --con-tareas, --tarea-en-curso, --tarea-sin-turno, --escala-tarea F). v1.13: ver
bus_falso_v113.py (equipo de especialistas: «@investigador …», «pregúntale al analista …», «@a @b …» = mesa; --con-equipo,
--sin-equipo, --equipo-desconocido). v1.14: ver bus_falso_v114.py (ejecutar: «abre Spotify», «ejecuta `git status`», «ejecuta `rm -rf build`»
→ solicitud peligrosa, «levanta el proyecto pagos» → proceso con URL y consola; --con-procesos, --caduca-ejecutor S, --escala-proceso F).
--sin-equipo, --equipo-desconocido). v1.15: ver bus_falso_v115.py (detalle de nodo memoria.nodo, narración memoria.nodo.narrar, manos
libres permanente conversacion.continua.*; --continua-activa, --sin-v115).
v1.16: ver bus_falso_v116.py (galería multimedia y pantalla flotante: «enséñame la captura de ayer»,
«ponte en pantalla», «quita la pantalla», «activa manos libres»; --con-medios, --medios-desconocido).
v1.18: ver bus_falso_v118.py (memoria de navegación: navegacion.lista/olvidar/estado/modo, «comparte esta página» → navegacion.nueva
sin y con resumen, nodos pagina/tema; análisis en segundo plano: «en segundo plano, haz un análisis completo de …» → tarea con etapas,
tarea.pausar/reanudar e informe como artefacto; --con-navegacion, --sin-v118, --escala-analisis F).
v1.19: ver bus_falso_v119.py (escucha lo que suena: escucha.estado/continua/historial/analizar/abrir/olvidar, tarjetas escucha.tarjeta,
pausa por reunión, análisis como tarea tipo escucha con 4 etapas; «escucha conmigo», «deja de escuchar», «analiza lo que estoy
escuchando», «¿qué suena?»; --con-escucha, --sin-v119, --escucha-sin-monitor, --escala-escucha F).
v1.17: ver bus_falso_v117.py (control total: «abre Chrome con mi perfil de aybarsac», «en esa página dale clic a Reportes», «envía el
formulario» → tarjeta web, «cierra la ventana de LibreOffice» → tarjeta de escritorio, «usa la PC para …» → pasos y pc.cancelar, «mira este
documento»; --sin-v117, --escala-pc F, --caer-tras S: el backend se cae solo a los S s del primer hola).
No reproduce audio ni abre el micrófono. No ejecuta nada: ni claude, ni git.

Uso:
  python3 tests/bus_falso.py [--sock RUTA] [--con-perfil | --perfil-v1] [--enrol-v1] [--sin-modelo] [--grafo vacio|ejemplo|grande]
                             [--con-historial] [--caduca S] [--escala-reunion F] [--sin-sistema] [--reunion-auto-fin]
  python3 tests/bus_falso.py --probar           # autoprueba: arranca el servidor y lo ejercita con un cliente
  JARVIS_BUS_SOCK=RUTA ./src-tauri/target/release/ui-tauri
"""
import argparse, asyncio, json, math, os, secrets, signal, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bus_falso_v19 import V19, probar_v19  # noqa: E402  (v1.9: artefactos, preguntas, sistema, estudio y atención)
from bus_falso_v110 import V110, probar_v110  # noqa: E402  (v1.10: carpetas del estudio y flujos de trabajo)
from bus_falso_v111 import V111, probar_v111, probar_v1111  # noqa: E402  (v1.11: palabra «Jarvis» propia)
from bus_falso_v112 import V112, probar_v112  # noqa: E402  (v1.12: tareas del agente en segundo plano)
from bus_falso_v113 import V113, probar_v113  # noqa: E402  (v1.13: equipo de especialistas)
from bus_falso_v114 import V114, probar_v114  # noqa: E402  (v1.14: ejecutar — apps, comandos y procesos)
from bus_falso_v115 import V115, probar_v115  # noqa: E402  (v1.15: centro del grafo funcional y manos libres permanente)
from bus_falso_v116 import V116, probar_v116  # noqa: E402  (v1.16: galería multimedia y pantalla flotante)
from bus_falso_v117 import V117, probar_v117, probar_caida  # noqa: E402  (v1.17: control total y backend caído)
from bus_falso_v118 import V118, probar_v118  # noqa: E402  (v1.18: memoria de navegación y análisis en segundo plano)
from bus_falso_v119 import V119, probar_v119  # noqa: E402  (v1.19: escucha lo que yo escucho)

MAX_LINEA = 64 * 1024
ESTADO_INICIAL = {"estado": "inactivo", "modo": "ptt", "motivo": "arranque"}


RESPUESTA_CODIGO = """Aquí tienes una función en **Python** que cuenta las palabras de un texto:

```python
from collections import Counter

def contar_palabras(texto: str) -> dict[str, int]:
    \"\"\"Devuelve cuántas veces aparece cada palabra (sin distinguir mayúsculas).\"\"\"
    palabras = [p.strip('.,;:¡!¿?"()').lower() for p in texto.split()]
    return dict(Counter(p for p in palabras if p))

print(contar_palabras("Hola Jarvis, hola mundo"))  # {'hola': 2, 'jarvis': 1, 'mundo': 1}
```

Notas:
- `Counter` hace el conteo en una sola pasada.
- Si quieres ignorar *stopwords*, filtra la lista antes de contar.
- Para textos enormes conviene leer el archivo por líneas: `for linea in open(ruta, encoding="utf-8")`."""


# v1.6 / v1.7: respuestas de ejemplo y lo que «se eliminaría» (nada se toca de verdad)
RESPUESTA_VISION = ("Estás viendo el repositorio **jarvis-personal** en GitHub, en Firefox.\n\n- Arriba está abierta la pestaña *Pull requests* "
                    "con 2 abiertas.\n- El último commit es «ui-tauri: Mi voz v2».\n- A la derecha, la sección *About* no tiene descripción.\n\n"
                    "¿Quieres que te ayude con alguna de las pull requests?")
RESPUESTA_VISION_TEXTO = ("No pude capturar la pantalla, así que te respondo con el texto de la ventana.\n\nEs el artículo de Wikipedia "
                          "**«Inteligencia artificial»**: la sección visible trata de su historia, desde la conferencia de Dartmouth (1956) "
                          "hasta el aprendizaje profundo.")
RESPUESTA_NAVEGADOR = ("Entré a **ejemplo.org/horarios** con el navegador de Jarvis:\n\n| Día | Apertura | Cierre |\n|---|---|---|\n"
                       "| Lunes a viernes | 9:00 | 18:00 |\n| Sábado | 10:00 | 14:00 |\n\n> Bus falso: no se navegó de verdad.")
RESPUESTA_ARCHIVOS = ("Encontré `~/Documentos/notas/ideas.md` y añadí al final:\n\n```markdown\n## Pendientes de la app\n"
                      "- Probar la eliminación con confirmación\n- Revisar la marca de visión\n```\n\n> Bus falso: no se tocó ningún archivo.")
ARCHIVOS_ELIMINAR = [
    {"ruta": "~/Descargas/ubuntu-24.04-desktop-amd64.iso", "tipo": "archivo", "tam_bytes": 6_114_656_256},
    {"ruta": "~/Proyectos/prueba-vieja", "tipo": "carpeta", "tam_bytes": 48_312_004, "n_items": 37},
    {"ruta": "~/Descargas/factura-agosto (copia).pdf", "tipo": "archivo", "tam_bytes": 182_734},
    {"ruta": "~/Escritorio/temp.txt", "tipo": "archivo", "tam_bytes": 0},
]

# v1.8 — guion de la reunión falsa (~2 min): (segundo, hablante, texto). «tu» = micrófono, «otros» = audio del sistema.
GUION_REUNION = [
    (2, "otros", "Bueno, empecemos. La idea hoy es cerrar la fecha del lanzamiento del módulo de pagos."),
    (7, "tu", "Perfecto. Por mi lado el backend está listo; falta la integración con la pasarela."),
    (12, "otros", "¿Y las pruebas con el banco? La semana pasada quedaron pendientes."),
    (17, "tu", "Las corrimos el lunes y fallaron dos casos de reembolso parcial."),
    (22, "otros", "Entonces no podemos salir el quince. Propongo el veintidós."),
    (27, "tu", "El veintidós me parece bien si alguien se encarga de los reembolsos esta semana."),
    (32, "otros", "Lo puede ver Carla, pero hay que confirmarlo con ella; está con lo de facturación."),
    (37, "otros", "Además, soporte pidió un manual corto antes del lanzamiento."),
    (42, "tu", "Ese manual lo puedo escribir yo, pero necesito las capturas finales."),
    (47, "otros", "Las capturas te las paso el jueves."),
    (52, "tu", "Vale. ¿El presupuesto de la campaña sigue siendo el mismo?"),
    (57, "otros", "Sí, aunque marketing pidió un diez por ciento más para redes."),
    (62, "tu", "Necesito el desglose antes de aprobar eso; la última vez no cuadraban los números."),
    (67, "otros", "Te lo mando hoy. Otra cosa: ¿el límite de transacciones por día lo definimos?"),
    (72, "tu", "Todavía no. Riesgos dijo que lo revisaría, pero no tenemos fecha."),
    (77, "otros", "Eso puede bloquear la salida si el banco nos lo pide en la certificación."),
    (82, "tu", "Cierto. Lo escalo hoy mismo con el área de riesgos."),
    (87, "otros", "Perfecto. ¿Hacemos un ensayo general el lunes veinte?"),
    (92, "tu", "Sí, el lunes a las diez. Invito yo."),
    (97, "otros", "Genial. Y la comunicación a clientes, ¿la hace producto o marketing?"),
    (102, "tu", "Producto redacta y marketing la envía, como en el lanzamiento anterior."),
    (107, "otros", "De acuerdo. Creo que eso es todo por hoy."),
    (112, "tu", "Gracias a todos. Resumo: lanzamiento el veintidós, ensayo el lunes y el límite diario pendiente."),
    (117, "otros", "Perfecto, hasta el lunes."),
]
NOTAS_REUNION = [
    (30, "## Temas\n- Fecha de lanzamiento del módulo de pagos\n- Pruebas con el banco\n\n## Preguntas abiertas\n"
         "- ¿Se corrigen a tiempo los dos casos de reembolso parcial?"),
    (66, "## Temas\n- Fecha de lanzamiento del módulo de pagos\n- Pruebas con el banco\n- Presupuesto de la campaña\n\n"
         "## Decisiones\n- Lanzamiento el **22** (no el 15)\n\n## Tareas\n- [ ] **Carla** — corregir los reembolsos parciales — esta semana *(por confirmar)*\n"
         "- [ ] **Tú** — manual corto para soporte — tras recibir las capturas (jueves)\n- [ ] **Marketing** — desglose del +10 % para redes — hoy\n\n"
         "## Preguntas abiertas\n- ¿Se aprueba el 10 % extra para redes?"),
    (104, "## Temas\n- Fecha de lanzamiento del módulo de pagos\n- Presupuesto de la campaña\n- Límite diario de transacciones\n- Comunicación a clientes\n\n"
          "## Decisiones\n- Lanzamiento el **22** (no el 15)\n- Ensayo general el **lunes 20 a las 10:00**\n- Producto redacta la comunicación y marketing la envía\n\n"
          "## Tareas\n- [ ] **Carla** — corregir los reembolsos parciales — esta semana *(por confirmar)*\n- [ ] **Tú** — manual corto para soporte — tras el jueves\n"
          "- [ ] **Marketing** — desglose del +10 % para redes — hoy\n- [ ] **Tú** — escalar el límite diario con riesgos — hoy\n- [ ] **Tú** — invitar al ensayo general\n\n"
          "## Preguntas abiertas\n- ¿Cuál es el límite diario de transacciones?\n- ¿Se aprueba el 10 % extra para redes?"),
]
CONSEJOS_REUNION = [
    (19, "pregunta", "Pregunta qué casos de reembolso parcial fallaron exactamente y quién los está revisando.", 2),
    (35, "compromiso", "La corrección de reembolsos no tiene dueño confirmado: confírmalo con Carla antes de cerrar la fecha.", 1),
    (50, "dato", "Falta la fecha exacta en que llegan las capturas para el manual.", 3),
    (64, "aclarar", "Aclara si el 10 % extra de marketing sale del mismo presupuesto o es adicional.", 2),
    (79, "riesgo", "El límite diario sin definir puede bloquear la certificación con el banco: pide una fecha a riesgos.", 1),
    (99, "pregunta", "Pregunta quién aprueba el texto final de la comunicación a clientes.", 3),
]
ELIMINAR_FALLA = "~/Escritorio/temp.txt"   # al confirmar «ya no existe» (para ver un fallido)


def grafo_inicial(tipo):
    """Grafo de memoria de ejemplo (contrato app-v1 §v1.2). vacio = solo «yo»; ejemplo = 8 nodos; grande = 60 nodos."""
    yo = {"id": "yo", "tipo": "yo", "etiqueta": "Jeampier", "detalle": "Tú: el núcleo de lo que Jarvis sabe."}
    if tipo == "vacio":
        return [yo], []
    if tipo == "ejemplo":
        nodos = [yo,
                 {"id": "u-1", "tipo": "dato", "etiqueta": "Vive en Lima", "detalle": "Jeampier vive en Lima (Perú)."},
                 {"id": "u-2", "tipo": "dato", "etiqueta": "Café bien cargado", "detalle": "Por las mañanas toma el café bien cargado, sin azúcar."},
                 {"id": "u-3", "tipo": "dato", "etiqueta": "Trabaja en AybarCorp", "detalle": "Trabaja en AybarCorp, en el área de tecnología y datos."},
                 {"id": "s-1", "tipo": "skill", "etiqueta": "resumen-diario", "detalle": "Resume la agenda y los pendientes del día."},
                 {"id": "s-2", "tipo": "skill", "etiqueta": "busqueda-web", "detalle": "Busca en la web y cita las fuentes."},
                 {"id": "h-1", "tipo": "sesion", "etiqueta": "Plan de la app Jarvis", "detalle": "Sesión del 10 de octubre."},
                 {"id": "p-1", "tipo": "proyecto", "etiqueta": "Jarvis", "detalle": "Asistente de voz personal (backend Python + app Tauri)."}]
        aristas = [{"de": "yo", "a": x, "tipo": "sabe"} for x in ("u-1", "u-2", "u-3")] + \
                  [{"de": "yo", "a": "s-1", "tipo": "usa"}, {"de": "yo", "a": "s-2", "tipo": "usa"}, {"de": "yo", "a": "p-1", "tipo": "trabaja_en"},
                   {"de": "h-1", "a": "p-1", "tipo": "sobre"}, {"de": "u-3", "a": "p-1", "tipo": "relacionado"}]
        return nodos, aristas
    datos = ["Vive en Lima", "Café bien cargado", "Trabaja en AybarCorp", "Prefiere respuestas breves", "Usa Ubuntu con GNOME",
             "Su mamá se llama Rosa", "Juega fútbol los sábados", "Alérgico a los mariscos", "Habla español e inglés",
             "Cumpleaños el 14 de marzo", "Le gusta el rock en español", "Va en bici al trabajo", "Teclado mecánico, switches marrones",
             "Lee ciencia ficción", "Su perro se llama Toby", "Desayuna pan con palta", "Hincha de Alianza Lima",
             "Prefiere el modo oscuro", "Aprende Rust", "Toma té por la tarde", "Usa el editor Zed", "Viaja a Cusco en diciembre",
             "Odia las reuniones largas", "Duerme a las 11 p. m.", "Su hermana vive en Arequipa", "Quiere aprender piano"]
    skills = ["resumen-diario", "busqueda-web", "redactar-correo", "plan-semanal", "explicar-codigo", "traducir", "recetas",
              "finanzas-personales", "revisar-pr", "clima", "noticias-tech", "recordatorios", "lista-compras", "aprender-rust"]
    sesiones = ["Plan de la app Jarvis", "Viaje a Cusco", "Revisión del bus IPC", "Presupuesto de octubre", "Receta de lomo saltado",
                "Ideas para el cumpleaños", "Depurar el VAD", "Comparar laptops", "Rutina de ejercicio", "Migración a Rust",
                "Correo al proveedor", "Notas de la reunión de datos"]
    proyectos = ["Jarvis", "Modelo de datos AybarCorp", "Web pública Aybar", "Maqueta 3D Tigo", "Finanzas personales", "Bici eléctrica", "Blog personal"]
    nodos, aristas = [yo], []
    for i, e in enumerate(datos):
        nodos.append({"id": f"u-{i}", "tipo": "dato", "etiqueta": e, "detalle": f"{e}. (Entrada {i + 1} de USER.md)"})
        aristas.append({"de": "yo", "a": f"u-{i}", "tipo": "sabe"})
    for i, e in enumerate(skills):
        nodos.append({"id": f"s-{i}", "tipo": "skill", "etiqueta": e, "detalle": f"Skill «{e}» (SKILL.md)."})
        aristas.append({"de": "yo", "a": f"s-{i}", "tipo": "usa"})
    for i, e in enumerate(proyectos):
        nodos.append({"id": f"p-{i}", "tipo": "proyecto", "etiqueta": e, "detalle": f"Proyecto: {e}."})
        aristas.append({"de": "yo", "a": f"p-{i}", "tipo": "trabaja_en"})
    for i, e in enumerate(sesiones):
        nodos.append({"id": f"h-{i}", "tipo": "sesion", "etiqueta": e, "detalle": f"Sesión de Hermes: {e} (solo el título)."})
        aristas.append({"de": f"h-{i}", "a": f"p-{i % len(proyectos)}", "tipo": "sobre"})
    aristas += [{"de": "u-2", "a": "p-1", "tipo": "relacionado"}, {"de": "u-18", "a": "p-0", "tipo": "relacionado"},
                {"de": "s-4", "a": "p-0", "tipo": "usada_en"}, {"de": "s-7", "a": "p-4", "tipo": "usada_en"}]
    assert len(nodos) == 60, len(nodos)
    return nodos, aristas


# v1.4 — delegar desarrollo (mismas listas que el contrato §v1.4.5 y PERMITIDOS_DELEG/PROHIBIDOS_DELEG de lib.rs)
PERMITIDOS = ["Read", "Edit", "Write", "Glob", "Grep", "WebSearch", "WebFetch", "TodoWrite",
              "Bash(git status:*)", "Bash(git diff:*)", "Bash(git add:*)", "Bash(git commit:*)", "Bash(git log:*)", "Bash(ls:*)", "Bash(mkdir:*)",
              "Bash(python3:*)", "Bash(python:*)", "Bash(pytest:*)", "Bash(uv:*)", "Bash(node:*)", "Bash(npm:*)", "Bash(npx:*)", "Bash(cargo:*)"]
PROHIBIDOS = ["Bash(git push:*)", "Bash(git merge:*)", "Bash(git rebase:*)", "Bash(git reset:*)", "Bash(git checkout:*)",
              "Bash(sudo:*)", "Bash(curl:*)", "Bash(wget:*)", "Bash(ssh:*)", "Bash(scp:*)", "Bash(rm -rf:*)", "Bash(systemctl:*)"]
PROYECTOS = [("aybar-front-web", "~/aybar/aybar-front-web", "repo"), ("hermes", "~/jarvis-personal/hermes", "repo"),
             ("jarvis-app", "~/jarvis-personal/wt-app", "repo"), ("rust-bench", "~/jarvis-personal/rust-bench", "repo"),
             ("wt-backend", "~/jarvis-personal/wt-backend", "repo"), ("modelo-datos", "~/aybar/modelo-datos", "repo"),
             ("conversor-monedas", "~/jarvis-proyectos/conversor-monedas", "jarvis"), ("notas-cli", "~/jarvis-proyectos/notas-cli", "jarvis")]
VACIAS = {"un", "una", "unos", "el", "la", "los", "las", "de", "del", "que", "en", "para", "con", "y", "me", "mi", "por", "favor", "jarvis",
          "desarrolla", "desarrollame", "desarrollar", "programa", "programame", "programar", "crea", "creame", "crear", "hazme", "haz",
          "claude", "code", "pequena", "pequeno", "simple", "caduca", "rapido", "rapida", "repo", "proyecto"}


def slug_de(texto):
    plano = texto.lower().translate(str.maketrans("áàäéèëíìïóòöúùüñ", "aaaeeeiiiooouuun"))
    plano = "".join(c if c.isascii() and c.isalnum() else " " for c in plano)
    p = [w for w in plano.split() if w not in VACIAS][:4]
    return "-".join(p) or "tarea"


def titulo_de(texto):
    w = texto.split()
    fuera = {"jarvis", "desarrolla", "desarróllame", "desarrollame", "programa", "prográmame", "programame", "crea", "créame", "creame",
             "hazme", "haz", "por", "favor", "con", "claude", "code", "un", "una", "en"}
    while w and w[0].lower().strip(",.;:!¡¿?") in fuera:
        w.pop(0)
    t = " ".join(w).rstrip(".!?,").strip()
    t = (t[:1].upper() + t[1:]) if t else "Tarea de desarrollo"
    return t if len(t) <= 80 else t[:79] + "…"


def instruccion_de(objetivo, nuevo):
    alcance = ("Proyecto nuevo desde cero (el directorio está vacío salvo el commit inicial)." if nuevo
               else "Cambios acotados sobre el código existente; no reorganices lo que no haga falta.")
    return (f"## Objetivo\n{objetivo}\n\n## Alcance\n- {alcance}\n- Código claro, comentado en español, y un `README.md` con cómo ejecutarlo.\n"
            "- Pruebas automáticas de lo principal.\n\n## Criterios de aceptación\n1. Se ejecuta siguiendo el README, sin pasos manuales ocultos.\n"
            "2. Las pruebas pasan (`pytest -q` o el equivalente del lenguaje).\n3. Cada paso relevante queda en un commit con mensaje en español.\n\n"
            "## Reglas\n- Trabaja **solo en este directorio**.\n- Haz commits en la rama actual; **no hagas push ni merge**.\n"
            "- Termina con un resumen en español de lo hecho y cómo probarlo.")


def historial_ejemplo():
    """4 delegaciones pasadas (--con-historial): resultados variados, para el panel Desarrollo y los nodos tarea del grafo."""
    ahora = time.time()
    h = [("del-h1", ahora - 3 * 86400, "Conversor de monedas en Python", {"tipo": "nuevo", "ruta": "~/jarvis-proyectos/conversor-monedas"},
          "jarvis/conversor-monedas-20261010-1842", "ok", "Creé el conversor con `conversor.py`, 6 pruebas y README.\n\n**Probar:** `python3 -m pytest -q`",
          [("3fa9c21", "Estructura inicial y conversor.py"), ("b71e0d4", "Pruebas del conversor"), ("9c0d2e1", "README con cómo ejecutarlo")]),
         ("del-h2", ahora - 2 * 86400, "Lista de notas por línea de comandos", {"tipo": "nuevo", "ruta": "~/jarvis-proyectos/notas-cli"},
          "jarvis/notas-cli-20261011-0930", "ok", "CLI `notas` con añadir/listar/borrar y almacenamiento en JSON.",
          [("41de8aa", "CLI de notas con argparse"), ("0be3f19", "Pruebas y README")]),
         ("del-h3", ahora - 86400 + 3600, "Botón de modo oscuro en la web pública", {"tipo": "existente", "ruta": "~/jarvis-personal/delegaciones/aybar-front-web-boton",
          "repo": "~/aybar/aybar-front-web"}, "jarvis/aybar-front-web-boton-20261012-1105", "tiempo_agotado",
          "Se alcanzó el tope de 30 min con las pruebas de Laravel a medias. Quedó 1 commit con el interruptor y el CSS.", [("7aa01f3", "Interruptor de modo oscuro")]),
         ("del-h4", ahora - 5400, "Script para renombrar fotos por fecha", {"tipo": "nuevo", "ruta": "~/jarvis-proyectos/renombrar-fotos"},
          "jarvis/renombrar-fotos-20261013-0811", "cancelada", "Detuviste la delegación antes del primer commit.", [])]
    return [{"delegacion_id": i, "fecha": round(f, 3), "titulo": t, "destino": d, "rama": r, "resultado": res, "resumen": rs,
             "commits": [{"sha": a, "mensaje": m} for a, m in c]} for i, f, t, d, r, res, rs, c in h]


def ruta_por_defecto():
    rt = os.environ.get("XDG_RUNTIME_DIR")
    if not rt:
        sys.exit("bus_falso: falta XDG_RUNTIME_DIR (o usa --sock)")
    return os.path.join(rt, "jarvis", "bus-app-test.sock")


def casa(subs, nombre):
    """Suscripción por segmento (contrato F1 §4): 'estado', 'estado.' y 'estado.*' casan estado.cambio; '*' todo."""
    seg = nombre.split(".")
    for p in subs:
        if p == "*":
            return True
        ps = [x for x in p.rstrip("*").rstrip(".").split(".") if x]
        if ps and seg[:len(ps)] == ps:
            return True
    return False


class Cliente:
    def __init__(self, w):
        self.w, self.subs, self.seq, self.hola = w, [], 0, False

    def enviar(self, obj):
        try:
            self.w.write((json.dumps(obj, ensure_ascii=False) + "\n").encode())
        except Exception:
            pass

    def evento(self, nombre, datos):
        if not self.hola or not casa(self.subs, nombre):
            return
        self.seq += 1
        self.enviar({"v": 1, "tipo": "evento", "nombre": nombre, "ts": round(time.time(), 6), "seq": self.seq, "datos": datos})


class Jarvis(V19, V110, V111, V112, V113, V114, V115, V116, V117, V118, V119):
    """Estado de un Jarvis de mentira, compartido por todos los clientes."""

    FRASES = ["Jarvis, ¿qué tengo pendiente para hoy?", "Pon una alarma a las siete y media de la mañana.",
              "Recuérdame llamar a mamá cuando salga del trabajo.", "¿Cuánto tardo en llegar a la oficina con este tráfico?",
              "Apaga las luces del salón y baja un poco la música."]

    PARRAFOS = [
        "Esta mañana salí temprano de casa porque tenía una reunión en San Isidro. Pasé por la panadería de la esquina, compré "
        "unos panes con chicharrón y un jugo de papaya, y tomé un taxi por la Vía Expresa. El chofer me contó que su hija acababa "
        "de ingresar a la universidad y que estaba feliz, aunque algo preocupado por las pensiones. Llegué justo a tiempo, con el "
        "celular casi sin batería.",
        "Para el fin de semana quiero organizar un almuerzo con la familia en Chorrillos. La idea es preparar un cebiche de "
        "pescado fresco, un arroz con mariscos y, de postre, una mazamorra morada con arroz con leche. Hay que avisarle a mi "
        "hermano con tiempo, porque siempre llega tarde, y buscar una mesa grande por si viene la tía Rosa con los chicos. "
        "Después podríamos caminar por el malecón al atardecer.",
    ]
    CONSIGNA_LIBRE = "Cuéntame qué hiciste hoy o en qué estás trabajando."
    CALIBRACION = {"far_estimado": 0.004, "frr_estimado": 0.031, "impostores": 99}

    def pasos(self):
        p = [{"fase": "frase", "texto": f, "min_voz_s": 1.0} for f in self.FRASES]
        p += [{"fase": "parrafo", "texto": t, "min_voz_s": 15.0} for t in self.PARRAFOS]
        p.append({"fase": "libre", "texto": self.CONSIGNA_LIBRE, "min_voz_s": 15.0})
        return [dict(x, indice=k + 1) for k, x in enumerate(p)]

    def perfil_v2(self):
        return {"existe": True, "activo": True, "frases": 8, "umbral": 0.52, "version_enrolamiento": 2,
                "far_estimado": self.CALIBRACION["far_estimado"], "frr_estimado": self.CALIBRACION["frr_estimado"],
                "recomendado_reenrolar": False}

    def perfil_vacio(self):
        if self.enrol_v1:
            return {"existe": False, "activo": False, "frases": 0, "umbral": None}
        return {"existe": False, "activo": False, "frases": 0, "umbral": None, "version_enrolamiento": None,
                "far_estimado": None, "frr_estimado": None, "recomendado_reenrolar": False}

    def __init__(self, log, con_perfil=False, modelo_ok=True, grafo="ejemplo", perfil_v1=False, enrol_v1=False, con_historial=False, caduca=600.0,
                 escala_reunion=1.0, sin_sistema=False, reunion_auto_fin=False, con_artefactos=False, escala_estudio=1.0, atencion_tras=0.0,
                 con_flujos=False, escala_flujo=1.0, estudio_sin_carpetas=False,
                 con_palabra=False, palabra_no_activable=False, escala_palabra=1.0, palabra_corta=False,
                 palabra_v111=False, escala_auto=1.0,
                 con_tareas=False, tarea_en_curso=False, tarea_sin_turno=False, escala_tarea=1.0,
                 con_equipo=False, sin_equipo=False, equipo_desconocido=False,
                 con_procesos=False, caduca_ejecutor=300.0, escala_proceso=1.0,
                 continua_activa=False, sin_v115=False, continua_sin_perfil=False,
                 con_medios=False, medios_desconocido=False,
                 sin_v117=False, caer_tras=0.0, escala_pc=1.0,
                 sin_v118=False, con_navegacion=False, escala_analisis=1.0,
                 sin_v119=False, con_escucha=False, escucha_sin_monitor=False, escala_escucha=1.0):
        self.clientes, self.estado, self.n, self.tarea, self.turno = set(), dict(ESTADO_INICIAL), 0, None, None
        self.grabando_desde, self.sesion, self.log = None, secrets.token_hex(6), log
        # v1.1: perfil de voz y enrolamiento (umbrales de duración ajustables para la autoprueba)
        self.modelo_ok, self.enr, self.n_enr, self.n_voz = modelo_ok, None, 0, 0
        self.t_vacio, self.t_sin_voz, self.t_corta, self.t_largo = 0.6, 0.4, 1.0, 2.0
        self.enrol_v1 = enrol_v1
        self.nodos, self.aristas = grafo_inicial(grafo)
        self.t_agente = 1.0   # escala de los tiempos del agente (la autoprueba la acorta)
        # v1.4: delegaciones (pendiente de confirmar, en curso y su tarea asyncio, historial)
        self.caduca, self.t_deleg, self.n_deleg = caduca, 1.0, 0
        self.deleg_pend, self.deleg_curso, self.deleg_tarea, self.historial = None, None, None, []
        # v1.7: eliminación pendiente de confirmar
        self.elim_pend, self.n_elim = None, 0
        # v1.8: reunión en curso (dict) y su tarea asyncio con el guion
        self.reu, self.reu_tarea, self.n_reu = None, None, 0
        self.escala_reunion, self.sin_sistema, self.reunion_auto_fin = escala_reunion, sin_sistema, reunion_auto_fin
        self.iniciar_v19(con_artefactos=con_artefactos, escala_estudio=escala_estudio)
        self.iniciar_v110(con_flujos=con_flujos, escala_flujo=escala_flujo, estudio_sin_carpetas=estudio_sin_carpetas)
        self.iniciar_v111(con_palabra=con_palabra, palabra_no_activable=palabra_no_activable, escala_palabra=escala_palabra,
                          palabra_corta=palabra_corta, palabra_v111=palabra_v111, escala_auto=escala_auto)
        self.iniciar_v112(con_tareas=con_tareas, escala_tarea=escala_tarea, tarea_sin_turno=tarea_sin_turno, tarea_en_curso=tarea_en_curso)
        self.iniciar_v113(con_equipo=con_equipo, sin_equipo=sin_equipo, equipo_desconocido=equipo_desconocido)
        self.iniciar_v114(con_procesos=con_procesos, caduca_ejecutor=caduca_ejecutor, escala_proceso=escala_proceso)
        self.iniciar_v115(continua_activa=continua_activa, sin_v115=sin_v115, continua_sin_perfil=continua_sin_perfil)
        self.iniciar_v116(con_medios=con_medios, medios_desconocido=medios_desconocido)
        self.iniciar_v117(sin_v117=sin_v117, caer_tras=caer_tras, escala_pc=escala_pc)
        self.iniciar_v118(sin_v118=sin_v118, con_navegacion=con_navegacion, escala_analisis=escala_analisis)
        self.iniciar_v119(sin_v119=sin_v119, con_escucha=con_escucha, escucha_sin_monitor=escucha_sin_monitor, escala_escucha=escala_escucha)
        self.atencion_tras = atencion_tras
        if con_historial:
            self.historial = historial_ejemplo()
            for e in self.historial:
                self.grafo_tarea(e)
        if perfil_v1:   # perfil del método anterior: sin calibración, el backend v1.3 recomienda reenrolar
            self.perfil = {"existe": True, "activo": True, "frases": 5, "umbral": 0.6}
            if not enrol_v1:
                self.perfil.update(version_enrolamiento=1, far_estimado=None, frr_estimado=None, recomendado_reenrolar=True)
        elif con_perfil:
            self.perfil = {"existe": True, "activo": True, "frases": 5, "umbral": 0.6} if enrol_v1 else self.perfil_v2()
        else:
            self.perfil = self.perfil_vacio()

    def estado_perfil(self):
        return dict(self.perfil, modelo_ok=self.modelo_ok)

    async def luego(self, seg, *eventos):
        await asyncio.sleep(seg)
        for nombre, datos in eventos:
            if nombre == "estado.cambio":
                self.set_estado(datos["estado"], datos.get("motivo", "falso"))
            else:
                self.pub(nombre, datos)

    def ptt_enrolamiento(self):
        e = self.enr
        if self.grabando_desde is None:
            if self.ocupado():
                return False, ("ocupado", "Jarvis está pensando o hablando")
            self.grabando_desde = time.monotonic()
            self.set_estado("escuchando", "grabando")
            return True, {"grabando": True}
        dur, self.grabando_desde = time.monotonic() - self.grabando_desde, None
        i, total = e["indice"], e["total"]
        fase = "frase" if i <= 5 else "parrafo" if i <= 7 else "libre"
        base = {"sesion_id": e["sesion"], "indice": i, "total": total}
        if not self.enrol_v1:
            base["fase"] = fase
        largo = fase != "frase"
        # ventanas de 3 s con salto de 1,5 s (en escala de pruebas: 1 s de grabación ≈ 7,5 s de voz)
        seg = 1 if not largo else max(0, int((dur * 7.5 - 3) / 1.5) + 1)
        if dur < self.t_sin_voz:
            fr = dict(base, ok=False, calidad=0.05, motivo="sin_voz")
        elif dur < (self.t_largo if largo else self.t_corta):
            fr = dict(base, ok=False, calidad=0.31, motivo="muy_corta")
        elif i == 4 and not e["fallo4"]:
            e["fallo4"] = True
            fr = dict(base, ok=False, calidad=0.58, motivo="inconsistente")
        else:
            fr = dict(base, ok=True, calidad=round(min(0.98, 0.72 + 0.03 * i), 2))
        if not self.enrol_v1:
            fr["segmentos"] = seg if fr.get("motivo") != "sin_voz" else 0
        evs = [("enrolamiento.frase", fr)]
        if fr["ok"]:
            e["indice"] += 1
            if i == total:
                self.enr = None
                if self.enrol_v1:
                    self.perfil = {"existe": True, "activo": True, "frases": 5, "umbral": 0.6}
                    evs.append(("enrolamiento.fin", {"sesion_id": e["sesion"], "ok": True, "umbral": 0.6}))
                else:
                    self.perfil = self.perfil_v2()
                    evs.append(("enrolamiento.fin", dict({"sesion_id": e["sesion"], "ok": True, "umbral": 0.52}, **self.CALIBRACION)))
        self.log(f"enrolamiento paso {i} {fase} ({dur:.1f} s) -> {'ok' if fr['ok'] else fr['motivo']}")
        self.set_estado("pensando", "enrolamiento")
        self.tarea = asyncio.ensure_future(self.luego(0.8 if largo else 0.35, *evs, ("estado.cambio", {"estado": "inactivo", "motivo": "enrolamiento"})))
        return True, {"grabando": False}

    def hablante(self, tid, ok, sim, umbral, confianza):
        d = {"turno_id": tid, "verificado": ok, "similitud": sim, "umbral": umbral}
        if not self.enrol_v1:
            d["confianza"] = confianza
        return d

    def pub(self, nombre, datos):
        for c in list(self.clientes):
            c.evento(nombre, datos)

    def set_estado(self, e, motivo="falso"):
        self.estado = {"estado": e, "modo": "ptt", "motivo": motivo}
        self.pub("estado.cambio", self.estado)

    def ocupado(self):
        return (self.tarea is not None and not self.tarea.done()) or self.estado["estado"] in ("pensando", "hablando")

    def nuevo_turno(self):
        self.n += 1
        self.turno = f"t-{self.n}"
        return self.turno

    async def responder(self, tid, oraciones, completo=None, via="conversar", agente=(), espera=None, nuevo=None, vision=None):
        """agente: [(segundos, datos de turno.agente)]; espera: frase hablada mientras trabaja; nuevo: dato a recordar;
        vision: datos de turno.vision (v1.6), justo antes del fin del agente."""
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": via})
            idx = 0
            if agente:
                if espera:
                    self.pub("turno.oracion", dict({"turno_id": tid, "idx": 0, "texto": espera}, **({"hablada": False} if self.reu else {})))
                    idx = 1
                self.pub("turno.agente", {"turno_id": tid, "fase": "inicio"})
                for seg, d in agente:
                    await asyncio.sleep(seg * self.t_agente)
                    self.pub("turno.agente", dict(d, turno_id=tid, fase="herramienta"))
                await asyncio.sleep(1.0 * self.t_agente)
                if nuevo:
                    k = len(self.nodos)
                    self.nodos.append({"id": f"u-n{k}", "tipo": "dato", "etiqueta": nuevo[:40], "detalle": nuevo})
                    self.aristas.append({"de": "yo", "a": f"u-n{k}", "tipo": "sabe"})
                    self.pub("memoria.cambio", {})
                if vision:
                    self.pub("turno.vision", dict(vision, turno_id=tid))
                self.pub("turno.agente", {"turno_id": tid, "fase": "fin"})
            else:
                await asyncio.sleep(0.6)
            silencio = self.reu is not None   # v1.8: en reunión, solo pantalla (sin TTS)
            if not silencio:
                self.set_estado("hablando")
            for i, o in enumerate(oraciones):
                if silencio:
                    self.pub("turno.oracion", {"turno_id": tid, "idx": idx + i, "texto": o, "hablada": False})
                    await asyncio.sleep(0.25)
                else:
                    self.pub("turno.oracion", {"turno_id": tid, "idx": idx + i, "texto": o})
                    await self.envelope(tid, idx + i, 0.5 + 0.03 * len(o))
            hablado = "" if silencio else " ".join(([espera] if agente and espera else []) + list(oraciones))
            self.pub("turno.respuesta", {"turno_id": tid, "texto_completo": completo or " ".join(oraciones), "hablado": hablado})
            self.pub("turno.fin", {"turno_id": tid, "resultado": "ok"})
            self.set_estado("inactivo")
        except asyncio.CancelledError:
            pass

    # ---------- v1.4: delegar desarrollo ----------
    def grafo_tarea(self, e):
        """Nodo proyecto (por destino) y nodo tarea (por delegación) en memoria.grafo, como el backend real."""
        de = e["destino"]
        base = de.get("repo") or de.get("ruta") or ""
        nombre = base.rstrip("/").rsplit("/", 1)[-1] or "proyecto"
        pid = "proy-" + slug_de(nombre)
        if not any(n["id"] == pid for n in self.nodos):
            self.nodos.append({"id": pid, "tipo": "proyecto", "etiqueta": nombre, "detalle": f"Proyecto en {base}."})
            if any(n["id"] == "yo" for n in self.nodos):
                self.aristas.append({"de": "yo", "a": pid, "tipo": "proyecto"})
        tid = "tarea-" + e["delegacion_id"]
        res = {"ok": "terminada", "error": "con error", "cancelada": "cancelada", "tiempo_agotado": "tiempo agotado"}[e["resultado"]]
        self.nodos.append({"id": tid, "tipo": "tarea", "etiqueta": e["titulo"],
                           "detalle": f"Delegada a Claude Code · {res} · rama {e['rama']} · {len(e.get('commits') or [])} commits"})
        self.aristas.append({"de": tid, "a": pid, "tipo": "en"})

    def solicitud(self, texto):
        low = texto.lower()
        self.n_deleg += 1
        k = self.n_deleg
        existente = next((p for p in PROYECTOS if p[0] in low or p[0].replace("-", " ") in low), None)
        slug = f"{existente[0]}-{slug_de(texto).split('-')[0]}" if existente else slug_de(texto)
        rama = f"jarvis/{slug}-{time.strftime('%Y%m%d-%H%M')}"
        if existente:
            destino = {"tipo": "existente", "ruta": f"~/jarvis-personal/delegaciones/{slug}", "repo": existente[1], "rama": rama}
        else:
            destino = {"tipo": "nuevo", "ruta": f"~/jarvis-proyectos/{slug}", "rama": rama}
        titulo = titulo_de(texto)
        d = {"solicitud_id": f"sol-{k}", "nonce": secrets.token_hex(16), "titulo": titulo,
             "instruccion": instruccion_de(titulo, existente is None), "destino": destino,
             "permisos": {"permitidos": PERMITIDOS, "prohibidos": PROHIBIDOS},
             "caduca_ts": round(time.time() + (20.0 if "caduca" in low else self.caduca), 3)}
        self.deleg_pend = dict(d, slug=slug)
        self.log(f"delegacion.solicitud {d['solicitud_id']} destino={destino['tipo']} caduca en {d['caduca_ts'] - time.time():.0f} s")
        return d

    async def ejecutar(self, did, sol, destino, instruccion):
        """Ejecución FALSA de Claude Code: solo publica progreso y fin (no lanza procesos)."""
        ruta, rama, modulo = destino["ruta"], destino["rama"], sol["slug"].replace("-", "_")
        t0 = time.monotonic()
        pasos = [("inicio", None, f"Claude Code arrancó en {ruta}"), ("herramienta", "TodoWrite", "plan de 4 pasos"),
                 ("herramienta", "Write", f"{modulo}.py"), ("herramienta", "Write", f"tests/test_{modulo}.py"),
                 ("herramienta", "Bash", "pytest -q"), ("texto", None, "Las 6 pruebas pasan; ahora el README."),
                 ("herramienta", "Edit", "README.md"), ("herramienta", "Bash", 'git commit -m "README con cómo ejecutarlo"'),
                 ("fin", None, "Claude Code terminó")]
        self.n_herr = 0
        try:
            for fase, h, det in pasos:
                await asyncio.sleep(2.2 * self.t_deleg if fase != "inicio" else 0.3 * self.t_deleg)
                d = {"delegacion_id": did, "fase": fase, "detalle": det}
                if h:
                    d["herramienta"] = h
                    self.n_herr += 1
                self.deleg_curso.update(fase=fase, herramienta=h, detalle=det)
                self.pub("delegacion.progreso", d)
            commits = self.commits(3, modulo)
            resumen = (f"Creé **{sol['titulo']}** en `{ruta}`:\n\n- `{modulo}.py` con la lógica principal.\n"
                       f"- `tests/test_{modulo}.py` con 6 pruebas (todas pasan).\n- `README.md` con cómo ejecutarlo.\n\n"
                       f"**Cómo probarlo:**\n\n```bash\ncd {ruta}\npython3 -m pytest -q\n```")
            self.terminar(did, "ok", resumen, commits, 4, time.monotonic() - t0)
        except asyncio.CancelledError:
            pass

    def commits(self, n, modulo):
        msjs = [f"Estructura inicial y {modulo}.py", f"Pruebas de {modulo}", "README con cómo ejecutarlo"]
        return [{"sha": secrets.token_hex(20), "mensaje": msjs[i % 3]} for i in range(n)]

    def terminar(self, did, resultado, resumen, commits, archivos, dur):
        e = self.deleg_curso
        self.deleg_curso, self.deleg_tarea = None, None
        fin = {"delegacion_id": did, "resultado": resultado, "resumen": resumen, "rama": e["rama"], "ruta": e["destino"]["ruta"],
               "commits": commits, "archivos_cambiados": archivos, "duracion_s": round(dur, 1)}
        self.pub("delegacion.fin", fin)
        if resultado == "ok":   # v1.9: la delegación dejó una página (dist/index.html) → artefacto de Claude Code
            self.artefacto_delegacion(e["titulo"])
        h = {"delegacion_id": did, "fecha": round(time.time(), 3), "titulo": e["titulo"], "destino": e["destino"], "rama": e["rama"],
             "resultado": resultado, "resumen": resumen, "commits": commits}
        self.historial.append(h)
        self.grafo_tarea(h)
        self.pub("memoria.cambio", {})
        self.log(f"delegacion.fin {did} {resultado} ({len(commits)} commits)")

    def cmd_deleg(self, nombre, d):
        if nombre == "proyectos.listar":
            return True, {"proyectos": [{"nombre": n, "ruta": r, "tipo": t} for n, r, t in PROYECTOS]}
        if nombre == "delegacion.listar":
            en = None
            if self.deleg_curso:
                en = {k: self.deleg_curso.get(k) for k in ("delegacion_id", "titulo", "inicio_ts", "rama", "destino", "fase", "herramienta", "detalle")}
            return True, {"en_curso": en, "historial": list(reversed(self.historial))}
        if nombre == "delegacion.responder":
            p = self.deleg_pend
            if not isinstance(d.get("aprobado"), bool) or not d.get("nonce"):
                return False, ("invalido", "faltan nonce o aprobado")
            if not p or d.get("solicitud_id") != p["solicitud_id"]:
                return False, ("invalido", "solicitud desconocida o ya respondida")
            if not secrets.compare_digest(str(d["nonce"]), p["nonce"]):
                return False, ("invalido", "nonce incorrecto")
            if time.time() > p["caduca_ts"]:
                self.deleg_pend = None
                return False, ("invalido", "la solicitud caducó")
            if not d["aprobado"]:
                self.deleg_pend = None
                self.log(f"delegacion.responder {p['solicitud_id']}: cancelada por el usuario")
                return True, {}
            if self.deleg_curso:
                return False, ("ocupado", "ya hay una delegación en curso")
            instr = d.get("instruccion")
            if instr is not None and (not isinstance(instr, str) or not instr.strip() or len(instr) > 20000):
                return False, ("invalido", "instruccion vacía o demasiado larga")
            destino = dict(p["destino"])
            de = d.get("destino")
            if isinstance(de, dict):
                if de.get("tipo") == "existente":
                    if not de.get("repo"):
                        return False, ("invalido", "destino existente sin repo")
                    destino = {"tipo": "existente", "ruta": f"~/jarvis-personal/delegaciones/{p['slug']}", "repo": de["repo"], "rama": destino["rama"]}
                elif de.get("tipo") == "nuevo":
                    destino = {"tipo": "nuevo", "ruta": f"~/jarvis-proyectos/{p['slug']}", "rama": destino["rama"]}
                else:
                    return False, ("invalido", "destino.tipo inválido")
            self.deleg_pend = None
            did = f"del-{p['solicitud_id'].split('-')[-1]}-{secrets.token_hex(3)}"
            self.deleg_curso = {"delegacion_id": did, "titulo": p["titulo"], "inicio_ts": round(time.time(), 3), "rama": destino["rama"],
                                "destino": destino, "fase": "inicio", "herramienta": None, "detalle": None,
                                "instruccion_editada": instr is not None, "t0": time.monotonic()}
            self.log(f"delegacion.responder {p['solicitud_id']}: confirmada → {did} (instrucción {'editada' if instr is not None else 'original'},"
                     f" destino {destino['tipo']} {destino.get('repo') or destino['ruta']})")
            self.deleg_tarea = asyncio.ensure_future(self.ejecutar(did, p, destino, instr or p["instruccion"]))
            return True, {"delegacion_id": did}
        if nombre == "delegacion.cancelar":
            e = self.deleg_curso
            if not d.get("delegacion_id"):
                return False, ("invalido", "falta delegacion_id")
            if not e or e["delegacion_id"] != d["delegacion_id"]:
                return True, {"cancelada": False}
            if self.deleg_tarea:
                self.deleg_tarea.cancel()
            modulo = e["titulo"] and slug_de(e["titulo"]).replace("-", "_")
            commits = self.commits(1 if getattr(self, "n_herr", 0) >= 3 else 0, modulo)
            self.pub("delegacion.progreso", {"delegacion_id": e["delegacion_id"], "fase": "fin", "detalle": "detenida por el usuario"})
            self.terminar(e["delegacion_id"], "cancelada", "Detuviste la delegación. Lo que ya estaba en commits se queda en la rama; el resto se descartó.",
                          commits, 2 * len(commits), time.monotonic() - e["t0"])
            return True, {"cancelada": True}
        return None

    async def solicitar(self, tid, texto):
        """Vía delegar_desarrollo: solicitud en pantalla y Jarvis lo dice (no se ejecuta nada hasta delegacion.responder)."""
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "delegar_desarrollo"})
            await asyncio.sleep(0.8)
            sol = self.solicitud(texto)
            self.pub("delegacion.solicitud", sol)
            self.atencion("delegacion.solicitud", sol["solicitud_id"], sol["titulo"])   # v1.9
            frase = "Te dejé la tarea en pantalla para que la revises y confirmes."
            self.set_estado("hablando")
            self.pub("turno.oracion", {"turno_id": tid, "idx": 0, "texto": frase})
            await self.envelope(tid, 0, 2.0)
            self.pub("turno.respuesta", {"turno_id": tid, "texto_completo": frase, "hablado": frase})
            self.pub("turno.fin", {"turno_id": tid, "resultado": "ok"})
            self.set_estado("inactivo")
        except asyncio.CancelledError:
            pass

    # ---------- v1.7: eliminar con confirmación ----------
    def solicitud_eliminar(self, texto):
        self.n_elim += 1
        caduca = 20.0 if "caduca" in texto.lower() else self.caduca
        self.elim_pend = {"solicitud_id": f"elim-{self.n_elim}", "nonce": secrets.token_urlsafe(24), "caduca_ts": round(time.time() + caduca, 3),
                          "motivo": "Me pediste liberar espacio: son descargas viejas, una copia duplicada y un proyecto de prueba que ya no usas.",
                          "archivos": [dict(a) for a in ARCHIVOS_ELIMINAR]}
        self.log(f"archivos.eliminar.solicitud {self.elim_pend['solicitud_id']} ({len(ARCHIVOS_ELIMINAR)} elementos)")
        return dict(self.elim_pend)

    async def pedir_eliminar(self, tid, texto):
        """Vía eliminar_archivos: solicitud en pantalla y Jarvis lo dice (no se mueve nada hasta archivos.eliminar.responder)."""
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "eliminar_archivos"})
            await asyncio.sleep(0.6)
            sol = self.solicitud_eliminar(texto)
            self.pub("archivos.eliminar.solicitud", sol)
            self.atencion("archivos.eliminar.solicitud", sol["solicitud_id"], f"Mover {len(sol['archivos'])} elementos a la Papelera")   # v1.9
            frase = "Te dejé en pantalla lo que quiero eliminar para que lo confirmes."
            self.set_estado("hablando")
            self.pub("turno.oracion", {"turno_id": tid, "idx": 0, "texto": frase})
            await self.envelope(tid, 0, 2.0)
            self.pub("turno.respuesta", {"turno_id": tid, "texto_completo": frase, "hablado": frase})
            self.pub("turno.fin", {"turno_id": tid, "resultado": "ok"})
            self.set_estado("inactivo")
        except asyncio.CancelledError:
            pass

    def cmd_eliminar(self, d):
        if not isinstance(d.get("aprobado"), bool) or not d.get("solicitud_id") or not d.get("nonce"):
            return False, ("invalido", "faltan solicitud_id, nonce o aprobado (bool)")
        p = self.elim_pend
        if not p or p["solicitud_id"] != d["solicitud_id"]:
            return False, ("invalido", "solicitud desconocida o ya respondida")
        if not secrets.compare_digest(str(d["nonce"]), p["nonce"]):
            return False, ("invalido", "nonce incorrecto")
        self.elim_pend = None
        if time.time() > p["caduca_ts"]:
            return False, ("invalido", "la solicitud caducó")
        if not d["aprobado"]:
            self.log(f"archivos.eliminar.responder {p['solicitud_id']}: cancelada")
            return True, {}
        eliminados = [a["ruta"] for a in p["archivos"] if a["ruta"] != ELIMINAR_FALLA]
        fallidos = [{"ruta": a["ruta"], "motivo": "no_existe"} for a in p["archivos"] if a["ruta"] == ELIMINAR_FALLA]
        self.log(f"archivos.eliminar.responder {p['solicitud_id']}: {len(eliminados)} a la Papelera (de mentira), {len(fallidos)} fallidos")
        asyncio.ensure_future(self.luego(0.2, ("archivos.eliminar.fin", {"solicitud_id": p["solicitud_id"], "eliminados": eliminados, "fallidos": fallidos})))
        return True, {"eliminados": eliminados, "fallidos": fallidos}

    # ---------- v1.8: acompañante de reuniones ----------
    def estado_reunion(self):
        r = self.reu
        if not r:
            return {"activa": False}
        d = {"reunion_id": r["id"], "activa": True, "titulo": r["titulo"], "inicio_ts": r["inicio_ts"],
             "fuentes": {"mic": True, "sistema": not self.sin_sistema}, "aviso_consentimiento": True}
        if self.sin_sistema:
            d["motivo_sistema"] = "sin_monitor"
        return d

    def iniciar_reunion(self, titulo=None):
        self.n_reu += 1
        rid = "r-" + secrets.token_hex(4)
        titulo = titulo or "Reunión del " + time.strftime("%H:%M")
        self.reu = {"id": rid, "titulo": titulo, "inicio_ts": round(time.time(), 3), "t0": time.monotonic(), "n_seg": 0, "notas": ""}
        self.log(f"reunion.iniciar {rid} (escala {self.escala_reunion})")
        self.pub("reunion.estado", self.estado_reunion())
        self.reu_tarea = asyncio.ensure_future(self.guion_reunion(self.reu))
        return rid

    async def guion_reunion(self, r):
        """Reproduce el guion: transcripción alternada, notas que se reemplazan y consejos (~2 min con escala 1)."""
        linea = [(t, "reunion.transcripcion", (h, x)) for t, h, x in GUION_REUNION]
        linea += [(t, "reunion.notas", md) for t, md in NOTAS_REUNION]
        linea += [(t, "reunion.consejo", c) for t, *c in CONSEJOS_REUNION]
        linea.sort(key=lambda e: e[0])
        n_cons = 0
        try:
            for t, nombre, d in linea:
                await asyncio.sleep(max(0.0, r["t0"] + t * self.escala_reunion - time.monotonic()))
                if self.reu is not r:
                    return
                if nombre == "reunion.transcripcion":
                    if self.sin_sistema and d[0] == "otros":
                        continue   # sin el audio del sistema solo se transcribe el micrófono
                    r["n_seg"] += 1
                    dur = round(1.5 + len(d[1]) * 0.045, 2)
                    self.pub(nombre, {"reunion_id": r["id"], "seg_id": f"s-{r['n_seg']}", "hablante": d[0], "texto": d[1],
                                      "t_ini": float(t), "t_fin": t + dur})
                elif nombre == "reunion.notas":
                    r["notas"] = d
                    self.pub(nombre, {"reunion_id": r["id"], "markdown": d, "ts": round(time.time(), 3)})
                else:
                    n_cons += 1
                    tipo, texto, prio = d
                    self.pub(nombre, {"reunion_id": r["id"], "consejo_id": f"c-{n_cons}", "tipo": tipo, "texto": texto, "prioridad": prio})
            if self.reunion_auto_fin and self.reu is r:
                await asyncio.sleep(2 * self.escala_reunion)
                self.terminar_reunion("tope")
        except asyncio.CancelledError:
            pass

    def terminar_reunion(self, motivo="usuario"):
        r, self.reu = self.reu, None
        if self.reu_tarea and not self.reu_tarea.done() and motivo != "tope":
            self.reu_tarea.cancel()
        slug = slug_de(r["titulo"]) or "reunion"
        ruta = "~/Documentos/Jarvis/Reuniones/" + time.strftime("%Y-%m-%d-%H%M", time.localtime(r["inicio_ts"])) + f"-{slug}.md"
        dur = round(time.monotonic() - r["t0"], 1)
        self.log(f"reunion.terminar {r['id']} ({motivo}, {r['n_seg']} segmentos, {dur} s)")
        asyncio.ensure_future(self.luego(0.6, ("reunion.fin", {"reunion_id": r["id"], "acta_ruta": ruta, "duracion_s": dur,
                                                               "n_segmentos": r["n_seg"], "motivo": motivo}),
                                         ("reunion.estado", {"activa": False})))
        return ruta

    async def responder_reunion(self, tid, iniciar):
        if iniciar:
            if self.reu:
                return await self.responder(tid, ["Ya estoy acompañándote en una reunión."], via="reunion_iniciar")
            self.iniciar_reunion()
            return await self.responder(tid, ["Listo, te acompaño en la reunión.", "No hablaré hasta que termine: te dejo todo en pantalla."],
                                        via="reunion_iniciar")
        if not self.reu:
            return await self.responder(tid, ["No hay ninguna reunión en curso."], via="reunion_terminar")
        ruta = self.terminar_reunion()
        return await self.responder(tid, ["Reunión terminada.", f"Guardé el acta en {ruta}."], via="reunion_terminar")

    def cmd_reunion(self, nombre, d):
        if nombre == "reunion.estado":
            return True, self.estado_reunion()
        if nombre == "reunion.iniciar":
            t = d.get("titulo")
            if t is not None and (not isinstance(t, str) or len(t.strip()) > 120):
                return False, ("invalido", "titulo debe ser un string de hasta 120 caracteres")
            if self.reu:
                return False, ("ocupado", "ya hay una reunión en curso")
            return True, {"reunion_id": self.iniciar_reunion((t or "").strip() or None)}
        if nombre == "reunion.terminar":
            if not self.reu:
                return False, ("invalido", "no hay ninguna reunión en curso")
            return True, {"acta_ruta": self.terminar_reunion()}
        if nombre == "reunion.notas":
            if not self.reu:
                return False, ("invalido", "no hay ninguna reunión en curso")
            return True, {"reunion_id": self.reu["id"], "markdown": self.reu["notas"], "ts": round(time.time(), 3)}
        return None

    async def envelope(self, tid, idx, dur):
        lat = 40_000_000
        t0 = time.monotonic_ns() + lat
        n = int(dur * 50)
        for k in range(0, n, 5):
            frames = []
            for j in range(k, min(n, k + 5)):
                t = j / 50
                rms = max(0.0, min(1.0, 0.18 + 0.32 * abs(math.sin(t * 9.3)) * abs(math.sin(t * 2.1 + 1))))
                frames.append({"t_mono_ns": t0 + j * 20_000_000, "rms": round(rms, 4)})
            self.pub("tts.envelope", {"turno_id": tid, "oracion_id": f"{tid}.o{idx}", "hz": 50, "latencia_salida_ns": lat, "frames": frames})
            await asyncio.sleep(0.1)

    def router(self, tid, texto):
        """Router falso (v1.2): devuelve la corrutina que responde según la vía."""
        low = texto.lower()
        r = self.router_v119(tid, texto)  # v1.19: «escucha conmigo», «deja de escuchar», «analiza lo que estoy escuchando», «¿qué suena?»
        if r is None:
            r = self.router_v118(tid, texto)  # v1.18: «comparte esta página», «análisis completo de …»
        if r is None:
            r = self.router_v117(tid, texto)  # v1.17: Chrome con perfil, web, escritorio, usar la PC (antes que «abre …» de v1.14)
        if r is None:
            r = self.router_v114(tid, texto)  # v1.14: ejecutar («abre …», «ejecuta …», «levanta …»)
        if r is None:
            r = self.router_v115(tid, texto)  # v1.15: «Jarvis, silencio» apaga el modo continuo
        if r is None:
            r = self.router_v116(tid, texto)  # v1.16: medios y pantalla flotante (antes que «pantalla» de v1.6)
        if r is not None:
            return r
        r = self.router_v113(tid, texto)  # v1.13: equipo de especialistas (antes que v1.12: «@investigador investiga…» es una consulta)
        if r is not None:
            return r
        r = self.router_v112(tid, texto)  # v1.12: tareas en segundo plano (el turno no espera al agente)
        if r is not None:
            return r
        r = self.router_v110(tid, texto)  # v1.10: flujos (antes que v1.9: «crea un flujo de informe» no es un artefacto)
        if r is not None:
            return r
        r = self.router_v19(tid, texto)   # v1.9: artefactos, preguntas (y su respuesta), sistema y estudio
        if r is not None:
            return r
        if "reunión" in low or "reunion" in low:
            if any(k in low for k in ("termina", "acaba", "cierra", "fin de")):
                self.log(f"router {tid}: reunion_terminar")
                return self.responder_reunion(tid, False)
            if any(k in low for k in ("acompáñame", "acompañame", "empieza", "inicia", "toma notas")):
                self.log(f"router {tid}: reunion_iniciar")
                return self.responder_reunion(tid, True)
        if "desarroll" in low or "desarróll" in low or "claude" in low or "prográmame" in low or "programame" in low:
            self.log(f"router {tid}: delegar_desarrollo")
            return self.solicitar(tid, texto)
        if any(k in low for k in ("borra", "elimina", "papelera")):
            self.log(f"router {tid}: eliminar_archivos")
            return self.pedir_eliminar(tid, texto)
        if any(k in low for k in ("pantalla", "estoy viendo", "lo que veo", "tengo abierto")):
            solo = "texto" in low
            self.log(f"router {tid}: ver_pantalla{' (solo texto)' if solo else ''}")
            vis = ({"fuente": "atspi", "ancho": 0, "alto": 0, "app": "Firefox", "url_host": "es.wikipedia.org"} if solo
                   else {"fuente": "portal", "ancho": 1568, "alto": 441, "app": "Firefox", "url_host": "github.com"})
            return self.responder(tid, (["No pude capturar la pantalla, así que te respondo con el texto de la ventana.",
                                         "Es el artículo de Wikipedia sobre inteligencia artificial."] if solo else
                                        ["Estás viendo el repositorio jarvis-personal en GitHub.", "Tiene dos pull requests abiertas."]),
                                  via="ver_pantalla", espera="Déjame ver.", vision=vis,
                                  agente=[(0.3, {"herramienta": "captura_pantalla", "detalle": "running"}),
                                          (0.05, {"herramienta": "leer_ventana", "detalle": "running"}),
                                          (1.2, {"herramienta": "leer_ventana", "detalle": "completed"}),
                                          (1.0, {"herramienta": "captura_pantalla", "detalle": "denegado" if solo else "completed"})],
                                  completo=RESPUESTA_VISION_TEXTO if solo else RESPUESTA_VISION)
        if any(k in low for k in ("navega", "página", "pagina")):
            self.log(f"router {tid}: tarea_agente (navegador)")
            pasos = []
            for h in ("browser_navigate", "browser_snapshot", "browser_click", "browser_snapshot"):
                pasos += [(0.3, {"herramienta": h, "detalle": "running"}), (0.9, {"herramienta": h, "detalle": "completed"})]
            return self.responder(tid, ["Entré a la página y revisé los horarios.", "Te dejo el detalle en pantalla."], via="tarea_agente",
                                  espera="Un momento, lo reviso.", agente=pasos, completo=RESPUESTA_NAVEGADOR)
        if any(k in low for k in ("archivo", "carpeta")) or low.startswith("lee "):
            self.log(f"router {tid}: tarea_agente (archivos)")
            pasos = []
            for h in ("search_files", "read_file", "patch"):
                pasos += [(0.3, {"herramienta": h, "detalle": "running"}), (1.0, {"herramienta": h, "detalle": "completed"})]
            return self.responder(tid, ["Encontré tus notas y añadí la sección que pediste.", "Te dejo el cambio en pantalla."], via="tarea_agente",
                                  espera="Un momento, lo reviso.", agente=pasos, completo=RESPUESTA_ARCHIVOS)
        if low.startswith("recuerda que"):
            dato = texto[12:].strip().rstrip(".") or "algo"
            self.log(f"router {tid}: recordar")
            return self.responder(tid, ["Listo, lo recordaré."], via="recordar",
                                  agente=[(0.4, {"herramienta": "memory", "detalle": "guardando un dato nuevo"})], nuevo=dato)
        if "busca" in low or "web" in low:
            self.log(f"router {tid}: buscar_web")
            return self.responder(tid, ["Encontré tres resultados relevantes.", "Te dejo el resumen en pantalla."], via="buscar_web",
                                  espera="Un momento, lo busco.",
                                  agente=[(0.5, {"herramienta": "web", "detalle": "buscando: " + texto[:60]}),
                                          (1.5, {"herramienta": "web", "detalle": "leyendo 3 resultados"}),
                                          (1.0, {"herramienta": "session_search"})],
                                  completo="Esto es lo que encontré:\n\n1. **Fuente uno** — resumen breve de la primera página.\n"
                                           "2. **Fuente dos** — datos complementarios: https://ejemplo.org/articulo\n"
                                           "3. **Fuente tres** — una opinión distinta.\n\n> Resultado del bus falso: no se consultó la web de verdad.")
        if "código" in low or "codigo" in low or "script" in low:
            self.log(f"router {tid}: conversar (código)")
            return self.responder(tid, ["Te escribí una función en Python que cuenta palabras.", "La tienes completa en pantalla."],
                                  completo=RESPUESTA_CODIGO)
        corto = texto if len(texto) <= 80 else texto[:80] + "…"
        return self.responder(tid, [f"Has dicho: «{corto}».", "Te respondo desde el bus de pruebas.", "Fin de la respuesta de eco."])

    def cmd(self, nombre, d):
        """Devuelve (ok, datos) o (False, (codigo, mensaje))."""
        if nombre == "ping":
            return True, {}
        if nombre == "memoria.grafo":
            return True, {"nodos": self.nodos, "aristas": self.aristas, "actualizado": round(time.time(), 3)}
        if nombre == "estado.get":
            return True, self.estado
        r = self.cmd_v118(nombre, d)   # v1.18: navegacion.*, tarea.pausar|reanudar y memoria.nodo de páginas, temas y análisis
        if r is not None:
            return r
        r = self.cmd_v119(nombre, d)   # v1.19: escucha.estado|continua|historial|analizar|abrir|olvidar (escucha.ptt sigue abajo)
        if r is not None:
            return r
        r = self.cmd_deleg(nombre, d)
        if r is not None:
            return r
        r = self.cmd_v19(nombre, d)
        if r is not None:
            return r
        r = self.cmd_v110(nombre, d)
        if r is not None:
            return r
        r = self.cmd_v111(nombre, d)
        if r is not None:
            return r
        r = self.cmd_v112(nombre, d)
        if r is not None:
            return r
        r = self.cmd_v113(nombre, d)
        if r is not None:
            return r
        r = self.cmd_v117(nombre, d)   # v1.17 (antes que v1.14: responde las tarjetas web/escritorio)
        if r is None:
            r = self.cmd_v114(nombre, d)
        if r is None:
            r = self.cmd_v115(nombre, d)
            r = self.anotar_nodo_v116(nombre, r)   # v1.16: las sesiones traen su bloque de medios
        if r is None:
            r = self.cmd_v116(nombre, d)
        if r is not None:
            return r
        if nombre.startswith("reunion."):
            r = self.cmd_reunion(nombre, d)
            if r is not None:
                return r
        if nombre == "archivos.eliminar.responder":
            return self.cmd_eliminar(d)
        if nombre == "perfil.estado":
            return True, self.estado_perfil()
        if nombre == "perfil.activar":
            if not isinstance(d.get("activo"), bool):
                return False, ("invalido", "falta activo (bool)")
            if not self.perfil["existe"]:
                return False, ("invalido", "no hay perfil de voz")
            self.perfil["activo"] = d["activo"]
            return True, {"activo": d["activo"]}
        if nombre == "perfil.borrar":
            borrado = self.perfil["existe"]
            self.perfil = self.perfil_vacio()
            return True, {"borrado": borrado}
        if nombre == "enrolamiento.iniciar":
            if not self.modelo_ok:
                return False, ("invalido", "modelo de voz no disponible")
            if self.ocupado() or self.grabando_desde is not None:
                return False, ("ocupado", "hay un turno en curso")
            self.n_enr += 1
            total = 5 if self.enrol_v1 else 8
            self.enr = {"sesion": f"enr-{self.n_enr}", "indice": 1, "fallo4": False, "total": total}
            self.log(f"enrolamiento.iniciar {self.enr['sesion']} ({'v1' if self.enrol_v1 else 'v2'})")
            if self.enrol_v1:
                return True, {"sesion_id": self.enr["sesion"], "total": 5, "frases": self.FRASES}
            return True, {"sesion_id": self.enr["sesion"], "total": 8, "pasos": self.pasos()}
        if nombre == "enrolamiento.cancelar":
            if self.enr:
                self.log(f"enrolamiento.cancelar {self.enr['sesion']}")
                self.enr = None
                if self.grabando_desde is not None:
                    self.grabando_desde = None
                    self.set_estado("inactivo", "cancelado")
            return True, {}
        if nombre == "escucha.ptt" and self.enr:
            return self.ptt_enrolamiento()
        if nombre == "escucha.ptt" and self.pal:   # v1.11: cada clic graba una repetición de la palabra (sin turno)
            return self.ptt_palabra()
        if nombre == "texto.enviar" and self.pal:
            return False, ("ocupado", "grabación de la palabra «Jarvis» en curso")
        if nombre == "texto.enviar" and self.enr:
            return False, ("ocupado", "grabación del perfil de voz en curso")
        if nombre == "texto.enviar":
            texto = (d.get("texto") or "").strip() if isinstance(d.get("texto"), str) else ""
            if not (1 <= len(texto) <= 2000):
                return False, ("invalido", "texto vacío o de más de 2000 caracteres")
            if self.ocupado() or self.grabando_desde is not None:
                return False, ("ocupado", "hay un turno en curso")
            tid = self.nuevo_turno()
            self.log(f"texto.enviar -> {tid} ({len(texto)} car.)")
            self.pub("turno.inicio", {"turno_id": tid, "activacion": "texto"})
            self.pub("turno.transcripcion", {"turno_id": tid, "texto": texto, "stt_s": 0})
            self.tarea = asyncio.ensure_future(self.router(tid, texto))
            return True, {"turno_id": tid}
        if nombre == "escucha.ptt":
            if self.grabando_desde is None:
                if self.ocupado():
                    return False, ("ocupado", "Jarvis está pensando o hablando")
                tid = self.nuevo_turno()
                self.grabando_desde = time.monotonic()
                self.pub("turno.inicio", {"turno_id": tid, "activacion": "ptt"})
                self.set_estado("escuchando", "grabando")
                self.log(f"escucha.ptt abre {tid}")
                return True, {"grabando": True}
            dur, self.grabando_desde, tid = time.monotonic() - self.grabando_desde, None, self.turno
            self.log(f"escucha.ptt cierra {tid} ({dur:.1f} s)")
            verifica = self.perfil["activo"] and self.modelo_ok and dur >= self.t_vacio
            if verifica:
                self.n_voz += 1
            if dur < self.t_vacio:
                self.pub("turno.fin", {"turno_id": tid, "resultado": "vacio", "motivo": "sin_voz"})
                self.set_estado("inactivo")
            elif verifica and self.n_voz % 2 == 0:
                u = self.perfil["umbral"]
                self.log(f"voz no reconocida en {tid}")
                self.pub("turno.hablante", self.hablante(tid, False, 0.23, u, 0.01))
                self.pub("turno.fin", {"turno_id": tid, "resultado": "rechazado", "motivo": "voz_no_reconocida"})
                self.set_estado("inactivo")
            else:
                if verifica:
                    self.pub("turno.hablante", self.hablante(tid, True, 0.82, self.perfil["umbral"], 0.996))
                self.set_estado("pensando", "transcribiendo")
                self.pub("turno.transcripcion", {"turno_id": tid, "texto": f"(audio de prueba de {dur:.1f} s)", "stt_s": 0.3})
                self.tarea = asyncio.ensure_future(self.responder(tid, ["Recibí tu audio de prueba.", "Esta respuesta viene del bus falso."]))
            return True, {"grabando": False}
        if nombre == "turno.cancelar" and self.enr:
            activo = self.grabando_desde is not None
            if activo:
                self.grabando_desde = None
                self.set_estado("inactivo", "cancelado")
            return True, {"cancelado": activo}
        if nombre == "turno.cancelar":
            activo = self.ocupado() or self.grabando_desde is not None
            if activo:
                if self.tarea:
                    self.tarea.cancel()
                self.grabando_desde = None
                self.pub("turno.fin", {"turno_id": self.turno, "resultado": "cancelado"})
                self.set_estado("inactivo", "cancelado")
                self.log(f"turno.cancelar {self.turno}")
            return True, {"cancelado": activo}
        return False, ("desconocido", "comando no disponible en el bus falso")

    async def atender(self, r, w):
        c = Cliente(w)
        self.clientes.add(c)
        try:
            limite = time.monotonic() + 5
            while True:
                try:
                    timeout = None if c.hola else max(0.01, limite - time.monotonic())
                    linea = await asyncio.wait_for(r.readline(), timeout)
                except asyncio.TimeoutError:
                    c.enviar({"v": 1, "tipo": "error", "nombre": "hola", "ref": "-", "datos": {"codigo": "invalido", "mensaje": "falta hola"}})
                    break
                except ValueError:  # línea > límite
                    c.enviar({"v": 1, "tipo": "error", "nombre": "invalido", "ref": "-", "datos": {"codigo": "invalido", "mensaje": "línea > 64 KiB"}})
                    break
                if not linea:
                    break
                try:
                    m = json.loads(linea)
                    assert isinstance(m, dict)
                except Exception:
                    c.enviar({"v": 1, "tipo": "error", "nombre": "invalido", "ref": "-", "datos": {"codigo": "invalido", "mensaje": "JSON inválido"}})
                    continue
                nombre, ref, d = m.get("nombre", "invalido"), m.get("id") or "-", m.get("datos") or {}
                err = lambda cod, msg: c.enviar({"v": 1, "tipo": "error", "nombre": nombre, "ref": ref, "datos": {"codigo": cod, "mensaje": msg}})
                if m.get("tipo") != "cmd" or not m.get("id"):
                    err("invalido", "se esperaba cmd con id"); continue
                if m.get("v") != 1:
                    err("v_no_soportada", "v debe ser 1"); continue
                if nombre == "hola":
                    if not d.get("cliente") or not d.get("version"):
                        err("invalido", "hola sin cliente/version"); break
                    c.subs, c.hola = list(d.get("suscribir") or []), True
                    if self.atencion_tras > 0:   # v1.9: solo la primera vez
                        asyncio.ensure_future(self.atencion_programada(self.atencion_tras)); self.atencion_tras = 0
                    self.al_hola_v117()   # v1.17: --caer-tras
                    self.log(f"hola de {d.get('cliente')} {d.get('version')} subs={c.subs}")
                    c.enviar({"v": 1, "tipo": "resp", "nombre": "hola", "ref": ref, "ts": round(time.time(), 6),
                              "datos": {"v": 1, "sesion": self.sesion, "backend": "bus-falso", "estado": self.estado}})
                    continue
                if not c.hola:
                    err("invalido", "primero hola"); continue
                ok, res = self.cmd(nombre, d)
                if ok:
                    c.enviar({"v": 1, "tipo": "resp", "nombre": nombre, "ref": ref, "ts": round(time.time(), 6), "datos": res})
                else:
                    err(*res)
                await w.drain()
        finally:
            self.clientes.discard(c)
            w.close()


async def servir(ruta, log, listo=None, **opciones):
    if os.path.basename(ruta) == "bus-v1.sock":
        sys.exit("bus_falso: me niego a usar el socket real bus-v1.sock")
    d = os.path.dirname(ruta)
    os.makedirs(d, mode=0o700, exist_ok=True)
    if os.path.exists(ruta):
        os.unlink(ruta)
    j = Jarvis(log, **opciones)
    j.ruta_sock = ruta
    old = os.umask(0o177)
    try:
        srv = await asyncio.start_unix_server(j.atender, path=ruta, limit=MAX_LINEA)
    finally:
        os.umask(old)
    log(f"escuchando en {ruta}")
    if listo:
        listo.set_result(j)
    try:
        async with srv:
            await srv.serve_forever()
    finally:
        if os.path.exists(ruta):
            os.unlink(ruta)


async def probar(ruta):
    """Autoprueba del propio servidor con un cliente mínimo."""
    listo = asyncio.get_running_loop().create_future()
    srv = asyncio.ensure_future(servir(ruta, lambda m: None, listo))
    j = await listo
    j.t_vacio, j.t_sin_voz, j.t_corta, j.t_largo = 0.15, 0.05, 0.15, 0.3   # autoprueba rápida: sin esperas de segundos
    r, w = await asyncio.open_unix_connection(ruta)
    n = 0

    async def cmd(nombre, datos=None):
        nonlocal n
        n += 1
        w.write((json.dumps({"v": 1, "tipo": "cmd", "nombre": nombre, "id": f"p{n}", "datos": datos or {}}) + "\n").encode())
        while True:
            m = json.loads(await asyncio.wait_for(r.readline(), 5))
            if m["tipo"] in ("resp", "error") and m["ref"] == f"p{n}":
                return m
            eventos.append(m)

    async def hasta(nombre, pred=lambda d: True):
        while True:
            for m in eventos:
                if m["nombre"] == nombre and pred(m["datos"]):
                    eventos.remove(m)
                    return m
            eventos.append(json.loads(await asyncio.wait_for(r.readline(), 10)))

    eventos = []
    h = await cmd("hola", {"cliente": "autoprueba", "version": "0", "v_soportadas": [1], "suscribir": ["estado.*", "tts.*", "turno.*", "enrolamiento.*", "memoria.*", "delegacion.*", "archivos.*", "reunion.*", "artefacto.*", "atencion.*", "sistema.*", "estudio.*", "flujo.*", "palabra.*", "tarea.*", "ejecutor.*", "conversacion.*", "medios.*", "holo.*", "navegacion.*", "escucha.*"]})
    assert h["tipo"] == "resp" and len(h["datos"]["sesion"]) == 12, h
    assert (await cmd("texto.enviar", {"texto": "   "}))["datos"]["codigo"] == "invalido"
    t = await cmd("texto.enviar", {"texto": "hola"})
    tid = t["datos"]["turno_id"]
    assert (await cmd("texto.enviar", {"texto": "otra"}))["datos"]["codigo"] == "ocupado"
    await hasta("turno.transcripcion", lambda d: d["texto"] == "hola" and d["turno_id"] == tid)
    await hasta("turno.intencion", lambda d: d["turno_id"] == tid and d["via"] == "conversar")
    await hasta("turno.oracion", lambda d: d["idx"] == 2)
    await hasta("tts.envelope")
    await hasta("turno.respuesta", lambda d: d["turno_id"] == tid and d["texto_completo"].startswith("Has dicho"))
    await hasta("turno.fin", lambda d: d["resultado"] == "ok")
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    assert (await cmd("escucha.ptt"))["datos"]["grabando"] is True
    assert (await cmd("escucha.ptt"))["datos"]["grabando"] is False
    await hasta("turno.fin", lambda d: d["resultado"] == "vacio" and d["motivo"] == "sin_voz")
    await cmd("texto.enviar", {"texto": "corta"})
    assert (await cmd("turno.cancelar"))["datos"]["cancelado"] is True
    await hasta("turno.fin", lambda d: d["resultado"] == "cancelado")
    assert (await cmd("modo.set"))["datos"]["codigo"] == "desconocido"
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")

    # v1.2 — cerebro: grafo, recordar (memoria.cambio + nodo nuevo), búsqueda web con progreso y código
    j.t_agente = 0.05
    g = (await cmd("memoria.grafo"))["datos"]
    assert len(g["nodos"]) == 8 and g["nodos"][0]["tipo"] == "yo" and g["actualizado"] > 0, g
    ids = {n["id"] for n in g["nodos"]}
    assert all(a["de"] in ids and a["a"] in ids for a in g["aristas"])
    t = (await cmd("texto.enviar", {"texto": "Recuerda que mi color favorito es el azul."}))["datos"]["turno_id"]
    await hasta("turno.intencion", lambda d: d["turno_id"] == t and d["via"] == "recordar")
    await hasta("turno.agente", lambda d: d["fase"] == "herramienta" and d["herramienta"] == "memory")
    await hasta("memoria.cambio")
    await hasta("turno.agente", lambda d: d["fase"] == "fin")
    await hasta("turno.fin", lambda d: d["turno_id"] == t)
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    g = (await cmd("memoria.grafo"))["datos"]
    assert len(g["nodos"]) == 9 and g["nodos"][-1]["detalle"] == "mi color favorito es el azul", g["nodos"][-1]
    t = (await cmd("texto.enviar", {"texto": "busca en la web el clima de Lima"}))["datos"]["turno_id"]
    await hasta("turno.intencion", lambda d: d["via"] == "buscar_web")
    await hasta("turno.oracion", lambda d: d["turno_id"] == t and d["idx"] == 0 and d["texto"] == "Un momento, lo busco.")
    await hasta("turno.agente", lambda d: d["fase"] == "inicio")
    await hasta("turno.agente", lambda d: d.get("herramienta") == "web")
    await hasta("turno.agente", lambda d: d["fase"] == "fin")
    rr = (await hasta("turno.respuesta", lambda d: d["turno_id"] == t))["datos"]
    assert rr["hablado"].startswith("Un momento") and "1. **Fuente uno**" in rr["texto_completo"], rr
    await hasta("turno.fin", lambda d: d["turno_id"] == t and d["resultado"] == "ok")
    t = (await cmd("texto.enviar", {"texto": "escríbeme código para contar palabras"}))["datos"]["turno_id"]
    rr = (await hasta("turno.respuesta", lambda d: d["turno_id"] == t))["datos"]
    assert "```python" in rr["texto_completo"] and "```" not in rr["hablado"], rr
    await hasta("turno.fin", lambda d: d["turno_id"] == t and d["resultado"] == "ok")
    await asyncio.sleep(0.05)
    for tipo, n in (("vacio", 1), ("grande", 60)):
        nodos, aristas = grafo_inicial(tipo)
        ids = {x["id"] for x in nodos}
        assert len(nodos) == n and len(ids) == n and all(a["de"] in ids and a["a"] in ids for a in aristas), tipo

    # v1.4 — delegar desarrollo: solicitud, nonce, edición + destino existente, ocupado, progreso, fin, historial, grafo,
    # cancelación, caducidad y rechazo
    j.t_deleg = 0.25   # ~4 s por delegación: da tiempo a probar «ocupado» mientras corre
    eventos.clear()
    ps = (await cmd("proyectos.listar"))["datos"]["proyectos"]
    assert len(ps) == len(PROYECTOS) and all(p["ruta"].startswith("~/") and p["tipo"] in ("repo", "jarvis") for p in ps), ps
    assert (await cmd("delegacion.listar"))["datos"] == {"en_curso": None, "historial": []}
    t = (await cmd("texto.enviar", {"texto": "Jarvis, desarróllame un conversor de monedas en Python"}))["datos"]["turno_id"]
    await hasta("turno.intencion", lambda d: d["turno_id"] == t and d["via"] == "delegar_desarrollo")
    sol = (await hasta("delegacion.solicitud"))["datos"]
    assert sol["titulo"] == "Conversor de monedas en Python" and sol["destino"]["tipo"] == "nuevo", sol
    assert sol["destino"]["ruta"] == "~/jarvis-proyectos/conversor-monedas-python" and sol["destino"]["rama"].startswith("jarvis/conversor-monedas-python-"), sol
    assert sol["permisos"] == {"permitidos": PERMITIDOS, "prohibidos": PROHIBIDOS} and sol["caduca_ts"] > time.time() + 500 and len(sol["nonce"]) == 32, sol
    assert "no hagas push ni merge" in sol["instruccion"], sol["instruccion"]
    await hasta("turno.oracion", lambda d: d["turno_id"] == t and "para que la revises y confirmes" in d["texto"])
    await hasta("turno.fin", lambda d: d["turno_id"] == t and d["resultado"] == "ok")
    assert j.deleg_curso is None, "sin confirmar no se ejecuta nada"
    base = {"solicitud_id": sol["solicitud_id"], "nonce": sol["nonce"], "aprobado": True}
    assert (await cmd("delegacion.responder", dict(base, nonce="otro")))["datos"]["codigo"] == "invalido"
    assert (await cmd("delegacion.responder", dict(base, solicitud_id="sol-99")))["datos"]["codigo"] == "invalido"
    assert (await cmd("delegacion.responder", {"solicitud_id": sol["solicitud_id"], "nonce": sol["nonce"]}))["datos"]["codigo"] == "invalido"
    editada = sol["instruccion"].replace("## Reglas", "- Añade también una opción --inversa.\n\n## Reglas")
    rd = await cmd("delegacion.responder", dict(base, instruccion=editada, destino={"tipo": "existente", "repo": ps[0]["ruta"]}))
    did = rd["datos"]["delegacion_id"]
    assert j.deleg_curso["instruccion_editada"] and j.deleg_curso["destino"]["repo"] == ps[0]["ruta"], j.deleg_curso
    assert (await cmd("delegacion.responder", base))["datos"]["codigo"] == "invalido", "una solicitud se responde una sola vez"
    en = (await cmd("delegacion.listar"))["datos"]["en_curso"]
    assert en["delegacion_id"] == did and en["destino"]["tipo"] == "existente", en
    # otra solicitud mientras hay una en curso → ocupado (y sigue pendiente)
    t2 = (await cmd("texto.enviar", {"texto": "desarrolla una lista de tareas"}))["datos"]["turno_id"]
    sol2 = (await hasta("delegacion.solicitud"))["datos"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t2)
    base2 = {"solicitud_id": sol2["solicitud_id"], "nonce": sol2["nonce"], "aprobado": True}
    assert (await cmd("delegacion.responder", base2))["datos"]["codigo"] == "ocupado"
    herr = []
    while True:
        m = (await hasta("delegacion.progreso", lambda d: d["delegacion_id"] == did))["datos"]
        if m["fase"] == "herramienta":
            herr.append(m["herramienta"])
        if m["fase"] == "fin":
            break
    assert herr == ["TodoWrite", "Write", "Write", "Bash", "Edit", "Bash"], herr
    fin = (await hasta("delegacion.fin", lambda d: d["delegacion_id"] == did))["datos"]
    assert fin["resultado"] == "ok" and len(fin["commits"]) == 3 and fin["archivos_cambiados"] == 4 and fin["duracion_s"] >= 0, fin
    assert fin["ruta"].startswith("~/jarvis-personal/delegaciones/") and all(len(c["sha"]) == 40 for c in fin["commits"]), fin
    await hasta("memoria.cambio")
    g = (await cmd("memoria.grafo"))["datos"]
    assert any(n["tipo"] == "tarea" for n in g["nodos"]) and any(n["id"] == "proy-aybar-front-web" for n in g["nodos"]), g["nodos"][-2:]
    ids = {n["id"] for n in g["nodos"]}
    assert all(a["de"] in ids and a["a"] in ids for a in g["aristas"])
    ls = (await cmd("delegacion.listar"))["datos"]
    assert ls["en_curso"] is None and ls["historial"][0]["delegacion_id"] == did and ls["historial"][0]["resultado"] == "ok", ls
    # ahora la segunda sí arranca; se detiene
    did2 = (await cmd("delegacion.responder", base2))["datos"]["delegacion_id"]
    await hasta("delegacion.progreso", lambda d: d["delegacion_id"] == did2 and d["fase"] == "herramienta")
    assert (await cmd("delegacion.cancelar", {"delegacion_id": "otra"}))["datos"] == {"cancelada": False}
    assert (await cmd("delegacion.cancelar", {"delegacion_id": did2}))["datos"] == {"cancelada": True}
    fin2 = (await hasta("delegacion.fin", lambda d: d["delegacion_id"] == did2))["datos"]
    assert fin2["resultado"] == "cancelada", fin2
    await asyncio.sleep(0.2)
    assert not any(m["nombre"] == "delegacion.progreso" and m["datos"]["delegacion_id"] == did2 and m["datos"]["fase"] == "herramienta" for m in eventos)
    # caducidad
    t3 = (await cmd("texto.enviar", {"texto": "desarrolla algo que caduca"}))["datos"]["turno_id"]
    sol3 = (await hasta("delegacion.solicitud"))["datos"]
    assert sol3["caduca_ts"] < time.time() + 30, sol3
    await hasta("turno.fin", lambda d: d["turno_id"] == t3)
    j.deleg_pend["caduca_ts"] = time.time() - 1
    e3 = (await cmd("delegacion.responder", {"solicitud_id": sol3["solicitud_id"], "nonce": sol3["nonce"], "aprobado": True}))["datos"]
    assert e3["codigo"] == "invalido" and "caduc" in e3["mensaje"], e3
    # rechazo (Cancelar en la tarjeta)
    t4 = (await cmd("texto.enviar", {"texto": "desarrolla un juego del ahorcado"}))["datos"]["turno_id"]
    sol4 = (await hasta("delegacion.solicitud"))["datos"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t4)
    assert (await cmd("delegacion.responder", {"solicitud_id": sol4["solicitud_id"], "nonce": sol4["nonce"], "aprobado": False}))["datos"] == {}
    assert j.deleg_curso is None and j.deleg_pend is None
    # repo existente nombrado en la petición
    t5 = (await cmd("texto.enviar", {"texto": "desarrolla en hermes un comando de ayuda"}))["datos"]["turno_id"]
    sol5 = (await hasta("delegacion.solicitud"))["datos"]
    assert sol5["destino"]["tipo"] == "existente" and sol5["destino"]["repo"] == "~/jarvis-personal/hermes", sol5["destino"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t5)
    assert len(historial_ejemplo()) == 4

    # v1.6 — ver la pantalla: captura + ventana en paralelo, turno.vision antes del fin, respuesta; solo texto si se deniega
    for txt, fuente, cap in (("¿qué estoy viendo en la pantalla?", "portal", "completed"), ("lee el texto de la pantalla", "atspi", "denegado")):
        t = (await cmd("texto.enviar", {"texto": txt}))["datos"]["turno_id"]
        await hasta("turno.intencion", lambda d: d["turno_id"] == t and d["via"] == "ver_pantalla")
        await hasta("turno.oracion", lambda d: d["turno_id"] == t and d["texto"] == "Déjame ver.")
        hs = []
        while True:
            m = (await hasta("turno.agente", lambda d: d["turno_id"] == t))["datos"]
            if m["fase"] == "fin":
                break
            if m["fase"] == "herramienta":
                hs.append((m["herramienta"], m["detalle"]))
        assert hs == [("captura_pantalla", "running"), ("leer_ventana", "running"), ("leer_ventana", "completed"), ("captura_pantalla", cap)], hs
        v = (await hasta("turno.vision", lambda d: d["turno_id"] == t))["datos"]
        assert v["fuente"] == fuente and "/" not in v["url_host"] and (v["ancho"] > 0) == (fuente == "portal"), v
        rr = (await hasta("turno.respuesta", lambda d: d["turno_id"] == t))["datos"]
        assert rr["hablado"].startswith("Déjame ver.") and rr["texto_completo"], rr
        await hasta("turno.fin", lambda d: d["turno_id"] == t and d["resultado"] == "ok")
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    # v1.7 — archivos y navegador de Hermes en turno.agente
    for txt, esperadas in (("busca el archivo de mis notas y añade una sección", ["search_files", "read_file", "patch"]),
                           ("navega a la página de horarios", ["browser_navigate", "browser_snapshot", "browser_click", "browser_snapshot"])):
        t = (await cmd("texto.enviar", {"texto": txt}))["datos"]["turno_id"]
        await hasta("turno.intencion", lambda d: d["turno_id"] == t and d["via"] == "tarea_agente")
        hs = []
        while True:
            m = (await hasta("turno.agente", lambda d: d["turno_id"] == t))["datos"]
            if m["fase"] == "fin":
                break
            if m["fase"] == "herramienta" and m["detalle"] == "running":
                hs.append(m["herramienta"])
        assert hs == esperadas, hs
        await hasta("turno.fin", lambda d: d["turno_id"] == t and d["resultado"] == "ok")
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    # v1.7 — eliminar con confirmación: solicitud, nonce, solo un uso, resultado + fin, cancelar, caducidad
    t = (await cmd("texto.enviar", {"texto": "Elimina las descargas viejas"}))["datos"]["turno_id"]
    await hasta("turno.intencion", lambda d: d["turno_id"] == t and d["via"] == "eliminar_archivos")
    sol = (await hasta("archivos.eliminar.solicitud"))["datos"]
    assert len(sol["archivos"]) == 4 and sol["caduca_ts"] > time.time() + 500 and sol["motivo"] and len(sol["nonce"]) == 32, sol
    assert {a["tipo"] for a in sol["archivos"]} == {"archivo", "carpeta"} and sol["archivos"][1]["n_items"] == 37
    await hasta("turno.oracion", lambda d: d["turno_id"] == t and "para que lo confirmes" in d["texto"])
    await hasta("turno.fin", lambda d: d["turno_id"] == t and d["resultado"] == "ok")
    base = {"solicitud_id": sol["solicitud_id"], "nonce": sol["nonce"], "aprobado": True}
    assert (await cmd("archivos.eliminar.responder", dict(base, nonce="otro")))["datos"]["codigo"] == "invalido"
    assert (await cmd("archivos.eliminar.responder", {"solicitud_id": sol["solicitud_id"], "nonce": sol["nonce"]}))["datos"]["codigo"] == "invalido"
    res = (await cmd("archivos.eliminar.responder", base))["datos"]
    assert len(res["eliminados"]) == 3 and res["fallidos"] == [{"ruta": ELIMINAR_FALLA, "motivo": "no_existe"}], res
    assert (await cmd("archivos.eliminar.responder", base))["datos"]["codigo"] == "invalido", "una solicitud se responde una sola vez"
    fe = (await hasta("archivos.eliminar.fin"))["datos"]
    assert fe == dict(res, solicitud_id=sol["solicitud_id"]), fe
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    t = (await cmd("texto.enviar", {"texto": "borra eso"}))["datos"]["turno_id"]
    sol = (await hasta("archivos.eliminar.solicitud"))["datos"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t)
    assert (await cmd("archivos.eliminar.responder", {"solicitud_id": sol["solicitud_id"], "nonce": sol["nonce"], "aprobado": False}))["datos"] == {}
    assert j.elim_pend is None
    t = (await cmd("texto.enviar", {"texto": "manda a la papelera lo que caduca"}))["datos"]["turno_id"]
    sol = (await hasta("archivos.eliminar.solicitud"))["datos"]
    assert sol["caduca_ts"] < time.time() + 30, sol
    await hasta("turno.fin", lambda d: d["turno_id"] == t)
    j.elim_pend["caduca_ts"] = time.time() - 1
    e = (await cmd("archivos.eliminar.responder", {"solicitud_id": sol["solicitud_id"], "nonce": sol["nonce"], "aprobado": True}))["datos"]
    assert e["codigo"] == "invalido" and "caduc" in e["mensaje"], e
    await asyncio.sleep(0.3)
    assert not any(m["nombre"] == "archivos.eliminar.fin" for m in eventos), "sin confirmar no hay fin"

    # v1.8 — acompañante de reuniones (guion acelerado: ~2 min → ~1,5 s)
    eventos.clear()
    j.escala_reunion = 0.012
    assert (await cmd("reunion.estado"))["datos"] == {"activa": False}
    assert (await cmd("reunion.terminar"))["datos"]["codigo"] == "invalido"
    assert (await cmd("reunion.notas"))["datos"]["codigo"] == "invalido"
    assert (await cmd("reunion.iniciar", {"titulo": 5}))["datos"]["codigo"] == "invalido"
    assert (await cmd("reunion.iniciar", {"titulo": "x" * 121}))["datos"]["codigo"] == "invalido"
    rid = (await cmd("reunion.iniciar", {"titulo": " Lanzamiento de pagos "}))["datos"]["reunion_id"]
    assert rid.startswith("r-"), rid
    est = (await hasta("reunion.estado"))["datos"]
    assert est["reunion_id"] == rid and est["activa"] and est["titulo"] == "Lanzamiento de pagos" and est["aviso_consentimiento"] is True, est
    assert est["fuentes"] == {"mic": True, "sistema": True} and est["inicio_ts"] > 0, est
    assert (await cmd("reunion.iniciar"))["datos"]["codigo"] == "ocupado"
    assert (await cmd("reunion.estado"))["datos"] == est
    segs = [(await hasta("reunion.transcripcion"))["datos"] for _ in GUION_REUNION]
    assert [x["seg_id"] for x in segs] == [f"s-{k}" for k in range(1, len(GUION_REUNION) + 1)], segs
    assert {x["hablante"] for x in segs} == {"tu", "otros"} and all(x["t_fin"] > x["t_ini"] >= 0 and x["reunion_id"] == rid for x in segs)
    notas = [(await hasta("reunion.notas"))["datos"] for _ in NOTAS_REUNION]
    assert all(n["markdown"].startswith("## Temas") for n in notas) and "Decisiones" in notas[-1]["markdown"], notas
    cons = [(await hasta("reunion.consejo"))["datos"] for _ in CONSEJOS_REUNION]
    assert {c["tipo"] for c in cons} == {"pregunta", "riesgo", "aclarar", "dato", "compromiso"}, cons
    assert {c["prioridad"] for c in cons} == {1, 2, 3} and all(len(c["texto"]) <= 240 for c in cons), cons
    assert (await cmd("reunion.notas"))["datos"]["markdown"] == notas[-1]["markdown"]
    # una pregunta durante la reunión: solo pantalla (hablada:false), sin «hablando» ni tts.envelope
    t = (await cmd("texto.enviar", {"texto": "¿qué dijimos del presupuesto?"}))["datos"]["turno_id"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t)
    ors = [m["datos"] for m in eventos if m["nombre"] == "turno.oracion" and m["datos"]["turno_id"] == t]
    assert ors and all(o["hablada"] is False for o in ors), ors
    assert not any(m["nombre"] == "tts.envelope" or (m["nombre"] == "estado.cambio" and m["datos"]["estado"] == "hablando") for m in eventos)
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    ruta = (await cmd("reunion.terminar"))["datos"]["acta_ruta"]
    assert ruta.startswith("~/Documentos/Jarvis/Reuniones/") and ruta.endswith("-lanzamiento-pagos.md"), ruta
    fin = (await hasta("reunion.fin"))["datos"]
    assert fin["reunion_id"] == rid and fin["acta_ruta"] == ruta and fin["n_segmentos"] == len(GUION_REUNION) and fin["motivo"] == "usuario", fin
    assert (await hasta("reunion.estado"))["datos"] == {"activa": False}
    assert (await cmd("reunion.estado"))["datos"] == {"activa": False}
    # por voz: «acompáñame en la reunión» / «termina la reunión»; y cierre automático al acabar el guion (tope)
    t = (await cmd("texto.enviar", {"texto": "Jarvis, acompáñame en la reunión"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "reunion_iniciar"
    assert (await hasta("reunion.estado"))["datos"]["activa"] is True
    await hasta("turno.fin", lambda d: d["turno_id"] == t)
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    t = (await cmd("texto.enviar", {"texto": "termina la reunión"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "reunion_terminar"
    assert (await hasta("reunion.fin"))["datos"]["motivo"] == "usuario"
    await hasta("reunion.estado", lambda d: d["activa"] is False)
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    j.reunion_auto_fin, j.sin_sistema = True, True
    rid = (await cmd("reunion.iniciar"))["datos"]["reunion_id"]
    est = (await hasta("reunion.estado", lambda d: d["activa"]))["datos"]
    assert est["fuentes"]["sistema"] is False and est["motivo_sistema"] == "sin_monitor", est
    fin = (await hasta("reunion.fin"))["datos"]
    assert fin["reunion_id"] == rid and fin["motivo"] == "tope" and fin["n_segmentos"] == sum(h == "tu" for _, h, _ in GUION_REUNION), fin
    assert not any(m["nombre"] == "reunion.transcripcion" and m["datos"]["reunion_id"] == rid and m["datos"]["hablante"] == "otros" for m in eventos)
    j.reunion_auto_fin, j.sin_sistema = False, False

    # v1.9 — artefactos, preguntas, sistema, estudio y atención inmediata
    eventos.clear()
    await probar_v19(j, cmd, hasta, eventos)

    # v1.10 — carpetas del estudio y flujos de trabajo
    eventos.clear()
    await probar_v110(j, cmd, hasta, eventos)

    # v1.11 — palabra «Jarvis» propia (grabación guiada, entrenamiento, modelo, despertar y borrado de muestras)
    eventos.clear()
    await probar_v111(j, cmd, hasta, eventos)
    # v1.11.1 — grabación manos libres (esperando, nivel, sin_voz, saturada, pausa, salir conservando, turno en curso, backend anterior)
    eventos.clear()
    await probar_v1111(j, cmd, hasta, eventos)

    # v1.12 — tareas del agente en segundo plano (cola, cancelar, ok con respuesta larga, error, tiempo agotado)
    eventos.clear()
    await probar_v112(j, cmd, hasta, eventos)

    # v1.13 — equipo de especialistas (consulta, mesa, estados, desconocido, error)
    eventos.clear()
    await probar_v113(j, cmd, hasta, eventos)

    # v1.14 — ejecutor (apps, comandos libres y peligrosos, procesos con consola)
    eventos.clear()
    await probar_v114(j, cmd, hasta, eventos)
    # v1.15 — detalle de nodo, narración (y cortarla), manos libres (pausa por reunión y «Jarvis, silencio»)
    eventos.clear()
    await probar_v115(j, cmd, hasta, eventos)
    # v1.16 — galería multimedia y pantalla flotante (medios sintéticos en un directorio temporal)
    eventos.clear()
    await probar_v116(j, cmd, hasta, eventos)
    # v1.17 — control total (Chrome, web, escritorio, usar la PC con Parar, documento)
    eventos.clear()
    await probar_v117(j, cmd, hasta, eventos)
    # v1.18 — memoria de navegación (lista, búsqueda, modos, olvidar, página nueva en vivo) y análisis en segundo plano
    eventos.clear()
    await probar_v118(j, cmd, hasta, eventos)
    # v1.19 — escucha lo que suena (estado, continua con tarjetas, historial, abrir, olvidar, análisis con etapas, voz)
    eventos.clear()
    await probar_v119(j, cmd, hasta, eventos)

    # v1.1 — voz del usuario
    eventos.clear()
    p0 = (await cmd("perfil.estado"))["datos"]
    assert (p0["existe"], p0["far_estimado"], p0["recomendado_reenrolar"], p0["modelo_ok"]) == (False, None, False, True), p0
    assert (await cmd("perfil.activar", {"activo": True}))["datos"]["codigo"] == "invalido"
    e = (await cmd("enrolamiento.iniciar"))["datos"]
    assert e["total"] == 8 and [x["fase"] for x in e["pasos"]] == ["frase"] * 5 + ["parrafo"] * 2 + ["libre"], e
    assert [x["indice"] for x in e["pasos"]] == list(range(1, 9)) and all(x["texto"] and x["min_voz_s"] > 0 for x in e["pasos"])
    ses = e["sesion_id"]
    assert (await cmd("texto.enviar", {"texto": "hola"}))["datos"]["codigo"] == "ocupado"

    async def frase(seg):
        assert (await cmd("escucha.ptt"))["datos"]["grabando"] is True
        await asyncio.sleep(seg)
        assert (await cmd("escucha.ptt"))["datos"]["grabando"] is False
        f = (await hasta("enrolamiento.frase"))["datos"]
        assert f["sesion_id"] == ses and f["total"] == 8 and "fase" in f and "segmentos" in f, f
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
        return f["indice"], f["ok"], f.get("motivo")

    assert await frase(0) == (1, False, "sin_voz")
    assert await frase(0.08) == (1, False, "muy_corta")
    res = [await frase(0.2) for _ in range(6)]
    assert res == [(1, True, None), (2, True, None), (3, True, None), (4, False, "inconsistente"), (4, True, None), (5, True, None)], res
    assert await frase(0.2) == (6, False, "muy_corta"), "un párrafo necesita más voz que una frase"
    res = [await frase(0.35) for _ in range(3)]
    assert res == [(6, True, None), (7, True, None), (8, True, None)], res
    fin = (await hasta("enrolamiento.fin"))["datos"]
    assert fin == {"sesion_id": ses, "ok": True, "umbral": 0.52, "far_estimado": 0.004, "frr_estimado": 0.031, "impostores": 99}, fin
    p = (await cmd("perfil.estado"))["datos"]
    assert p["existe"] and p["activo"] and p["version_enrolamiento"] == 2 and p["far_estimado"] == 0.004 and not p["recomendado_reenrolar"], p
    assert not any(m["nombre"].startswith("turno.") for m in eventos), "el enrolamiento no debe abrir turnos"
    # verificación: 1.er turno de voz verificado (hablante antes de la transcripción), 2.º rechazado sin transcripción
    for esperado in (True, False):
        await cmd("escucha.ptt")
        await asyncio.sleep(0.2)
        await cmd("escucha.ptt")
        hb = (await hasta("turno.hablante"))["datos"]
        assert hb["verificado"] is esperado and hb["umbral"] == 0.52 and 0 <= hb["confianza"] <= 1, hb
        if esperado:
            tr = (await hasta("turno.transcripcion"))["datos"]
            assert tr["turno_id"] == hb["turno_id"]
            await hasta("turno.fin", lambda d: d["resultado"] == "ok")
        else:
            fn = (await hasta("turno.fin"))["datos"]
            assert fn == {"turno_id": hb["turno_id"], "resultado": "rechazado", "motivo": "voz_no_reconocida"}, fn
            assert not any(m["nombre"] == "turno.transcripcion" and m["datos"]["turno_id"] == hb["turno_id"] for m in eventos)
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    assert (await cmd("perfil.activar", {"activo": False}))["datos"] == {"activo": False}
    await cmd("enrolamiento.iniciar")
    assert (await cmd("escucha.ptt"))["datos"]["grabando"] is True
    assert (await cmd("enrolamiento.cancelar"))["datos"] == {}
    assert (await cmd("perfil.borrar"))["datos"] == {"borrado": True}
    assert (await cmd("perfil.estado"))["datos"]["existe"] is False
    seqs = [m["seq"] for m in eventos if m["tipo"] == "evento"]
    assert seqs == sorted(seqs), "seq debe crecer"
    w.close()
    srv.cancel()
    # compatibilidad: backend v1.1 (frases, sin calibración) y perfil antiguo con aviso de reenrolar
    for opciones, esperado in (({"enrol_v1": True}, "v1"), ({"perfil_v1": True}, "reenrolar")):
        listo = asyncio.get_running_loop().create_future()
        ruta2 = ruta + "." + esperado
        srv = asyncio.ensure_future(servir(ruta2, lambda m: None, listo, **opciones))
        await listo
        r, w = await asyncio.open_unix_connection(ruta2)
        await cmd("hola", {"cliente": "autoprueba", "version": "0", "v_soportadas": [1], "suscribir": ["enrolamiento.*"]})
        if esperado == "v1":
            e = (await cmd("enrolamiento.iniciar"))["datos"]
            assert e["total"] == 5 and len(e["frases"]) == 5 and "pasos" not in e, e
            assert "far_estimado" not in (await cmd("perfil.estado"))["datos"]
        else:
            p = (await cmd("perfil.estado"))["datos"]
            assert p["existe"] and p["version_enrolamiento"] == 1 and p["recomendado_reenrolar"] is True and p["far_estimado"] is None, p
        w.close()
        srv.cancel()
    probar_caida(os.path.abspath(__file__), ruta + ".caida")   # v1.17: backend caído (--caer-tras)
    print("bus_falso: autoprueba OK")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sock", default=None, help="ruta del socket (por defecto $XDG_RUNTIME_DIR/jarvis/bus-app-test.sock)")
    ap.add_argument("--probar", action="store_true", help="autoprueba del servidor y salir")
    ap.add_argument("--con-perfil", action="store_true", help="arranca con un perfil de voz guardado y activo")
    ap.add_argument("--perfil-v1", action="store_true", help="arranca con un perfil antiguo de 5 frases (recomendado_reenrolar)")
    ap.add_argument("--enrol-v1", action="store_true", help="imita un backend v1.1: frases en vez de pasos, sin calibración")
    ap.add_argument("--sin-modelo", action="store_true", help="perfil.estado con modelo_ok:false (reconocimiento no disponible)")
    ap.add_argument("--grafo", choices=["vacio", "ejemplo", "grande"], default="ejemplo", help="memoria.grafo inicial (solo «yo», 8 o 60 nodos)")
    ap.add_argument("--con-historial", action="store_true", help="arranca con 4 delegaciones pasadas (historial y nodos tarea)")
    ap.add_argument("--caduca", type=float, default=600.0, help="segundos hasta que caduca una delegacion.solicitud (por defecto 600)")
    ap.add_argument("--escala-reunion", type=float, default=1.0, help="factor de tiempo del guion de la reunión (1 = ~2 min; 0.3 = ~36 s)")
    ap.add_argument("--sin-sistema", action="store_true", help="la reunión arranca sin audio del sistema (motivo_sistema sin_monitor)")
    ap.add_argument("--reunion-auto-fin", action="store_true", help="cierra la reunión al acabar el guion (reunion.fin motivo tope)")
    ap.add_argument("--con-artefactos", action="store_true", help="v1.9: arranca con 3 artefactos (uno de Claude Code)")
    ap.add_argument("--atencion-tras", type=float, default=0.0, help="v1.9: S s después del primer cliente, sistema.cambio.solicitud + atencion.requerida sin turno")
    ap.add_argument("--escala-estudio", type=float, default=1.0, help="v1.9: factor de tiempo del estudio de carpetas (1 = ~60 s)")
    ap.add_argument("--con-flujos", action="store_true", help="v1.10: arranca con 3 flujos guardados")
    ap.add_argument("--escala-flujo", type=float, default=1.0, help="v1.10: factor de tiempo de los pasos de un flujo (1 = ~2 s por paso)")
    ap.add_argument("--con-palabra", action="store_true", help="v1.11: arranca con muestras y un modelo de la palabra activable (sin activar)")
    ap.add_argument("--palabra-no-activable", action="store_true", help="v1.11: el entrenamiento da un modelo que no llega al mínimo")
    ap.add_argument("--escala-palabra", type=float, default=1.0, help="v1.11: factor de tiempo del entrenamiento (1 = ~9 s)")
    ap.add_argument("--palabra-corta", action="store_true", help="v1.11: 2 repeticiones por paso positivo (en vez de 6–10)")
    ap.add_argument("--palabra-v111", action="store_true", help="v1.11.1: backend ANTERIOR (sin modo auto: un PTT por toma, «ocupado» con un turno)")
    ap.add_argument("--escala-auto", type=float, default=1.0, help="v1.11.1: factor de tiempo de la sesión manos libres (1 = ~2,5 s por toma)")
    ap.add_argument("--con-tareas", action="store_true", help="v1.12: arranca con 3 tareas recientes (ok, error y tiempo agotado)")
    ap.add_argument("--tarea-en-curso", action="store_true", help="v1.12: arranca con una tarea lenta en marcha (sin turno)")
    ap.add_argument("--tarea-sin-turno", action="store_true", help="v1.12: tarea.inicio sin turno_id (solo los campos del contrato)")
    ap.add_argument("--escala-tarea", type=float, default=1.0, help="v1.12: factor de tiempo de las tareas (1 = ~13 s la lenta)")
    ap.add_argument("--con-equipo", action="store_true", help="v1.13: los 13 especialistas (y 2 tareas suyas) en memoria.grafo")
    ap.add_argument("--sin-equipo", action="store_true", help="v1.13: equipo.listar con el catálogo vacío")
    ap.add_argument("--equipo-desconocido", action="store_true", help="v1.13: equipo.listar no existe (backend anterior)")
    ap.add_argument("--con-procesos", action="store_true", help="v1.14: arranca con 3 procesos (uno corriendo con URL, uno terminado y uno fallido)")
    ap.add_argument("--caduca-ejecutor", type=float, default=300.0, help="v1.14: segundos hasta que caduca una ejecutor.solicitud (por defecto 300)")
    ap.add_argument("--escala-proceso", type=float, default=1.0, help="v1.14: factor de tiempo de la salida de un proceso levantado")
    ap.add_argument("--continua-activa", action="store_true", help="v1.15: arranca con la conversación continua (manos libres) activa")
    ap.add_argument("--continua-sin-perfil", action="store_true", help="v1.15: encender manos libres → invalido (sin perfil de voz)")
    ap.add_argument("--sin-v115", action="store_true", help="v1.15: backend anterior (memoria.nodo y conversacion.* no existen)")
    ap.add_argument("--con-medios", action="store_true", help="v1.16: 12 medios sintéticos (imágenes, capturas, web, un video) en la carpeta de medios del entorno")
    ap.add_argument("--medios-desconocido", action="store_true", help="v1.16: medios.* no existe (backend anterior)")
    ap.add_argument("--sin-v117", action="store_true", help="v1.17: pc.cancelar, web.clientes y escritorio.estado no existen (backend anterior)")
    ap.add_argument("--escala-pc", type=float, default=1.0, help="v1.17: factor de tiempo de los pasos de «usar la PC» (1 = 1,5 s por paso)")
    ap.add_argument("--caer-tras", type=float, default=0.0, help="v1.17: S s después del primer hola, el backend se cae (socket borrado, proceso fuera)")
    ap.add_argument("--sin-v118", action="store_true", help="v1.18: navegacion.* y tarea.pausar|reanudar no existen (backend anterior)")
    ap.add_argument("--con-navegacion", action="store_true", help="v1.18: 9 páginas de ejemplo de 3 perfiles (y sus nodos pagina/tema en el grafo)")
    ap.add_argument("--escala-analisis", type=float, default=1.0, help="v1.18: factor de tiempo del análisis en segundo plano (1 = 1,2 s por paso)")
    ap.add_argument("--sin-v119", action="store_true", help="v1.19: escucha.* no existe (backend anterior: sin interruptor «Escucha»)")
    ap.add_argument("--con-escucha", action="store_true", help="v1.19: historial ligero de ejemplo (5 pistas de hoy, ayer y la semana pasada)")
    ap.add_argument("--escucha-sin-monitor", action="store_true", help="v1.19: sin monitor de audio (continua apagada con motivo no_disponible)")
    ap.add_argument("--escala-escucha", type=float, default=1.0, help="v1.19: factor de tiempo de las tarjetas y del análisis de lo que suena")
    ap.add_argument("--estudio-sin-carpetas", action="store_true", help="v1.10: estudio.solicitud con el formato v1.9 (sin carpetas)")
    a = ap.parse_args()
    ruta = a.sock or ruta_por_defecto()
    log = lambda m: print(f"[bus_falso] {m}", file=sys.stderr, flush=True)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # para que se borre el socket al terminar
    try:
        asyncio.run(probar(ruta + ".probar") if a.probar else servir(ruta, log, con_perfil=a.con_perfil, modelo_ok=not a.sin_modelo, grafo=a.grafo,
                                                                          perfil_v1=a.perfil_v1, enrol_v1=a.enrol_v1,
                                                                          con_historial=a.con_historial, caduca=a.caduca,
                                                                          escala_reunion=a.escala_reunion, sin_sistema=a.sin_sistema,
                                                                          reunion_auto_fin=a.reunion_auto_fin,
                                                                          con_artefactos=a.con_artefactos, escala_estudio=a.escala_estudio,
                                                                          atencion_tras=a.atencion_tras, con_flujos=a.con_flujos,
                                                                          escala_flujo=a.escala_flujo, estudio_sin_carpetas=a.estudio_sin_carpetas,
                                                                          con_palabra=a.con_palabra, palabra_no_activable=a.palabra_no_activable,
                                                                          escala_palabra=a.escala_palabra, palabra_corta=a.palabra_corta,
                                                                          palabra_v111=a.palabra_v111, escala_auto=a.escala_auto,
                                                                          con_tareas=a.con_tareas, tarea_en_curso=a.tarea_en_curso,
                                                                          tarea_sin_turno=a.tarea_sin_turno, escala_tarea=a.escala_tarea,
                                                                          con_equipo=a.con_equipo, sin_equipo=a.sin_equipo,
                                                                          equipo_desconocido=a.equipo_desconocido,
                                                                          con_procesos=a.con_procesos, caduca_ejecutor=a.caduca_ejecutor,
                                                                          escala_proceso=a.escala_proceso,
                                                                          continua_activa=a.continua_activa, sin_v115=a.sin_v115,
                                                                          continua_sin_perfil=a.continua_sin_perfil,
                                                                          con_medios=a.con_medios, medios_desconocido=a.medios_desconocido,
                                                                          sin_v117=a.sin_v117, caer_tras=a.caer_tras, escala_pc=a.escala_pc,
                                                                          sin_v118=a.sin_v118, con_navegacion=a.con_navegacion,
                                                                          escala_analisis=a.escala_analisis,
                                                                          sin_v119=a.sin_v119, con_escucha=a.con_escucha,
                                                                          escucha_sin_monitor=a.escucha_sin_monitor, escala_escucha=a.escala_escucha))
    except (KeyboardInterrupt, SystemExit):
        pass
    finally:
        if not a.probar and os.path.exists(ruta) and os.path.basename(ruta) != "bus-v1.sock":
            os.unlink(ruta)


if __name__ == "__main__":
    main()
