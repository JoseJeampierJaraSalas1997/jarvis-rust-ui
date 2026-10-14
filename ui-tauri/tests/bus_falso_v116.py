"""v1.16 del bus FALSO (contrato app-v1 §v1.16): galería multimedia y pantalla flotante.

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). No toca nada real: las imágenes y el video son SINTÉTICOS y se
escriben en la carpeta de medios del entorno (`$JARVIS_MEDIOS_DIR` o `$XDG_DATA_HOME/jarvis/medios`; el guion de capturas la pone en su
directorio temporal) y en una «casa» falsa junto a ella. Se niega a escribir en el ~/.local/share/jarvis real.

· --con-medios: 12 medios (capturas de visión, imágenes de archivos, resultados web con miniatura, un video VP8 de 3 s hecho con
  GStreamer si está —videotestsrc—, un artefacto, una imagen de conversación y uno cuyo archivo está en una carpeta sensible), con fechas de
  hoy, ayer, la semana pasada y el mes pasado. Miniaturas 320 px en `miniaturas/<id>.webp` (con Pillow).
  `medios.lista {desde?, tipo?, sesion_id?, nodo_id?, texto?, limite}` → {medios} (más nuevo primero); `medios.obtener {medio_id}` →
  {medio, url_local: jarvis-medio://localhost/<id>, ruta_local, miniatura_url, mime} como jarvis/medios.py (web → url_local null;
  inexistente → `invalido`). Ids `m-<16 hex>`; miniatura = `jarvis-medio://localhost/<id>/miniatura` (videos: null, sin ffmpeg).
  --medios-desconocido: los comandos medios.* no existen (backend anterior a v1.16).
· Voz/router: «enséñame/muéstrame la captura|imagen|video|foto … (de ayer)» → turno vía `mostrar_medios` + `medios.mostrar {medio_ids,
  disposicion}` («la última captura» / «el video» → `uno`); «cierra la galería» → `medios.ocultar`; «ponte en pantalla» → `holo.estado
  {visible:true, modo:"completo"}`; «quita la pantalla» → `holo.estado {visible:false}` + `medios.ocultar`; «levanta el proyecto …» →
  `ejecutor.proceso` (corriendo, con URL) + `holo.estado {visible, contenido:{tipo:"proceso"}}`; «activa manos libres» / «desactiva manos libres» →
  `conversacion.continua.estado {activo}` (v1.15). `holo.mostrar` / `holo.ocultar` (cmd) → `holo.estado` (motivo app); `holo.estado`, `holo.auto.set {activo}`.
· --manos-libres: al conectar, `conversacion.continua.estado {activo:true}` (para que la pantalla flotante aparezca sola).
· --confirmacion-holo: además de levantar el proyecto, una `atencion.requerida` (tipo ejecutor) para el atajo de la pantalla flotante.
"""
import asyncio, os, shutil, struct, subprocess, time, zlib

TIPOS = ("imagen", "video", "captura", "web")
# (id, tipo, origen, título, días atrás, horas atrás, extra)
CATALOGO = [
    ("m-0c0a000000000001", "captura", "vision", "Pantalla: repositorio jarvis-personal en GitHub", 0, 1, {"sesion_id": "s-hoy"}),
    ("m-0a0a000000000002", "imagen", "archivo", "Plano del proyecto Los Olivos", 0, 3, {"nodo_id": "proyecto:los-olivos"}),
    ("m-0b0a000000000003", "video", "archivo", "Demo de la app Jarvis", 0, 5, {}),
    ("m-0d0a000000000004", "web", "busqueda", "Paneles solares en Lima — SolarSur", 1, 2, {"url": "https://solarsur.example.pe/paneles"}),
    ("m-0c0a000000000005", "captura", "vision", "Pantalla: Wikipedia, inteligencia artificial", 1, 6, {"sesion_id": "s-ayer"}),
    ("m-0a0a000000000006", "imagen", "conversacion", "Pizarra de la reunión de ventas", 1, 8, {"sesion_id": "s-ayer"}),
    ("m-0a0a000000000007", "imagen", "artefacto", "Diagrama del flujo de cobranzas", 3, 0, {}),
    ("m-0d0a000000000008", "web", "navegador", "Mapa de Chorrillos — malecón", 4, 0, {"url": "https://mapas.example.org/chorrillos"}),
    ("m-0a0a000000000009", "imagen", "archivo", "Logo Aybar (borrador)", 6, 0, {}),
    ("m-0c0a00000000000a", "captura", "vision", "Pantalla: hoja de cálculo de cartera", 12, 0, {}),
    ("m-0a0a00000000000b", "imagen", "archivo", "Foto del viaje a Paracas", 25, 0, {}),
    ("m-0a0a00000000000c", "imagen", "archivo", "Captura guardada en una carpeta protegida", 2, 0, {"sensible": True}),
]
PALETA = [(0, 180, 255), (0, 229, 176), (255, 120, 80), (170, 120, 255), (255, 200, 60), (80, 200, 255), (255, 90, 160),
          (120, 255, 140), (60, 140, 255), (255, 160, 40), (40, 220, 220), (200, 200, 200)]


def _png(ruta, w, h, pix):
    """PNG RGB sin dependencias. pix(x, y) → (r, g, b)."""
    filas = b"".join(b"\x00" + bytes(c for x in range(w) for c in pix(x, y)) for y in range(h))
    def trozo(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    with open(ruta, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + trozo(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + trozo(b"IDAT", zlib.compress(filas, 6)) + trozo(b"IEND", b""))


def imagen_sintetica(ruta, w, h, color, titulo, k):
    """Imagen de prueba con aire HUD: degradado, rejilla, círculos y el título (con Pillow) o un patrón (sin Pillow)."""
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError:
        r, g, b = color
        _png(ruta if ruta.endswith(".png") else ruta.rsplit(".", 1)[0] + ".png", w, h,
             lambda x, y: (int(r * (0.25 + 0.6 * x / w)), int(g * (0.25 + 0.6 * y / h)), int(b * 0.5 + 60 * ((x // 40 + y // 40) % 2))))
        return ruta if ruta.endswith(".png") else ruta.rsplit(".", 1)[0] + ".png"
    im = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(im)
    r, g, b = color
    for y in range(h):
        t = y / h
        d.line([(0, y), (w, y)], fill=(int(8 + r * 0.35 * (1 - t)), int(14 + g * 0.3 * (1 - t)), int(26 + b * 0.4 * (1 - t))))
    paso = max(24, w // 20)
    for x in range(0, w, paso):
        d.line([(x, 0), (x, h)], fill=(int(r * 0.25), int(g * 0.25), int(b * 0.25)))
    for y in range(0, h, paso):
        d.line([(0, y), (w, y)], fill=(int(r * 0.25), int(g * 0.25), int(b * 0.25)))
    cx, cy = int(w * (0.3 + 0.4 * ((k * 37) % 10) / 10)), int(h * 0.45)
    for i, rr in enumerate((h * 0.32, h * 0.22, h * 0.12)):
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=color, width=max(2, w // (220 + 60 * i)))
    d.rectangle([w * 0.06, h * 0.72, w * (0.3 + 0.08 * (k % 6)), h * 0.76], fill=color)
    try:
        f = ImageFont.truetype("DejaVuSans-Bold.ttf", max(14, w // 26))
    except OSError:
        f = ImageFont.load_default()
    d.text((w * 0.06, h * 0.8), titulo[:44], fill=(235, 250, 255), font=f)
    im.save(ruta, quality=88)
    return ruta


def video_sintetico(ruta):
    """3 s de VP8/WebM con GStreamer (videotestsrc). Devuelve la ruta o None si no hay gst-launch."""
    gst = shutil.which("gst-launch-1.0")
    if not gst:
        return None
    r = subprocess.run([gst, "-q", "videotestsrc", "num-buffers=75", "pattern=ball", "!", "video/x-raw,width=640,height=360,framerate=25/1", "!",
                        "vp8enc", "deadline=1", "!", "webmmux", "!", "filesink", f"location={ruta}"], capture_output=True, timeout=60)
    return ruta if r.returncode == 0 and os.path.getsize(ruta) > 1000 else None


def dir_medios():
    d = os.environ.get("JARVIS_MEDIOS_DIR") or os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"), "jarvis", "medios")
    real = os.path.realpath(os.path.expanduser("~/.local/share/jarvis"))
    if os.path.realpath(d).startswith(real + os.sep) or os.path.realpath(d) == real:
        raise SystemExit("bus_falso: me niego a escribir medios de prueba en el ~/.local/share/jarvis real (define XDG_DATA_HOME o JARVIS_MEDIOS_DIR)")
    return d


class V116:
    def iniciar_v116(self, con_medios=False, medios_desconocido=False, manos_libres=False, confirmacion_holo=False):
        self.medios, self.medios_desconocido = {}, medios_desconocido
        self.continua, self.confirmacion_holo = manos_libres, confirmacion_holo
        self.holo, self.holo_auto = {"visible": False, "modo": "completo"}, True
        self.n_proc = 0
        if con_medios:
            self.crear_medios()

    def crear_medios(self):
        base = dir_medios()
        casa = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(base))), "casa-falsa")   # $XDG_DATA_HOME/../casa-falsa
        for sub in ("miniaturas", "capturas"):
            os.makedirs(os.path.join(base, sub), mode=0o700, exist_ok=True)
        os.makedirs(os.path.join(casa, "Imágenes"), exist_ok=True)
        os.makedirs(os.path.join(casa, "Videos"), exist_ok=True)
        os.makedirs(os.path.join(casa, ".ssh"), mode=0o700, exist_ok=True)
        ahora = time.time()
        hoy0 = time.mktime(time.localtime(ahora)[:3] + (12, 0, 0, 0, 0, -1))   # hoy a mediodía (las «horas atrás» no cambian de día)
        try:
            from PIL import Image  # noqa: F401
            ext_mini = ".webp"
        except ImportError:
            ext_mini = ".png"
        t0 = time.monotonic()
        for k, (mid, tipo, origen, titulo, dias, horas, extra) in enumerate(CATALOGO):
            color = PALETA[k % len(PALETA)]
            ts = round(min(ahora - 60, hoy0 - dias * 86400 - horas * 3600) if dias == 0 else hoy0 - dias * 86400 - horas * 3600, 3)
            m = {"medio_id": mid, "tipo": tipo, "origen": origen, "titulo": titulo, "ts": ts}
            m.update({x: v for x, v in extra.items() if x in ("sesion_id", "nodo_id", "url")})
            mini = imagen_sintetica(os.path.join(base, "miniaturas", mid + ext_mini), 320, 200, color, titulo, k)
            # como el backend real: la miniatura viaja como URL del puente; el archivo está en miniaturas/<id>.webp (los videos: null)
            m["miniatura"] = None if tipo == "video" else f"jarvis-medio://localhost/{mid}/miniatura"
            if tipo == "video":
                os.unlink(mini)
            if tipo == "captura":
                m["ruta"] = imagen_sintetica(os.path.join(base, "capturas", mid + ".png"), 1600, 900, color, titulo, k)
            elif tipo == "imagen":
                carpeta = os.path.join(casa, ".ssh") if extra.get("sensible") else os.path.join(casa, "Imágenes")
                m["ruta"] = imagen_sintetica(os.path.join(carpeta, mid + ".jpg"), 1280, 800, color, titulo, k)
            elif tipo == "video":
                v = video_sintetico(os.path.join(casa, "Videos", mid + ".webm"))
                m["ruta"] = v or os.path.join(casa, "Videos", mid + ".webm")
            self.medios[mid] = m
        self.log(f"medios sintéticos: {len(self.medios)} en {base} ({time.monotonic() - t0:.1f} s)")

    # ---------- comandos ----------
    def cmd_v116(self, nombre, d):
        if nombre.startswith("medios."):
            if self.medios_desconocido:
                return False, ("desconocido", "comando no disponible")
            if nombre == "medios.lista":
                return self.lista(d)
            if nombre == "medios.obtener":
                m = self.medios.get(d.get("medio_id"))
                if not m:
                    return False, ("invalido", "medio desconocido")
                mid = m["medio_id"]
                mini = {"miniatura_url": m["miniatura"]}
                if m["tipo"] == "web" or not m.get("ruta"):
                    return True, dict({"medio": m, "url_local": None}, **mini)
                if not os.path.exists(m["ruta"]):
                    return False, ("invalido", "el archivo ya no existe")
                mime = {"png": "image/png", "jpg": "image/jpeg", "webm": "video/webm"}.get(m["ruta"].rsplit(".", 1)[-1], "application/octet-stream")
                return True, dict({"medio": m, "url_local": f"jarvis-medio://localhost/{mid}", "ruta_local": m["ruta"], "mime": mime}, **mini)
            return None
        if nombre in ("holo.mostrar", "holo.ocultar"):
            self.poner_holo(nombre == "holo.mostrar", (d.get("modo") if isinstance(d.get("modo"), str) else None), "app", d.get("contenido"))
            return True, self.estado_holo("app")
        if nombre == "holo.estado":
            return True, self.estado_holo()
        if nombre == "holo.auto.set":
            if not isinstance(d.get("activo"), bool):
                return False, ("invalido", "falta activo (bool)")
            self.holo_auto = d["activo"]
            return True, {"activo": self.holo_auto}
        return None

    def lista(self, d):
        v = sorted(self.medios.values(), key=lambda m: -m["ts"])
        if d.get("tipo"):
            if d["tipo"] not in TIPOS:
                return False, ("invalido", "tipo desconocido")
            v = [m for m in v if m["tipo"] == d["tipo"]]
        if d.get("desde") is not None:
            v = [m for m in v if m["ts"] >= float(d["desde"])]
        for k in ("sesion_id", "nodo_id"):
            if d.get(k):
                v = [m for m in v if m.get(k) == d[k]]
        if d.get("texto"):
            q = d["texto"].lower()
            v = [m for m in v if q in m["titulo"].lower()]
        lim = d.get("limite", 200)
        if not isinstance(lim, int) or not 1 <= lim <= 200:
            return False, ("invalido", "limite fuera de 1..200")
        return True, {"medios": v[:lim]}

    def estado_holo(self, motivo=None, contenido=None):
        e = dict(self.holo, auto=self.holo_auto)
        if motivo:
            e["motivo"] = motivo
        if contenido:
            e["contenido"] = contenido
        return e

    def poner_holo(self, visible, modo=None, motivo="voz", contenido=None):
        self.holo = {"visible": visible, "modo": modo or self.holo["modo"]}
        self.pub("holo.estado", self.estado_holo(motivo, contenido))

    def al_hola_v116(self, c):
        if self.continua:
            asyncio.get_running_loop().call_later(0.4, lambda: c.evento("conversacion.continua.estado", {"activo": True}))

    # ---------- router ----------
    def router_v116(self, tid, texto):
        low = texto.lower()
        if "manos libres" in low and any(k in low for k in ("activa", "enciende", "pon ")):
            return self.turno_simple(tid, ["Listo, te escucho siempre."], antes=lambda: self.poner_continua(True))
        if "manos libres" in low and any(k in low for k in ("desactiva", "apaga", "quita")):
            return self.turno_simple(tid, ["Hecho, vuelvo a esperar a que me llames."], antes=lambda: self.poner_continua(False))
        if "ponte en pantalla" in low or "pantalla flotante" in low:
            return self.turno_simple(tid, ["Aquí estoy."], antes=lambda: self.poner_holo(True, "completo"))
        if "quita la pantalla" in low:
            def quitar():
                self.pub("medios.ocultar", {"motivo": "voz"})
                self.poner_holo(False)
            return self.turno_simple(tid, ["Listo."], antes=quitar)
        if "cierra la galería" in low or "cierra la galeria" in low:
            return self.turno_simple(tid, ["Cerrada."], antes=lambda: self.pub("medios.ocultar", {"motivo": "voz"}))
        if "levanta el proyecto" in low:
            return self.levantar(tid, texto)
        if any(k in low for k in ("enséñame", "ensename", "muéstrame", "muestrame")) and any(k in low for k in ("captura", "imagen", "video", "foto", "medio")):
            return self.mostrar(tid, low)
        return None

    def poner_continua(self, activo):
        self.continua = activo
        self.pub("conversacion.continua.estado", {"activo": activo})

    async def turno_simple(self, tid, frases, antes=None, via="conversar"):
        if antes:
            antes()
        await self.responder(tid, frases, via=via)

    async def mostrar(self, tid, low):
        if self.medios_desconocido or not self.medios:
            return await self.responder(tid, ["Aún no tengo imágenes ni videos guardados."], via="conversar")
        v = sorted(self.medios.values(), key=lambda m: -m["ts"])
        if "video" in low:
            v = [m for m in v if m["tipo"] == "video"]
        elif "captura" in low:
            v = [m for m in v if m["tipo"] == "captura"]
        elif "imagen" in low or "foto" in low:
            v = [m for m in v if m["tipo"] == "imagen" and m["medio_id"] != "m-0a0a00000000000c"]
        if "ayer" in low:
            hoy0 = time.mktime(time.localtime()[:3] + (0, 0, 0, 0, 0, -1))
            v = [m for m in v if hoy0 - 86400 <= m["ts"] < hoy0]
        uno = any(k in low for k in ("la última", "la ultima", "el video", "el último", "el ultimo"))
        ids = [m["medio_id"] for m in v[:1 if uno else 8]]
        if not ids:
            return await self.responder(tid, ["No encontré nada así."], via="mostrar_medios")
        self.log(f"router {tid}: mostrar_medios {ids}")
        titulo = "de ayer" if "ayer" in low else None
        self.pub("medios.mostrar", dict({"medio_ids": ids, "disposicion": "uno" if uno else "galeria", "turno_id": tid}, **({"titulo": titulo} if titulo else {})))
        n = len(ids)
        await self.responder(tid, ["Aquí la tienes." if n == 1 else f"Te muestro {n}."], via="mostrar_medios")

    async def levantar(self, tid, texto):
        self.n_proc += 1
        pid = f"p-{self.n_proc:04d}"
        self.pub("ejecutor.proceso", {"proceso_id": pid, "nombre": "tienda-web (npm run dev)", "comando": "npm run dev", "carpeta": "~/proyectos/tienda-web",
                                      "estado": "corriendo", "url": "http://localhost:5173/"})
        self.poner_holo(True, None, "voz", {"tipo": "proceso"})
        if self.confirmacion_holo:
            self.pub("atencion.requerida", {"tipo": "ejecutor.solicitud", "ref_id": "e-0001", "titulo": "Jarvis quiere ejecutar: git push"})
        await self.responder(tid, ["Levanté tienda-web.", "Está en localhost cinco uno siete tres."], via="tarea_agente")


async def probar_v116(j, cmd, hasta, eventos):
    """Autoprueba de la v1.16 (la llama probar() de bus_falso.py)."""
    import tempfile
    tmp = tempfile.mkdtemp(prefix="jarvis-bf116-")
    os.environ["JARVIS_MEDIOS_DIR"] = os.path.join(tmp, "data", "jarvis", "medios")
    try:
        j.medios = {}
        j.crear_medios()
        l = (await cmd("medios.lista", {"limite": 200}))["datos"]["medios"]
        assert len(l) == len(CATALOGO) and l[0]["ts"] >= l[-1]["ts"], [m["medio_id"] for m in l]
        assert all(os.path.exists(os.path.join(os.environ["JARVIS_MEDIOS_DIR"], "miniaturas", m["medio_id"] + ".webp")) for m in l if m["miniatura"]), l
        assert {m["tipo"] for m in (await cmd("medios.lista", {"tipo": "captura"}))["datos"]["medios"]} == {"captura"}
        assert (await cmd("medios.lista", {"limite": 500}))["datos"]["codigo"] == "invalido"
        o = (await cmd("medios.obtener", {"medio_id": "m-0a0a000000000002"}))["datos"]
        assert o["url_local"] == "jarvis-medio://localhost/m-0a0a000000000002" and os.path.exists(o["ruta_local"]) and o["mime"] == "image/jpeg", o
        assert (await cmd("medios.obtener", {"medio_id": "m-0d0a000000000004"}))["datos"]["url_local"] is None
        assert (await cmd("medios.obtener", {"medio_id": "nada"}))["datos"]["codigo"] == "invalido"
        # voz: enséñame la captura de ayer → medios.mostrar con la de ayer
        t = (await cmd("texto.enviar", {"texto": "Enséñame la captura de ayer"}))["datos"]["turno_id"]
        ev = (await hasta("medios.mostrar"))["datos"]
        assert ev == {"medio_ids": ["m-0c0a000000000005"], "disposicion": "galeria", "turno_id": t, "titulo": "de ayer"}, ev
        await hasta("turno.fin", lambda d: d["turno_id"] == t)
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
        r = (await cmd("holo.mostrar", {}))["datos"]
        assert r == {"visible": True, "modo": "completo", "auto": True, "motivo": "app"}, r
        assert (await hasta("holo.estado"))["datos"]["visible"] is True
        assert (await cmd("holo.auto.set", {"activo": False}))["datos"] == {"activo": False}
        assert (await cmd("holo.estado"))["datos"]["auto"] is False
        j.medios_desconocido = True
        assert (await cmd("medios.lista", {}))["datos"]["codigo"] == "desconocido"
        j.medios_desconocido = False
        print("bus_falso v1.16: autoprueba OK (medios sintéticos: lista, filtros, obtener con url_local/ruta_local, «enséñame la captura de ayer» → "
              "medios.mostrar, holo.mostrar/estado/auto.set, backend anterior)")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
        os.environ.pop("JARVIS_MEDIOS_DIR", None)
