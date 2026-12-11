/** The panel's own styles. They live in its shadow root, so the portal's styles and these never meet. */
export const STYLES = `
:host { all: initial; }
* { box-sizing: border-box; }
.root {
  --bg: #ffffff; --bg2: #f4f5f7; --fg: #1b1f24; --muted: #667085; --line: #d9dde3; --accent: #2563eb;
  --ok: #15803d; --warn: #b45309; --bad: #b91c1c; --badbg: #fef2f2; --warnbg: #fffbeb;
  font: 12px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg);
}
@media (prefers-color-scheme: dark) {
  .root { --bg: #16181d; --bg2: #1f2229; --fg: #e6e8eb; --muted: #9aa4b2; --line: #333842; --accent: #7aa2ff;
    --ok: #4ade80; --warn: #fbbf24; --bad: #f87171; --badbg: #2a1618; --warnbg: #2a2313; }
}
button, input, select { font: inherit; color: inherit; }
button { cursor: pointer; background: var(--bg); border: 1px solid var(--line); border-radius: 4px; padding: 2px 8px; }
button:hover:not(:disabled) { border-color: var(--accent); }
button:disabled { opacity: .5; cursor: default; }
button:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
input, select { background: var(--bg); border: 1px solid var(--line); border-radius: 4px; padding: 2px 6px; }
.launcher { position: fixed; right: 12px; bottom: 12px; z-index: 2147483000; border-radius: 999px; padding: 5px 12px;
  background: var(--bg); box-shadow: 0 2px 8px rgba(0,0,0,.25); font-weight: 600; }
.count { display: inline-block; min-width: 16px; margin-left: 6px; padding: 0 5px; border-radius: 999px; background: var(--bad); color: #fff; font-size: 11px; text-align: center; }
.panel { position: fixed; z-index: 2147483000; background: var(--bg); display: flex; flex-direction: column; box-shadow: 0 0 16px rgba(0,0,0,.3); }
.panel[data-position="bottom"] { left: 0; right: 0; bottom: 0; height: min(45vh, 420px); min-height: 120px; max-height: calc(100vh - 40px); border-top: 1px solid var(--line); }
.panel[data-position="right"] { top: 0; right: 0; bottom: 0; width: min(480px, 90vw); min-width: 120px; max-width: calc(100vw - 40px); border-left: 1px solid var(--line); }
.panel[data-resizing] { user-select: none; }
.resizer { position: absolute; z-index: 1; touch-action: none; }
.panel[data-position="bottom"] > .resizer { left: 0; right: 0; top: -3px; height: 7px; cursor: ns-resize; }
.panel[data-position="right"] > .resizer { top: 0; bottom: 0; left: -3px; width: 7px; cursor: ew-resize; }
.resizer:hover, .resizer:focus-visible, .panel[data-resizing] > .resizer { background: var(--accent); opacity: .5; outline: none; }
button.icon { display: inline-flex; align-items: center; justify-content: center; padding: 3px; border-color: transparent; background: none; color: var(--muted); }
button.icon:hover:not(:disabled) { color: var(--fg); border-color: var(--line); }
button.icon[aria-pressed="true"] { color: var(--accent); }
button.icon svg { display: block; }
.panel[hidden], .launcher[hidden] { display: none; }
header { display: flex; align-items: center; gap: 4px; padding: 4px 8px; background: var(--bg2); border-bottom: 1px solid var(--line); flex: none; }
.brand { font-weight: 700; margin-right: 8px; }
[role="tab"] { border: 0; background: none; padding: 4px 8px; border-radius: 4px; }
[role="tab"][aria-selected="true"] { background: var(--bg); box-shadow: inset 0 -2px 0 var(--accent); font-weight: 600; }
.spacer { flex: 1; }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 4px 8px; border-bottom: 1px solid var(--line); flex: none; }
.toolbar:empty { display: none; }
.toolbar input[type="search"] { flex: 1; min-width: 100px; }
.content { flex: 1; overflow: auto; padding: 8px; }
.empty { color: var(--muted); padding: 8px; }
.cards { display: grid; gap: 8px; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
.card { border: 1px solid var(--line); border-radius: 6px; padding: 8px; background: var(--bg); min-width: 0; }
.card h3 { margin: 0 0 4px; font-size: 13px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.id { color: var(--muted); font-weight: 400; font-family: ui-monospace, monospace; }
.badge { font-size: 11px; font-weight: 600; padding: 0 6px; border-radius: 999px; border: 1px solid currentColor; }
.badge[data-status="active"] { color: var(--ok); }
.badge[data-status="loading"] { color: var(--warn); }
.badge[data-status="failed"], .badge[data-kind="bad"] { color: var(--bad); }
.badge[data-status="registered"], .badge[data-status="unloaded"] { color: var(--muted); }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 1px 8px; margin: 4px 0; }
dt { color: var(--muted); }
dd { margin: 0; min-width: 0; overflow-wrap: anywhere; font-family: ui-monospace, monospace; }
.actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.actions button { white-space: nowrap; }
.note { margin: 4px 0 0; padding: 2px 6px; border-radius: 4px; }
.note[data-level="warning"] { background: var(--warnbg); color: var(--warn); }
.note[data-level="error"] { background: var(--badbg); color: var(--bad); }
ol.log { list-style: none; margin: 0; padding: 0; font-family: ui-monospace, monospace; }
ol.log > li { border-bottom: 1px solid var(--line); }
ol.log > li[data-level="error"] { background: var(--badbg); }
ol.log > li[data-level="warning"] { background: var(--warnbg); }
.row { display: flex; gap: 8px; width: 100%; text-align: left; border: 0; border-radius: 0; background: none; padding: 2px 4px; font-family: inherit; }
.row .time, .row .took { color: var(--muted); flex: none; }
.row .what { flex: 1; min-width: 0; overflow-wrap: anywhere; }
pre { margin: 0; padding: 6px 8px; background: var(--bg2); overflow: auto; max-height: 260px; font: 11px/1.4 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
details { margin-left: 12px; }
details.top { margin-left: 0; margin-bottom: 8px; }
summary { cursor: pointer; font-family: ui-monospace, monospace; }
summary .type { color: var(--accent); }
.leaf { margin-left: 12px; padding-left: 14px; font-family: ui-monospace, monospace; }
.leaf .type { color: var(--accent); }
h4 { margin: 8px 0 4px; font-size: 12px; }
h4:first-child { margin-top: 0; }
.chips { display: flex; flex-wrap: wrap; gap: 4px; }
.badge[data-kind="profile"] { color: var(--accent); }
.profiles { width: 100%; border-collapse: collapse; border: 1px solid var(--line); background: var(--bg); }
.profiles th, .profiles td { padding: 5px 8px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); }
.profiles thead th { position: sticky; top: 0; background: var(--bg2); color: var(--muted); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; white-space: nowrap; }
.profiles tbody + tbody tr:first-child > * { border-top: 2px solid var(--line); }
.profiles .extension { width: 1%; white-space: nowrap; font-weight: 400; border-right: 1px solid var(--line); background: var(--bg); }
.profiles .extension .id { display: block; margin: 0; }
.profiles .pick { width: 1%; padding-right: 0; }
.profiles .pick input { margin: 2px 0 0; }
.profiles .name, .profiles .version { width: 1%; white-space: nowrap; }
.profiles .state { width: 34%; }
.profiles .state > * { margin-right: 6px; }
.profiles .state .note { margin: 4px 0 0; white-space: normal; }
.profiles .follows { color: var(--muted); }
.profiles .name label { cursor: pointer; }
.profiles .version, .profiles .source { font-family: ui-monospace, monospace; }
.profiles .source { color: var(--muted); overflow-wrap: anywhere; }
.option { cursor: pointer; }
.option:hover > td { background: var(--bg2); }
.option[data-active] > td { background: var(--bg2); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.hint { color: var(--muted); }
.chip { border: 1px solid var(--line); border-radius: 4px; padding: 0 5px; font-family: ui-monospace, monospace; }
`;
