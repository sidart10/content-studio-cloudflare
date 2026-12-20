// Keeps an open Studio on the newest version. The home-screen app on the iPhone resumes the page it already had, so a
// new deploy did not show until the app was closed by hand (2026-12-19: Research and Visuals looked empty a day after
// they shipped). When the page comes back to the front, and every five minutes, it asks for /version.json; on a
// different build it reloads, unless the creator is in the middle of typing, recording or a dialog, and then it waits.
(() => {
  const mine = window.STUDIO_BUILD;
  if (!mine) return;
  const busy = () => {
    const a = document.activeElement;
    const typing = a && (a.tagName === "TEXTAREA" || a.tagName === "SELECT" || a.isContentEditable
      || (a.tagName === "INPUT" && !["button", "checkbox", "radio", "submit"].includes(a.type)));
    const playing = [...document.querySelectorAll("video, audio")].some((m) => !m.paused);
    return !!typing || playing || !!document.querySelector("dialog[open], [data-recording]");
  };
  let checking = false;
  const check = async () => {
    if (checking || document.visibilityState !== "visible") return;
    checking = true;
    try {
      const r = await fetch("/version.json", { cache: "no-store", credentials: "same-origin" });
      const now = r.ok ? (await r.json()).build : null;
      if (now && now !== mine && sessionStorage.getItem("studio-fresh") !== now && !busy()) {
        sessionStorage.setItem("studio-fresh", now); // one try per build, so a stuck cache cannot loop
        location.reload();
      }
    } catch { /* offline: the next check tries again */ }
    checking = false;
  };
  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", check);
  window.addEventListener("focus", check);
  setInterval(check, 5 * 60 * 1000);
})();
