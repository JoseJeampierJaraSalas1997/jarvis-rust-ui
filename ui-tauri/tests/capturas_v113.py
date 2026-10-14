#!/usr/bin/env python3
"""Guion de capturas v1.13 DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh con GUION=capturas_v113.py;
no usar en la sesión real).

La app con el autotest recorre el equipo de especialistas: botón «Equipo» y grafo con los 13 especialistas; el panel con las
tarjetas agrupadas; «Preguntar» (rellena la caja con «@investigador »); una consulta (burbuja con el nombre y el color del especialista,
estado «trabajando» en el panel, respuesta); el autocompletar al escribir «@»; una mesa de 3 (selección, quién habla ahora, síntesis y
lector); el panel de tareas con los especialistas; el nodo del especialista en el grafo. Segunda pasada: catálogo vacío. Tercera:
backend sin equipo.listar (el botón no aparece).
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
    "!esperar:2500", "!equ:cargado:13", "!esperar:1500", "!captura:01-cabecera-y-grafo-con-equipo",
    "!equ:panel", "!esperar:600", "!captura:02-panel-equipo",
    "!equ:preguntar:investigador", "!equ:caja:@investigador_", "!esperar:300", "!captura:03-preguntar-rellena-la-caja",
    "@investigador precios de paneles solares en Lima", "!tar:herramienta:web_search", "!tar:burbuja", "!esperar:500",
    "!captura:04-burbuja-investigador-trabajando",
    "!equ:panel", "!equ:estado:investigador,trabajando", "!esperar:500", "!captura:05-panel-investigador-trabajando", "!equ:cerrarpanel",
    "!tar:fin:ok", "!tar:burbuja", "!esperar:600", "!captura:06-investigador-respondio",
    "!libre", "!equ:escribir:@", "!equ:ac:5", "!esperar:300", "!captura:07-autocompletar-arroba",
    "!equ:escribir:Pregúntale a @seg", "!equ:ac:1", "!equ:tecla:Enter", "!equ:caja:Pregúntale a @ing-seguridad", "!esperar:300",
    "!captura:08-autocompletar-elegido", "!equ:vaciar",
    "!equ:panel", "!equ:mesa", "!equ:elegir:analista-aybar", "!equ:elegir:marketing", "!equ:elegir:ing-qa",
    "!equ:pedido:¿Lanzamos la preventa del proyecto Los Olivos en noviembre?", "!esperar:300", "!captura:09-mesa-seleccion", "!equ:convocar",
    "!tar:habla:marketing", "!tar:burbuja", "!esperar:500", "!captura:10-mesa-habla-marketing",
    "!equ:panel", "!equ:estado:ing-qa,en_cola", "!esperar:400", "!captura:11-panel-mesa-en-curso", "!equ:cerrarpanel",
    "!tar:sintesis", "!tar:burbuja", "!esperar:300", "!captura:12-mesa-sintesis-en-curso",
    "!tar:fin:ok", "!tar:burbuja", "!esperar:600", "!captura:13-mesa-sintesis",
    "!tar:verburbuja", "!esperar:500", "!captura:14-mesa-lector", "!cerrarlector",
    "!tar:panel", "!esperar:500", "!captura:15-panel-tareas-con-especialistas", "!tar:cerrarpanel",
    "!grafo", "!esperar:900", "!tip:especialista:investigador", "!esperar:400", "!captura:16-grafo-nodo-especialista", "!soltar",
    "!esperar:300", "!captura:fin",
]
PASOS_2 = ["!esperar:2500", "!equ:panel", "!esperar:700", "!captura:20-equipo-vacio", "!equ:cerrarpanel", "!esperar:300", "!captura:fin"]
PASOS_3 = ["!esperar:3000", "!captura:30-backend-sin-equipo", "!esperar:300", "!captura:fin"]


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


def run():
    log("autotest v1.13 (equipo de especialistas)")
    txt = pasada("equipo", PASOS_1, ("--con-equipo", "--escala-tarea", "1.6"), "app-v113-1.log", 360)
    for patron, nombre in ((r"equipo\.listar 13 especialistas", "catálogo de 13 especialistas"),
                           (r"equipo preguntar investigador", "«Preguntar» rellena la caja"),
                           (r"tarea\.inicio k-[0-9a-f]{8} turno=t-1 burbuja=t-1", "la consulta se pinta en la burbuja de su turno"),
                           (r"equipo\.listar 13 especialistas \([1-9] ocupados?\)", "el panel ve al especialista ocupado"),
                           (r"equipo autocompletar @ing-seguridad", "autocompletar «@» con Intro"),
                           (r"equipo mesa analista-aybar,marketing,ing-qa", "mesa de 3 desde el panel"),
                           (r"via=mesa_especialistas", "el turno de la mesa va por mesa_especialistas"),
                           (r"tarea\.fin k-[0-9a-f]{8} ok resumen=\d+ car\. texto=[1-9]\d+ car\.", "fin con respuesta completa"),
                           (r"tarea ver respuesta k-[0-9a-f]{8}", "Ver síntesis abre el lector")):
        comprobar(nombre, re.search(patron, txt))
    comprobar("sin errores JS (1)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt), "\n".join(l for l in txt.splitlines() if "Error" in l)[:600])
    txt = pasada("vacio", PASOS_2, ("--sin-equipo",), "app-v113-2.log", 120)
    comprobar("catálogo vacío", "equipo.listar 0 especialistas" in txt)
    comprobar("sin errores JS (2)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt))
    txt = pasada("desconocido", PASOS_3, ("--equipo-desconocido",), "app-v113-3.log", 120)
    comprobar("backend sin equipo.listar: sin botón", "equipo.listar error desconocido" in txt)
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
