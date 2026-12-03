(() => {
  "use strict";

  // ---------- small helpers ----------
  const KEY = "app.v2";
  const OLD_KEYS = ["app.v1", "habits.v1"]; // data from before the redesign; removed on start
  const PALETTE = ["#f4b6c2", "#b8d8f0", "#c5e3c0", "#f5dcaa", "#d4c4ee", "#f6c9ae", "#b5e0dc", "#e6c7e0"];
  const uid = () => Math.random().toString(36).slice(2, 9);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function h(tag, props, ...kids) {
    return fill(document.createElement(tag), props, kids);
  }
  function svg(tag, props, ...kids) {
    return fill(document.createElementNS("http://www.w3.org/2000/svg", tag), props, kids);
  }
  function fill(el, props, kids) {
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") el.setAttribute("class", v);
      else if (k === "value") continue;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, "");
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const c of kids.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(c.nodeType ? c : document.createTextNode(c));
    }
    if (props && props.value !== undefined) el.value = props.value;
    return el;
  }

  const pad = (n) => String(n).padStart(2, "0");
  const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseKey = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return dateKey(d); };
  const todayKey = () => dateKey(new Date());
  const weekStart = (k) => { const d = parseKey(k); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dateKey(d); };
  const monthStart = (k) => k.slice(0, 8) + "01";
  const monthEnd = (k) => { const d = parseKey(k); return dateKey(new Date(d.getFullYear(), d.getMonth() + 1, 0)); };
  const fmt = (k, opts) => parseKey(k).toLocaleDateString(undefined, opts);

  // ---------- data ----------
  // state = { goals: [{ id, name, color, strategies, habits: [...] }], log, edited, checkin }
  const defaultOptions = () => [
    { id: "did", label: "Did", level: "full" },
    { id: "kinda", label: "Kinda", level: "partial" },
  ];

  let state = load();
  function load() {
    try {
      OLD_KEYS.forEach((k) => localStorage.removeItem(k));
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s && Array.isArray(s.goals)) return fromSaved(s);
    } catch (e) { /* fall through to a blank start */ }
    return fromSaved({});
  }
  function fromSaved(s) {
    return { goals: s.goals || [], log: s.log || {}, edited: s.edited || {}, checkin: Object.assign({ on: false, time: "20:00" }, s.checkin) };
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { alertSheet("Could not save. Is the phone's storage full?"); }
    scheduleSync();
  }

  const allHabits = () => state.goals.flatMap((g) => g.habits);
  const slotsFor = (habit) => (habit.freq === "day" ? habit.n : 1);
  const optOf = (habit, id) => {
    if (!id) return null;
    return habit.options.find((o) => o.id === id) || { id, label: "Done", level: "partial" };
  };
  const entryOf = (date, habit) => (state.log[date] && state.log[date][habit.id]) || null;
  const marksOf = (date, habit) => (entryOf(date, habit) ? entryOf(date, habit).m : []);

  function editEntry(date, habit, fn) {
    const snapshot = () => { const e = entryOf(date, habit); return JSON.stringify([e ? e.m.filter(Boolean) : [], e ? e.note : ""]); };
    const before = snapshot();
    const day = (state.log[date] = state.log[date] || {});
    const e = (day[habit.id] = day[habit.id] || { m: [], note: "" });
    fn(e);
    if (!e.m.some(Boolean) && !e.note) delete day[habit.id];
    if (!Object.keys(day).length) delete state.log[date];
    // anything changed after the day was over leaves a mark on that day
    if (date < todayKey() && snapshot() !== before) state.edited[date] = true;
    save();
  }

  function forgetLog(ids) {
    for (const d of Object.keys(state.log)) {
      ids.forEach((id) => delete state.log[d][id]);
      if (!Object.keys(state.log[d]).length) delete state.log[d];
    }
  }

  function freqText(habit) {
    if (habit.freq === "day") return habit.n === 1 ? "Daily" : `${habit.n}× a day`;
    return habit.n === 1 ? "Once a week" : `${habit.n}× a week`;
  }

  // the day anything was first tracked
  function earliestStart() {
    let first = todayKey();
    for (const x of allHabits()) if (x.created && x.created < first) first = x.created;
    return first;
  }

  // Pausing: a habit can be paused for a stretch of days (habit.pauses = [{ from, to }], to = null while
  // it is still paused). Paused days show || in the tracker and don't count against a streak or send reminders.
  const pausesOf = (habit) => habit.pauses || [];
  const isPaused = (habit, date) => pausesOf(habit).some((p) => date >= p.from && (!p.to || date <= p.to));
  function setPaused(habit, on) {
    const today = todayKey();
    if (on) {
      if (!isPaused(habit, today)) habit.pauses = [...pausesOf(habit), { from: today, to: null }];
      return;
    }
    habit.pauses = pausesOf(habit).flatMap((p) => {
      if (p.to && p.to < today) return [p];          // already over
      if (p.from >= today) return [];                // never really started
      return [{ from: p.from, to: addDays(today, -1) }];
    });
  }
  // A whole week (from when the habit began until today) spent paused, with nothing ticked.
  function weekPaused(habit, ws) {
    const from = ws < habit.created ? habit.created : ws;
    const last = addDays(ws, 6), now = todayKey();
    const to = last > now ? now : last;
    if (from > to) return false;
    for (let k = from; k <= to; k = addDays(k, 1)) if (!isPaused(habit, k)) return false;
    return weekTicks(habit, ws).length === 0;
  }

  // One daily habit on one day: its filled ticks (best first) and "full" | "partial" | "empty" | "paused" | "na"
  function dayTicks(habit, date) {
    const marks = marksOf(date, habit);
    const ticks = [];
    for (let i = 0; i < habit.n; i++) { const o = optOf(habit, marks[i]); if (o) ticks.push(o); }
    return ticks.sort((a, b) => (b.level === "full") - (a.level === "full"));
  }
  function dayStatus(habit, date) {
    if (date < habit.created) return "na";
    const ticks = dayTicks(habit, date);
    if (!ticks.length && isPaused(habit, date)) return "paused";
    if (ticks.filter((t) => t.level === "full").length === habit.n) return "full";
    return ticks.length ? "partial" : "empty";
  }

  // A weekly habit's ticks for the week starting `ws`: best ones first, so extra ticks still count.
  function weekTicks(habit, ws) {
    const ticks = [];
    for (let i = 0; i < 7; i++) for (const id of marksOf(addDays(ws, i), habit)) { const o = optOf(habit, id); if (o) ticks.push(o); }
    return ticks.sort((a, b) => (b.level === "full") - (a.level === "full"));
  }
  // One status per required time, e.g. 3× ... -> ["full", "partial", "empty"]
  const boxes = (ticks, n) => Array.from({ length: n }, (_, i) => (ticks[i] ? (ticks[i].level === "full" ? "full" : "partial") : "empty"));

  // Days in a row every daily habit in a goal was fully done (unfinished today doesn't break it).
  // Goals with only weekly habits count weeks instead. Returns { n, unit }.
  function streak(goal) {
    const today = todayKey();
    const daily = goal.habits.filter((x) => x.freq === "day");
    const weekly = goal.habits.filter((x) => x.freq === "week");
    if (daily.length) {
      const start = daily.map((x) => x.created).sort()[0];
      const dayFull = (k) => {
        const due = daily.filter((x) => k >= x.created && dayStatus(x, k) !== "paused");
        return due.length ? due.every((x) => dayStatus(x, k) === "full") : null;
      };
      let k = today, n = 0;
      if (dayFull(k) !== true) k = addDays(k, -1);
      for (; k >= start; k = addDays(k, -1)) {
        const ok = dayFull(k);
        if (ok === true) n++; else if (ok === false) break;
      }
      return { n, unit: "day" };
    }
    if (weekly.length) {
      const start = weekStart(weekly.map((x) => x.created).sort()[0]);
      const met = (ws) => {
        const due = weekly.filter((x) => addDays(ws, 6) >= x.created && !weekPaused(x, ws));
        return due.length ? due.every((x) => boxes(weekTicks(x, ws), x.n).every((b) => b === "full")) : null;
      };
      let ws = weekStart(today), n = 0;
      if (met(ws) !== true) ws = addDays(ws, -7);
      for (; ws >= start; ws = addDays(ws, -7)) {
        const ok = met(ws);
        if (ok === true) n++; else if (ok === false) break;
      }
      return { n, unit: "week" };
    }
    return { n: 0, unit: "day" };
  }

  // ---------- view state ----------
  let tab = "goals";
  let editing = false;
  let pastDay = null;          // a previous day being viewed on the Goals page; null = today
  let viewDate = todayKey();   // the day the Goals page is showing
  let anchor = todayKey();     // any day inside the month the tracker shows
  const openStrategies = new Set(); // goal ids whose strategies are expanded

  const app = document.getElementById("app");

  function render() {
    const today = todayKey();
    if (pastDay && pastDay >= today) pastDay = null;
    viewDate = pastDay || today;
    const y = window.scrollY;
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    app.replaceChildren(tab === "goals" ? goalsPage() : trackerPage());
    window.scrollTo(0, y);
    fitHeadings();
  }

  // Slanted headings lean past their column; make just enough room so the last ones stay on the page.
  function fitHeadings() {
    const box = app.querySelector(".tablebox");
    if (!box) return;
    let room = 0;
    box.style.paddingRight = "0px";
    for (let pass = 0; pass < 4; pass++) {
      const limit = box.getBoundingClientRect().right + 12; // the page margin can be used too
      let over = 0;
      box.querySelectorAll(".slant").forEach((s) => { over = Math.max(over, s.getBoundingClientRect().right - limit); });
      if (over <= 0.5) break;
      room += Math.ceil(over);
      box.style.paddingRight = `${room}px`;
    }
  }
  window.addEventListener("resize", fitHeadings);

  document.getElementById("tabs").addEventListener("click", (e) => {
    const b = e.target.closest(".tab");
    if (!b) return;
    tab = b.dataset.tab;
    editing = false;
    pastDay = null; // the tab bar always takes you to today
    window.scrollTo(0, 0);
    render();
  });

  function openDay(k) {
    pastDay = k < todayKey() ? k : null;
    tab = "goals";
    editing = false;
    window.scrollTo(0, 0);
    render();
  }

  // ---------- reusable controls ----------
  function choice(opts, cur, onPick, small) {
    return h("div", { class: "choice" + (small ? " small" : "") },
      opts.map((o) => h("button", { type: "button", class: o.value === cur ? "on" : "", onclick: () => onPick(o.value) }, o.label)));
  }

  function stepper(v, min, max, onChange) {
    return h("div", { class: "stepper" },
      h("button", { type: "button", "aria-label": "Less", onclick: () => onChange(Math.max(min, v - 1)) }, "−"),
      h("span", {}, v),
      h("button", { type: "button", "aria-label": "More", onclick: () => onChange(Math.min(max, v + 1)) }, "+"));
  }

  function toggle(label, checked, onChange) {
    return h("label", { class: "switch" }, h("span", {}, label),
      h("input", { type: "checkbox", class: "tgl", checked, onchange: (e) => onChange(e.target.checked) }));
  }

  // ---------- in-app pop-ups (instead of the phone's built-in boxes) ----------
  function openSheet(...content) {
    const close = () => overlay.remove();
    const overlay = h("div", { class: "overlay", onclick: (e) => { if (e.target === overlay) close(); } }, h("div", { class: "sheet" }, content));
    document.body.append(overlay);
    return close;
  }

  function alertSheet(text) {
    const close = openSheet(h("p", { class: "msg" }, text),
      h("div", { class: "btns" }, h("button", { class: "ghost primary", onclick: () => close() }, "OK")));
  }

  function confirmSheet(text, yesLabel, onYes) {
    const close = openSheet(h("h2", {}, "Are you sure?"), h("p", { class: "msg" }, text),
      h("div", { class: "btns" },
        h("button", { class: "ghost", onclick: () => close() }, "Cancel"),
        h("button", { class: "ghost danger", onclick: () => { close(); onYes(); } }, yesLabel)));
  }

  // ---------- page 1: goals ----------
  function goalsPage() {
    const page = h("div");
    const past = !!pastDay;
    const longDate = fmt(viewDate, { weekday: "long", day: "numeric", month: "long" });

    page.append(
      h("div", { class: "top" },
        h("div", {}, h("h1", {}, "Goals"), editing || past ? null : h("div", { class: "subtitle" }, longDate)),
        past
          ? h("button", { class: "ghost", onclick: () => { pastDay = null; render(); } }, "Back to today")
          : h("button", { class: "ghost", onclick: () => { editing = !editing; render(); } }, editing ? "Done" : "Edit"))
    );

    if (past) {
      const marked = !!state.edited[viewDate];
      page.append(h("div", { class: "pastbar" + (marked ? " edited" : "") },
        h("div", { class: "past-date" }, longDate),
        h("div", { class: "past-note" }, marked ? "Edited after the day" : "A previous day. Changes will be marked."),
        marked ? h("span", { class: "corner", title: "Edited after the day" }) : null));
    } else {
      page.append(checkinRow());
      if (editing) page.append(notificationsCard());
    }

    if (!state.goals.length) {
      page.append(h("div", { class: "empty" },
        h("p", {}, "No goals yet."),
        h("button", { class: "ghost", onclick: () => { editing = true; addGoal(); } }, "Add your first goal")));
      if (editing) page.append(backupBox());
      return page;
    }

    if (editing) {
      state.goals.forEach((goal, i) => page.append(goalEditCard(goal, i)));
      page.append(h("button", { class: "ghost wide", onclick: addGoal }, "+ Add goal"), backupBox());
      return page;
    }

    if (past) {
      const shown = state.goals.filter((g) => g.habits.some((x) => viewDate >= x.created));
      if (!shown.length) page.append(h("div", { class: "empty" }, "Nothing was being tracked on this day."));
      shown.forEach((g) => page.append(goalCard(g)));
    } else {
      state.goals.forEach((g) => page.append(goalCard(g)));
    }
    return page;
  }

  // General check-in reminder: shown as a status line, changed in edit mode.
  function checkinRow() {
    const c = state.checkin;
    if (!editing) {
      const at = new Date(`1970-01-01T${c.time}`).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
      const needsPush = c.on || allHabits().some((x) => x.remind);
      const offNote = needsPush && pushState !== "on" && pushState !== "unavailable";
      return h("div", { class: "checkin-wrap" },
        h("div", { class: "checkin" + (c.on ? "" : " off") }, c.on ? `Check-in reminder · ${at}` : "Check-in reminder · off"),
        offNote ? h("div", { class: "checkin warn" }, "Notifications are off, so reminders won't arrive. Tap Edit to turn them on.") : null);
    }
    return h("div", { class: "card" },
      h("div", { class: "sub stack" },
        toggle("Send me a check-in reminder", c.on, (v) => { c.on = v; save(); render(); }),
        c.on ? h("input", { type: "time", class: "plain", value: c.time, onchange: (e) => { c.time = e.target.value || "20:00"; save(); } }) : null,
        h("p", { class: "hint" }, "One daily nudge to open the app and tick things off.")));
  }

  function notificationsCard() {
    const copy = {
      unavailable: "Notifications aren't set up yet.",
      "needs-install": "On iPhone, notifications only work once this is added to your Home Screen. Tap Share, then Add to Home Screen, and open it from the new icon.",
      unsupported: "This browser can't receive notifications.",
      blocked: "Notifications are blocked for this app. Turn them back on in your phone's Settings, under Notifications.",
      off: "Reminders only arrive once notifications are turned on for this device.",
      on: "Notifications are on for this device.",
    }[pushState];
    return h("div", { class: "card" },
      h("div", { class: "sub stack" },
        h("div", { class: "lbl" }, "Notifications"),
        h("p", { class: "hint" }, copy),
        pushState === "off" ? h("button", { class: "ghost primary", onclick: enablePush }, "Turn on notifications") : null,
        pushState === "on" ? h("div", { class: "btns" },
          h("button", { class: "ghost", onclick: testPush }, "Send a test"),
          h("button", { class: "ghost", onclick: disablePush }, "Turn off")) : null));
  }

  const FLAME = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2s5.5 4.6 5.5 10.2A5.5 5.5 0 0 1 12 18a5.5 5.5 0 0 1-5.5-5.8c0-2 .9-3.6 2.1-4.7.1 1.6.9 2.7 2 2.9C10.3 7.6 12 2 12 2z"/><path d="M12 22a3.4 3.4 0 0 1-3.4-3.3c0-1.4 1.2-2.3 1.9-3.2.4.8 1 1.1 1.5 1.1.9-.7 1.4-1.7 1.4-2.7 1.2 1 2 2.5 2 4.1A3.4 3.4 0 0 1 12 22z" opacity=".55"/></svg>';
  const fireTier = (n) => (n >= 30 ? 5 : n >= 14 ? 4 : n >= 7 ? 3 : n >= 3 ? 2 : 1);

  function goalCard(goal) {
    const past = !!pastDay;
    const { n: run, unit } = past ? { n: 0 } : streak(goal); // streaks are about now
    const open = openStrategies.has(goal.id);
    const hasStrategies = !!(goal.strategies && goal.strategies.trim());
    const flame = h("span", { class: "flame" });
    flame.innerHTML = FLAME;
    const card = h("div", { class: "card goal", style: `--hc:${goal.color}` }, h("div", { class: "card-head" },
      h("h2", {}, goal.name || "Untitled"),
      hasStrategies ? h("button", { class: "strat-btn" + (open ? " open" : ""), "aria-expanded": String(open), onclick: () => { open ? openStrategies.delete(goal.id) : openStrategies.add(goal.id); render(); } }, "Strategies", h("i", {}, "▾")) : null,
      h("span", { class: "spacer" }),
      run > 0 ? h("span", { class: `streak f${fireTier(run)}`, title: `${run} ${unit}${run === 1 ? "" : "s"} in a row` }, flame, run, unit === "week" ? h("small", {}, "wk") : null) : null));
    if (open && hasStrategies) card.append(h("div", { class: "strategies" }, goal.strategies));
    const habits = past ? goal.habits.filter((x) => viewDate >= x.created) : goal.habits;
    if (!habits.length) card.append(h("div", { class: "sub" }, h("div", { class: "sub-meta" }, "No habits yet. Tap Edit to add one.")));
    for (const habit of habits) card.append(habitRow(habit));
    return card;
  }

  const pauseMark = () => h("span", { class: "pause", "aria-hidden": "true" }, h("i"), h("i"));

  function habitRow(habit) {
    if (!pastDay && isPaused(habit, viewDate)) {
      return h("div", { class: "sub paused" },
        h("div", { class: "sub-main" },
          h("div", { class: "sub-name" }, habit.name || "Untitled"),
          h("div", { class: "sub-meta" }, `${freqText(habit)} · Paused`)),
        h("div", { class: "pausedside" }, pauseMark(),
          h("button", { class: "ghost small", onclick: () => { setPaused(habit, false); save(); render(); } }, "Resume")));
    }
    const marks = marksOf(viewDate, habit);
    const slots = h("div", { class: "slots" });
    for (let i = 0; i < slotsFor(habit); i++) {
      const o = optOf(habit, marks[i]);
      slots.append(h("div", { class: "slot" },
        h("button", {
          class: "box " + (o ? o.level : ""), "aria-label": `${habit.name}: ${o ? o.label : "not done"}`,
          onclick: () => tapSlot(habit, i),
        }, o ? (o.level === "full" ? "✓" : "~") : ""),
        h("div", { class: "slot-label" }, o ? o.label : "")));
    }

    const meta = [freqText(habit)];
    if (pastDay && isPaused(habit, viewDate)) meta.push("Paused that day");
    if (habit.freq === "week") meta.push(`${weekTicks(habit, weekStart(viewDate)).length}/${habit.n} ${pastDay ? "that" : "this"} week`);
    const note = (entryOf(viewDate, habit) || {}).note;

    return h("div", { class: "sub" },
      h("div", { class: "sub-main" },
        h("div", { class: "sub-name" }, habit.name || "Untitled"),
        h("div", { class: "sub-meta" }, meta.join(" · ")),
        habit.notes && note ? h("div", { class: "sub-note" }, note) : null,
        habit.notes ? h("button", { class: "notebtn" + (note ? " has" : ""), onclick: () => noteSheet(habit) }, note ? "Edit note" : "Add note") : null),
      slots);
  }

  function tapSlot(habit, i) {
    editEntry(viewDate, habit, (e) => {
      while (e.m.length < slotsFor(habit)) e.m.push(null);
      const cur = e.m[i] || null;
      if (cur == null) e.m[i] = habit.options[0].id;
      else {
        const idx = habit.options.findIndex((o) => o.id === cur);
        e.m[i] = idx + 1 < habit.options.length ? habit.options[idx + 1].id : null;
      }
    });
    render();
  }

  function noteSheet(habit) {
    const day = viewDate;
    const e = entryOf(day, habit);
    const ta = h("textarea", { placeholder: "How did it go?", value: e ? e.note : "" });
    const close = openSheet(
      h("h2", {}, habit.name),
      h("div", { class: "field" }, h("label", {}, fmt(day, { weekday: "long", day: "numeric", month: "long" })), ta),
      h("div", { class: "btns" },
        h("button", { class: "ghost", onclick: () => close() }, "Cancel"),
        h("button", { class: "ghost primary", onclick: () => { editEntry(day, habit, (x) => { x.note = ta.value.trim(); }); close(); render(); } }, "Save")));
    ta.focus();
  }

  // ---------- page 1: edit mode ----------
  function addGoal() {
    state.goals.push({ id: uid(), name: "", color: PALETTE[state.goals.length % PALETTE.length], habits: [] });
    save(); render();
    const inputs = document.querySelectorAll("input.name");
    if (inputs.length) inputs[inputs.length - 1].focus();
  }

  function moveGoal(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= state.goals.length) return;
    [state.goals[i], state.goals[j]] = [state.goals[j], state.goals[i]];
    save(); render();
  }

  function goalEditCard(goal, gi) {
    const card = h("div", { class: "card goal", style: `--hc:${goal.color}` });
    card.append(h("div", { class: "card-head" },
      h("input", { class: "name", type: "text", placeholder: "Goal name", value: goal.name, oninput: (e) => { goal.name = e.target.value; save(); } }),
      h("button", { class: "ghost small", "aria-label": "Move up", onclick: () => moveGoal(gi, -1) }, "↑"),
      h("button", { class: "ghost small", "aria-label": "Move down", onclick: () => moveGoal(gi, 1) }, "↓")));
    card.append(h("div", { class: "sub stack" },
      h("div", { class: "lbl" }, "Strategies"),
      h("textarea", { class: "plain strat-edit", placeholder: "Ideas, rules or reminders that help you stick to this goal", value: goal.strategies || "", oninput: (e) => { goal.strategies = e.target.value; save(); } })));
    for (const habit of goal.habits) {
      card.append(h("div", { class: "sub" },
        h("div", { class: "sub-main" }, h("div", { class: "sub-name" }, habit.name || "Untitled"), h("div", { class: "sub-meta" }, freqText(habit) + (isPaused(habit, todayKey()) ? " · Paused" : ""))),
        h("button", { class: "ghost small", onclick: () => habitSheet(goal, habit) }, "Edit")));
    }
    card.append(h("div", { class: "card-foot" },
      h("button", { class: "ghost small", onclick: () => habitSheet(goal, null) }, "+ Habit"),
      h("button", { class: "ghost small danger", onclick: () => {
        confirmSheet(`Delete "${goal.name || "this goal"}" and all its history?`, "Delete", () => {
          forgetLog(goal.habits.map((x) => x.id));
          state.goals = state.goals.filter((x) => x !== goal);
          save(); render();
        });
      } }, "Delete goal")));
    return card;
  }

  function habitSheet(goal, existing) {
    // Work on a copy so Cancel really cancels.
    const habit = existing
      ? JSON.parse(JSON.stringify(existing))
      : { id: uid(), name: "", freq: "day", n: 1, notes: false, remind: false, times: ["09:00"], options: defaultOptions(), created: todayKey(), pauses: [] };

    const body = h("div");
    const draw = () => {
      body.replaceChildren(
        h("div", { class: "field" }, h("label", {}, "Name"),
          h("input", { type: "text", placeholder: "e.g. Take vitamins", value: habit.name, oninput: (e) => { habit.name = e.target.value; } })),

        h("div", { class: "field" }, h("div", { class: "lbl" }, "How often"),
          h("div", { class: "row" },
            stepper(habit.n, 1, habit.freq === "day" ? 6 : 7, (v) => { habit.n = v; draw(); }),
            h("span", {}, "per"),
            choice([{ value: "day", label: "Day" }, { value: "week", label: "Week" }], habit.freq,
              (v) => { habit.freq = v; habit.n = clamp(habit.n, 1, v === "day" ? 6 : 7); draw(); }))),

        h("div", { class: "field" }, h("div", { class: "lbl" }, "Completion levels"),
          habit.options.map((o, i) => h("div", { class: "row optrow" },
            h("input", { type: "text", value: o.label, placeholder: "Label", oninput: (e) => { o.label = e.target.value; } }),
            choice([{ value: "full", label: "Done" }, { value: "partial", label: "Kinda" }], o.level, (v) => { o.level = v; draw(); }, true),
            habit.options.length > 1 ? h("button", { class: "ghost small", "aria-label": "Remove", onclick: () => { habit.options.splice(i, 1); draw(); } }, "✕") : null)),
          h("button", { class: "ghost small", onclick: () => { habit.options.push({ id: "o" + uid(), label: "", level: "partial" }); draw(); } }, "+ Add a level"),
          h("p", { class: "hint" }, "Each tap moves to the next level, then back to empty (not done). Whether a level counts as Done or Kinda decides how it shows in the tracker.")),

        h("div", { class: "field" },
          toggle("Let me add notes", habit.notes, (v) => { habit.notes = v; }),
          toggle("Send me reminders", habit.remind, (v) => { habit.remind = v; draw(); }),
          habit.remind ? [
            habit.times.map((t, i) => h("div", { class: "row optrow" },
              h("input", { type: "time", value: t, onchange: (e) => { habit.times[i] = e.target.value || "09:00"; } }),
              habit.times.length > 1 ? h("button", { class: "ghost small", onclick: () => { habit.times.splice(i, 1); draw(); } }, "✕") : null)),
            h("button", { class: "ghost small", onclick: () => { habit.times.push("18:00"); draw(); } }, "+ Add a time"),
            h("p", { class: "hint" }, "You'll get a notification at each time, unless it's already done."),
          ] : null),

        existing ? h("div", { class: "field" },
          toggle("Pause this habit", isPaused(habit, todayKey()), (v) => { setPaused(habit, v); draw(); }),
          h("p", { class: "hint" }, "Paused days show || in the tracker. Your streak carries on and there are no reminders until you resume.")) : null);
    };
    draw();

    const close = openSheet(
      h("h2", {}, existing ? "Edit habit" : "New habit"),
      body,
      h("div", { class: "btns" },
        h("button", { class: "ghost", onclick: () => close() }, "Cancel"),
        h("button", { class: "ghost primary", onclick: () => {
          habit.name = habit.name.trim();
          if (!habit.name) { alertSheet("Give it a name first."); return; }
          habit.options.forEach((o) => { o.label = o.label.trim() || "Done"; });
          if (existing) goal.habits[goal.habits.indexOf(existing)] = habit; else goal.habits.push(habit);
          save(); close(); render();
        } }, "Save")),
      existing ? h("button", { class: "ghost danger wide", style: "margin:12px 0 0", onclick: () => {
        confirmSheet(`Delete "${existing.name}" and its history?`, "Delete", () => {
          goal.habits = goal.habits.filter((x) => x !== existing);
          forgetLog([existing.id]);
          save(); close(); render();
        });
      } }, "Delete habit") : null);
  }

  // ---------- backup ----------
  function backupBox() {
    const file = h("input", { type: "file", accept: "application/json,.json", style: "display:none", onchange: (e) => {
      const f = e.target.files[0];
      e.target.value = "";
      if (!f) return;
      f.text().then((txt) => {
        let s;
        try { s = JSON.parse(txt); if (!s || !Array.isArray(s.goals)) throw new Error("bad"); }
        catch (err) { alertSheet("That file isn't a backup this version can read."); return; }
        confirmSheet("Replace everything in the app with this backup?", "Replace", () => { state = fromSaved(s); save(); render(); });
      });
    } });
    return h("div", { class: "card" },
      h("div", { class: "card-head" }, h("h2", {}, "Backup")),
      h("div", { class: "sub" }, h("div", { class: "sub-meta" }, "Your data lives only on this phone. Save a backup now and then, in case the phone is lost or reset.")),
      h("div", { class: "card-foot" },
        h("button", { class: "ghost small", onclick: exportBackup }, "Save backup"),
        h("button", { class: "ghost small", onclick: () => file.click() }, "Restore backup"), file));
  }

  async function exportBackup() {
    const name = `backup-${todayKey()}.json`;
    const blob = new Blob([JSON.stringify(state)], { type: "application/json" });
    const f = new File([blob], name, { type: "application/json" });
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f], title: name }); return; } catch (e) { if (e.name === "AbortError") return; }
    }
    const a = h("a", { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
  }

  // ---------- page 2: tracker ----------
  function trackerPage() {
    const page = h("div");
    page.append(h("div", { class: "top" }, h("h1", {}, "Tracker")));

    const goals = state.goals.filter((g) => g.habits.length);
    if (!goals.length) {
      page.append(h("div", { class: "empty" }, "Add a goal with some habits first, then they'll show up here."));
      return page;
    }

    const today = todayKey();
    const from = monthStart(anchor), to = monthEnd(anchor);
    const days = [];
    for (let k = from; k <= to; k = addDays(k, 1)) days.push(k);

    const go = (k) => () => { anchor = k; render(); };
    page.append(h("div", { class: "month" },
      h("button", { class: "ghost", "aria-label": "Earlier", disabled: from <= monthStart(earliestStart()), onclick: go(addDays(from, -1)) }, "‹"),
      h("div", { class: "label" }, fmt(from, { month: "long", year: "numeric" })),
      h("button", { class: "ghost", "aria-label": "Later", disabled: to >= today, onclick: go(addDays(to, 1)) }, "›")));

    page.append(monthTable(goals, days, today));
    page.append(h("div", { class: "key" },
      h("span", {}, h("b", { class: "tick full" }, "✓"), " done"),
      h("span", {}, h("b", { class: "tick partial" }, "~"), " kinda"),
      h("span", {}, pauseMark(), " paused"),
      h("span", {}, h("i", { class: "corner-key" }), " edited later"),
      h("span", { class: "tip" }, "Tap a date to view or edit that day.")));
    page.append(monthChart(days, today));
    return page;
  }

  // Days run downwards, habits across (kept in goal order, marked with the goal's colour).
  // Daily habits get a cell per day; weekly habits get one tall cell per week with a progress bar.
  // Lines are only drawn between cells, like a noughts-and-crosses board.
  function monthTable(goals, days, today) {
    const columns = goals.flatMap((g) => g.habits.map((x) => ({ habit: x, goal: g })));

    const head = h("thead", {}, h("tr", {},
      h("th", { class: "datecol" }, ""),
      columns.map(({ habit, goal }) => h("th", { class: "habithead", scope: "col", style: `--hc:${goal.color}` },
        h("span", { class: "slant" }, habit.name || "Untitled")))));

    const body = h("tbody");
    days.forEach((k, row) => {
      const edited = !!state.edited[k];
      const tr = h("tr", { class: k === today ? "today" : "" },
        h("th", { class: "datecol", scope: "row" },
          h("button", {
            class: "datebtn", disabled: k > today,
            "aria-label": `${fmt(k, { weekday: "long", day: "numeric", month: "long" })}${edited ? ", edited later" : ""}`,
            onclick: () => openDay(k),
          }, h("small", {}, fmt(k, { weekday: "short" })), h("span", {}, parseKey(k).getDate())),
          edited ? h("span", { class: "corner" }) : null));

      columns.forEach(({ habit }) => {
        if (habit.freq === "day") {
          tr.append(dayCell(habit, k, today));
          return;
        }
        const ws = weekStart(k);
        if (row !== 0 && ws !== k) return; // covered by the tall cell above
        const lastOfWeek = addDays(ws, 6);
        const end = lastOfWeek < days[days.length - 1] ? lastOfWeek : days[days.length - 1];
        const span = Math.round((parseKey(end) - parseKey(k)) / 86400000) + 1;
        tr.append(weekCell(habit, ws, span, today));
      });
      body.append(tr);
    });

    const width = `min(100%, ${46 + columns.length * 36}px)`; // slim columns that only squeeze when there are many
    return h("div", { class: "tablebox" }, h("table", { class: "log", style: `width:${width}` }, head, body));
  }

  // One unbroken upright bar: it fills from the top like the days, done first, then kinda.
  function fillBar(ticks, n) {
    const counted = ticks.slice(0, n);
    const done = counted.filter((t) => t.level === "full").length;
    const part = (cls, count) => (count ? h("i", { class: cls, style: `height:${(count / n) * 100}%` }) : null);
    return h("div", { class: "fill" }, part("seg-full", done), part("seg-partial", counted.length - done));
  }

  function dayCell(habit, k, today) {
    const status = dayStatus(habit, k);
    if (status === "na") return h("td", { class: "na" });
    if (k > today) return h("td", { class: "future" });
    if (status === "paused") return h("td", { class: "paused", "aria-label": `${habit.name}, ${fmt(k, { day: "numeric", month: "short" })}: paused` }, pauseMark());
    const ticks = dayTicks(habit, k);
    let content = null;
    if (ticks.length) {
      content = habit.n > 1
        ? fillBar(ticks, habit.n) // several times a day: how much of the day's count is done
        : h("span", { class: "tick " + status }, status === "full" ? "✓" : "~");
    }
    const label = `${habit.name}, ${fmt(k, { day: "numeric", month: "short" })}: ${habit.n > 1 ? `${ticks.length} of ${habit.n}` : status === "full" ? "done" : status === "partial" ? "kinda" : "blank"}`;
    return h("td", { "aria-label": label }, content);
  }

  function weekCell(habit, ws, span, today) {
    const attrs = (cls) => ({ class: "week " + cls, rowspan: span });
    if (addDays(ws, 6) < habit.created) return h("td", attrs("na"));
    if (ws > today) return h("td", attrs("future"));
    if (weekPaused(habit, ws)) {
      return h("td", Object.assign(attrs("paused"), { "aria-label": `${habit.name}, week of ${fmt(ws, { day: "numeric", month: "short" })}: paused` }),
        h("div", { class: "weekfill pausebox" }, pauseMark()));
    }
    const ticks = weekTicks(habit, ws);
    return h("td", Object.assign(attrs(""), { "aria-label": `${habit.name}, week of ${fmt(ws, { day: "numeric", month: "short" })}: ${ticks.length} of ${habit.n}` }),
      h("div", { class: "weekfill" }, fillBar(ticks, habit.n)));
  }

  // What got done on one day. A tick toward a weekly habit counts the same as any other.
  function dayTotals(k) {
    const t = { full: 0, partial: 0 };
    for (const x of allHabits()) {
      if (x.freq === "day") {
        const s = dayStatus(x, k);
        if (s === "full") t.full++; else if (s === "partial") t.partial++;
      } else {
        for (const id of marksOf(k, x)) {
          const o = optOf(x, id);
          if (o) t[o.level === "full" ? "full" : "partial"]++;
        }
      }
    }
    return t;
  }

  function monthChart(days, today) {
    const series = [
      { key: "full", label: "Done" },
      { key: "partial", label: "Kinda" },
    ];
    const data = days.map((k) => (k > today ? null : dayTotals(k)));
    const sum = (d) => (d ? d.full + d.partial : 0);
    const peak = Math.max(1, allHabits().length, ...data.map(sum));
    const step = Math.max(1, Math.ceil(peak / 4));
    const max = Math.ceil(peak / step) * step;

    const W = 340, H = 170, L = 22, R = 4, T = 8, B = 20;
    const plotW = W - L - R, plotH = H - T - B, band = plotW / days.length;
    const y = (v) => T + plotH - (v / max) * plotH;

    const readout = h("div", { class: "readout", "aria-live": "polite" });
    const describe = (i) => {
      const d = data[i];
      readout.textContent = `${fmt(days[i], { weekday: "short", day: "numeric", month: "short" })}: ${d.full} done · ${d.partial} kinda`;
    };

    const chart = svg("svg", { class: "chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Habits completed each day this month" });

    for (let v = 0; v <= max; v += step) {
      chart.append(svg("line", { class: v === 0 ? "axis" : "gridline", x1: L, x2: W - R, y1: y(v), y2: y(v) }),
        svg("text", { class: "ylab", x: L - 5, y: y(v) + 3, "text-anchor": "end" }, v));
    }

    const marker = svg("rect", { class: "marker", x: L, y: T, width: band, height: plotH, visibility: "hidden" });
    chart.append(marker);

    days.forEach((k, i) => {
      const x = L + i * band;
      const date = parseKey(k).getDate();
      if (date === 1 || date % 5 === 0) chart.append(svg("text", { class: "xlab", x: x + band / 2, y: H - 6, "text-anchor": "middle" }, date));
      const d = data[i];
      if (!d) return;
      let base = 0;
      const present = series.filter((s) => d[s.key]);
      present.forEach((s, j) => {
        const top = y(base + d[s.key]);
        const bottom = y(base) - (j ? 1.5 : 0); // small gap between stacked parts
        const w = band * 0.7, bx = x + (band - w) / 2, ht = Math.max(1, bottom - top);
        const r = j === present.length - 1 ? Math.min(2.5, w / 2, ht) : 0; // rounded only at the top end
        chart.append(svg("path", { class: "bar-" + s.key, d: `M${bx},${bottom}V${top + r}Q${bx},${top} ${bx + r},${top}H${bx + w - r}Q${bx + w},${top} ${bx + w},${top + r}V${bottom}Z` }));
        base += d[s.key];
      });
      const pick = () => { marker.setAttribute("x", x); marker.setAttribute("visibility", "visible"); describe(i); };
      chart.append(svg("rect", { class: "hit", x, y: T, width: band, height: plotH, "data-day": k, onclick: pick, onpointerenter: pick }));
    });

    const last = data.reduce((acc, d, i) => (d ? i : acc), -1);
    if (last >= 0) describe(last); else readout.textContent = "Nothing to show yet.";

    return h("div", { class: "chartbox" },
      h("h3", {}, "Done each day"),
      h("div", { class: "chartkey" }, series.map((s) => h("span", {}, h("i", { class: "sw-" + s.key }), s.label))),
      chart, readout);
  }

  // ---------- notifications ----------
  // The reminder job (see worker/) does the actual sending; here we subscribe this phone to it
  // and keep it told about the schedule and what's already done today.
  const PUSH_URL = "https://daily-push.tm-apps.workers.dev"; // address of the deployed reminder job
  const VAPID_PUBLIC = "BB9Q5PRn8qjHvenbZBjCiQpnvTm1syJsuqp2Aj8zx-VMZYycAqrQhskyRvfXR6S_EJPnWY_32ILwFSyHGji7iPg";
  let pushState = "unavailable"; // unavailable | needs-install | unsupported | blocked | off | on

  const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isStandalone = () => navigator.standalone === true || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
  const keyBytes = (s) => {
    const raw = atob((s + "=".repeat((4 - (s.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  };

  async function currentSub() {
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }

  async function refreshPushState() {
    let next;
    if (!PUSH_URL) next = "unavailable";
    else if (isIOS() && !isStandalone()) next = "needs-install";
    else if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) next = "unsupported";
    else if (Notification.permission === "denied") next = "blocked";
    else {
      try { next = Notification.permission === "granted" && (await currentSub()) ? "on" : "off"; } catch (e) { next = "unsupported"; }
    }
    if (next !== pushState) { pushState = next; if (!document.querySelector(".overlay")) render(); }
  }

  async function pushPost(path, body) {
    const res = await fetch(PUSH_URL + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  // Everything the job needs: reminder times, the check-in, and what's already done today.
  function syncPayload(sub) {
    const today = todayKey();
    const items = [], skipIds = [];
    let pending = 0;
    for (const goal of state.goals) for (const habit of goal.habits) {
      if (isPaused(habit, today)) continue; // paused: nothing due, no reminders
      const marks = marksOf(today, habit);
      const done = habit.freq === "day"
        ? Array.from({ length: habit.n }, (_, i) => marks[i]).every(Boolean)
        : marks.some(Boolean) || weekTicks(habit, weekStart(today)).length >= habit.n;
      if (!done) pending++;
      if (habit.remind && habit.times && habit.times.length) {
        items.push({ id: habit.id, title: habit.name, body: goal.name || "", times: habit.times });
        if (done) skipIds.push(habit.id);
      }
    }
    return {
      subscription: sub.toJSON(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      items, checkin: state.checkin, skip: { date: today, ids: skipIds, allDone: pending === 0 },
    };
  }

  let syncTimer = 0;
  function scheduleSync() {
    if (pushState !== "on") return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, 1500);
  }
  async function syncNow() {
    if (pushState !== "on") return;
    try {
      const sub = await currentSub();
      if (sub) await pushPost("/sync", syncPayload(sub));
    } catch (e) { /* offline: it tries again next time the app opens */ }
  }

  async function enablePush() {
    try {
      if ((await Notification.requestPermission()) !== "granted") { await refreshPushState(); render(); return; }
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription())
        || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC) }));
      await pushPost("/sync", syncPayload(sub));
      pushState = "on";
      render();
    } catch (e) {
      alertSheet("Couldn't turn on notifications. Check your connection and try again.");
    }
  }

  async function disablePush() {
    try {
      const sub = await currentSub();
      if (sub) { const endpoint = sub.endpoint; await sub.unsubscribe(); pushPost("/unsubscribe", { endpoint }).catch(() => {}); }
    } catch (e) { /* already off */ }
    pushState = "off";
    render();
  }

  async function testPush() {
    try {
      const sub = await currentSub();
      await pushPost("/sync", syncPayload(sub));
      await pushPost("/test", { endpoint: sub.endpoint });
      alertSheet("Sent. It should arrive in a few seconds.");
    } catch (e) {
      alertSheet("The test didn't go through. Check your connection and try again.");
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshPushState().then(syncNow);
  });

  // ---------- start ----------
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  // If the app was left open overnight, roll over to the new day.
  let lastToday = todayKey();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !document.querySelector(".overlay")) {
      const t = todayKey();
      if (t !== lastToday) { lastToday = t; pastDay = null; anchor = t; render(); }
    }
  });
  render();
  refreshPushState().then(syncNow);
})();
