#!/usr/bin/env python3
"""Guion de capturas v1.15 DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh con GUION=capturas_v115.py;
no usar en la sesión real).

La app con el autotest recorre el centro del grafo funcional y manos libres permanente: clic en una sesión → la esfera se condensa en
el panel con la conversación (burbujas y herramientas), scroll y relacionados; «Escúchalo» (onda mientras habla, fin); navegar a un
relacionado; una tarea (commits y archivos); una skill (SKILL.md); «Preguntar sobre esto» (rellena la caja); narrar y «Detener»;
cerrar con Esc y con un clic fuera (vuelve la esfera). Manos libres: apagado, primer encendido con su aviso, «Te escucho siempre»,
pausa por reunión y vuelta, «Jarvis, silencio» y segundo encendido sin aviso. Segunda pasada: backend sin v1.15 (el panel muestra lo
que trae el nodo; manos libres desaparece al probarlo).
Capturas con el snapshot de WebKit (`PRE-NN-*.png`). Variables: SOCK, CAP, PRE, BIN, T (las exporta capturas-anidadas.sh).
"""
import glob, json, os, re, shutil, subprocess, sys, time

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
    "!esperar:2500", "!man:estado:off", "!captura:01-grafo-y-manos-libres-apagado",
    # A. sesión → conversación en el centro
    "!nodo:abrir:tipo=sesion", "!nodo:cargado", "!esperar:1100", "!nodo:info", "!captura:02-sesion-conversacion-en-el-centro",
    "!nodo:scroll:fin", "!esperar:400", "!captura:03-sesion-scroll-y-relacionados", "!nodo:scroll:0",
    "!nodo:accion:continuar", "!esperar:300", "!nodo:info",
    "!nodo:accion:narrar", "!nodo:voz:hablando", "!esperar:900", "!nodo:info", "!captura:04-escuchalo-onda-mientras-habla",
    "!nodo:voz:fin", "!esperar:400", "!captura:05-narracion-terminada",
    "!nodo:rel:0", "!nodo:cargado", "!esperar:700", "!nodo:info", "!captura:06-relacionado-navegado",
    # tarea y skill
    "!nodo:abrir:tarea-del-h1", "!nodo:cargado", "!esperar:700", "!nodo:info", "!captura:07-tarea-commits-y-archivos",
    "!nodo:abrir:tipo=skill", "!nodo:cargado", "!esperar:700", "!nodo:info", "!captura:08-skill",
    "!nodo:accion:preguntar", "!esperar:300", "!nodo:info", "!captura:09-preguntar-rellena-la-caja",
    "!nodo:accion:narrar", "!nodo:voz:hablando", "!esperar:500", "!nodo:accion:narrar", "!nodo:voz:nada", "!esperar:500", "!captura:10-narracion-detenida",
    # cerrar con Esc y con clic fuera
    "!libre", "!nodo:esc", "!nodo:cerrado", "!esperar:1200", "!nodo:info", "!captura:11-esc-vuelve-la-esfera",
    "!nodo:abrir:tipo=dato", "!nodo:cargado", "!esperar:900", "!captura:12-dato", "!nodo:fuera", "!nodo:cerrado", "!esperar:1000", "!nodo:info",
    # B. manos libres
    "!man:clic", "!man:estado:on", "!man:aviso:1", "!esperar:400", "!captura:13-aviso-primer-encendido", "!man:ok", "!man:aviso:0",
    "!esperar:800", "!captura:14-te-escucho-siempre",
    "acompáñame en la reunión", "!man:estado:pausa", "!libre", "!esperar:800", "!captura:15-pausa-por-reunion",
    "termina la reunión", "!man:estado:on", "!libre", "!esperar:600", "!captura:16-vuelve-tras-la-reunion",
    "Jarvis, silencio", "!man:estado:off", "!libre", "!esperar:500", "!captura:17-silencio-por-voz",
    "!man:clic", "!man:estado:on", "!esperar:700", "!man:aviso:0", "!captura:18-segundo-encendido-sin-aviso",
    "interrumpe", "!esperar:250", "!captura:19-interrupcion-destello-te-escucho", "!libre", "!man:clic", "!man:estado:off",
    "!esperar:300", "!captura:fin",
]
PASOS_3 = ["!esperar:2500", "!man:clic", "!esperar:900", "!man:estado:off", "!captura:30-sin-perfil-de-voz", "!esperar:300", "!captura:fin"]
PASOS_2 = ["!esperar:2500", "!nodo:abrir:tipo=sesion", "!nodo:cargado", "!esperar:1100", "!nodo:info", "!captura:20-sin-backend-nodo-del-grafo",
           "!nodo:esc", "!nodo:cerrado", "!man:clic", "!esperar:800", "!captura:21-sin-backend-manos-libres", "!esperar:300", "!captura:fin"]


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


def infos(txt):
    out = []
    for l in txt.splitlines():
        i = l.find("nodo info ")
        if i >= 0:
            try:
                out.append(json.loads(l[i + 10:].strip()))
            except ValueError:
                pass
    return out


def run():
    log("autotest v1.15 (centro del grafo funcional y manos libres permanente)")
    txt = pasada("v115", PASOS_1, ("--grafo", "grande", "--con-historial"), "app-v115-1.log", 420)
    inf = infos(txt)
    ses = next((x for x in inf if x.get("tipo") == "sesion"), {})
    comprobar("clic en una sesión → conversación en el centro", ses.get("abierto") and ses.get("bloques") == ["conversacion"] and ses.get("burbujas", 0) >= 20
              and ses.get("herramientas", 0) >= 5 and not ses.get("parcial"), json.dumps(ses)[:300])
    comprobar("la esfera se condensa en el panel", ses.get("condensada", 0) >= 0.99, str(ses.get("condensada")))
    comprobar("el panel tiene scroll y relacionados", ses.get("scroll") and ses.get("chips", 0) >= 1)
    con = next((x for x in inf if (x.get("caja") or "").startswith("Continuemos")), {})
    comprobar("«Continuar» deja el arranque en la caja", con.get("caja", "").startswith("Continuemos la conversación «Plan de la app Jarvis»") and con.get("foco") == "txt",
              str(con.get("caja")))
    comprobar("acciones de la sesión", ses.get("acciones") == ["Escúchalo", "Preguntar sobre esto", "Continuar"], str(ses.get("acciones")))
    comprobar("memoria.nodo de la sesión (36 turnos)", re.search(r"memoria\.nodo h-0 → sesion bloques=conversacion:36", txt))
    comprobar("Escúchalo: narración pedida, hablando y fin",
              re.search(r"memoria\.nodo\.narrar h-0 → t-\d+", txt) and "memoria.nodo.narracion h-0" in txt
              and "nodo narración preparando → hablando" in txt and re.search(r"nodo narración hablando → fin", txt))
    hab = next((x for x in inf if x.get("fase") == "hablando"), {})
    comprobar("onda y «Detener» mientras habla", hab.get("acciones", [None])[0] == "Detener", str(hab.get("acciones")))
    comprobar("navegar a un relacionado", re.search(r"memoria\.nodo p-\d+ → proyecto", txt))
    tar = next((x for x in inf if x.get("tipo") == "tarea"), {})
    comprobar("clic en una tarea → petición, commits y archivos", tar.get("bloques") == ["texto", "commits", "archivos"], str(tar.get("bloques")))
    sk = next((x for x in inf if x.get("tipo") == "skill"), {})
    comprobar("clic en una skill → SKILL.md, pasos y ruta", sk.get("bloques") == ["texto", "lista", "archivos"] and "Abrir" in (sk.get("acciones") or []), str(sk))
    pre = next((x for x in inf if (x.get("caja") or "").startswith("Sobre")), {})
    comprobar("«Preguntar sobre esto» rellena la caja (contexto del backend)", pre.get("caja", "").startswith("Sobre «resumen-diario»") and pre.get("foco") == "txt", str(pre.get("caja")))
    comprobar("narrar y Detener", "nodo narración detenida" in txt and re.search(r"turno.*fin=cancelado", txt))
    cerr = [x for x in inf if not x.get("abierto")]
    comprobar("Esc cierra y vuelve la esfera", re.search(r"nodo cerrar s-\d+", txt) and cerr and cerr[0].get("condensada") == 0, str(cerr[:1]))
    comprobar("clic fuera cierra", re.search(r"nodo cerrar u-\d+", txt) and len(cerr) >= 2 and cerr[1].get("condensada") == 0)
    comprobar("manos libres: primer encendido con aviso", "manos libres set: activo=true preferido=true → on" in txt and "manos libres: aviso del primer encendido" in txt)
    comprobar("manos libres: pausa por reunión y vuelta", re.search(r"evento: activo=false preferido=true motivo=reunion → pausa[\s\S]*evento: activo=true preferido=true → on", txt))
    comprobar("«Jarvis, silencio» lo apaga", "preferido=false motivo=voz → off" in txt)
    comprobar("interrupción: destello «Te escucho»", "manos libres: interrupción del turno t-" in txt)
    comprobar("segundo encendido sin aviso", txt.count("manos libres: aviso del primer encendido") == 1 and txt.count("manos libres set: activo=true preferido=true → on") == 2)
    comprobar("sin errores JS (1)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt), "\n".join(l for l in txt.splitlines() if "Error" in l)[:600])
    txt = pasada("sin-v115", PASOS_2, ("--grafo", "grande", "--sin-v115"), "app-v115-2.log", 120)
    inf = infos(txt)
    ses = inf[0] if inf else {}
    comprobar("sin backend: el panel muestra lo que trae el nodo", "memoria.nodo desconocido" in txt and ses.get("parcial") and ses.get("bloques") == ["texto"]
              and ses.get("acciones") == ["Preguntar sobre esto"], str(ses))
    comprobar("sin backend: manos libres no existe", "conversacion.continua.set error desconocido" in txt)
    comprobar("sin errores JS (2)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt))
    txt = pasada("sin-perfil", PASOS_3, ("--continua-sin-perfil",), "app-v115-3.log", 120)
    comprobar("sin perfil de voz: no se enciende y lo explica", "conversacion.continua.set error invalido" in txt and "set: activo=true" not in txt)
    comprobar("sin errores JS (3)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt))


evaluar("Main.overview.hide(); Main.messageTray.getSources().forEach(s => s.destroy()); true")
run()
a_png()
for f in glob.glob(os.path.join(CAP, ".*.log")) + glob.glob(os.path.join(CAP, ".*.ppm")):
    shutil.move(f, os.path.join(os.environ.get("W", CAP), os.path.basename(f).lstrip(".")))   # W puede estar en otro sistema de archivos
ok = sum(1 for _, b in resultados if b)
log(f"RESUMEN {ok}/{len(resultados)} comprobaciones OK")
for n, b in resultados:
    if not b:
        log(f"  falló: {n}")
