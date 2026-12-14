(function () {
  const KEY = "scholarship-tracker-ticks-v1";
  const DAY = 24 * 60 * 60 * 1000;
  let ticks = {};
  try { ticks = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { ticks = {}; }
  const save = () => localStorage.setItem(KEY, JSON.stringify(ticks));

  // Parse "YYYY-MM-DD" as the end of that day (local time); full timestamps as given.
  function dueDate(d) {
    if (!d) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      const [y, m, day] = d.split("-").map(Number);
      return new Date(y, m - 1, day, 23, 59, 59);
    }
    return new Date(d);
  }
  function daysLeft(date) {
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startDue = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.round((startDue - startToday) / DAY);
  }
  function fmt(date) {
    return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const k in attrs || {}) {
      if (k === "class") n.className = attrs[k];
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), attrs[k]);
      else n.setAttribute(k, attrs[k]);
    }
    kids.flat().forEach(c => c != null && n.append(c));
    return n;
  }
  function dayClass(n, done) {
    if (done || n < 0) return "past";
    if (n <= 14) return "urgent";
    if (n <= 45) return "soon";
    return "ok";
  }
  function dayText(n) {
    if (n < 0) return "Passed";
    if (n === 0) return "Today";
    if (n === 1) return "1 day";
    return n + " days";
  }

  function render(data) {
    document.getElementById("today").textContent =
      "Today is " + new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    document.getElementById("updated").textContent = data.updated;

    const items = data.deadlines.map(d => {
      const date = dueDate(d.due);
      return Object.assign({}, d, { date, left: date ? daysLeft(date) : null });
    }).sort((a, b) => {
      if (a.date && b.date) return a.date - b.date;
      return a.date ? -1 : b.date ? 1 : 0;
    });

    // Next up: the nearest open deadline not yet ticked
    const next = items.find(i => i.date && i.left >= 0 && !ticks["d:" + i.id]);
    const nextBox = document.getElementById("next");
    nextBox.innerHTML = "";
    if (next) {
      nextBox.append(
        el("div", { class: "big " + dayClass(next.left) }, dayText(next.left) + (next.left > 0 ? " left" : "")),
        el("div", { class: "title" }, el("a", { href: next.url, target: "_blank", rel: "noopener" }, next.name)),
        el("div", { class: "muted" }, next.what + " · due " + (next.dueLabel || fmt(next.date)))
      );
    } else {
      nextBox.append(el("div", {}, "No open dated deadlines left. Check the undated ones below."));
    }

    const list = document.getElementById("deadlines");
    list.innerHTML = "";
    items.forEach(i => {
      const key = "d:" + i.id;
      const done = !!ticks[key];
      const cb = el("input", { type: "checkbox", "aria-label": "Submitted: " + i.name,
        onchange: e => { ticks[key] = e.target.checked; save(); render(data); } });
      cb.checked = done;
      const daysBox = i.date
        ? el("div", { class: "days " + dayClass(i.left, done) }, done ? "Sent" : dayText(i.left),
            el("small", {}, done ? "" : (i.left >= 0 ? "left" : "")))
        : el("div", { class: "days past" }, "TBC");
      list.append(el("div", { class: "card" + (done ? " done" : "") }, cb,
        el("div", { class: "body" },
          el("div", { class: "title" }, el("a", { href: i.url, target: "_blank", rel: "noopener" }, i.name)),
          el("div", { class: "meta" }, i.country + " · " + i.what + " · " + (i.dueLabel || (i.date ? fmt(i.date) : "date TBC"))),
          i.note ? el("div", { class: "note" }, i.note) : null
        ),
        daysBox));
    });

    function checks(target, arr, prefix) {
      const ul = document.getElementById(target);
      ul.innerHTML = "";
      arr.forEach(c => {
        const key = prefix + c.id;
        const done = !!ticks[key];
        const cb = el("input", { type: "checkbox", onchange: e => { ticks[key] = e.target.checked; save(); render(data); } });
        cb.checked = done;
        ul.append(el("li", { class: done ? "done" : "" }, el("label", {}, cb, el("span", {}, c.text))));
      });
    }
    checks("checklist", data.checklist, "c:");
    checks("confirm", data.toConfirm, "q:");

    const doneCount = data.checklist.filter(c => ticks["c:" + c.id]).length;
    const pct = Math.round((doneCount / data.checklist.length) * 100);
    document.getElementById("bar").style.width = pct + "%";
    document.getElementById("progressText").textContent = doneCount + " of " + data.checklist.length + " ready (" + pct + "%)";
  }

  document.getElementById("reset").addEventListener("click", () => {
    if (confirm("Clear all ticks saved in this browser?")) { ticks = {}; save(); location.reload(); }
  });

  fetch("data.json", { cache: "no-store" })
    .then(r => r.json())
    .then(render)
    .catch(() => { document.getElementById("next").textContent = "Could not load data.json."; });
})();
