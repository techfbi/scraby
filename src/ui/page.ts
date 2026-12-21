/**
 * The web interface: one self-contained HTML page with no external files, so
 * it works offline and under a strict Content-Security-Policy. The script and
 * styles carry a per-response nonce.
 *
 * The page source is a raw template. Placeholders (__NONCE__, __TOKEN__,
 * __VERSION__) are filled in by uiPage(). The client script must not use
 * backticks or dollar-brace sequences, because it lives inside a template literal.
 */

const TEMPLATE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>scraby</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%233b5bdb'/%3E%3Cpath d='M9 11h14M9 16h10M9 21h12' stroke='white' stroke-width='2.5' stroke-linecap='round'/%3E%3C/svg%3E">
<style nonce="__NONCE__">
:root {
  color-scheme: light;
  --bg: #f6f6f3;
  --surface: #ffffff;
  --surface-2: #f0f0ec;
  --border: #e2e2dc;
  --text: #1c1c1e;
  --muted: #66666c;
  --faint: #8e8e94;
  --accent: #3b5bdb;
  --accent-soft: #e8edff;
  --accent-text: #ffffff;
  --code-bg: #f3f3ef;
  --danger: #c92a2a;
  --danger-soft: #fff0f0;
  --warn: #a35d00;
  --warn-soft: #fff6e5;
  --ok: #2b8a3e;
  --ai: #8b3fb8;
  --shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 4px 16px rgba(0, 0, 0, 0.04);
  --radius: 10px;
  --sans: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --serif: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif;
  --mono: ui-monospace, "Cascadia Code", "SF Mono", Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --bg: #111113;
    --surface: #19191c;
    --surface-2: #222226;
    --border: #2e2e33;
    --text: #ececf0;
    --muted: #a1a1a9;
    --faint: #75757d;
    --accent: #8fa4ff;
    --accent-soft: #22284a;
    --accent-text: #0d1030;
    --code-bg: #202024;
    --danger: #ff8787;
    --danger-soft: #3a1d1f;
    --warn: #ffc078;
    --warn-soft: #3a2c16;
    --ok: #69db7c;
    --ai: #d29cf0;
    --shadow: none;
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font: 15px/1.5 var(--sans);
}
button, input, select { font: inherit; color: inherit; }
a { color: var(--accent); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

/* Top bar */
.topbar {
  position: sticky; top: 0; z-index: 10;
  display: flex; align-items: center; gap: 20px;
  padding: 12px 24px;
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--border);
}
.brand { display: flex; align-items: baseline; gap: 8px; font-weight: 650; font-size: 17px; letter-spacing: -0.01em; white-space: nowrap; }
.brand .logo { width: 22px; height: 22px; align-self: center; border-radius: 6px; background: var(--accent); position: relative; }
.brand .logo::after { content: ""; position: absolute; left: 5px; right: 5px; top: 7px; height: 8px; border-top: 2px solid var(--accent-text); border-bottom: 2px solid var(--accent-text); }
.brand .ver { font-size: 12px; font-weight: 500; color: var(--faint); }
.crawl-form { flex: 1; display: flex; gap: 8px; max-width: 920px; }
.url-field { flex: 1; display: flex; }
.url-field input {
  flex: 1; min-width: 0;
  padding: 10px 14px;
  border: 1px solid var(--border); border-radius: var(--radius);
  background: var(--surface);
  box-shadow: var(--shadow);
  outline: none;
}
.url-field input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }

.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  padding: 9px 14px;
  border: 1px solid var(--border); border-radius: var(--radius);
  background: var(--surface); color: var(--text);
  cursor: pointer; white-space: nowrap; text-decoration: none;
  transition: background 0.12s, border-color 0.12s;
}
.btn:hover { background: var(--surface-2); }
.btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.btn:disabled { opacity: 0.5; cursor: default; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); font-weight: 600; padding-inline: 20px; }
.btn.primary:hover { filter: brightness(1.06); }
.btn.ghost { background: transparent; }
.btn.small { padding: 5px 10px; font-size: 13px; border-radius: 8px; }
.btn.danger { color: var(--danger); }

/* Options */
.options {
  display: flex; flex-wrap: wrap; gap: 14px 28px; align-items: flex-end;
  padding: 14px 24px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.options label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; font-weight: 600; }
.options small { font-weight: 400; color: var(--faint); }
.options select, .options input[type=number] {
  padding: 6px 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); min-width: 120px;
}
.options label.check { flex-direction: row; align-items: center; gap: 8px; font-weight: 500; padding-bottom: 6px; }

/* Progress */
.progress { padding: 10px 24px 0; }
.bar { height: 4px; border-radius: 4px; background: var(--surface-2); overflow: hidden; }
.bar span { display: block; height: 100%; width: 0; background: var(--accent); transition: width 0.3s ease; }
.progress.running .bar span { background: linear-gradient(90deg, var(--accent), color-mix(in srgb, var(--accent) 55%, white), var(--accent)); background-size: 200% 100%; animation: shimmer 1.4s linear infinite; }
@keyframes shimmer { from { background-position: 200% 0; } to { background-position: 0 0; } }
@media (prefers-reduced-motion: reduce) { .progress.running .bar span { animation: none; } }
.status { margin: 6px 0 0; font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }

.banner {
  margin: 12px 24px 0; padding: 10px 14px;
  border-radius: var(--radius);
  background: var(--danger-soft); color: var(--danger);
  font-size: 14px;
}

/* Layout */
.layout { display: grid; grid-template-columns: 320px minmax(0, 1fr); gap: 24px; padding: 20px 24px 64px; max-width: 1400px; margin: 0 auto; }
.layout.no-sidebar { grid-template-columns: minmax(0, 1fr); }

/* Sidebar */
.sidebar {
  position: sticky; top: 76px; align-self: start;
  max-height: calc(100vh - 96px);
  display: flex; flex-direction: column;
  background: var(--surface);
  border: 1px solid var(--border); border-radius: 14px;
  box-shadow: var(--shadow);
  overflow: hidden;
}
.side-head { padding: 12px 12px 8px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 8px; }
.side-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; font-weight: 650; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
.side-title .count { color: var(--faint); font-weight: 500; }
.exports { display: flex; gap: 4px; }
.side-head input {
  width: 100%; padding: 7px 10px;
  border: 1px solid var(--border); border-radius: 8px; background: var(--bg); outline: none;
}
.side-head input:focus { border-color: var(--accent); }
.page-list { list-style: none; margin: 0; padding: 6px; overflow-y: auto; flex: 1; }
.page-item {
  display: grid; grid-template-columns: 1fr auto; gap: 1px 8px;
  width: 100%; text-align: left;
  padding: 8px 10px; border: 0; border-radius: 8px;
  background: transparent; cursor: pointer;
}
.page-item:hover { background: var(--surface-2); }
.page-item[aria-current="true"] { background: var(--accent-soft); }
.page-item[aria-current="true"] .pi-title { color: var(--accent); }
.pi-title { font-weight: 560; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pi-depth { grid-row: span 2; align-self: center; font-size: 11px; color: var(--faint); font-variant-numeric: tabular-nums; }
.pi-path { font-size: 12px; color: var(--faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); }
.page-item.fresh { animation: fresh 0.9s ease-out; }
@keyframes fresh { from { background: var(--accent-soft); } to { background: transparent; } }

.skipped { border-top: 1px solid var(--border); font-size: 13px; }
.skipped summary { padding: 10px 14px; cursor: pointer; color: var(--muted); font-weight: 600; }
.skipped ul { list-style: none; margin: 0; padding: 0 10px 10px; max-height: 260px; overflow-y: auto; }
.skipped li { padding: 8px 6px; border-top: 1px solid var(--border); display: grid; gap: 3px; }
.issue-url { font-family: var(--mono); font-size: 12px; overflow-wrap: anywhere; }
.issue-hint { color: var(--muted); font-size: 12.5px; }
.tag { justify-self: start; font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 99px; background: var(--surface-2); color: var(--muted); }
.tag.fetch, .tag.error, .tag.extract, .tag.render { background: var(--danger-soft); color: var(--danger); }
.tag.robots, .tag.noindex { background: var(--warn-soft); color: var(--warn); }

/* Reader */
.reader { min-width: 0; }
.panel {
  background: var(--surface);
  border: 1px solid var(--border); border-radius: 14px;
  box-shadow: var(--shadow);
}
.empty { padding: 56px 40px; text-align: center; }
.empty h2 { margin: 0 0 8px; font-size: 26px; letter-spacing: -0.02em; }
.empty p { margin: 0 auto; max-width: 520px; color: var(--muted); }
.steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; max-width: 720px; margin: 32px auto 0; text-align: left; }
.step { padding: 16px; border-radius: 12px; background: var(--surface-2); }
.step b { display: block; margin-bottom: 4px; }
.step span { color: var(--muted); font-size: 13.5px; }
.step i { font-style: normal; display: inline-grid; place-items: center; width: 22px; height: 22px; margin-bottom: 8px; border-radius: 50%; background: var(--accent); color: var(--accent-text); font-size: 12px; font-weight: 700; }
.spinner { width: 28px; height: 28px; margin: 0 auto 16px; border-radius: 50%; border: 3px solid var(--surface-2); border-top-color: var(--accent); animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.nothing { text-align: left; max-width: 640px; margin: 0 auto; }
.nothing p { margin: 0; max-width: none; }
.nothing ul { padding-left: 0; list-style: none; margin: 16px 0; }
.nothing li { padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; margin-bottom: 8px; display: grid; gap: 4px; }
.nothing .btn { margin-top: 4px; justify-self: start; }

.doc { padding: 0; overflow: hidden; }
.doc-head { padding: 24px 40px 0; border-bottom: 1px solid var(--border); }
.crumb { margin: 0 0 6px; font-family: var(--mono); font-size: 12.5px; color: var(--faint); overflow-wrap: anywhere; }
.crumb b { color: var(--muted); font-weight: 600; }
.doc-title { margin: 0 0 6px; font: 650 28px/1.25 var(--sans); letter-spacing: -0.02em; }
.lede { margin: 0 0 10px; color: var(--muted); font-size: 15.5px; max-width: 70ch; }
.meta-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin: 10px 0 14px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { font-size: 12px; padding: 3px 9px; border-radius: 99px; background: var(--surface-2); color: var(--muted); font-variant-numeric: tabular-nums; }
.chip.accent { background: var(--accent-soft); color: var(--accent); }
.doc-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.tabs { display: flex; gap: 2px; margin-bottom: -1px; }
.tab {
  padding: 9px 14px; border: 0; border-bottom: 2px solid transparent; background: none;
  color: var(--muted); font-weight: 560; cursor: pointer;
}
.tab:hover { color: var(--text); }
.tab[aria-selected="true"] { color: var(--accent); border-bottom-color: var(--accent); }
.tab .n { font-size: 11px; padding: 0 6px; margin-left: 4px; border-radius: 99px; background: var(--surface-2); color: var(--faint); }
.tab-body { padding: 32px 40px 40px; }

/* Article typography */
.prose { max-width: 72ch; margin: 0 auto; font: 17.5px/1.72 var(--serif); overflow-wrap: break-word; }
.prose > :first-child { margin-top: 0; }
.prose h1, .prose h2, .prose h3, .prose h4, .prose h5, .prose h6 { font-family: var(--sans); line-height: 1.3; letter-spacing: -0.015em; margin: 1.8em 0 0.6em; }
.prose h1 { font-size: 1.9em; margin-top: 0.4em; }
.prose h2 { font-size: 1.45em; padding-bottom: 0.25em; border-bottom: 1px solid var(--border); }
.prose h3 { font-size: 1.2em; }
.prose h4, .prose h5, .prose h6 { font-size: 1em; }
.prose p { margin: 0 0 1.1em; }
.prose a { text-decoration-thickness: 1px; text-underline-offset: 2px; }
.prose a.internal { text-decoration-style: dotted; }
.prose ul, .prose ol { padding-left: 1.5em; margin: 0 0 1.1em; }
.prose li { margin: 0.3em 0; }
.prose li > p { margin: 0.3em 0; }
.prose blockquote { margin: 1.4em 0; padding: 0.2em 1.2em; border-left: 3px solid var(--accent); color: var(--muted); background: var(--surface-2); border-radius: 0 8px 8px 0; }
.prose code { font-family: var(--mono); font-size: 0.84em; padding: 0.12em 0.4em; border-radius: 5px; background: var(--code-bg); }
.prose pre { font-size: 14px; line-height: 1.55; padding: 16px 18px; border-radius: 10px; background: var(--code-bg); border: 1px solid var(--border); overflow-x: auto; }
.prose pre code { padding: 0; background: none; font-size: 1em; }
.prose img { max-width: 100%; height: auto; border-radius: 8px; display: block; margin: 1.4em auto; }
.prose li img { margin: 0.2em 0 0.4em; max-width: min(100%, 320px); }
.prose hr { border: 0; border-top: 1px solid var(--border); margin: 2.2em 0; }
.prose table { width: 100%; border-collapse: collapse; font: 14px/1.5 var(--sans); margin: 1.4em 0; display: block; overflow-x: auto; }
.prose th, .prose td { border: 1px solid var(--border); padding: 7px 10px; text-align: left; vertical-align: top; }
.prose th { background: var(--surface-2); font-weight: 600; }
.prose strong { font-weight: 650; }

.raw { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 13.5px/1.6 var(--mono); color: var(--text); }
.chunks { display: grid; gap: 12px; }
.chunk { border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
.chunk-head { display: flex; gap: 10px; align-items: baseline; justify-content: space-between; padding: 8px 14px; background: var(--surface-2); font-size: 12.5px; }
.chunk-trail { color: var(--muted); overflow-wrap: anywhere; }
.chunk-trail b { color: var(--text); }
.chunk-size { color: var(--faint); white-space: nowrap; font-variant-numeric: tabular-nums; }
.chunk-text { margin: 0; padding: 12px 14px; white-space: pre-wrap; overflow-wrap: anywhere; font: 13.5px/1.6 var(--mono); }
.chunks-note { margin: 0 0 4px; color: var(--muted); font-size: 14px; }

.doc-nav { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 16px 40px; border-top: 1px solid var(--border); }
.doc-nav .hint { font-size: 12px; color: var(--faint); }
kbd { font: 11px var(--mono); padding: 1px 5px; border: 1px solid var(--border); border-bottom-width: 2px; border-radius: 4px; background: var(--surface-2); }

.toast {
  position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%);
  padding: 9px 16px; border-radius: 99px;
  background: var(--text); color: var(--bg); font-size: 13.5px; font-weight: 500;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.2);
}

/* Extraction options */
.options .extract { flex-basis: 100%; display: grid; gap: 12px; padding-top: 14px; border-top: 1px dashed var(--border); }
.options .extract > label.check { padding-bottom: 0; font-weight: 600; }
.options .extract small { font-weight: 400; }
.extract-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px 28px; }
.extract-side { display: grid; gap: 12px; align-content: start; }
.options textarea {
  font: 13.5px/1.55 var(--mono); padding: 8px 10px; min-height: 140px; resize: vertical;
  border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text);
}
.options input[type=text] { padding: 6px 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); }
.options select { max-width: 100%; }
.key-note { font-size: 12.5px; line-height: 1.45; }
.key-note code { font: 11.5px var(--mono); background: var(--surface-2); padding: 1px 5px; border-radius: 4px; color: var(--text); }
.key-help { font-size: 12.5px; margin-top: -4px; }
.key-help summary { cursor: pointer; color: var(--accent); font-weight: 500; width: max-content; }
.key-help ul { margin: 6px 0 4px; padding-left: 18px; display: grid; gap: 4px; }
.key-help .ok { color: var(--ok); font-weight: 600; }
.dates { display: grid; gap: 10px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg); }
.dates-title { font-size: 12px; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted); }
.options .dates label.check { padding-bottom: 0; }
.range { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 13px; color: var(--muted); }
.range input[type=date] { padding: 5px 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); }
.page-item.out { opacity: 0.55; }
.page-item.out .pi-depth { color: var(--danger); }

/* Pages / Table switch */
.viewbar { display: flex; gap: 6px; padding: 14px 24px 0; max-width: 1400px; margin: 0 auto; }
.seg {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 6px 16px; border: 1px solid var(--border); border-radius: 99px;
  background: var(--surface); color: var(--muted); font-weight: 600; cursor: pointer;
}
.seg:hover { color: var(--text); }
.seg[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
.seg .n { font-size: 11.5px; font-weight: 600; padding: 0 7px; border-radius: 99px; background: color-mix(in srgb, currentColor 16%, transparent); }

/* Results table */
.table-view { grid-column: 1 / -1; overflow: hidden; }
.table-tools { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 1px solid var(--border); }
.table-stats { font-size: 14px; font-weight: 600; }
.legend { display: flex; gap: 14px; margin-top: 3px; font-size: 12px; color: var(--muted); }
.table-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.table-actions label { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; color: var(--muted); margin-right: 6px; }
.table-wrap { overflow: auto; max-height: calc(100vh - 220px); }
table.results { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 14px; }
.results th {
  position: sticky; top: 0; z-index: 1;
  padding: 10px 14px; text-align: left; white-space: nowrap;
  background: var(--surface-2); border-bottom: 1px solid var(--border);
  font-size: 12px; font-weight: 650; letter-spacing: 0.03em; text-transform: uppercase; color: var(--muted);
}
.results th button { all: unset; cursor: pointer; }
.results th button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.results th[aria-sort="ascending"] button::after { content: " ▲"; font-size: 9px; }
.results th[aria-sort="descending"] button::after { content: " ▼"; font-size: 9px; }
.results td { padding: 12px 14px; border-bottom: 1px solid var(--border); vertical-align: top; }
.results tbody tr { cursor: pointer; }
.results tbody tr:hover td { background: var(--surface-2); }
.results tr.skipped td { color: var(--faint); font-size: 13px; }
.cell { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; min-width: 10ch; max-width: 52ch; }
.cell.strong { font-weight: 600; min-width: 22ch; }
.cell.date { white-space: nowrap; display: block; }
.missing { color: var(--faint); }
.src { display: inline-block; width: 7px; height: 7px; margin-left: 6px; border-radius: 50%; vertical-align: 1px; }
.src.free { background: var(--ok); }
.src.ai { background: var(--ai); }
.due { display: inline-block; margin-left: 6px; padding: 0 7px; border-radius: 99px; font-size: 11.5px; font-weight: 600; white-space: nowrap; }
.due.closed { background: var(--danger-soft); color: var(--danger); }
.due.soon { background: var(--warn-soft); color: var(--warn); }
.due.open { background: var(--surface-2); color: var(--muted); }
.err-tag { display: inline-block; margin-top: 4px; font-size: 11.5px; font-weight: 600; color: var(--danger); }
.table-empty { margin: 0; padding: 28px 18px; text-align: center; color: var(--muted); }

/* Details card in the reader */
.fields-card { margin: 4px 0 18px; padding: 14px 18px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg); }
.fields-card h3 { margin: 0 0 10px; font-size: 12px; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted); }
.fields-card dl { margin: 0; display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 18px; font-size: 14.5px; }
.fields-card dt { color: var(--muted); font-weight: 560; }
.fields-card dd { margin: 0; overflow-wrap: anywhere; }
.fields-note { margin: 0; font-size: 13.5px; color: var(--muted); }

@media (max-width: 900px) {
  .extract-grid { grid-template-columns: minmax(0, 1fr); }
  .viewbar { padding-inline: 16px; }
  .fields-card dl { grid-template-columns: minmax(0, 1fr); gap: 2px; }
  .fields-card dd { margin-bottom: 8px; }
}

@media (max-width: 900px) {
  .topbar { flex-wrap: wrap; gap: 10px; padding: 10px 16px; }
  .crawl-form { flex-basis: 100%; }
  .options, .progress { padding-inline: 16px; }
  .banner { margin-inline: 16px; }
  .layout { grid-template-columns: minmax(0, 1fr); padding: 16px 16px 48px; gap: 16px; }
  .sidebar { position: static; max-height: 46vh; }
  .doc-head { padding: 18px 18px 0; }
  .tab-body { padding: 22px 18px 28px; }
  .doc-nav { padding: 12px 18px; }
  .doc-nav .hint { display: none; }
  .empty { padding: 36px 20px; }
  .steps { grid-template-columns: minmax(0, 1fr); }
  .prose { font-size: 16.5px; }
  .doc-title { font-size: 23px; }
}
@media (max-width: 520px) {
  #toggle-options { padding-inline: 10px; }
  .btn.primary { padding-inline: 14px; }
}
</style>
</head>
<body>
<header class="topbar">
  <div class="brand"><span class="logo" aria-hidden="true"></span><span>scraby</span><span class="ver">v__VERSION__</span></div>
  <form id="crawl-form" class="crawl-form" autocomplete="off" novalidate>
    <label class="url-field"><span class="sr-only">Website address</span>
      <input id="url" type="text" inputmode="url" placeholder="Paste a link, for example https://docs.example.com" spellcheck="false" autofocus>
    </label>
    <button id="go" class="btn primary" type="submit">Crawl</button>
    <button id="stop" class="btn danger" type="button" hidden>Stop</button>
    <button id="toggle-options" class="btn ghost" type="button" aria-expanded="false" aria-controls="options">Options</button>
  </form>
</header>

<div id="options" class="options" hidden>
  <label>Depth
    <select id="depth">
      <option value="0">0 · only this page</option>
      <option value="1">1 · plus pages it links to</option>
      <option value="2" selected>2 · two clicks away</option>
      <option value="3">3 · three clicks away</option>
      <option value="4">4</option>
      <option value="5">5</option>
    </select>
    <small>How many clicks away from the start page</small>
  </label>
  <label>Max pages
    <input id="max-pages" type="number" min="1" max="500" value="50">
    <small>Stops after this many pages (up to 500)</small>
  </label>
  <label>JavaScript
    <select id="render">
      <option value="never">Off (fastest)</option>
      <option value="auto">Only for pages that look empty</option>
      <option value="always">Always</option>
    </select>
    <small>Needs Playwright installed</small>
  </label>
  <label class="check"><input id="subdomains" type="checkbox"> Include subdomains (www., blog., docs.)</label>

  <div class="extract">
    <label class="check"><input id="extract-on" type="checkbox"> Extract details from each page <small>(job title, dates, link… collected into a table)</small></label>
    <div id="extract-box" class="extract-grid" hidden>
      <label>Fields to extract, one per line
        <textarea id="extract-fields" spellcheck="false">Title
Date posted
Description
Link
Closing date</textarea>
        <small>Add a hint after a colon, for example <b>Salary: yearly, in USD</b></small>
      </label>
      <div class="extract-side">
        <label>AI for details the page does not state plainly
          <select id="extract-provider"><option value="">No AI: free page data only</option></select>
          <small id="provider-note" class="key-note"></small>
        </label>
        <details class="key-help">
          <summary>How to add an AI provider</summary>
          <div id="provider-help" class="key-note"></div>
        </details>
        <label>Model
          <select id="extract-model"><option value="">Automatic</option></select>
        </label>
        <label>Extra instructions <small>(optional)</small>
          <input id="extract-instructions" type="text" maxlength="1000" placeholder="For example: amounts in USD, countries as a comma list">
        </label>
        <label class="check"><input id="extract-listings" type="checkbox" checked> Only pages about one opportunity (skip lists, menus, contact pages)</label>
        <div class="dates">
          <span class="dates-title">Dates</span>
          <label class="check"><input id="open-only" type="checkbox" checked> Only open opportunities (closing date not passed)</label>
          <label>Posted
            <select id="posted-range">
              <option value="">Any time</option>
              <option value="7">In the last 7 days</option>
              <option value="30">In the last 30 days</option>
              <option value="90">In the last 3 months</option>
              <option value="365">In the last year</option>
              <option value="custom">Between two dates…</option>
            </select>
          </label>
          <div id="posted-custom" class="range" hidden>
            <input id="posted-from" type="date" aria-label="Posted from"><span>to</span><input id="posted-to" type="date" aria-label="Posted to">
          </div>
          <label class="check"><input id="closing-on" type="checkbox"> Closing between two dates</label>
          <div id="closing-custom" class="range" hidden>
            <input id="closing-from" type="date" aria-label="Closing from"><span>to</span><input id="closing-to" type="date" aria-label="Closing to">
          </div>
          <small>Pages without a date are kept. Pages left out by date never reach the AI, and their links are not followed.</small>
        </div>
      </div>
    </div>
  </div>
</div>

<div id="progress" class="progress" hidden>
  <div class="bar"><span id="bar-fill"></span></div>
  <p id="status" class="status" role="status" aria-live="polite"></p>
</div>
<div id="banner" class="banner" role="alert" hidden></div>

<div id="viewbar" class="viewbar" hidden>
  <button id="view-pages" class="seg" type="button" aria-pressed="true">Pages <span id="view-pages-n" class="n"></span></button>
  <button id="view-table" class="seg" type="button" aria-pressed="false">Table <span id="view-table-n" class="n"></span></button>
</div>

<main id="layout" class="layout no-sidebar">
  <aside id="sidebar" class="sidebar" hidden>
    <div class="side-head">
      <div class="side-title"><span>Pages <span id="page-count" class="count"></span></span>
        <span class="exports">
          <button id="export-md" class="btn small" type="button" title="Download every page as one Markdown file">.md</button>
          <button id="export-jsonl" class="btn small" type="button" title="Download pages and chunks as JSON Lines">.jsonl</button>
        </span>
      </div>
      <input id="filter" type="search" placeholder="Filter by title or address" aria-label="Filter pages">
    </div>
    <ol id="page-list" class="page-list"></ol>
    <details id="skipped" class="skipped" hidden>
      <summary>Skipped <span id="skipped-count"></span></summary>
      <ul id="skipped-list"></ul>
    </details>
  </aside>

  <section class="reader">
    <div id="hero" class="panel empty">
      <h2>Read any website as clean pages</h2>
      <p>Paste a link above. scraby follows the site's links politely, strips menus, ads and cookie banners, and shows you just the content.</p>
      <div class="steps">
        <div class="step"><i>1</i><b>Paste a link</b><span>Any public website. Open Options to go deeper or include subdomains.</span></div>
        <div class="step"><i>2</i><b>Watch it crawl</b><span>Pages appear on the left as they are saved. robots.txt is always respected.</span></div>
        <div class="step"><i>3</i><b>Read or export</b><span>Switch between the reader, raw Markdown and RAG chunks, or download everything.</span></div>
      </div>
    </div>

    <div id="waiting" class="panel empty" hidden>
      <div class="spinner" aria-hidden="true"></div>
      <h2>Crawling…</h2>
      <p id="waiting-text">Reading robots.txt and fetching the first page.</p>
    </div>

    <div id="nothing" class="panel empty" hidden>
      <div class="nothing">
        <h2>Nothing was saved</h2>
        <p id="nothing-text">scraby could not save any page from this link. Here is why:</p>
        <ul id="nothing-list"></ul>
      </div>
    </div>

    <article id="doc" class="panel doc" hidden>
      <header class="doc-head">
        <p id="doc-crumb" class="crumb"></p>
        <h1 id="doc-title" class="doc-title"></h1>
        <p id="doc-desc" class="lede"></p>
        <section id="doc-fields" class="fields-card" hidden>
          <h3>Extracted details</h3>
          <div id="doc-fields-body"></div>
        </section>
        <div class="meta-row">
          <div id="doc-chips" class="chips"></div>
          <div class="doc-actions">
            <a id="doc-open" class="btn small" target="_blank" rel="noopener noreferrer">Open original ↗</a>
            <button id="doc-copy" class="btn small" type="button">Copy Markdown</button>
            <button id="doc-download" class="btn small" type="button">Download .md</button>
          </div>
        </div>
        <nav class="tabs" role="tablist" aria-label="View">
          <button class="tab" role="tab" type="button" data-tab="reader" aria-selected="true">Reader</button>
          <button class="tab" role="tab" type="button" data-tab="markdown" aria-selected="false">Markdown</button>
          <button class="tab" role="tab" type="button" data-tab="chunks" aria-selected="false">Chunks<span id="chunk-count" class="n"></span></button>
        </nav>
      </header>
      <div id="tab-reader" class="tab-body"><div id="prose" class="prose"></div></div>
      <div id="tab-markdown" class="tab-body" hidden><pre class="raw"><code id="raw"></code></pre></div>
      <div id="tab-chunks" class="tab-body" hidden>
        <p class="chunks-note">How this page is split for search and AI tools. Each chunk keeps the headings above it.</p>
        <div id="chunks" class="chunks"></div>
      </div>
      <footer class="doc-nav">
        <button id="prev" class="btn small" type="button">← Previous</button>
        <span class="hint"><kbd>j</kbd> <kbd>k</kbd> move between pages</span>
        <button id="next" class="btn small" type="button">Next →</button>
      </footer>
    </article>
  </section>

  <section id="table-view" class="panel table-view" hidden>
    <div class="table-tools">
      <div>
        <div id="table-stats" class="table-stats"></div>
        <div class="legend"><span><i class="src free"></i> from the page itself (free)</span><span><i class="src ai"></i> read by AI</span></div>
      </div>
      <div class="table-actions">
        <label><input id="show-skipped" type="checkbox"> Show skipped pages</label>
        <button id="export-csv" class="btn small" type="button">Download CSV</button>
        <button id="export-json" class="btn small" type="button">Download JSON</button>
      </div>
    </div>
    <div class="table-wrap">
      <table class="results">
        <thead><tr id="table-head"></tr></thead>
        <tbody id="table-body"></tbody>
      </table>
    </div>
    <p id="table-empty" class="table-empty">Details appear here as each page is read.</p>
  </section>
</main>

<script nonce="__NONCE__">
(function () {
  "use strict";
  var TOKEN = "__TOKEN__";
  var LIMIT = 500;

  var byId = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  };
  var fmt = function (n) { return Number(n || 0).toLocaleString(); };
  var plural = function (n, one, many) { return fmt(n) + " " + (n === 1 ? one : many); };
  var clock = function (ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  };
  var pathOf = function (href) {
    try { var u = new URL(href); return (u.pathname + u.search) || "/"; } catch (e) { return href; }
  };
  var hostOf = function (href) {
    try { return new URL(href).host; } catch (e) { return ""; }
  };
  var slug = function (href) {
    var s = (hostOf(href) + pathOf(href)).replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return (s || "page").slice(0, 80);
  };

  var state = {
    pages: [],
    byUrl: new Map(),
    issues: [],
    selected: -1,
    tab: "reader",
    controller: null,
    maxPages: 50,
    startedAt: 0,
    timer: 0,
    running: false,
    done: null,
    extract: null,
    results: new Map(),
    providers: [],
    view: "pages",
    sort: { key: null, dir: 1 },
    showSkipped: false,
    tableQueued: false
  };

  /* ---------- Status and layout ---------- */

  var show = function (id) {
    ["hero", "waiting", "nothing", "doc"].forEach(function (name) { byId(name).hidden = name !== id; });
  };

  var banner = function (message) {
    var b = byId("banner");
    b.textContent = message || "";
    b.hidden = !message;
  };

  var toastTimer = 0;
  var toast = function (message) {
    var t = document.querySelector(".toast");
    if (!t) { t = el("div", "toast"); t.setAttribute("role", "status"); document.body.appendChild(t); }
    t.textContent = message;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 1600);
  };

  var updateStatus = function () {
    var saved = state.pages.length;
    var skipped = state.issues.length;
    var parts = [];
    if (state.running) {
      parts.push("Crawling · " + plural(saved, "page", "pages") + " saved of up to " + fmt(state.maxPages));
    } else if (state.done) {
      var d = state.done;
      var head = d.stoppedBecause === "aborted" ? "Stopped" : "Done";
      parts.push(head + " · " + plural(saved, "page", "pages") + " in " + clock(d.durationMs || Date.now() - state.startedAt));
      if (d.stoppedBecause === "maxPages") parts.push("reached the page limit, raise Max pages in Options for more");
    }
    if (skipped) parts.push(plural(skipped, "skipped", "skipped"));
    if (state.extract) {
      var read = state.results.size;
      var waiting = Math.max(0, saved - read);
      parts.push("details read for " + fmt(read) + (waiting ? ", " + fmt(waiting) + " waiting" : ""));
    }
    if (state.running) parts.push(clock(Date.now() - state.startedAt));
    byId("status").textContent = parts.join(" · ");
    var pct = state.running ? Math.min(100, (saved / state.maxPages) * 100) : 100;
    byId("bar-fill").style.width = Math.max(state.running ? 3 : 0, pct) + "%";
    byId("progress").classList.toggle("running", state.running);
  };

  var setRunning = function (running) {
    state.running = running;
    byId("go").hidden = running;
    byId("stop").hidden = !running;
    byId("url").readOnly = running;
    ["depth", "max-pages", "render", "subdomains", "extract-on", "extract-fields", "extract-provider", "extract-model", "extract-instructions", "extract-listings", "open-only", "posted-range", "posted-from", "posted-to", "closing-on", "closing-from", "closing-to"].forEach(function (id) { byId(id).disabled = running; });
    clearInterval(state.timer);
    if (running) state.timer = setInterval(updateStatus, 1000);
    updateStatus();
  };

  /* ---------- Hints for skipped pages ---------- */

  var LABELS = { robots: "robots.txt", noindex: "noindex", fetch: "fetch failed", render: "render failed", duplicate: "duplicate", extract: "unreadable", error: "error" };

  var redirectTarget = function (issue) {
    var m = /Redirect to (\S+) is outside the crawl/.exec(issue.message || "");
    return m ? m[1] : null;
  };

  var hintFor = function (issue) {
    var msg = issue.message || "";
    var target = redirectTarget(issue);
    if (target) return "Redirects to " + target + ", which is outside the crawl. Crawl that address instead, or turn on Include subdomains in Options.";
    if (issue.reason === "robots") {
      // A robots.txt that could not be read is not the site saying no
      if (/^robots\.txt (unavailable|is too large)/i.test(msg)) {
        return "scraby could not read this site's robots.txt (" + msg.replace(/^robots\.txt\s*/i, "") + "), so it stays off the site to be safe. This is often a passing network problem: try again in a moment.";
      }
      if (/^Blocked/i.test(msg)) return "Points to a private or local network address, which is blocked for safety.";
      return "The site's robots.txt asks crawlers to skip this page.";
    }
    if (issue.reason === "noindex") return "The page asks not to be indexed. This is normal for login and sign up pages.";
    if (issue.reason === "duplicate") return "Redirects to a page that is already in the list.";
    if (issue.reason === "render") return "Opening the page in a browser failed: " + msg;
    switch (issue.code) {
      case "TIMEOUT": return "The server took too long to answer.";
      case "UNSUPPORTED_TYPE": return "Not a web page (for example a PDF, image or download).";
      case "TOO_LARGE": return "The page is bigger than the size limit.";
      case "BLOCKED_ADDRESS": return "Points to a private or local network address, which is blocked for safety.";
      case "RATE_LIMITED": return "The site asked us to wait too long before trying again.";
      case "TOO_MANY_REDIRECTS": return "Too many redirects in a row.";
      case "HTTP_STATUS":
        var code = (/HTTP (\d+)/.exec(msg) || [])[1];
        if (code === "404") return "Page not found (HTTP 404).";
        if (code === "403" || code === "401") return "The site refused access (HTTP " + code + ").";
        return "The server answered with an error" + (code ? " (HTTP " + code + ")" : "") + ".";
      case "NETWORK": return "Could not connect: " + msg;
    }
    return msg;
  };

  var issueItem = function (issue, withAction) {
    var li = el("li");
    li.appendChild(el("span", "tag " + issue.reason, LABELS[issue.reason] || issue.reason));
    li.appendChild(el("span", "issue-url", issue.url));
    li.appendChild(el("span", "issue-hint", hintFor(issue)));
    var target = withAction ? redirectTarget(issue) : null;
    if (target) {
      var b = el("button", "btn small", "Crawl " + target + " instead");
      b.type = "button";
      b.addEventListener("click", function () { byId("url").value = target; start(); });
      li.appendChild(b);
    }
    return li;
  };

  var addIssue = function (issue) {
    state.issues.push(issue);
    byId("skipped-list").appendChild(issueItem(issue, false));
    byId("skipped-count").textContent = "(" + fmt(state.issues.length) + ")";
    byId("skipped").hidden = false;
  };

  /* ---------- Pages ---------- */

  var addPage = function (page) {
    page.index = state.pages.length;
    state.pages.push(page);
    state.byUrl.set(page.url, page.index);
    state.byUrl.set(page.finalUrl, page.index);

    var li = el("li");
    var b = el("button", "page-item fresh");
    b.type = "button";
    b.dataset.index = String(page.index);
    b.appendChild(el("span", "pi-title", page.title || pathOf(page.finalUrl)));
    b.appendChild(el("span", "pi-depth", "d" + page.depth));
    b.appendChild(el("span", "pi-path", pathOf(page.finalUrl)));
    b.title = page.finalUrl;
    b.addEventListener("animationend", function () { b.classList.remove("fresh"); }, { once: true });
    li.appendChild(b);
    li.hidden = !matches(page, byId("filter").value);
    byId("page-list").appendChild(li);

    byId("page-count").textContent = "(" + fmt(state.pages.length) + ")";
    byId("sidebar").hidden = false;
    byId("layout").classList.remove("no-sidebar");
    if (state.selected < 0) select(page.index);
    updateStatus();
  };

  var matches = function (page, query) {
    var q = (query || "").trim().toLowerCase();
    if (!q) return true;
    return (page.title || "").toLowerCase().indexOf(q) >= 0 || page.finalUrl.toLowerCase().indexOf(q) >= 0;
  };

  var visibleIndexes = function () {
    var out = [];
    byId("page-list").querySelectorAll("li").forEach(function (li) {
      if (!li.hidden) out.push(Number(li.firstChild.dataset.index));
    });
    return out;
  };

  var chip = function (text, accent) { return el("span", "chip" + (accent ? " accent" : ""), text); };

  var startsWithH1 = function (markdown) { return /^#\s/.test(markdown || ""); };

  var renderChunks = function (page) {
    var box = byId("chunks");
    box.textContent = "";
    if (!page.chunks.length) {
      box.appendChild(el("p", "chunks-note", "No chunks for this page."));
      return;
    }
    page.chunks.forEach(function (c) {
      var card = el("div", "chunk");
      var head = el("div", "chunk-head");
      var trail = el("span", "chunk-trail");
      trail.appendChild(el("b", null, "#" + c.index));
      trail.appendChild(document.createTextNode(c.headings.length ? "  " + c.headings.join(" › ") : "  (no heading)"));
      head.appendChild(trail);
      head.appendChild(el("span", "chunk-size", fmt(c.chars) + " chars"));
      card.appendChild(head);
      card.appendChild(el("pre", "chunk-text", c.text));
      box.appendChild(card);
    });
  };

  var select = function (index) {
    var page = state.pages[index];
    if (!page) return;
    var prev = byId("page-list").querySelector("[aria-current=true]");
    if (prev) prev.removeAttribute("aria-current");
    var item = byId("page-list").querySelector('[data-index="' + index + '"]');
    if (item) {
      item.setAttribute("aria-current", "true");
      item.classList.remove("fresh");
      item.scrollIntoView({ block: "nearest" });
    }
    state.selected = index;

    var crumb = byId("doc-crumb");
    crumb.textContent = "";
    crumb.appendChild(el("b", null, hostOf(page.finalUrl)));
    crumb.appendChild(document.createTextNode(pathOf(page.finalUrl)));

    // The content usually starts with its own main heading; only show the
    // page title as a heading when it does not
    var ownHeading = startsWithH1(page.markdown);
    byId("doc-title").textContent = page.title || pathOf(page.finalUrl);
    byId("doc-title").hidden = ownHeading;
    byId("doc-desc").textContent = page.description || "";
    byId("doc-desc").hidden = ownHeading || !page.description;

    var chips = byId("doc-chips");
    chips.textContent = "";
    chips.appendChild(chip(plural(page.wordCount, "word", "words")));
    chips.appendChild(chip(Math.max(1, Math.round(page.wordCount / 220)) + " min read"));
    chips.appendChild(chip(page.depth === 0 ? "Start page" : "Depth " + page.depth));
    chips.appendChild(chip(plural(page.chunks.length, "chunk", "chunks")));
    if (page.lang) chips.appendChild(chip(page.lang));
    if (page.rendered) chips.appendChild(chip("Rendered with JavaScript", true));

    var open = byId("doc-open");
    if (/^https?:/i.test(page.finalUrl)) open.href = page.finalUrl; else open.removeAttribute("href");

    var prose = byId("prose");
    prose.innerHTML = page.html;
    prose.querySelectorAll("a[href]").forEach(function (a) {
      if (state.byUrl.has(a.href)) { a.classList.add("internal"); a.removeAttribute("target"); a.title = "Open in scraby"; }
    });
    byId("raw").textContent = page.markdown;
    byId("chunk-count").textContent = String(page.chunks.length);
    renderChunks(page);
    renderDocFields(page);

    var order = visibleIndexes();
    var pos = order.indexOf(index);
    byId("prev").disabled = pos <= 0;
    byId("next").disabled = pos < 0 || pos >= order.length - 1;

    show("doc");
    setTab(state.tab);
    var docTop = byId("doc").getBoundingClientRect().top;
    if (docTop < 0) window.scrollTo({ top: window.scrollY + docTop - 90 });
  };

  var step = function (delta) {
    var order = visibleIndexes();
    if (!order.length) return;
    var pos = order.indexOf(state.selected);
    var next = pos < 0 ? order[0] : order[Math.min(order.length - 1, Math.max(0, pos + delta))];
    if (next !== undefined && next !== state.selected) select(next);
  };

  var setTab = function (tab) {
    state.tab = tab;
    document.querySelectorAll(".tab").forEach(function (t) { t.setAttribute("aria-selected", String(t.dataset.tab === tab)); });
    byId("tab-reader").hidden = tab !== "reader";
    byId("tab-markdown").hidden = tab !== "markdown";
    byId("tab-chunks").hidden = tab !== "chunks";
  };

  /* ---------- Downloads ---------- */

  var download = function (name, text, type) {
    var url = URL.createObjectURL(new Blob([text], { type: type }));
    var a = el("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  };

  var withFrontMatter = function (page) {
    var lines = ["---", "url: " + JSON.stringify(page.finalUrl), "title: " + JSON.stringify(page.title || "")];
    if (page.description) lines.push("description: " + JSON.stringify(page.description));
    lines.push("fetched_at: " + JSON.stringify(page.fetchedAt), "words: " + page.wordCount, "---", "", page.markdown, "");
    return lines.join("\n");
  };

  var siteName = function () { return state.pages.length ? slug(state.pages[0].finalUrl).split("-")[0] || "site" : "site"; };

  /* ---------- Crawling ---------- */

  var handle = function (event) {
    if (event.type === "page") addPage(event.page);
    else if (event.type === "extract") startExtract(event);
    else if (event.type === "fields") addResult(event.result);
    else if (event.type === "issue") addIssue(event.issue);
    else if (event.type === "log") byId("waiting-text").textContent = event.message;
    else if (event.type === "done") finish(event.summary, null);
    else if (event.type === "error") finish(null, event.message);
  };

  var finish = function (summary, error) {
    if (state.done) return;
    state.done = summary || { stoppedBecause: "aborted", durationMs: Date.now() - state.startedAt };
    state.controller = null;
    setRunning(false);
    if (error) banner(error);
    if (!state.pages.length) {
      if (error && !state.issues.length) { show("hero"); return; }
      var list = byId("nothing-list");
      list.textContent = "";
      state.issues.slice(0, 8).forEach(function (issue) { list.appendChild(issueItem(issue, true)); });
      byId("nothing-text").textContent = state.issues.length
        ? "scraby could not save any page from this link. Here is why:"
        : "The crawl finished without finding any pages.";
      show("nothing");
    }
  };

  var reset = function (maxPages) {
    state.pages = [];
    state.byUrl = new Map();
    state.issues = [];
    state.selected = -1;
    state.maxPages = maxPages;
    state.startedAt = Date.now();
    state.done = null;
    state.extract = null;
    state.results = new Map();
    state.sort = { key: null, dir: 1 };
    byId("viewbar").hidden = true;
    byId("table-head").textContent = "";
    byId("table-body").textContent = "";
    setView("pages");
    byId("page-list").textContent = "";
    byId("skipped-list").textContent = "";
    byId("skipped").hidden = true;
    byId("skipped").open = false;
    byId("sidebar").hidden = true;
    byId("layout").classList.add("no-sidebar");
    byId("filter").value = "";
    byId("waiting-text").textContent = "Reading robots.txt and fetching the first page.";
    byId("progress").hidden = false;
    banner("");
    show("waiting");
  };

  var start = async function () {
    if (state.running) return;
    var url = byId("url").value.trim();
    if (!url) { byId("url").focus(); return; }
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) { url = "https://" + url; byId("url").value = url; }
    var maxPages = Math.min(LIMIT, Math.max(1, parseInt(byId("max-pages").value, 10) || 50));
    byId("max-pages").value = String(maxPages);

    reset(maxPages);
    setRunning(true);
    var controller = new AbortController();
    state.controller = controller;

    try {
      var res = await fetch("/api/crawl", {
        method: "POST",
        headers: { "content-type": "application/json", "x-scraby-token": TOKEN },
        body: JSON.stringify({
          url: url,
          depth: Number(byId("depth").value),
          maxPages: maxPages,
          subdomains: byId("subdomains").checked,
          render: byId("render").value,
          extract: extractRequest()
        }),
        signal: controller.signal
      });
      if (!res.ok || !res.body) {
        var message = "The crawl could not start (HTTP " + res.status + ").";
        try { var j = await res.json(); if (j && j.error) message = j.error; } catch (e) { /* not JSON */ }
        finish(null, message);
        return;
      }
      var reader = res.body.getReader();
      var decoder = new TextDecoder();
      var buffer = "";
      for (;;) {
        var chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        var nl;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          var line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (line.trim()) handle(JSON.parse(line));
        }
      }
      if (!state.done) finish(null, "The connection to scraby closed before the crawl finished.");
    } catch (err) {
      if (err && err.name === "AbortError") finish({ stoppedBecause: "aborted", durationMs: Date.now() - state.startedAt }, null);
      else finish(null, "Lost the connection to scraby. Is it still running? (" + (err && err.message ? err.message : err) + ")");
    }
  };

  /* ---------- Extraction settings ---------- */

  var SETTINGS_KEY = "scraby.extract.v1";
  var saveSettings = function () {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({
        on: byId("extract-on").checked,
        fields: byId("extract-fields").value,
        provider: byId("extract-provider").value,
        model: byId("extract-model").value,
        instructions: byId("extract-instructions").value,
        listings: byId("extract-listings").checked,
        openOnly: byId("open-only").checked,
        postedRange: byId("posted-range").value,
        postedFrom: byId("posted-from").value,
        postedTo: byId("posted-to").value,
        closingOn: byId("closing-on").checked,
        closingFrom: byId("closing-from").value,
        closingTo: byId("closing-to").value
      }));
    } catch (e) { /* storage unavailable */ }
  };
  var loadSettings = function () {
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null"); } catch (e) { return null; }
  };
  var saved = loadSettings();

  var extractRequest = function () {
    if (!byId("extract-on").checked) return null;
    return {
      fields: byId("extract-fields").value,
      provider: byId("extract-provider").value || null,
      model: byId("extract-model").value || null,
      instructions: byId("extract-instructions").value.trim(),
      onlyListings: byId("extract-listings").checked,
      dates: datesRequest()
    };
  };

  var isoDay = function (d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  };

  var datesRequest = function () {
    var out = { openOnly: byId("open-only").checked };
    var range = byId("posted-range").value;
    if (range === "custom") {
      if (byId("posted-from").value) out.postedFrom = byId("posted-from").value;
      if (byId("posted-to").value) out.postedTo = byId("posted-to").value;
    } else if (range) {
      var since = new Date();
      since.setDate(since.getDate() - Number(range));
      out.postedFrom = isoDay(since);
    }
    if (byId("closing-on").checked) {
      if (byId("closing-from").value) out.closingFrom = byId("closing-from").value;
      if (byId("closing-to").value) out.closingTo = byId("closing-to").value;
    }
    return out;
  };

  var syncDateInputs = function () {
    byId("posted-custom").hidden = byId("posted-range").value !== "custom";
    byId("closing-custom").hidden = !byId("closing-on").checked;
  };

  var shortModel = function (id) { return String(id || "").replace(/^models\//, ""); };

  var providerNote = function () {
    var note = byId("provider-note");
    note.textContent = "";
    var id = byId("extract-provider").value;
    var add = function (node) { note.appendChild(typeof node === "string" ? document.createTextNode(node) : node); };
    var code = function (text) { return el("code", null, text); };
    if (!id) {
      add("Free. Uses what pages state themselves: their address, embedded data and lines like “Deadline: …”.");
    } else {
      var p = state.providers.find(function (x) { return x.id === id; });
      if (p && p.keyEnv) add("Only details a page does not state plainly go to the AI, a few pages a minute.");
      else if (p) add("Runs on this computer. Ollama must be installed and running.");
    }

    // Setup help, out of the way unless opened
    var help = byId("provider-help");
    help.textContent = "";
    var list = el("ul");
    state.providers.filter(function (x) { return x.keyEnv; }).forEach(function (x) {
      var li = el("li");
      li.appendChild(el("b", null, x.label + ": "));
      if (x.configured) {
        li.appendChild(el("span", "ok", "ready"));
      } else {
        li.appendChild(document.createTextNode("set "));
        li.appendChild(code(x.keyEnv));
        if (x.keyUrl && /^https:\/\//.test(x.keyUrl)) {
          li.appendChild(document.createTextNode(" (key from "));
          var a = el("a", null, x.keyUrl.replace(/^https:\/\//, ""));
          a.href = x.keyUrl;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          li.appendChild(a);
          li.appendChild(document.createTextNode(")"));
        }
      }
      list.appendChild(li);
    });
    help.appendChild(list);
    help.appendChild(document.createTextNode("Keys are read only from these SCRABY_ variables and never shown here. After setting one, restart scraby ui."));
  };

  var modelsLoaded = {};
  var loadModels = async function () {
    var id = byId("extract-provider").value;
    var select = byId("extract-model");
    var keep = select.value || (saved && saved.provider === id ? saved.model : "");
    select.textContent = "";
    var auto = el("option", null, id ? "Automatic (loading…)" : "Not needed without AI");
    auto.value = "";
    select.appendChild(auto);
    if (!id) return;
    try {
      var data = modelsLoaded[id];
      if (!data) {
        var res = await fetch("/api/ai/models?provider=" + encodeURIComponent(id), { headers: { "x-scraby-token": TOKEN } });
        data = await res.json();
        if (!res.ok) throw new Error(data && data.error ? data.error : "HTTP " + res.status);
        modelsLoaded[id] = data;
      }
      if (byId("extract-provider").value !== id) return;
      auto.textContent = "Automatic" + (data.preferred ? ": " + shortModel(data.preferred) : "");
      data.models.slice().sort().forEach(function (m) {
        var o = el("option", null, shortModel(m));
        o.value = m;
        select.appendChild(o);
      });
      if (keep && data.models.indexOf(keep) >= 0) select.value = keep;
    } catch (err) {
      auto.textContent = "Automatic (could not list models)";
      byId("provider-note").appendChild(el("span", "err-tag", " " + (err && err.message ? err.message : err)));
    }
  };

  var loadProviders = async function () {
    try {
      var res = await fetch("/api/ai", { headers: { "x-scraby-token": TOKEN } });
      if (!res.ok) return;
      var data = await res.json();
      state.providers = data.providers || [];
      var select = byId("extract-provider");
      state.providers.forEach(function (p) {
        var o = el("option", null, p.label + (p.configured ? "" : " (no key set)"));
        o.value = p.id;
        o.disabled = !p.configured;
        select.appendChild(o);
      });
      var wanted = saved ? saved.provider : null;
      var ready = state.providers.filter(function (p) { return p.configured && p.keyEnv; });
      if (wanted !== null && wanted !== undefined && (wanted === "" || state.providers.some(function (p) { return p.id === wanted && p.configured; }))) select.value = wanted;
      else if (ready.length) select.value = ready[0].id;
    } catch (e) { /* the page still works without AI */ }
    providerNote();
    loadModels();
  };

  var applySaved = function () {
    if (!saved) return;
    byId("extract-on").checked = Boolean(saved.on);
    if (typeof saved.fields === "string" && saved.fields.trim()) byId("extract-fields").value = saved.fields;
    if (typeof saved.instructions === "string") byId("extract-instructions").value = saved.instructions;
    if (typeof saved.listings === "boolean") byId("extract-listings").checked = saved.listings;
    if (typeof saved.openOnly === "boolean") byId("open-only").checked = saved.openOnly;
    if (typeof saved.postedRange === "string") byId("posted-range").value = saved.postedRange;
    ["posted-from", "posted-to", "closing-from", "closing-to"].forEach(function (id) {
      var key = id.replace(/-(\w)/, function (_m, c) { return c.toUpperCase(); });
      if (typeof saved[key] === "string") byId(id).value = saved[key];
    });
    if (typeof saved.closingOn === "boolean") byId("closing-on").checked = saved.closingOn;
  };

  /* ---------- Extraction results ---------- */

  var MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var formatDate = function (value) {
    var m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(value || "");
    if (!m) return value;
    var month = MONTH_NAMES[Number(m[2]) - 1];
    if (!month) return value;
    return (m[3] ? Number(m[3]) + " " : "") + month + " " + m[1];
  };

  var dueBadge = function (value) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
    if (!m) return null;
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var days = Math.round((new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() - today.getTime()) / 86400000);
    if (days < 0) return el("span", "due closed", "Closed");
    if (days === 0) return el("span", "due soon", "Closes today");
    if (days <= 7) return el("span", "due soon", "in " + plural(days, "day", "days"));
    return el("span", "due open", "in " + plural(days, "day", "days"));
  };

  var sourceDot = function (source) {
    if (!source) return null;
    var dot = el("i", "src " + (source === "ai" ? "ai" : "free"));
    dot.title = source === "ai" ? "Read by AI" : source === "page" ? "From the page address or text" : "From the data the page embeds";
    return dot;
  };

  var isWebLink = function (value) { return /^https?:\/\/\S+$/i.test(value || ""); };

  /** One value, formatted the same way in the table and the details card */
  var valueNode = function (field, value, source, clamp) {
    var box = el(clamp ? "div" : "span", clamp ? "cell" : null);
    if (!value) {
      box.appendChild(el("span", "missing", "—"));
      return box;
    }
    if (isWebLink(value) && field.kind !== "description") {
      var a = el("a", null, clamp ? pathOf(value) : value);
      a.href = value;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.title = value;
      box.appendChild(a);
    } else if (field.isDate) {
      if (clamp) box.className = "cell date";
      box.appendChild(document.createTextNode(formatDate(value)));
      box.title = value;
      if (field.kind === "closing") { var due = dueBadge(value); if (due) box.appendChild(due); }
    } else {
      if (clamp && field.kind === "title") box.className = "cell strong";
      box.appendChild(document.createTextNode(value));
      if (clamp) box.title = value;
    }
    var dot = sourceDot(source);
    if (dot) box.appendChild(dot);
    return box;
  };

  var startExtract = function (event) {
    state.extract = event;
    state.results = new Map();
    byId("viewbar").hidden = false;
    var head = byId("table-head");
    head.textContent = "";
    event.fields.forEach(function (f) {
      var th = el("th");
      var b = el("button", null, f.label);
      b.type = "button";
      b.addEventListener("click", function () {
        state.sort = state.sort.key === f.key ? { key: f.key, dir: -state.sort.dir } : { key: f.key, dir: 1 };
        renderTable();
      });
      th.dataset.key = f.key;
      th.appendChild(b);
      head.appendChild(th);
    });
    var who = event.provider ? event.provider + " (" + shortModel(event.model) + ")" : "free page data only";
    byId("waiting-text").textContent = "Reading details with " + who + ".";
    renderTable();
  };

  var addResult = function (result) {
    state.results.set(result.url, result);
    if (result.outOfDateRange) {
      var index = state.byUrl.get(result.url);
      var item = index === undefined ? null : byId("page-list").querySelector('[data-index="' + index + '"]');
      if (item) {
        item.classList.add("out");
        item.querySelector(".pi-depth").textContent = /^Closed/.test(result.skipped) ? "closed" : "old";
        item.title = item.title + "\nLeft out: " + result.skipped;
      }
    }
    queueTable();
    updateStatus();
    var page = state.pages[state.selected];
    if (page && page.finalUrl === result.url) renderDocFields(page);
  };

  var queueTable = function () {
    if (state.tableQueued) return;
    state.tableQueued = true;
    requestAnimationFrame(function () { state.tableQueued = false; renderTable(); });
  };

  var listingResults = function () {
    return Array.from(state.results.values()).filter(function (r) { return !r.skipped; });
  };

  var renderTable = function () {
    if (!state.extract) return;
    var fields = state.extract.fields;
    var all = Array.from(state.results.values());
    var rows = all.filter(function (r) { return state.showSkipped || !r.skipped; });
    var key = state.sort.key;
    if (key) {
      rows.sort(function (a, b) {
        var x = a.values[key] || "";
        var y = b.values[key] || "";
        if (!x && y) return 1;
        if (x && !y) return -1;
        return x.localeCompare(y, undefined, { numeric: true, sensitivity: "base" }) * state.sort.dir;
      });
    }
    byId("table-head").querySelectorAll("th").forEach(function (th) {
      if (th.dataset.key === key) th.setAttribute("aria-sort", state.sort.dir > 0 ? "ascending" : "descending");
      else th.removeAttribute("aria-sort");
    });

    var body = byId("table-body");
    body.textContent = "";
    rows.forEach(function (r) {
      var tr = el("tr", r.skipped ? "skipped" : null);
      tr.dataset.url = r.url;
      if (r.skipped) {
        var td = el("td");
        td.colSpan = fields.length;
        td.textContent = pathOf(r.url) + " — " + r.skipped;
        tr.appendChild(td);
      } else {
        fields.forEach(function (f, i) {
          var cell = el("td");
          cell.appendChild(valueNode(f, r.values[f.key], r.sources[f.key], true));
          if (i === 0 && r.error) {
            var tag = el("div", "err-tag", "AI step failed");
            tag.title = r.error;
            cell.appendChild(tag);
          }
          tr.appendChild(cell);
        });
      }
      body.appendChild(tr);
    });

    var listings = all.length - all.filter(function (r) { return r.skipped; }).length;
    var byDate = all.filter(function (r) { return r.outOfDateRange; }).length;
    var notListing = all.filter(function (r) { return r.skipped && !r.outOfDateRange; }).length;
    byId("table-stats").textContent =
      plural(listings, "result", "results") +
      (byDate ? " · " + fmt(byDate) + " left out by date" : "") +
      (notListing ? " · " + plural(notListing, "page", "pages") + " skipped as not a single listing" : "");
    byId("table-empty").hidden = rows.length > 0;
    byId("view-table-n").textContent = fmt(listings);
  };

  var renderDocFields = function (page) {
    var card = byId("doc-fields");
    var body = byId("doc-fields-body");
    if (!state.extract) { card.hidden = true; return; }
    card.hidden = false;
    body.textContent = "";
    var r = state.results.get(page.finalUrl);
    if (!r) { body.appendChild(el("p", "fields-note", state.running ? "Reading details…" : "No details for this page.")); return; }
    if (r.outOfDateRange) { body.appendChild(el("p", "fields-note", "Left out by your date filters: " + r.skipped + ". Change the Dates in Options to include it.")); return; }
    if (r.skipped) { body.appendChild(el("p", "fields-note", "Skipped: " + r.skipped + ". Turn off “Only pages about one opportunity” in Options to include pages like this.")); return; }
    var dl = el("dl");
    state.extract.fields.forEach(function (f) {
      dl.appendChild(el("dt", null, f.label));
      var dd = el("dd");
      dd.appendChild(valueNode(f, r.values[f.key], r.sources[f.key], false));
      dl.appendChild(dd);
    });
    body.appendChild(dl);
    if (r.error) body.appendChild(el("p", "fields-note", "The AI step failed, so only free details are shown: " + r.error));
  };

  var setView = function (view) {
    state.view = view;
    var table = view === "table";
    byId("view-pages").setAttribute("aria-pressed", String(!table));
    byId("view-table").setAttribute("aria-pressed", String(table));
    byId("table-view").hidden = !table;
    document.querySelector(".reader").hidden = table;
    byId("sidebar").hidden = table || state.pages.length === 0;
    byId("layout").classList.toggle("no-sidebar", table || state.pages.length === 0);
    if (table) renderTable();
  };

  // Spreadsheet apps run cells that start with = + - @ as formulas; a leading quote keeps them text
  var csvCell = function (value) {
    var s = value === null || value === undefined ? "" : String(value);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };

  var exportRows = function () {
    var fields = state.extract ? state.extract.fields : [];
    var hasLink = fields.some(function (f) { return f.kind === "link"; });
    return listingResults().map(function (r) {
      var row = {};
      fields.forEach(function (f) { row[f.label] = r.values[f.key] || null; });
      if (!hasLink) row["Page"] = r.url;
      return row;
    });
  };

  /* ---------- Wiring ---------- */

  byId("crawl-form").addEventListener("submit", function (e) { e.preventDefault(); start(); });
  byId("stop").addEventListener("click", function () { if (state.controller) state.controller.abort(); });
  byId("toggle-options").addEventListener("click", function () {
    var o = byId("options");
    o.hidden = !o.hidden;
    byId("toggle-options").setAttribute("aria-expanded", String(!o.hidden));
  });

  byId("page-list").addEventListener("click", function (e) {
    var b = e.target.closest(".page-item");
    if (b) select(Number(b.dataset.index));
  });

  byId("filter").addEventListener("input", function () {
    var q = byId("filter").value;
    byId("page-list").querySelectorAll("li").forEach(function (li) {
      li.hidden = !matches(state.pages[Number(li.firstChild.dataset.index)], q);
    });
  });

  document.querySelectorAll(".tab").forEach(function (t) {
    t.addEventListener("click", function () { setTab(t.dataset.tab); });
  });

  byId("prose").addEventListener("click", function (e) {
    var a = e.target.closest("a[href]");
    if (!a) return;
    var index = state.byUrl.get(a.href);
    if (index !== undefined) { e.preventDefault(); select(index); }
  });

  byId("prev").addEventListener("click", function () { step(-1); });
  byId("next").addEventListener("click", function () { step(1); });

  document.addEventListener("keydown", function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") {
      if (e.key === "Escape") e.target.blur();
      return;
    }
    if (e.key === "j") step(1);
    else if (e.key === "k") step(-1);
    else if (e.key === "/") { e.preventDefault(); byId(state.pages.length ? "filter" : "url").focus(); }
  });

  byId("doc-copy").addEventListener("click", function () {
    var page = state.pages[state.selected];
    if (!page) return;
    navigator.clipboard.writeText(page.markdown).then(
      function () { toast("Markdown copied"); },
      function () { toast("Copy failed. Use the Markdown tab instead."); }
    );
  });

  byId("doc-download").addEventListener("click", function () {
    var page = state.pages[state.selected];
    if (page) download(slug(page.finalUrl) + ".md", withFrontMatter(page), "text/markdown");
  });

  byId("export-md").addEventListener("click", function () {
    if (!state.pages.length) return;
    var text = state.pages.map(function (p) { return "> Source: " + p.finalUrl + "\n\n" + p.markdown; }).join("\n\n---\n\n") + "\n";
    download(siteName() + "-pages.md", text, "text/markdown");
  });

  byId("export-jsonl").addEventListener("click", function () {
    if (!state.pages.length) return;
    var lines = state.pages.map(function (p) {
      return JSON.stringify({
        url: p.url, finalUrl: p.finalUrl, depth: p.depth, title: p.title, description: p.description, lang: p.lang,
        wordCount: p.wordCount, fetchedAt: p.fetchedAt, markdown: p.markdown, chunks: p.chunks
      });
    });
    download(siteName() + "-pages.jsonl", lines.join("\n") + "\n", "application/x-ndjson");
  });

  byId("extract-on").addEventListener("change", function () {
    byId("extract-box").hidden = !byId("extract-on").checked;
    saveSettings();
  });
  byId("extract-provider").addEventListener("change", function () { providerNote(); loadModels(); saveSettings(); });
  ["extract-fields", "extract-model", "extract-instructions", "extract-listings", "open-only", "posted-range", "posted-from", "posted-to", "closing-on", "closing-from", "closing-to"].forEach(function (id) {
    byId(id).addEventListener("change", function () { syncDateInputs(); saveSettings(); });
  });

  byId("view-pages").addEventListener("click", function () { setView("pages"); });
  byId("view-table").addEventListener("click", function () { setView("table"); });
  byId("show-skipped").addEventListener("change", function () { state.showSkipped = byId("show-skipped").checked; renderTable(); });

  byId("table-body").addEventListener("click", function (e) {
    if (e.target.closest("a")) return;
    var tr = e.target.closest("tr");
    var index = tr ? state.byUrl.get(tr.dataset.url) : undefined;
    if (index !== undefined) { setView("pages"); select(index); }
  });

  byId("export-csv").addEventListener("click", function () {
    var rows = exportRows();
    if (!rows.length) return;
    var headers = Object.keys(rows[0]);
    var lines = [headers.map(csvCell).join(",")].concat(rows.map(function (row) {
      return headers.map(function (h) { return csvCell(row[h]); }).join(",");
    }));
    // The byte order mark makes Excel read the file as UTF-8
    download(siteName() + "-details.csv", "﻿" + lines.join("\r\n") + "\r\n", "text/csv");
  });

  byId("export-json").addEventListener("click", function () {
    var rows = exportRows();
    if (rows.length) download(siteName() + "-details.json", JSON.stringify(rows, null, 2) + "\n", "application/json");
  });

  applySaved();
  syncDateInputs();
  byId("extract-box").hidden = !byId("extract-on").checked;
  loadProviders();
})();
</script>
</body>
</html>
`;

export const uiPage = (values: { nonce: string; token: string; version: string }): string =>
  TEMPLATE.split("__NONCE__").join(values.nonce).split("__TOKEN__").join(values.token).split("__VERSION__").join(values.version);
