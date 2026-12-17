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
  let syncInfo = { text: "Checking sync…", cls: "" };
  function setSync(text, cls) {
    syncInfo = { text, cls: cls || "" };
    const d = $("syncDot");
    if (d) { d.className = "syncdot " + (cls || ""); d.textContent = cls === "ok" ? "Synced" : cls === "err" ? "Sync problem" : cls === "warn" ? (token() ? "Not synced" : "This device only") : "Saving…"; }
    const n = $("syncText"); if (n) { n.textContent = text; n.className = "note " + (cls || ""); }
  }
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
      setSync(token() ? "Synced with GitHub." : "Showing synced progress. Sync is off on this device, so new ticks stay here until you add a GitHub token.", token() ? "ok" : "warn");
    } catch (e) {
      setSync("Couldn't reach GitHub just now. Showing what's saved on this device.", "warn");
    }
  }

  function schedulePush(delay) {
    if (!token()) { setSync("Sync is off on this device, so this change is saved here only. Add your GitHub token in Settings.", "warn"); return; }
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

  // ---------- small UI pieces ----------
  const statusLabel = { open: "Open now", upcoming: "Not open yet", closed: "Closed", tbc: "Not checked yet" };
  const statusColor = { open: "green", upcoming: "blue", closed: "", tbc: "amber" };
  function daysPill(n) {
    const c = n < 0 ? "" : n <= 14 ? "red" : n <= 45 ? "amber" : "green";
    return el("span", { class: "pill " + c }, dayText(n));
  }
  function stepPill(o, s) {
    if (stepDone(o, s)) return el("span", { class: "pill green" }, "Done");
    if (s.status === "doing") return el("span", { class: "pill amber" }, "In progress");
    return el("span", { class: "pill" }, "To do");
  }
  function nextDeadline(o) {
    return (o.deadlines || []).map(d => ({ d, date: dueDate(d.date) })).filter(x => x.date && daysLeft(x.date) >= 0)[0] || null;
  }
  function pickedApps() { return data.options.filter(o => isPicked(o) && o.status !== "closed").sort((a, b) => a.rank - b.rank); }
  function appProgress(o) { const st = stepsFor(o); const d = st.filter(s => stepDone(o, s)).length; return { done: d, total: st.length, pct: st.length ? Math.round(d / st.length * 100) : 0 }; }
  function progressBar(pct) { return el("div", { class: "bar" }, el("div", { style: "width:" + pct + "%" })); }
  function pageHead(title, lead) { return [el("h1", {}, title), lead ? el("p", { class: "lead" }, lead) : null]; }
  function stepItem(o, s) {
    const k = "s:" + o.id + ":" + s.id, isDone = stepDone(o, s);
    const cb = el("input", { type: "checkbox", "aria-label": s.text, onchange: e => setTick(k, e.target.checked) }); cb.checked = isDone;
    let due = null;
    if (s.due && !isDone) { const dd = dueDate(s.due); due = el("span", { class: "muted" }, "Due " + fmt(dd)); }
    const where = s.where && !isDone ? (s.whereUrl ? link(s.whereUrl, s.where) : el("span", { class: "muted" }, s.where)) : null;
    return el("li", { class: isDone ? "done" : "" },
      el("label", { class: "check" }, cb, el("span", { class: "txt" }, s.text)),
      el("div", { class: "meta" }, stepPill(o, s), due, s.due && !isDone ? daysPill(daysLeft(dueDate(s.due))) : null, where));
  }

  // ---------- pages ----------
  function pageToday() {
    const v = [];
    v.push(...pageHead("Today", new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })));
    const apps = pickedApps();
    const upcoming = allDeadlines().filter(x => x.left >= 0 && x.o.status !== "closed");
    const mine = upcoming.filter(x => isPicked(x.o));
    const next = mine[0] || upcoming[0];
    if (next) v.push(el("div", { class: "card hero" },
      el("div", { class: "k" }, mine[0] ? "Your next deadline" : "Next deadline"),
      el("div", { class: "big" }, dayText(next.left)),
      el("div", { class: "t" }, link(next.o.url, next.o.name)),
      el("div", { class: "sub" }, next.d.label + " · " + (next.d.text || fmt(next.date)))));

    let sd = 0, stt = 0; apps.forEach(o => { const p = appProgress(o); sd += p.done; stt += p.total; });
    const docsDone = data.checklist.filter(c => state.ticks["c:" + c.id]).length;
    v.push(el("div", { class: "grid" },
      [["Applications", apps.length, "#/applications"], ["Deadlines in 30 days", mine.filter(x => x.left <= 30).length, "#/applications"],
       ["Steps done", sd + " of " + stt, "#/applications"], ["Documents ready", docsDone + " of " + data.checklist.length, "#/documents"]]
        .map(([l, n, h]) => el("a", { class: "stat card link", href: h, style: "margin:0" }, el("div", { class: "v" }, String(n)), el("div", { class: "l" }, l)))));

    // what to do now: in-progress steps first, then the next step of each app
    const todo = [];
    apps.forEach(o => {
      const st = stepsFor(o).filter(s => !stepDone(o, s));
      const doing = st.filter(s => s.status === "doing");
      (doing.length ? doing : st.slice(0, 1)).forEach(s => todo.push({ o, s }));
    });
    v.push(el("h2", {}, "What to work on"));
    if (!todo.length) v.push(el("div", { class: "card empty" }, "Nothing open. Every step is done."));
    else v.push(el("ul", { class: "list" }, todo.map(({ o, s }) => {
      const li = stepItem(o, s);
      li.querySelector(".meta").prepend(el("a", { href: "#/app/" + o.id }, o.name.split(" (")[0]));
      return li;
    })));

    v.push(el("h2", {}, "Coming up for your applications"));
    const soon = mine.slice(0, 5);
    if (!soon.length) v.push(el("div", { class: "card empty" }, "No dates coming up."));
    soon.forEach(x => v.push(el("a", { class: "card link row", href: "#/app/" + x.o.id },
      el("div", { class: "grow" }, el("div", { class: "title" }, x.o.name), el("div", { class: "sub" }, x.d.label + " · " + (x.d.text || fmt(x.date)))),
      daysPill(x.left))));
    return v;
  }

  function pageApplications() {
    const v = pageHead("Applications", "The programmes you picked. Tap one to see and tick its steps.");
    const apps = pickedApps();
    if (!apps.length) v.push(el("div", { class: "card empty" }, "No programmes picked yet. Star one under All options."));
    apps.forEach(o => {
      const p = appProgress(o), nd = nextDeadline(o);
      const nextStep = stepsFor(o).find(s => !stepDone(o, s));
      v.push(el("a", { class: "card link", href: "#/app/" + o.id },
        el("div", { class: "row" },
          el("div", { class: "grow" }, el("div", { class: "title" }, o.name), el("div", { class: "sub" }, o.country)),
          nd ? daysPill(daysLeft(nd.date)) : el("span", { class: "pill blue" }, "Date not out yet")),
        progressBar(p.pct),
        el("div", { class: "sub" }, p.done + " of " + p.total + " steps done" + (nextStep ? " · Next: " + nextStep.text : ""))));
    });
    return v;
  }

  function pageApp(id) {
    const o = data.options.find(x => x.id === id);
    if (!o) return pageApplications();
    const p = appProgress(o);
    const v = [el("a", { class: "back", href: "#/applications" }, "← All applications"), el("h1", {}, o.name),
      el("p", { class: "lead" }, o.country + " · " + o.funding)];
    const dl = el("div", { class: "card" }, el("div", { class: "title" }, "Deadlines"));
    (o.deadlines || []).forEach(d => {
      const date = dueDate(d.date);
      dl.append(el("div", { class: "dl" }, el("span", {}, d.label + ": " + (d.text || (date ? fmt(date) : "Not announced"))), date ? daysPill(daysLeft(date)) : null));
    });
    if (o.note) dl.append(el("div", { class: "note muted" }, o.note));
    if (o.url) dl.append(el("div", { class: "note" }, link(o.url, "Official page ↗")));
    v.push(dl);
    v.push(el("h2", {}, "Steps"), progressBar(p.pct), el("p", { class: "sub" }, p.done + " of " + p.total + " done. Tick a step when it's finished."));
    v.push(el("ul", { class: "list" }, stepsFor(o).map(s => stepItem(o, s))));
    return v;
  }

  function pageOptions() {
    const v = pageHead("All options", "Every scholarship we looked at. Tap the star to add one to your applications.");
    const counts = { active: 0, open: 0, upcoming: 0, closed: 0, all: data.options.length };
    data.options.forEach(o => { if (o.status === "tbc") counts.upcoming++; else counts[o.status]++; if (o.status !== "closed") counts.active++; });
    v.push(el("div", { class: "filters" }, [["active", "Still possible"], ["open", "Open now"], ["upcoming", "Not open yet"], ["closed", "Closed"], ["all", "All"]].map(([k, l]) =>
      el("button", { type: "button", class: filter === k ? "on" : "", onclick: () => { filter = k; render(); } }, l + " (" + counts[k] + ")"))));
    data.options
      .filter(o => filter === "all" || (filter === "active" ? o.status !== "closed" : filter === "upcoming" ? (o.status === "upcoming" || o.status === "tbc") : o.status === filter))
      .sort((a, b) => a.rank - b.rank)
      .forEach(o => {
        const on = isPicked(o), closed = o.status === "closed";
        const star = el("button", { type: "button", class: "star", title: closed ? "Closed" : on ? "Remove from applications" : "Add to applications",
          "aria-label": on ? "Remove from applications" : "Add to applications", onclick: () => setTick("p:" + o.id, !on) }, on ? "★" : "☆");
        if (closed) star.disabled = true;
        const nd = nextDeadline(o);
        v.push(el("div", { class: "card opt" + (closed ? " closed" : "") },
          el("div", { class: "row" },
            el("div", { class: "grow" },
              el("div", { class: "title" }, link(o.url, o.name)),
              el("div", { class: "sub" }, o.country + " · " + o.funding),
              el("div", { class: "dl" }, el("span", { class: "pill " + statusColor[o.status] }, statusLabel[o.status]),
                ...(o.deadlines || []).map(d => el("span", { class: "muted" }, d.label + ": " + (d.text || (d.date ? fmt(dueDate(d.date)) : "Not announced")))),
                nd && !closed ? daysPill(daysLeft(nd.date)) : null),
              o.note ? el("div", { class: "note muted" }, o.note) : null),
            star)));
      });
    return v;
  }

  let cFilter = "replied";
  function pageContacted() {
    const list = data.contacted || [];
    const v = pageHead("Contacted", "Every university we emailed, strongest leads first. Links marked \u201cfrom their reply\u201d came in the school's own email; \u201cofficial site\u201d is the school's own page.");
    const replied = list.filter(c => c.reply === "real").length;
    v.push(el("p", { class: "muted" }, list.length + " universities emailed \u00b7 " + replied + " real replies \u00b7 " + list.filter(c => c.reply === "auto").length + " automatic \u00b7 " + list.filter(c => c.reply === "none").length + " no reply yet \u00b7 " + list.filter(c => c.reply === "bounced").length + " bounced"));
    const leadOrder = { strong: 0, possible: 1, unknown: 2, no: 3 };
    const leadLabel = { strong: "Strong lead", possible: "Maybe", no: "Not a fit", unknown: "Waiting" };
    const leadColor = { strong: "green", possible: "amber", no: "red", unknown: "" };
    const replyLabel = { real: "Replied", auto: "Automatic reply", none: "No reply yet", bounced: "Email bounced" };
    const tests = { replied: c => c.reply === "real", strong: c => c.lead === "strong", english: c => c.det === "yes" || c.moi === "yes", waiting: c => c.reply !== "real", all: () => true };
    v.push(el("div", { class: "filters" }, [["replied", "Replied"], ["strong", "Strong leads"], ["english", "English OK"], ["waiting", "No reply yet"], ["all", "All"]].map(([k, l]) =>
      el("button", { type: "button", class: cFilter === k ? "on" : "", onclick: () => { cFilter = k; render(); } }, l + " (" + list.filter(tests[k]).length + ")"))));
    list.filter(tests[cFilter]).map((c, i) => [c, i]).sort((a, b) => (leadOrder[a[0].lead] - leadOrder[b[0].lead]) || (a[1] - b[1])).forEach(([c]) => {
      v.push(el("div", { class: "card opt" },
        el("div", { class: "title" }, c.name),
        el("div", { class: "sub" }, c.country + " \u00b7 emailed " + c.sent + " \u00b7 " + c.contact),
        el("div", { class: "dl" }, el("span", { class: "pill " + leadColor[c.lead] }, leadLabel[c.lead]), el("span", { class: "pill" }, replyLabel[c.reply])),
        c.summary ? el("div", { class: "note" }, c.summary) : null,
        c.det ? el("div", { class: "note" }, "English: Duolingo " + (c.det === "yes" ? "accepted" + (c.detMin ? " (min " + c.detMin + ")" : "") : c.det === "no" ? "not accepted" : "unclear") + " \u00b7 MOI letter waiver " + c.moi + (c.englishNote ? ". " + c.englishNote : "")) : null,
        c.englishUrl ? el("div", { class: "note muted" }, link(c.englishUrl, "English rules page")) : null,
        c.url ? el("div", { class: "note muted" }, link(c.url, c.urlFrom === "reply" ? "Link from their reply" : "Official site")) : null));
    });
    return v;
  }

  function pageDocuments() {
    const v = pageHead("Documents", "Papers you need for the applications. Tick each one when you have it ready.");
    const done = data.checklist.filter(c => state.ticks["c:" + c.id]).length;
    v.push(progressBar(Math.round(done / data.checklist.length * 100)), el("p", { class: "sub" }, done + " of " + data.checklist.length + " ready"));
    const mk = (prefix, items) => el("ul", { class: "list" }, items.map(c => {
      const k = prefix + c.id, on = !!state.ticks[k];
      const cb = el("input", { type: "checkbox", onchange: e => setTick(k, e.target.checked) }); cb.checked = on;
      return el("li", { class: on ? "done" : "" }, el("label", { class: "check" }, cb, el("span", { class: "txt" }, c.text)));
    }));
    v.push(mk("c:", data.checklist));
    if (data.toConfirm && data.toConfirm.length) {
      v.push(el("h2", {}, "Still to confirm"), el("p", { class: "sub" }, "Things to check on official pages before you apply."), mk("q:", data.toConfirm));
    }
    return v;
  }

  function pageLetters() {
    const v = pageHead("Letters", "Where each motivation letter stands. The letter text stays private, so only you can open it.");
    const lab = { "not-started": ["Not started", ""], drafted: ["Drafted", "amber"], reviewed: ["Reviewed", "blue"], final: ["Final", "green"], sent: ["Sent", "green"] };
    (data.letters || []).forEach(l => {
      const [t, c] = lab[l.status] || [l.status, ""];
      v.push(el("div", { class: "card" },
        el("div", { class: "row" }, el("div", { class: "grow title" }, l.title), el("span", { class: "pill " + c }, t)),
        el("div", { class: "sub" }, l.statusText || ""),
        l.whereUrl ? el("div", { class: "note" }, link(l.whereUrl, (l.where || "Open") + " ↗")) : null));
    });
    if (!(data.letters || []).length) v.push(el("div", { class: "card empty" }, "No letters yet."));
    return v;
  }

  function pageLog() {
    const v = pageHead("Daily log", "What was done each day. Add your own notes too.");
    const inp = el("input", { type: "text", placeholder: "Write a note for today…", "aria-label": "New note" });
    const add = () => { const t = inp.value.trim(); if (!t) return; state.notes.push({ id: Date.now().toString(36), date: todayISO(), text: t }); changed(); };
    inp.addEventListener("keydown", e => { if (e.key === "Enter") add(); });
    v.push(el("div", { class: "card" }, el("div", { class: "inline" }, inp, el("button", { type: "button", class: "primary", onclick: add }, "Add"))));
    const days = {};
    (data.log || []).forEach(d => { (days[d.date] = days[d.date] || []).push(...d.items.map(t => ({ t }))); });
    (state.notes || []).forEach(n => { (days[n.date] = days[n.date] || []).push({ t: n.text, mine: n.id }); });
    Object.keys(days).sort().reverse().forEach(date => {
      const [y, m, d] = date.split("-").map(Number);
      v.push(el("div", { class: "card day" },
        el("h3", {}, new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })),
        el("ul", {}, days[date].map(x => el("li", { class: x.mine ? "mine" : "" }, x.t,
          x.mine ? el("button", { type: "button", class: "x", title: "Delete note", onclick: () => { state.notes = state.notes.filter(n => n.id !== x.mine); changed(); } }, "×") : null)))));
    });
    return v;
  }

  function pageSettings() {
    const v = pageHead("Settings", "Turn on sync so your ticks and notes show on every device.");
    const has = !!token();
    v.push(el("div", { class: "card" },
      el("div", { class: "row" }, el("div", { class: "grow title" }, "Sync"), el("span", { class: "pill " + (syncInfo.cls === "ok" ? "green" : syncInfo.cls === "err" ? "red" : "amber") }, has ? "On" : "Off on this device")),
      el("p", { id: "syncText", class: "note" }, syncInfo.text)));
    const inp = el("input", { type: "password", placeholder: "Paste your GitHub token", autocomplete: "off", "aria-label": "GitHub token" });
    v.push(el("div", { class: "card" },
      el("div", { class: "title" }, "How to turn on sync"),
      el("ol", { class: "steps" },
        el("li", {}, "On GitHub, open Settings → Developer settings → Personal access tokens → Fine-grained tokens, then Generate new token."),
        el("li", {}, "Under Repository access, choose Only select repositories and pick scholarship-tracker."),
        el("li", {}, "Under Permissions, set Contents to Read and write. Generate it and copy it."),
        el("li", {}, "Paste it below and press Save. Do this once on each phone or computer.")),
      el("div", { class: "inline" }, inp, el("button", { type: "button", class: "primary", onclick: async () => {
        const t = inp.value.trim(); if (!t) return; localStorage.setItem(TOKEN_KEY, t); setSync("Checking…", ""); await pull(); render(); } }, "Save")),
      el("p", { class: "sub" }, has ? "A token is saved on this device." : "The token stays on this device only. It's never put on the website."),
      has ? el("button", { type: "button", onclick: () => { localStorage.removeItem(TOKEN_KEY); setSync("Sync is off on this device.", "warn"); render(); } }, "Remove token") : null));
    v.push(el("div", { class: "card" }, el("div", { class: "title" }, "Start over on this device"),
      el("p", { class: "sub" }, "Clears ticks and notes saved on this device. Synced progress on GitHub is kept."),
      el("button", { type: "button", onclick: () => { if (confirm("Clear ticks and notes on this device?")) { localStorage.removeItem(KEY); location.reload(); } } }, "Clear this device")));
    return v;
  }

  // ---------- router ----------
  const pages = { today: pageToday, applications: pageApplications, options: pageOptions, contacted: pageContacted, documents: pageDocuments, letters: pageLetters, log: pageLog, settings: pageSettings };
  function route() {
    const h = location.hash.replace(/^#\/?/, "");
    const [p, arg] = h.split("/");
    return { page: p === "app" ? "applications" : (pages[p] ? p : "today"), app: p === "app" ? arg : null };
  }
  function render() {
    if (!data) return;
    $("updated").textContent = data.updated;
    const r = route();
    document.querySelectorAll("#nav a").forEach(a => a.classList.toggle("active", a.dataset.page === r.page));
    const view = $("view");
    const y = window.scrollY;
    view.replaceChildren(...(r.app ? pageApp(r.app) : pages[r.page]()).filter(Boolean));
    window.scrollTo(0, y);
    setSync(syncInfo.text, syncInfo.cls);
  }
  window.addEventListener("hashchange", () => { render(); window.scrollTo(0, 0); const a = document.querySelector("#nav a.active"); if (a) a.scrollIntoView({ inline: "center", block: "nearest" }); });
  document.addEventListener("visibilitychange", async () => { if (!document.hidden && data) { await loadData(); await pull(); render(); } });

  (async function start() {
    await loadData();
    render();
    await pull();
    render();
  })();
})();
