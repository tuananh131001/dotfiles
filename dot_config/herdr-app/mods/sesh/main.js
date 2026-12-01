// sesh-style picker (https://github.com/joshmedeski/sesh), opened by Ctrl+A o (Ctrl+A A: agents).
// Two views, flipped with Tab: spaces (Herdr spaces = sesh's tmux sessions, sessions from
// ~/.config/sesh/sesh.toml, zoxide folders) and agents (every agent, sub-agents under their
// parent). ^s narrows either view to one machine. fzf's default layout: list grows up from the
// ⚡ prompt, preview on the right. View and machine are kept in shared "sesh.view" / "sesh.machine".
// Ctrl keys come through keys.json "mod:sesh" (Ctrl+A is the global prefix otherwise).

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, agents, terminals, machines, run, hc, exec, home, theme, props, closeOverlay, openOverlay,
  nextCommand, readTextFile, appHome, checking, shared, setShared } from "herdr";

const ICON = { all: "󰍹", local: "", server: "󰒋", space: "", config: "", zoxide: "", find: "", recent: "", agent: "", machine: "" };
const SPACE_MODES = [
  ["all", "^a", "all"], ["space", "^t", "spaces"], ["config", "^g", "configs"],
  ["zoxide", "^x", "zoxide"], ["find", "^f", "find"], ["recent", "^r", "recent"],
];
const AGENT_MODES = [["all", "^a", "all"], ["needs", "^b", "needs you"], ["working", "^w", "working"], ["idle", "^e", "idle"]];
const RANK = { blocked: 0, done: 1, working: 2, idle: 3 };
const ROW = 24;
const HERE = "@here";
const FOLDERS = "@folders"; // group key for this computer's sesh configs, zoxide and found folders // machine filter value for this computer (null = every machine)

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

function parseSeshToml(text) {
  const out = [];
  let cur = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (line === "[[session]]") { cur = {}; out.push(cur); continue; }
    if (line.startsWith("[")) { cur = null; continue; }
    const m = cur && line.match(/^(\w+)\s*=\s*"(.*)"$/);
    if (m) cur[m[1]] = m[2];
  }
  return out.filter((s) => s.name && s.path);
}

// "vps/t7" -> "vps"; "t7" -> null (this computer).
const machineOf = (address) => (address?.includes("/") ? address.split("/")[0] : null);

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
    this.at = 0;
    this.top = 0;
    this.zoxide = [];
    this.configs = [];
    this.found = [];
    this.preview = {};
    this.marked = new Set(); // row keys marked with Ctrl+V / ⌘-click / Shift-click (spaces "s:", agents "a:")
    this.anchor = null;      // where a Shift-click range starts
    this.input = InputState.new({ placeholder: "" });
    this.picking = false; // ^s: the list shows machines; Enter applies one, Esc goes back
    this.saved = "";      // the view's query while picking
    this.mstate = {};     // machine name -> hc state ("connected", "unreachable", ...)
    this.input.on("change", (_e, cx) => {
      const v = this.input.value();
      if (v === this.filter) return;
      this.filter = v; this.reset(); cx.notify();
    });
    this.input.on("submit", (_e, cx) => {
      const r = this.rows()[this.at];
      if (this.pending) this.confirmPending(true);
      else this.picking ? this.closePicker(r) : this.go(r, cx);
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
    this.loadFind(cx); // the remembered filter may be find
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        for (const m of JSON.parse(r.stdout).machines ?? []) this.mstate[m.name] = m.state;
      } catch {}
      cx.notify();
    });
    cx.spawn(async (cx) => {
      try {
        const r = await exec("zoxide", ["query", "-l"]);
        this.zoxide = r.stdout.split("\n").filter(Boolean);
      } catch {}
      try { this.configs = parseSeshToml((await readTextFile(`${this.home}/.config/sesh/sesh.toml`)) ?? ""); } catch {}
      cx.notify();
    });
    cx.spawn(async (cx) => {
      for (;;) { this.command(await nextCommand(), cx); cx.notify(); }
    });
  }

  close() { closeOverlay(props().overlay); }

  get view() { return shared("sesh.view") === "agents" ? "agents" : "spaces"; }
  setView(v) { if (v !== this.view) { setShared("sesh.view", v); this.reset(); } }
  toggleView() { this.setView(this.view === "agents" ? "spaces" : "agents"); }

  get machine() { return shared("sesh.machine") ?? null; }
  onMachine(m) { // m: a machine name or null (this computer)
    const want = this.machine;
    return want === null || (want === HERE ? m == null : m === want);
  }
  machineLabel() { const m = this.machine; return m === null ? "all machines" : m === HERE ? "this computer" : m; }

  reset() { this.at = 0; this.top = 0; }

  setQuery(v) { this.filter = v; this.input.set_value(v); this.reset(); }

  openPicker() {
    if (this.picking) return;
    this.saved = this.filter;
    this.picking = true;
    this.setQuery("");
    const i = this.rows().findIndex((r) => r.value === this.machine);
    this.at = Math.max(0, i);
  }

  // r: a machine row to apply, or null to go back unchanged.
  closePicker(r) {
    if (!this.picking) return;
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
    const up = (n) => (this.mstate[n] ?? (machines().find((m) => m.name === n)?.layout === "ready" ? "connected" : "unreachable")) === "connected";
    names.sort((a, b) => (up(b) - up(a)) || a.localeCompare(b));
    return [
      { kind: "machine", key: "m:all", label: "all machines", value: null, icon: ICON.all, up: true, ...stats(() => true) },
      { kind: "machine", key: "m:here", label: "this computer", value: HERE, icon: ICON.local, up: true, ...stats((m) => m == null) },
      ...names.map((n) => ({ kind: "machine", key: `m:${n}`, label: n, value: n, icon: ICON.server, up: up(n),
        state: this.mstate[n] ?? (up(n) ? "connected" : "unreachable"), ...stats((m) => m === n) })),
    ];
  }

  tilde(p) { return p && p.startsWith(this.home) ? "~" + p.slice(this.home.length) : p; }

  setMode(m, cx) {
    this.setView("spaces");
    this.mode = m; this.reset();
    setShared("sesh.mode", m);
    this.loadFind(cx);
  }

  loadFind(cx) {
    if (this.mode === "find" && !this.found.length && !this.finding) {
      this.finding = true;
      cx.spawn(async (cx) => {
        try {
          const r = await exec("find", [this.home, "-maxdepth", "3", "-type", "d",
            "-not", "-path", "*/.*", "-not", "-path", "*/node_modules*", "-not", "-path", "*/Library*"], { timeout: 8000 });
          this.found = r.stdout.split("\n").filter(Boolean).slice(0, 4000);
        } catch {}
        this.finding = false;
        cx.notify();
      });
    }
  }

  setAgentMode(m) { this.setView("agents"); this.amode = m; this.reset(); setShared("sesh.amode", m); }

  command(c, cx) {
    const sel = this.rows()[this.at];
    const agentView = this.view === "agents";
    if (this.pending && c !== "kill") return; // the confirm card takes Enter / Ctrl+D / Esc only
    if (c === "view") this.toggleView();
    else if (c === "machine") this.picking ? this.move(1) : this.openPicker();
    else if (c === "space" && this.picking && !this.filter) this.closePicker(sel);
    else if (c === "space" && this.picking) this.input.replace(" ");
    else if (this.picking) return; // view filters and actions wait until a machine is picked
    else if (c === "all") agentView ? this.setAgentMode("all") : this.setMode("all", cx);
    else if (c === "spaces") this.setMode("space", cx);
    else if (c === "configs") this.setMode("config", cx);
    else if (c === "zoxide") this.setMode("zoxide", cx);
    else if (c === "find") this.setMode("find", cx);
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
  // sel: a header or a row; fold its machine (true) or open it (false), keeping the selection on it.
  fold(sel, folded) {
    if (!sel || this.picking) return;
    const value = sel.kind === "head" ? sel.value : sel.mkey;
    const m = value === FOLDERS ? this.foldersHead() : this.machineRows().find((x) => x.value === value);
    if (!m || this.isFolded(m) === folded) return;
    this.setFolded(m, folded);
    const rows = this.rows();
    const i = folded ? rows.findIndex((r) => r.kind === "head" && r.value === value)
      : rows.findIndex((r) => r.mkey === value);
    this.at = Math.max(0, i);
  }
  selectable(r) { return r && (r.kind !== "head" || r.folded || !r.count); }

  // Marked rows that still exist, in this view (spaces or agents), from the unfiltered list.
  marks() {
    const all = this.view === "agents" ? this.agentRows() : this.spaceRows();
    return all.filter((r) => this.marked.has(r.key));
  }
  markable(r) { return r && (r.kind === "space" || r.kind === "agent"); }
  // Ctrl+V: mark or unmark the row (a header: all of that machine's rows), then move to the next.
  mark(sel) {
    if (!sel || this.picking) return;
    if (sel.kind === "head") {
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
    let out = this.view === "agents" ? this.agentRows() : this.spaceRows();
    if (at.length) {
      const mname = (r) => (r.kind === "agent" ? machineOf(r.address) : r.kind === "space" ? r.space.machine : null) ?? "local this computer";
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
      if (q) list = list.map((r) => ({ ...r, m: fuzzy(r.label, q) ?? (r.extra && fuzzy(`${r.label} ${r.extra}`, q) ? { score: 0, hits: [] } : null) }))
        .filter((r) => r.m).sort((a, b) => b.m.score - a.m.score);
      const folderView = this.view === "spaces" && this.mode !== "all" && this.mode !== "space";
      if (!list.length && (q || m.up || folderView)) continue;
      const folded = !q && this.isFolded(m);
      if (!folded) out.push(...list.slice(0, 400));
      out.push({ ...m, kind: "head", key: `h:${m.value}`, folded, count: list.length });
    }
    // This computer's folders (configs, zoxide, find) get their own group above every machine, so a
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

  spaceRows() {
    const want = (k) => this.mode === "all" ? k !== "find" : this.mode === k;
    const local = this.machine === null || this.machine === HERE; // configs/zoxide/find are this computer's
    const out = [];
    const sp = spaces();
    if (want("space")) {
      // Most recently shown first (recorded by my-spaces); the shown space counts as now.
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
      return out;
    }
    if (!local) return out;
    if (want("config")) {
      for (const c of this.configs) {
        const open = sp.find((s) => s.name === c.name);
        if (this.mode === "all" && open) continue; // already listed as a space
        out.push({ kind: "config", key: `c:${c.name}`, label: c.name, config: c, open, mkey: FOLDERS });
      }
    }
    const openDirs = new Set([...sp.map((s) => s.folder), ...panes().map((p) => p.cwd)].filter(Boolean));
    if (want("zoxide")) {
      for (const d of this.zoxide) if (!openDirs.has(d)) out.push({ kind: "zoxide", key: `z:${d}`, label: this.tilde(d), path: d, mkey: FOLDERS });
    }
    if (want("find")) for (const d of this.found) out.push({ kind: "find", key: `f:${d}`, label: this.tilde(d), path: d, mkey: FOLDERS });
    return out;
  }

  // Agents that need you first (blocked, done), then working, then idle; newest change first in each.
  // Sub-agents (live terminals with a parent but no pane) sit next to their parent, one level in per
  // generation. The list is drawn bottom-up, so children go before the parent to show above it.
  agentRows() {
    const list = agents().filter((a) => this.onMachine(machineOf(a.address)));
    const known = new Set(agents().map((a) => a.address));
    const kids = {};
    for (const t of terminals()) {
      if (!t.parent || t.state !== "live" || known.has(t.address)) continue;
      (kids[t.parent] ??= []).push(t);
    }
    const keep = (st) => this.amode === "all" || (this.amode === "needs" ? st === "blocked" || st === "done" : st === this.amode);
    const out = [];
    const subs = (addr, depth, seen) => {
      for (const t of kids[addr] ?? []) {
        if (seen.has(t.address)) continue;
        seen.add(t.address);
        subs(t.address, depth + 1, seen);
        const status = typeof t.status === "string" ? t.status : null;
        out.push({ kind: "agent", key: `a:${t.address}`, address: t.address, depth, sub: true, status,
          label: t.name || t.agent || t.address, extra: `${t.agent ?? ""} ${t.where ?? ""}`,
          where: t.where ?? "", program: t.program, term: t, mkey: machineOf(t.address) ?? HERE });
      }
    };
    const ordered = list.filter((a) => keep(a.status))
      .sort((a, b) => (b.pinned - a.pinned) || ((RANK[a.status] ?? 4) - (RANK[b.status] ?? 4)) || (b.seq - a.seq));
    for (const a of ordered) {
      subs(a.address, 1, new Set());
      const label = a.pane_name || a.title || a.program?.name || a.address;
      out.push({ kind: "agent", key: `a:${a.address}`, address: a.address, depth: 0, status: a.status, agent: a,
        label, extra: `${a.program?.name ?? ""} ${a.space_name} ${a.tab_name}`,
        where: `${a.space_name} · ${a.tab_index}`, program: a.program, mkey: machineOf(a.address) ?? HERE });
    }
    return out;
  }

  go(r) {
    if (!r) return;
    if (r.kind === "head") return this.fold(r, !r.folded);
    this.close();
    if (r.kind === "agent") return r.agent ? run("agent.focus", { terminal: r.address }) : run("terminal.peek", { terminal: r.address });
    if (r.kind === "space") return run("space.select", { id: r.space.id });
    if (r.kind === "config") {
      if (r.open) return run("space.select", { id: r.open.id });
      const path = r.config.path.replace(/^~(?=\/|$)/, this.home);
      const args = { name: r.config.name, folder: path, machine: "" };
      if (r.config.startup_command) args.argv = r.config.startup_command.split(/\s+/);
      return run("space.new", args);
    }
    exec("zoxide", ["add", r.path]).catch(() => {});
    run("space.new", { folder: r.path, machine: "" }); // my-spaces then asks for its name
  }

  loadPreview(r, cx) {
    if (!r || r.kind === "machine" || r.kind === "head" || r.key in this.preview) return;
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
        } else {
          const dir = r.kind === "config" ? r.config.path.replace(/^~(?=\/|$)/, this.home) : r.path;
          text = (await exec("ls", ["-1p", dir])).stdout.split("\n").slice(0, 34).join("\n");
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

  machinePreview(t, r) {
    if (r.value === FOLDERS && this.mode === "recent") return div().text_size(11.5).text_color(t.dim).child("Open spaces on every machine, the one you used last nearest the prompt. Enter goes to it.");
    if (r.value === FOLDERS) return div().text_size(11.5).text_color(t.dim).child("sesh configs, zoxide and found folders on this computer. Enter on one opens it as a new space.");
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
    const state = r.value === HERE ? "this computer" : r.state ?? "unknown";
    return v_flex().gap(3).overflow_hidden()
      .child(div().text_size(11.5).text_color(r.up ? t.ansi2 : t.dim).pb(4).child(`● ${state}`))
      .child(div().h(2).w(60).rounded(1).bg(machineColor(t, r.value)))
      .child(div().text_size(11).text_color(t.dim).pt(2).child(`spaces · ${sp.length}`))
      .children(sp.slice(0, 8).map((s) => h_flex().gap(8).text_size(11.5).child(div().w(16).text_color(t.accent).child(ICON.space))
        .child(div().flex_1().truncate().text_color(t.muted).child(s.name)).child(this.statusTag(t, s.status))))
      .child(div().text_size(11).text_color(t.dim).pt(6).child(`agents · ${ag.length}`))
      .children(ag.slice(0, 8).map((a) => h_flex().gap(8).text_size(11.5).child(div().w(16).text_color(t.ansi5).child(ICON.agent))
        .child(div().flex_1().truncate().text_color(t.muted).child(a.pane_name || a.title || a.address)).child(this.statusTag(t, a.status))));
  }

  foldersHead() { return { kind: "machine", key: "m:folders", label: this.mode === "recent" ? "recently opened" : "folders", value: FOLDERS, icon: this.mode === "recent" ? ICON.recent : ICON.zoxide, up: true }; }
  machineMeta(r) {
    if (r.value === FOLDERS) return this.mode === "recent" ? `${r.count ?? 0} open spaces, last used first` : `${r.count ?? 0} on this computer`;
    const n = (k, one) => (r[k] ? `${r[k]} ${one}${r[k] > 1 ? "s" : ""}` : null);
    return [n("spaces", "space"), n("agents", "agent"), r.up ? null : r.state].filter(Boolean).join(" · ");
  }

  statusTag(t, st, short) {
    if (!st) return div().flex_none();
    const text = { blocked: "● needs you", done: "● done", working: "◐ working", idle: "○ idle" }[st] ?? `● ${st}`;
    return div().flex_none().text_size(11).text_color(t[st] ?? t.dim).child(short ? text.slice(0, 1) : text);
  }

  render(cx) {
    const t = theme();
    const mono = "GeistMono Nerd Font";
    const agentView = this.view === "agents";
    const rows = this.rows();
    const total = rows.length;
    this.at = Math.min(this.at, Math.max(0, total - 1));
    if (total && !this.selectable(rows[this.at])) {
      const i = rows.findIndex((r, k) => k >= this.at && this.selectable(r));
      this.at = i >= 0 ? i : Math.max(0, rows.findIndex((r) => this.selectable(r)));
    }
    const visibleN = Math.max(1, Math.floor((this.listH ?? 400) / ROW));
    if (this.at < this.top) this.top = this.at;
    if (this.at >= this.top + visibleN) this.top = this.at - visibleN + 1;
    const sel = rows[this.at];
    const color = { space: t.accent, config: t.muted, recent: t.ansi4, zoxide: t.ansi6, find: t.ansi5, agent: t.ansi5 };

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

    const row = (r, i) => {
      if (r.kind === "head") return head(r, i);
      const on = i === this.at;
      const s = r.space;
      return h_flex().id(`sh-${r.key}`).h(ROW).flex_none().px(10).gap(9).items_center().cursor_pointer()
        .when(on, (el) => el.bg(t.selected ?? t.hover))
        .hover((el) => el.bg(t.hover))
        .when(this.marked.has(r.key), (el) => el.bg(t.selected ?? t.hover))
        .on_click((e, cx) => {
          if (e.modifiers?.platform || e.modifiers?.control || e.modifiers?.shift) this.clickMark(r, e);
          else if (on) this.go(r); else this.at = i;
          cx.notify();
        })
        .child(div().w(3).h(ROW - 6).flex_none().rounded(1).when(on, (d) => d.bg(t.accent)))
        .when(r.kind !== "machine", (el) => el.child(div().w(12).flex_none().text_color(t.accent).child(this.marked.has(r.key) ? "●" : "")))
        .when(r.kind === "agent", (el) => el
          .when(r.depth > 0, (e) => e.child(div().w(r.depth * 16 - 4).flex_none().text_right().text_color(t.dim).child("└")))
          .child(div().w(16).flex_none().flex().justify_center().text_color(t.muted)
            .child(programIcon(r.program, on ? t.foreground : t.muted) ?? ICON.agent))
          .child(this.label(t, r, on))
          .when(Boolean(r.agent?.pinned), (e) => e.child(div().flex_none().text_size(11).text_color(t.accent).child("")))
          .child(div().flex_none().max_w(150).truncate().text_size(11).text_color(t.dim).child(r.where))
          .child(this.statusTag(t, r.status, r.sub)))
        .when(r.kind === "machine", (el) => el
          .child(div().w(16).flex_none().text_color(r.value === null ? t.muted : machineColor(t, r.value)).when(!r.up, (d) => d.opacity(0.55)).child(r.icon))
          .child(r.up ? this.label(t, r, on) : this.label(t, { ...r, sub: true }, false))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(this.machineMeta(r)))
          .when(r.blocked > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.blocked).child(`● ${r.blocked}`)))
          .when(r.working > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.working).child(`◐ ${r.working}`)))
          .when(r.value === this.machine, (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child("(current)"))))
        .when(r.kind !== "agent" && r.kind !== "machine", (el) => el
          .child(div().w(16).flex_none().text_color(color[r.kind]).child(ICON[r.kind]))
          .child(this.label(t, r, on))
          .when(r.kind === "space", (el) => el
            .when(Boolean(r.recent && s.machine), (e) => e.child(div().flex_none().text_size(11).text_color(machineColor(t, s.machine)).child(`${ICON.server} ${s.machine}`)))
            .child(this.statusTag(t, s.status))
            .when(s.active, (e) => e.child(div().text_size(11).text_color(t.dim).child("(current)"))))
          .when(r.kind === "config" && Boolean(r.open), (el) => el.child(div().text_size(11).text_color(t.dim).child("open"))));
    };

    const chip = (id, on, text, act) => div().id(id).px(8).cursor_pointer().when(on, (d) => d.bg(t.accent).text_color(t.accent_foreground ?? "#0b1020"))
      .when(!on, (d) => d.text_color(t.dim).hover((s) => s.text_color(t.foreground))).on_click(act).child(text);
    const viewChip = h_flex().flex_none().rounded(5).border_1().border_color(t.border).overflow_hidden()
      .child(chip("sh-v-spaces", !agentView, "spaces", (_e, cx) => { this.setView("spaces"); cx.notify(); }))
      .child(chip("sh-v-agents", agentView, "agents", (_e, cx) => { this.setView("agents"); cx.notify(); }));
    const machineChip = h_flex().id("sh-machine").flex_none().gap(5).px(7).rounded(5).border_1().cursor_pointer()
      .border_color(this.picking ? t.ansi3 : this.machine === null ? t.border : machineColor(t, this.machine))
      .when(this.picking, (d) => d.bg(t.ansi3))
      .on_click((_e, cx) => { this.picking ? this.closePicker(null) : this.openPicker(); cx.notify(); })
      .on_mouse_down("right", (_e, cx) => { setShared("sesh.machine", null); this.reset(); cx.notify(); })
      .child(div().text_color(this.picking ? t.popover : t.ansi3).font_bold().child("^s"))
      .child(div().text_color(this.picking ? t.popover : this.machine === null ? t.dim : machineColor(t, this.machine))
        .child(`${ICON.machine} ${this.picking ? "picking machine…" : this.machineLabel()}`));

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
      .on_click((_e, cx) => { act(); cx.notify(); })
      .child(div().px(4).rounded(3).border_1().border_color(t.border).bg(t.raised).text_color(t.foreground).child(k))
      .child(div().text_color(hi ? t.ansi2 : t.dim).child(text));
    const hints = this.picking ? h_flex().gap(14).px(12).pt(4).pb(7).text_size(11).border_t(1).border_color(t.border)
      .child(kbd("↵", "use machine", () => this.closePicker(sel), true))
      .child(kbd("↑↓", "move", () => {}))
      .child(kbd("^s", "next machine", () => this.move(1)))
      .child(kbd("esc", "back", () => this.closePicker(null)))
    : h_flex().gap(14).px(12).pt(4).pb(7).text_size(11).border_t(1).border_color(t.border)
      .child(kbd("tab", agentView ? "spaces" : "agents", () => this.toggleView(), true))
      .child(kbd("↵ ␣", sel?.kind === "head" ? "open" : agentView ? "focus" : "go", () => this.go(sel)))
      .child(kbd("^j ^k", "move", () => {}))
      .child(kbd("^h ^l", "fold / open", () => this.fold(sel, !(sel?.kind === "head" && sel.folded)), true))
      .child(kbd("^v", "mark", () => this.mark(sel)))
      .child(kbd("^d", (agentView ? "kill" : "close") + (this.marks().length ? ` ${this.marks().length}` : ""), () => (this.marks().length ? this.killMarked() : this.kill(sel)), this.marks().length > 0))
      .child(kbd("^R", "rename", () => this.rename(sel)))
      .when(agentView, (el) => el.child(kbd("^o", sel?.agent?.pinned ? "unpin" : "pin", () => this.command("pin"))))
      .child(kbd("^s", "machine", () => this.openPicker()))
      .child(kbd("esc", "quit", () => this.close()));

    this.loadPreview(sel, cx);

    const previewTitle = !sel ? "" : sel.kind === "machine" || sel.kind === "head" ? sel.label : sel.kind === "agent"
      ? `${sel.label} · ${sel.program?.name ?? "agent"} · ${sel.address}`
      : sel.kind === "space" ? `${sel.space.name}${sel.space.branch ? "  " + sel.space.branch : ""}`
      : sel.kind === "config" ? `${sel.config.name} · ${sel.config.path}` : sel.label;

    const preview = v_flex().flex_1().min_w(0).h_full().border_l(1).border_color(t.border).p(12).gap(8).overflow_hidden()
      .child(div().text_size(12).text_color(t.accent).truncate().child(previewTitle))
      .when(sel?.kind === "machine" || sel?.kind === "head", (el) => el.child(this.machinePreview(t, sel)))
      .when(sel?.kind === "agent", (el) => el.child(h_flex().gap(8).text_size(12).text_color(t.muted)
        .child(div().flex_1().truncate().child(sel.agent ? `${sel.agent.space_name} › ${sel.agent.tab_name}` : `sub-agent · ${sel.where}`))
        .child(this.statusTag(t, sel.status))))
      .when(sel?.kind === "space", (el) => el.child(v_flex().gap(2).children(sel.space.tabs.map((tb) =>
        h_flex().gap(8).text_size(12)
          .child(div().w(18).text_color(t.dim).child(String(tb.index)))
          .child(div().flex_1().truncate().text_color(tb.active ? t.foreground : t.muted).child(tb.name))
          .child(this.statusTag(t, tb.status))))))
      .when(sel?.kind !== "machine" && sel?.kind !== "head", (el) => el.child(div().flex_1().min_h(0).overflow_hidden().rounded(6).bg(t.background).p(8).text_size(11.5).text_color(t.muted)
        .child(v_flex().children((this.preview[sel?.key] ?? (sel ? "…" : "")).split("\n").slice(-34).map((l) =>
          div().whitespace_nowrap().child(l || " "))))));

    const empty = this.picking ? "no machine matches" : agentView ? `no agents${this.machine === null ? "" : " on " + this.machineLabel()}`
      : this.mode === "find" && !this.found.length ? "searching…" : "no matches";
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
        if (k === "escape") {
          if (this.pending) { this.confirmPending(false); cx.stop_propagation(); cx.notify(); return; }
          if (this.picking) { this.closePicker(null); cx.stop_propagation(); cx.notify(); return; }
          if (this.marked.size) { this.marked.clear(); this.anchor = null; cx.stop_propagation(); cx.notify(); return; }
          return this.close();
        }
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
      .when(Boolean(this.pending), (el) => el.child(this.confirmCard(t)));
  }
}
