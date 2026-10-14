"""v1.18 del bus FALSO (contrato app-v1 §v1.18, «Protocolo v1.18»): Jarvis conoce lo que navegas + análisis en segundo plano.

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). NO toca nada real: ni Chrome, ni la red, ni la memoria de Jarvis.
Los mensajes tienen la forma de los fixtures reales (`wt-nav/jarvis/ipc/schema/fixtures/validos/*navegacion*`, `*tarea*analisis*`).

· Memoria de navegación de ejemplo: 9 páginas (`p-<16 hex>`) de 3 perfiles (Default «Jeampier» conectado en Automático, Profile 2
  «aybarsac.com» conectado en Manual, Profile 3 sin la extensión → modo `desconocido`), de hoy, ayer y la semana pasada, con temas
  (--con-navegacion; sin él, la memoria empieza vacía y el grafo de v1.2 no cambia). --sin-v118: `navegacion.*`, `tarea.pausar|reanudar`
  no existen (backend anterior).
· `navegacion.lista {texto?, desde?, hasta?, perfil?, dominio?, limite}` → `{paginas, total}`: sin texto, por `ultima_vez` descendente; con
  texto, las que lo contienen (título, resumen, temas o dominio) con `fragmento` y la coincidencia entre [ ]. `perfil` admite el dir o el nombre.
· `navegacion.olvidar {pagina_id | dominio | todo:true}` → `{olvidadas}` + evento `navegacion.olvidada` + `memoria.cambio` (fuera del grafo).
· `navegacion.estado` → perfiles, `paginas`, `hoy`, `pendientes_resumen`. `navegacion.modo {perfil, modo}` → `{estado:"ok"}` si el perfil está
  conectado; si no, `{estado:"no_disponible"}`.
· «comparte esta página» (como Alt+J en la extensión) → `navegacion.nueva {pagina sin resumen, actualizada:false}` y, 1,5 s después,
  `navegacion.nueva {pagina con resumen y temas, actualizada:true}`; la página y sus temas entran en el grafo (`memoria.cambio`).
· Grafo: nodos `pagina` (`nav:pagina:<id>`) y `tema` (`nav:tema:<tema>`), aristas yo → pagina (`navego`) y pagina → tema (`tema`).
  `memoria.nodo` de una página: forma de `resp.memoria.nodo.pagina.json` (bloques «Temas» y «Visitas», abrir = URL, narrar).
· «en segundo plano, haz un análisis completo de …» / «analiza a fondo …» → vía `analizar_segundo_plano` y una tarea v1.12 `tipo:"analisis"`:
  `tarea.progreso` con `fase:"etapa"`, `etapa`, `etapa_n`/`etapas` (4), `progreso` y «Página n/12: <módulo>»; `tarea.pausar|reanudar` →
  `fase:"pausada"|"reanudada"`; al terminar, un artefacto v1.9 (`artefacto.listo`) y `tarea.fin {artefacto_id, informe_ruta}`; un nodo `tarea`
  en el grafo cuyo `memoria.nodo` lleva `artefacto_id`. --escala-analisis F acelera o frena los pasos.
"""
import asyncio, re, time

MODULOS = ["Inicio", "Contratos", "Clientes", "Lotes", "Pagos", "Reportes", "Usuarios", "Configuración", "Ayuda", "Perfil", "Notificaciones", "Salir"]
PAGINAS_EJEMPLO = [
    # (hace_s, perfil, url, titulo, resumen, temas, visitas)
    (1200, "Default", "https://docs.python.org/3/library/sqlite3.html", "sqlite3 — DB-API 2.0 interface",
     "Documentación del módulo sqlite3 de Python: conexiones, cursores y transacciones.", ["python", "sqlite", "bases de datos"], 2),
    (2900, "Default", "https://www.sqlite.org/fts5.html", "SQLite FTS5 Extension",
     "Cómo funciona la búsqueda de texto completo FTS5: tablas virtuales, consultas MATCH y ranking bm25.", ["sqlite", "búsqueda", "bases de datos"], 1),
    (5400, "Profile 2", "https://intranet.aybarsac.com/contratos/reportes", "Reportes de contratos — Intranet Aybar",
     "Panel de reportes de contratos: firmados por mes, pendientes de pago y vencimientos de la semana.", ["contratos", "reportes", "aybar"], 4),
    (7300, "Default", "https://developer.chrome.com/docs/extensions/reference/api/storage", "chrome.storage | API — Chrome for Developers",
     "Referencia de chrome.storage: local, sync y session, cuotas y eventos onChanged.", ["chrome", "extensiones", "javascript"], 1),
    (86400 + 3600, "Default", "https://threejs.org/docs/#api/en/objects/Sprite", "Sprite – three.js docs",
     "Sprites de three.js: siempre miran a la cámara; material SpriteMaterial y escala en unidades de mundo.", ["three.js", "javascript", "3d"], 3),
    (86400 + 9000, "Profile 2", "https://www.sunat.gob.pe/orientacionaduanera/", "Orientación aduanera — SUNAT",
     None, [], 1),
    (86400 * 3, "Default", "https://tauri.app/develop/calling-rust/", "Calling Rust from the Frontend | Tauri",
     "Cómo invocar comandos de Rust desde la webview con invoke, argumentos, errores y estado compartido.", ["tauri", "rust", "javascript"], 2),
    (86400 * 4, "Profile 3", "https://es.wikipedia.org/wiki/Cusco", "Cusco — Wikipedia, la enciclopedia libre",
     "Historia y geografía de Cusco, capital histórica del Perú y antigua capital del Imperio inca.", ["perú", "historia"], 1),
    (86400 * 6, "Default", "https://docs.python.org/3/library/asyncio-task.html", "Coroutines and Tasks — Python 3 documentation",
     "Corrutinas y tareas de asyncio: create_task, gather, cancelación y timeouts.", ["python", "asyncio"], 5),
]
PERFILES = [
    {"perfil": "Default", "nombre": "Jeampier", "cliente_id": "chrome:Default", "conectado": True, "modo": "automatico", "pausa_hasta": None},
    {"perfil": "Profile 2", "nombre": "aybarsac.com", "cliente_id": "chrome:Profile 2", "conectado": True, "modo": "manual", "pausa_hasta": None},
    {"perfil": "Profile 3", "nombre": "Personal", "cliente_id": None, "conectado": False, "modo": "desconocido"},
]
NUEVA = ("Default", "https://developer.mozilla.org/es/docs/Web/API/IntersectionObserver", "Intersection Observer API - MDN",
         "La API Intersection Observer avisa cuando un elemento entra o sale del área visible, sin escuchar el scroll.", ["javascript", "web", "rendimiento"])


def id_pagina(i):
    return f"p-{0x0123456789abcdef + i:016x}"


class V118:
    """Estado y comandos v1.18 (mixin de Jarvis en bus_falso.py)."""

    def iniciar_v118(self, sin_v118=False, con_navegacion=False, escala_analisis=1.0):
        self.sin_v118, self.escala_analisis = sin_v118, escala_analisis
        self.nav_perfiles = [dict(p) for p in PERFILES]
        self.nav_paginas, self.n_nav = [], 0
        self.analisis = {}   # tarea_id → {"pausada": bool, "evento": asyncio.Event, "ultimo": {...}}
        if con_navegacion and not sin_v118:
            self.sembrar_nav()

    def sembrar_nav(self):
        ahora = time.time()
        for hace, perfil, url, titulo, resumen, temas, visitas in PAGINAS_EJEMPLO:
            self.nav_paginas.append(self.pagina(perfil, url, titulo, resumen, temas, ahora - hace, visitas))
        self.grafo_nav()

    # ---------- páginas ----------
    def pagina(self, perfil, url, titulo, resumen, temas, ts, visitas=1):
        self.n_nav += 1
        dom = re.sub(r"^www\.", "", url.split("/")[2])
        nombre = next((p["nombre"] for p in self.nav_perfiles if p["perfil"] == perfil), None)
        return {"pagina_id": id_pagina(self.n_nav), "url": url, "titulo": titulo, "dominio": dom, "perfil": perfil, "nombre_perfil": nombre,
                "primera_vez": round(ts - 86400 * (visitas - 1) * 0.3, 3), "ultima_vez": round(ts, 3), "visitas": visitas,
                "resumen": resumen, "temas": list(temas), "imagen": None, "idioma": "es" if ".pe" in dom or "aybar" in dom or "wikipedia" in dom else "en"}

    def publica(self, p):
        return {k: v for k, v in p.items()}

    def hoy0(self):
        t = time.localtime()
        return time.mktime((t.tm_year, t.tm_mon, t.tm_mday, 0, 0, 0, 0, 0, -1))

    # ---------- grafo ----------
    def grafo_nav(self):
        """Quita los nodos de navegación del grafo y vuelve a ponerlos (las 40 páginas más recientes y sus temas)."""
        self.nodos[:] = [n for n in self.nodos if not n["id"].startswith("nav:")]
        self.aristas[:] = [a for a in self.aristas if not (a["de"].startswith("nav:") or a["a"].startswith("nav:"))]
        temas = {}
        for p in sorted(self.nav_paginas, key=lambda x: -x["ultima_vez"])[:40]:
            nid = f"nav:pagina:{p['pagina_id']}"
            self.nodos.append({"id": nid, "tipo": "pagina", "etiqueta": p["titulo"][:60], "detalle": p["resumen"] or p["dominio"]})
            self.aristas.append({"de": "yo", "a": nid, "tipo": "navego"})
            for t in p["temas"]:
                tid = f"nav:tema:{t}"
                if tid not in temas:
                    temas[tid] = t
                    self.nodos.append({"id": tid, "tipo": "tema", "etiqueta": t})
                self.aristas.append({"de": nid, "a": tid, "tipo": "tema"})

    def detalle_nav(self, nid):
        if nid.startswith("nav:pagina:"):
            p = next((x for x in self.nav_paginas if x["pagina_id"] == nid.split(":", 2)[2]), None)
            if not p:
                return None
            vis = [time.strftime("%d/%m %H:%M", time.localtime(p["ultima_vez"] - 3600 * 5 * i)) for i in range(p["visitas"])][::-1]
            return {"id": nid, "tipo": "pagina", "titulo": p["titulo"], "subtitulo": f"{p['dominio']} · {p['visitas']} visita{'s' if p['visitas'] != 1 else ''}",
                    "resumen": p["resumen"], "bloques": [{"tipo": "lista", "titulo": "Temas", "items": p["temas"]},
                                                         {"tipo": "lista", "titulo": "Visitas", "items": vis}],
                    "relacionados": [{"id": f"nav:tema:{t}", "tipo": "tema", "etiqueta": t} for t in p["temas"]],
                    "acciones": [{"tipo": "abrir", "etiqueta": "Abrir", "ruta": p["url"]}, {"tipo": "narrar"}]}
        if nid.startswith("nav:tema:"):
            t = nid.split(":", 2)[2]
            ps = [p for p in self.nav_paginas if t in p["temas"]]
            if not ps:
                return None
            return {"id": nid, "tipo": "tema", "titulo": t, "subtitulo": f"Tema de navegación · {len(ps)} página{'s' if len(ps) != 1 else ''}",
                    "bloques": [{"tipo": "lista", "titulo": "Páginas", "items": [f"{p['titulo']} — {p['dominio']}" for p in ps]}],
                    "relacionados": [{"id": f"nav:pagina:{p['pagina_id']}", "tipo": "pagina", "etiqueta": p["titulo"][:60]} for p in ps],
                    "acciones": [{"tipo": "narrar"}, {"tipo": "preguntar"}]}
        a = next((x for x in self.tareas_fin if f"tarea:{x['tarea_id']}" == nid and x.get("artefacto_id")), None)
        if a:   # el nodo de un análisis terminado: su informe
            return {"id": nid, "tipo": "tarea", "titulo": a["titulo"], "subtitulo": "Análisis en segundo plano · ok",
                    "resumen": a["resumen"], "artefacto_id": a["artefacto_id"],
                    "bloques": [{"tipo": "texto", "titulo": "Informe", "texto": "Resumen ejecutivo, mapa de módulos, funcionalidades por módulo, flujos y observaciones."}],
                    "relacionados": [], "acciones": [{"tipo": "narrar"}, {"tipo": "preguntar"}]}
        return None

    # ---------- comandos ----------
    def cmd_v118(self, nombre, d):
        d = d if isinstance(d, dict) else {}
        if nombre == "memoria.nodo" and isinstance(d.get("id"), str) and not self.sin_v118:
            det = self.detalle_nav(d["id"])
            if det is not None:
                self.log(f"memoria.nodo {d['id']} → {det['tipo']} (v1.18)")
                return True, det
            return None
        if not (nombre.startswith("navegacion.") or nombre in ("tarea.pausar", "tarea.reanudar")):
            return None
        if self.sin_v118:
            return False, ("desconocido", f"comando desconocido: {nombre}")
        if nombre == "navegacion.estado":
            return True, self.estado_nav()
        if nombre == "navegacion.lista":
            return self.lista_nav(d)
        if nombre == "navegacion.olvidar":
            claves = [k for k in ("pagina_id", "dominio", "todo") if d.get(k) is not None]
            if len(claves) != 1 or (claves == ["todo"] and d["todo"] is not True):
                return False, ("invalido", "exactamente uno de pagina_id, dominio o todo:true")
            k = claves[0]
            antes = len(self.nav_paginas)
            fuera = [p for p in self.nav_paginas if k == "todo" or (k == "pagina_id" and p["pagina_id"] == d[k])
                     or (k == "dominio" and p["dominio"] == re.sub(r"^www\.", "", str(d[k]).lower()))]
            self.nav_paginas = [p for p in self.nav_paginas if p not in fuera]
            n = antes - len(self.nav_paginas)
            ev = {"olvidadas": n, **({"todo": True} if k == "todo" else {"dominio": d[k]} if k == "dominio" else {"pagina_ids": [p["pagina_id"] for p in fuera]})}
            self.pub("navegacion.olvidada", ev)
            self.grafo_nav()
            self.pub("memoria.cambio", {"motivo": "navegacion"})
            self.log(f"navegacion.olvidar {k}={d[k]} → {n}")
            return True, {"olvidadas": n}
        if nombre == "navegacion.modo":
            p = next((x for x in self.nav_perfiles if x["perfil"] == d.get("perfil")), None)
            if not p or d.get("modo") not in ("automatico", "manual", "apagado"):
                return False, ("invalido", "perfil o modo inválido")
            if not p["conectado"]:
                return True, {"estado": "no_disponible", "mensaje": "Chrome con ese perfil no está abierto"}
            p["modo"] = d["modo"]
            self.log(f"navegacion.modo {p['perfil']} → {d['modo']}")
            return True, {"estado": "ok"}
        if nombre in ("tarea.pausar", "tarea.reanudar"):
            k = d.get("tarea_id")
            a = self.analisis.get(k)
            t = self.tareas.get(k) if isinstance(k, str) else None
            if not a or not t:
                return True, {"ok": False, "tarea_id": k, "estado": t["estado"] if t else "desconocida"}
            pausar = nombre == "tarea.pausar"
            if a["pausada"] != pausar:
                a["pausada"] = pausar
                (a["evento"].clear if pausar else a["evento"].set)()
                self.pub("tarea.progreso", {"tarea_id": k, "fase": "pausada" if pausar else "reanudada", **a["ultimo"]})
                self.log(f"{nombre} {k}")
            return True, {"ok": True, "tarea_id": k, "estado": "pausada" if pausar else "ejecutando"}
        return False, ("desconocido", f"comando desconocido: {nombre}")

    def estado_nav(self):
        h0 = self.hoy0()
        perfiles = [dict(p, paginas=sum(1 for x in self.nav_paginas if x["perfil"] == p["perfil"])) for p in self.nav_perfiles]
        return {"perfiles": perfiles, "paginas": len(self.nav_paginas), "hoy": sum(1 for x in self.nav_paginas if x["ultima_vez"] >= h0),
                "pendientes_resumen": sum(1 for x in self.nav_paginas if not x["resumen"])}

    def lista_nav(self, d):
        lim = d.get("limite", 50)
        if not isinstance(lim, int) or not 1 <= lim <= 200:
            return False, ("invalido", "limite fuera de 1..200")
        ps = sorted(self.nav_paginas, key=lambda x: -x["ultima_vez"])
        if isinstance(d.get("desde"), (int, float)):
            ps = [p for p in ps if p["ultima_vez"] >= d["desde"]]
        if isinstance(d.get("hasta"), (int, float)):
            ps = [p for p in ps if p["ultima_vez"] < d["hasta"]]
        if isinstance(d.get("perfil"), str):
            q = d["perfil"].lower()
            ps = [p for p in ps if p["perfil"].lower() == q or (p["nombre_perfil"] or "").lower() == q]
        if isinstance(d.get("dominio"), str):
            ps = [p for p in ps if p["dominio"] == d["dominio"]]
        texto = (d.get("texto") or "").strip()
        out = []
        if texto:
            pals = [w for w in re.split(r"\s+", texto.lower()) if w]
            for p in ps:
                campos = " ".join([p["titulo"], p["resumen"] or "", " ".join(p["temas"]), p["dominio"]])
                if not all(w in campos.lower() for w in pals):
                    continue
                fuente = next((x for x in (p["resumen"] or "", p["titulo"], ", ".join(p["temas"]), p["dominio"]) if pals[0] in x.lower()), p["titulo"])
                i = fuente.lower().find(pals[0])
                if i < 0:
                    frag = fuente[:120]
                else:
                    a, b = max(0, i - 40), min(len(fuente), i + len(pals[0]) + 60)
                    frag = ("…" if a else "") + fuente[a:i] + "[" + fuente[i:i + len(pals[0])] + "]" + fuente[i + len(pals[0]):b] + ("…" if b < len(fuente) else "")
                out.append(dict(p, fragmento=frag))
        else:
            out = [dict(p) for p in ps]
        self.log(f"navegacion.lista texto={texto or '-'} perfil={d.get('perfil', '-')} desde={d.get('desde', '-')} → {len(out)}")
        return True, {"paginas": out[:lim], "total": len(out)}

    # ---------- router ----------
    def router_v118(self, tid, texto):
        if self.sin_v118:
            return None
        low = texto.strip().lower()
        if re.search(r"\bcomparte esta p[aá]gina\b", low):
            return self.turno_compartir(tid)
        m = re.search(r"(?:an[aá]lisis completo de|analiza a fondo|investiga todo sobre)\s+(.+?)[.!]?$", texto.strip(), re.I)
        if m:
            return self.turno_analisis(tid, m.group(1).strip())
        return None

    async def turno_compartir(self, tid):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "conversar"})
            await asyncio.sleep(0.3)
            perfil, url, titulo, resumen, temas = NUEVA
            p = next((x for x in self.nav_paginas if x["url"] == url), None)
            nueva = p is None
            if nueva:
                p = self.pagina(perfil, url, titulo, None, [], time.time())
                self.nav_paginas.append(p)
            else:
                p.update(ultima_vez=round(time.time(), 3), visitas=p["visitas"] + 1)
            self.pub("navegacion.nueva", {"pagina": self.publica(p), "actualizada": False})
            self.log(f"navegacion.nueva {p['pagina_id']} (sin resumen)")
            asyncio.ensure_future(self.resumir(p, resumen, temas))
            await self.decir(tid, "Listo, ya conozco esta página. En un momento tengo su resumen.")
        except asyncio.CancelledError:
            pass

    async def resumir(self, p, resumen, temas):
        await asyncio.sleep(1.5)
        p.update(resumen=resumen, temas=list(temas))
        self.pub("navegacion.nueva", {"pagina": self.publica(p), "actualizada": True})
        self.grafo_nav()
        self.pub("memoria.cambio", {"motivo": "navegacion"})
        self.log(f"navegacion.nueva {p['pagina_id']} actualizada (resumen y temas)")

    # ---------- análisis en segundo plano ----------
    async def turno_analisis(self, tid, objetivo):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "analizar_segundo_plano"})
            await asyncio.sleep(0.3)
            dom = re.sub(r"^https?://", "", objetivo).split("/")[0] if "." in objetivo else objetivo
            titulo = f"Analizar: {dom}"[:120]
            # el guion de v1.12 no sirve: el análisis lleva sus etapas (y se puede pausar); corre cuando le toque en la cola
            ev = asyncio.Event(); ev.set()
            t = self.crear_tarea(tid, titulo, None, extra={"tipo": "analisis", "via": "analizar_segundo_plano"}, titulo=titulo,
                                 correr=lambda t: self.correr_analisis(t, dom), antes=lambda k: self.analisis.__setitem__(k, {"pausada": False, "evento": ev, "ultimo": {}}))
            t["tipo"] = "analisis"
            await self.decir(tid, f"Hago el análisis de {dom} en segundo plano y te aviso cuando termine.")
        except asyncio.CancelledError:
            pass

    async def correr_analisis(self, t, dom):
        k, a = t["tarea_id"], self.analisis[t["tarea_id"]]
        await asyncio.sleep(0)
        pasos = [(1, "Abriendo la plataforma", 0.04, f"Abrí {dom} en una pestaña de fondo (grupo «Jarvis»)")]
        for i, mod in enumerate(MODULOS, 1):
            pasos.append((2, "Recorriendo páginas", round(0.05 + 0.55 * i / len(MODULOS), 3), f"Página {i}/{len(MODULOS)}: {mod}"))
        pasos += [(3, "Analizando funcionalidades", 0.75, "6 módulos, 31 funcionalidades"), (4, "Redactando el informe", 0.92, "Resumen ejecutivo y capturas")]
        try:
            for n, etapa, prog, det in pasos:
                await asyncio.sleep(1.2 * self.escala_analisis)
                await a["evento"].wait()
                a["ultimo"] = {"etapa": etapa, "etapa_n": n, "etapas": 4, "progreso": prog}
                t.update(fase="etapa", detalle=det, herramienta=None)
                t["extra"].update(a["ultimo"])
                self.pub("tarea.progreso", {"tarea_id": k, "fase": "etapa", "detalle": det, **a["ultimo"]})
            await asyncio.sleep(0.8 * self.escala_analisis)
            await a["evento"].wait()
            html = (f"<!doctype html><meta charset=utf-8><title>Análisis de {dom}</title><body style='font-family:system-ui;padding:28px;max-width:760px'>"
                    f"<h1>Análisis de {dom}</h1><h2>Resumen ejecutivo</h2><p>Plataforma de gestión de contratos con 6 módulos y 31 funcionalidades.</p>"
                    "<h2>Mapa de módulos</h2><ul>" + "".join(f"<li>{m}</li>" for m in MODULOS[:6]) + "</ul>"
                    "<h2>Observaciones</h2><p>El botón «Crear contrato» abre un formulario (no se pulsó: análisis de solo lectura).</p></body>")
            art = self.registrar_artefacto(f"Análisis de {dom}", "documento", "html", "jarvis", html)
            self.pub("artefacto.listo", dict(art))
            for c in ("etapa", "etapa_n", "etapas", "progreso"):
                t["extra"].pop(c, None)
            t["extra"].update(artefacto_id=art["artefacto_id"], informe_ruta=art["ruta"])
            self.terminar_tarea(t, "ok", f"Terminé el análisis de {dom}: 6 módulos, 31 funcionalidades.")
            # el grafo: un nodo tarea con su informe
            self.nodos.append({"id": f"tarea:{k}", "tipo": "tarea", "etiqueta": t["titulo"][:60], "detalle": "Análisis en segundo plano"})
            self.aristas.append({"de": "yo", "a": f"tarea:{k}", "tipo": "analizo"})
            self.pub("memoria.cambio", {"motivo": "analisis"})
            self.log(f"análisis {k} terminado → {art['artefacto_id']}")
        except asyncio.CancelledError:
            pass
        finally:
            self.analisis.pop(k, None)


async def probar_v118(j, cmd, hasta, eventos):
    """Autoprueba de la v1.18 (la llama probar() de bus_falso.py)."""
    async def libre():
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")

    e = (await cmd("navegacion.estado"))["datos"]
    assert e["paginas"] == 0 and e["hoy"] == 0, e
    j.sembrar_nav()
    e = (await cmd("navegacion.estado"))["datos"]
    assert e["paginas"] == 9 and e["hoy"] >= 1 and [p["modo"] for p in e["perfiles"]] == ["automatico", "manual", "desconocido"], e
    r = (await cmd("navegacion.lista", {"limite": 200}))["datos"]
    assert r["total"] == 9 and r["paginas"][0]["ultima_vez"] >= r["paginas"][-1]["ultima_vez"], r
    assert all(re.fullmatch(r"p-[0-9a-f]{16}", p["pagina_id"]) and "texto" not in p for p in r["paginas"])
    r = (await cmd("navegacion.lista", {"texto": "sqlite", "limite": 20}))["datos"]
    assert r["total"] == 2 and all("[" in p["fragmento"] for p in r["paginas"]), r
    r = (await cmd("navegacion.lista", {"perfil": "aybarsac.com", "limite": 20}))["datos"]
    assert {p["perfil"] for p in r["paginas"]} == {"Profile 2"}, r
    assert (await cmd("navegacion.lista", {"limite": 5000}))["datos"]["codigo"] == "invalido"
    # modo: conectado → ok; sin conectar → no_disponible
    assert (await cmd("navegacion.modo", {"perfil": "Default", "modo": "manual"}))["datos"] == {"estado": "ok"}
    assert (await cmd("navegacion.modo", {"perfil": "Profile 3", "modo": "manual"}))["datos"]["estado"] == "no_disponible"
    await cmd("navegacion.modo", {"perfil": "Default", "modo": "automatico"})
    # olvidar: una página, un dominio; dos objetivos → invalido
    g = (await cmd("memoria.grafo"))["datos"]
    assert any(n["tipo"] == "pagina" for n in g["nodos"]) and any(n["id"].startswith("nav:tema:") for n in g["nodos"])
    pid = next(n["id"] for n in g["nodos"] if n["tipo"] == "pagina")
    det = (await cmd("memoria.nodo", {"id": pid}))["datos"]
    assert det["tipo"] == "pagina" and [b["titulo"] for b in det["bloques"]] == ["Temas", "Visitas"] and det["acciones"][0]["ruta"].startswith("https://"), det
    assert (await cmd("navegacion.olvidar", {"pagina_id": pid.split(":")[2], "dominio": "x.com"}))["datos"]["codigo"] == "invalido"
    assert (await cmd("navegacion.olvidar", {"pagina_id": pid.split(":")[2]}))["datos"] == {"olvidadas": 1}
    assert (await hasta("navegacion.olvidada"))["datos"]["pagina_ids"] == [pid.split(":")[2]]
    assert (await cmd("navegacion.olvidar", {"dominio": "docs.python.org"}))["datos"]["olvidadas"] >= 1
    # una página nueva en vivo (sin resumen y luego con resumen)
    t = (await cmd("texto.enviar", {"texto": "Comparte esta página"}))["datos"]["turno_id"]
    n1 = (await hasta("navegacion.nueva", lambda d: not d["actualizada"]))["datos"]
    assert n1["pagina"]["resumen"] is None and n1["pagina"]["temas"] == []
    n2 = (await hasta("navegacion.nueva", lambda d: d["actualizada"]))["datos"]
    assert n2["pagina"]["pagina_id"] == n1["pagina"]["pagina_id"] and n2["pagina"]["resumen"] and n2["pagina"]["temas"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    # análisis en segundo plano: etapas, pausa, reanudar, informe
    j.escala_analisis = 0.05
    t = (await cmd("texto.enviar", {"texto": "En segundo plano, haz un análisis completo de app.ejemplo.com"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "analizar_segundo_plano"
    ini = (await hasta("tarea.inicio", lambda d: d.get("tipo") == "analisis"))["datos"]
    assert ini["via"] == "analizar_segundo_plano" and ini["titulo"] == "Analizar: app.ejemplo.com", ini
    k = ini["tarea_id"]
    p = (await hasta("tarea.progreso", lambda d: d["tarea_id"] == k and d.get("etapa_n") == 2))["datos"]
    assert p["fase"] == "etapa" and p["etapas"] == 4 and re.match(r"Página \d+/12: ", p["detalle"]), p
    assert (await cmd("tarea.pausar", {"tarea_id": k}))["datos"] == {"ok": True, "tarea_id": k, "estado": "pausada"}
    await hasta("tarea.progreso", lambda d: d["tarea_id"] == k and d["fase"] == "pausada")
    assert (await cmd("tarea.reanudar", {"tarea_id": k}))["datos"]["estado"] == "ejecutando"
    await hasta("tarea.progreso", lambda d: d["tarea_id"] == k and d["fase"] == "reanudada")
    f = (await hasta("tarea.fin", lambda d: d["tarea_id"] == k))["datos"]
    assert f["resultado"] == "ok" and f["artefacto_id"] and f["informe_ruta"], f
    assert any(a["artefacto_id"] == f["artefacto_id"] for a in (await cmd("artefacto.listar"))["datos"]["artefactos"])
    det = (await cmd("memoria.nodo", {"id": f"tarea:{k}"}))["datos"]
    assert det["artefacto_id"] == f["artefacto_id"], det
    rec = (await cmd("tarea.listar"))["datos"]["recientes"]
    assert rec[0]["artefacto_id"] == f["artefacto_id"], rec[0]
    assert (await cmd("tarea.pausar", {"tarea_id": k}))["datos"]["ok"] is False
    await hasta("turno.fin", lambda d: d["turno_id"] == t)
    print("bus_falso v1.18: autoprueba OK (estado, lista, búsqueda con fragmento, perfil, modo ok/no_disponible, nodo pagina, olvidar página y "
          "dominio, página nueva en vivo con resumen, análisis con etapas, pausa/reanudar e informe)")
