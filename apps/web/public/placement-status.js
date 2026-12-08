// The grading queue and placement result, shown at the top of the progress page.
// While answers are still being graded it polls every 5 seconds, and each time more
// have landed it asks the page to reload its data (the "dimelo:refresh" event).
// Kept in its own file so the progress page itself only needs a mount point.
const host = document.getElementById("placement");
const css = `
  #placement { display: grid; gap: 10px; }
  #placement .q { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  #placement .spin { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--m2); border-top-color: var(--m5); animation: pq 0.9s linear infinite; }
  @keyframes pq { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { #placement .spin { animation: none; } }
  #placement .lv { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 6px; }
  #placement .lv div { display: grid; gap: 3px; font: 600 12px var(--font); color: var(--muted); }
  #placement .lv span { height: 8px; border-radius: 4px; background: var(--m0); overflow: hidden; }
  #placement .lv span i { display: block; height: 100%; background: var(--m4); }
  #placement .lv .pass { color: var(--ink); }
`;

const POLL_MS = 5000;
const LEVELS = ["A1", "A2", "B1", "B2", "C1"];
let lastGraded = -1;
let timer;

async function tick() {
  const r = await fetch("/api/placement/result").catch(() => null);
  if (!r?.ok) return; // signed out or offline: the page's own banner covers it
  const res = await r.json();
  const { pending, graded, failed } = res.counts;
  const total = pending + graded + failed;
  if (total === 0) { host.hidden = true; return; }

  if (graded !== lastGraded) {
    if (lastGraded !== -1) window.dispatchEvent(new Event("dimelo:refresh"));
    lastGraded = graded;
  }
  render(res, { pending, graded, failed, total });
  clearTimeout(timer);
  if (pending > 0) timer = setTimeout(tick, POLL_MS);
}

function render(res, { pending, graded, failed, total }) {
  const fresh = new URLSearchParams(location.search).has("placement");
  host.hidden = false;
  host.className = "panel";
  const bars = res.byLevel.length
    ? `<div class="lv">${LEVELS.map((l) => {
        const row = res.byLevel.find((b) => b.level === l);
        const share = row ? Math.round(row.share * 100) : 0;
        return `<div class="${row && row.share >= 0.7 ? "pass" : ""}" title="${row ? `${row.correct} of ${row.total} right` : "not tested"}">${l}<span><i style="width:${share}%"></i></span></div>`;
      }).join("")}</div>`
    : "";

  if (pending > 0) {
    host.innerHTML = `
      <div class="eyebrow">Grading your answers</div>
      <div class="q"><span class="spin" aria-hidden="true"></span><b>${graded} of ${total} graded</b><span class="note">· checking again every 5 seconds</span></div>
      <p class="note">Each answer is its own workflow run: transcribe, grade, then write facts to your ledger. They run in parallel, so they finish in any order, and this page fills in as they land.</p>
      ${bars}`;
    return;
  }
  const lvl = res.level;
  host.innerHTML = `
    <div class="eyebrow">${fresh ? "Your placement" : "Placement"}</div>
    <div class="head"><div><span class="big">${lvl ?? "—"}</span><span class="badge${lvl ? "" : " muted"}">${lvl ? "estimated level" : "nothing graded"}</span></div></div>
    ${bars}
    <p class="note">A level counts when at least 70% of the words and grammar points in its steps were right.${failed ? ` <b>${failed} answer${failed === 1 ? "" : "s"} couldn't be graded</b> (your recordings are saved). <button type="button" class="again">Grade ${failed === 1 ? "it" : "them"} again</button>` : ""} Everything you said is now facts in your ledger, and the maps below are folded from those facts. Practice picks up from here.</p>`;
}

host.addEventListener("click", async (e) => {
  const btn = e.target.closest("button.again");
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = "Starting…";
  await fetch("/api/attempts/regrade", { method: "POST" }).catch(() => null);
  tick();
});

const style = document.createElement("style");
style.textContent = css;
document.head.append(style);
if (!new URLSearchParams(location.search).has("demo")) tick();
