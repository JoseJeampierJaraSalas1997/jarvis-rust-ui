"""v1.10 del bus FALSO (contrato app-v1 §v1.10): elegir las carpetas del estudio (en bus_falso_v19.py) y flujos de trabajo.

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). No escribe nada en disco: los flujos viven en memoria.
Imita la forma EXACTA del backend real (`wt-app/jarvis/flujos.py`, `docs/ipc/contrato-app-v1.md` §«Implementación (v1.10 B)» y
`bus-v1.schema.json`); lo que la autoprueba comprueba es esa forma.

· Estudio: estudio.solicitud {solicitud_id "s-<hex>", …, carpetas [{ruta, n_archivos, bytes, n_proyectos, proyectos, seleccionada,
  solo_raiz?, motivo?}], excluidas_resumen [{motivo, n}], preseleccion}. estudio.responder {…, carpetas} valida las rutas contra el
  inventario (otra, repetida o vacía → invalido, sin quemar la solicitud) y responde {iniciado, eta_min, n_archivos, n_proyectos,
  carpetas}; al rechazar {iniciado: false}. --estudio-sin-carpetas imita el formato v1.9.
· Flujos (ids: flujo_id = slug `^[a-z0-9][a-z0-9-]{0,59}$`, ejecucion_id "e-<hex>", solicitud_id "s-<hex>"):
  - «crea un flujo …» → vía flujo_crear: entrevista con turno.pregunta {origen:"flujo", caduca_ts} y luego
    flujo.borrador {flujo_id, nonce, flujo, modo:"crear", caduca_ts (+30 min)} + atencion.requerida {tipo:"flujo.borrador",
    ref_id: flujo_id, titulo:"Revisar flujo «X»"}.
  - flujo.guardar {flujo_id, nonce, aprobado, flujo?} → {guardado, flujo_id}: nonce en tiempo constante, un solo uso; un nonce
    erróneo o un flujo editado inválido (validación estricta como validar_flujo: límites, lista blanca, plantillas) → invalido SIN
    quemar el borrador; caducado → invalido (y se borra); aprobado:false → {guardado:false}. Publica atencion.resuelta {ref_id: flujo_id}.
  - flujo.listar → {flujos, en_curso?}; flujo.leer {flujo_id} → {flujo_id, flujo} (creado/actualizado ISO).
  - flujo.borrar en dos fases: {flujo_id} → flujo.borrar.solicitud {solicitud_id, nonce, flujo_id, nombre, caduca_ts (+10 min)} +
    atencion.requerida {tipo:"flujo.borrar.solicitud", ref_id: solicitud_id, titulo:"Borrar flujo «X»"} y resp {solicitud_id,
    pendiente:true}; {solicitud_id, nonce, aprobado} → {borrado, flujo_id} + atencion.resuelta {ref_id: solicitud_id}.
  - «ejecuta mi flujo X» (vía flujo_ejecutar) o flujo.ejecutar {flujo_id} → {ejecucion_id} (turno propio: turno.inicio
    activacion:"flujo"; ocupado si ya hay una ejecución o un turno) → pide cada parámetro con turno.pregunta {origen:"flujo"} y
    ejecuta: flujo.progreso {ejecucion_id, flujo, flujo_id, paso_id, titulo, estado, detalle?, indice, total} pendiente (todos) →
    en_curso → hecho; confirmar:true → esperando_confirmacion + «¿Sigo con el paso N, «título»?» (Sí, sigue / Sáltalo / Para el
    flujo); en «Informe semanal» el paso 2 falla una vez («¿Lo reintento, lo salto o paro el flujo?»: Reintentar / Saltar / Parar).
    flujo.fin {ejecucion_id, resultado, resumen, flujo, flujo_id, duracion_s}.
  - flujo.estado {} → {en_curso: null | {ejecucion_id, flujo, flujo_id, pasos:[{paso_id, titulo, estado}], paso_actual, esperando}}.
  - flujo.cancelar {ejecucion_id?} → {cancelado, ejecucion_id?} (otra ejecución o ninguna → {cancelado:false}, sin error).
  --con-flujos arranca con 3 flujos guardados. --escala-flujo F acelera los pasos (1 = ~2 s/paso).
"""
import asyncio, datetime, re, secrets, time, unicodedata, uuid

ACCIONES = ("buscar_web", "tarea_agente", "crear_artefacto", "delegar_desarrollo", "info_sistema", "cambiar_ajuste", "ver_pantalla",
            "recordar", "consultar_conocimiento", "reunion_iniciar", "conversar")
DETALLES = {"buscar_web": "Buscando en la web…", "tarea_agente": "Trabajando con las herramientas…", "crear_artefacto": "Escribiendo el documento…",
            "consultar_conocimiento": "Buscando en lo que estudié…", "info_sistema": "Mirando el equipo…", "recordar": "Guardándolo en la memoria…",
            "conversar": "Pensando la respuesta…", "ver_pantalla": "Mirando la pantalla…", "cambiar_ajuste": "Preparando el ajuste…",
            "delegar_desarrollo": "Preparando la tarea para Claude Code…", "reunion_iniciar": "Abriendo la reunión…"}
BORRADOR_CADUCIDAD_S, BORRAR_CADUCIDAD_S, PREGUNTA_CADUCIDAD_S = 1800.0, 600.0, 300.0
RE_FLUJO_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,59}$")
RE_NOMBRE_PARAM = re.compile(r"^[a-z_][a-z0-9_]{0,31}$")
RE_ID_PASO = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
_RE_LLAVES = re.compile(r"\{\{|\}\}|\{([^{}]*)\}|[{}]")
NOMBRE_MAX, DESCRIPCION_MAX, FRASE_MAX, PREGUNTA_MAX, TITULO_MAX, INSTRUCCION_MAX, OPCION_MAX = 80, 500, 120, 300, 120, 2000, 80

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
    s = unicodedata.normalize("NFKD", t or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:50].rstrip("-") or "flujo"


def ahora_iso():
    return datetime.datetime.now().astimezone().replace(microsecond=0).isoformat()


class ErrorFlujo(Exception):
    pass


def marcadores(t):
    out = []
    for m in _RE_LLAVES.finditer(t):
        if m.group(0) in ("{{", "}}"):
            continue
        if m.group(1) is None or not m.group(1).strip():
            raise ErrorFlujo("llave suelta o vacía en una instrucción (usa {{ o }} para una llave)")
        out.append(m.group(1).strip())
    return out


def validar_flujo(d):
    """Copia reducida de `flujos.validar_flujo` (sin la detección de secretos): campos permitidos, límites, lista blanca y plantillas."""
    def texto(x, n, campo, req=True):
        if x is None and not req:
            return ""
        if not isinstance(x, str) or not x.strip():
            if req:
                raise ErrorFlujo(f"{campo}: falta texto")
            return ""
        t = " ".join(x.split())
        if len(t) > n:
            raise ErrorFlujo(f"{campo}: más de {n} caracteres")
        return t

    def claves(x, ok, campo):
        if not isinstance(x, dict):
            raise ErrorFlujo(f"{campo} debe ser un objeto")
        extra = sorted(set(x) - ok)
        if extra:
            raise ErrorFlujo(f"{campo}: campos no permitidos: {', '.join(extra[:5])}")
        return x
    d = claves(d, {"nombre", "descripcion", "frases", "parametros", "pasos", "creado", "actualizado", "flujo_id"}, "flujo")
    out = {"nombre": texto(d.get("nombre"), NOMBRE_MAX, "nombre"), "descripcion": texto(d.get("descripcion"), DESCRIPCION_MAX, "descripcion", False)}
    frases = d.get("frases") or []
    if not isinstance(frases, list) or len(frases) > 8:
        raise ErrorFlujo("frases: lista de hasta 8 textos")
    out["frases"] = []
    for i, f in enumerate(frases):
        t = texto(f, FRASE_MAX, f"frases[{i}]")
        if t.lower() not in {x.lower() for x in out["frases"]}:
            out["frases"].append(t)
    params = d.get("parametros") or []
    if not isinstance(params, list) or len(params) > 8:
        raise ErrorFlujo("parametros: lista de hasta 8")
    out["parametros"] = []
    for i, p in enumerate(params):
        p = claves(p, {"nombre", "pregunta", "tipo", "opciones"}, f"parametros[{i}]")
        if not isinstance(p.get("nombre"), str) or not RE_NOMBRE_PARAM.match(p["nombre"]):
            raise ErrorFlujo(f"parametros[{i}].nombre: minúsculas, números y _ (máx. 32)")
        tipo = p.get("tipo", "texto")
        if tipo not in ("texto", "numero", "fecha", "opcion"):
            raise ErrorFlujo(f"parametros[{i}].tipo debe ser texto, numero, fecha u opcion")
        q = {"nombre": p["nombre"], "pregunta": texto(p.get("pregunta"), PREGUNTA_MAX, f"parametros[{i}].pregunta"), "tipo": tipo}
        if tipo == "opcion":
            ops = p.get("opciones")
            if not isinstance(ops, list) or not 2 <= len(ops) <= 4:
                raise ErrorFlujo(f"parametros[{i}].opciones: de 2 a 4 textos")
            q["opciones"] = [texto(o, OPCION_MAX, f"parametros[{i}].opciones") for o in ops]
        elif p.get("opciones") not in (None, []):
            raise ErrorFlujo(f"parametros[{i}].opciones solo para tipo opcion")
        out["parametros"].append(q)
    nombres = [p["nombre"] for p in out["parametros"]]
    if len(set(nombres)) != len(nombres):
        raise ErrorFlujo("parametros con nombres repetidos")
    pasos = d.get("pasos")
    if not isinstance(pasos, list) or not 1 <= len(pasos) <= 20:
        raise ErrorFlujo("pasos: de 1 a 20")
    out["pasos"], previos = [], []
    for i, p in enumerate(pasos):
        p = claves(p, {"id", "titulo", "accion", "instruccion", "confirmar"}, f"pasos[{i}]")
        pid = p.get("id")
        if not isinstance(pid, str) or not RE_ID_PASO.match(pid) or pid in previos:
            raise ErrorFlujo(f"pasos[{i}].id inválido o repetido")
        if p.get("accion") not in ACCIONES:
            raise ErrorFlujo(f"pasos[{i}].accion no permitida")
        if not isinstance(p.get("confirmar", False), bool):
            raise ErrorFlujo(f"pasos[{i}].confirmar debe ser true o false")
        instr = texto(p.get("instruccion"), INSTRUCCION_MAX, f"pasos[{i}].instruccion")
        for m in marcadores(instr):
            if m.startswith("resultado."):
                if m[len("resultado."):] not in previos:
                    raise ErrorFlujo(f"pasos[{i}].instruccion: {{{m}}} no es un paso anterior")
            elif m not in nombres:
                raise ErrorFlujo(f"pasos[{i}].instruccion: {{{m}}} no es un parámetro declarado")
        out["pasos"].append({"id": pid, "titulo": texto(p.get("titulo"), TITULO_MAX, f"pasos[{i}].titulo"), "accion": p["accion"],
                             "instruccion": instr, "confirmar": p.get("confirmar", False)})
        previos.append(pid)
    for k in ("creado", "actualizado"):
        if isinstance(d.get(k), str) and d[k].strip():
            out[k] = d[k].strip()[:40]
    if not out["frases"]:
        out["frases"] = [out["nombre"]]
    return out


class V110:
    """Estado y comandos v1.10 (mixin de Jarvis en bus_falso.py)."""

    def iniciar_v110(self, con_flujos=False, escala_flujo=1.0, estudio_sin_carpetas=False):
        self.flujos, self.borradores, self.borrados, self.ejecs, self.escala_flujo = {}, {}, {}, {}, escala_flujo
        self.estudio_sin_carpetas = estudio_sin_carpetas
        if con_flujos:
            for f in (FLUJO_CIERRE, FLUJO_INFORME, FLUJO_REUNION):
                ts = ahora_iso()
                self.flujos[slug_flujo(f["nombre"])] = dict(f, creado=ts, actualizado=ts)

    def id_libre(self, nombre):
        base, fid, n = slug_flujo(nombre), slug_flujo(nombre), 2
        while fid in self.flujos or fid in self.borradores:
            fid, n = f"{base[:55]}-{n}", n + 1
        return fid

    def pregunta_flujo(self, tid, texto, opciones, al_responder):
        """turno.pregunta {origen:"flujo", caduca_ts} + atencion.requerida; la respuesta (pregunta.responder o el siguiente texto)
        va a `al_responder`."""
        self.n_preg += 1
        pid = f"p-{secrets.token_hex(5)}"
        self.pregunta_pend = {"pregunta_id": pid, "turno_id": tid, "t0": time.time(), "tarea": texto, "al_responder": al_responder,
                              "pregunta": texto, "opciones": opciones, "multiple": False}
        self.pub("turno.pregunta", {"turno_id": tid, "pregunta_id": pid, "pregunta": texto, "opciones": opciones, "multiple": False, "libre": True,
                                    "caduca_ts": round(time.time() + PREGUNTA_CADUCIDAD_S, 3), "origen": "flujo"})
        self.atencion("turno.pregunta", pid, texto[:120])
        return pid

    # ---------- crear (entrevista + borrador) ----------
    async def crear_flujo(self, tid, texto):
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "flujo_crear"})
            await asyncio.sleep(0.4)
            base = FLUJO_CIERRE if "cierre" in texto.lower() else FLUJO_INFORME
            preg = "¿Qué pasos quieres que tenga el flujo y qué dato cambia cada vez que lo uses?"
            self.pregunta_flujo(tid, preg, [], lambda resp: asyncio.ensure_future(self.publicar_borrador(base, resp)))
            await self.decir(tid, "Vamos a crear el flujo. " + preg)
        except asyncio.CancelledError:
            pass

    async def publicar_borrador(self, base, respuesta):
        await asyncio.sleep(0.6)
        fid = self.id_libre(base["nombre"])
        b = {"flujo_id": fid, "nonce": secrets.token_urlsafe(24), "flujo": validar_flujo(dict(base)), "modo": "crear",
             "caduca_ts": round(time.time() + BORRADOR_CADUCIDAD_S, 3)}
        self.borradores[fid] = b
        self.pub("flujo.borrador", dict(b))
        self.atencion("flujo.borrador", fid, f"Revisar flujo «{base['nombre']}»")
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
                await self.decir(tid, "No tengo ningún flujo llamado así. Dime «Jarvis, mis flujos» para ver los que tienes.")
                return
            if self.ejecs:
                await self.decir(tid, f"Ya estoy con el flujo «{next(iter(self.ejecs.values()))['nombre']}».")
                return
            self.lanzar_flujo(fid, tid)
            await self.decir(tid, f"Empiezo el flujo «{self.flujos[fid]['nombre']}».")
        except asyncio.CancelledError:
            pass

    async def turno_flujo(self, tid, fid):
        """Turno propio del flujo lanzado desde la app (flujo.ejecutar): turno.inicio activacion «flujo», sin transcripción."""
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "flujo_ejecutar"})
            await asyncio.sleep(0.2)
            await self.decir(tid, f"Empiezo el flujo «{self.flujos[fid]['nombre']}».")
        except asyncio.CancelledError:
            pass

    def lanzar_flujo(self, fid, tid):
        eid = f"e-{uuid.uuid4().hex[:10]}"
        f = self.flujos[fid]
        e = {"id": eid, "fid": fid, "tid": tid, "nombre": f["nombre"], "flujo": f, "params": {}, "t0": time.monotonic(), "estados": {},
             "indice": 0, "esperando": ""}
        self.ejecs[eid] = e
        e["tarea"] = asyncio.ensure_future(self.ejecutar_flujo(e))
        self.log(f"flujo {fid} → ejecución {eid}")
        return eid

    async def preguntar_flujo(self, e, texto, opciones, esperando):
        cola = asyncio.Queue()
        e["esperando"] = esperando
        self.pregunta_flujo(e["tid"], texto, opciones, cola.put_nowait)
        r = await cola.get()
        e["esperando"] = ""
        return r

    def progreso(self, e, paso, estado, detalle=None):
        pasos = e["flujo"]["pasos"]
        d = {"ejecucion_id": e["id"], "flujo": e["nombre"], "paso_id": paso["id"], "titulo": paso["titulo"], "estado": estado,
             "flujo_id": e["fid"], "indice": pasos.index(paso) + 1, "total": len(pasos)}
        if detalle:
            d["detalle"] = detalle if len(detalle) <= 200 else detalle[:199] + "…"
        e["estados"][paso["id"]] = estado
        self.pub("flujo.progreso", d)

    async def ejecutar_flujo(self, e):
        f, t = e["flujo"], 2.0 * self.escala_flujo
        try:
            # como el backend: «Empiezo el flujo…» y la primera pregunta cierran el turno que lanzó el flujo; las respuestas llegan
            # con Jarvis libre (pregunta.responder con un turno en curso → ocupado)
            await asyncio.sleep(0.05)
            while self.ocupado():
                await asyncio.sleep(0.05)
            for p in f.get("parametros", []):
                e["params"][p["nombre"]] = await self.preguntar_flujo(e, p["pregunta"], p.get("opciones", [])[:4], "parametro")
            for p in f["pasos"]:
                self.progreso(e, p, "pendiente")
            fallado = False
            for i, p in enumerate(f["pasos"], 1):
                e["indice"] = i - 1
                if p.get("confirmar"):
                    self.progreso(e, p, "esperando_confirmacion")
                    r = (await self.preguntar_flujo(e, f"¿Sigo con el paso {i}, «{p['titulo']}»?", ["Sí, sigue", "Sáltalo", "Para el flujo"], "confirmar")).lower()
                    if r.startswith("para"):
                        self.progreso(e, p, "omitido")
                        return self.fin_flujo(e, "cancelado")
                    if r.startswith("sált") or r.startswith("salt"):
                        self.progreso(e, p, "omitido")
                        continue
                while True:
                    self.progreso(e, p, "en_curso", DETALLES.get(p["accion"]))
                    await asyncio.sleep(t)
                    if "informe" in f["nombre"].lower() and i == 2 and not fallado:
                        fallado = True
                        self.progreso(e, p, "error", "plazo")
                        r = (await self.preguntar_flujo(e, f"El paso {i}, «{p['titulo']}», no salió bien. ¿Lo reintento, lo salto o paro el flujo?",
                                                        ["Reintentar", "Saltar", "Parar"], "error")).lower()
                        if r.startswith("par"):
                            return self.fin_flujo(e, "error")
                        if r.startswith("salt"):
                            self.progreso(e, p, "omitido")
                            break
                        continue
                    self.progreso(e, p, "hecho")
                    break
            e["indice"] = len(f["pasos"])
            self.fin_flujo(e, "parcial" if any(v == "omitido" for v in e["estados"].values()) else "ok")
        except asyncio.CancelledError:
            pass

    def resumen(self, e):
        return "\n".join(f"{i}. {p['titulo']}: {e['estados'].get(p['id'], 'pendiente')}" for i, p in enumerate(e["flujo"]["pasos"], 1))

    def fin_flujo(self, e, resultado):
        if e.get("fin"):
            return
        e["fin"] = True
        self.ejecs.pop(e["id"], None)
        if self.pregunta_pend and self.pregunta_pend.get("turno_id") == e["tid"]:
            self.pregunta_pend = None
        self.pub("flujo.fin", {"ejecucion_id": e["id"], "resultado": resultado, "resumen": self.resumen(e), "flujo": e["nombre"],
                               "flujo_id": e["fid"], "duracion_s": round(time.monotonic() - e["t0"], 1)})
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
            nombres = ", ".join(f"«{f['nombre']}»" for f in self.flujos.values())
            return self.responder(tid, [f"Tienes {n} flujo{'s' if n != 1 else ''}{': ' + nombres if n else ''}."], via="flujo_listar")
        return None

    def purgar_flujos(self):
        ahora = time.time()
        for d in (self.borradores, self.borrados):
            for k in [k for k, v in d.items() if v["caduca_ts"] < ahora]:
                d.pop(k, None)

    def cmd_v110(self, nombre, d):
        if not nombre.startswith("flujo."):
            return None
        try:
            return True, self.cmd_flujo(nombre, d if isinstance(d, dict) else {})
        except ErrorFlujo as e:
            return False, ("invalido", str(e))
        except PermissionError as e:
            return False, ("ocupado", str(e))
        except LookupError:
            return False, ("desconocido", "comando no disponible en el bus falso")

    def cmd_flujo(self, nombre, d):
        nonce_ok = lambda esperado, recibido: isinstance(recibido, str) and secrets.compare_digest(esperado.encode(), recibido.encode())
        if nombre == "flujo.listar":
            out = {"flujos": [{"flujo_id": fid, "nombre": f["nombre"], "descripcion": f.get("descripcion", ""), "n_pasos": len(f["pasos"]),
                               "frases": list(f.get("frases", []))} for fid, f in self.flujos.items()]}
            for e in self.ejecs.values():
                out["en_curso"] = {"ejecucion_id": e["id"], "flujo_id": e["fid"], "flujo": e["nombre"], "paso": e["indice"] + 1,
                                   "total": len(e["flujo"]["pasos"]), "esperando": e["esperando"]}
            return out
        if nombre == "flujo.leer":
            fid = d.get("flujo_id")
            if not isinstance(fid, str) or not fid:
                raise ErrorFlujo("falta flujo_id")
            if fid not in self.flujos:
                raise ErrorFlujo("ese flujo no existe")
            return {"flujo_id": fid, "flujo": dict(self.flujos[fid])}
        if nombre == "flujo.guardar":
            fid, ap = d.get("flujo_id"), d.get("aprobado")
            if not isinstance(fid, str) or not fid or not isinstance(ap, bool):
                raise ErrorFlujo("faltan flujo_id, nonce o aprobado")
            b = self.borradores.get(fid)
            if b is None or not nonce_ok(b["nonce"], d.get("nonce")):
                raise ErrorFlujo("ese borrador no existe o el nonce no coincide")   # no quema el borrador
            if b["caduca_ts"] < time.time():
                self.borradores.pop(fid, None)
                raise ErrorFlujo("el borrador caducó")
            if not ap:
                self.borradores.pop(fid, None)
                self.log(f"flujo.guardar {fid}: descartado")
                return {"guardado": False, "flujo_id": fid}
            f = validar_flujo(d["flujo"]) if d.get("flujo") is not None else dict(b["flujo"])   # inválido → invalido, sin quemar
            destino = fid if not (b["modo"] == "crear" and fid in self.flujos) else self.id_libre(f["nombre"])
            ts = ahora_iso()
            f["creado"] = (self.flujos.get(destino) or {}).get("creado") or ts
            f["actualizado"] = ts
            self.flujos[destino] = f
            self.borradores.pop(fid, None)
            self.log(f"flujo.guardar {fid}: guardado como {destino} ({len(f['pasos'])} pasos, editado={'flujo' in d})")
            self.pub("atencion.resuelta", {"ref_id": fid})
            return {"guardado": True, "flujo_id": destino}
        if nombre == "flujo.borrar":
            self.purgar_flujos()
            sid = d.get("solicitud_id")
            if sid is None:
                fid = d.get("flujo_id")
                if not isinstance(fid, str) or not fid:
                    raise ErrorFlujo("falta flujo_id")
                if fid not in self.flujos:
                    raise ErrorFlujo("ese flujo no existe")
                s = {"solicitud_id": f"s-{uuid.uuid4().hex[:10]}", "nonce": secrets.token_urlsafe(24), "flujo_id": fid,
                     "nombre": self.flujos[fid]["nombre"], "caduca_ts": round(time.time() + BORRAR_CADUCIDAD_S, 3)}
                self.borrados[s["solicitud_id"]] = s
                self.pub("flujo.borrar.solicitud", dict(s))
                self.atencion("flujo.borrar.solicitud", s["solicitud_id"], f"Borrar flujo «{s['nombre']}»")
                self.log(f"flujo.borrar {fid} → solicitud {s['solicitud_id']}")
                return {"solicitud_id": s["solicitud_id"], "pendiente": True}
            ap = d.get("aprobado")
            if not isinstance(sid, str) or not isinstance(ap, bool):
                raise ErrorFlujo("faltan solicitud_id, nonce o aprobado")
            s = self.borrados.get(sid)
            if s is None or not nonce_ok(s["nonce"], d.get("nonce")):
                raise ErrorFlujo("esa solicitud no existe, caducó o el nonce no coincide")
            self.borrados.pop(sid, None)
            self.pub("atencion.resuelta", {"ref_id": sid})
            if not ap:
                return {"borrado": False, "flujo_id": s["flujo_id"]}
            ok = self.flujos.pop(s["flujo_id"], None) is not None
            self.log(f"flujo.borrar {s['flujo_id']} borrado={ok}")
            return {"borrado": ok, "flujo_id": s["flujo_id"]}
        if nombre == "flujo.ejecutar":
            fid = d.get("flujo_id")
            if not isinstance(fid, str) or not fid or fid not in self.flujos:
                raise ErrorFlujo("falta flujo_id o ese flujo no existe")
            if self.ejecs or self.ocupado() or self.grabando_desde is not None:
                raise PermissionError("ya hay una ejecución o un turno en curso")
            tid = self.nuevo_turno()
            self.pub("turno.inicio", {"turno_id": tid, "activacion": "flujo"})
            eid = self.lanzar_flujo(fid, tid)
            self.tarea = asyncio.ensure_future(self.turno_flujo(tid, fid))
            return {"ejecucion_id": eid}
        if nombre == "flujo.estado":
            e = next(iter(self.ejecs.values()), None)
            if e is None:
                return {"en_curso": None}
            pasos = e["flujo"]["pasos"]
            return {"en_curso": {"ejecucion_id": e["id"], "flujo": e["nombre"], "flujo_id": e["fid"],
                                 "pasos": [{"paso_id": p["id"], "titulo": p["titulo"], "estado": e["estados"].get(p["id"], "pendiente")} for p in pasos],
                                 "paso_actual": pasos[e["indice"]]["id"] if e["indice"] < len(pasos) else None, "esperando": e["esperando"]}}
        if nombre == "flujo.cancelar":
            e = next(iter(self.ejecs.values()), None)
            eid = d.get("ejecucion_id")
            if e is None or (isinstance(eid, str) and eid and eid != e["id"]):
                return {"cancelado": False}
            e["tarea"].cancel()
            pasos = e["flujo"]["pasos"]
            if e["indice"] < len(pasos) and e["estados"].get(pasos[e["indice"]]["id"]) == "esperando_confirmacion":
                self.progreso(e, pasos[e["indice"]], "omitido")
            asyncio.get_running_loop().call_later(0.3, self.fin_flujo, e, "cancelado")
            return {"cancelado": True, "ejecucion_id": e["id"]}
        raise LookupError(nombre)


async def probar_v110(j, cmd, hasta, eventos):
    """Autoprueba de la v1.10 (la llama probar() de bus_falso.py). Comprueba la forma del backend real."""
    j.escala_flujo, j.t_agente, j.escala_estudio = 0.02, 0.05, 0.02
    hexid = lambda p, s: re.fullmatch(p + r"-[0-9a-f]{6,32}", s or "") is not None

    async def libre():
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")

    # --- estudio por carpetas ---
    t = (await cmd("texto.enviar", {"texto": "estudia mis carpetas"}))["datos"]["turno_id"]
    s = (await hasta("estudio.solicitud"))["datos"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert hexid("s", s["solicitud_id"]) and isinstance(s["eta_min"], int), s
    rutas = [c["ruta"] for c in s["carpetas"]]
    assert sum(c["n_archivos"] for c in s["carpetas"]) == s["n_archivos"] and {"Documentos", "Descargas"} <= set(rutas), s
    assert [c["ruta"] for c in s["carpetas"] if not c["seleccionada"]] == ["Descargas", "wt-estudio", "Respaldos"], s
    assert all(c.get("motivo") for c in s["carpetas"] if not c["seleccionada"]) and s["preseleccion"] == "defecto"
    assert all(not c["ruta"].startswith(("/", "~")) for c in s["carpetas"]) and all(len(c["proyectos"]) <= 8 for c in s["carpetas"])
    assert s["excluidas_resumen"] and all(re.fullmatch(r"[a-z_]+", x["motivo"]) and x["n"] >= 1 for x in s["excluidas_resumen"])
    for malo in ([], ["/etc"], ["Documentos", "Documentos"], ["NoExiste"]):
        r = await cmd("estudio.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobado": True, "carpetas": malo})
        assert r["tipo"] == "error" and r["datos"]["codigo"] == "invalido", (malo, r)
    r = (await cmd("estudio.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobado": True, "carpetas": ["Documentos", "Universidad"]}))["datos"]
    assert r["iniciado"] is True and 0 < r["eta_min"] < s["eta_min"] and isinstance(r["eta_min"], int) and r["carpetas"] == ["Documentos", "Universidad"], r
    assert r["n_archivos"] == 2310 + 1480 and r["n_proyectos"] == 3, r
    p = (await hasta("estudio.progreso", lambda d: d["fase"] == "extraccion"))["datos"]
    assert p["total"] == 2310 + 1480, p   # solo los archivos de las carpetas elegidas
    assert (await cmd("estudio.cancelar"))["datos"] == {"cancelado": True}
    assert (await hasta("estudio.fin", lambda d: d.get("resultado") == "cancelado"))["datos"].get("motivo") is None
    # formato v1.9 (sin carpetas)
    j.estudio_sin_carpetas = True
    t = (await cmd("texto.enviar", {"texto": "estudia mis carpetas"}))["datos"]["turno_id"]
    s = (await hasta("estudio.solicitud"))["datos"]
    assert "carpetas" not in s and "excluidas_resumen" not in s
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert (await cmd("estudio.responder", {"solicitud_id": s["solicitud_id"], "nonce": s["nonce"], "aprobado": False}))["datos"] == {"iniciado": False}
    j.estudio_sin_carpetas = False

    # --- flujos: crear (entrevista → borrador) ---
    assert (await cmd("flujo.listar"))["datos"] == {"flujos": []}
    assert (await cmd("flujo.estado"))["datos"] == {"en_curso": None}
    t = (await cmd("texto.enviar", {"texto": "Jarvis, crea un flujo para el cierre del día"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "flujo_crear"
    q = (await hasta("turno.pregunta"))["datos"]
    assert q["origen"] == "flujo" and q["caduca_ts"] > time.time(), q
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert (await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "revisar el día, pendientes y un resumen"}))["datos"] == {}
    b = (await hasta("flujo.borrador"))["datos"]
    assert b["flujo"]["nombre"] == "Cierre del día" and len(b["flujo"]["pasos"]) == 5 and b["modo"] == "crear", b
    assert len(b["nonce"]) >= 16 and b["caduca_ts"] > time.time() + 1700 and RE_FLUJO_ID.match(b["flujo_id"]), b
    at = (await hasta("atencion.requerida", lambda d: d["ref_id"] == b["flujo_id"]))["datos"]
    assert at == {"tipo": "flujo.borrador", "ref_id": b["flujo_id"], "titulo": "Revisar flujo «Cierre del día»"}, at
    assert (await cmd("flujo.guardar", {"flujo_id": "otro", "nonce": b["nonce"], "aprobado": True}))["datos"]["codigo"] == "invalido"
    assert (await cmd("flujo.guardar", {"flujo_id": b["flujo_id"], "aprobado": True}))["datos"]["codigo"] == "invalido", "sin nonce"
    assert (await cmd("flujo.guardar", {"flujo_id": b["flujo_id"], "nonce": "x" * 32, "aprobado": True}))["datos"]["codigo"] == "invalido", "nonce erróneo"
    editado = dict(b["flujo"], nombre="Cierre del día (editado)")
    for malo in (dict(editado, pasos=[dict(editado["pasos"][0], accion="borrar_todo")]),
                 dict(editado, pasos=[dict(editado["pasos"][0], instruccion="Usa {cliente}")]),
                 dict(editado, pasos=[dict(editado["pasos"][0], instruccion="Usa {resultado.p2}")]),
                 dict(editado, extra=1)):
        r = await cmd("flujo.guardar", {"flujo_id": b["flujo_id"], "nonce": b["nonce"], "aprobado": True, "flujo": malo})
        assert r["datos"]["codigo"] == "invalido", (malo, r)   # sin quemar el borrador
    r = (await cmd("flujo.guardar", {"flujo_id": b["flujo_id"], "nonce": b["nonce"], "aprobado": True, "flujo": editado}))["datos"]
    assert r == {"guardado": True, "flujo_id": b["flujo_id"]}, r
    await hasta("atencion.resuelta", lambda d: d["ref_id"] == b["flujo_id"])
    assert (await cmd("flujo.guardar", {"flujo_id": b["flujo_id"], "nonce": b["nonce"], "aprobado": True}))["datos"]["codigo"] == "invalido", "un solo uso"
    l = (await cmd("flujo.listar"))["datos"]["flujos"]
    assert [(x["nombre"], x["n_pasos"]) for x in l] == [("Cierre del día (editado)", 5)], l
    f = (await cmd("flujo.leer", {"flujo_id": b["flujo_id"]}))["datos"]
    assert f["flujo_id"] == b["flujo_id"] and f["flujo"]["pasos"][3]["confirmar"] is True and isinstance(f["flujo"]["creado"], str), f
    # descartar otro borrador (respuesta de la entrevista por texto)
    t = (await cmd("texto.enviar", {"texto": "crea un flujo de informe"}))["datos"]["turno_id"]
    await hasta("turno.pregunta")
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    t = (await cmd("texto.enviar", {"texto": "reunir cifras, comparar y una tabla"}))["datos"]["turno_id"]
    b2 = (await hasta("flujo.borrador"))["datos"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    assert (await cmd("flujo.guardar", {"flujo_id": b2["flujo_id"], "nonce": b2["nonce"], "aprobado": False}))["datos"] == {"guardado": False, "flujo_id": b2["flujo_id"]}
    assert len((await cmd("flujo.listar"))["datos"]["flujos"]) == 1

    # --- ejecutar por voz/texto: parámetro, pasos, confirmación y fin ---
    eventos.clear()
    t = (await cmd("texto.enviar", {"texto": "ejecuta mi flujo de cierre del día"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "flujo_ejecutar"
    await hasta("turno.fin", lambda d: d["turno_id"] == t); await libre()
    q = (await hasta("turno.pregunta"))["datos"]
    assert q["opciones"] == ["pagos", "jarvis-personal", "todos"] and q["origen"] == "flujo", q
    est = (await cmd("flujo.estado"))["datos"]["en_curso"]
    assert est["esperando"] == "parametro" and est["paso_actual"] == "p1" and [p["estado"] for p in est["pasos"]] == ["pendiente"] * 5, est
    assert (await cmd("flujo.listar"))["datos"]["en_curso"]["esperando"] == "parametro"
    assert (await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "pagos"}))["datos"] == {}
    pend = [(await hasta("flujo.progreso", lambda d: d["estado"] == "pendiente"))["datos"] for _ in range(5)]
    eid = pend[0]["ejecucion_id"]
    assert hexid("e", eid) and [x["paso_id"] for x in pend] == ["p1", "p2", "p3", "p4", "p5"]
    assert [(x["indice"], x["total"], x["flujo_id"]) for x in pend][:2] == [(1, 5, b["flujo_id"]), (2, 5, b["flujo_id"])], pend
    await hasta("flujo.progreso", lambda d: d["paso_id"] == "p3" and d["estado"] == "hecho")
    await hasta("flujo.progreso", lambda d: d["paso_id"] == "p4" and d["estado"] == "esperando_confirmacion")
    q = (await hasta("turno.pregunta"))["datos"]
    assert q["opciones"] == ["Sí, sigue", "Sáltalo", "Para el flujo"] and q["pregunta"] == "¿Sigo con el paso 4, «Escribir el resumen para el equipo»?", q
    est = (await cmd("flujo.estado"))["datos"]["en_curso"]
    assert est["paso_actual"] == "p4" and est["esperando"] == "confirmar" and est["pasos"][3]["estado"] == "esperando_confirmacion", est
    await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "Sáltalo"})
    await hasta("flujo.progreso", lambda d: d["paso_id"] == "p4" and d["estado"] == "omitido")
    fin = (await hasta("flujo.fin", lambda d: d["ejecucion_id"] == eid))["datos"]
    assert fin["resultado"] == "parcial" and "4. Escribir el resumen para el equipo: omitido" in fin["resumen"], fin
    assert fin["flujo"] == "Cierre del día (editado)" and fin["flujo_id"] == b["flujo_id"] and fin["duracion_s"] >= 0, fin
    assert (await cmd("flujo.estado"))["datos"] == {"en_curso": None}

    # --- ejecutar con el comando (turno propio «flujo»), error de un paso → reintentar; cancelar ---
    j.flujos["informe-semanal-de-ventas"] = dict(FLUJO_INFORME)
    assert (await cmd("flujo.ejecutar", {"flujo_id": "no-existe"}))["datos"]["codigo"] == "invalido"
    r = (await cmd("flujo.ejecutar", {"flujo_id": "informe-semanal-de-ventas"}))["datos"]
    assert hexid("e", r["ejecucion_id"]) and list(r) == ["ejecucion_id"], r
    ti = (await hasta("turno.inicio", lambda d: d["activacion"] == "flujo"))["datos"]["turno_id"]
    q = (await hasta("turno.pregunta"))["datos"]
    assert q["turno_id"] == ti and q["origen"] == "flujo"
    assert (await cmd("flujo.ejecutar", {"flujo_id": "informe-semanal-de-ventas"}))["datos"]["codigo"] == "ocupado"
    await hasta("turno.fin", lambda d: d["turno_id"] == ti); await libre()
    await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "la semana pasada"})
    e = (await hasta("flujo.progreso", lambda d: d["ejecucion_id"] == r["ejecucion_id"] and d["paso_id"] == "p2" and d["estado"] == "error"))["datos"]
    assert e["detalle"] == "plazo", e
    q = (await hasta("turno.pregunta"))["datos"]
    assert q["opciones"] == ["Reintentar", "Saltar", "Parar"], q
    await cmd("pregunta.responder", {"pregunta_id": q["pregunta_id"], "respuesta": "Reintentar"})
    await hasta("flujo.progreso", lambda d: d["paso_id"] == "p2" and d["estado"] == "hecho")
    assert (await hasta("flujo.fin", lambda d: d["ejecucion_id"] == r["ejecucion_id"]))["datos"]["resultado"] == "ok"
    r = (await cmd("flujo.ejecutar", {"flujo_id": "informe-semanal-de-ventas"}))["datos"]
    await hasta("turno.pregunta")
    assert (await cmd("flujo.cancelar", {"ejecucion_id": "e-000000"}))["datos"] == {"cancelado": False}
    assert (await cmd("flujo.cancelar", {"ejecucion_id": r["ejecucion_id"]}))["datos"] == {"cancelado": True, "ejecucion_id": r["ejecucion_id"]}
    assert (await hasta("flujo.fin", lambda d: d["ejecucion_id"] == r["ejecucion_id"]))["datos"]["resultado"] == "cancelado"
    assert (await cmd("flujo.cancelar", {}))["datos"] == {"cancelado": False}
    await libre()

    # --- borrar en dos fases (solicitud con nonce + atencion) ---
    r = await cmd("flujo.borrar", {"flujo_id": "informe-semanal-de-ventas"})
    assert r["tipo"] == "resp" and r["datos"]["pendiente"] is True and hexid("s", r["datos"]["solicitud_id"]), r
    sol = (await hasta("flujo.borrar.solicitud"))["datos"]
    assert sol["solicitud_id"] == r["datos"]["solicitud_id"] and sol["flujo_id"] == "informe-semanal-de-ventas" and sol["nombre"] == "Informe semanal de ventas"
    assert len(sol["nonce"]) >= 16 and 500 < sol["caduca_ts"] - time.time() <= 600.01, sol
    at = (await hasta("atencion.requerida", lambda d: d["ref_id"] == sol["solicitud_id"]))["datos"]
    assert at == {"tipo": "flujo.borrar.solicitud", "ref_id": sol["solicitud_id"], "titulo": "Borrar flujo «Informe semanal de ventas»"}, at
    assert (await cmd("flujo.borrar", {"solicitud_id": sol["solicitud_id"], "nonce": "x" * 32, "aprobado": True}))["datos"]["codigo"] == "invalido"
    assert (await cmd("flujo.borrar", {"solicitud_id": sol["solicitud_id"], "nonce": sol["nonce"], "aprobado": True}))["datos"] == {"borrado": True, "flujo_id": "informe-semanal-de-ventas"}
    await hasta("atencion.resuelta", lambda d: d["ref_id"] == sol["solicitud_id"])
    assert (await cmd("flujo.borrar", {"solicitud_id": sol["solicitud_id"], "nonce": sol["nonce"], "aprobado": True}))["datos"]["codigo"] == "invalido", "un solo uso"
    assert (await cmd("flujo.leer", {"flujo_id": "informe-semanal-de-ventas"}))["datos"]["codigo"] == "invalido"
    # rechazar el borrado: el flujo sigue
    await cmd("flujo.borrar", {"flujo_id": b["flujo_id"]})
    sol = (await hasta("flujo.borrar.solicitud", lambda d: d["flujo_id"] == b["flujo_id"]))["datos"]
    assert (await cmd("flujo.borrar", {"solicitud_id": sol["solicitud_id"], "nonce": sol["nonce"], "aprobado": False}))["datos"] == {"borrado": False, "flujo_id": b["flujo_id"]}
    assert len((await cmd("flujo.listar"))["datos"]["flujos"]) == 1
    print("bus_falso v1.10: autoprueba OK (carpetas del estudio, flujos: crear, guardar con nonce, descartar, ejecutar, estado, confirmar, error, cancelar, borrar en dos fases)")
