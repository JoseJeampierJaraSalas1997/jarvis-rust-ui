"""v1.11 del bus FALSO (contrato app-v1 §v1.11): palabra «Jarvis» entrenada con la voz del usuario.

Lo usa bus_falso.py como mixin de su clase Jarvis (no se ejecuta solo). No graba ni escribe nada en disco: las «muestras» son
contadores en memoria.

· palabra.grabacion.iniciar {} → {sesion_id "pal-N", pasos [{indice, tipo positivo|negativo, texto, repeticiones, consejo}], total}
  con los pasos del contrato: «Jarvis» normal ×10, bajito ×6, rápido ×6, lejos (~2 m) ×6, «Hola Jarvis» ×6, «Jarvis, <orden>» ×8
  (órdenes variadas en el texto) y 2 negativos (lectura de un párrafo con confusores ~40 s; habla libre 30 s), 1 repetición cada uno.
  `total` = nº de grabaciones. ocupado si hay un turno, un enrolamiento o un entrenamiento en curso.
· Durante la grabación, escucha.ptt abre/cierra cada repetición (sin turno, sin STT): estado escuchando → pensando → inactivo y
  palabra.grabacion.muestra {sesion_id, indice, repeticion, ok, motivo?}. Escala de pruebas: positivo < t_sin_voz → sin_voz,
  > 6 s → muy_larga; negativo < t_largo → muy_corta. La 2.ª repetición del paso 2 falla una vez (sin_voz) y el primer negativo
  falla una vez si es corto. Al terminar: palabra.grabacion.fin {sesion_id, n_positivos, n_negativos_s}.
  palabra.grabacion.cancelar {sesion_id} (best-effort, fuera del contrato) → {cancelado}.
· palabra.entrenar {} → {trabajo_id "ent-N"} (invalido sin muestras; ocupado si ya entrena o graba); eventos palabra.entrenamiento
  {fase, progreso 0..1, trabajo_id} (preparando, caracteristicas, aumentos, entrenando, validando, exportando) y palabra.modelo
  {ok, metricas {recall_holdout, falsos_h, umbral}, activable, trabajo_id}. --palabra-no-activable → recall 0,72 y 1,4 falsos/h.
· palabra.muestras.borrar {} → {borradas: n} (ocupado mientras graba o entrena); el modelo entrenado se conserva.
· palabra.estado {} (PROPUESTO, fuera del contrato v1.11) → {modelo, muestras, entrenando}.
· despertar.estado {} → {activo, detector "propio"|"vosk"|null, disponible}; despertar.set {activo} → {activo}: con un modelo
  activable el detector pasa a "propio".
  --con-palabra arranca con muestras y un modelo activable ya entrenado (sin activar). --escala-palabra F acelera el entrenamiento.
"""
import asyncio, time

ORDENES = ["apaga la luz", "¿qué hora es?", "pon música", "abre el correo", "recuérdame llamar a mamá", "busca el clima de mañana",
           "para", "sube el volumen"]
PARRAFO_NEGATIVO = (
    "Ayer Javier me escribió para decirme que el archivo del servicio técnico ya estaba listo. Harvey, el árbitro del partido "
    "del sábado, también pasó por el jardín a dejar unas cajas. Le dije que ya revisé las facturas y que harías tú la "
    "transferencia el lunes, porque el servidor del banco no respondía. Después fuimos a comprar jarras, un par de servilletas "
    "y arvejas para el almuerzo; Marvin dice que el servicio de reparto llega tarde, pero que sirve igual.")
CONSIGNA_LIBRE = "Habla 30 segundos de lo que quieras: qué hiciste hoy, qué tienes pendiente o qué piensas comer. Solo evita decir «Jarvis»."
FASES_ENTRENO = [("preparando", 0.04), ("caracteristicas", 0.18), ("caracteristicas", 0.32), ("aumentos", 0.46), ("entrenando", 0.6),
                 ("entrenando", 0.72), ("entrenando", 0.84), ("validando", 0.92), ("exportando", 0.98)]
METRICAS_OK = {"recall_holdout": 0.92, "falsos_h": 0.22, "umbral": 0.63}
METRICAS_MAL = {"recall_holdout": 0.72, "falsos_h": 1.4, "umbral": 0.55}


def pasos_palabra(corto=False):
    r = (lambda n: 2) if corto else (lambda n: n)
    p = [
        {"tipo": "positivo", "texto": "Jarvis", "repeticiones": r(10), "consejo": "Con tu voz normal, como si me llamaras desde tu silla."},
        {"tipo": "positivo", "texto": "Jarvis", "repeticiones": r(6), "consejo": "Bajito, casi susurrando, como si alguien durmiera cerca."},
        {"tipo": "positivo", "texto": "Jarvis", "repeticiones": r(6), "consejo": "Rápido, sin pausa, como cuando tienes prisa."},
        {"tipo": "positivo", "texto": "Jarvis", "repeticiones": r(6), "consejo": "Aléjate ~2 m del micrófono y llámame con voz normal."},
        {"tipo": "positivo", "texto": "Hola Jarvis", "repeticiones": r(6), "consejo": "Natural, como un saludo."},
        {"tipo": "positivo", "texto": "Jarvis, " + " · ".join(ORDENES), "repeticiones": r(8),
         "consejo": "Di «Jarvis» y una orden corta; usa una distinta en cada repetición."},
        {"tipo": "negativo", "texto": PARRAFO_NEGATIVO, "repeticiones": 1, "consejo": "Léelo a tu ritmo, unos 40 segundos. No digas «Jarvis».",
         "duracion_s": 40},
        {"tipo": "negativo", "texto": CONSIGNA_LIBRE, "repeticiones": 1, "consejo": "Unos 30 segundos de habla natural.", "duracion_s": 30},
    ]
    return [dict(x, indice=k + 1) for k, x in enumerate(p)]


class V111:
    """Estado y comandos v1.11 (mixin de Jarvis en bus_falso.py)."""

    def iniciar_v111(self, con_palabra=False, palabra_no_activable=False, escala_palabra=1.0, palabra_corta=False):
        self.pal, self.n_pal, self.n_ent, self.pal_tarea = None, 0, 0, None
        self.pal_no_activable, self.escala_palabra, self.palabra_corta = palabra_no_activable, escala_palabra, palabra_corta
        self.pal_muestras = {"n_positivos": 42, "n_negativos_s": 70.0} if con_palabra else None
        self.pal_modelo = {"ok": True, "metricas": dict(METRICAS_OK), "activable": True} if con_palabra else None
        self.despertar = {"activo": False, "detector": "vosk", "disponible": True}

    def entrenando(self):
        return self.pal_tarea is not None and not self.pal_tarea.done()

    def detector(self):
        return "propio" if self.pal_modelo and self.pal_modelo.get("activable") else "vosk"

    # ---------- escucha.ptt durante la grabación guiada ----------
    def ptt_palabra(self):
        e = self.pal
        if self.grabando_desde is None:
            if self.ocupado():
                return False, ("ocupado", "Jarvis está pensando o hablando")
            self.grabando_desde = time.monotonic()
            self.set_estado("escuchando", "grabando")
            return True, {"grabando": True}
        dur, self.grabando_desde = time.monotonic() - self.grabando_desde, None
        paso = e["pasos"][e["i"]]
        i, rep, neg = paso["indice"], e["rep"], paso["tipo"] == "negativo"
        base = {"sesion_id": e["sesion"], "indice": i, "repeticion": rep}
        if neg and dur < self.t_largo:
            m = dict(base, ok=False, motivo="muy_corta")
        elif not neg and dur < self.t_sin_voz:
            m = dict(base, ok=False, motivo="sin_voz")
        elif not neg and dur > 6.0:
            m = dict(base, ok=False, motivo="muy_larga")
        elif i == 2 and rep == 2 and not e["fallo"]:
            e["fallo"] = True
            m = dict(base, ok=False, motivo="sin_voz")
        else:
            m = dict(base, ok=True)
        evs = [("palabra.grabacion.muestra", m)]
        if m["ok"]:
            if neg:
                e["neg_s"] += round(dur * 20, 1)      # escala de pruebas: 1 s de grabación ≈ 20 s de habla
            else:
                e["pos"] += 1
            e["rep"] += 1
            if e["rep"] > paso["repeticiones"]:
                e["i"], e["rep"] = e["i"] + 1, 1
            if e["i"] >= len(e["pasos"]):
                self.pal = None
                self.pal_muestras = {"n_positivos": e["pos"], "n_negativos_s": e["neg_s"]}
                evs.append(("palabra.grabacion.fin", {"sesion_id": e["sesion"], "n_positivos": e["pos"], "n_negativos_s": e["neg_s"]}))
        self.log(f"palabra paso {i} rep {rep} ({dur:.1f} s) -> {'ok' if m['ok'] else m['motivo']}")
        self.set_estado("pensando", "palabra")
        self.tarea = asyncio.ensure_future(self.luego(0.5 if neg else 0.25, *evs, ("estado.cambio", {"estado": "inactivo", "motivo": "palabra"})))
        return True, {"grabando": False}

    async def entrenar_palabra(self, tid):
        try:
            for fase, prog in FASES_ENTRENO:
                await asyncio.sleep(0.9 * self.escala_palabra)
                self.pub("palabra.entrenamiento", {"fase": fase, "progreso": prog, "trabajo_id": tid})
            await asyncio.sleep(0.8 * self.escala_palabra)
            mal = self.pal_no_activable
            self.pal_modelo = {"ok": True, "metricas": dict(METRICAS_MAL if mal else METRICAS_OK), "activable": not mal}
            self.pub("palabra.modelo", dict(self.pal_modelo, trabajo_id=tid))
            self.log(f"palabra.modelo {tid} activable={not mal}")
        except asyncio.CancelledError:
            pass

    def cmd_v111(self, nombre, d):
        if not (nombre.startswith("palabra.") or nombre.startswith("despertar.")):
            return None
        d = d if isinstance(d, dict) else {}
        if nombre == "palabra.grabacion.iniciar":
            if self.pal:
                return False, ("ocupado", "ya hay una grabación de la palabra en curso")
            if self.ocupado() or self.grabando_desde is not None or self.enr or self.entrenando():
                return False, ("ocupado", "hay un turno, un enrolamiento o un entrenamiento en curso")
            self.n_pal += 1
            pasos = pasos_palabra(self.palabra_corta)
            self.pal = {"sesion": f"pal-{self.n_pal}", "pasos": pasos, "i": 0, "rep": 1, "fallo": False, "pos": 0, "neg_s": 0.0}
            self.log(f"palabra.grabacion.iniciar {self.pal['sesion']}")
            return True, {"sesion_id": self.pal["sesion"], "pasos": pasos, "total": sum(p["repeticiones"] for p in pasos)}
        if nombre == "palabra.grabacion.cancelar":
            if self.pal and d.get("sesion_id") == self.pal["sesion"]:
                self.log(f"palabra.grabacion.cancelar {self.pal['sesion']}")
                self.pal = None
                if self.grabando_desde is not None:
                    self.grabando_desde = None
                    self.set_estado("inactivo", "cancelado")
                return True, {"cancelado": True}
            return True, {"cancelado": False}
        if nombre == "palabra.entrenar":
            if self.entrenando() or self.pal:
                return False, ("ocupado", "ya hay un entrenamiento o una grabación en curso")
            if not self.pal_muestras or not self.pal_muestras["n_positivos"]:
                return False, ("invalido", "no hay grabaciones de la palabra para entrenar")
            self.n_ent += 1
            tid = f"ent-{self.n_ent}"
            self.pal_tarea = asyncio.ensure_future(self.entrenar_palabra(tid))
            self.log(f"palabra.entrenar -> {tid}")
            return True, {"trabajo_id": tid}
        if nombre == "palabra.muestras.borrar":
            if self.pal or self.entrenando():
                return False, ("ocupado", "hay una grabación o un entrenamiento en curso")
            m, self.pal_muestras = self.pal_muestras, None
            n = (m["n_positivos"] + 2) if m else 0
            self.log(f"palabra.muestras.borrar -> {n}")
            return True, {"borradas": n}
        if nombre == "palabra.estado":
            return True, {"modelo": self.pal_modelo, "muestras": self.pal_muestras, "entrenando": self.entrenando()}
        if nombre == "despertar.estado":
            return True, dict(self.despertar, detector=self.detector() if self.despertar["activo"] else None)
        if nombre == "despertar.set":
            if not isinstance(d.get("activo"), bool):
                return False, ("invalido", "falta activo (bool)")
            self.despertar["activo"] = d["activo"]
            self.log(f"despertar.set activo={d['activo']} detector={self.detector()}")
            return True, {"activo": d["activo"]}
        return False, ("desconocido", f"comando {nombre} no disponible en el bus falso")


async def probar_v111(j, cmd, hasta, eventos):
    """Autoprueba de la v1.11 (la llama probar() de bus_falso.py)."""
    j.escala_palabra, j.palabra_corta = 0.02, True
    assert (await cmd("palabra.estado"))["datos"] == {"modelo": None, "muestras": None, "entrenando": False}
    assert (await cmd("palabra.entrenar"))["datos"]["codigo"] == "invalido", "sin muestras no se entrena"
    e = (await cmd("palabra.grabacion.iniciar"))["datos"]
    ses, pasos = e["sesion_id"], e["pasos"]
    assert [p["tipo"] for p in pasos] == ["positivo"] * 6 + ["negativo"] * 2 and e["total"] == sum(p["repeticiones"] for p in pasos), e
    assert all(p["texto"] and p["consejo"] for p in pasos) and "~2 m" in pasos[3]["consejo"]
    assert (await cmd("palabra.grabacion.iniciar"))["datos"]["codigo"] == "ocupado"
    assert (await cmd("texto.enviar", {"texto": "hola"}))["datos"]["codigo"] == "ocupado"

    async def muestra(seg):
        assert (await cmd("escucha.ptt"))["datos"]["grabando"] is True
        await asyncio.sleep(seg)
        assert (await cmd("escucha.ptt"))["datos"]["grabando"] is False
        m = (await hasta("palabra.grabacion.muestra"))["datos"]
        assert m["sesion_id"] == ses, m
        await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
        return m["indice"], m["repeticion"], m["ok"], m.get("motivo")

    assert await muestra(0) == (1, 1, False, "sin_voz")
    res = [await muestra(0.07) for _ in range(5)]
    assert res == [(1, 1, True, None), (1, 2, True, None), (2, 1, True, None), (2, 2, False, "sin_voz"), (2, 2, True, None)], res
    for _ in range(4 * 2):
        await muestra(0.07)
    assert await muestra(0.1) == (7, 1, False, "muy_corta"), "un negativo necesita más habla"
    assert await muestra(0.35) == (7, 1, True, None)
    assert await muestra(0.35) == (8, 1, True, None)
    fin = (await hasta("palabra.grabacion.fin"))["datos"]
    assert fin["sesion_id"] == ses and fin["n_positivos"] == 12 and fin["n_negativos_s"] > 0, fin
    assert not any(m["nombre"].startswith("turno.") for m in eventos), "la grabación de la palabra no abre turnos"
    # entrenamiento → progreso creciente → modelo activable
    t = (await cmd("palabra.entrenar"))["datos"]["trabajo_id"]
    assert (await cmd("palabra.entrenar"))["datos"]["codigo"] == "ocupado"
    assert (await cmd("palabra.muestras.borrar"))["datos"]["codigo"] == "ocupado"
    progs = []
    while True:
        m = await hasta("palabra.entrenamiento")
        progs.append(m["datos"]["progreso"])
        assert m["datos"]["trabajo_id"] == t
        if m["datos"]["fase"] == "exportando":
            break
    assert progs == sorted(progs) and 0 < progs[0] and progs[-1] < 1, progs
    mod = (await hasta("palabra.modelo"))["datos"]
    assert mod["ok"] and mod["activable"] and mod["metricas"]["recall_holdout"] >= 0.85 and mod["metricas"]["falsos_h"] <= 0.5, mod
    st = (await cmd("palabra.estado"))["datos"]
    assert st["modelo"]["activable"] and st["muestras"]["n_positivos"] == 12 and not st["entrenando"], st
    # activar la palabra: el detector pasa a ser el propio
    assert (await cmd("despertar.estado"))["datos"]["activo"] is False
    assert (await cmd("despertar.set", {"activo": True}))["datos"] == {"activo": True}
    assert (await cmd("despertar.estado"))["datos"] == {"activo": True, "detector": "propio", "disponible": True}
    assert (await cmd("despertar.set", {"activo": "si"}))["datos"]["codigo"] == "invalido"
    # borrar las grabaciones: el modelo se conserva
    assert (await cmd("palabra.muestras.borrar"))["datos"] == {"borradas": 14}
    st = (await cmd("palabra.estado"))["datos"]
    assert st["muestras"] is None and st["modelo"]["activable"], st
    assert (await cmd("palabra.muestras.borrar"))["datos"] == {"borradas": 0}
    # cancelar una grabación a medias
    s2 = (await cmd("palabra.grabacion.iniciar"))["datos"]["sesion_id"]
    assert (await cmd("escucha.ptt"))["datos"]["grabando"] is True
    assert (await cmd("palabra.grabacion.cancelar", {"sesion_id": s2}))["datos"] == {"cancelado": True}
    await hasta("estado.cambio", lambda d: d["estado"] == "inactivo")
    # modelo no activable
    j.pal_no_activable = True
    j.pal_muestras = {"n_positivos": 42, "n_negativos_s": 70.0}
    await cmd("palabra.entrenar")
    mod = (await hasta("palabra.modelo"))["datos"]
    assert mod["ok"] and not mod["activable"] and mod["metricas"]["recall_holdout"] < 0.85, mod
    assert (await cmd("despertar.set", {"activo": False}))["datos"] == {"activo": False}
    j.pal_no_activable, j.pal_modelo, j.pal_muestras = False, None, None
    print("bus_falso v1.11: autoprueba OK (palabra: grabación guiada, entrenamiento, modelo, despertar, borrar muestras, cancelar)")
