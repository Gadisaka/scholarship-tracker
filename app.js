(function () {
  "use strict";
  const REPO = "Gadisaka/scholarship-tracker";
  const BRANCH = "main";
  const API = "https://api.github.com/repos/" + REPO + "/contents/";
  const RAW = "https://raw.githubusercontent.com/" + REPO + "/" + BRANCH + "/";
  const KEY = "scholarship-tracker-state-v2";
  const TOKEN_KEY = "scholarship-tracker-token";
  const DAY = 86400000;

  // state = { updated, ticks: {key: bool}, notes: [{id, date, text}] }
  let state = { updated: 0, ticks: {}, notes: [] };
  try { state = Object.assign(state, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) {}
  // carry over ticks from the first version of the page
  try {
    const old = JSON.parse(localStorage.getItem("scholarship-tracker-ticks-v1"));
    if (old && !state.updated) state.ticks = Object.assign({}, old, state.ticks);
  } catch (e) {}

  let data = null, sha = null, pushTimer = null, filter = "active";
  const token = () => localStorage.getItem(TOKEN_KEY) || "";
  const $ = id => document.getElementById(id);

  // ---------- helpers ----------
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const k in attrs || {}) {
      if (attrs[k] == null) continue;
      if (k === "class") n.className = attrs[k];
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), attrs[k]);
      else n.setAttribute(k, attrs[k]);
    }
    kids.flat().forEach(c => c != null && c !== false && n.append(c));
    return n;
  }
  function link(url, text) {
    return url ? el("a", { href: url, target: "_blank", rel: "noopener" }, text) : text;
  }
  function dueDate(d) {
    if (!d) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) { const [y, m, x] = d.split("-").map(Number); return new Date(y, m - 1, x, 23, 59, 59); }
    return new Date(d);
  }
  function daysLeft(date) {
    const n = new Date();
    const a = new Date(n.getFullYear(), n.getMonth(), n.getDate());
    const b = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.round((b - a) / DAY);
  }
  const fmt = d => d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  function dayClass(n) { return n < 0 ? "past" : n <= 14 ? "urgent" : n <= 45 ? "soon" : "ok"; }
  function dayText(n) { return n < 0 ? "Passed" : n === 0 ? "Today" : n === 1 ? "1 day left" : n + " days left"; }
  function todayISO() { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }

  function isPicked(o) { const k = "p:" + o.id; return k in state.ticks ? !!state.ticks[k] : !!o.picked; }
  function stepsFor(o) { return (data.applications && data.applications[o.id]) || data.defaultSteps || []; }
  function stepDone(o, s) { const k = "s:" + o.id + ":" + s.id; return k in state.ticks ? !!state.ticks[k] : s.status === "done"; }
  function setTick(k, v) { state.ticks[k] = v; changed(); }

  // ---------- storage & sync ----------
  function saveLocal() { localStorage.setItem(KEY, JSON.stringify(state)); }
  function changed() { state.updated = Date.now(); saveLocal(); render(); schedulePush(); }
  function setSync(text, cls) { const n = $("syncStatus"); n.textContent = text; n.className = "sync " + (cls || ""); }
  function headers() { const h = { Accept: "application/vnd.github+json" }; if (token()) h.Authorization = "Bearer " + token(); return h; }
  const b64e = s => btoa(unescape(encodeURIComponent(s)));
  const b64d = s => decodeURIComponent(escape(atob(s.replace(/\n/g, ""))));

  async function getFile(path) {
    // With a token use the API (fresh, gives sha); without one use raw files (no rate limit worries).
    if (token() || path === "progress.json") {
      const r = await fetch(API + path + "?ref=" + BRANCH + "&t=" + Date.now(), { headers: headers(), cache: "no-store" });
      if (r.status === 404) return { json: null, sha: null };
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json();
      return { json: JSON.parse(b64d(j.content)), sha: j.sha };
    }
    const r = await fetch(RAW + path + "?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return { json: await r.json(), sha: null };
  }

  async function loadData() {
    try { data = (await getFile("data.json")).json; } catch (e) { data = null; }
    if (!data) data = await (await fetch("data.json", { cache: "no-store" })).json();
  }

  async function pull() {
    try {
      const f = await getFile("progress.json");
      sha = f.sha;
      const remote = f.json;
      if (remote && (remote.updated || 0) > (state.updated || 0)) {
        state = { updated: remote.updated, ticks: remote.ticks || {}, notes: remote.notes || [] };
        saveLocal();
      } else if (token() && (!remote || (state.updated || 0) > (remote.updated || 0))) {
        schedulePush(0);
        return;
      }
      setSync(token() ? "Synced with GitHub." : "Showing synced progress. Sync is off on this device, so new changes stay here until you add a token (see Sync).", token() ? "ok" : "warn");
    } catch (e) {
      setSync("Couldn't reach GitHub just now. Showing what's saved on this device.", "warn");
    }
  }

  function schedulePush(delay) {
    if (!token()) { setSync("Sync is off on this device, so this change is saved here only. Add your GitHub token under Sync.", "warn"); return; }
    clearTimeout(pushTimer);
    setSync("Saving…", "");
    pushTimer = setTimeout(() => push(true), delay == null ? 1200 : delay);
  }

  async function push(retry) {
    const body = { message: "Update scholarship progress", branch: BRANCH,
      content: b64e(JSON.stringify(state, null, 2) + "\n") };
    if (sha) body.sha = sha;
    try {
      const r = await fetch(API + "progress.json", { method: "PUT", headers: Object.assign({ "Content-Type": "application/json" }, headers()), body: JSON.stringify(body) });
      if ((r.status === 409 || r.status === 422) && retry) {
        const g = await fetch(API + "progress.json?ref=" + BRANCH + "&t=" + Date.now(), { headers: headers(), cache: "no-store" });
        if (g.ok) sha = (await g.json()).sha;
        return push(false);
      }
      if (r.status === 401 || r.status === 403 || r.status === 404) { setSync("GitHub didn't accept the token. It needs Contents: Read and write on scholarship-tracker.", "err"); return; }
      if (!r.ok) throw new Error("HTTP " + r.status);
      sha = (await r.json()).content.sha;
      setSync("Synced with GitHub at " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + ".", "ok");
    } catch (e) {
      setSync("Couldn't save to GitHub just now. Your changes are kept on this device and will sync next time.", "err");
    }
  }

  // ---------- render ----------
  function allDeadlines() {
    const out = [];
    data.options.forEach(o => (o.deadlines || []).forEach(d => {
      const date = dueDate(d.date);
      if (date) out.push({ o, d, date, left: daysLeft(date) });
    }));
    return out.sort((a, b) => a.date - b.date);
  }

  function render() {
    if (!data) return;
    $("today").textContent = "Today is " + new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    $("updated").textContent = data.updated;

    const picked = data.options.filter(o => isPicked(o) && o.status !== "closed");
    const upcoming = allDeadlines().filter(x => x.left >= 0 && x.o.status !== "closed");
    const pickedUpcoming = upcoming.filter(x => isPicked(x.o));

    // Overview
    const next = pickedUpcoming[0] || upcoming[0];
    const nb = $("next"); nb.innerHTML = "";
    if (next) nb.append(
      el("div", { class: "label" }, pickedUpcoming[0] ? "Next deadline for your picks" : "Next deadline"),
      el("div", { class: "big " + dayClass(next.left) }, dayText(next.left)),
      el("div", { class: "title" }, link(next.o.url, next.o.name)),
      el("div", { class: "muted" }, next.d.label + " · " + (next.d.text || fmt(next.date))));
    let stepsTotal = 0, stepsDone = 0;
    picked.forEach(o => stepsFor(o).forEach(s => { stepsTotal++; if (stepDone(o, s)) stepsDone++; }));
    const docsDone = data.checklist.filter(c => state.ticks["c:" + c.id]).length;
    const in30 = upcoming.filter(x => isPicked(x.o) && x.left <= 30).length;
    const st = $("stats"); st.innerHTML = "";
    [["Programmes picked", picked.length],
     ["Deadlines in 30 days", in30],
     ["Application steps done", stepsDone + " / " + stepsTotal],
     ["Documents ready", docsDone + " / " + data.checklist.length]]
      .forEach(([l, v]) => st.append(el("div", { class: "stat" }, el("div", { class: "v" }, String(v)), el("div", { class: "l" }, l))));

    // Applications
    const apps = $("apps"); apps.innerHTML = "";
    if (!picked.length) apps.append(el("p", { class: "muted" }, "No programmes picked yet. Use the star under All options."));
    picked.sort((a, b) => a.rank - b.rank).forEach(o => {
      const steps = stepsFor(o);
      const done = steps.filter(s => stepDone(o, s)).length;
      const pct = steps.length ? Math.round(done / steps.length * 100) : 0;
      const nd = (o.deadlines || []).map(d => ({ d, date: dueDate(d.date) })).filter(x => x.date && daysLeft(x.date) >= 0)[0];
      const ul = el("ul", { class: "steps" });
      steps.forEach(s => {
        const k = "s:" + o.id + ":" + s.id, isDone = stepDone(o, s);
        const cb = el("input", { type: "checkbox", onchange: e => setTick(k, e.target.checked) }); cb.checked = isDone;
        const badge = isDone ? el("span", { class: "badge done" }, "Done")
          : s.status === "doing" ? el("span", { class: "badge doing" }, "In progress") : el("span", { class: "badge todo" }, "To do");
        const due = s.due && !isDone ? (() => { const dd = dueDate(s.due), n = daysLeft(dd); return el("span", { class: "stepdue " + dayClass(n) }, "due " + fmt(dd) + " · " + dayText(n)); })() : null;
        ul.append(el("li", { class: isDone ? "done" : "" },
          el("label", {}, cb, el("span", { class: "t" }, s.text)),
          el("div", { class: "meta" }, badge, due, s.where && !isDone ? (s.whereUrl ? el("a", { href: s.whereUrl, target: "_blank", rel: "noopener" }, s.where) : el("span", { class: "muted" }, s.where)) : null)));
      });
      apps.append(el("div", { class: "app" },
        el("div", { class: "apphead" },
          el("div", {}, el("div", { class: "title" }, link(o.url, o.name)), el("div", { class: "muted" }, o.country + " · " + o.funding)),
          nd ? el("div", { class: "days " + dayClass(daysLeft(nd.date)) }, dayText(daysLeft(nd.date)), el("small", {}, nd.d.label)) : el("div", { class: "days past" }, "TBC")),
        el("div", { class: "progress small" }, el("div", { style: "width:" + pct + "%" })),
        el("div", { class: "muted" }, done + " of " + steps.length + " steps done"),
        ul));
    });

    // Deadlines
    const dl = $("deadlineList"); dl.innerHTML = "";
    upcoming.forEach(x => dl.append(el("div", { class: "card" + (isPicked(x.o) ? " picked" : "") },
      el("div", { class: "body" },
        el("div", { class: "title" }, isPicked(x.o) ? "★ " : "", link(x.o.url, x.o.name)),
        el("div", { class: "meta" }, x.d.label + " · " + (x.d.text || fmt(x.date)))),
      el("div", { class: "days " + dayClass(x.left) }, dayText(x.left)))));
    const tbc = data.options.filter(o => o.status === "upcoming" || o.status === "tbc");
    if (tbc.length) dl.append(el("p", { class: "muted" }, "Dates not announced yet: " + tbc.map(o => o.name).join(", ") + "."));

    // Options
    const counts = { active: 0, open: 0, upcoming: 0, closed: 0, all: data.options.length };
    data.options.forEach(o => { counts[o.status] = (counts[o.status] || 0) + 1; if (o.status !== "closed") counts.active++; });
    const fl = $("filters"); fl.innerHTML = "";
    [["active", "Still possible"], ["open", "Open"], ["upcoming", "Not open yet"], ["closed", "Closed"], ["all", "All"]].forEach(([k, l]) =>
      fl.append(el("button", { type: "button", class: filter === k ? "on" : "", onclick: () => { filter = k; render(); } }, l + " (" + (counts[k] || 0) + ")")));
    const ol = $("optionList"); ol.innerHTML = "";
    const statusLabel = { open: "Open", upcoming: "Not open yet", closed: "Closed", tbc: "Not checked" };
    data.options
      .filter(o => filter === "all" || (filter === "active" ? o.status !== "closed" : filter === "upcoming" ? (o.status === "upcoming" || o.status === "tbc") : o.status === filter))
      .sort((a, b) => a.rank - b.rank)
      .forEach(o => {
        const p = isPicked(o);
        const dls = (o.deadlines || []).map(d => {
          const date = dueDate(d.date);
          const left = date ? daysLeft(date) : null;
          return el("div", { class: "dl" }, d.label + ": " + (d.text || (date ? fmt(date) : "TBC")),
            date && o.status !== "closed" ? el("span", { class: "dtag " + dayClass(left) }, dayText(left)) : null);
        });
        ol.append(el("div", { class: "card opt " + o.status + (p ? " picked" : "") },
          el("button", { type: "button", class: "star", title: p ? "Unpick" : "Pick", "aria-label": (p ? "Unpick " : "Pick ") + o.name,
            disabled: o.status === "closed" ? "disabled" : null, onclick: () => setTick("p:" + o.id, !p) }, p ? "★" : "☆"),
          el("div", { class: "body" },
            el("div", { class: "title" }, link(o.url, o.name), " ", el("span", { class: "badge st-" + o.status }, statusLabel[o.status] || o.status)),
            el("div", { class: "meta" }, o.country + " · " + o.funding),
            dls,
            o.note ? el("div", { class: "note" }, o.note) : null)));
      });

    // Documents
    function checks(target, arr, prefix) {
      const ul = $(target); ul.innerHTML = "";
      arr.forEach(c => {
        const k = prefix + c.id, d = !!state.ticks[k];
        const cb = el("input", { type: "checkbox", onchange: e => setTick(k, e.target.checked) }); cb.checked = d;
        ul.append(el("li", { class: d ? "done" : "" }, el("label", {}, cb, el("span", {}, c.text))));
      });
    }
    checks("checklist", data.checklist, "c:");
    checks("confirm", data.toConfirm, "q:");
    const pct = Math.round(docsDone / data.checklist.length * 100);
    $("bar").style.width = pct + "%";
    $("progressText").textContent = docsDone + " of " + data.checklist.length + " ready (" + pct + "%)";

    // Log: Claude's entries from data.json plus your own notes
    const days = {};
    (data.log || []).forEach(e => (days[e.date] = days[e.date] || { claude: [], mine: [] }).claude.push(...e.items));
    (state.notes || []).forEach(n => (days[n.date] = days[n.date] || { claude: [], mine: [] }).mine.push(n));
    const lg = $("logList"); lg.innerHTML = "";
    Object.keys(days).sort().reverse().forEach(date => {
      const [y, m, d] = date.split("-").map(Number);
      const ul = el("ul", {});
      days[date].claude.forEach(t => ul.append(el("li", {}, t)));
      days[date].mine.forEach(n => ul.append(el("li", { class: "mine" }, el("span", { class: "who" }, "You: "), n.text, " ",
        el("button", { type: "button", class: "x", "aria-label": "Delete note", onclick: () => { state.notes = state.notes.filter(z => z.id !== n.id); changed(); } }, "×"))));
      lg.append(el("div", { class: "logday" }, el("div", { class: "title" }, new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" })), ul));
    });
  }

  // ---------- events ----------
  $("addNote").addEventListener("click", () => {
    const t = $("noteText").value.trim(); if (!t) return;
    state.notes = state.notes || [];
    state.notes.push({ id: Date.now().toString(36), date: todayISO(), text: t });
    $("noteText").value = ""; changed();
  });
  $("noteText").addEventListener("keydown", e => { if (e.key === "Enter") $("addNote").click(); });
  $("reset").addEventListener("click", () => {
    if (confirm("Clear all your ticks, stars and notes? With sync on, this clears them on every device.")) { state = { updated: 0, ticks: {}, notes: [] }; changed(); }
  });
  function showTokenState() { $("tokenState").textContent = token() ? "A token is saved on this device." : "No token saved on this device."; }
  $("saveToken").addEventListener("click", async () => {
    const v = $("token").value.trim(); if (!v) return;
    localStorage.setItem(TOKEN_KEY, v); $("token").value = ""; showTokenState();
    setSync("Checking the token…", ""); await pull(); render(); schedulePush(0);
  });
  $("removeToken").addEventListener("click", () => { localStorage.removeItem(TOKEN_KEY); showTokenState(); setSync("Sync is off on this device.", "warn"); });
  document.addEventListener("visibilitychange", async () => { if (!document.hidden && data) { await loadData(); await pull(); render(); } });
  showTokenState();

  (async () => {
    try { await loadData(); } catch (e) { $("next").textContent = "Could not load the tracker data."; return; }
    render();
    await pull();
    render();
  })();
})();
