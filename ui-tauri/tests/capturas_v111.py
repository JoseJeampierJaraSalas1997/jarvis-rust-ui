#!/usr/bin/env python3
"""Guion de capturas v1.11 DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh con GUION=capturas_v111.py;
no usar en la sesión real).

La app con el autotest recorre la palabra «Jarvis» propia en el panel «Mi voz»: sección sin modelo → grabación guiada completa
(10+6+6+6+6+8 repeticiones positivas con contador, consejo y un fallo; 2 negativos «no digas Jarvis») → entrenamiento con progreso
→ resultado activable → activar (despertar.set) → borrar grabaciones con confirmación anti-clic (clic sintético ignorado).
Segunda pasada con un modelo NO activable (mensaje honesto y «Grabar más») y tercera con un modelo ya entrenado sin activar.
Capturas con el snapshot de WebKit (`PRE-NN-*.png`). Variables: SOCK, CAP, PRE, BIN, T (las exporta capturas-anidadas.sh).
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


REP = "!pal:rep"
PASOS_1 = [
    "!esperar:2500", "!voz", "!esperar:800", "!pal:scroll:fin", "!esperar:300", "!captura:01-mivoz-palabra-sin-modelo",
    "!pal:grabar", "!pal:listo", "!captura:02-grabar-paso1",
    REP, REP, "!pal:listo", "!esperar:300", "!captura:03-repeticion-3de10",
    "!pal:mic", "!esperar:900", "!captura:04-grabando", "!pal:mic", "!pal:listo",
    *[REP] * 7,
    REP, REP, "!pal:listo", "!esperar:200", "!captura:05-repite-sin-voz",
    *[REP] * 5, *[REP] * 6, "!pal:paso:4", "!esperar:300", "!captura:06-paso-lejos-2m",
    *[REP] * 6, *[REP] * 6, "!pal:paso:6", "!esperar:200", "!captura:07-paso-ordenes", *[REP] * 8,
    "!pal:tipo:negativo", "!esperar:300", "!captura:08-negativo-lectura", REP,
    "!pal:paso:8", "!esperar:300", "!captura:09-negativo-habla-libre", REP,
    "!pal:grabado", "!esperar:400", "!captura:10-grabaciones-completas",
    "!pal:entrenar", "!pal:entrenando:0.4", "!esperar:200", "!captura:11-entrenando",
    "!pal:resultado", "!esperar:500", "!captura:12-resultado-activable",
    "!pal:activar", "!esperar:500", "!captura:13-activada",
    "!pal:perfil", "!pal:scroll:fin", "!esperar:300", "!captura:14-perfil-activada",
    "!pal:borrar", "!pal:borrar-sintetico", "!captura:15-borrar-confirmacion",
    "!pal:borrar-si", "!esperar:700", "!pal:scroll:fin", "!esperar:200", "!captura:16-grabaciones-borradas",
    "!esperar:300", "!captura:fin",
]
PASOS_2 = [
    "!esperar:2500", "!voz", "!esperar:600", "!pal:grabar", "!pal:listo", *[REP] * 15,
    "!pal:grabado", "!pal:entrenar", "!pal:resultado", "!esperar:500", "!captura:20-resultado-no-activable",
    "!pal:perfil", "!pal:scroll:fin", "!esperar:300", "!captura:21-perfil-poco-fiable", "!esperar:300", "!captura:fin",
]
PASOS_3 = ["!esperar:2500", "!voz", "!esperar:900", "!pal:scroll:fin", "!esperar:300", "!captura:30-perfil-modelo-listo",
           "!pal:entrenar", "!pal:entrenando:0.3", "!pal:perfil", "!pal:scroll:fin", "!esperar:300", "!captura:31-perfil-entrenando-en-segundo-plano",
           "!esperar:300", "!captura:fin"]


def pasada(nombre, pasos, args, salida, seg):
    b = bus(*args)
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
    log("autotest v1.11 (palabra «Jarvis» propia)")
    txt = pasada("activable", PASOS_1, ("--escala-palabra", "0.8"), "app-v111-1.log", 400)
    for patron, nombre in ((r"palabra\.grabacion\.iniciar pal-1 pasos=8 total=44", "grabación: 8 pasos, 44 grabaciones"),
                           (r"palabra\.grabacion\.fin positivos=42 negativos_s=\d", "grabación: fin con 42 positivos y segundos negativos"),
                           (r"palabra\.entrenar → ent-1", "entrenamiento pedido"),
                           (r"palabra\.modelo ok=true activable=true recall=0\.92 falsos_h=0\.22", "modelo activable recibido"),
                           (r"despertar\.set activo=true detector=propio", "palabra activada con el detector propio"),
                           (r"palabra\.muestras\.borrar clic sintético ignorado", "borrar: clic sintético ignorado"),
                           (r"tras clic sintético: confirmación abierta", "borrar: la confirmación sigue abierta tras el clic sintético"),
                           (r"palabra\.muestras\.borrar borradas=44", "borrar: grabaciones borradas")):
        comprobar(nombre, re.search(patron, txt))
    comprobar("sin errores JS (1)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt), "\n".join(l for l in txt.splitlines() if "Error" in l)[:600])
    bl = open(os.path.join(CAP, ".bus.log"), errors="replace").read()
    comprobar("bus: ninguna muestra positiva sin voz salvo la forzada", bl.count("-> sin_voz") == 1, str(bl.count("-> sin_voz")))
    comprobar("bus: despertar.set activo=True", "despertar.set activo=True detector=propio" in bl)
    txt = pasada("no-activable", PASOS_2, ("--palabra-no-activable", "--palabra-corta", "--escala-palabra", "0.3"), "app-v111-2.log", 200)
    comprobar("modelo NO activable recibido", re.search(r"palabra\.modelo ok=true activable=false", txt))
    comprobar("sin errores JS (2)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt))
    txt = pasada("modelo-listo", PASOS_3, ("--con-palabra", "--escala-palabra", "1.5"), "app-v111-3.log", 120)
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
