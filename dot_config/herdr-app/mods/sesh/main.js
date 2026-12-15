// sesh-style picker (https://github.com/joshmedeski/sesh), opened by Ctrl+A o (Ctrl+A A: agents).
// Two views, flipped with Tab: spaces (Herdr spaces = sesh's tmux sessions) and
// agents (every agent, sub-agents under their
// parent). ^s narrows either view to one machine. fzf's default layout: list grows up from the
// ⚡ prompt, preview on the right. View and machine are kept in shared "sesh.view" / "sesh.machine".
// Ctrl keys come through keys.json "mod:sesh" (Ctrl+A is the global prefix otherwise).

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, agents, terminals, machines, run, hc, exec, home, theme, props, closeOverlay, openOverlay,
  nextCommand, appHome, checking, shared, setShared, notify } from "herdr";

const ICON = { all: "󰍹", local: "", server: "󰒋", space: "", recent: "", agent: "", machine: "" };
const SPACE_MODES = [
  ["all", "^a", "all"], ["space", "^t", "spaces"], ["recent", "^r", "recent"],
];
const AGENT_MODES = [["all", "^a", "all"], ["needs", "^b", "needs you"], ["working", "^w", "working"], ["idle", "^e", "idle"]];
const RANK = { blocked: 0, done: 1, working: 2, idle: 3 };
const ROW = 24;
const HERE = "@here";
const FOLDERS = "@folders"; // group key for the recent view's list (every machine's spaces, last used first)

// fzf-ish: subsequence match, bonus for runs and word starts. Returns null or {score, hits}.
function fuzzy(text, q) {
  if (!q) return { score: 0, hits: [] };
  const s = text.toLowerCase(), hits = [];
  let score = 0, j = 0, prev = -2;
  for (let i = 0; i < s.length && j < q.length; i++) {
    if (s[i] !== q[j]) continue;
    score += 1 + (i === prev + 1 ? 3 : 0) + (i === 0 || "/-_. ".includes(s[i - 1]) ? 2 : 0);
    hits.push(i); prev = i; j++;
  }
  return j === q.length ? { score: score - s.length * 0.01, hits } : null;
}

// "vps/t7" -> "vps"; "t7" -> null (this computer).
const machineOf = (address) => (address?.includes("/") ? address.split("/")[0] : null);

// The day a space was last shown (shared "space.visited", recorded by asgard-tabs), as a bucket:
// today, yesterday, each earlier day of this week (Mon start), last week, older, never.
// order: 0 = newest. Returns {key, label, order}.
const DAY_MS = 86400000;
// The mod engine ignores toLocaleDateString options, so dates are formatted by hand.
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function dayBucket(ms, now = new Date()) {
  if (!ms) return { key: "never", label: "Never opened", order: 1e9 };
  const t = new Date(ms);
  const start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((start(now) - start(t)) / DAY_MS);
  const weekday = (now.getDay() + 6) % 7; // days since Monday
  if (diff <= 0) return { key: "today", label: "Today", order: 0 };
  if (diff === 1) return { key: "yday", label: "Yesterday", order: 1 };
  if (diff <= weekday) {
    const label = `${WEEKDAYS[t.getDay()]} ${t.getDate()}`;
    return { key: `d${diff}`, label, order: diff };
  }
  if (diff <= weekday + 7) return { key: "lastweek", label: "Last week", order: 100 };
  return { key: "older", label: "Older", order: 101 };
}
// Time shown on a space row: HH:MM this week, "30 Nov" before.
function visitTime(ms, bucketKey) {
  if (!ms) return "";
  const t = new Date(ms);
  if (bucketKey === "lastweek" || bucketKey === "older") return `${t.getDate()} ${MONTHS[t.getMonth()]}`;
  return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
}

// One colour per machine, the same everywhere in sesh. Okabe-Ito palette: stays distinguishable
// with protanopia (and deuteranopia). This computer is sky blue; the others take the rest in name
// order, so a machine keeps its colour as long as the set of machines is unchanged.
const LOCAL_COLOR = "#56B4E9";
const MACHINE_COLORS = ["#E69F00", "#009E73", "#CC79A7", "#F0E442", "#0072B2", "#D55E00", "#BBBBBB"];
function machineColor(t, name) {
  if (name === FOLDERS) return t.muted;
  if (!name || name === HERE) return LOCAL_COLOR;
  const names = machines().map((m) => m.name).filter(Boolean).sort();
  const i = Math.max(0, names.indexOf(name));
  return MACHINE_COLORS[i % MACHINE_COLORS.length];
}

function programIcon(p, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(13).flex_none().text_color(color) : image(p.icon).w(13).h(13).flex_none();
}

export default class Sesh extends View {
  init(_props, cx) {
    this.home = home();
    // The last filter used in each view, kept in shared "sesh.mode" / "sesh.amode".
    const sm = shared("sesh.mode"), am = shared("sesh.amode");
    this.mode = SPACE_MODES.some(([m]) => m === sm) ? sm : "all";   // spaces view filter
    this.amode = AGENT_MODES.some(([m]) => m === am) ? am : "all";  // agents view filter
    this.filter = "";
    this.reset();
    this.preview = {};
    this.marked = new Set(); // row keys marked with Ctrl+V / ⌘-click / Shift-click (spaces "s:", agents "a:")
    this.anchor = null;      // where a Shift-click range starts
    this.input = InputState.new({ placeholder: "" });
    this.picking = false; // ^s: the list shows machines; Enter applies one, Esc goes back
    this.saved = "";      // the view's query while picking
    this.mstate = {};     // machine name -> hc state ("connected", "needs_login", "unreachable", ...)
    this.minfo = {};      // machine name -> its `hc machine ls` record (host, why, ...)
    this.login = null;    // a running `hc machine login`: see startLogin()
    this.pw = InputState.new({ placeholder: "" });
    this.pw.set_masked(true);
    this.pw.on("submit", (_e, cx) => { this.sendPassword(); cx.notify(); });
    this.input.on("change", (_e, cx) => {
      const v = this.input.value();
      if (v === this.filter || this.login) return;
      this.filter = v; this.reset(); cx.notify();
    });
    this.input.on("submit", (_e, cx) => {
      const r = this.rows()[this.at];
      if (this.login) this.loginEnter(cx);
      else if (this.pending) this.confirmPending(true);
      else this.picking ? this.closePicker(r, cx) : this.go(r, cx);
      cx.notify();
    });
    this.input.focus();
    cx.timer.after(400, () => this.input.focus());
    this.handle = cx.focus_handle();
    // Herdr/GPUI use Tab for focus movement, so it never reaches on_key_down: bind it in our context.
    cx.bind_keys([
      { keystroke: "tab", action: "sesh_view", context: "Sesh" },
      { keystroke: "shift-tab", action: "sesh_view", context: "Sesh" },
    ]);
    if (checking()) return;
    cx.spawn(async (cx) => {
      await this.loadMachines();
      cx.notify();
    });
    cx.spawn(async (cx) => {
      for (;;) { this.command(await nextCommand(), cx); cx.notify(); }
    });
  }

  close() { this.stopLogin(); closeOverlay(props().overlay); }

  // `hc machine ls`: read each time sesh opens, and while a login runs.
  async loadMachines() {
    try {
      const r = await hc(["machine", "ls", "--json"]);
      for (const m of JSON.parse(r.stdout).machines ?? []) { this.mstate[m.name] = m.state; this.minfo[m.name] = m; }
    } catch {}
  }

  // Enter on a "needs login" machine: run `hc machine login <name>` in a hidden core terminal (no
  // herdr labels, so it never shows as a tab) and watch its screen. A Tailscale link opens in the
  // browser; a password / passphrase / code prompt shows a masked field here, sent with `hc send`.
  // phase: starting | link | password | checking | other | failed.
  startLogin(name, cx) {
    this.stopLogin();
    const login = this.login = { machine: name, phase: "starting", address: null, lines: "", url: null,
      opened: false, prompts: 0, sentAt: 0, prompt: null, error: null };
    this.handle.focus();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["run", "--bg", "--json", "--no-parent", "--no-notify", "--label", `sesh.login=${name}`,
          "--", "hc", "machine", "login", name]);
        login.address = JSON.parse(r.stdout).address;
        if (!login.address) throw new Error(r.stderr || r.stdout || "hc run gave no terminal");
      } catch (e) {
        login.phase = "failed"; login.error = String(e?.message ?? e); cx.notify(); return;
      }
      if (this.login !== login) return this.dropTerminal(login.address, true); // cancelled meanwhile
      cx.notify();
      for (let n = 1; this.login === login; n++) {
        await cx.sleep(350);
        if (this.login !== login) return;
        let text = "", info = null;
        try {
          text = (await hc(["read", login.address, "--lines", "40"])).stdout;
          info = JSON.parse((await hc(["get", login.address, "--json"])).stdout);
        } catch {}
        if (this.login !== login) return;
        const finished = info && info.state !== "live";
        if (finished || n % 8 === 0) await this.loadMachines();
        this.readLogin(login, text, finished ? info : null);
        cx.notify();
        if (login.phase === "failed") return;
        if (login.phase === "done") return this.finishLogin(login);
      }
    });
  }

  // Works out the phase from the login terminal's screen. info: set once the terminal has ended.
  readLogin(login, text, info) {
    const clean = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "").replace(/\s+$/, "");
    const all = clean.split("\n").map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim());
    login.lines = all.slice(-8).join("\n");
    const last = all[all.length - 1] ?? "";
    const promptRe = /(password|passphrase|verification code|one-time|otp|pin)[^\n]*[:?]\s*$/i;
    const url = clean.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0] ?? clean.match(/https?:\/\/[^\s"'<>]+/)?.[0];
    if (info) {
      const ok = info.exit_code === 0 || this.mstate[login.machine] === "connected";
      login.phase = ok ? "done" : "failed";
      if (!ok) login.error = all.filter((l) => !/^hint:/.test(l)).slice(-3).join("\n") || `exited with ${info.exit_code}`;
      return;
    }
    if (this.mstate[login.machine] === "connected" && login.phase === "link") { login.phase = "done"; return; }
    login.prompts = all.filter((l) => promptRe.test(l)).length;
    if (promptRe.test(last)) {
      if (login.phase === "password") return;
      // Still the prompt we answered: the answer hasn't been taken yet.
      if (login.phase === "checking" && login.prompts <= login.sentAt) return;
      // The same prompt again after an answer: refused. A different one (a 2FA code) is a new question.
      if (login.phase === "checking" && last.trim() === login.prompt) {
        const why = all[all.length - 2] ?? "";
        login.error = /denied|incorrect|wrong|invalid|failed/i.test(why) ? why.trim() : "Wrong password, try again.";
      } else login.error = null;
      login.phase = "password";
      login.prompt = last.trim();
      this.pw.set_value("");
      this.pw.focus();
      return;
    }
    if (url) {
      login.url = url;
      if (!login.opened) { login.opened = true; exec("open", [url]).catch(() => {}); }
      login.phase = "link";
      return;
    }
    if (login.phase === "password" || login.phase === "checking") { login.phase = "checking"; return; }
    if (/\?\s*$|\(yes\/no/i.test(last)) { login.phase = "other"; return; }
  }

  sendPassword() {
    const login = this.login;
    if (!login || login.phase !== "password" || !login.address) return;
    const pw = this.pw.value();
    this.pw.set_value("");
    login.error = null;
    login.phase = "checking";
    login.sentAt = login.prompts; // a prompt beyond these is a new question (or a refusal)
    this.handle.focus();
    hc(["send", "--force", login.address, pw]).catch((e) => { login.error = String(e?.message ?? e); });
  }

  finishLogin(login) {
    const name = login.machine;
    this.dropTerminal(login.address, false);
    this.login = null;
    this.mstate[name] = "connected";
    this.input.focus();
    notify({ title: `${name} connected`, body: "Its spaces and agents show in sesh again.", level: "success" });
  }

  // Esc / Cancel / closing sesh: end a running login so nothing waits for a password.
  stopLogin() {
    const login = this.login;
    if (!login) return;
    this.login = null;
    this.pw.set_value("");
    if (login.address) this.dropTerminal(login.address, login.phase !== "failed");
    this.input?.focus();
  }

  dropTerminal(address, kill) {
    (kill ? hc(["kill", address]) : Promise.resolve()).then(() => hc(["rm", address])).catch(() => {});
  }

  // Enter while the login card shows: password -> send; failed -> try again.
  loginEnter(cx) {
    const l = this.login;
    if (!l) return;
    if (l.phase === "password") this.sendPassword();
    else if (l.phase === "failed") this.startLogin(l.machine, cx);
  }

  get view() { return shared("sesh.view") === "agents" ? "agents" : "spaces"; }
  setView(v) { if (v !== this.view) { setShared("sesh.view", v); this.reset(); } }
  toggleView() { this.setView(this.view === "agents" ? "spaces" : "agents"); }

  get machine() { return shared("sesh.machine") ?? null; }
  onMachine(m) { // m: a machine name or null (this computer)
    const want = this.machine;
    return want === null || (want === HERE ? m == null : m === want);
  }
  machineLabel() { const m = this.machine; return m === null ? "all machines" : m === HERE ? "this computer" : m; }

  reset() { this.at = 0; this.top = 0; this.pickMatch = true; }

  setQuery(v) { this.filter = v; this.input.set_value(v); this.reset(); }

  openPicker() {
    if (this.picking) return;
    this.saved = this.filter;
    this.picking = true;
    this.setQuery("");
    const i = this.rows().findIndex((r) => r.value === this.machine);
    this.at = Math.max(0, i);
  }

  // r: a machine row to apply, or null to go back unchanged. A machine that needs a login logs in
  // first (the picker stays; the row turns green once connected).
  closePicker(r, cx) {
    if (!this.picking) return;
    if (r?.login) { if (cx && !this.login) this.startLogin(r.value, cx); return; }
    if (r) setShared("sesh.machine", r.value);
    this.picking = false;
    this.setQuery(this.saved);
  }

  // all machines, this computer, connected machines, then the rest (dimmed, still pickable).
  machineRows() {
    const sp = spaces(), ag = agents();
    const stats = (match) => {
      const a = ag.filter((x) => match(machineOf(x.address)));
      return { spaces: sp.filter((x) => match(x.machine)).length, agents: a.length,
        working: a.filter((x) => x.status === "working").length,
        blocked: a.filter((x) => x.status === "blocked").length };
    };
    const names = machines().map((m) => m.name).filter(Boolean);
    const st = (n) => this.mstate[n] ?? (machines().find((m) => m.name === n)?.layout === "ready" ? "connected" : "unreachable");
    const up = (n) => st(n) === "connected";
    const rank = (n) => (up(n) ? 0 : st(n) === "needs_login" ? 1 : 2);
    names.sort((a, b) => (rank(a) - rank(b)) || a.localeCompare(b));
    return [
      { kind: "machine", key: "m:all", label: "all machines", value: null, icon: ICON.all, up: true, ...stats(() => true) },
      { kind: "machine", key: "m:here", label: "this computer", value: HERE, icon: ICON.local, up: true, ...stats((m) => m == null) },
      ...names.map((n) => ({ kind: "machine", key: `m:${n}`, label: n, value: n, icon: ICON.server, up: up(n),
        state: st(n), login: st(n) === "needs_login", ...stats((m) => m === n) })),
    ];
  }

  setMode(m, cx) {
    this.setView("spaces");
    this.mode = m; this.reset();
    setShared("sesh.mode", m);
  }

  setAgentMode(m) { this.setView("agents"); this.amode = m; this.reset(); setShared("sesh.amode", m); }

  command(c, cx) {
    const sel = this.rows()[this.at];
    const agentView = this.view === "agents";
    if (this.login) return; // the login card takes Enter / Esc only
    if (this.pending && c !== "kill") return; // the confirm card takes Enter / Ctrl+D / Esc only
    if (c === "view") this.toggleView();
    else if (c === "machine") this.picking ? this.move(1) : this.openPicker();
    else if (c === "space" && this.picking && !this.filter) this.closePicker(sel, cx);
    else if (c === "space" && this.picking) this.input.replace(" ");
    else if (this.picking) { // ^j ^k move, ^l uses (or logs in to) the machine, ^h goes back
      if (c === "down") this.move(-1);
      else if (c === "up") this.move(1);
      else if (c === "open") this.closePicker(sel, cx);
      else if (c === "fold") this.closePicker(null);
      return; // view filters and actions wait until a machine is picked
    }
    else if (c === "all") agentView ? this.setAgentMode("all") : this.setMode("all", cx);
    else if (c === "spaces") this.setMode("space", cx);
    else if (c === "recent") this.setMode("recent", cx);
    else if (c === "needs") this.setAgentMode("needs");
    else if (c === "working") this.setAgentMode("working");
    else if (c === "idle") this.setAgentMode("idle");
    else if (c === "kill") this.pending ? this.confirmPending(true) : this.marks().length ? this.killMarked() : this.kill(sel);
    else if (c === "mark") this.mark(sel);
    else if (c === "rename") this.rename(sel);
    else if (c === "pin" && sel?.kind === "agent") run("terminal.pin", { terminal: sel.address, pinned: !sel.agent?.pinned });
    else if (c === "fold") this.fold(sel, true);
    else if (c === "space") {
      // Space picks the row while the search is empty; otherwise it types a space.
      if (this.filter) this.input.replace(" ");
      else this.go(sel);
    }
    else if (c === "open") this.fold(sel, false);
    else if (c === "down") this.move(-1);
    else if (c === "up") this.move(1);
  }

  // Machine groups: every machine starts open each time sesh opens, so all machines' spaces show
  // together. ^h / a header click folds one only until sesh closes; ^l / Enter opens it again.
  isFolded(m) { return (this.closed ??= new Set()).has(m.value); }
  setFolded(m, folded) { this.closed ??= new Set(); folded ? this.closed.add(m.value) : this.closed.delete(m.value); }
  // Day groups under a machine: Today and Yesterday start open, older days folded. A fold or open
  // is kept until sesh closes, as for machines. Key: "<machine>|<day key>".
  isDayFolded(mkey, dkey) {
    const k = `${mkey}|${dkey}`;
    return this.dayFold?.has(k) ? this.dayFold.get(k) : !(dkey === "today" || dkey === "yday");
  }
  // sel: a day header; fold it (true) or open it (false), keeping the selection on it.
  foldDay(sel, folded) {
    (this.dayFold ??= new Map()).set(`${sel.mkey}|${sel.dkey}`, folded);
    const rows = this.rows();
    const i = folded ? rows.findIndex((r) => r.kind === "day" && r.mkey === sel.mkey && r.dkey === sel.dkey)
      : rows.findIndex((r) => r.kind === "space" && r.mkey === sel.mkey && r.dkey === sel.dkey);
    this.at = Math.max(0, i);
  }
  // sel: a header or a row. ^h on a space folds its day, ^h on a day folds its machine; ^l opens.
  fold(sel, folded) {
    if (!sel || this.picking) return;
    if (sel.kind === "day") {
      if (!folded) return sel.folded ? this.foldDay(sel, false) : undefined;
      return this.fold({ kind: "space", mkey: sel.mkey }, true);
    }
    if (sel.kind === "space" && sel.dkey && folded && !this.filter) return this.foldDay(sel, true);
    const value = sel.kind === "head" ? sel.value : sel.mkey;
    const m = value === FOLDERS ? this.foldersHead() : this.machineRows().find((x) => x.value === value);
    if (!m || this.isFolded(m) === folded) return;
    this.setFolded(m, folded);
    const rows = this.rows();
    const i = folded ? rows.findIndex((r) => r.kind === "head" && r.value === value)
      : rows.findIndex((r) => r.mkey === value);
    this.at = Math.max(0, i);
  }
  selectable(r) { return r && ((r.kind !== "head" && r.kind !== "day") || r.folded || !r.count); }

  // Marked rows that still exist, in this view (spaces or agents), from the unfiltered list.
  marks() {
    if (!this.marked.size) return [];
    const all = this.view === "agents" ? this.agentRows() : this.spaceRows();
    return all.filter((r) => this.marked.has(r.key));
  }
  markable(r) { return r && (r.kind === "space" || r.kind === "agent"); }
  // Ctrl+V: mark or unmark the row (a header: all of that machine's rows), then move to the next.
  mark(sel) {
    if (!sel || this.picking) return;
    if (sel.kind === "day") {
      const all = this.rows().filter((r) => r.kind === "space" && r.mkey === sel.mkey && r.dkey === sel.dkey);
      const day = this.spaceRows().filter((r) => r.kind === "space" && r.mkey === sel.mkey
        && dayBucket((shared("space.visited") ?? {})[r.space.id]).key === sel.dkey);
      const list = all.length ? all : day;
      const on = list.every((r) => this.marked.has(r.key));
      for (const r of list) on ? this.marked.delete(r.key) : this.marked.add(r.key);
    } else if (sel.kind === "head") {
      const all = (this.view === "agents" ? this.agentRows() : this.spaceRows()).filter((r) => this.markable(r) && r.mkey === sel.value);
      const on = all.every((r) => this.marked.has(r.key));
      for (const r of all) on ? this.marked.delete(r.key) : this.marked.add(r.key);
    } else if (this.markable(sel)) {
      this.marked.has(sel.key) ? this.marked.delete(sel.key) : this.marked.add(sel.key);
      this.anchor = sel.key;
    }
    this.move(1);
  }
  // ⌘-click toggles one row; Shift-click marks everything between the last marked row and this one.
  clickMark(r, e) {
    if (!this.markable(r)) return;
    const rows = this.rows();
    const from = rows.findIndex((x) => x.key === this.anchor), to = rows.findIndex((x) => x.key === r.key);
    if (e.modifiers.shift && from >= 0) {
      for (let k = Math.min(from, to); k <= Math.max(from, to); k++) if (this.markable(rows[k])) this.marked.add(rows[k].key);
    } else {
      this.marked.has(r.key) ? this.marked.delete(r.key) : this.marked.add(r.key);
    }
    this.anchor = r.key;
    this.at = to;
  }
  // Close/kill ask inside sesh (a card over the list): Enter or Ctrl+D confirms, Esc cancels, and
  // sesh stays open afterwards so you can keep going.
  killMarked() {
    const rows = this.marks();
    if (!rows.length) return;
    const agentsView = rows[0].kind === "agent";
    const n = rows.length, names = rows.map((r) => r.label);
    this.pending = agentsView ? {
      title: `Kill ${n} agent${n > 1 ? "s" : ""}?`,
      detail: `${names.join(", ")}. Their sub-agents end too.`,
      commands: rows.map((r) => ({ name: "terminal.kill", args: { terminal: r.address } })),
    } : {
      title: `Close ${n} space${n > 1 ? "s" : ""}?`,
      detail: `${names.join(", ")}. Their terminals and agents end.`,
      commands: rows.map((r) => ({ name: "space.close", args: { id: r.space.id, confirmed: true } })),
    };
  }

  kill(sel) {
    if (sel?.kind === "space") {
      const n = sel.space.tabs.length;
      this.pending = {
        title: `Close space ${sel.space.name}?`,
        detail: `${n} tab${n === 1 ? "" : "s"}${sel.space.machine ? " on " + sel.space.machine : ""}. Its terminals and agents end.`,
        commands: [{ name: "space.close", args: { id: sel.space.id, confirmed: true } }] };
    } else if (sel?.kind === "agent") {
      this.pending = {
        title: `Kill ${sel.label}?`, detail: `${sel.address} · ${sel.where}. Its sub-agents end too.`,
        commands: [{ name: "terminal.kill", args: { terminal: sel.address } }] };
    }
  }

  confirmPending(yes) {
    const p = this.pending;
    this.pending = null;
    if (!yes || !p) return;
    for (const c of p.commands) run(c.name, c.args);
    this.marked.clear();
    this.anchor = null;
    this.preview = {};
  }

  rename(sel) {
    if (sel?.kind === "space") {
      this.close();
      openOverlay({ mod: "prompt", kind: "dialog", width: 380,
        props: { title: "Rename space", value: sel.space.name, command: { name: "space.rename", args: { id: sel.space.id } } } });
    } else if (sel?.kind === "agent" && sel.agent?.pane) {
      this.close();
      openOverlay({ mod: "prompt", kind: "dialog", width: 380,
        props: { title: "Rename agent pane", value: sel.agent.pane_name ?? "", hint: "Empty: back to the program's title.",
          command: { name: "pane.rename", args: { pane: sel.agent.pane } } } });
    }
  }

  move(d) {
    const rows = this.rows(), n = rows.length;
    if (!n) return;
    const step = Math.sign(d) || 1;
    for (let k = 0; k < Math.abs(d); k++) {
      let i = this.at;
      for (let tries = 0; tries < n; tries++) {
        i = (i + step + n) % n;
        if (this.selectable(rows[i])) break;
      }
      this.at = i;
    }
  }

  rows(raw = this.filter) {
    if (this.picking) {
      const q = raw.toLowerCase().replace(/\s+/g, "");
      const out = this.machineRows();
      if (!q) return out;
      return out.map((r) => ({ ...r, m: fuzzy(r.label, q) })).filter((r) => r.m).sort((a, b) => b.m.score - a.m.score);
    }
    // "@air hankoya": words starting with @ filter by machine ("@this"/"@local" = this computer).
    const words = raw.toLowerCase().split(/\s+/).filter(Boolean);
    const at = words.filter((w) => w.startsWith("@") && w.length > 1).map((w) => w.slice(1));
    const q = words.filter((w) => !w.startsWith("@")).join("");
    const agentView = this.view === "agents";
    let out = agentView ? this.agentRows(q) : this.spaceRows();
    if (at.length) {
      const mname = (r) => (r.kind === "agent" ? (r.mkey === HERE ? null : r.mkey) : r.space.machine) ?? "local this computer";
      out = out.filter((r) => at.every((w) => fuzzy(mname(r), w)));
    }
    return this.group(out, q);
  }

  // Bottom-up: this computer nearest the prompt, then connected machines, then unreachable ones at
  // the top. Each header comes after its rows in the array, so it is drawn above them.
  group(items, q) {
    const by = {};
    for (const r of items) (by[r.mkey ?? HERE] ??= []).push(r);
    const out = [];
    const machinesInOrder = this.machineRows().slice(1); // this computer, connected, unreachable
    for (const m of machinesInOrder) {
      if (!this.onMachine(m.value === HERE ? null : m.value)) continue;
      let list = by[m.value] ?? [];
      if (q && this.view !== "agents") list = list.map((r) => ({ ...r, m: fuzzy(r.label, q) ?? (r.extra && fuzzy(`${r.label} ${r.extra}`, q) ? { score: 0, hits: [] } : null) }))
        .filter((r) => r.m).sort((a, b) => b.m.score - a.m.score);
      const folderView = this.view === "spaces" && this.mode !== "all" && this.mode !== "space";
      if (!list.length && (q || m.up || folderView)) continue;
      const folded = !q && this.isFolded(m);
      const dated = !q && this.view === "spaces" && (this.mode === "all" || this.mode === "space");
      if (!folded) out.push(...(dated ? this.dayTree(list, m.value) : list.slice(0, 400)));
      out.push({ ...m, kind: "head", key: `h:${m.value}`, folded, count: list.length });
    }
    // The recent list gets its own group above every machine, so a
    // long folder list never pushes other machines' spaces out of view.
    let dirs = by[FOLDERS] ?? [];
    if (q) dirs = dirs.map((r) => ({ ...r, m: fuzzy(r.label, q) ?? (r.extra && fuzzy(`${r.label} ${r.extra}`, q) ? { score: 0, hits: [] } : null) })).filter((r) => r.m).sort((a, b) => b.m.score - a.m.score);
    if (dirs.length) {
      const m = this.foldersHead(), folded = !q && this.isFolded(m);
      if (!folded) out.push(...dirs.slice(0, 400));
      out.push({ ...m, kind: "head", key: `h:${FOLDERS}`, folded, count: dirs.length });
    }
    return out;
  }

  // A machine's spaces (newest first) as day groups, in the list's bottom-up order: each day's
  // spaces, then its header (drawn above them); the newest day comes first (nearest the prompt).
  // Rows carry tree guides: lastDay (the bottom day, └─) and lastInDay (its bottom row).
  dayTree(list, mkey) {
    const seen = shared("space.visited") ?? {}, now = new Date();
    const days = new Map();
    for (const r of list) {
      if (r.kind !== "space") continue;
      const b = dayBucket(r.space.active ? now.getTime() : seen[r.space.id], now);
      if (!days.has(b.key)) days.set(b.key, { ...b, rows: [] });
      days.get(b.key).rows.push({ ...r, dkey: b.key, when: visitTime(r.space.active ? now.getTime() : seen[r.space.id], b.key) });
    }
    const out = [];
    [...days.values()].sort((a, b) => a.order - b.order).forEach((d, di) => {
      const lastDay = di === 0, folded = this.isDayFolded(mkey, d.key);
      const st = d.rows.map((r) => r.space.status);
      if (!folded) d.rows.slice(0, 400).forEach((r, i) => out.push({ ...r, lastDay, lastInDay: i === 0 }));
      out.push({ kind: "day", key: `d:${mkey}|${d.key}`, mkey, dkey: d.key, label: d.label, lastDay, folded,
        count: d.rows.length, blocked: st.filter((s) => s === "blocked").length, working: st.filter((s) => s === "working").length });
    });
    return out;
  }

  spaceRows() {
    const want = (k) => this.mode === "all" || this.mode === k;
    const out = [];
    const sp = spaces();
    if (want("space")) {
      // Most recently shown first; the shown space counts as now.
      const seen = shared("space.visited") ?? {};
      const when = (s) => (s.active ? Infinity : seen[s.id] ?? -1);
      const ordered = sp.filter((s) => this.onMachine(s.machine)).sort((a, b) => (when(b) - when(a)) || (a.index - b.index));
      for (const s of ordered) out.push({ kind: "space", key: `s:${s.id}`, label: s.name, extra: s.machine ?? "", space: s, mkey: s.machine ?? HERE });
    }
    if (this.mode === "recent") {
      const seen = shared("space.visited") ?? {};
      const when = (s) => (s.active ? Infinity : seen[s.id] ?? -1);
      const ordered = sp.filter((s) => this.onMachine(s.machine)).sort((a, b) => (when(b) - when(a)) || (a.index - b.index));
      for (const s of ordered) out.push({ kind: "space", key: `s:${s.id}`, label: s.name, extra: s.machine ?? "", space: s, mkey: FOLDERS, recent: true });
    }
    return out;
  }

  // A kept helper is in agents() as well as terminals(). Use the terminal tree for
  // placement and the agent record for pane actions, status and user-given names.
  agentRows(q = "") {
    const listed = new Map(agents().map((a) => [a.address, a]));
    const live = new Map(terminals().filter((t) => t.state === "live").map((t) => [t.address, t]));
    const kids = new Map();
    for (const t of live.values()) {
      if (!t.parent) continue;
      if (!kids.has(t.parent)) kids.set(t.parent, []);
      kids.get(t.parent).push(t.address);
    }
    const isRoot = (address) => {
      const seen = new Set();
      for (let p = live.get(address)?.parent; p; p = live.get(p)?.parent) {
        if (listed.has(p) || seen.has(p)) return false;
        seen.add(p);
      }
      return true;
    };
    const keep = (st) => this.amode === "all" || (this.amode === "needs" ? st === "blocked" || st === "done" : st === this.amode);
    // Keep a matching agent's helpers, and the path to a matching helper even
    // when its parent has a different status. Search ranks whole trees, not rows.
    const tree = (address, parent, inherited = false) => {
      const a = listed.get(address), t = live.get(address);
      const program = a?.program ?? t?.program;
      const label = a?.pane_name || (parent && (t?.name || t?.template)) || a?.title || program?.name || t?.agent || address;
      const status = a?.status ?? (t?.status === "error" ? "blocked" : t?.status);
      const where = a ? `${a.space_name} · ${a.tab_index}` : t?.where || address;
      const extra = `${program?.name ?? ""} ${where} ${a?.tab_name ?? ""} ${address}`;
      const m = q ? fuzzy(label, q) ?? (fuzzy(`${label} ${extra}`, q) ? { score: 0, hits: [] } : null) : null;
      const matches = keep(status) && (!q || !!m);
      const row = { kind: "agent", key: `a:${address}`, address, agent: a, label, program, status, where, m, matches,
        sub: !!parent, parentLabel: parent?.label, mkey: parent?.mkey ?? machineOf(address) ?? HERE };
      const visible = inherited || matches;
      const children = (kids.get(address) ?? []).map((id) => tree(id, row, visible)).filter(Boolean);
      if (!visible && !children.length) return null;
      const score = q ? Math.max(matches ? m.score : -Infinity, ...children.map((c) => c.score)) : 0;
      return { row, children, score };
    };
    const roots = [...listed.keys()].filter((id) => this.onMachine(machineOf(id)) && isRoot(id))
      .map((id) => tree(id)).filter(Boolean)
      .sort((a, b) => (b.score - a.score) || (b.row.agent.pinned - a.row.agent.pinned)
        || ((RANK[a.row.status] ?? 4) - (RANK[b.row.status] ?? 4)) || (b.row.agent.seq - a.row.agent.seq));
    // The picker draws bottom-up. Emit each family in reverse so the parent
    // appears above its children, including helpers running on other machines.
    const out = [];
    const append = ({ row, children }, lead = "", last = true) => {
      const prefix = row.sub ? lead + (last ? "  " : "│ ") : "";
      for (let i = children.length - 1; i >= 0; i--) append(children[i], prefix, i === children.length - 1);
      out.push({ ...row, guide: row.sub ? lead + (last ? "└─" : "├─") : "", childCount: children.length });
    };
    for (const root of roots) append(root);
    return out;
  }

  go(r) {
    if (!r) return;
    if (r.kind === "head") return this.fold(r, !r.folded);
    if (r.kind === "day") return this.foldDay(r, !r.folded);
    this.close();
    if (r.kind === "agent") return r.agent ? run("agent.focus", { terminal: r.address }) : run("terminal.peek", { terminal: r.address });
    if (r.kind === "space") return run("space.select", { id: r.space.id });
  }

  loadPreview(r, cx) {
    if (!r || r.kind === "machine" || r.kind === "head" || r.kind === "day" || r.key in this.preview) return;
    this.preview[r.key] = null;
    cx.spawn(async (cx) => {
      let text = "";
      try {
        if (r.kind === "agent") {
          text = (await hc(["read", r.address, "--lines", "32"])).stdout;
        } else if (r.kind === "space") {
          const tab = r.space.tabs.find((t) => t.active) ?? r.space.tabs[0];
          const ps = panes().filter((p) => p.tab === tab?.id && p.terminal);
          const p = ps.find((p) => p.focused) ?? ps[0];
          if (p) text = (await hc(["read", p.terminal, "--lines", "32"])).stdout;
        }
      } catch (e) { text = String(e?.message ?? e); }
      this.preview[r.key] = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\s+$/, "");
      cx.notify();
    });
  }

  label(t, r, on) {
    const hits = new Set(r.m?.hits ?? []);
    const segs = [];
    [...r.label].forEach((ch, i) => {
      const h = hits.has(i);
      if (segs.length && segs[segs.length - 1].h === h) segs[segs.length - 1].s += ch;
      else segs.push({ h, s: ch });
    });
    return h_flex().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().children(segs.map((g) =>
      div().flex_none().text_color(g.h ? t.ansi2 : on ? t.foreground : r.sub ? t.dim : t.muted).when(g.h, (d) => d.font_bold()).child(g.s)));
  }

  confirmCard(t) {
    const p = this.pending;
    const btn = (id, label, primary, act) => h_flex().id(id).h(30).px(14).items_center().rounded(7).cursor_pointer()
      .border_1().border_color(primary ? t.blocked : t.input).bg(primary ? t.blocked : t.raised)
      .text_color(primary ? "#ffffff" : t.foreground).text_size(12).hover((s) => s.opacity(0.88))
      .on_click((_e, cx) => { act(); cx.notify(); }).child(label);
    return div().absolute().top(0).left(0).right(0).bottom(0).bg("#05080fa0").flex().items_center().justify_center()
      .child(v_flex().id("sh-confirm").w(460).p(18).gap(10).rounded(10).border_1().border_color(t.blocked).bg(t.popover)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(p.title))
          .child(div().text_size(11).text_color(t.dim).child("esc")))
        .child(div().text_size(12).text_color(t.muted).child(p.detail))
        .child(h_flex().pt(6).gap(8).justify_end()
          .child(btn("sh-no", "Cancel  esc", false, () => this.confirmPending(false)))
          .child(btn("sh-yes", "Confirm  ↵ / ^d", true, () => this.confirmPending(true)))));
  }

  // The card over sesh while `hc machine login` runs: a link it opened, a password field, or the error.
  loginCard(t, mono) {
    const l = this.login, m = l.machine;
    const btn = (id, label, primary, act) => h_flex().id(id).h(30).px(14).items_center().rounded(7).cursor_pointer()
      .border_1().border_color(primary ? t.accent : t.input).bg(primary ? t.accent : t.raised)
      .text_color(primary ? (t.accent_foreground ?? "#0b1020") : t.foreground).text_size(12).hover((s) => s.opacity(0.88))
      .on_click((_e, cx) => { act(cx); cx.notify(); }).child(label);
    const spin = () => div().flex_none().text_color(t.accent).frames(["◐", "◓", "◑", "◒"], 120);
    const title = {
      starting: `Logging in to ${m}`, checking: `Logging in to ${m}`, link: `Logging in to ${m}`,
      password: `󰌆 Password for ${m}`, other: `${m} is asking something`, failed: `Couldn't log in to ${m}`,
    }[l.phase] ?? `Logging in to ${m}`;
    const detail = {
      starting: `Running hc machine login ${m}…`,
      checking: "Checking…",
      link: "Tailscale wants you to sign in. The link is open in your browser; this closes by itself once you're connected.",
      password: "hc machine login is asking for it. It goes straight to the login and isn't saved.",
      other: "Answer it in a tab: the login moves into the current tab.",
      failed: "The login ended without connecting.",
    }[l.phase] ?? "";
    const busy = l.phase === "starting" || l.phase === "checking" || l.phase === "link";
    const term = l.lines || (l.error && l.phase === "failed" ? "" : `$ hc machine login ${m}`);
    return div().absolute().top(0).left(0).right(0).bottom(0).bg("#05080fa0").flex().items_center().justify_center()
      .child(v_flex().id("sh-login").w(520).p(18).gap(10).rounded(10).border_1()
        .border_color(l.phase === "failed" ? t.blocked : l.phase === "password" ? t.accent : t.input).bg(t.popover)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(h_flex().gap(8).items_center()
          .when(busy, (el) => el.child(spin()))
          .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(title))
          .child(div().text_size(11).text_color(t.dim).child("esc")))
        .child(div().text_size(12).text_color(t.muted).child(detail))
        .when(Boolean(term), (el) => el.child(v_flex().rounded(6).bg(t.background).border_1().border_color(t.border).px(10).py(8)
          .font_family(mono).text_size(11.5).text_color(t.muted).overflow_hidden()
          .children(term.split("\n").map((line) => div().whitespace_nowrap().truncate().child(line || " ")))))
        .when(l.phase === "link" && Boolean(l.url), (el) => el.child(div().text_size(11.5).text_color(t.ansi6).truncate().child(l.url)))
        .when(l.phase === "password", (el) => el.child(h_flex().h(34).px(10).gap(8).items_center().rounded(6).border_1()
          .border_color(l.error ? t.blocked : t.accent).bg(t.background)
          .child(div().flex_none().text_color(t.dim).child("󰌋"))
          .child(Input.new(this.pw).flex_1().h_full().font_family(mono).text_size(13).text_color(t.foreground))))
        .when(Boolean(l.error) && l.phase !== "failed", (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(`✕ ${l.error}`)))
        .when(l.phase === "failed" && Boolean(l.error), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(l.error)))
        .child(h_flex().pt(6).gap(8).justify_end()
          .when(l.phase === "link", (el) => el
            .child(btn("sh-l-copy", "Copy link", false, () => exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", l.url]).catch(() => {})))
            .child(btn("sh-l-open", "Open again", false, () => exec("open", [l.url]).catch(() => {}))))
          .when(l.phase === "other" && Boolean(l.address), (el) => el.child(btn("sh-l-tab", "Open in a tab", true, () => {
            const a = l.address;
            this.login = null; // the tab owns it now
            this.close();
            run("terminal.keep", { terminal: a });
          })))
          .child(btn("sh-l-cancel", l.phase === "failed" ? "Close  esc" : "Cancel  esc", false, () => this.stopLogin()))
          .when(l.phase === "password", (el) => el.child(btn("sh-l-send", "Log in  ↵", true, () => this.sendPassword())))
          .when(l.phase === "failed", (el) => el.child(btn("sh-l-retry", "Try again  ↵", true, (cx) => this.startLogin(m, cx))))));
  }

  machinePreview(t, r) {
    if (r.value === FOLDERS) return div().text_size(11.5).text_color(t.dim).child("Open spaces on every machine, the one you used last nearest the prompt. Enter goes to it.");
    const line = (a, b, c, dim) => h_flex().gap(10).text_size(11.5).text_color(dim ? t.dim : t.muted)
      .child(div().w(140).truncate().child(a)).child(div().w(90).whitespace_nowrap().child(b)).child(div().child(c));
    if (r.value === null) {
      const rows = this.machineRows().slice(1);
      const up = rows.filter((m) => m.up), down = rows.filter((m) => !m.up);
      return v_flex().gap(3)
        .child(div().text_size(11.5).text_color(t.dim).pb(6).child("no filter: everything on every machine"))
        .children(up.map((m) => line(div().text_color(machineColor(t, m.value)).child(`${m.icon} ${m.label}`), `${m.spaces} spaces`, `${m.agents} agents`)))
        .when(down.length > 0, (el) => el.child(line(`${down.length} others`, "unreachable", "", true)));
    }
    const sp = spaces().filter((s) => (r.value === HERE ? s.machine == null : s.machine === r.value));
    const ag = agents().filter((a) => (r.value === HERE ? machineOf(a.address) == null : machineOf(a.address) === r.value));
    const state = r.value === HERE ? "this computer" : r.login ? "needs login" : r.state ?? "unknown";
    const info = this.minfo[r.value];
    return v_flex().gap(3).overflow_hidden()
      .child(div().text_size(11.5).text_color(r.up ? t.ansi2 : r.login ? t.ansi3 : t.dim).pb(4)
        .child(`${r.login ? "󰌆" : "●"} ${state}${info?.host ? " · " + info.host : ""}${info?.version ? " · core " + info.version : ""}`))
      .when(Boolean(r.login), (el) => el.child(div().text_size(11.5).text_color(t.muted).pb(6)
        .child(`↵ runs hc machine login ${r.value}: a Tailscale link opens in your browser, a password is asked here.`)))
      .when(!r.up && !r.login && Boolean(info?.why), (el) => el.child(div().text_size(11).text_color(t.dim).pb(6).child(info.why)))
      .child(div().h(2).w(60).rounded(1).bg(machineColor(t, r.value)))
      .child(div().text_size(11).text_color(t.dim).pt(2).child(`spaces · ${sp.length}`))
      .children(sp.slice(0, 8).map((s) => h_flex().gap(8).text_size(11.5).child(div().w(16).text_color(t.accent).child(ICON.space))
        .child(div().flex_1().truncate().text_color(t.muted).child(s.name)).child(this.statusTag(t, s.status))))
      .child(div().text_size(11).text_color(t.dim).pt(6).child(`agents · ${ag.length}`))
      .children(ag.slice(0, 8).map((a) => h_flex().gap(8).text_size(11.5).child(div().w(16).text_color(t.ansi5).child(ICON.agent))
        .child(div().flex_1().truncate().text_color(t.muted).child(a.pane_name || a.title || a.address)).child(this.statusTag(t, a.status))));
  }

  machineLabelOf(mkey) { return mkey === HERE ? "this computer" : mkey; }

  // A day header's preview: its spaces, newest first, with time and status.
  dayPreview(t, r) {
    const seen = shared("space.visited") ?? {}, now = new Date();
    const at = (s) => (s.active ? now.getTime() : seen[s.id]);
    const list = spaces().filter((s) => (s.machine ?? HERE) === r.mkey && dayBucket(at(s), now).key === r.dkey)
      .sort((a, b) => (at(b) ?? 0) - (at(a) ?? 0));
    return v_flex().gap(3).overflow_hidden()
      .child(div().text_size(11).text_color(t.dim).pb(4).child(`${list.length} space${list.length === 1 ? "" : "s"} last opened ${r.dkey === "never" ? "never" : r.label.toLowerCase()} · ↵ ${r.folded ? "open" : "fold"}`))
      .children(list.slice(0, 24).map((s) => h_flex().gap(8).text_size(11.5)
        .child(div().w(16).text_color(t.accent).child(ICON.space))
        .child(div().flex_1().truncate().text_color(t.muted).child(s.name))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(visitTime(at(s), r.dkey)))
        .child(this.statusTag(t, s.status))));
  }

  foldersHead() { return { kind: "machine", key: "m:folders", label: "recently opened", value: FOLDERS, icon: ICON.recent, up: true }; }
  machineMeta(r) {
    if (r.value === FOLDERS) return `${r.count ?? 0} open spaces, last used first`;
    const n = (k, one) => (r[k] ? `${r[k]} ${one}${r[k] > 1 ? "s" : ""}` : null);
    return [n("spaces", "space"), n("agents", "agent"), r.up || r.login ? null : r.state].filter(Boolean).join(" · ");
  }

  statusTag(t, st) {
    if (!st) return div().flex_none();
    const text = { blocked: "● needs you", done: "● done", working: "◐ working", idle: "○ idle" }[st] ?? `● ${st}`;
    return div().flex_none().text_size(11).text_color(t[st] ?? t.dim).child(text);
  }

  render(cx) {
    const t = theme();
    const mono = "GeistMono Nerd Font";
    const agentView = this.view === "agents";
    const rows = this.rows();
    const total = rows.length;
    // Start on the match, not the last helper displayed below it. After that,
    // navigation can select every row, including ancestors shown for context.
    if (this.pickMatch && rows[0]?.sub) {
      for (let i = 0; i < total; i++) {
        if (rows[i].matches) this.at = i;
        if (!rows[i].sub) break;
      }
    }
    this.pickMatch = false;
    this.at = Math.min(this.at, Math.max(0, total - 1));
    if (total && !this.selectable(rows[this.at])) {
      const i = rows.findIndex((r, k) => k >= this.at && this.selectable(r));
      this.at = i >= 0 ? i : Math.max(0, rows.findIndex((r) => this.selectable(r)));
    }
    const visibleN = Math.max(1, Math.floor((this.listH ?? 400) / ROW));
    if (this.at < this.top) this.top = this.at;
    if (this.at >= this.top + visibleN) this.top = this.at - visibleN + 1;
    const sel = rows[this.at];
    const color = { space: t.accent, recent: t.ansi4, agent: t.ansi5 };

    const head = (r, i) => {
      const on = i === this.at;
      const c = machineColor(t, r.value);
      return h_flex().id(`sh-${r.key}`).h(ROW).flex_none().px(10).gap(8).items_center().cursor_pointer()
        .when(!r.folded, (el) => el.mt(4))
        .when(on, (el) => el.bg(t.selected ?? t.hover))
        .hover((el) => el.bg(t.hover))
        .on_click((_e, cx) => { this.fold(r, !r.folded); cx.notify(); })
        .child(div().w(3).h(ROW - 6).flex_none().rounded(1).when(on, (d) => d.bg(t.accent)))
        .child(div().w(10).flex_none().text_color(c).child(r.folded ? "▸" : "▾"))
        .child(div().flex_none().text_color(c).font_semibold().when(!r.up, (d) => d.opacity(0.7)).child(`${r.icon} ${r.label}`))
        .child(div().flex_1().truncate().text_size(11).text_color(t.dim).child(this.machineMeta(r)))
        .when(r.blocked > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.blocked).child(`● ${r.blocked}`)))
        .when(r.working > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.working).child(`◐ ${r.working}`)));
    };

    // F · tree lines: machine ├─ day ├─ space. Guides are drawn top-down; the bottom day is └─.
    const guide = (text) => div().flex_none().whitespace_nowrap().text_color(t.border).child(text);
    const dayHead = (r, i) => {
      const on = i === this.at;
      return h_flex().id(`sh-${r.key}`).h(ROW).flex_none().px(10).gap(8).items_center().cursor_pointer()
        .when(on, (el) => el.bg(t.selected ?? t.hover))
        .hover((el) => el.bg(t.hover))
        .on_click((_e, cx) => { this.foldDay(r, !r.folded); cx.notify(); })
        .child(div().w(3).h(ROW - 6).flex_none().rounded(1).when(on, (d) => d.bg(t.accent)))
        .child(guide(r.lastDay ? "└─" : "├─"))
        .child(div().w(10).flex_none().text_color(t.ansi3).child(r.folded ? "▸" : "▾"))
        .child(div().flex_none().text_color(t.ansi3).font_semibold().when(r.folded, (d) => d.opacity(0.75)).child(r.label))
        .child(div().flex_1().truncate().text_size(11).text_color(t.dim).child(String(r.count)))
        .when(r.folded && r.blocked > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.blocked).child(`● ${r.blocked}`)))
        .when(r.folded && r.working > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.working).child(`◐ ${r.working}`)));
    };

    const row = (r, i) => {
      if (r.kind === "head") return head(r, i);
      if (r.kind === "day") return dayHead(r, i);
      const on = i === this.at;
      const s = r.space;
      return h_flex().id(`sh-${r.key}`).h(ROW).flex_none().px(10).gap(9).items_center().cursor_pointer()
        .when(on, (el) => el.bg(t.selected ?? t.hover))
        .hover((el) => el.bg(t.hover))
        .when(this.marked.has(r.key), (el) => el.bg(t.selected ?? t.hover))
        .on_click((e, cx) => {
          if (e.modifiers?.platform || e.modifiers?.control || e.modifiers?.shift) this.clickMark(r, e);
          else if (on) this.picking ? this.closePicker(r, cx) : this.go(r); else this.at = i;
          cx.notify();
        })
        .child(div().w(3).h(ROW - 6).flex_none().rounded(1).when(on, (d) => d.bg(t.accent)))
        .when(r.kind !== "machine", (el) => el.child(div().w(12).flex_none().text_color(t.accent).child(this.marked.has(r.key) ? "●" : "")))
        .when(r.kind === "agent", (el) => el
          .when(r.sub, (e) => e.child(div().flex_none().whitespace_nowrap().text_color(t.dim).child(r.guide)))
          .child(div().w(16).flex_none().flex().justify_center().text_color(t.muted)
            .child(programIcon(r.program, on ? t.foreground : t.muted) ?? ICON.agent))
          .child(this.label(t, r, on))
          .when(r.childCount > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.accent).child(`↳ ${r.childCount}`)))
          .when(Boolean(r.agent?.pinned), (e) => e.child(div().flex_none().text_size(11).text_color(t.accent).child("")))
          .child(div().flex_none().max_w(150).truncate().text_size(11).text_color(t.dim).child(r.where))
          .child(this.statusTag(t, r.status)))
        .when(r.kind === "machine", (el) => el
          .child(div().w(16).flex_none().text_color(r.value === null ? t.muted : machineColor(t, r.value)).when(!r.up && !r.login, (d) => d.opacity(0.55)).child(r.icon))
          .child(r.up || r.login ? this.label(t, r, on) : this.label(t, { ...r, sub: true }, false))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(this.machineMeta(r)))
          .when(Boolean(r.login), (e) => e.child(this.login?.machine === r.value
            ? h_flex().flex_none().gap(4).text_size(11).text_color(t.ansi3).child(div().frames(["◐", "◓", "◑", "◒"], 120)).child("logging in…")
            : div().flex_none().px(5).rounded(4).border_1().border_color(t.ansi3).text_size(10.5).text_color(t.ansi3).child("󰌆 needs login")))
          .when(r.blocked > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.blocked).child(`● ${r.blocked}`)))
          .when(r.working > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.working).child(`◐ ${r.working}`)))
          .when(r.value === this.machine, (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child("(current)"))))
        .when(Boolean(r.dkey), (el) => el.child(guide(`${r.lastDay ? "  " : "│ "} ${r.lastInDay ? "└─" : "├─"}`)))
        .when(r.kind !== "agent" && r.kind !== "machine", (el) => el
          .child(div().w(16).flex_none().text_color(color[r.kind]).child(ICON[r.kind]))
          .child(this.label(t, r, on))
          .when(r.kind === "space", (el) => el
            .when(Boolean(r.recent && s.machine), (e) => e.child(div().flex_none().text_size(11).text_color(machineColor(t, s.machine)).child(`${ICON.server} ${s.machine}`)))
            .when(Boolean(r.when), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(r.when)))
            .child(this.statusTag(t, s.status))
            .when(s.active, (e) => e.child(div().text_size(11).text_color(t.dim).child("(current)")))));
    };

    const chip = (id, on, text, act) => div().id(id).px(8).cursor_pointer().when(on, (d) => d.bg(t.accent).text_color(t.accent_foreground ?? "#0b1020"))
      .when(!on, (d) => d.text_color(t.dim).hover((s) => s.text_color(t.foreground))).on_click(act).child(text);
    const viewChip = h_flex().flex_none().rounded(5).border_1().border_color(t.border).overflow_hidden()
      .child(chip("sh-v-spaces", !agentView, "spaces", (_e, cx) => { this.setView("spaces"); cx.notify(); }))
      .child(chip("sh-v-agents", agentView, "agents", (_e, cx) => { this.setView("agents"); cx.notify(); }));
    const needLogin = Object.values(this.mstate).filter((s) => s === "needs_login").length;
    const machineChip = h_flex().id("sh-machine").flex_none().gap(5).px(7).rounded(5).border_1().cursor_pointer()
      .border_color(this.picking ? t.ansi3 : this.machine === null ? t.border : machineColor(t, this.machine))
      .when(this.picking, (d) => d.bg(t.ansi3))
      .on_click((_e, cx) => { this.picking ? this.closePicker(null) : this.openPicker(); cx.notify(); })
      .on_mouse_down("right", (_e, cx) => { setShared("sesh.machine", null); this.reset(); cx.notify(); })
      .child(div().text_color(this.picking ? t.popover : t.ansi3).font_bold().child("^s"))
      .child(div().text_color(this.picking ? t.popover : this.machine === null ? t.dim : machineColor(t, this.machine))
        .child(`${ICON.machine} ${this.picking ? "picking machine…" : this.machineLabel()}`))
      .when(needLogin > 0, (d) => d.child(div().text_color(this.picking ? t.popover : t.ansi3).child(`󰌆 ${needLogin}`)));

    const modes = agentView ? AGENT_MODES : SPACE_MODES;
    const cur = agentView ? this.amode : this.mode;
    const header = h_flex().gap(12).px(12).pt(6).pb(2).text_size(12).items_center()
      .child(viewChip)
      .children(modes.map(([m, k, name]) =>
        h_flex().id(`sh-mode-${m}`).flex_none().gap(4).cursor_pointer()
          .on_click((_e, cx) => { agentView ? this.setAgentMode(m) : this.setMode(m, cx); cx.notify(); })
          .child(div().text_color(cur === m ? t.ansi3 : t.dim).font_bold().child(k))
          .child(div().text_color(cur === m ? t.foreground : t.dim).when(cur === m, (d) => d.underline()).child(name))))
      .child(div().flex_1())
      .child(machineChip);

    const prompt = h_flex().h(30).px(12).gap(8).items_center()
      .child(div().text_color(t.ansi3).child("⚡"))
      .when(this.picking, (el) => el.child(div().text_color(t.ansi3).child("machine ›")))
      .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground))
      .child(div().text_size(11.5).text_color(t.dim).child(`${rows.filter((r) => r.kind !== "head").length}/${this.rows("").filter((r) => r.kind !== "head").length}${this.marks().length ? ` · ${this.marks().length} marked` : ""}`));

    const kbd = (k, text, act, hi) => h_flex().id(`sh-k-${k}`).flex_none().gap(4).items_center().cursor_pointer()
      .on_click((_e, cx) => { act(cx); cx.notify(); })
      .child(div().px(4).rounded(3).border_1().border_color(t.border).bg(t.raised).text_color(t.foreground).child(k))
      .child(div().text_color(hi ? t.ansi2 : t.dim).child(text));
    const hints = this.picking ? h_flex().gap(14).px(12).pt(4).pb(7).text_size(11).border_t(1).border_color(t.border)
      .child(kbd("↵", sel?.login ? "log in" : "use machine", (cx) => this.closePicker(sel, cx), true))
      .child(kbd("^j ^k", "move", () => {}))
      .child(kbd("^l", sel?.login ? "log in" : "use", (cx) => this.closePicker(sel, cx)))
      .child(kbd("^s", "next machine", () => this.move(1)))
      .child(kbd("^h esc", "back", () => this.closePicker(null)))
    : h_flex().gap(14).px(12).pt(4).pb(7).text_size(11).border_t(1).border_color(t.border)
      .child(kbd("tab", agentView ? "spaces" : "agents", () => this.toggleView(), true))
      .child(kbd("↵ ␣", sel?.kind === "head" || sel?.kind === "day" ? "open" : sel?.sub && !sel.agent ? "peek" : agentView ? "focus" : "go", () => this.go(sel)))
      .child(kbd("^j ^k", "move", () => {}))
      .child(kbd("^h ^l", "fold / open", () => this.fold(sel, !(sel?.kind === "head" && sel.folded)), true))
      .child(kbd("^v", "mark", () => this.mark(sel)))
      .child(kbd("^d", (agentView ? "kill" : "close") + (this.marks().length ? ` ${this.marks().length}` : ""), () => (this.marks().length ? this.killMarked() : this.kill(sel)), this.marks().length > 0))
      .child(kbd("^R", "rename", () => this.rename(sel)))
      .when(agentView, (el) => el.child(kbd("^o", sel?.agent?.pinned ? "unpin" : "pin", () => this.command("pin"))))
      .child(kbd("^s", "machine", () => this.openPicker()))
      .child(kbd("esc", "quit", () => this.close()));

    this.loadPreview(sel, cx);

    const previewTitle = !sel ? "" : sel.kind === "day" ? `${sel.label} · ${this.machineLabelOf(sel.mkey)}` : sel.kind === "machine" || sel.kind === "head" ? sel.label : sel.kind === "agent"
      ? `${sel.label} · ${sel.program?.name ?? "agent"} · ${sel.address}`
      : sel.kind === "space" ? `${sel.space.name}${sel.space.branch ? "  " + sel.space.branch : ""}` : sel.label;

    const preview = v_flex().flex_1().min_w(0).h_full().border_l(1).border_color(t.border).p(12).gap(8).overflow_hidden()
      .child(div().text_size(12).text_color(t.accent).truncate().child(previewTitle))
      .when(sel?.kind === "machine" || sel?.kind === "head", (el) => el.child(this.machinePreview(t, sel)))
      .when(sel?.kind === "day", (el) => el.child(this.dayPreview(t, sel)))
      .when(sel?.kind === "agent", (el) => el.child(h_flex().gap(8).text_size(12).text_color(t.muted)
        .child(div().flex_1().truncate().child(sel.sub ? `sub-agent of ${sel.parentLabel} · ${sel.where}` : `${sel.agent.space_name} › ${sel.agent.tab_name}`))
        .child(this.statusTag(t, sel.status))))
      .when(sel?.kind === "space", (el) => el.child(v_flex().gap(2).children(sel.space.tabs.map((tb) =>
        h_flex().gap(8).text_size(12)
          .child(div().w(18).text_color(t.dim).child(String(tb.index)))
          .child(div().flex_1().truncate().text_color(tb.active ? t.foreground : t.muted).child(tb.name))
          .child(this.statusTag(t, tb.status))))))
      .when(sel?.kind !== "machine" && sel?.kind !== "head" && sel?.kind !== "day", (el) => el.child(div().flex_1().min_h(0).overflow_hidden().rounded(6).bg(t.background).p(8).text_size(11.5).text_color(t.muted)
        .child(v_flex().children((this.preview[sel?.key] ?? (sel ? "…" : "")).split("\n").slice(-34).map((l) =>
          div().whitespace_nowrap().child(l || " "))))));

    const empty = this.picking ? "no machine matches" : agentView ? `no agents${this.machine === null ? "" : " on " + this.machineLabel()}` : "no matches";
    const list = v_flex().id("sh-list").flex_1().min_h(0).overflow_hidden().justify_end()
      .on_size_change((size, cx) => { const h = size.height; if (Math.abs(h - (this.listH ?? 0)) > 1) { this.listH = h; cx.notify(); } })
      .on_scroll_wheel((e, cx) => { this.top = Math.max(0, Math.min(total - visibleN, this.top + Math.sign(e.delta.y) * 2)); this.at = Math.min(Math.max(this.at, this.top), this.top + visibleN - 1); cx.notify(); })
      .children(rows.slice(this.top, this.top + visibleN).map((r, k) => row(r, this.top + k)).reverse())
      .when(!total, (el) => el.child(div().px(12).py(8).text_color(t.dim).text_size(12).child(empty)));

    return v_flex().id("sesh").relative().key_context("Sesh").track_focus(this.handle).size_full().bg(t.popover).border_1().border_color(t.accent).rounded(10)
      .overflow_hidden().font_family(mono).text_size(13).text_color(t.foreground)
      .on_action("sesh_view", (_e, cx) => { if (!this.picking) { this.toggleView(); cx.notify(); } })
      .on_key_down((e, cx) => {
        const k = e.key, ctrl = e.modifiers.control;
        if (this.login && k === "enter") { this.loginEnter(cx); cx.stop_propagation(); cx.notify(); return; }
        if (k === "escape") {
          if (this.login) { this.stopLogin(); cx.stop_propagation(); cx.notify(); return; }
          if (this.pending) { this.confirmPending(false); cx.stop_propagation(); cx.notify(); return; }
          if (this.picking) { this.closePicker(null); cx.stop_propagation(); cx.notify(); return; }
          if (this.marked.size) { this.marked.clear(); this.anchor = null; cx.stop_propagation(); cx.notify(); return; }
          return this.close();
        }
        if (this.login) return;
        if (k === "down" || (ctrl && k === "n")) this.move(-1);
        else if (k === "up" || (ctrl && k === "p")) this.move(1);
        else if (k === "pagedown") this.move(-visibleN);
        else if (k === "pageup") this.move(visibleN);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().flex_1().min_h(0).pt(8)
        .child(v_flex().w(600).flex_none().h_full().pb(4).child(list))
        .child(preview))
      .child(div().h(1).mx(12).bg(t.border))
      .child(header)
      .child(prompt)
      .child(hints)
      .when(Boolean(this.pending), (el) => el.child(this.confirmCard(t)))
      .when(Boolean(this.login), (el) => el.child(this.loginCard(t, mono)));
  }
}
