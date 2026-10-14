"""v1.19 del bus FALSO (diseño 2026-10-14-escucha-design.md §3, contrato app-v1 «Protocolo v1.19»): «Escucha lo que yo escucho».

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). NO toca nada real: ni el audio, ni Chrome, ni la red.
Los mensajes tienen la forma de los fixtures reales (`wt-escucha/jarvis/ipc/schema/fixtures/validos/*escucha*`, `*tarea*escucha*`).

· Suena «Not Afraid» de Eminem en Chrome (YouTube, perfil Default). Historial ligero de ejemplo con --con-escucha (5 pistas de hoy,
  ayer y la semana pasada); sin él, empieza vacío. --sin-v119: `escucha.*` no existe (backend anterior: el interruptor no aparece).
  --escucha-sin-monitor: encender la continua contesta apagada con `motivo:"no_disponible"` y el análisis, `no_disponible`.
· `escucha.estado {}` → EstadoEscucha. `escucha.continua {activa}` → EstadoEscucha + evento `escucha.estado`. Encendida, a los 1,2 s una
  tarjeta `cancion` y a los 3 s una `recomendacion` (hablada) — `--escala-escucha F` acelera o frena. Con una reunión en curso (`self.reu`)
  pasa a `pausada_reunion` y vuelve sola al terminar.
· `escucha.historial {texto?, desde?, hasta?, tipo?, limite}` → `{pistas, total}`; `escucha.abrir {pista_id}` → ok / no_disponible (sin
  URL) / error (desconocida); `escucha.olvidar` (exactamente uno de pista_id, todo, desde+hasta) → `{olvidadas}` + `escucha.olvidada`.
· `escucha.analizar {segundos?, pedido?}` → tarea v1.12 `tipo:"escucha"`, `via:"escucha_analizar"`, 4 etapas («Escuchando»,
  «Reconociendo», «Buscando en la web», «Preparando recomendaciones») y, al terminar, una tarjeta `recomendacion` y `tarea.fin`.
· Voz/texto: «escucha conmigo» / «deja de escuchar» (vía `escucha_continua`), «analiza lo que estoy escuchando» (vía `escucha_analizar`,
  la misma tarea), «¿qué suena?» / «¿escuchas lo que yo?» (vía `que_suena`).
"""
import asyncio, re, secrets, time

SONANDO = {"fuente": "chrome", "app": "Google Chrome", "reproductor": "chromium.instance44740", "estado": "reproduciendo",
           "titulo": "Not Afraid", "artista": "Eminem", "album": None, "duracion_s": 259.0, "posicion_s": 74.2,
           "url": "https://youtube.com/watch?v=j5-yKhDd64s",
           "pestana": {"id": 1834, "cliente_id": "chrome:Default", "perfil": "Default", "titulo": "Eminem - Not Afraid (Official Video) - YouTube"},
           "tipo": "musica", "clave": "3f9a1c2b7d4e5f60"}
PISTAS_EJEMPLO = [
    # (hace_s, titulo, artista, album, app, tipo, url, fuente, duracion, escuchado)
    (60, "Not Afraid", "Eminem", None, "Google Chrome", "musica", "https://youtube.com/watch?v=j5-yKhDd64s", "chrome", 259.0, None),
    (7200, "Arquitectura hexagonal en 20 minutos", None, None, "Google Chrome", "video", "https://youtube.com/watch?v=th4AgBcrEHA", "chrome", 1212.0, 1104.5),
    (86400 + 600, "Mockingbird", "Eminem", "Encore", "Spotify", "musica", "https://open.spotify.com/track/561jH07mF1jHuk7KlaeF0s", "mpris", 250.8, 250.8),
    (86400 + 900, "Lose Yourself", "Eminem", "8 Mile", "Spotify", "musica", None, "mpris", 326.0, 20.0),
    (86400 * 5, "Podcast de historia del Perú", None, None, "VLC", "voz", None, "pipewire", 3600.0, 1800.0),
]
ETAPAS = ["Escuchando", "Reconociendo", "Buscando en la web", "Preparando recomendaciones"]
CMDS = ("escucha.estado", "escucha.continua", "escucha.historial", "escucha.analizar", "escucha.abrir", "escucha.olvidar")


def hex_(n):
    return secrets.token_hex(n // 2 + 1)[:n]


class V119:
    """Estado y comandos v1.19 (mixin de Jarvis en bus_falso.py)."""

    def iniciar_v119(self, sin_v119=False, con_escucha=False, escucha_sin_monitor=False, escala_escucha=1.0):
        self.sin_v119, self.escucha_sin_monitor, self.escala_escucha = sin_v119, escucha_sin_monitor, escala_escucha
        self.esc_continua, self.esc_desde, self.esc_pausada, self.esc_motivo = False, None, False, None
        self.esc_pistas, self.esc_tareas = [], []
        self.esc_vigia = None
        if con_escucha and not sin_v119:
            self.sembrar_escucha()

    def sembrar_escucha(self):
        ahora = time.time()
        for hace, titulo, artista, album, app, tipo, url, fuente, dur, esc in PISTAS_EJEMPLO:
            ini = round(ahora - hace, 3)
            self.esc_pistas.append({"pista_id": f"s-{hex_(16)}", "titulo": titulo, "artista": artista, "album": album, "app": app, "tipo": tipo,
                                    "url": url, "fuente": fuente, "inicio_ts": ini, "fin_ts": None if esc is None else round(ini + esc, 3),
                                    "escuchado_s": esc, "duracion_s": dur})

    # ---------- estado ----------
    def estado_escucha(self):
        e = "apagada" if not self.esc_continua else ("pausada_reunion" if self.esc_pausada else "escuchando")
        h0 = time.mktime(time.localtime()[:3] + (0, 0, 0, 0, 0, -1))
        d = {"continua": self.esc_continua, "estado": e, "desde": self.esc_desde if self.esc_continua else None, "historial": True,
             "songrec": False, "sonando": dict(SONANDO), "pistas_hoy": sum(1 for p in self.esc_pistas if p["inicio_ts"] >= h0)}
        if not self.esc_continua and self.esc_motivo:
            d["motivo"], d["mensaje"] = self.esc_motivo
        return d

    def poner_escucha(self, activa):
        if activa and self.escucha_sin_monitor:
            self.esc_continua, self.esc_motivo = False, ("no_disponible", "No encuentro el monitor de audio (pw-record o la salida por defecto).")
        elif activa != self.esc_continua:
            self.esc_continua, self.esc_motivo, self.esc_pausada = activa, None, False
            self.esc_desde = round(time.time(), 3) if activa else None
            if self.esc_vigia and not self.esc_vigia.done():
                self.esc_vigia.cancel()
            self.esc_vigia = asyncio.ensure_future(self.vigilar_escucha()) if activa else None
        est = self.estado_escucha()
        self.pub("escucha.estado", est)
        self.log(f"escucha.continua {activa} → {est['estado']}{' (' + est['motivo'] + ')' if est.get('motivo') else ''}")
        return est

    async def vigilar_escucha(self):
        """Mientras la continua está encendida: tarjetas de ejemplo y pausa por reunión."""
        try:
            t0 = time.monotonic()
            hechas = set()
            while self.esc_continua:
                await asyncio.sleep(0.25)
                pausa = self.reu is not None
                if pausa != self.esc_pausada:
                    self.esc_pausada = pausa
                    self.pub("escucha.estado", self.estado_escucha())
                    self.log(f"escucha {'pausada (reunión)' if pausa else 'reanudada'}")
                if self.esc_pausada:
                    continue
                dt = (time.monotonic() - t0) / max(self.escala_escucha, 0.01)
                if dt >= 1.2 and "cancion" not in hechas:
                    hechas.add("cancion")
                    self.tarjeta("cancion", "Not Afraid — Eminem", "Suena en Chrome (YouTube, perfil Default). Es de «Recovery» (2010); "
                                 "la escuchaste 4 veces esta semana.", pista=self.pista_actual())
                if dt >= 3.0 and "reco" not in hechas:
                    hechas.add("reco")
                    self.tarjeta_recos(hablada=True)
        except asyncio.CancelledError:
            pass

    def pista_actual(self):
        p = next((x for x in self.esc_pistas if x["titulo"] == "Not Afraid" and x["fin_ts"] is None), None)
        if p is None:
            p = {"pista_id": f"s-{hex_(16)}", "titulo": "Not Afraid", "artista": "Eminem", "album": None, "app": "Google Chrome", "tipo": "musica",
                 "url": SONANDO["url"], "fuente": "chrome", "inicio_ts": round(time.time(), 3), "fin_ts": None, "escuchado_s": None, "duracion_s": 259.0}
            self.esc_pistas.insert(0, p)
            self.pub("escucha.sonando", {"pista": dict(p)})
        return p["pista_id"]

    def tarjeta(self, tipo, titulo, texto, pista=None, recos=None, fuentes=None, hablada=False):
        d = {"tarjeta_id": f"t-{hex_(10)}", "ts": round(time.time(), 3), "tipo": tipo, "titulo": titulo, "texto": texto, "pista_id": pista,
             "hablada": hablada}
        if recos is not None:
            d.update(escucha_id=f"e-{hex_(16)}", recomendaciones=recos, fuentes=fuentes or [])
        self.pub("escucha.tarjeta", d)
        self.log(f"escucha.tarjeta {d['tarjeta_id']} {tipo}{' hablada' if hablada else ''}")
        return d

    def tarjeta_recos(self, hablada=False):
        return self.tarjeta("recomendacion", "Si te gusta «Not Afraid»", "Temas con la misma energía, según lo que más escuchas (rap, sobre todo Eminem).",
                            pista=self.pista_actual(), hablada=hablada, fuentes=["https://es.wikipedia.org/wiki/Not_Afraid"],
                            recos=[{"titulo": "Eminem — Till I Collapse", "motivo": "Del mismo artista, con el mismo tono de superación.",
                                    "url": "https://youtube.com/results?search_query=eminem+till+i+collapse"},
                                   {"titulo": "Eminem ft. Rihanna — Love the Way You Lie", "motivo": "Del mismo álbum, «Recovery» (2010).",
                                    "url": "https://open.spotify.com/search/love%20the%20way%20you%20lie"},
                                   {"titulo": "Eminem — Lose Yourself", "motivo": "La que más repites después de esta.", "url": None}])

    # ---------- comandos ----------
    def cmd_v119(self, nombre, d):
        if nombre not in CMDS:
            return None   # escucha.ptt / escucha.oneshot siguen en bus_falso.py
        d = d if isinstance(d, dict) else {}
        if self.sin_v119:
            return False, ("desconocido", f"comando desconocido: {nombre}")
        if nombre == "escucha.estado":
            return True, self.estado_escucha()
        if nombre == "escucha.continua":
            if not isinstance(d.get("activa"), bool):
                return False, ("invalido", "activa debe ser bool")
            return True, self.poner_escucha(d["activa"])
        if nombre == "escucha.historial":
            return self.historial_escucha(d)
        if nombre == "escucha.analizar":
            seg, ped = d.get("segundos", 20), d.get("pedido")
            if not isinstance(seg, int) or isinstance(seg, bool) or not 5 <= seg <= 120 or (ped is not None and (not isinstance(ped, str) or len(ped) > 500)):
                return False, ("invalido", "segundos fuera de 5–120 o pedido inválido")
            if self.escucha_sin_monitor:
                return True, {"estado": "no_disponible", "mensaje": "No puedo escuchar: no encuentro el monitor de audio.", "motivo": "sin_monitor"}
            k = self.analizar_escucha(None, seg)
            return True, {"estado": "ok", "mensaje": f"Escucho {seg} segundos y te cuento.", "datos": {"tarea_id": k}}
        if nombre == "escucha.abrir":
            pid = d.get("pista_id")
            if not isinstance(pid, str) or not re.fullmatch(r"s-[0-9a-f]{16}", pid):
                return False, ("invalido", "pista_id mal formado")
            p = next((x for x in self.esc_pistas if x["pista_id"] == pid), None)
            if not p:
                return True, {"estado": "error", "mensaje": "No conozco esa pista."}
            if not p["url"]:
                return True, {"estado": "no_disponible", "mensaje": "No sé de dónde salió esa pista: no tengo su URL."}
            self.log(f"escucha.abrir {pid} ({p['app']})")
            return True, {"estado": "ok", "mensaje": f"Abrí «{p['titulo']}» en {p['app']}."}
        if nombre == "escucha.olvidar":
            claves = [k for k in ("pista_id", "todo", "desde", "hasta") if d.get(k) is not None]
            rango = set(claves) == {"desde", "hasta"}
            if not (claves in (["pista_id"], ["todo"]) or rango) or (claves == ["todo"] and d["todo"] is not True) \
                    or (rango and not d["desde"] <= d["hasta"]):
                return False, ("invalido", "exactamente uno de pista_id, todo:true o desde+hasta")
            antes = len(self.esc_pistas)
            if claves == ["pista_id"]:
                self.esc_pistas = [p for p in self.esc_pistas if p["pista_id"] != d["pista_id"]]
            elif claves == ["todo"]:
                self.esc_pistas = []
            else:
                self.esc_pistas = [p for p in self.esc_pistas if not d["desde"] <= p["inicio_ts"] <= d["hasta"]]
            n = antes - len(self.esc_pistas)
            self.pub("escucha.olvidada", {"olvidadas": n, **({"todo": True} if claves == ["todo"] else {})})
            self.log(f"escucha.olvidar {'/'.join(claves)} → {n}")
            return True, {"olvidadas": n}
        return None

    def historial_escucha(self, d):
        lim = d.get("limite", 50)
        if not isinstance(lim, int) or not 1 <= lim <= 200:
            return False, ("invalido", "limite fuera de 1..200")
        if d.get("tipo") is not None and d["tipo"] not in ("musica", "video", "voz", "llamada", "desconocido"):
            return False, ("invalido", "tipo desconocido")
        ps = sorted(self.esc_pistas, key=lambda x: -x["inicio_ts"])
        if isinstance(d.get("desde"), (int, float)):
            ps = [p for p in ps if p["inicio_ts"] >= d["desde"]]
        if isinstance(d.get("hasta"), (int, float)):
            ps = [p for p in ps if p["inicio_ts"] <= d["hasta"]]
        if d.get("tipo"):
            ps = [p for p in ps if p["tipo"] == d["tipo"]]
        texto = (d.get("texto") or "").strip().lower()
        if texto:
            ps = [p for p in ps if all(w in " ".join(filter(None, (p["titulo"], p["artista"], p["album"], p["app"]))).lower() for w in texto.split())]
        return True, {"pistas": [dict(p) for p in ps[:lim]], "total": len(ps)}

    # ---------- análisis a pedido (tarea tipo «escucha») ----------
    def analizar_escucha(self, tid, segundos):
        titulo = "Analizar lo que suena"
        t = self.crear_tarea(tid, titulo, None, extra={"tipo": "escucha", "via": "escucha_analizar"}, titulo=titulo,
                             correr=lambda t: self.correr_escucha(t, segundos))
        t["tipo"] = "escucha"
        self.esc_tareas.append(t["tarea_id"])
        return t["tarea_id"]

    async def correr_escucha(self, t, segundos):
        k = t["tarea_id"]
        dets = [f"Grabando {segundos} s del monitor", "Metadatos de Chrome: «Not Afraid» de Eminem", "Discografía y datos del tema",
                "Según tus gustos (rap, sobre todo Eminem)"]
        try:
            for i, (etapa, det) in enumerate(zip(ETAPAS, dets), 1):
                await asyncio.sleep(0.9 * self.escala_escucha)
                prog = {"etapa": etapa, "etapa_n": i, "etapas": 4, "progreso": round((i - 0.5) / 4, 3)}
                t.update(fase="etapa", detalle=det, herramienta=None)
                t["extra"].update(prog)
                self.pub("tarea.progreso", {"tarea_id": k, "fase": "etapa", "detalle": det, **prog})
            await asyncio.sleep(0.6 * self.escala_escucha)
            for c in ("etapa", "etapa_n", "etapas", "progreso"):
                t["extra"].pop(c, None)
            self.tarjeta_recos(hablada=False)
            self.terminar_tarea(t, "ok", "Es «Not Afraid» de Eminem («Recovery», 2010). Te dejé tres recomendaciones parecidas.")
        except asyncio.CancelledError:
            pass

    # ---------- router ----------
    def router_v119(self, tid, texto):
        if self.sin_v119:
            return None
        low = texto.strip().lower()
        if re.search(r"\b(escucha conmigo|escucha lo que suena)\b", low):
            return self.turno_continua(tid, True)
        # «deja de escuchar» también apaga manos libres (v1.15): aquí solo si la escucha continua está encendida
        if re.search(r"\b(deja de escuchar|para la escucha)\b", low) and self.esc_continua:
            return self.turno_continua(tid, False)
        if re.search(r"\banaliza lo que (estoy escuchando|suena)\b|de qu[eé] hablan en este (video|audio)", low):
            return self.turno_analizar(tid)
        if re.search(r"qu[eé] (canci[oó]n es esta|suena)|escuchas lo que yo", low):
            return self.responder(tid, ["Suena «Not Afraid» de Eminem en Chrome, en YouTube (perfil Default)."], via="que_suena")
        return None

    async def turno_continua(self, tid, activa):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "escucha_continua"})
            await asyncio.sleep(0.3)
            est = self.poner_escucha(activa)
            frase = (est.get("mensaje") or "No puedo escuchar ahora.") if activa and not est["continua"] else \
                "Listo, escucho contigo lo que suena." if activa else "Vale, dejo de escuchar lo que suena."
            await self.decir(tid, frase)
        except asyncio.CancelledError:
            pass

    async def turno_analizar(self, tid):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "escucha_analizar"})
            await asyncio.sleep(0.3)
            if self.escucha_sin_monitor:
                await self.decir(tid, "No puedo escuchar: no encuentro el monitor de audio.")
                return
            self.analizar_escucha(tid, 20)
            await self.decir(tid, "Escucho 20 segundos y te cuento.")
        except asyncio.CancelledError:
            pass


async def probar_v119(j, cmd, hasta, eventos):
    """Autoprueba de la v1.19 (la llama probar() de bus_falso.py)."""
    async def libre():
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")

    j.escala_escucha = 0.05
    e = (await cmd("escucha.estado"))["datos"]
    assert e["continua"] is False and e["estado"] == "apagada" and e["sonando"]["tipo"] == "musica" and e["desde"] is None, e
    # continua: resp + evento; tarjetas canción y recomendaciones; pausa y vuelta con una reunión
    assert (await cmd("escucha.continua", {"activa": "si"}))["datos"]["codigo"] == "invalido"
    r = (await cmd("escucha.continua", {"activa": True}))["datos"]
    assert r["continua"] is True and r["estado"] == "escuchando" and r["desde"], r
    assert (await hasta("escucha.estado"))["datos"]["estado"] == "escuchando"
    c = (await hasta("escucha.tarjeta", lambda d: d["tipo"] == "cancion"))["datos"]
    assert re.fullmatch(r"t-[0-9a-f]{10}", c["tarjeta_id"]) and re.fullmatch(r"s-[0-9a-f]{16}", c["pista_id"]) and c["hablada"] is False, c
    rc = (await hasta("escucha.tarjeta", lambda d: d["tipo"] == "recomendacion"))["datos"]
    assert len(rc["recomendaciones"]) == 3 and rc["hablada"] is True and rc["recomendaciones"][2]["url"] is None, rc
    rid = (await cmd("reunion.iniciar"))["datos"]["reunion_id"]
    assert (await hasta("escucha.estado", lambda d: d["estado"] == "pausada_reunion"))["datos"]["continua"] is True
    await cmd("reunion.terminar")
    await hasta("escucha.estado", lambda d: d["estado"] == "escuchando")
    assert rid
    r = (await cmd("escucha.continua", {"activa": False}))["datos"]
    assert r["continua"] is False and r["estado"] == "apagada" and "motivo" not in r, r
    # sin monitor: apagada con motivo y mensaje
    j.escucha_sin_monitor = True
    r = (await cmd("escucha.continua", {"activa": True}))["datos"]
    assert r["continua"] is False and r["motivo"] == "no_disponible" and r["mensaje"], r
    assert (await cmd("escucha.analizar", {}))["datos"]["estado"] == "no_disponible"
    j.escucha_sin_monitor = False
    # historial, abrir y olvidar
    j.sembrar_escucha()
    h = (await cmd("escucha.historial", {"limite": 200}))["datos"]
    assert h["total"] >= 5 and all(re.fullmatch(r"s-[0-9a-f]{16}", p["pista_id"]) for p in h["pistas"]), h
    assert (await cmd("escucha.historial", {"texto": "eminem", "tipo": "musica", "limite": 50}))["datos"]["total"] >= 3
    for mal in ({"limite": 0}, {"limite": 500}, {"tipo": "podcast"}):
        assert (await cmd("escucha.historial", mal))["datos"]["codigo"] == "invalido", mal
    con = next(p for p in h["pistas"] if p["url"]); sin = next(p for p in h["pistas"] if not p["url"])
    assert (await cmd("escucha.abrir", {"pista_id": con["pista_id"]}))["datos"]["estado"] == "ok"
    assert (await cmd("escucha.abrir", {"pista_id": sin["pista_id"]}))["datos"]["estado"] == "no_disponible"
    assert (await cmd("escucha.abrir", {"pista_id": "s-0000000000000000"}))["datos"]["estado"] == "error"
    assert (await cmd("escucha.abrir", {"pista_id": "../x"}))["datos"]["codigo"] == "invalido"
    for mal in ({}, {"todo": False}, {"pista_id": con["pista_id"], "todo": True}, {"desde": 1.0}, {"desde": 5.0, "hasta": 1.0}):
        assert (await cmd("escucha.olvidar", mal))["datos"]["codigo"] == "invalido", mal
    assert (await cmd("escucha.olvidar", {"pista_id": con["pista_id"]}))["datos"] == {"olvidadas": 1}
    assert (await hasta("escucha.olvidada"))["datos"] == {"olvidadas": 1}
    n = (await cmd("escucha.olvidar", {"todo": True}))["datos"]["olvidadas"]
    assert (await hasta("escucha.olvidada", lambda d: d.get("todo")))["datos"]["olvidadas"] == n
    # análisis a pedido: tarea tipo escucha con 4 etapas, tarjeta y fin
    assert (await cmd("escucha.analizar", {"segundos": 4}))["datos"]["codigo"] == "invalido"
    r = (await cmd("escucha.analizar", {"segundos": 20, "pedido": "¿de qué hablan?"}))["datos"]
    assert r["estado"] == "ok" and r["datos"]["tarea_id"].startswith("k-"), r
    k = r["datos"]["tarea_id"]
    ini = (await hasta("tarea.inicio", lambda d: d["tarea_id"] == k))["datos"]
    assert ini["tipo"] == "escucha" and ini["via"] == "escucha_analizar", ini
    p = (await hasta("tarea.progreso", lambda d: d["tarea_id"] == k and d.get("etapa_n") == 4))["datos"]
    assert p["etapa"] == "Preparando recomendaciones" and p["etapas"] == 4 and 0 <= p["progreso"] <= 1, p
    await hasta("escucha.tarjeta", lambda d: d["tipo"] == "recomendacion")
    assert (await hasta("tarea.fin", lambda d: d["tarea_id"] == k))["datos"]["resultado"] == "ok"
    # por voz/texto
    t = (await cmd("texto.enviar", {"texto": "Escucha conmigo"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "escucha_continua"
    await hasta("escucha.estado", lambda d: d["estado"] == "escuchando")
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    t = (await cmd("texto.enviar", {"texto": "Deja de escuchar"}))["datos"]["turno_id"]
    await hasta("escucha.estado", lambda d: d["estado"] == "apagada")
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    t = (await cmd("texto.enviar", {"texto": "Analiza lo que estoy escuchando"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "escucha_analizar"
    k = (await hasta("tarea.inicio", lambda d: d.get("tipo") == "escucha" and d.get("turno_id") == t))["datos"]["tarea_id"]
    await hasta("tarea.fin", lambda d: d["tarea_id"] == k)
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    t = (await cmd("texto.enviar", {"texto": "¿Escuchas lo que yo?"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "que_suena"
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    # escucha.ptt sigue siendo el PTT de siempre (no lo intercepta v1.19)
    assert j.cmd_v119("escucha.ptt", {}) is None and j.cmd_v119("escucha.oneshot", {}) is None
    print("bus_falso v1.19: autoprueba OK (estado, continua con tarjetas y pausa por reunión, sin monitor, historial, abrir, olvidar, "
          "análisis con 4 etapas y tarjeta, voz: escucha conmigo / deja de escuchar / analiza / qué suena)")
