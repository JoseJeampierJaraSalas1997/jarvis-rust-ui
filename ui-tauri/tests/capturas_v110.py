#!/usr/bin/env python3
"""Guion de capturas v1.10 DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh con GUION=capturas_v110.py;
no usar en la sesión real).

La app con el autotest recorre: A) estudio por carpetas (lista, marcar/desmarcar, excluidas, ninguna → deshabilitado, confirmar con
las carpetas elegidas); B) flujos: crear por la entrevista → borrador editable (edición, clic sintético ignorado, guardar), panel
«Flujos» (lista, ver, borrar: solicitud del backend → tarjeta de confirmación anti-clic) y ejecución (parámetro, pasos, confirmación de un paso, fin). Capturas con el snapshot
de WebKit (`PRE-NN-*.png`) y alguna del escritorio anidado.
Variables: SOCK, CAP, PRE, BIN, T (las exporta capturas-anidadas.sh). WAYLAND_DISPLAY apunta al shell anidado.
"""
import glob, os, re, subprocess, sys, time

T, CAP, PRE, BIN, SOCK = (os.environ[k] for k in ("T", "CAP", "PRE", "BIN", "SOCK"))
assert os.environ.get("WAYLAND_DISPLAY", "").startswith("jarvis-app-"), "solo dentro del shell anidado"
assert os.path.basename(SOCK) != "bus-v1.sock"
resultados = []


def log(m):
    print(f"[{time.strftime('%H:%M:%S')}] {m}", flush=True)


def comprobar(nombre, cond, detalle=""):
    resultados.append((nombre, bool(cond)))
    log(f"{'OK  ' if cond else 'FALLO'} {nombre} {detalle}")


def gdbus(*a):
    r = subprocess.run(["gdbus", "call", "--session", *a], capture_output=True, text=True, timeout=15)
    return r.stdout.strip() or r.stderr.strip()


def evaluar(js):
    return gdbus("--dest", "org.gnome.Shell", "--object-path", "/org/gnome/Shell", "--method", "org.gnome.Shell.Eval", js)


def pantalla(nombre):
    ruta = os.path.join(CAP, f"{PRE}-{nombre}.png")
    out = gdbus("--dest", "org.gnome.Shell.Screenshot", "--object-path", "/org/gnome/Shell/Screenshot", "--method",
                "org.gnome.Shell.Screenshot.Screenshot", "false", "false", ruta)
    log(f"captura del escritorio anidado {nombre}: {'ok' if '(true' in out else out}")


def bus(*extra):
    if os.path.exists(SOCK):
        os.unlink(SOCK)
    p = subprocess.Popen([sys.executable, os.path.join(T, "bus_falso.py"), "--sock", SOCK, *extra], stderr=open(os.path.join(CAP, ".bus.log"), "a"))
    for _ in range(50):
        if os.path.exists(SOCK):
            break
        time.sleep(0.1)
    return p


def app(autotest, captura, salida):
    env = dict(os.environ, JARVIS_BUS_SOCK=SOCK, JARVIS_UI_DEBUG="1", JARVIS_UI_AUTOTEST=autotest, JARVIS_UI_CAPTURA=captura)
    env.pop("JARVIS_UI_SIM", None)
    f = open(os.path.join(CAP, "." + salida), "w")
    return subprocess.Popen([BIN], env=env, stderr=f, stdout=f), os.path.join(CAP, "." + salida)


def esperar_log(ruta, texto, seg):
    fin = time.monotonic() + seg
    while time.monotonic() < fin:
        try:
            if texto in open(ruta, errors="replace").read():
                return True
        except FileNotFoundError:
            pass
        time.sleep(0.3)
    return False


def a_png():
    try:
        from PIL import Image
    except ImportError:
        log("sin Pillow: las capturas quedan en PPM"); return
    for f in sorted(glob.glob(os.path.join(CAP, f"{PRE}-*.ppm"))):
        Image.open(f).save(f[:-4] + ".png", optimize=True)
        os.unlink(f)


PASOS = "|".join([
    "!esperar:2500",
    # A — estudio por carpetas
    "Jarvis, estudia todas mis carpetas", "!est:solicitud", "!est:carpetas", "!libre", "!est:ver", "!captura:01-estudio-carpetas",
    "!est:marcar:4", "!est:marcar:3", "!est:abrirexcl", "!est:ver", "!captura:02-estudio-recalculado-excluidas",
    "!est:ninguna", "!est:bloqueada", "!est:ver:fin", "!captura:03-estudio-ninguna",
    "!est:todas", "!est:marcar:4", "!est:marcar:5", "!est:marcar:6", "!est:confirmar", "!est:progreso", "!esperar:600",
    "!est:ver", "!captura:04-estudio-confirmado", "!est:detener", "!est:detener-si", "!est:fin", "!esperar:800",
    # B — flujos: crear (entrevista → borrador editable)
    "Jarvis, crea un flujo para el cierre del día", "!preg:pregunta", "!libre",
    "!preg:libre:Revisar lo que hice, pendientes de mañana y un resumen para el equipo", "!flu:borrador", "!esperar:400",
    "!flu:verborrador", "!captura:05-flujo-borrador",
    "!flu:editar:Cierre del día — equipo", "!flu:confirmarpaso:1", "!flu:sintetico", "!flu:verborrador", "!captura:06-flujo-borrador-editado",
    "!flu:guardar", "!flu:guardado", "!flu:verborrador", "!captura:07-flujo-guardado",
    # panel «Flujos»: lista, ver; borrar = solicitud del backend → tarjeta de confirmación (anti-clic) en la conversación
    "!flu:panel", "!flu:lista", "!captura:08-panel-flujos", "!flu:ver:1", "!captura:09-panel-flujos-ver",
    "!flu:borrar:3", "!flu:borrado", "!flu:borrar-sintetico", "!flu:verborrado", "!captura:10-flujo-borrar-tarjeta",
    "!flu:borrar-si", "!esperar:600", "!flu:verborrado", "!captura:11-flujo-borrado", "!flu:panel", "!flu:lista", "!flu:cerrarpanel",
    # ejecución: parámetro (pregunta), pasos, confirmación y fin
    "!flu:ejecutar:0", "!preg:pregunta", "!esperar:500", "!captura:12-flujo-parametro", "!preg:opcion:0",
    "!flu:paso:2", "!esperar:300", "!captura:13-flujo-ejecucion", "!flu:esperando", "!esperar:400", "!captura:14-flujo-esperando",
    "!preg:pregunta", "!preg:opcion:0", "!flu:fin", "!esperar:900", "!captura:15-flujo-fin",
    "!esperar:500", "!captura:fin",
])


def run():
    log("autotest v1.10 (estudio por carpetas y flujos)")
    b = bus("--con-flujos", "--escala-flujo", "0.9", "--escala-estudio", "0.5")
    p, ruta = app(PASOS, os.path.join(CAP, f"{PRE}.ppm"), "app-v110.log")
    # mientras corre, una del escritorio anidado con la ejecución en marcha (app + isla + widget)
    if esperar_log(ruta, f"{PRE}-13-flujo-ejecucion.ppm", 240):
        pantalla("16-escritorio-flujo")
    ok = esperar_log(ruta, f"{PRE}-fin.ppm", 300)
    comprobar("autotest v1.10 completo", ok)
    time.sleep(0.5)
    p.terminate(); b.terminate(); p.wait(10); b.wait(10)
    txt = open(ruta, errors="replace").read()
    for patron, nombre in ((r"carpetas=7 marcadas=4", "estudio: 7 carpetas, 4 marcadas por defecto"),
                           (r"estudio\.responder s-[0-9a-f]+ aprobado", "estudio: confirmado con las carpetas elegidas"),
                           (r"flujo\.borrador cierre-del-dia\S* modo=crear", "flujo: borrador recibido (con nonce y caducidad)"),
                           (r"flujo clic sintético → pendiente", "flujo: clic sintético ignorado"),
                           (r"flujo\.guardar cierre-del-dia\S* aprobado", "flujo: guardado (con nonce)"), (r"editado=true", "flujo: se manda el flujo editado"),
                           (r"flujo\.borrar \S+ → solicitud s-[0-9a-f]+", "flujo: «Borrar» solo pide la solicitud"),
                           (r"flujo\.borrar\.solicitud s-[0-9a-f]+", "flujo: tarjeta de confirmación del borrado"),
                           (r"flujo\.borrar clic sintético → pendiente", "flujo: clic sintético en el borrado ignorado"),
                           (r"flujo\.borrar s-[0-9a-f]+ aprobado", "flujo: borrado confirmado en la tarjeta"),
                           (r"flujo\.borrar \S+ borrado=true", "flujo: borrado"),
                           (r"flujo\.ejecutar \S+ → e-[0-9a-f]+", "flujo: ejecutado desde el panel (ejecucion_id)"),
                           (r"flujo nueva ejecución e-", "flujo: progreso recibido"), (r"flujo\.fin e-", "flujo: fin recibido")):
        comprobar(nombre, re.search(patron, txt))
    bl = open(os.path.join(CAP, ".bus.log"), errors="replace").read()
    comprobar("bus: estudio solo de las carpetas elegidas", "carpetas →" in bl, next((l for l in bl.splitlines() if "carpetas →" in l), ""))
    comprobar("bus: flujo guardado editado", "editado=True" in bl)
    comprobar("sin errores JS", "TypeError" not in txt and "ReferenceError" not in txt and "SyntaxError" not in txt,
              "\n".join(l for l in txt.splitlines() if "Error" in l)[:600])


evaluar("Main.overview.hide(); Main.messageTray.getSources().forEach(s => s.destroy()); true")
run()
a_png()
for f in glob.glob(os.path.join(CAP, ".*.log")):
    os.replace(f, os.path.join(os.environ.get("W", CAP), os.path.basename(f).lstrip(".")))
ok = sum(1 for _, b in resultados if b)
log(f"RESUMEN {ok}/{len(resultados)} comprobaciones OK")
for n, b in resultados:
    if not b:
        log(f"  falló: {n}")
