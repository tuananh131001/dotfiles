// sesh-style session picker (https://github.com/joshmedeski/sesh), opened by Ctrl+A o.
// One fzf-like list: Herdr spaces (sesh's tmux sessions), sessions from ~/.config/sesh/sesh.toml
// (configs) and zoxide folders. ⚡ prompt, ^key filters in the header, preview on the right.
// Keys come through keys.json "mod:sesh" (Ctrl+A is the global prefix otherwise).

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, run, hc, exec, home, theme, props, closeOverlay, openOverlay, nextCommand, readTextFile, checking, shared } from "herdr";

const ICON = { space: "", config: "", zoxide: "", find: "" };
const MODES = [
  ["all", "^a", "all"], ["space", "^t", "spaces"], ["config", "^g", "configs"],
  ["zoxide", "^x", "zoxide"], ["find", "^f", "find"],
];
const ROW = 24;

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

export default class Sesh extends View {
  init(_props, cx) {
    this.home = home();
    this.mode = "all";
    this.filter = "";
    this.at = 0;
    this.top = 0;
    this.zoxide = [];
    this.configs = [];
    this.found = [];
    this.preview = {};
    this.input = InputState.new({ placeholder: "" });
    this.input.on("change", (_e, cx) => { this.filter = this.input.value(); this.at = 0; this.top = 0; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.go(this.rows()[this.at], cx));
    this.input.focus();
    cx.timer.after(400, () => this.input.focus());
    this.handle = cx.focus_handle();
    if (checking()) return;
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

  tilde(p) { return p && p.startsWith(this.home) ? "~" + p.slice(this.home.length) : p; }

  setMode(m, cx) {
    this.mode = m; this.at = 0; this.top = 0;
    if (m === "find" && !this.found.length) {
      cx.spawn(async (cx) => {
        try {
          const r = await exec("find", [this.home, "-maxdepth", "3", "-type", "d",
            "-not", "-path", "*/.*", "-not", "-path", "*/node_modules*", "-not", "-path", "*/Library*"], { timeout: 8000 });
          this.found = r.stdout.split("\n").filter(Boolean).slice(0, 4000);
        } catch {}
        cx.notify();
      });
    }
  }

  command(c, cx) {
    const sel = this.rows()[this.at];
    if (c === "all") this.setMode("all", cx);
    else if (c === "spaces") this.setMode("space", cx);
    else if (c === "configs") this.setMode("config", cx);
    else if (c === "zoxide") this.setMode("zoxide", cx);
    else if (c === "find") this.setMode("find", cx);
    else if (c === "kill" && sel?.kind === "space") { this.close(); run("space.close", { id: sel.space.id }); }
    else if (c === "rename" && sel?.kind === "space") {
      this.close();
      openOverlay({ mod: "prompt", kind: "dialog", width: 380,
        props: { title: "Rename space", value: sel.space.name, command: { name: "space.rename", args: { id: sel.space.id } } } });
    }
    else if (c === "down") this.move(-1);
    else if (c === "up") this.move(1);
  }

  move(d) {
    const n = this.rows().length;
    if (n) this.at = (this.at + d + n) % n;
  }

  rows() {
    const q = this.filter.toLowerCase().replace(/\s+/g, "");
    const want = (k) => this.mode === "all" ? k !== "find" : this.mode === k;
    const out = [];
    const sp = spaces();
    if (want("space")) {
      // Most recently shown first (recorded by my-spaces); the shown space counts as now.
      const seen = shared("space.visited") ?? {};
      const when = (s) => (s.active ? Infinity : seen[s.id] ?? -1);
      const ordered = [...sp].sort((a, b) => (when(b) - when(a)) || (a.index - b.index));
      for (const s of ordered) out.push({ kind: "space", key: `s:${s.id}`, label: s.name, space: s });
    }
    if (want("config")) {
      for (const c of this.configs) {
        const open = sp.find((s) => s.name === c.name);
        if (this.mode === "all" && open) continue; // already listed as a space
        out.push({ kind: "config", key: `c:${c.name}`, label: c.name, config: c, open });
      }
    }
    const openDirs = new Set([...sp.map((s) => s.folder), ...panes().map((p) => p.cwd)].filter(Boolean));
    if (want("zoxide")) {
      for (const d of this.zoxide) if (!openDirs.has(d)) out.push({ kind: "zoxide", key: `z:${d}`, label: this.tilde(d), path: d });
    }
    if (want("find")) for (const d of this.found) out.push({ kind: "find", key: `f:${d}`, label: this.tilde(d), path: d });
    if (!q) return out.slice(0, 500);
    return out.map((r) => ({ ...r, m: fuzzy(r.label, q) })).filter((r) => r.m)
      .sort((a, b) => b.m.score - a.m.score).slice(0, 500);
  }

  go(r) {
    if (!r) return;
    this.close();
    if (r.kind === "space") run("space.select", { id: r.space.id });
    else if (r.kind === "config") {
      if (r.open) return run("space.select", { id: r.open.id });
      const path = r.config.path.replace(/^~(?=\/|$)/, this.home);
      const args = { name: r.config.name, folder: path, machine: "" };
      if (r.config.startup_command) args.argv = r.config.startup_command.split(/\s+/);
      run("space.new", args);
    } else {
      exec("zoxide", ["add", r.path]).catch(() => {});
      run("space.new", { folder: r.path, machine: "" }); // my-spaces then asks for its name
    }
  }

  loadPreview(r, cx) {
    if (!r || r.key in this.preview) return;
    this.preview[r.key] = null;
    cx.spawn(async (cx) => {
      let text = "";
      try {
        if (r.kind === "space") {
          const tab = r.space.tabs.find((t) => t.active) ?? r.space.tabs[0];
          const ps = panes().filter((p) => p.tab === tab?.id && p.terminal);
          const p = ps.find((p) => p.focused) ?? ps[0];
          if (p) text = (await hc(["read", p.terminal, "--lines", "14"])).stdout;
        } else {
          const dir = r.kind === "config" ? r.config.path.replace(/^~(?=\/|$)/, this.home) : r.path;
          text = (await exec("ls", ["-1p", dir])).stdout.split("\n").slice(0, 24).join("\n");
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
      div().flex_none().text_color(g.h ? t.ansi2 : on ? t.foreground : t.muted).when(g.h, (d) => d.font_bold()).child(g.s)));
  }

  render(cx) {
    const t = theme();
    const mono = "GeistMono Nerd Font";
    const rows = this.rows();
    const total = rows.length;
    this.at = Math.min(this.at, Math.max(0, total - 1));
    const visibleN = Math.max(1, Math.floor((this.listH ?? 400) / ROW));
    if (this.at < this.top) this.top = this.at;
    if (this.at >= this.top + visibleN) this.top = this.at - visibleN + 1;
    const sel = rows[this.at];
    const color = { space: t.accent, config: t.muted, zoxide: t.ansi6, find: t.ansi5 };

    const row = (r, i) => {
      const on = i === this.at;
      const s = r.space;
      return h_flex().id(`sh-${r.key}`).h(ROW).flex_none().px(10).gap(10).items_center().cursor_pointer()
        .when(on, (el) => el.bg(t.selected ?? t.hover))
        .hover((el) => el.bg(t.hover))
        .on_click((_e, cx) => { if (on) this.go(r); else { this.at = i; cx.notify(); } })
        .child(div().w(3).h(ROW - 6).rounded(1).when(on, (d) => d.bg(t.accent)))
        .child(div().w(16).flex_none().text_color(color[r.kind]).child(ICON[r.kind]))
        .child(this.label(t, r, on))
        .when(r.kind === "space", (el) => el
          .when(Boolean(s.machine), (e) => e.child(div().text_size(11).text_color(t.dim).child(s.machine)))
          .when(Boolean(s.status), (e) => e.child(div().text_size(11).text_color(t[s.status] ?? t.dim).child(`● ${s.status}`)))
          .when(s.active, (e) => e.child(div().text_size(11).text_color(t.dim).child("(current)"))))
        .when(r.kind === "config" && Boolean(r.open), (el) => el.child(div().text_size(11).text_color(t.dim).child("open")));
    };

    const header = h_flex().gap(14).px(12).pt(12).pb(6).text_size(12).children(MODES.map(([m, k, name]) =>
      h_flex().id(`sh-mode-${m}`).gap(4).cursor_pointer().on_click((_e, cx) => { this.setMode(m, cx); cx.notify(); })
        .child(div().text_color(this.mode === m ? t.ansi3 : t.dim).font_bold().child(k))
        .child(div().text_color(this.mode === m ? t.foreground : t.dim).when(this.mode === m, (d) => d.underline()).child(name))));

    const prompt = h_flex().h(30).px(12).gap(8).items_center()
      .child(div().text_color(t.ansi3).child("⚡"))
      .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground))
      .child(div().text_size(11.5).text_color(t.dim).child(`${total}/${this.countAll()}`));

    this.loadPreview(sel, cx);

    const previewTitle = !sel ? "" : sel.kind === "space"
      ? `${sel.space.name}${sel.space.branch ? "  " + sel.space.branch : ""}`
      : sel.kind === "config" ? `${sel.config.name} · ${sel.config.path}` : sel.label;

    const preview = v_flex().flex_1().min_w(0).h_full().border_l(1).border_color(t.border).p(12).gap(8).overflow_hidden()
      .child(div().text_size(12).text_color(t.accent).truncate().child(previewTitle))
      .when(sel?.kind === "space", (el) => el.child(v_flex().gap(2).children(sel.space.tabs.map((tb) =>
        h_flex().gap(8).text_size(12)
          .child(div().w(18).text_color(t.dim).child(String(tb.index)))
          .child(div().flex_1().truncate().text_color(tb.active ? t.foreground : t.muted).child(tb.name))
          .when(Boolean(tb.status), (e) => e.child(div().text_color(t[tb.status] ?? t.dim).child(`● ${tb.status}`)))))))
      .child(div().flex_1().min_h(0).overflow_hidden().rounded(6).bg(t.background).p(8).text_size(11.5).text_color(t.muted)
        .child(v_flex().children((this.preview[sel?.key] ?? (sel ? "…" : "")).split("\n").slice(-24).map((l) =>
          div().whitespace_nowrap().child(l || " ")))));

    const list = v_flex().id("sh-list").flex_1().min_h(0).overflow_hidden().justify_end()
      .on_size_change((size, cx) => { const h = size.height; if (Math.abs(h - (this.listH ?? 0)) > 1) { this.listH = h; cx.notify(); } })
      .on_scroll_wheel((e, cx) => { this.top = Math.max(0, Math.min(total - visibleN, this.top + Math.sign(e.delta.y) * 2)); this.at = Math.min(Math.max(this.at, this.top), this.top + visibleN - 1); cx.notify(); })
      .children(rows.slice(this.top, this.top + visibleN).map((r, k) => row(r, this.top + k)).reverse())
      .when(!total, (el) => el.child(div().px(12).py(8).text_color(t.dim).text_size(12).child(this.mode === "find" && !this.found.length ? "searching…" : "no matches")));

    return v_flex().id("sesh").track_focus(this.handle).size_full().bg(t.popover).border_1().border_color(t.accent).rounded(10)
      .overflow_hidden().font_family(mono).text_size(13).text_color(t.foreground)
      .on_key_down((e, cx) => {
        const k = e.key, ctrl = e.modifiers.control;
        if (k === "escape") return this.close();
        if (k === "down" || (ctrl && k === "n")) this.move(-1);
        else if (k === "up" || (ctrl && k === "p")) this.move(1);
        else if (k === "pagedown") this.move(-visibleN);
        else if (k === "pageup") this.move(visibleN);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().flex_1().min_h(0).pt(8)
        .child(v_flex().w(440).flex_none().h_full().pb(4).child(list))
        .child(preview))
      .child(div().h(1).mx(12).bg(t.border))
      .child(header.pt(6).pb(2))
      .child(prompt.mb(6));
  }

  countAll() {
    const f = this.filter; this.filter = "";
    const n = this.rows().length; this.filter = f;
    return n;
  }
}
