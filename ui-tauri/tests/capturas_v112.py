#!/usr/bin/env python3
"""Guion de capturas v1.12 DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh con GUION=capturas_v112.py;
no usar en la sesión real).

La app con el autotest recorre las tareas en segundo plano: una tarea lenta lanzada por texto (burbuja «En segundo plano…» con la
herramienta, el reintento y el cronómetro) mientras la conversación sigue libre; una segunda en cola; el panel «Tareas» con en curso,
cola y recientes; cancelar con confirmación; el fin bien (atención → burbuja resaltada, «Ver respuesta» en el lector), con error y
con tiempo agotado; y «Ver respuesta» desde el panel. Segunda pasada: la app arranca con una tarea ya en marcha y un pedido de la
extensión para abrir el panel de tareas (pedido_panel). Tercera: el backend no manda turno_id (la burbuja se elige por la vía).
Capturas con el snapshot de WebKit (`PRE-NN-*.png`). Variables: SOCK, CAP, PRE, BIN, T (las exporta capturas-anidadas.sh).
"""
import glob, json, os, re, subprocess, sys, time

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


PASOS_1 = [
    "!esperar:2500", "Investiga los precios de tarjetas gráficas de segunda mano en segundo plano",
    "!tar:herramienta:web_search", "!tar:burbuja", "!esperar:1200", "!captura:01-burbuja-en-segundo-plano",
    "!libre", "Compara dos portátiles para programar en segundo plano", "!libre", "!tar:cola",
    "!tar:panel", "!esperar:400", "!captura:02-panel-en-curso-cola-y-recientes",
    "!tar:cancelar:1", "!captura:03-cancelar-confirmacion", "!tar:cancelar-si", "!tar:fin:cancelada", "!esperar:500",
    "!captura:04-panel-cola-cancelada", "!tar:cerrarpanel",
    "hola", "!libre", "!tar:burbuja", "!esperar:300", "!captura:05-conversacion-libre-tarea-sigue",
    "!tar:fin:ok", "!aten", "!esperar:900", "!captura:06-tarea-lista-resaltada",
    "!tar:verburbuja", "!esperar:400", "!captura:07-ver-respuesta-lector", "!cerrarlector",
    "Investiga mis notas con la tarea que falla", "!tar:fin:error", "!tar:burbuja", "!esperar:400", "!captura:08-burbuja-error",
    "Investiga la página del banco, tarea colgada", "!tar:fin:tiempo_agotado", "!tar:burbuja", "!esperar:400",
    "!captura:09-burbuja-tiempo-agotado",
    "!tar:panel", "!esperar:500", "!captura:10-panel-recientes", "!tar:ver:0", "!esperar:400", "!captura:11-ver-desde-panel",
    "!cerrarlector", "!esperar:300", "!captura:fin",
]
PASOS_2 = ["!esperar:3000", "!pedido", "!esperar:1500", "!captura:20-pedido-panel-tarea-en-curso", "!tar:cerrarpanel",
           "!esperar:300", "!captura:21-chip-tareas-en-curso", "!esperar:300", "!captura:fin"]
PASOS_3 = ["!esperar:2500", "Averigua qué tiempo hará el fin de semana, tarea rápida", "!tar:curso", "!tar:burbuja", "!esperar:700",
           "!captura:30-sin-turno-id-burbuja-por-via", "!tar:fin:ok", "!esperar:500", "!captura:31-sin-turno-id-terminada",
           "!esperar:300", "!captura:fin"]


def pasada(nombre, pasos, args, salida, seg, antes=None):
    b = bus(*args)
    if antes:
        antes()
    p, ruta = app("|".join(pasos), os.path.join(CAP, f"{PRE}.ppm"), salida)
    ok = esperar_log(ruta, f"{PRE}-fin.ppm", seg)
    comprobar(f"autotest {nombre} completo", ok)
    time.sleep(0.5)
    p.terminate(); b.terminate(); p.wait(10); b.wait(10)
    fin = os.path.join(CAP, f"{PRE}-fin.ppm")
    if os.path.exists(fin):
        os.replace(fin, os.path.join(CAP, f".{PRE}-fin-{nombre}.ppm"))
    return open(ruta, errors="replace").read()


def pedido_tareas():
    """Lo que hace la extensión al pulsar la fila de tarea del widget (runtime TEMPORAL del shell anidado, nunca el real)."""
    d = os.path.join(os.environ["XDG_RUNTIME_DIR"], "jarvis-ui")
    assert "japp-" in d, d
    os.makedirs(d, mode=0o700, exist_ok=True)
    with open(os.path.join(d, "abrir-panel"), "w") as f:
        json.dump({"panel": "tareas", "ts": time.time()}, f)


def run():
    log("autotest v1.12 (tareas del agente en segundo plano)")
    txt = pasada("tareas", PASOS_1, ("--con-tareas", "--escala-tarea", "2.0"), "app-v112-1.log", 300)
    for patron, nombre in ((r"tarea\.inicio k-[0-9a-f]{8} turno=t-1 burbuja=t-1", "la tarea se pinta en la burbuja de su turno"),
                           (r"tarea\.cancelar k-[0-9a-f]{8} → cancelada=true", "cancelar con confirmación → tarea.cancelar"),
                           (r"tarea\.fin k-[0-9a-f]{8} cancelada", "fin cancelada"),
                           (r"tarea\.fin k-[0-9a-f]{8} ok resumen=\d+ car\. texto=[1-9]\d+ car\.", "fin ok con respuesta completa"),
                           (r"atencion k-[0-9a-f]{8} tarjeta resaltada", "atención tarea.fin → burbuja resaltada"),
                           (r"tarea ver respuesta k-[0-9a-f]{8}", "Ver respuesta abre el lector"),
                           (r"tarea\.fin k-[0-9a-f]{8} error", "fin con error"),
                           (r"tarea\.fin k-[0-9a-f]{8} tiempo_agotado", "fin por tiempo agotado")):
        comprobar(nombre, re.search(patron, txt))
    a, b = txt.find("turno t-3 fin=ok"), re.search(r"tarea\.fin k-[0-9a-f]{8} ok", txt)
    comprobar("la conversación sigue libre durante la tarea (un turno termina antes que la tarea)", a >= 0 and b and a < b.start())
    comprobar("sin errores JS (1)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt), "\n".join(l for l in txt.splitlines() if "Error" in l)[:600])
    txt = pasada("pedido", PASOS_2, ("--tarea-en-curso", "--con-tareas"), "app-v112-2.log", 120, antes=pedido_tareas)
    comprobar("pedido de la extensión → panel de tareas", "pedido_panel → panel de tareas" in txt)
    comprobar("el pedido se consume (una sola vez)", not os.path.exists(os.path.join(os.environ["XDG_RUNTIME_DIR"], "jarvis-ui", "abrir-panel")))
    comprobar("sin errores JS (2)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt))
    txt = pasada("sin-turno", PASOS_3, ("--tarea-sin-turno", "--escala-tarea", "1.5"), "app-v112-3.log", 120)
    comprobar("sin turno_id: burbuja elegida por la vía", re.search(r"tarea\.inicio k-[0-9a-f]{8} turno=- burbuja=t-1", txt))
    comprobar("sin errores JS (3)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt))


evaluar("Main.overview.hide(); Main.messageTray.getSources().forEach(s => s.destroy()); true")
run()
a_png()
for f in glob.glob(os.path.join(CAP, ".*.log")) + glob.glob(os.path.join(CAP, ".*.ppm")):
    os.replace(f, os.path.join(os.environ.get("W", CAP), os.path.basename(f).lstrip(".")))
ok = sum(1 for _, b in resultados if b)
log(f"RESUMEN {ok}/{len(resultados)} comprobaciones OK")
for n, b in resultados:
    if not b:
        log(f"  falló: {n}")
