#!/usr/bin/env python3
"""Guion de capturas v1.16 DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh con GUION=capturas_v116.py;
no usar en la sesión real).

Tira de medios en el detalle de una sesión del grafo. Galería multimedia con medios SINTÉTICOS (bus_falso --con-medios: imágenes, capturas, web y un video VP8 hechos aquí, en el directorio
temporal): carrusel 3D, girar con las flechas, ampliar, imagen siguiente, video con controles, filtros por tipo/fecha/origen, búsqueda,
web, ruta protegida (no se sirve), Esc; `medios.mostrar` por voz («enséñame la captura de ayer», «enséñame el video») y «cierra la galería».
Pantalla flotante (ventana `jarvis-holo`): botón, siempre encima + en todos los escritorios (lo pone la extensión: se comprueba con
Shell.Eval), respuesta en streaming con onda de voz y proceso levantado, medios, confirmaciones, modo orbe, atenuado a los 20 s con clic a
través, Esc, «ponte en pantalla» / «quita la pantalla» y aparición automática con manos libres. Segunda pasada: backend sin v1.16.
Capturas `PRE-NN-*.png` (snapshot de WebKit de cada ventana) y `PRE-escritorio-*.png` (escritorio anidado completo).
Variables: SOCK, CAP, PRE, BIN, T, W (las exporta capturas-anidadas.sh).
"""
import glob, os, re, shutil, subprocess, sys, time

T, CAP, PRE, BIN, SOCK = (os.environ[k] for k in ("T", "CAP", "PRE", "BIN", "SOCK"))
W = os.environ.get("W", CAP)
assert os.environ.get("WAYLAND_DISPLAY", "").startswith("jarvis-app-"), "solo dentro del shell anidado"
assert os.path.basename(SOCK) != "bus-v1.sock"
MEDIOS = os.path.join(W, "data", "jarvis", "medios")   # carpeta de medios de PRUEBA (nunca ~/.local/share/jarvis)
os.environ["JARVIS_MEDIOS_DIR"] = MEDIOS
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
    ruta = os.path.join(CAP, f"{PRE}-escritorio-{nombre}.png")
    out = gdbus("--dest", "org.gnome.Shell.Screenshot", "--object-path", "/org/gnome/Shell/Screenshot", "--method",
                "org.gnome.Shell.Screenshot.Screenshot", "false", "false", ruta)
    log(f"captura del escritorio anidado {nombre}: {'ok' if '(true' in out else out}")


def holo_en_shell():
    """(above, stick, x, y) de la ventana jarvis-holo según mutter, o None."""
    out = evaluar("JSON.stringify(global.get_window_actors().map(a => a.meta_window).filter(w => w.get_title() === 'jarvis-holo')"
                  ".map(w => [w.is_above(), w.is_on_all_workspaces(), w.get_frame_rect().x, w.get_frame_rect().y, w.get_frame_rect().width]))")
    m = re.search(r"\[\[(true|false),(true|false),(-?\d+),(-?\d+),(\d+)\]", out.replace(" ", "").replace("\\", ""))
    return (m.group(1) == "true", m.group(2) == "true", int(m.group(3)), int(m.group(4)), int(m.group(5))) if m else None


def bus(*extra):
    if os.path.exists(SOCK):
        os.unlink(SOCK)
    p = subprocess.Popen([sys.executable, os.path.join(T, "bus_falso.py"), "--sock", SOCK, *extra], stderr=open(os.path.join(CAP, ".bus.log"), "a"))
    for _ in range(300):   # crear los medios sintéticos (video con GStreamer) tarda unos segundos
        if os.path.exists(SOCK):
            break
        time.sleep(0.1)
    return p


def app(autotest, captura, salida):
    env = dict(os.environ, JARVIS_BUS_SOCK=SOCK, JARVIS_UI_DEBUG="1", JARVIS_UI_AUTOTEST=autotest, JARVIS_UI_CAPTURA=captura)
    env.pop("JARVIS_UI_SIM", None)
    f = open(os.path.join(CAP, "." + salida), "w")
    return subprocess.Popen(["taskset", "-c", "0,1", BIN], env=env, stderr=f, stdout=f), os.path.join(CAP, "." + salida)


def a_png():
    try:
        from PIL import Image
    except ImportError:
        log("sin Pillow: las capturas quedan en PPM"); return
    for f in sorted(glob.glob(os.path.join(CAP, f"{PRE}-*.ppm"))):
        Image.open(f).save(f[:-4] + ".png", optimize=True)
        os.unlink(f)


PASOS_1 = [
    "!esperar:2500",
    # ---- tira de medios en el detalle de una sesión (v1.15, nodo.js)
    "!grafo", "!esperar:900", "!nodo:abrir:tipo=sesion", "!nodo:cargado", "!esperar:2000", "!nodo:info", "!captura:00-sesion-con-tira-de-medios",
    "!nodo:esc", "!nodo:cerrado",
    # ---- galería
    "!med:abrir", "!med:cargado:12", "!med:texturas:4", "!esperar:1200", "!captura:01-galeria-carrusel-3d",
    "!med:sig", "!med:sig", "!esperar:900", "!captura:02-galeria-flechas",
    "!med:centro:0", "!med:ampliar", "!med:visor", "!esperar:500", "!captura:03-ampliada-captura",
    "!med:tecla:ArrowRight", "!med:visor", "!esperar:500", "!captura:04-ampliada-siguiente-imagen", "!med:cerrarvisor",
    "!med:tipo:video", "!esperar:700", "!captura:05-filtro-videos", "!med:ampliar", "!med:video", "!esperar:1800",
    "!captura:06-video-con-controles", "!med:cerrarvisor",
    "!med:vaciar", "!med:fecha:ayer", "!esperar:700", "!captura:07-filtro-ayer",
    "!med:vaciar", "!med:origen:busqueda", "!esperar:700", "!captura:08-filtro-origen-busqueda", "!med:ampliar", "!med:visor", "!esperar:400",
    "!captura:09-ampliada-web", "!med:cerrarvisor",
    "!med:vaciar", "!med:buscar:pizarra", "!esperar:700", "!captura:10-busqueda-pizarra",
    "!med:vaciar", "!med:buscar:protegida", "!med:ampliar", "!med:visor", "!esperar:400", "!captura:11-ruta-protegida-no-se-sirve",
    "!med:tecla:Escape", "!med:vaciar", "!med:tecla:Escape", "!med:oculto",
    # ---- por voz
    "Enséñame la captura de ayer", "!med:mostrando:1", "!esperar:1200", "!captura:12-voz-medios-mostrar", "!libre",
    "Cierra la galería", "!med:oculto", "!libre",
    "Enséñame el video", "!med:visor", "!esperar:1500", "!captura:13-voz-el-video-ampliado", "!libre", "!med:cerrar",
    # ---- pantalla flotante
    "!holo:boton", "!holo:visible:1", "!esperar:1500", "!holo:marca:holo-boton",
    "Levanta el proyecto tienda-web", "!holo:texto:Levanto", "!holo:proceso", "!libre", "Ejecuta `rm -rf build`", "!holo:conf:1", "!esperar:400",
    "!holo:captura:14-holo-respuesta-onda-proceso", "!holo:marca:holo-respuesta", "!libre",
    "Enséñame las fotos", "!holo:medios:3", "!esperar:900", "!holo:captura:15-holo-medios", "!libre", "!med:cerrar",
    "!holo:confclic", "!esperar:900",
    "!holo:modo:mini", "!holo:modo:mini", "!esperar:900", "!holo:captura:16-holo-mini-orbe", "!holo:marca:holo-orbe",
    "!holo:envejecer", "!holo:atenuada", "!holo:clic:0", "!esperar:1200", "!holo:captura:17-holo-orbe-atenuado-clic-a-traves",
    "!holo:marca:holo-orbe-atenuado",
    "!holo:orbe", "!holo:modo:completo", "!holo:nitida", "!holo:clic:0",
    "!holo:envejecer", "!holo:atenuada", "!holo:clic:0", "!esperar:1200", "!holo:captura:18-holo-completo-atenuado", "!holo:marca:holo-atenuada",
    "!holo:tecla:Escape", "!holo:visible:0", "!esperar:600", "!captura:19-holo-oculta-con-esc", "!holo:marca:holo-oculta",
    "Jarvis, ponte en pantalla", "!holo:visible:1", "!libre", "!holo:marca:holo-por-voz",
    "Quita la pantalla", "!holo:visible:0", "!libre",
    "Activa manos libres", "!libre", "!esperar:500", "Hola Jarvis", "!holo:visible:1", "!esperar:1500", "!holo:marca:holo-auto-manos-libres",
    "!libre", "!esperar:300", "!captura:fin",
]
PASOS_2 = ["!esperar:2500", "!med:abrir", "!med:aviso", "!esperar:600", "!captura:30-galeria-sin-backend-v116", "!med:cerrar", "!esperar:300", "!captura:fin"]


def pasada(nombre, pasos, args, salida, seg, marcas=None):
    b = bus(*args)
    p, ruta = app("|".join(pasos), os.path.join(CAP, f"{PRE}.ppm"), salida)
    hechas, fin, ok = set(), time.monotonic() + seg, False
    while time.monotonic() < fin:
        txt = open(ruta, errors="replace").read() if os.path.exists(ruta) else ""
        for m in re.findall(r"MARCA ([\w-]+)", txt):
            if m not in hechas:
                hechas.add(m)
                time.sleep(0.6)
                pantalla(m)
                if marcas:
                    marcas(m)
        if f"{PRE}-fin.ppm" in txt:
            ok = True
            break
        if p.poll() is not None:
            break
        time.sleep(0.3)
    comprobar(f"autotest {nombre} completo", ok)
    time.sleep(0.5)
    p.terminate(); b.terminate(); p.wait(10); b.wait(10)
    f = os.path.join(CAP, f"{PRE}-fin.ppm")
    if os.path.exists(f):
        os.replace(f, os.path.join(CAP, f".{PRE}-fin-{nombre}.ppm"))
    return open(ruta, errors="replace").read()


estado_holo = {}


def marca(m):
    h = holo_en_shell()
    estado_holo[m] = h
    log(f"jarvis-holo en mutter ({m}): {h}")


def run():
    log("autotest v1.16 (galería multimedia y pantalla flotante)")
    txt = pasada("galeria-holo", PASOS_1, ("--con-medios",), "app-v116-1.log", 600, marca)
    for patron, nombre in ((r"medios\.lista 12 medios \(1[01] con miniatura\)", "lista de 12 medios con miniaturas (videos sin miniatura)"),
                           (r"prueba medios texturas [4-9]", "las miniaturas llegan como texturas WebGL por jarvis-medio://"),
                           (r"visor imagen m-0c0a000000000001 1600x900", "ampliar: la captura original a 1600×900"),
                           (r"visor imagen m-0a0a000000000002 1280x800", "→ siguiente imagen ampliada"),
                           (r"medios filtro tipo=video .* → 1", "filtro por tipo: 1 video"),
                           (r"prueba video readyState=[1-4] error=no controles=true", "video con controles (metadatos leídos por Range)"),
                           (r"UI video loopback 20[06]", "video servido por el loopback del puente (WebKitGTK no lo lee de jarvis-medio://)"),
                           (r"medios filtro tipo=todo origen=todo fecha=ayer .* → 3", "filtro por fecha (ayer: 3)"),
                           (r"medios filtro tipo=todo origen=busqueda fecha=todo .* → 1", "filtro por origen"),
                           (r"visor m-0d0a000000000004 tipo=web url=no motivo=remota", "web: tarjeta, sin navegar"),
                           (r"medios filtro .*texto=sí → 1", "búsqueda"),
                           (r"medios\.obtener m-0a0a00000000000c url=false motivo=ruta sensible", "ruta en .ssh: el puente no la sirve"),
                           (r"medios\.mostrar 1/1 medios \(galeria\)", "«enséñame la captura de ayer» → medios.mostrar"),
                           (r"medios\.ocultar", "«cierra la galería» → medios.ocultar"),
                           (r"medios\.mostrar 1/1 medios \(uno\)", "«enséñame el video» → visor directo"),
                           (r"UI holo creada", "ventana holo creada en tiempo de ejecución"),
                           (r"holo abrir \(usuario\)", "botón «Pantalla»"),
                           (r"nodo info .*\"medios\"", "detalle de sesión con el bloque medios (v1.15)"),
                           (r"medios\.obtener m-0c0a000000000001 url=true", "la tira pide medios.obtener"),
                           (r"holo prueba texto:Levanto ok", "respuesta en streaming en la pantalla flotante"),
                           (r"holo prueba proceso ok", "proceso levantado (v1.14) en la pantalla flotante"),
                           (r"holo prueba medios:3 ok", "medios en la pantalla flotante"),
                           (r"holo accion confirmaciones", "atajo a las confirmaciones → app"),
                           (r"UI holo modo .*\"modo\":\"mini\"", "modo orbe"),
                           (r"holo atenuada=true", "atenuada a los 20 s"),
                           (r"holo atenuada=true", "v1.17: orbe atenuado SIN clic a través (sigue pulsable)"),
                           (r"UI holo clic_a_traves=false ok", "al despertar vuelve a recibir clics"),
                           (r"holo ocultar \(Esc o botón\)", "Esc la oculta"),
                           (r"holo abrir \(voz\)", "«ponte en pantalla» (holo.estado)"),
                           (r"holo ocultar \(voz\)", "«quita la pantalla»"),
                           (r"holo continua=true", "modo continuo (v1.15) recibido"),
                           (r"holo abrir \(auto\)", "aparece sola con manos libres + holo.auto")):
        comprobar(nombre, re.search(patron, txt))
    comprobar("sin errores JS (1)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt), "\n".join(l for l in txt.splitlines() if "Error" in l)[:600])
    comprobar("ninguna URL inventada servida (sin 404 del protocolo)", "UI jarvis-medio 404" not in txt)
    h = estado_holo.get("holo-boton")
    comprobar("jarvis-holo siempre encima + en todos los escritorios (extensión)", h and h[0] and h[1], str(h))
    h = estado_holo.get("holo-por-voz")
    comprobar("al volver a mostrarla sigue encima y en su sitio", h and h[0] and h[1], str(h))
    txt = pasada("sin-v116", PASOS_2, ("--medios-desconocido",), "app-v116-2.log", 120)
    comprobar("backend sin v1.16: aviso amable", "prueba medios aviso sin backend" in txt)
    comprobar("sin errores JS (2)", not re.search(r"TypeError|ReferenceError|SyntaxError", txt))


evaluar("Main.overview.hide(); Main.messageTray.getSources().forEach(s => s.destroy()); true")
run()
a_png()
for f in glob.glob(os.path.join(CAP, ".*.log")) + glob.glob(os.path.join(CAP, ".*.ppm")):
    shutil.move(f, os.path.join(W, os.path.basename(f).lstrip(".")))
ok = sum(1 for _, b in resultados if b)
log(f"RESUMEN {ok}/{len(resultados)} comprobaciones OK")
for n, b in resultados:
    if not b:
        log(f"  falló: {n}")
