#!/usr/bin/env python3
"""Guion de capturas v1.18 DENTRO del GNOME Shell headless anidado (lo lanza capturas-anidadas.sh con GUION=capturas_v118.py;
no usar en la sesión real). Capturas `PRE-NN-*.png` (snapshot de WebKit de la ventana) y `PRE-escritorio-*.png` (escritorio anidado).

Pasadas:
1. navegación (bus falso --con-navegacion): indicador «Aprendiendo de tu navegación · N hoy» en la cabecera → clic → sección con la lista
   (inicial del dominio en color, título, dominio, hora, resumen, temas), búsqueda «sqlite» (fragmento con la coincidencia), filtros por
   perfil y por día, tema como chip, cambio de modo de un perfil (Automático → Manual → Automático; el perfil sin conectar no se puede
   cambiar), «Olvidar» con confirmación, «Olvidar todo de este dominio» con confirmación, página nueva EN VIVO («comparte esta página» →
   navegacion.nueva sin resumen y luego con resumen), «Abrir» (se lo pide a Jarvis) y el nodo `pagina` en el núcleo (URL, temas, visitas).
2. análisis en segundo plano (sección F): «en segundo plano, haz un análisis completo de app.ejemplo.com» → panel Tareas con etapa, barra,
   páginas recorridas y módulo; Pausar / Reanudar; al terminar, «Ver el informe» abre el artefacto; el nodo `tarea` del núcleo también.
3. backend sin v1.18 (--sin-v118): sin indicador y sin errores.
Variables: SOCK, CAP, PRE, BIN, T, W (las exporta capturas-anidadas.sh).
"""
import glob, os, re, shutil, signal, subprocess, sys, time

T, CAP, PRE, BIN, SOCK = (os.environ[k] for k in ("T", "CAP", "PRE", "BIN", "SOCK"))
W = os.environ.get("W", CAP)
RUN = os.environ["XDG_RUNTIME_DIR"]
assert os.environ.get("WAYLAND_DISPLAY", "").startswith("jarvis-app-"), "solo dentro del shell anidado"
assert os.path.basename(SOCK) != "bus-v1.sock" and "japp-" in RUN, "solo con el runtime temporal"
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


def ventanas():
    """[(título, visible)] de las ventanas según mutter."""
    out = evaluar("JSON.stringify(global.get_window_actors().map(a => [a.meta_window.get_title(), a.visible]))")
    return re.findall(r'\["([^"]*)",(true|false)\]', out.replace(" ", "").replace("\\", ""))


def bus(*extra):
    if os.path.exists(SOCK):
        os.unlink(SOCK)
    p = subprocess.Popen([sys.executable, os.path.join(T, "bus_falso.py"), "--sock", SOCK, *extra], stderr=open(os.path.join(CAP, ".bus.log"), "a"))
    for _ in range(300):
        if os.path.exists(SOCK):
            break
        time.sleep(0.1)
    return p


def app(autotest, salida, extra_env=None):
    env = dict(os.environ, JARVIS_BUS_SOCK=SOCK, JARVIS_UI_DEBUG="1", JARVIS_UI_CAPTURA=os.path.join(CAP, f"{PRE}.ppm"), **(extra_env or {}))
    if autotest:
        env["JARVIS_UI_AUTOTEST"] = autotest
    env.pop("JARVIS_UI_SIM", None)
    f = open(os.path.join(CAP, "." + salida), "w")
    return subprocess.Popen(["taskset", "-c", "0,1", BIN], env=env, stderr=f, stdout=f), os.path.join(CAP, "." + salida)


def leer(ruta):
    return open(ruta, errors="replace").read() if os.path.exists(ruta) else ""


def a_png():
    try:
        from PIL import Image
    except ImportError:
        log("sin Pillow: las capturas quedan en PPM"); return
    for f in sorted(glob.glob(os.path.join(CAP, f"{PRE}-*.ppm"))):
        Image.open(f).save(f[:-4] + ".png", optimize=True)
        os.unlink(f)


def correr(nombre, p, ruta, seg, marcas=None, fin=True):
    """Sigue el registro de la app: hace las capturas del escritorio en cada «MARCA x» (y llama a marcas(x)). Devuelve el texto."""
    hechas, limite, ok = set(), time.monotonic() + seg, False
    while time.monotonic() < limite:
        txt = leer(ruta)
        for m in re.findall(r"MARCA ([\w-]+)", txt):
            if m not in hechas:
                hechas.add(m)
                time.sleep(0.6)
                pantalla(m)
                if marcas:
                    marcas(m)
        if fin and f"{PRE}-fin.ppm" in txt:
            ok = True
            break
        if p.poll() is not None:
            break
        time.sleep(0.3)
    if fin:
        comprobar(f"autotest {nombre} completo", ok)
    f = os.path.join(CAP, f"{PRE}-fin.ppm")
    if os.path.exists(f):
        os.replace(f, os.path.join(CAP, f".{PRE}-fin-{nombre}.ppm"))
    return leer(ruta)


def parar(*ps):
    for p in ps:
        if p and p.poll() is None:
            p.terminate()
    for p in ps:
        if p:
            try:
                p.wait(10)
            except subprocess.TimeoutExpired:
                p.kill()


def errores_js(txt):
    return "\n".join(l for l in txt.splitlines() if re.search(r"TypeError|ReferenceError|SyntaxError|JS error|promesa rechazada", l))[:800]


# =============================================== 1. navegación ===============================================
PASOS_1 = [
    "!esperar:2500",
    "!nav:indicador", "!esperar:300", "!captura:01-indicador-cabecera",
    "!nav:clic", "!nav:abierta", "!nav:nmin:9", "!esperar:500", "!captura:02-navegacion-lista", "!nav:fila:0", "!nav:info",
    # búsqueda (FTS): la coincidencia resaltada
    "!nav:buscar:sqlite", "!nav:n:2", "!nav:fila:0", "!esperar:300", "!captura:03-busqueda-sqlite", "!nav:vaciar", "!nav:nmin:9",
    # filtros por perfil y por día
    "!nav:perfil:Profile 2", "!nav:n:2", "!nav:info", "!esperar:300", "!captura:04-filtro-perfil", "!nav:perfil:todo", "!nav:nmin:9",
    "!nav:dia:semana", "!nav:nmin:7", "!nav:info", "!captura:05-filtro-dia", "!nav:dia:todo", "!nav:nmin:9",
    # tema como chip
    "!nav:tema:python", "!nav:n:2", "!nav:info", "!esperar:300", "!captura:06-tema-python", "!nav:tema:python", "!nav:nmin:9",
    # modo por perfil (el conectado cambia; el que no tiene la extensión, no)
    "!nav:modo:Default,manual", "!esperar:400", "!nav:info", "!captura:07-modo-manual", "!nav:modo:Default,automatico", "!esperar:400",
    # olvidar una página (con confirmación) y todo un dominio
    "!nav:olvidar:0", "!esperar:300", "!captura:08-olvidar-confirmacion", "!nav:no", "!nav:nmin:9",
    "!nav:olvidar:0", "!nav:si", "!nav:n:8", "!nav:info",
    "!nav:buscar:docs.python.org", "!nav:n:1", "!nav:olvidardom:0", "!esperar:300", "!captura:09-olvidar-dominio", "!nav:si", "!nav:vaciar", "!nav:n:7", "!nav:info",
    # página nueva en vivo (como Alt+J en la extensión): primero sin resumen, luego con resumen
    "Comparte esta página", "!nav:nueva", "!nav:fila:0", "!esperar:200", "!captura:10-pagina-nueva-en-vivo", "!libre", "!esperar:1800", "!nav:fila:0",
    "!nav:indicador", "!captura:11-resumen-en-vivo",
    # Abrir → se lo pide a Jarvis
    "!nav:abrir:0", "!libre", "!nav:cerrar",
    # el nodo `pagina` en el núcleo
    "!grafo", "!esperar:900", "!nodo:abrir:tipo=pagina", "!nodo:cargado", "!nodo:pagina", "!esperar:700", "!captura:12-nodo-pagina", "!nodo:esc",
    "!captura:fin",
]


def pasada_navegacion():
    b = bus("--con-navegacion")
    p, ruta = app("|".join(PASOS_1), "app-v118-1.log")
    txt = correr("navegacion", p, ruta, 420)
    parar(p, b)
    infos = re.findall(r"navegacion info filas=(\d+) temas=(\S*) perfiles=(\S*) msg=«([^»]*)»", txt)
    for patron, nombre in (
            (r"navegacion indicador «Aprendiendo de tu navegación · \d+ hoy» e=aprende", "indicador «Aprendiendo de tu navegación · N hoy»"),
            (r"(?m)navegacion abrir\s*$", "clic en el indicador → abre la sección"),
            (r"navegacion\.lista texto=- perfil=- dia=todo → 9/9", "lista: navegacion.lista → 9 páginas"),
            (r"navegacion fila ico=inicial:\w titulo=«[^»]+» dom=\S+ hora=\d\d:\d\d resumen=sí temas=\S+", "fila: inicial del dominio, título, dominio, hora, resumen y temas"),
            (r"navegacion\.lista texto=«sqlite» .*→ 2", "búsqueda «sqlite» → 2 páginas"),
            (r"navegacion fila .* marca=«[Ss][Qq][Ll]ite»", "búsqueda: coincidencia resaltada en el fragmento"),
            (r"navegacion\.lista texto=- perfil=Profile 2 dia=todo → 2", "filtro por perfil → navegacion.lista {perfil}"),
            (r"navegacion\.lista texto=- perfil=- dia=semana → [7-9]", "filtro por día (últimos 7 días) → navegacion.lista {desde}"),
            (r"navegacion tema python", "tema como chip filtrable"),
            (r"navegacion info filas=2 temas=\S*python\*", "tema «python» activo: 2 páginas"),
            (r"navegacion\.modo Default manual → ok", "modo del perfil: Automático → Manual (navegacion.modo)"),
            (r"perfiles=Default:manual,Profile 2:manual,Profile 3:-", "modos por perfil: el desconocido sin modo"),
            (r"navegacion confirmar pagina p-[0-9a-f]{16}", "Olvidar pide confirmación"),
            (r"navegacion\.olvidar pagina p-[0-9a-f]{16} → olvidadas=1", "Olvidar → navegacion.olvidar {pagina_id}"),
            (r"navegacion confirmar dominio docs\.python\.org", "Olvidar todo de este dominio pide confirmación"),
            (r"navegacion\.olvidar dominio docs\.python\.org → olvidadas=1", "Olvidar dominio → navegacion.olvidar {dominio}"),
            (r"navegacion\.olvidada \d+", "navegacion.olvidada llega y se aplica"),
            (r"navegacion\.nueva p-[0-9a-f]{16} nueva «Intersection Observer API - MDN» hoy=\d+", "página nueva en vivo (navegacion.nueva)"),
            (r"navegacion fila ico=inicial:D titulo=«Intersection Observer API - MDN» dom=developer\.mozilla\.org hora=\d\d:\d\d resumen=no temas=", "fila nueva arriba, aún sin resumen"),
            (r"navegacion\.nueva p-[0-9a-f]{16} actualizada", "el resumen llega en vivo (actualizada:true)"),
            (r"navegacion fila ico=inicial:D titulo=«Intersection Observer API - MDN» .* resumen=sí temas=javascript\|web\|rendimiento", "la fila se completa con resumen y temas"),
            (r"navegacion abrir p-[0-9a-f]{16} → «Abre https://developer\.mozilla\.org/es/docs/Web/API/IntersectionObserver»", "Abrir → se lo pide a Jarvis"),
            (r"nodo pagina url=https://\S+ resumen=sí temas=\S+ visitas=\d+ acciones=\S*abrir", "nodo pagina en el núcleo: URL, resumen, temas, visitas y Abrir")):
        comprobar(nombre, re.search(patron, txt))
    comprobar("tras olvidar quedan 7 páginas (9 − 1 − 1 de docs.python.org) + la nueva", any(f == "7" for f, *_ in infos), str(infos[-3:]))
    comprobar("sin errores JS (navegación)", not errores_js(txt), errores_js(txt))


# =============================================== 2. análisis en segundo plano ===============================================
PASOS_2 = [
    "!esperar:2500",
    "En segundo plano, haz un análisis completo de app.ejemplo.com", "!libre", "!tar:etapa:2", "!tar:burbuja", "!esperar:300", "!captura:20-analisis-burbuja",
    "!tar:panel", "!tar:avance", "!esperar:300", "!captura:21-analisis-etapas-panel",
    "!tar:pausar", "!tar:pausada:1", "!tar:avance", "!esperar:300", "!captura:22-analisis-pausado",
    "!tar:pausar", "!tar:pausada:0", "!tar:cerrarpanel",
    "!tar:fin:ok", "!tar:panel", "!esperar:400", "!captura:23-analisis-terminado", "!tar:informe", "!esperar:800", "!captura:24-informe-en-el-visor", "!art:cerrar",
    "!grafo", "!esperar:900", "!nodo:abrir:tipo=tarea", "!nodo:cargado", "!esperar:500", "!captura:25-nodo-tarea-informe", "!nodo:informe", "!esperar:800",
    "!captura:26-informe-desde-el-nucleo", "!art:cerrar", "!nodo:esc",
    "!captura:fin",
]


def pasada_analisis():
    b = bus("--escala-analisis", "0.7")
    p, ruta = app("|".join(PASOS_2), "app-v118-2.log")
    txt = correr("analisis", p, ruta, 300)
    parar(p, b)
    for patron, nombre in (
            (r"tarea\.inicio k-[0-9a-f]+ ", "el análisis es una tarea v1.12"),
            (r"tarea avance k-[0-9a-f]+ fase=«Etapa [2-4]/4 · [^»]+» extra=«\d+ % · Páginas \d+/12 · Módulo: \w+» barra=\d+ pausa=«Pausar»", "panel: etapa, barra, páginas/máximo y módulo"),
            (r"tarea\.pausar k-[0-9a-f]+ → ok=true estado=pausada", "Pausar → tarea.pausar"),
            (r"tarea avance k-[0-9a-f]+ fase=«En pausa · Etapa \d/4[^»]*» .* pausa=«Reanudar»", "en pausa: «En pausa» y botón Reanudar"),
            (r"tarea\.reanudar k-[0-9a-f]+ → ok=true estado=ejecutando", "Reanudar → tarea.reanudar"),
            (r"tarea\.fin k-[0-9a-f]+ ok .* informe=\S+", "tarea.fin con artefacto_id (el informe)"),
            (r"tarea informe k-[0-9a-f]+ → \S+ abierto", "«Ver el informe» desde Tareas abre el artefacto"),
            (r"tarea informe k-[0-9a-f]+ → (\S+) abierto[\s\S]*visor \S+", "el informe se ve en el visor de artefactos"),
            (r"nodo informe tarea:k-[0-9a-f]+ → \S+", "el nodo tarea del núcleo muestra el informe")):
        comprobar(nombre, re.search(patron, txt))
    comprobar("sin errores JS (análisis)", not errores_js(txt), errores_js(txt))


# =============================================== 3. backend sin v1.18 ===============================================
PASOS_3 = ["!esperar:2500", "!esperar:1500", "!nav:oculto", "!captura:30-sin-v118", "!captura:fin"]


def pasada_sin_v118():
    b = bus("--sin-v118")
    p, ruta = app("|".join(PASOS_3), "app-v118-3.log")
    txt = correr("sin-v118", p, ruta, 120)
    parar(p, b)
    comprobar("backend sin v1.18: navegacion.estado → desconocido", re.search(r"navegacion\.estado error desconocido", txt))
    comprobar("backend sin v1.18: sin indicador", not re.search(r"navegacion indicador", txt))
    comprobar("sin errores JS (sin v1.18)", not errores_js(txt), errores_js(txt))


evaluar("Main.overview.hide(); Main.messageTray.getSources().forEach(s => s.destroy()); true")
log("capturas v1.18 (navegación, análisis en segundo plano, backend anterior)")
for paso in (pasada_navegacion, pasada_analisis, pasada_sin_v118):
    try:
        paso()
    except Exception as e:   # una pasada rota no impide las demás
        comprobar(f"{paso.__name__} sin excepciones", False, repr(e))
a_png()
for f in glob.glob(os.path.join(CAP, ".*.log")) + glob.glob(os.path.join(CAP, ".*.ppm")):
    shutil.move(f, os.path.join(W, os.path.basename(f).lstrip(".")))
ok = sum(1 for _, b in resultados if b)
log(f"RESUMEN {ok}/{len(resultados)} comprobaciones OK")
for n, b in resultados:
    if not b:
        log(f"  falló: {n}")
