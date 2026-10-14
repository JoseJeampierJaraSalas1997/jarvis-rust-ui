"""v1.12 del bus FALSO (contrato app-v1 §v1.12): tareas del agente en segundo plano.

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). No ejecuta nada de verdad ni escribe en disco.

· Router: «investiga …», «averigua …», «compara …», «… en segundo plano» → vía tarea_agente que NO bloquea el turno: turno.intencion,
  tarea.inicio {tarea_id "k-<hex>", titulo, tipo:"agente", turno_id (aditivo; --tarea-sin-turno lo quita), inicio_ts (aditivo)},
  «Lo hago en segundo plano y te aviso cuando termine.» (en reunión, sin voz) y turno.fin ok al momento: el turno queda libre.
  Variantes por texto: «… que falla» → resultado error (memory falla dos veces); «… colgada» / «… tiempo agotado» → el agente deja de
  dar señales y llega tiempo_agotado; «… rápida» / «ordena …» → tarea corta sin respuesta larga. La normal («lenta», ~13 s a escala 1)
  pasa por preparando → herramientas (web_search, web_extract) → reintentando (corte de conexión, reintento 1/1) → web_search →
  redactando → ok con resumen y texto_completo largo (markdown) + atencion.requerida {tipo:"tarea.fin", ref_id: tarea_id, titulo}.
· Una a la vez; cola de ≤ 3: las siguientes reciben tarea.inicio y tarea.progreso {fase:"en_cola"} hasta que les toca (la cuarta en
  espera se rechaza en el propio turno, sin tarea). tarea.progreso {tarea_id, fase, herramienta?, detalle?} como mucho 1/s.
· tarea.fin {tarea_id, resultado ok|error|cancelada|tiempo_agotado, resumen, texto_completo?, duracion_s (aditivo)}. Al terminar,
  Jarvis «diría» el resumen (aquí solo el log: «resumen hablado» o «en silencio (reunión)»).
· tarea.listar {} → {en_curso: [{tarea_id, titulo, tipo, estado en_curso|en_cola, fase, herramienta?, detalle?, inicio_ts, turno_id}],
  recientes: [{tarea_id, titulo, tipo, resultado, resumen, texto_completo?, inicio_ts, fin_ts, duracion_s}] (≤ 10, la más reciente
  primero)}. tarea.cancelar {tarea_id} → {cancelada:true} y luego tarea.fin cancelada; id desconocido o ya terminada → invalido.
  --con-tareas arranca con 3 recientes (ok con respuesta, error y tiempo agotado); --tarea-en-curso arranca con una tarea lenta ya en
  marcha (sin turno, como si viniera de antes de abrir la app). --escala-tarea F acelera o frena los pasos.
"""
import asyncio, secrets, time

RESPUESTA_GPUS = """## Tarjetas gráficas de segunda mano (≤ 300 €)

Revisé **6 anuncios** en 3 tiendas y 2 foros. Las que merecen la pena:

| Modelo | Precio | Estado | Dónde |
|---|---|---|---|
| RTX 3060 12 GB | 215 € | buen estado, 14 meses de uso | tienda A |
| RX 6700 XT | 260 € | con factura, sin garantía | foro B |
| RTX 3070 | 295 € | minada 6 meses (ojo) | tienda C |

### Recomendación
1. La **RTX 3060 12 GB** es la más segura: precio bajo y memoria suficiente para modelos locales pequeños.
2. La **RX 6700 XT** rinde más en juegos, pero en IA local tendrás menos soporte.

> Datos del bus falso: no se consultó ninguna web de verdad.

Fuentes: tienda-a.example/rtx3060 · foro-b.example/hilo/6700xt · tienda-c.example/3070
""" + "\n".join(f"- Nota {i}: detalle adicional de la comparación para que la respuesta sea larga." for i in range(1, 9))

# (segundos, datos de tarea.progreso | ("fin", resultado, resumen, texto)) — a escala 1
GUIONES = {
    "lenta": [(0.6, {"fase": "preparando"}), (1.6, {"fase": "herramienta", "herramienta": "web_search", "detalle": "buscando: tarjetas gráficas segunda mano"}),
              (2.2, {"fase": "herramienta", "herramienta": "web_extract", "detalle": "leyendo 3 anuncios"}),
              (1.8, {"fase": "reintentando", "detalle": "se cortó la conexión con el agente; reintento 1 de 1"}),
              (1.6, {"fase": "herramienta", "herramienta": "web_search", "detalle": "buscando: rx 6700 xt precio"}),
              (2.0, {"fase": "redactando"}),
              (2.6, ("fin", "ok", "Encontré 3 tarjetas por debajo de 300 €; la más segura es una RTX 3060 de 12 GB a 215 €.", RESPUESTA_GPUS))],
    "rapida": [(0.5, {"fase": "preparando"}), (1.2, {"fase": "herramienta", "herramienta": "search_files", "detalle": "Descargas"}),
               (1.4, {"fase": "herramienta", "herramienta": "patch"}),
               (1.0, ("fin", "ok", "Ordené 12 archivos de Descargas en 3 carpetas.", None))],
    "error": [(0.6, {"fase": "preparando"}), (1.4, {"fase": "herramienta", "herramienta": "memory", "detalle": "error"}),
              (1.2, {"fase": "reintentando", "detalle": "la herramienta memory falló; reintento 1 de 1"}),
              (1.2, {"fase": "herramienta", "herramienta": "memory", "detalle": "error"}),
              (0.8, ("fin", "error", "La herramienta de memoria falló dos veces y no pude guardar las notas.", None))],
    "tiempo": [(0.6, {"fase": "preparando"}), (1.4, {"fase": "herramienta", "herramienta": "browser_navigate", "detalle": "abriendo la página del banco"}),
               (4.0, ("fin", "tiempo_agotado", "PlazoAgotado: 180 s sin eventos de Hermes", None))],
}
FRASE_TAREA = "Lo hago en segundo plano y te aviso cuando termine."
MAX_COLA, MAX_RECIENTES = 3, 10


def guion_de(low):
    if "falla" in low or "con error" in low:
        return "error"
    if "colgada" in low or "tiempo agotado" in low or "se cuelga" in low:
        return "tiempo"
    if "rápida" in low or "rapida" in low or low.startswith("ordena"):
        return "rapida"
    return "lenta"


def titulo_tarea(texto):
    t = texto.strip().rstrip(".?!")
    for pre in ("jarvis,", "jarvis", "por favor,", "por favor"):
        if t.lower().startswith(pre):
            t = t[len(pre):].strip()
    for suf in (" en segundo plano",):
        if t.lower().endswith(suf):
            t = t[:-len(suf)]
    t = t[:1].upper() + t[1:]
    return t if len(t) <= 80 else t[:79] + "…"


class V112:
    """Estado y comandos v1.12 (mixin de Jarvis en bus_falso.py)."""

    def iniciar_v112(self, con_tareas=False, escala_tarea=1.0, tarea_sin_turno=False, tarea_en_curso=False):
        self.tareas, self.cola_tareas, self.tarea_activa, self.tareas_fin = {}, [], None, []
        self.escala_tarea, self.tarea_sin_turno = escala_tarea, tarea_sin_turno
        if con_tareas:
            ahora = time.time()
            for i, (titulo, res, resumen, texto, hace, dur) in enumerate([
                    ("Resumir los correos del proveedor", "ok", "Son 4 correos: piden adelantar la entrega al jueves y confirmar el precio.",
                     "## Correos del proveedor\n\n1. **Entrega**: quieren adelantarla al jueves.\n2. **Precio**: piden confirmar la tarifa 2027.\n", 3600 * 2, 74),
                    ("Comparar planes de fibra", "error", "Hermes no pudo abrir la web de la operadora (página caída).", None, 3600 * 5, 41),
                    ("Revisar el informe trimestral", "tiempo_agotado", "", None, 86400 + 600, 182)]):
                k = f"k-{secrets.token_hex(4)}"
                self.tareas_fin.append({"tarea_id": k, "titulo": titulo, "tipo": "agente", "resultado": res, "resumen": resumen,
                                        **({"texto_completo": texto} if texto else {}), "inicio_ts": round(ahora - hace - dur, 3),
                                        "fin_ts": round(ahora - hace, 3), "duracion_s": dur})
        if tarea_en_curso:
            self.crear_tarea(None, "Investiga los precios de tarjetas gráficas de segunda mano", "lenta")

    # ---------- tareas ----------
    def crear_tarea(self, tid, texto, guion, extra=None, titulo=None, pasos=None, correr=None, antes=None):
        """extra (v1.13): campos aditivos de la tarea (via, especialista, especialistas) que viajan en inicio, fin y listar;
        pasos: guion propio [(s, progreso | ("fin", …))] en vez de GUIONES[guion]; correr (v1.18): corrutina propia (t) → … en vez del
        guion (el análisis en segundo plano); antes(k) (v1.18): se llama con el id antes de publicar nada."""
        k = f"k-{secrets.token_hex(4)}"
        t = {"tarea_id": k, "titulo": titulo or titulo_tarea(texto), "tipo": "agente", "estado": "en_cola", "fase": "en_cola", "herramienta": None,
             "detalle": None, "inicio_ts": round(time.time(), 3), "turno_id": tid, "guion": guion, "task": None, "t0": time.monotonic(),
             "efectos": False, "extra": dict(extra or {}), "pasos": pasos, "correr": correr}
        self.tareas[k] = t
        if antes:
            antes(k)
        d = {"tarea_id": k, "titulo": t["titulo"], "tipo": "agente", "inicio_ts": t["inicio_ts"], **t["extra"]}
        if tid and not self.tarea_sin_turno:
            d["turno_id"] = tid
        self.pub("tarea.inicio", d)
        self.log(f"tarea.inicio {k} guion={guion} turno={tid}")
        if self.tarea_activa is None:
            self.empezar_tarea(t)
        else:
            self.cola_tareas.append(k)
            self.pub("tarea.progreso", {"tarea_id": k, "fase": "en_cola"})
        return t

    def empezar_tarea(self, t):
        self.tarea_activa = t["tarea_id"]
        t.update(estado="en_curso", fase="iniciando", inicio_ts=round(time.time(), 3), t0=time.monotonic())
        t["task"] = asyncio.ensure_future(t["correr"](t) if t.get("correr") else self.correr_tarea(t))

    async def correr_tarea(self, t):
        k = t["tarea_id"]
        try:
            for seg, paso in (t["pasos"] or GUIONES[t["guion"]]):
                await asyncio.sleep(max(seg * self.escala_tarea, 0.01))
                if isinstance(paso, tuple):
                    _, res, resumen, texto = paso
                    self.terminar_tarea(t, res, resumen, texto)
                    return
                t.update(fase=paso["fase"], herramienta=paso.get("herramienta"), detalle=paso.get("detalle"))
                if paso.get("especialista"):
                    t["extra"]["especialista"] = paso["especialista"]   # v1.13: en la mesa, el que habla ahora
                elif paso.get("especialistas"):
                    t["extra"].pop("especialista", None)              # v1.13: la síntesis (ya no habla nadie)
                self.pub("tarea.progreso", dict(paso, tarea_id=k))
        except asyncio.CancelledError:
            pass

    def terminar_tarea(self, t, resultado, resumen, texto=None):
        k = t["tarea_id"]
        if k not in self.tareas:
            return
        del self.tareas[k]
        if k in self.cola_tareas:
            self.cola_tareas.remove(k)
        dur = round(time.monotonic() - t["t0"], 1) if t["estado"] == "en_curso" else 0.0
        fin = {"tarea_id": k, "resultado": resultado, "resumen": resumen, "duracion_s": dur, "titulo": t["titulo"],
               **{c: v for c, v in t["extra"].items() if c in ("especialista", "especialistas", "artefacto_id", "informe_ruta")}}   # v1.18: el informe
        if texto:
            fin["texto_completo"] = texto
        self.pub("tarea.fin", fin)
        if hasattr(self, "al_terminar_tarea"):
            self.al_terminar_tarea(t, resultado)   # v1.13: nodos de tarea del especialista en el grafo
        self.tareas_fin.insert(0, {"tarea_id": k, "titulo": t["titulo"], "tipo": t["tipo"], "resultado": resultado, "resumen": resumen, **t["extra"],
                                   **({"texto_completo": texto} if texto else {}), "inicio_ts": t["inicio_ts"],
                                   "fin_ts": round(time.time(), 3), "duracion_s": dur})
        del self.tareas_fin[MAX_RECIENTES:]
        self.log(f"tarea.fin {k} {resultado} ({dur} s) — resumen {'en silencio (reunión)' if self.reu else 'hablado'}")
        if resultado == "ok" and texto and len(texto) > 700:
            self.pub("atencion.requerida", {"tipo": "tarea.fin", "ref_id": k, "titulo": f"Tarea lista: {t['titulo']}"})
        if self.tarea_activa == k:
            self.tarea_activa = None
            if self.cola_tareas:
                self.empezar_tarea(self.tareas[self.cola_tareas.pop(0)])

    async def turno_tarea(self, tid, texto, guion):
        """El turno responde al instante y queda libre; la tarea sigue sola."""
        try:
            self.set_estado("pensando")
            self.pub("turno.intencion", {"turno_id": tid, "via": "tarea_agente"})
            await asyncio.sleep(0.4)
            if len(self.cola_tareas) >= MAX_COLA:
                frases = ["Ya tengo tres tareas esperando.", "Te aviso cuando acabe alguna y me la vuelves a pedir."]
            else:
                t = self.crear_tarea(tid, texto, guion)
                frases = [FRASE_TAREA] if t["estado"] == "en_curso" else ["La pongo en cola: empiezo cuando termine la que está en marcha."]
            silencio = self.reu is not None
            if not silencio:
                self.set_estado("hablando")
            for i, o in enumerate(frases):
                if silencio:
                    self.pub("turno.oracion", {"turno_id": tid, "idx": i, "texto": o, "hablada": False})
                else:
                    self.pub("turno.oracion", {"turno_id": tid, "idx": i, "texto": o})
                    await self.envelope(tid, i, 0.4 + 0.02 * len(o))
            self.pub("turno.respuesta", {"turno_id": tid, "texto_completo": " ".join(frases), "hablado": "" if silencio else " ".join(frases)})
            self.pub("turno.fin", {"turno_id": tid, "resultado": "ok"})
            self.set_estado("inactivo")
        except asyncio.CancelledError:
            pass

    # ---------- router y comandos ----------
    def router_v112(self, tid, texto):
        low = texto.lower()
        if not (low.startswith(("investiga", "averigua", "compara", "ordena", "jarvis, investiga")) or "segundo plano" in low
                or "tarea lenta" in low or "tarea que falla" in low or "tarea colgada" in low or "tarea rápida" in low):
            return None
        g = guion_de(low)
        self.log(f"router {tid}: tarea_agente en segundo plano ({g})")
        return self.turno_tarea(tid, texto, g)

    def cmd_v112(self, nombre, d):
        if not nombre.startswith("tarea."):
            return None
        d = d if isinstance(d, dict) else {}
        if nombre == "tarea.listar":
            en_curso = []
            for k in ([self.tarea_activa] if self.tarea_activa else []) + self.cola_tareas:
                t = self.tareas[k]
                x = {"tarea_id": k, "titulo": t["titulo"], "tipo": t["tipo"], "estado": t["estado"], "fase": t["fase"], "inicio_ts": t["inicio_ts"],
                     **t["extra"]}
                for c in ("herramienta", "detalle", "turno_id"):
                    if t.get(c) and not (c == "turno_id" and self.tarea_sin_turno):
                        x[c] = t[c]
                en_curso.append(x)
            return True, {"en_curso": en_curso, "recientes": [dict(x) for x in self.tareas_fin]}
        if nombre == "tarea.cancelar":
            k = d.get("tarea_id")
            if not isinstance(k, str) or not k:
                return False, ("invalido", "falta tarea_id")
            t = self.tareas.get(k)
            if t is None:
                return False, ("invalido", "la tarea no existe o ya terminó")
            if t["task"]:
                t["task"].cancel()
            seg = time.monotonic() - t["t0"]
            resumen = (f"La cancelaste a los {int(seg)} s; no llegué a cambiar nada." if t["estado"] == "en_curso"
                       else "La cancelaste mientras esperaba en la cola.")
            self.log(f"tarea.cancelar {k}")
            asyncio.get_running_loop().call_soon(self.terminar_tarea, t, "cancelada", resumen)
            return True, {"cancelada": True}
        return False, ("desconocido", f"comando {nombre} no disponible en el bus falso")


async def probar_v112(j, cmd, hasta, eventos):
    """Autoprueba de la v1.12 (la llama probar() de bus_falso.py)."""
    j.escala_tarea = 0.8   # la primera dura lo bastante para encolar otra mientras sigue
    import re
    es_k = lambda s: re.fullmatch(r"k-[0-9a-f]{8}", s or "") is not None

    async def libre():
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")

    # tarea lenta: el turno responde al momento y queda libre
    t = (await cmd("texto.enviar", {"texto": "Investiga los precios de tarjetas gráficas de segunda mano en segundo plano"}))["datos"]["turno_id"]
    assert (await hasta("turno.intencion", lambda d: d["turno_id"] == t))["datos"]["via"] == "tarea_agente"
    ini = (await hasta("tarea.inicio"))["datos"]
    assert es_k(ini["tarea_id"]) and ini["turno_id"] == t and ini["tipo"] == "agente" and ini["titulo"].startswith("Investiga los precios"), ini
    assert (await hasta("turno.oracion", lambda d: d["turno_id"] == t))["datos"]["texto"] == "Lo hago en segundo plano y te aviso cuando termine."
    await hasta("turno.fin", lambda d: d["turno_id"] == t and d["resultado"] == "ok"); await libre()
    k1 = ini["tarea_id"]
    # mientras sigue, Jarvis atiende otro turno y encola una segunda tarea
    t2 = (await cmd("texto.enviar", {"texto": "hola"}))["datos"]["turno_id"]
    await hasta("turno.fin", lambda d: d["turno_id"] == t2); await libre()
    t3 = (await cmd("texto.enviar", {"texto": "Compara dos portátiles en segundo plano"}))["datos"]["turno_id"]
    k2 = (await hasta("tarea.inicio", lambda d: d["turno_id"] == t3))["datos"]["tarea_id"]
    await hasta("tarea.progreso", lambda d: d["tarea_id"] == k2 and d["fase"] == "en_cola")
    await hasta("turno.fin", lambda d: d["turno_id"] == t3); await libre()
    ls = (await cmd("tarea.listar"))["datos"]
    assert [x["tarea_id"] for x in ls["en_curso"]] == [k1, k2] and [x["estado"] for x in ls["en_curso"]] == ["en_curso", "en_cola"], ls
    # cancelar la que espera en la cola
    assert (await cmd("tarea.cancelar", {"tarea_id": k2}))["datos"] == {"cancelada": True}
    f2 = (await hasta("tarea.fin", lambda d: d["tarea_id"] == k2))["datos"]
    assert f2["resultado"] == "cancelada" and "cola" in f2["resumen"], f2
    assert (await cmd("tarea.cancelar", {"tarea_id": k2}))["datos"]["codigo"] == "invalido"
    assert (await cmd("tarea.cancelar", {}))["datos"]["codigo"] == "invalido"
    j.escala_tarea = 0.04
    # la primera termina bien, con respuesta larga y aviso de atención
    await hasta("tarea.progreso", lambda d: d["tarea_id"] == k1 and d["fase"] == "reintentando")
    f1 = (await hasta("tarea.fin", lambda d: d["tarea_id"] == k1))["datos"]
    assert f1["resultado"] == "ok" and f1["texto_completo"].startswith("## Tarjetas") and f1["duracion_s"] > 0, f1
    a = (await hasta("atencion.requerida", lambda d: d["ref_id"] == k1))["datos"]
    assert a["tipo"] == "tarea.fin" and a["titulo"].startswith("Tarea lista"), a
    # error, tiempo agotado y cancelada en curso
    for texto, res in (("Investiga algo con la tarea que falla", "error"), ("Investiga la página del banco, tarea colgada", "tiempo_agotado")):
        tt = (await cmd("texto.enviar", {"texto": texto}))["datos"]["turno_id"]
        k = (await hasta("tarea.inicio", lambda d: d["turno_id"] == tt))["datos"]["tarea_id"]
        await hasta("turno.fin", lambda d: d["turno_id"] == tt); await libre()
        f = (await hasta("tarea.fin", lambda d: d["tarea_id"] == k))["datos"]
        assert f["resultado"] == res and f["resumen"] and "texto_completo" not in f, f
    tt = (await cmd("texto.enviar", {"texto": "Investiga otra vez las gráficas"}))["datos"]["turno_id"]
    k = (await hasta("tarea.inicio", lambda d: d["turno_id"] == tt))["datos"]["tarea_id"]
    await hasta("tarea.progreso", lambda d: d["tarea_id"] == k and d.get("herramienta") == "web_search")
    assert (await cmd("tarea.cancelar", {"tarea_id": k}))["datos"] == {"cancelada": True}
    assert (await hasta("tarea.fin", lambda d: d["tarea_id"] == k))["datos"]["resultado"] == "cancelada"
    await hasta("turno.fin", lambda d: d["turno_id"] == tt); await libre()
    re_ = (await cmd("tarea.listar"))["datos"]
    assert re_["en_curso"] == [] and [x["resultado"] for x in re_["recientes"][:5]] == ["cancelada", "tiempo_agotado", "error", "ok", "cancelada"], re_
    assert all(x["fin_ts"] >= x["inicio_ts"] for x in re_["recientes"])
    print("bus_falso v1.12: autoprueba OK (tareas en segundo plano: turno libre, cola, cancelar en cola y en curso, ok con respuesta larga y atención, error, tiempo agotado, listar)")
