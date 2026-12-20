// More: settings (#50's Alerts) and the classic Studio views the redesign hasn't replaced yet.
// Add a row with registerMoreRow({ id, title, subtitle (text or a function), icon, tint, group, open | href }).
import { $$, esc, icon, list, registerView, registerMoreRow, getMoreRows, rerender } from "../app.js";

// Alerts (#50): public/studio-push.js owns the logic and its sheet; its own button sits in the hidden push slot and
// tells us whether this device is on.
registerMoreRow({
  id: "alerts", group: "Settings", title: "Alerts", icon: "bell", tint: "#e5470f",
  subtitle: () => document.getElementById("cs-push-btn")?.dataset.on === "1" ? "On for this device" : "Off on this device. Tap to turn on",
  open: () => window.studioPush?.openSheet(),
});
registerMoreRow({ id: "ideas", group: "Decide", title: "Ideas", icon: "bulb", tint: "#a87900", href: "#/ideas",
  subtitle: () => { const n = list("ideas").length; return n ? `New, picked, later and passed: ${n} in all` : "New, picked, later and passed" } });
[
  ["production", "In production", "The board by stage", "grid", "#0e8aa3", "/classic.html#production"],
  ["published", "Published", "Every video and post, release schedule", "list", "#248a3d", "/classic.html#published"],
  ["analytics", "Analytics tables", "By format, by video, every number", "table", "#d70f4f", "/classic.html#analytics"],
].forEach(([id, title, subtitle, ic, tint, href]) => registerMoreRow({ id, title, subtitle, icon: ic, tint, href, group: "Classic Studio" }));

function render() {
  const rows = getMoreRows();
  const groups = [...new Set(rows.map((r) => r.group || "Settings"))];
  return `<div class="large"><h1>Menu</h1></div>
    ${groups.map((g) => `<section class="section"><h2>${esc(g)}</h2><div class="group" style="--row-inset:62px">${rows.filter((r) => (r.group || "Settings") === g).map((r) => {
      const sub = typeof r.subtitle === "function" ? r.subtitle() : r.subtitle;
      const inner = `<span class="icon-tile" style="background:${esc(r.tint || "var(--surface-3)")}">${icon(r.icon)}</span><span class="main"><span class="t">${esc(r.title)}</span>${sub ? `<span class="s">${esc(sub)}</span>` : ""}</span>${icon("chevR", "chev")}`;
      return r.href ? `<a class="row tap" href="${esc(r.href)}" style="color:inherit;text-decoration:none">${inner}</a>` : `<button class="row tap" data-row="${esc(r.id)}">${inner}</button>`;
    }).join("")}</div></section>`).join("")}`;
}
function mount(root) {
  $$("[data-row]", root).forEach((b) => b.onclick = () => getMoreRows().find((r) => r.id === b.dataset.row)?.open?.());
}
// The Alerts state changes when the push sheet turns it on or off: redraw then.
new MutationObserver(rerender).observe(document.querySelector("[data-push-slot]") || document.body, { subtree: true, attributes: true, attributeFilter: ["data-on"] });

registerView({ id: "more", title: "Menu", render, mount, lead: () => `<button class="gbtn icon" data-menu-back aria-label="Back">${icon("chevL")}</button>`,
  mountBar: (bar) => { const b = bar.querySelector("[data-menu-back]"); if (b) b.onclick = () => window.studioBack("#/make"); } });
