// Space status: shared by my-spaces and space-status-menu (keep the copies identical).
// Saved list: shared "space.statuses" = [{ id, label, color, icon? }], in order.
// Without it, the three built-ins below. A space's status: shared "space.status" = { [spaceId]: id }.
// Okabe-Ito colours (safe for protanopia); each status also has its own shape and label.
import { shared, setShared } from "herdr";

export const DEFAULTS = [
  { id: "TODO", label: "TODO", color: "#9aa3b2", icon: "mods/my-spaces/status-todo.svg" },
  { id: "IN_PROGRESS", label: "IN PROGRESS", color: "#e69f00", icon: "mods/my-spaces/status-progress.svg" },
  { id: "DONE", label: "DONE", color: "#56b4e9", icon: "mods/my-spaces/status-done.svg" },
];
export const NONE_ICON = "mods/my-spaces/status-none.svg";
export const CUSTOM_ICON = "mods/my-spaces/status-custom.svg";

const raw = () => {
  const l = shared("space.statuses");
  return Array.isArray(l) ? l : DEFAULTS;
};

// Every status, in order, with its icon, a soft background and its number key (1..9).
export function statusList() {
  return raw().map((s, i) => ({ ...s, icon: s.icon ?? CUSTOM_ICON, bg: `${s.color}24`, key: i < 9 ? String(i + 1) : "" }));
}
export const statusDef = (id) => (id ? statusList().find((s) => s.id === id) ?? null : null);

// Space id -> status id, leaving out statuses that no longer exist.
export function assignments() {
  const known = new Set(raw().map((s) => s.id));
  return Object.fromEntries(Object.entries(shared("space.status") ?? {}).filter(([, v]) => known.has(v)));
}
export function setStatus(spaceId, status) {
  const all = { ...(shared("space.status") ?? {}) };
  if (status) all[spaceId] = status; else delete all[spaceId];
  setShared("space.status", all);
}
