"""v1.10 del bus FALSO (contrato app-v1 §v1.10): elegir las carpetas del estudio (en bus_falso_v19.py) y flujos de trabajo.

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). No escribe nada en disco: los flujos viven en memoria.

· Estudio: estudio.solicitud lleva `carpetas` (7 carpetas de primer nivel que suman los 12 840 archivos; marcadas Documentos,
  Proyectos, Universidad y Escritorio; sin marcar Descargas, el worktree `wt-estudio` y Respaldos) y `excluidas_resumen`.
  estudio.responder {…, carpetas} valida las rutas contra el inventario (otra, repetida o vacía → invalido, sin quemar la
  solicitud), estudia solo esas y responde {eta_min, carpetas}. --estudio-sin-carpetas imita el formato v1.9.
· Flujos: «crea un flujo …» / «nuevo flujo» → vía flujo_crear: turno.pregunta (una pregunta de la entrevista: «¿Qué pasos…?»; se
  responde con pregunta.responder o con el siguiente texto) y después flujo.borrador {flujo_id, flujo} + atencion.requerida
  («cierre» → «Cierre del día»; si no, «Informe semanal de ventas»). flujo.guardar {flujo_id, aprobado, flujo?} (desconocido o
  ya respondido → invalido; el flujo editado se valida por encima). flujo.listar / flujo.leer {flujo_id} / flujo.borrar {flujo_id}.
  «ejecuta mi flujo X» (vía flujo_ejecutar) o flujo.ejecutar {flujo_id} (comando extra, no está en el contrato) → pide cada
  parámetro con turno.pregunta y ejecuta los pasos: flujo.progreso pendiente (todos) → en_curso (con detalle) → hecho; un paso con
  confirmar:true pasa a esperando_confirmacion y pregunta «¿Sigo con el paso N…?» (Sí, sigue / Sáltalo / Para); en «Informe
  semanal» el paso 2 falla una vez y pregunta (Reintentar / Saltar / Parar). flujo.fin {ok|parcial|cancelado|error, resumen}.
  flujo.cancelar {ejecucion_id}. --con-flujos arranca con 3 flujos guardados. --escala-flujo F acelera los pasos (1 = ~2 s/paso).
"""
import asyncio, re, secrets, time

ACCIONES = {"buscar_web", "tarea_agente", "crear_artefacto", "delegar_desarrollo", "info_sistema", "cambiar_ajuste", "ver_pantalla",
            "recordar", "consultar_conocimiento", "reunion_iniciar", "conversar"}
DETALLES = {"buscar_web": "Buscando en la web…", "tarea_agente": "Trabajando con las herramientas…", "crear_artefacto": "Escribiendo el documento…",
            "consultar_conocimiento": "Buscando en lo que estudié…", "info_sistema": "Mirando el equipo…", "recordar": "Guardándolo en la memoria…",
            "conversar": "Pensando la respuesta…", "ver_pantalla": "Mirando la pantalla…", "cambiar_ajuste": "Preparando el ajuste…",
            "delegar_desarrollo": "Preparando la tarea para Claude Code…", "reunion_iniciar": "Abriendo la reunión…"}

FLUJO_CIERRE = {
    "nombre": "Cierre del día", "descripcion": "Repaso de lo que hice, pendientes para mañana y un resumen corto para el equipo.",
    "frases": ["cierre del día", "cierra mi día", "fin de jornada"],
    "parametros": [{"nombre": "proyecto", "pregunta": "¿De qué proyecto hago el cierre?", "tipo": "opcion", "opciones": ["pagos", "jarvis-personal", "todos"]}],
    "pasos": [
        {"id": "p1", "titulo": "Revisar lo que hice hoy", "accion": "consultar_conocimiento", "instruccion": "Resume lo que cambió hoy en {proyecto}: commits, documentos y reuniones.", "confirmar": False},
        {"id": "p2", "titulo": "Buscar novedades relevantes", "accion": "buscar_web", "instruccion": "Busca novedades de las librerías que usa {proyecto}.", "confirmar": False},
        {"id": "p3", "titulo": "Listar pendientes para mañana", "accion": "tarea_agente", "instruccion": "Con {resultado.p1}, arma la lista de pendientes priorizada.", "confirmar": False},
        {"id": "p4", "titulo": "Escribir el resumen para el equipo", "accion": "crear_artefacto", "instruccion": "Documento breve con {resultado.p1} y {resultado.p3}.", "confirmar": True},
        {"id": "p5", "titulo": "Recordar los pendientes", "accion": "recordar", "instruccion": "Recuerda los pendientes de mañana: {resultado.p3}.", "confirmar": False},
    ]}
FLUJO_INFORME = {
    "nombre": "Informe semanal de ventas", "descripcion": "Cifras de la semana, comparación con la anterior y un informe en tabla.",
    "frases": ["informe semanal", "informe de ventas"],
    "parametros": [{"nombre": "semana", "pregunta": "¿De qué semana hago el informe?", "tipo": "fecha"}],
    "pasos": [
        {"id": "p1", "titulo": "Reunir las cifras", "accion": "consultar_conocimiento", "instruccion": "Busca las ventas de la semana {semana}.", "confirmar": False},
        {"id": "p2", "titulo": "Comparar con la semana anterior", "accion": "tarea_agente", "instruccion": "Compara {resultado.p1} con la semana anterior.", "confirmar": False},
        {"id": "p3", "titulo": "Crear la tabla del informe", "accion": "crear_artefacto", "instruccion": "Tabla con {resultado.p2}.", "confirmar": False},
    ]}
FLUJO_REUNION = {
    "nombre": "Preparar reunión con cliente", "descripcion": "Contexto del cliente, puntos a tratar y empezar a tomar notas.",
    "frases": ["prepara la reunión con el cliente"],
    "parametros": [{"nombre": "cliente", "pregunta": "¿Con qué cliente es la reunión?", "tipo": "texto"}],
    "pasos": [
        {"id": "p1", "titulo": "Contexto del cliente", "accion": "consultar_conocimiento", "instruccion": "Qué sé de {cliente}: proyectos, acuerdos y pendientes.", "confirmar": False},
        {"id": "p2", "titulo": "Puntos a tratar", "accion": "conversar", "instruccion": "Propón 5 puntos para la reunión con {cliente} a partir de {resultado.p1}.", "confirmar": False},
        {"id": "p3", "titulo": "Empezar a tomar notas", "accion": "reunion_iniciar", "instruccion": "Reunión con {cliente}", "confirmar": True},
    ]}


def slug_flujo(t):
    s = re.sub(r"[^a-z0-9]+", "-", t.lower().translate(str.maketrans("áéíóúñü", "aeiounu"))).strip("-")
    return s[:60] or "flujo"


def flujo_valido(f):
    """Validación mínima del flujo editado que llega en flujo.guardar (el backend real usa el esquema)."""
    if not isinstance(f, dict) or not isinstance(f.get("nombre"), str) or not f["nombre"].strip():
        return "sin nombre"
    pasos = f.get("pasos")
    if not isinstance(pasos, list) or not pasos or len(pasos) > 40:
        return "pasos"
    ids = set()
    for p in pasos:
        if not isinstance(p, dict) or p.get("accion") not in ACCIONES or not str(p.get("titulo", "")).strip() or not str(p.get("instruccion", "")).strip() or p.get("id") in ids:
            return "paso inválido"
        ids.add(p.get("id"))
    return None


class V110:
    """Estado y comandos v1.10 (mixin de Jarvis en bus_falso.py)."""

    def iniciar_v110(self, con_flujos=False, escala_flujo=1.0, estudio_sin_carpetas=False):
        self.flujos, self.borradores, self.ejecs, self.n_fe, self.escala_flujo = {}, {}, {}, 0, escala_flujo
        self.estudio_sin_carpetas = estudio_sin_carpetas
        if con_flujos:
            for k, f in enumerate((FLUJO_CIERRE, FLUJO_INFORME, FLUJO_REUNION)):
                ts = round(time.time() - 86400 * (5 - k), 3)
                self.flujos[slug_flujo(f["nombre"])] = dict(f, creado=ts, actualizado=ts)

    # ---------- crear (entrevista + borrador) ----------
    async def crear_flujo(self, tid, texto):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "flujo_crear"})
            await asyncio.sleep(0.4)
            base = FLUJO_CIERRE if "cierre" in texto.lower() else FLUJO_INFORME
            self.n_preg += 1
            pid = f"p-{self.n_preg}"
            preg = "¿Qué pasos quieres que tenga el flujo y qué dato cambia cada vez que lo uses?"

            def al_responder(resp):
                asyncio.ensure_future(self.publicar_borrador(base, resp))
            self.pregunta_pend = {"pregunta_id": pid, "turno_id": tid, "t0": time.time(), "tarea": texto, "al_responder": al_responder,
                                  "pregunta": preg, "opciones": [], "multiple": False}
            self.pub("turno.pregunta", {"turno_id": tid, "pregunta_id": pid, "pregunta": preg, "opciones": [], "multiple": False, "libre": True})
            self.atencion("turno.pregunta", pid, "¿Qué pasos tiene el flujo?")
            await self.decir(tid, "Vamos a crear el flujo. " + preg)
        except asyncio.CancelledError:
            pass

    async def publicar_borrador(self, base, respuesta):
        await asyncio.sleep(0.6)
        fid = slug_flujo(base["nombre"])
        if fid in self.flujos:
            fid = f"{fid}-{secrets.token_hex(2)}"
        self.borradores[fid] = {"flujo": dict(base), "t0": time.time()}
        self.pub("flujo.borrador", {"flujo_id": fid, "flujo": dict(base)})
        self.atencion("flujo.borrador", fid, f"Guardar el flujo «{base['nombre']}»")
        self.log(f"flujo.borrador {fid} (respuesta de la entrevista: {len(respuesta)} caracteres)")

    # ---------- ejecutar ----------
    def buscar_flujo(self, texto):
        low = texto.lower()
        for fid, f in self.flujos.items():
            if f["nombre"].lower() in low or any(fr.lower() in low for fr in f.get("frases", [])) or fid in low:
                return fid
        for fid, f in self.flujos.items():   # una palabra significativa del nombre («cierre», «informe»)
            if any(len(w) > 5 and w in low for w in f["nombre"].lower().split()):
                return fid
        return None

    async def via_ejecutar(self, tid, texto):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "flujo_ejecutar"})
            await asyncio.sleep(0.3)
            fid = self.buscar_flujo(texto)
            if not fid:
                await self.decir(tid, "No encontré ese flujo. Dime «Jarvis, mis flujos» para ver los que tienes.")
                return
            await self.decir(tid, f"Ejecuto tu flujo «{self.flujos[fid]['nombre']}».")
            self.lanzar_flujo(fid)
        except asyncio.CancelledError:
            pass

    def lanzar_flujo(self, fid):
        self.n_fe += 1
        eid = f"fe-{self.n_fe}"
        e = {"id": eid, "fid": fid, "flujo": self.flujos[fid], "params": {}, "cola": asyncio.Queue(), "t0": time.monotonic()}
        self.ejecs[eid] = e
        e["tarea"] = asyncio.ensure_future(self.ejecutar_flujo(e))
        self.log(f"flujo {fid} → ejecución {eid}")
        return eid

    async def preguntar_flujo(self, e, texto, opciones):
        """turno.pregunta del flujo y espera la respuesta (pregunta.responder o el siguiente texto)."""
        self.n_preg += 1
        pid, tid = f"p-{self.n_preg}", f"{e['id']}-q{self.n_preg}"
        cola = asyncio.Queue()
        self.pregunta_pend = {"pregunta_id": pid, "turno_id": tid, "t0": time.time(), "tarea": texto, "al_responder": cola.put_nowait,
                              "pregunta": texto, "opciones": opciones, "multiple": False}
        self.pub("turno.pregunta", {"turno_id": tid, "pregunta_id": pid, "pregunta": texto, "opciones": opciones, "multiple": False, "libre": True})
        self.atencion("turno.pregunta", pid, texto[:120])
        return await cola.get()

    def progreso(self, e, paso, estado, detalle=None):
        d = {"ejecucion_id": e["id"], "flujo": e["flujo"]["nombre"], "paso_id": paso["id"], "titulo": paso["titulo"], "estado": estado}
        if detalle:
            d["detalle"] = detalle
        paso_estado = e.setdefault("estados", {})
        paso_estado[paso["id"]] = estado
        self.pub("flujo.progreso", d)

    async def ejecutar_flujo(self, e):
        f, t = e["flujo"], 2.0 * self.escala_flujo
        try:
            for p in f.get("parametros", []):
                e["params"][p["nombre"]] = await self.preguntar_flujo(e, p["pregunta"], p.get("opciones", [])[:4])
            for p in f["pasos"]:
                self.progreso(e, p, "pendiente")
            fallado = False
            for i, p in enumerate(f["pasos"], 1):
                if p.get("confirmar"):
                    self.progreso(e, p, "esperando_confirmacion", f"¿Sigo con el paso {i}? Respóndele a Jarvis.")
                    r = (await self.preguntar_flujo(e, f"¿Sigo con el paso {i}: {p['titulo'].lower()}?", ["Sí, sigue", "Sáltalo", "Para"])).lower()
                    if r.startswith("para"):
                        return self.fin_flujo(e, "cancelado", f"Paré antes del paso {i} como pediste.")
                    if r.startswith("sált") or r.startswith("salt"):
                        self.progreso(e, p, "omitido", "Lo saltaste")
                        continue
                while True:
                    self.progreso(e, p, "en_curso", DETALLES.get(p["accion"], "Trabajando…"))
                    await asyncio.sleep(t)
                    if "informe" in f["nombre"].lower() and i == 2 and not fallado:
                        fallado = True
                        self.progreso(e, p, "error", "La hoja de ventas no respondió (tiempo agotado).")
                        r = (await self.preguntar_flujo(e, f"El paso {i} falló. ¿Lo reintento, lo salto o paro?", ["Reintentar", "Saltar", "Parar"])).lower()
                        if r.startswith("par"):
                            return self.fin_flujo(e, "error", f"El paso {i} falló y paré el flujo.")
                        if r.startswith("salt"):
                            self.progreso(e, p, "omitido", "Saltado tras el error")
                            break
                        continue
                    self.progreso(e, p, "hecho", "Listo")
                    break
            est = e.get("estados", {})
            omitidos = sum(1 for v in est.values() if v == "omitido")
            hechos = sum(1 for v in est.values() if v == "hecho")
            if omitidos:
                self.fin_flujo(e, "parcial", f"Hice {hechos} de {len(f['pasos'])} pasos; salté {omitidos}.")
            else:
                self.fin_flujo(e, "ok", f"**{f['nombre']}** terminado: {hechos} pasos. El resumen quedó en tus artefactos y los pendientes en la memoria.")
        except asyncio.CancelledError:
            pass

    def fin_flujo(self, e, resultado, resumen):
        if e.get("fin"):
            return
        e["fin"] = True
        self.ejecs.pop(e["id"], None)
        if self.pregunta_pend and self.pregunta_pend.get("turno_id", "").startswith(e["id"] + "-"):
            self.pregunta_pend = None
        self.pub("flujo.fin", {"ejecucion_id": e["id"], "resultado": resultado, "resumen": resumen})
        self.log(f"flujo.fin {e['id']} {resultado}")

    # ---------- router y comandos ----------
    def router_v110(self, tid, texto):
        low = texto.lower()
        if "flujo" not in low:
            return None
        if any(k in low for k in ("crea", "créame", "creame", "nuevo", "define", "quiero")):
            self.log(f"router {tid}: flujo_crear")
            return self.crear_flujo(tid, texto)
        if any(k in low for k in ("ejecuta", "lanza", "corre", "haz mi")):
            self.log(f"router {tid}: flujo_ejecutar")
            return self.via_ejecutar(tid, texto)
        if any(k in low for k in ("mis flujos", "qué flujos", "que flujos", "lista")):
            n = len(self.flujos)
            return self.responder(tid, [f"Tienes {n} flujo{'s' if n != 1 else ''}.", "Te los dejo en «Flujos», arriba."], via="flujo_listar")
        return None

    def cmd_v110(self, nombre, d):
        if not nombre.startswith("flujo."):
            return None
        if nombre == "flujo.listar":
            return True, {"flujos": [{"flujo_id": fid, "nombre": f["nombre"], "descripcion": f.get("descripcion", ""), "n_pasos": len(f["pasos"]),
                                      "frases": f.get("frases", [])} for fid, f in self.flujos.items()]}
        if nombre in ("flujo.leer", "flujo.borrar", "flujo.ejecutar"):
            fid = d.get("flujo_id")
            if not isinstance(fid, str) or fid not in self.flujos:
                return False, ("invalido", "flujo desconocido")
            if nombre == "flujo.leer":
                return True, {"flujo_id": fid, "flujo": self.flujos[fid]}
            if nombre == "flujo.borrar":
                del self.flujos[fid]
                self.log(f"flujo.borrar {fid}")
                return True, {"borrado": True}
            if self.ejecs:
                return False, ("ocupado", "ya hay un flujo en curso")
            return True, {"ejecucion_id": self.lanzar_flujo(fid)}
        if nombre == "flujo.guardar":
            fid, ap = d.get("flujo_id"), d.get("aprobado")
            if not isinstance(ap, bool) or fid not in self.borradores:
                return False, ("invalido", "borrador desconocido o ya respondido")
            b = self.borradores.pop(fid)
            if not ap:
                self.log(f"flujo.guardar {fid}: descartado")
                return True, {}
            f = d.get("flujo") or b["flujo"]
            err = flujo_valido(f)
            if err:
                self.borradores[fid] = b   # no quema el borrador
                return False, ("invalido", f"flujo editado inválido: {err}")
            ts = round(time.time(), 3)
            self.flujos[fid] = dict(f, creado=ts, actualizado=ts)
            self.log(f"flujo.guardar {fid}: guardado ({len(f['pasos'])} pasos, editado={'flujo' in d})")
            self.pub("atencion.resuelta", {"ref_id": fid})
            return True, {"guardado": True, "flujo_id": fid}
        if nombre == "flujo.cancelar":
            e = self.ejecs.get(d.get("ejecucion_id"))
            if not e:
                return False, ("invalido", "no hay esa ejecución en curso")
            e["tarea"].cancel()
            asyncio.get_running_loop().call_later(0.3, self.fin_flujo, e, "cancelado", "Cancelaste el flujo; lo ya hecho se queda.")
            return True, {}
        return False, ("desconocido", nombre)


async def probar_v110(j, cmd, hasta, eventos):
    """Autoprueba de la v1.10 (la llama probar() de bus_falso.py)."""
    j.escala_flujo, j.t_agente, j.escala_estudio = 0.02, 0.05, 0.02

    async def libre():
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")

    # --- estudio por carpetas ---
    t = (await cmd("texto.enviar", {"texto": "estudia mis carpetas"}))["datos"]["turno_id"]
    s = (await hasta("estudio.solicitud"))["datos"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    rutas = [c["ruta"] for c in s["carpetas"]]
    assert sum(c["n_archivos"] for c in s["carpetas"]) == s["n_archivos"] and {"Documentos", "Descargas"} <= set(rutas), s
    assert [c["ruta"] for c in s["carpetas"] if not c["seleccionada"]] == ["Descargas", "wt-estudio", "Respaldos"], s
    assert all(not c["ruta"].startswith(("/", "~")) for c in s["carpetas"]) and all(len(c["proyectos"]) <= 8 for c in s["carpetas"])
    assert s["excluidas_resumen"] and all("/" not in x["motivo"] for x in s["excluidas_resumen"])
    for malo in ([], ["/etc"], ["Documentos", "Documentos"], ["NoExiste"]):
        r = await cmd("estudio.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobado": True, "carpetas": malo})
        assert r["tipo"] == "error" and r["datos"]["codigo"] == "invalido", (malo, r)
    r = (await cmd("estudio.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobado": True, "carpetas": ["Documentos", "Universidad"]}))["datos"]
    assert 0 < r["eta_min"] < s["eta_min"] and r["carpetas"] == ["Documentos", "Universidad"], r
    p = (await hasta("estudio.progreso", lambda d: d["fase"] == "extraccion"))["datos"]
    assert p["total"] == 2310 + 1480, p   # solo los archivos de las carpetas elegidas
    assert (await cmd("estudio.cancelar"))["datos"] == {}
    await hasta("estudio.fin", lambda d: d.get("motivo") == "cancelado")
    # formato v1.9 (sin carpetas)
    j.estudio_sin_carpetas = True
    t = (await cmd("texto.enviar", {"texto": "estudia mis carpetas"}))["datos"]["turno_id"]
    s = (await hasta("estudio.solicitud"))["datos"]
    assert "carpetas" not in s and "excluidas_resumen" not in s
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert (await cmd("estudio.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobado": False}))["datos"] == {}
    j.estudio_sin_carpetas = False

    # --- flujos: crear (entrevista → borrador) ---
    assert (await cmd("flujo.listar"))["datos"] == {"flujos": []}
    t = (await cmd("texto.enviar", {"texto": "Jarvis, crea un flujo para el cierre del día"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "flujo_crear"
    q = (await hasta("turno.pregunta"))["datos"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert (await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "revisar el día, pendientes y un resumen"}))["datos"] == {}
    b = (await hasta("flujo.borrador"))["datos"]
    assert b["flujo"]["nombre"] == "Cierre del día" and len(b["flujo"]["pasos"]) == 5, b
    assert (await hasta("atencion.requerida", lambda d: d["ref_id"] == b["flujo_id"]))["datos"]["tipo"] == "flujo.borrador"
    assert (await cmd("flujo.guardar", {"flujo_id": "otro", "aprobado": True}))["datos"]["codigo"] == "invalido"
    editado = dict(b["flujo"], nombre="Cierre del día (editado)")
    malo = dict(editado, pasos=[dict(editado["pasos"][0], accion="borrar_todo")])
    assert (await cmd("flujo.guardar", {"flujo_id": b["flujo_id"], "aprobado": True, "flujo": malo}))["datos"]["codigo"] == "invalido"
    assert (await cmd("flujo.guardar", {"flujo_id": b["flujo_id"], "aprobado": True, "flujo": editado}))["datos"]["guardado"] is True
    await hasta("atencion.resuelta", lambda d: d["ref_id"] == b["flujo_id"])
    assert (await cmd("flujo.guardar", {"flujo_id": b["flujo_id"], "aprobado": True}))["datos"]["codigo"] == "invalido", "un solo uso"
    l = (await cmd("flujo.listar"))["datos"]["flujos"]
    assert [(x["nombre"], x["n_pasos"]) for x in l] == [("Cierre del día (editado)", 5)], l
    assert (await cmd("flujo.leer", {"flujo_id": b["flujo_id"]}))["datos"]["flujo"]["pasos"][3]["confirmar"] is True
    # descartar otro borrador
    t = (await cmd("texto.enviar", {"texto": "crea un flujo de informe"}))["datos"]["turno_id"]
    q = (await hasta("turno.pregunta"))["datos"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    t = (await cmd("texto.enviar", {"texto": "reunir cifras, comparar y una tabla"}))["datos"]["turno_id"]   # respuesta por texto
    b2 = (await hasta("flujo.borrador"))["datos"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert (await cmd("flujo.guardar", {"flujo_id": b2["flujo_id"], "aprobado": False}))["datos"] == {}
    assert len((await cmd("flujo.listar"))["datos"]["flujos"]) == 1

    # --- ejecutar por voz/texto: parámetro, pasos, confirmación y fin ---
    eventos.clear()
    t = (await cmd("texto.enviar", {"texto": "ejecuta mi flujo de cierre del día"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "flujo_ejecutar"
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    q = (await hasta("turno.pregunta"))["datos"]
    assert q["opciones"] == ["pagos", "jarvis-personal", "todos"], q
    assert (await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "pagos"}))["datos"] == {}
    pend = [(await hasta("flujo.progreso", lambda d: d["estado"] == "pendiente"))["datos"] for _ in range(5)]
    eid = pend[0]["ejecucion_id"]
    assert [x["paso_id"] for x in pend] == ["p1", "p2", "p3", "p4", "p5"]
    await hasta("flujo.progreso", lambda d: d["paso_id"] == "p3" and d["estado"] == "hecho")
    await hasta("flujo.progreso", lambda d: d["paso_id"] == "p4" and d["estado"] == "esperando_confirmacion")
    q = (await hasta("turno.pregunta"))["datos"]
    assert q["opciones"] == ["Sí, sigue", "Sáltalo", "Para"], q
    await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "Sáltalo"})
    await hasta("flujo.progreso", lambda d: d["paso_id"] == "p4" and d["estado"] == "omitido")
    fin = (await hasta("flujo.fin", lambda d: d["ejecucion_id"] == eid))["datos"]
    assert fin["resultado"] == "parcial" and "4 de 5" in fin["resumen"], fin

    # --- ejecutar con el comando, error de un paso → reintentar; cancelar ---
    j.flujos["informe-semanal-de-ventas"] = dict(FLUJO_INFORME)
    r = (await cmd("flujo.ejecutar", {"flujo_id": "informe-semanal-de-ventas"}))["datos"]
    q = (await hasta("turno.pregunta"))["datos"]
    assert (await cmd("flujo.ejecutar", {"flujo_id": "informe-semanal-de-ventas"}))["datos"]["codigo"] == "ocupado"
    await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "la semana pasada"})
    await hasta("flujo.progreso", lambda d: d["ejecucion_id"] == r["ejecucion_id"] and d["paso_id"] == "p2" and d["estado"] == "error")
    q = (await hasta("turno.pregunta"))["datos"]
    await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "Reintentar"})
    await hasta("flujo.progreso", lambda d: d["paso_id"] == "p2" and d["estado"] == "hecho")
    assert (await hasta("flujo.fin", lambda d: d["ejecucion_id"] == r["ejecucion_id"]))["datos"]["resultado"] == "ok"
    r = (await cmd("flujo.ejecutar", {"flujo_id": "informe-semanal-de-ventas"}))["datos"]
    await hasta("turno.pregunta")
    assert (await cmd("flujo.cancelar", {"ejecucion_id": "fe-nada"}))["datos"]["codigo"] == "invalido"
    assert (await cmd("flujo.cancelar", {"ejecucion_id": r["ejecucion_id"]}))["datos"] == {}
    assert (await hasta("flujo.fin", lambda d: d["ejecucion_id"] == r["ejecucion_id"]))["datos"]["resultado"] == "cancelado"
    # borrar
    assert (await cmd("flujo.borrar", {"flujo_id": "informe-semanal-de-ventas"}))["datos"] == {"borrado": True}
    assert (await cmd("flujo.leer", {"flujo_id": "informe-semanal-de-ventas"}))["datos"]["codigo"] == "invalido"
    print("bus_falso v1.10: autoprueba OK (carpetas del estudio, flujos: crear, guardar, descartar, ejecutar, confirmar, error, cancelar, borrar)")
