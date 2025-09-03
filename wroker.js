export default {
  async fetch(request, env) {
    try {
      if (request.method !== "POST") {
        return new Response(JSON.stringify({ ok: true, info: "POST JSON here" }), {
          headers: { "Content-Type": "application/json" }
        });
      }
      const input = await request.json();

      // ============ UTILIDADES ============
      function toNumber(x, def = null) {
        if (x === null || x === undefined || x === "") return def;
        const n = Number(x);
        return Number.isFinite(n) ? n : def;
      }
      function isISOWithTZ(s) {
        return typeof s === "string" && /([zZ]|[+\-]\d{2}:\d{2})$/.test(s);
      }
      function pad2(n) { return String(n).padStart(2, "0"); }
      function formatMiami(y, m, d, hh, mm) {
        const h12 = ((hh + 11) % 12) + 1;
        const ampm = hh >= 12 ? "PM" : "AM";
        return `${y}-${pad2(m)}-${pad2(d)} ${pad2(h12)}:${pad2(mm)} ${ampm}`;
      }
      function extractMiamiPartsFromDate(dateObj) {
        const fmt = new Intl.DateTimeFormat("en-US", {
          timeZone: "America/New_York",
          year: "numeric", month: "2-digit", day: "2-digit",
          hour: "2-digit", minute: "2-digit", hour12: true
        });
        const parts = fmt.formatToParts(dateObj);
        const get = (t) => parts.find(p => p.type === t)?.value;
        const month = toNumber(get("month"));
        const day = toNumber(get("day"));
        const year = toNumber(get("year"));
        let hour = toNumber(get("hour"));
        const minute = toNumber(get("minute"));
        const dayPeriod = get("dayPeriod");
        if (dayPeriod === "AM") { if (hour === 12) hour = 0; }
        else if (dayPeriod === "PM") { if (hour !== 12) hour += 12; }
        return { year, month, day, hour, minute };
      }
      function parseHumanMiami(s) {
        try {
          const d = new Date(s);
          if (isNaN(d.getTime())) return { start_local: "N/D", key: null, parts: null };
          const year = d.getFullYear();
          const month = d.getMonth() + 1;
          const day = d.getDate();
          const hour = d.getHours();
          const minute = d.getMinutes();
          const start_local = formatMiami(year, month, day, hour, minute);
          const key = [year, month, day, hour, minute];
          return { start_local, key, parts: { year, month, day, hour, minute } };
        } catch {
          return { start_local: "N/D", key: null, parts: null };
        }
      }
      function parseStartLocal(s) {
        if (!s) return { start_local: "N/D", key: null, parts: null };
        if (isISOWithTZ(s)) {
          const d = new Date(s);
          if (isNaN(d.getTime())) return { start_local: "N/D", key: null, parts: null };
          const parts = extractMiamiPartsFromDate(d);
          const start_local = formatMiami(parts.year, parts.month, parts.day, parts.hour, parts.minute);
          const key = [parts.year, parts.month, parts.day, parts.hour, parts.minute];
          return { start_local, key, parts };
        }
        return parseHumanMiami(s);
      }
      function collapseRepeats(text) {
        if (!text || typeof text !== "string") return "N/D";
        let t = text.replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, " \n ").trim();
        t = t.replace(/\b(\w+)(\s+\1\b)+/gi, "$1");
        t = t.replace(/(.+?)(\s*\1)+/g, "$1");
        return t.trim();
      }
      function safeToArray(maybeArr) {
        if (Array.isArray(maybeArr)) return maybeArr;
        if (maybeArr == null) return [];
        if (typeof maybeArr === "string") {
          try {
            const parsed = JSON.parse(maybeArr);
            if (Array.isArray(parsed)) return parsed;
            if (parsed && typeof parsed === "object") return [parsed];
            return [];
          } catch {
            try {
              const wrapped = JSON.parse(`[${maybeArr}]`);
              return Array.isArray(wrapped) ? wrapped : [];
            } catch {
              return [];
            }
          }
        }
        if (typeof maybeArr === "object") return [maybeArr];
        return [];
      }

      // ============ ENTRADAS ============
      const ext = input.ext;
      const total_calls = toNumber(input.total_calls, 0);
      const Semana = String(input.Semana || "N/D");
      const rawNotes = input.notesArray;

      // Desanidar notesArray
      const base = safeToArray(rawNotes);
      let calls = [];
      for (const item of base) {
        if (item && Array.isArray(item.dataCollection)) {
          for (const it of item.dataCollection) calls.push(it);
        } else if (item && item.data) {
          calls.push(item.data);
        } else {
          calls.push(item);
        }
      }

      // Normalizar
      const normCalls = calls.map((c) => {
        const agent = c?.agent ?? "N/D";
        const extension = c?.extension ?? "N/D";
        const number = c?.number ?? "N/D";
        const direction = c?.direction ?? "N/D";
        const duration_s = toNumber(c?.duration_s, 0);
        const evaluacion = toNumber(c?.evaluacion, null);
        const resumen_ai = collapseRepeats(c?.resumen_ai ?? "N/D");
        const parsed = parseStartLocal(c?.start_time_raw);
        const start_local = parsed.start_local;
        const key = parsed.key;
        return {
          agent, extension, number, direction,
          duration_s, evaluacion, resumen_ai,
          start_time_raw: c?.start_time_raw ?? null,
          start_local, _key: key
        };
      });

      const agente = normCalls.find(x => x.agent && x.agent !== "N/D")?.agent || "N/D";

      // W = evaluacion 3..10
      const W = normCalls.filter(c => typeof c.evaluacion === "number" && c.evaluacion >= 3 && c.evaluacion <= 10);
      const efectivas = W.filter(c => c.evaluacion >= 6).length;
      const no_efectivas = W.filter(c => c.evaluacion >= 3 && c.evaluacion <= 5).length;

      let duracion_promedio_s = "N/D";
      if (W.length > 0) {
        const mean = Math.round(W.reduce((acc, c) => acc + (c.duration_s || 0), 0) / W.length);
        duracion_promedio_s = Number.isFinite(mean) ? mean : "N/D";
      }

      // Mejor: max eval; tie → dur más larga; luego fecha más temprana
      let mejor = { number: "N/D", start_local: "N/D", evaluacion: "N/D" };
      const Wbest = W.filter(c => c.evaluacion >= 5);
      if (Wbest.length > 0) {
        const sortedBest = [...Wbest].sort((a, b) => {
          if (b.evaluacion !== a.evaluacion) return b.evaluacion - a.evaluacion;
          if ((b.duration_s || 0) !== (a.duration_s || 0)) return (b.duration_s || 0) - (a.duration_s || 0);
          const ka = a._key || [9999, 99, 99, 99, 99];
          const kb = b._key || [9999, 99, 99, 99, 99];
          for (let i = 0; i < 5; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
          return 0;
        });
        const m = sortedBest[0];
        mejor = { number: m.number, start_local: m.start_local, evaluacion: m.evaluacion };
      }

      // Peor: min eval; tie → dur más corta; luego fecha más temprana
      let peor = { number: "N/D", start_local: "N/D", evaluacion: "N/D" };
      const Wworst = W.filter(c => c.evaluacion >= 3);
      if (Wworst.length > 0) {
        const sortedWorst = [...Wworst].sort((a, b) => {
          if (a.evaluacion !== b.evaluacion) return a.evaluacion - b.evaluacion;
          if ((a.duration_s || 0) !== (b.duration_s || 0)) return (a.duration_s || 0) - (b.duration_s || 0);
          const ka = a._key || [9999, 99, 99, 99, 99];
          const kb = b._key || [9999, 99, 99, 99, 99];
          for (let i = 0; i < 5; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
          return 0;
        });
        const p = sortedWorst[0];
        peor = { number: p.number, start_local: p.start_local, evaluacion: p.evaluacion };
      }

      // Volumen por bucket 60 min (todas las llamadas)
      const buckets = new Map();
      for (const c of normCalls) {
        if (!c._key) continue;
        const [Y, M, D, h] = c._key;
        const startH = ((h + 11) % 12) + 1;
        const endHour24 = (h + 1) % 24;
        const endH = ((endHour24 + 11) % 12) + 1;
        const ampmEnd = endHour24 >= 12 ? "PM" : "AM";
        const label = `${pad2(startH)}:00–${pad2(endH)} ${ampmEnd}`;
        const keyOrder = [Y, M, D, h];
        const keyStr = `${Y}-${pad2(M)}-${pad2(D)} ${pad2(h)}`;
        const obj = buckets.get(keyStr) || { count: 0, keyOrder, label };
        obj.count += 1;
        buckets.set(keyStr, obj);
      }
      let rango_volumen = "N/D";
      if (buckets.size > 0) {
        const arr = Array.from(buckets.values()).sort((a, b) => {
          if (b.count !== a.count) return b.count - a.count;
          for (let i = 0; i < 4; i++) if (a.keyOrder[i] !== b.keyOrder[i]) return a.keyOrder[i] - b.keyOrder[i];
          return 0;
        });
        rango_volumen = arr[0].label;
      }

      const output = {
        agente,
        ext,
        total_calls,
        Semana,
        metrics: { efectivas, no_efectivas, duracion_promedio_s },
        mejor,
        peor,
        rango_volumen,
        calls_processed: normCalls
      };

      return new Response(JSON.stringify(output), {
        headers: { "Content-Type": "application/json" }
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: String(err?.message || err) }), {
        status: 500,
        headers: { "Content-Type": "application/json" }
      });
    }
  }
};
