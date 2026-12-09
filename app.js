/* Walking Passport: turns daily walking miles into a journey across the map. */
(() => {
  "use strict";

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n, d = 0) => Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const fmtMi = (n) => (n < 10 ? fmt(n, 1) : fmt(n));
  const store = {
    get(k, d) { try { const v = localStorage.getItem("wp:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem("wp:" + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  // ---------- dates (all local, as YYYY-MM-DD strings) ----------
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
  const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
  const nice = (s, withYear = true) => parse(s).toLocaleDateString("en-US", withYear ? { month: "short", day: "numeric", year: "numeric" } : { month: "short", day: "numeric" });
  const today = ymd(new Date());

  const KIND_GROUP = {
    Country: "countries", Continent: "countries", "UK nation": "territories", Territory: "territories",
    "US state": "us", "Canadian province": "canada", "Canadian territory": "canada", "Mexican state": "mexico",
  };
  const CHIPS = [["all", "All"], ["countries", "Countries"], ["us", "US"], ["canada", "Canada"], ["mexico", "Mexico"], ["territories", "Territories"]];
  const STAMP_CLASS = { us: "k-us", canada: "k-ca", mexico: "k-mx" };

  const state = { view: "next", focus: null, chip: store.get("chip", "all"), allStamps: false, who: "family" };
  const STAMP_LIMIT = 30;
  let C, BASE, ROUTE, P, crossed, next, total, pace, map, world, overlay, cfg, WALKERS;

  // ---------- the route ----------
  // A fixed, shuffled order that mixes tiny, small and big places. Big places grow with the
  // journey: a leg can be at most 30% of the miles already covered (never less than 120), and
  // a "big" leg is drawn from the top of that range, and a "giant" leg is the biggest place
  // within it. So the US or Russia come after some thousands of miles, not in week two and
  // not decades away. Change routeSeed in config.json for a different shuffle.
  function mulberry32(a) {
    return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function buildRoute(places) {
    const measure = (p) => (cfg.measure === "milesIslands" ? p.milesIslands : p.miles);
    const all = places.filter((p) => cfg.placeTypes.includes(p.kind)).map((p) => ({ ...p, across: measure(p) }))
      .sort((a, b) => a.across - b.across || (a.id < b.id ? -1 : 1));
    let route;
    if (cfg.routeStyle === "smallest-first") route = all;
    else {
      const rand = mulberry32(cfg.routeSeed ?? 1);
      const pool = all.filter((p) => p.kind !== "Continent");
      const finale = all.filter((p) => p.kind === "Continent");
      const pattern = cfg.routePattern || ["small", "tiny", "big", "small", "giant", "tiny", "small", "big", "small", "tiny"];
      const fallbacks = { tiny: ["tiny", "small", "anyBig"], small: ["small", "tiny", "anyBig"], big: ["big", "anyBig", "small", "tiny"], giant: ["giant"] };
      route = [];
      let traveled = 0;
      while (pool.length) {
        const cap = Math.max(120, traveled * 0.3);
        const band = {
          tiny: (p) => p.across < 15,
          small: (p) => p.across >= 15 && p.across < 120,
          big: (p) => p.across >= Math.max(120, cap * 0.5) && p.across <= cap, // big legs grow with the journey
          anyBig: (p) => p.across >= 120 && p.across <= cap,
        };
        let cands = [];
        for (const k of fallbacks[pattern[route.length % pattern.length]] || fallbacks.small) {
          // "giant": the biggest place you're now eligible for, so the famous big ones arrive on time
          cands = k === "giant" ? pool.filter(band.anyBig).slice(-1) : pool.filter(band[k]);
          if (cands.length) break;
        }
        if (!cands.length) cands = [pool.find((p) => p.across > cap) || pool[0]];
        const pick = cands[Math.floor(rand() * cands.length)];
        pool.splice(pool.indexOf(pick), 1);
        route.push(pick);
        traveled += pick.across;
      }
      route.push(...finale);
    }
    let end = 0;
    return route.map((p) => { const start = end; end += p.across; return { ...p, start, end }; });
  }
  const legFrac = (p) => Math.max(0, Math.min(1, (total - p.start) / p.across));

  async function getJSON(url, fresh) {
    const r = await fetch(fresh ? `${url}?t=${Date.now()}` : url, { cache: fresh ? "no-store" : "default" });
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r.json();
  }

  // ---------- journey maths ----------
  // walks.json: {"walkers": {"steve": {"2026-12-01": 4.2}, ...}}; an older {"days": {...}} counts as the default walker
  function loadWalkers(walks) {
    const raw = { ...(walks.walkers || {}) };
    if (walks.days && Object.keys(walks.days).length) {
      const id = cfg.defaultWalker || "me";
      raw[id] = { ...walks.days, ...(raw[id] || {}) };
    }
    const names = cfg.walkers || {};
    const ids = [...new Set([...Object.keys(names), ...Object.keys(raw)])];
    const rides = walks.cycling || {};
    return ids.map((id) => ({ id, name: names[id] || id.charAt(0).toUpperCase() + id.slice(1), days: raw[id] || {}, ride: rides[id] || {} }));
  }
  // Cycling counts at a fraction of walking (config "cyclingWeight", default 1/3), so a long ride helps without swamping the walking.
  const cycleWeight = () => (Number.isFinite(+cfg.cyclingWeight) && +cfg.cyclingWeight >= 0 ? +cfg.cyclingWeight : 1 / 3);
  const weightedDays = (w) => {
    const out = { ...w.days };
    for (const [d, m] of Object.entries(w.ride || {})) out[d] = (+out[d] || 0) + +m * cycleWeight();
    return out;
  };
  const familyDays = () => {
    const sum = {};
    for (const w of WALKERS) for (const [d, m] of Object.entries(weightedDays(w))) sum[d] = (sum[d] || 0) + +m;
    return sum;
  };
  const daysFor = (who) => (who === "family" ? familyDays() : weightedDays(WALKERS.find((w) => w.id === who) || { days: {}, ride: {} }));
  // actual walking and cycling miles (since the start date) for whoever is on screen
  const splitFor = (who) => {
    const sel = who === "family" ? WALKERS : WALKERS.filter((w) => w.id === who);
    const sum = (m) => Object.entries(m || {}).filter(([d]) => d >= cfg.startDate && d <= today).reduce((t, [, v]) => t + +v, 0);
    return { walk: sel.reduce((t, w) => t + sum(w.days), 0), ride: sel.reduce((t, w) => t + sum(w.ride), 0) };
  };
  const isFamily = () => state.who === "family";
  const whoName = () => (isFamily() ? "The family" : WALKERS.find((w) => w.id === state.who)?.name || state.who);

  function compute(dayMap) {
    const days = Object.entries(dayMap || {})
      .filter(([d, m]) => d >= cfg.startDate && d <= today && Number.isFinite(+m))
      .sort(([a], [b]) => (a < b ? -1 : 1));
    total = days.reduce((s, [, m]) => s + +m, 0);

    // each place is a leg of the route: it's crossed once you've walked its full width after the place before it
    P = ROUTE.map((p) => ({ ...p }));
    let run = 0, i = 0;
    for (const [d, m] of days) {
      run += +m;
      while (i < P.length && P[i].end <= run + 1e-9) P[i++].crossedOn = d;
    }
    crossed = P.slice(0, i);
    next = P[i] || null;

    const winStart = [addDays(today, -27), cfg.startDate].sort()[1];
    const n = Math.max(1, daysBetween(winStart, today) + 1);
    pace = days.filter(([d]) => d >= winStart).reduce((s, [, m]) => s + +m, 0) / n;
    const weekStart = addDays(today, -6);
    const week = days.filter(([d]) => d >= weekStart).reduce((s, [, m]) => s + +m, 0);
    return { days, week };
  }

  const eta = (p) => {
    const toGo = p.end - total;
    if (toGo <= 0) return "today";
    if (pace <= 0.05) return "—";
    return nice(addDays(today, Math.ceil(toGo / pace)));
  };
  const kindLine = (p) => [p.kind === "Territory" && p.partOf ? `Territory of ${p.partOf}` : p.kind === "UK nation" ? "Nation of the United Kingdom" : p.kind, p.continent].filter(Boolean).join(" · ");
  const canDine = (p) => cfg.dinnerTypes.includes(p.kind);
  const dined = () => store.get("dined", {}); // dinners belong to the family passport
  const tilt = (id) => { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0; return ((Math.abs(h) % 9) - 4) * 0.9; };

  // ---------- hero ----------
  function renderHero({ days, week }) {
    $("#title").textContent = cfg.title;
    document.title = cfg.title;
    $("#subtitle").textContent = cfg.subtitle || "";
    $("#since").textContent = `${isFamily() ? "Family passport" : `${whoName()}'s passport`} · since ${nice(cfg.startDate)}`;
    const sp = splitFor(state.who);
    $("#total-unit").textContent = isFamily() ? "miles together" : "miles";
    $("#split").hidden = sp.ride <= 0;
    $("#split").textContent = sp.ride > 0 ? `${fmt(sp.walk, 1)} walking + ${fmt(sp.ride, 1)} cycling, counted at ${fmt(sp.ride * cycleWeight(), 1)}` : "";
    $("#total").textContent = fmt(total, total < 100 ? 1 : 0);
    $("#week").textContent = `${fmt(week, 1)} mi`;
    $("#pace").textContent = `${fmt(pace, 1)} mi`;
    $("#count").textContent = fmt(crossed.length);

    const map30 = Object.fromEntries(days);
    const vals = [];
    for (let k = 29; k >= 0; k--) { const d = addDays(today, -k); vals.push([d, +(map30[d] || 0)]); }
    const max = Math.max(1, ...vals.map((v) => v[1]));
    const w = 300, h = 56, bw = w / 30;
    const bars = vals.map(([d, m], k) => {
      const bh = m > 0 ? Math.max(2, (m / max) * (h - 4)) : 0;
      return `<rect x="${(k * bw + 1).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5"${d === today ? ' class="today"' : ""}><title>${nice(d, false)}: ${fmt(m, 1)} mi</title></rect>`;
    }).join("");
    $("#spark").innerHTML = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Miles per day, last 30 days">${bars}</svg><div class="spark-label"><span>${nice(vals[0][0], false)}</span><span>Last 30 days</span><span>Today</span></div>`;

    const last = days.length ? days[days.length - 1][0] : null;
    $("#updated").textContent = last ? `Latest walk on record: ${nice(last)}` : "No walks recorded yet. The phone Shortcut will send the first ones.";
  }

  // ---------- family: who's walking, and how the miles add up ----------
  function renderSwitcher() {
    const opts = [["family", "Family"], ...WALKERS.map((w) => [w.id, w.name])];
    $("#who").hidden = WALKERS.length < 2;
    $("#who").innerHTML = opts.map(([id, name]) => `<button class="chip" data-who="${esc(id)}" aria-pressed="${state.who === id}">${esc(name)}</button>`).join("");
    $("#who").querySelectorAll(".chip").forEach((b) => b.addEventListener("click", () => selectWho(b.dataset.who)));
  }

  function renderBoard() {
    const box = $("#board");
    if (WALKERS.length < 2) { box.hidden = true; return; }
    box.hidden = false;
    const weekStart = addDays(today, -6);
    const rows = WALKERS.map((w) => {
      const ds = Object.entries(weightedDays(w)).filter(([d]) => d >= cfg.startDate && d <= today);
      const all = ds.reduce((s, [, m]) => s + +m, 0);
      const week = ds.filter(([d]) => d >= weekStart).reduce((s, [, m]) => s + +m, 0);
      const stamps = ROUTE.filter((p) => p.end <= all + 1e-9).length;
      return { ...w, all, week, stamps };
    });
    const famAll = rows.reduce((s, r) => s + r.all, 0) || 1;
    const leader = Math.max(...rows.map((r) => r.week));
    const palette = ["--stamp", "--teal", "--gold", "--olive", "--plum", "--sky"];
    rows.forEach((r, k) => (r.color = css(palette[k % palette.length])));
    const bar = rows.map((r) => `<span style="width:${((r.all / famAll) * 100).toFixed(2)}%;background:${r.color}" title="${esc(r.name)}: ${fmt((r.all / famAll) * 100)}%"></span>`).join("");
    const ranked = [...rows].sort((a, b) => b.week - a.week || b.all - a.all);
    box.innerHTML = `
      <div class="board-head"><h2>Together</h2><span class="muted small">Each person's share of the family miles</span></div>
      <div class="share">${bar}</div>
      <div class="board-head"><h2>This week's race</h2><span class="muted small">Last 7 days</span></div>
      <ol class="race">${ranked.map((r) => `
        <li><button data-who="${esc(r.id)}">
          <span class="dot" style="background:${r.color}"></span>
          <span class="r-name">${esc(r.name)}${leader > 0 && r.week === leader ? ' <span class="crown" title="Leading this week">👑</span>' : ""}</span>
          <span class="r-week">${fmt(r.week, 1)} mi</span>
          <span class="r-sub">${fmt(r.all)} mi in all · ${fmt(r.stamps)} stamp${r.stamps === 1 ? "" : "s"} · ${fmt((r.all / famAll) * 100)}% of the family's miles</span>
        </button></li>`).join("")}</ol>`;
    box.querySelectorAll("button[data-who]").forEach((b) => b.addEventListener("click", () => { selectWho(b.dataset.who); window.scrollTo({ top: 0, behavior: "smooth" }); }));
  }

  // ---------- map ----------
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  function initMap() {
    map = L.map("map", { zoomControl: true, attributionControl: true, minZoom: 1, maxZoom: 16, zoomSnap: 0.25, worldCopyJump: false });
    map.attributionControl.setPrefix(false);
    map.attributionControl.addAttribution("Outlines: Natural Earth");
    const style = () => ({ fillColor: css("--land"), color: css("--land-line"), weight: 0.6, fillOpacity: 1, interactive: false });
    const shifted = (dx) => L.geoJSON(world, { style, interactive: false, coordsToLatLng: (c) => L.latLng(c[1], c[0] + dx) });
    world.layers = [shifted(0), shifted(360)].map((l) => l.addTo(map));
    map.setView([20, 0], 1);
    matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => world.layers.forEach((l) => l.setStyle(style())));
  }

  function greatCircle(a, b, t0 = 0, t1 = 1, n = 64) {
    const R = Math.PI / 180;
    const v = ([lo, la]) => [Math.cos(la * R) * Math.cos(lo * R), Math.cos(la * R) * Math.sin(lo * R), Math.sin(la * R)];
    const A = v(a), B = v(b);
    const w = Math.acos(Math.min(1, Math.max(-1, A[0] * B[0] + A[1] * B[1] + A[2] * B[2])));
    const out = [];
    let ref = a[0];
    for (let i = 0; i <= n; i++) {
      const t = t0 + ((t1 - t0) * i) / n;
      let p;
      if (w < 1e-9) p = A;
      else { const s = Math.sin(w), k1 = Math.sin((1 - t) * w) / s, k2 = Math.sin(t * w) / s; p = [A[0] * k1 + B[0] * k2, A[1] * k1 + B[1] * k2, A[2] * k1 + B[2] * k2]; }
      let lon = Math.atan2(p[1], p[0]) / R;
      const lat = Math.asin(Math.max(-1, Math.min(1, p[2]))) / R;
      while (lon - ref > 180) lon -= 360;
      while (lon - ref < -180) lon += 360;
      ref = lon;
      out.push([lat, lon]);
    }
    return out;
  }

  async function drawPlace(p, mode) {
    if (overlay) overlay.remove();
    overlay = L.featureGroup().addTo(map);
    const token = (drawPlace.token = (drawPlace.token || 0) + 1);
    let shape;
    try { shape = await getJSON(`data/shapes/${p.id}.json`); } catch { shape = null; }
    if (token !== drawPlace.token) return;
    const stamp = css("--stamp"), teal = css("--teal"), ink = css("--ink");
    if (shape) L.geoJSON(shape, { style: { color: mode === "next" ? teal : stamp, weight: 2, fillColor: mode === "next" ? teal : stamp, fillOpacity: 0.18 }, interactive: false }).addTo(overlay);

    const [a, b] = p.ends;
    if (mode === "next") {
      const f = legFrac(p);
      L.polyline(greatCircle(a, b), { color: ink, weight: 2, dashArray: "4 6", opacity: 0.55 }).addTo(overlay);
      if (f > 0) L.polyline(greatCircle(a, b, 0, f), { color: stamp, weight: 4, lineCap: "round" }).addTo(overlay);
      const here = greatCircle(a, b, f, f, 1)[0];
      L.circleMarker(greatCircle(a, b, 0, 0, 1)[0], { radius: 4, color: ink, weight: 2, fillColor: css("--card"), fillOpacity: 1 }).addTo(overlay);
      L.circleMarker(greatCircle(a, b, 1, 1, 1)[0], { radius: 4, color: ink, weight: 2, fillColor: css("--card"), fillOpacity: 1 }).addTo(overlay);
      L.circleMarker(here, { radius: 8, color: "#fff", weight: 3, fillColor: stamp, fillOpacity: 1 }).addTo(overlay)
        .bindTooltip(`${Math.floor(f * 100)}% across`, { permanent: true, direction: "top", offset: [0, -8] });
    } else {
      L.polyline(greatCircle(a, b), { color: stamp, weight: 4, lineCap: "round" }).addTo(overlay);
      for (const t of [0, 1]) L.circleMarker(greatCircle(a, b, t, t, 1)[0], { radius: 5, color: "#fff", weight: 2, fillColor: stamp, fillOpacity: 1 }).addTo(overlay);
    }
    map.invalidateSize();
    map.fitBounds(overlay.getBounds(), { paddingTopLeft: [28, mode === "next" ? 56 : 28], paddingBottomRight: [28, 28], maxZoom: 14 });
  }

  // ---------- place panel ----------
  const wikiCache = new Map();
  async function wikiSummary(title) {
    if (!wikiCache.has(title)) {
      wikiCache.set(title, getJSON(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}?redirect=true`).catch(() => null));
    }
    return wikiCache.get(title);
  }
  async function cuisineSummary(p) {
    const q = ["US state", "Canadian province", "Canadian territory", "Mexican state"].includes(p.kind) ? `cuisine of ${p.name}` : `${p.name} cuisine`;
    const key = "cuisine:" + q;
    if (!wikiCache.has(key)) {
      wikiCache.set(key, (async () => {
        const r = await getJSON(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=5&format=json&origin=*`);
        const hit = (r.query?.search || []).find((h) => /cuisine|food|dishes/i.test(h.title));
        return hit ? wikiSummary(hit.title) : null;
      })().catch(() => null));
    }
    return wikiCache.get(key);
  }
  const mealCache = new Map();
  async function recipes(area, seed) {
    if (!mealCache.has(area)) mealCache.set(area, getJSON(`https://www.themealdb.com/api/json/v1/1/filter.php?a=${encodeURIComponent(area)}`).then((r) => r.meals || []).catch(() => []));
    const meals = [...(await mealCache.get(area))];
    let h = 0; for (const c of seed) h = (h * 33 + c.charCodeAt(0)) >>> 0;
    const pick = [];
    while (meals.length && pick.length < 4) { h = (h * 1103515245 + 12345) >>> 0; pick.push(meals.splice(h % meals.length, 1)[0]); }
    return pick;
  }

  function renderPlace(p, mode) {
    const el = $("#place");
    if (!p) { el.innerHTML = `<p class="empty">Every place on the list is stamped. Remarkable walking.</p>`; return; }
    const isNext = mode === "next";
    const label = isNext ? "Up next" : mode === "last" ? "Just crossed" : "Passport stamp";
    const f = legFrac(p);
    const pct = Math.floor(f * 100);
    const done = !!dined()[p.id];
    const facts = isNext
      ? `<div><span class="muted">Across</span><b>${fmtMi(p.across)} mi</b></div>
         <div><span class="muted">To go</span><b>${fmtMi(Math.max(0, p.end - total))} mi</b></div>
         <div><span class="muted">At this pace</span><b>${esc(eta(p))}</b></div>`
      : `<div><span class="muted">Across</span><b>${fmtMi(p.across)} mi</b></div>
         <div><span class="muted">Crossed</span><b>${p.crossedOn ? esc(nice(p.crossedOn)) : "—"}</b></div>`;
    const search = encodeURIComponent(`traditional ${p.name} recipes`);
    el.innerHTML = `
      <p class="eyebrow">${label}</p>
      <h3>${esc(p.name)}</h3>
      <p class="meta">${esc(kindLine(p))}${p.note ? ` · ${esc(p.note)}` : ""}</p>
      ${isNext ? `<div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><div style="width:${(f * 100).toFixed(1)}%"></div></div>
      <p class="muted small" style="margin:0 0 12px">${pct}% of the way across</p>` : ""}
      <div class="facts">${facts}</div>
      <div class="wiki" id="wiki"><p class="muted small">Loading about ${esc(p.name)}…</p></div>
      <p class="section-label">A dinner from ${esc(p.name)}</p>
      <div id="cuisine"></div>
      <div class="recipes" id="recipes"></div>
      <div class="links">
        <a class="btn" href="https://www.google.com/search?q=${search}" target="_blank" rel="noopener">Find recipes</a>
        <a class="btn" href="https://www.youtube.com/results?search_query=${search}" target="_blank" rel="noopener">Cooking videos</a>
        ${!isNext && isFamily() && canDine(p) ? `<button class="btn ${done ? "done" : ""}" id="dine">${done ? "Dinner done ✓" : "Mark dinner done"}</button>` : ""}
      </div>`;

    $("#dine")?.addEventListener("click", () => {
      const d = dined();
      if (d[p.id]) delete d[p.id]; else d[p.id] = today;
      store.set("dined", d);
      renderPlace(p, mode); renderDinners(); renderStamps();
    });

    const id = p.id;
    wikiSummary(p.wiki).then((w) => {
      if (state.focus?.id !== id) return;
      const box = $("#wiki");
      if (!w || !w.extract) { box.innerHTML = `<p class="muted small"><a href="https://en.wikipedia.org/wiki/${encodeURIComponent(p.wiki)}" target="_blank" rel="noopener">Read about ${esc(p.name)} on Wikipedia</a></p>`; return; }
      const text = w.extract.length > 420 ? w.extract.slice(0, w.extract.lastIndexOf(" ", 410)) + "…" : w.extract;
      const img = w.thumbnail?.source ? `<img src="${esc(w.thumbnail.source)}" alt="" loading="lazy">` : "";
      box.innerHTML = `${img}<p>${esc(text)} <a href="${esc(w.content_urls?.mobile?.page || w.content_urls?.desktop?.page || "#")}" target="_blank" rel="noopener">More</a></p>`;
    });
    cuisineSummary(p).then((w) => {
      if (state.focus?.id !== id || !w?.extract) return;
      const text = w.extract.length > 360 ? w.extract.slice(0, w.extract.lastIndexOf(" ", 350)) + "…" : w.extract;
      $("#cuisine").innerHTML = `<p class="small" style="margin:0 0 12px">${esc(text)} <a href="${esc(w.content_urls?.mobile?.page || w.content_urls?.desktop?.page || "#")}" target="_blank" rel="noopener">More</a></p>`;
    });
    if (p.mealdb) recipes(p.mealdb, p.id).then((list) => {
      if (state.focus?.id !== id || !list.length) return;
      $("#recipes").innerHTML = list.map((m) => `<a class="recipe" href="https://www.themealdb.com/meal/${encodeURIComponent(m.idMeal)}" target="_blank" rel="noopener"><img src="${esc(m.strMealThumb)}" alt="" loading="lazy"><span>${esc(m.strMeal)}</span></a>`).join("");
    });
  }

  function show(mode, p) {
    state.view = mode;
    state.focus = p;
    $("#tab-next").setAttribute("aria-selected", String(mode === "next"));
    $("#tab-last").setAttribute("aria-selected", String(mode === "last"));
    renderPlace(p, mode);
    if (p) drawPlace(p, mode);
  }
  function focusStamp(p) {
    show(p === crossed[crossed.length - 1] ? "last" : p.crossedOn ? "stamp" : "next", p);
    document.querySelector(".journey").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ---------- lists ----------
  function renderUpcoming() {
    const list = P.slice(crossed.length, crossed.length + 8);
    $("#upcoming").innerHTML = list.length ? list.map((p, k) => `
      <li data-k="${k}"><span class="u-name">${esc(p.name)}</span><span class="u-to">${fmtMi(p.end - total)} mi to go</span>
      <span class="u-kind">${esc(kindLine(p))} · ${fmtMi(p.across)} mi across</span><span class="u-eta">${esc(eta(p))}</span></li>`).join("")
      : `<li class="empty">Nothing left to cross.</li>`;
    $("#upcoming").querySelectorAll("li[data-k]").forEach((li) => li.addEventListener("click", () => {
      const p = list[+li.dataset.k];
      if (p === next) show("next", p); else { state.focus = p; renderPlace(p, "next"); drawPlace(p, "next"); $("#tab-next").setAttribute("aria-selected", "false"); $("#tab-last").setAttribute("aria-selected", "false"); }
      document.querySelector(".journey").scrollIntoView({ behavior: "smooth", block: "start" });
    }));
  }

  function renderDinners(picked) {
    const d = dined();
    const waiting = crossed.filter((p) => canDine(p) && !d[p.id]).reverse();
    const doneCount = Object.keys(d).length;
    $("#dinner-hint").textContent = waiting.length
      ? `${waiting.length} place${waiting.length === 1 ? "" : "s"} crossed and waiting for a dinner${doneCount ? ` · ${doneCount} enjoyed so far` : ""}. Newest first.`
      : crossed.length ? "All caught up. The next dinner comes with the next border." : "Your first stamp, and first dinner, are only a short walk away.";
    $("#random-dinner").hidden = waiting.length < 2;
    const shown = waiting.slice(0, 5);
    if (picked && !shown.includes(picked)) shown.unshift(picked);
    $("#dinners").innerHTML = shown.map((p, k) => `<li><button data-k="${k}" class="${p === picked ? "picked" : ""}"><span><span class="d-name">${esc(p.name)}</span><br><span class="d-meta">${esc(kindLine(p))}</span></span><span class="d-meta">${p.crossedOn ? esc(nice(p.crossedOn, false)) : ""}</span></button></li>`).join("")
      + (waiting.length > shown.length ? `<li class="muted small">and ${waiting.length - shown.length} more in the passport below</li>` : "");
    $("#dinners").querySelectorAll("button[data-k]").forEach((b) => b.addEventListener("click", () => focusStamp(shown[+b.dataset.k])));
  }

  function renderChips() {
    $("#chips").innerHTML = CHIPS.map(([k, t]) => `<button class="chip" data-k="${k}" aria-pressed="${state.chip === k}">${t}</button>`).join("");
    $("#chips").querySelectorAll(".chip").forEach((b) => b.addEventListener("click", () => {
      state.chip = b.dataset.k; store.set("chip", state.chip); renderChips(); renderStamps();
    }));
  }

  function renderStamps() {
    const d = dined();
    const all = crossed.filter((p) => state.chip === "all" || KIND_GROUP[p.kind] === state.chip).reverse();
    const list = state.allStamps ? all : all.slice(0, STAMP_LIMIT);
    $("#stamps").innerHTML = list.length ? list.map((p, k) => `
      <button class="stamp ${STAMP_CLASS[KIND_GROUP[p.kind]] || ""} ${d[p.id] ? "dined" : ""}" data-k="${k}" style="--tilt:${tilt(p.id)}deg" title="${esc(p.name)}">
        <span class="stamp-name">${esc(p.name)}</span>
        <span class="stamp-date">${p.crossedOn ? esc(nice(p.crossedOn, false)) : ""}</span>
        <span class="stamp-mi">${fmtMi(p.across)} mi</span>
      </button>`).join("")
      : `<p class="empty">No stamps here yet.</p>`;
    const more = $("#more-stamps");
    more.hidden = all.length <= STAMP_LIMIT;
    more.textContent = state.allStamps ? "Show fewer" : `Show all ${fmt(all.length)} stamps`;
    more.onclick = () => { state.allStamps = !state.allStamps; renderStamps(); };
    $("#stamps").querySelectorAll(".stamp").forEach((b) => b.addEventListener("click", () => focusStamp(list[+b.dataset.k])));
  }

  // ---------- celebration ----------
  function celebrate() {
    // remembers which places this passport has already celebrated, so a reshuffled route never goes quiet
    const key = "seenIds:" + state.who;
    const seen = store.get(key, null);
    store.set(key, crossed.map((p) => p.id));
    if (!Array.isArray(seen)) return;
    const fresh = crossed.filter((p) => !seen.includes(p.id));
    if (!fresh.length) return;
    const p = fresh[fresh.length - 1];
    $("#celebrate-title").textContent = isFamily() ? `Together we crossed ${p.name}!` : `${whoName()} crossed ${p.name}!`;
    $("#celebrate-text").textContent = `${fmtMi(p.across)} miles, the whole way across${fresh.length > 1 ? `, plus ${fresh.length - 1} more place${fresh.length > 2 ? "s" : ""} since your last visit` : ""}. ${isFamily() ? "Time to plan a dinner." : "A new stamp in the passport."}`;
    $("#celebrate").hidden = false;
    $("#celebrate-ok").focus();
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const colors = [css("--stamp"), css("--teal"), "#e9b949", "#7a9e4f"];
      for (let k = 0; k < 60; k++) {
        const c = document.createElement("i");
        c.className = "confetti";
        c.style.left = Math.random() * 100 + "vw";
        c.style.background = colors[k % colors.length];
        c.style.animationDuration = 2 + Math.random() * 2 + "s";
        c.style.animationDelay = Math.random() * 0.6 + "s";
        document.body.appendChild(c);
        setTimeout(() => c.remove(), 5000);
      }
    }
    const close = () => { $("#celebrate").hidden = true; show("last", p); };
    $("#celebrate-ok").onclick = close;
    $("#celebrate").onclick = (e) => { if (e.target.id === "celebrate") close(); };
  }

  // ---------- boot ----------
  async function boot() {
    try {
      [cfg, P, C, world] = await Promise.all([getJSON("config.json", true), getJSON("data/places.json"), getJSON("data/walks.json", true), getJSON("data/world.json")]);
    } catch (e) {
      $("#place").innerHTML = `<p class="empty">Couldn't load the journey data (${esc(e.message)}).</p>`;
      return;
    }
    BASE = P;
    ROUTE = buildRoute(BASE);
    WALKERS = loadWalkers(C);
    const fromUrl = new URLSearchParams(location.search).get("who");
    const want = fromUrl || store.get("who", "family");
    state.who = want === "family" || WALKERS.some((w) => w.id === want) ? want : "family";
    initMap();
    $("#tab-next").onclick = () => show("next", next);
    $("#tab-last").onclick = () => show("last", crossed[crossed.length - 1] || null);
    $("#random-dinner").onclick = () => {
      const d = dined();
      const waiting = crossed.filter((p) => canDine(p) && !d[p.id]);
      if (!waiting.length) return;
      const p = waiting[Math.floor(Math.random() * waiting.length)];
      renderDinners(p);
      focusStamp(p);
    };
    renderAll();
  }

  function selectWho(who) {
    state.who = who;
    state.allStamps = false;
    store.set("who", who);
    const url = new URL(location.href);
    if (who === "family") url.searchParams.delete("who"); else url.searchParams.set("who", who);
    history.replaceState(null, "", url);
    renderAll();
  }

  function renderAll() {
    const stats = compute(daysFor(state.who));
    renderSwitcher();
    renderHero(stats);
    renderBoard();
    renderUpcoming();
    $("#dinner-card").hidden = !isFamily();
    if (isFamily()) renderDinners();
    renderChips();
    renderStamps();
    $("#tab-last").disabled = !crossed.length;
    show(next ? "next" : "last", next || crossed[crossed.length - 1]);
    celebrate();
  }
  boot();
})();
