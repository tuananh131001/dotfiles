// Top-right agent status pill: who needs you (blocked), else a walking Claude
// over up to 5 status dots. Animations are native loops, no timers.
import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, spaces, run, theme } from "herdr";

const MAX_DOTS = 5;
const CLAUDE = "icons/claude.svg";
const RANK = { working: 0, done: 1, idle: 2 };

const iconOf = (a) => (a.program?.key === "claude" || /claude/i.test(a.app ?? "") ? CLAUDE : a.program?.icon);
const nameOf = (a) => (a.program?.key === "claude" ? "Claude" : a.program?.name ?? "Agent");

export const JUMP_KEY = "⌘J";

const blockedAgents = () => agents().filter((a) => a.status === "blocked").sort((a, b) => b.seq - a.seq);

// Go to an agent: its pane if it has one, else peek (a sub-agent).
export function goTo(a) {
  if (a.pane) run("pane.focus", { pane: a.pane });
  else run("terminal.peek", { terminal: a.address });
}

// Each press goes to the next agent that needs you, most recent first; the
// focused one counts as already visited.
export function jumpBlocked() {
  const list = blockedAgents();
  if (!list.length) return false;
  const at = list.findIndex((a) => a.focused);
  goTo(list[(at + 1) % list.length]);
  return true;
}

export function agentPill() {
  const t = theme();
  const list = agents();
  if (!list.length) return null;
  const stop = (_e, cx) => cx.stop_propagation();
  const focus = goTo;

  const blocked = blockedAgents();
  if (blocked.length) {
    const a = blocked[0];
    const space = spaces().find((s) => s.id === a.space);
    const machine = space?.machine ?? "local";
    const icon = iconOf(a);
    return h_flex().id("agent-pill").relative().overflow_hidden().flex_none().h(26).pl(8).pr(10).gap(6).items_center()
      .rounded(13).border(1).border_color(t.blocked).text_size(12).text_color(t.blocked).cursor_pointer()
      .tooltip(`Go to ${nameOf(a)} in ${a.space_name}${blocked.length > 1 ? ` (${blocked.length} waiting)` : ""} — click or ${JUMP_KEY}`)
      .on_mouse_down("left", stop).on_click(() => focus(a))
      // Breathing amber wash behind the content.
      .child(div().absolute().inset_0().rounded(13).bg(t.blocked).loop("opacity", { from: 0.06, to: 0.24, period: 2000 }))
      // Shake (fast left wiggle) around a hop (top bounce).
      .child(div().relative().flex_none().size(16).loop("left", { from: -1.5, to: 1.5, period: 140 })
        .child(div().relative().size(16).loop("top", { from: 2, to: -3, period: 900 })
          .when(Boolean(icon), (el) => el.child(a.program?.tint && icon !== CLAUDE ? svg(icon).size(16).text_color(t.blocked) : image(icon).size(16)))))
      .child(h_flex().relative().gap(5).items_center().whitespace_nowrap()
        .child(div().font_semibold().text_color(t.foreground).child(nameOf(a)))
        .child(div().child("needs you"))
        .child(div().opacity(0.6).child("·"))
        .child(div().font_semibold().text_color(t.foreground).max_w(160).truncate().child(a.space_name))
        .child(h_flex().gap(3).items_center().opacity(0.85)
          .child(svg("mods/asgard-tabs/machine.svg").size(11))
          .child(div().max_w(120).truncate().child(machine))))
      .when(blocked.length > 1, (el) => el.child(div().relative().text_color(t.muted).child(`+${blocked.length - 1}`)))
      .child(div().relative().size(6).rounded(3).bg(t.blocked).loop("opacity", { from: 0.25, to: 1, period: 1200 }));
  }

  const sorted = [...list].sort((a, b) => (RANK[a.status] ?? 3) - (RANK[b.status] ?? 3) || b.seq - a.seq);
  const shown = sorted.slice(0, MAX_DOTS);
  const extra = sorted.length - shown.length;
  const working = list.some((a) => a.status === "working");
  const dot = (a) => {
    const base = div().id(`dot-${a.address}`).size(8).rounded(4).flex_none().cursor_pointer()
      .tooltip(`${nameOf(a)} · ${a.space_name} · ${a.status}`)
      .on_mouse_down("left", stop).on_click(() => focus(a));
    if (a.status === "working") return base.bg(t.working).loop("opacity", { from: 0.45, to: 1, period: 2400 });
    return base.border(1.5).border_color(a.status === "done" ? t.done : t.idle);
  };
  // Claude walks a short track while anything works; sits faded otherwise.
  const walker = working
    ? div().relative().flex_none().w(24).h(16)
        .child(div().absolute().top(1).loop("left", { from: 0, to: 10, period: 6400 })
          .child(div().relative().loop("top", { from: 0, to: -2, period: 440 }).child(image(CLAUDE).size(14))))
    : div().flex_none().opacity(0.45).child(image(CLAUDE).size(14));
  return h_flex().id("agent-pill").flex_none().h(26).px(10).gap(5).items_center().rounded(13)
    .border(1).border_color(t.border).bg(t.raised).text_size(11).text_color(t.muted)
    .on_mouse_down("left", stop)
    .child(walker)
    .children(shown.map(dot))
    .when(extra > 0, (el) => el.child(div().ml(2).child(`+${extra}`)));
}
