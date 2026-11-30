/**
 * The stylesheet of the dashboard components: plain CSS with custom properties, light by default and dark under
 * prefers-color-scheme. Layer: dashboard
 */

/** The CSS text; scoped under the .esteira-dash class every component root carries. */
export const dashboardCss = `
.esteira-dash {
	--ed-bg: #ffffff; --ed-fg: #1b1f24; --ed-muted: #5b6573; --ed-line: #d6dbe1; --ed-panel: #f4f6f8;
	--ed-ok: #1a7f37; --ed-error: #cf222e; --ed-warn: #9a6700; --ed-run: #0969da; --ed-accent: #0969da;
	color: var(--ed-fg); background: var(--ed-bg); font: 14px/1.45 system-ui, sans-serif;
}
@media (prefers-color-scheme: dark) {
	.esteira-dash {
		--ed-bg: #0d1117; --ed-fg: #e6edf3; --ed-muted: #8b949e; --ed-line: #30363d; --ed-panel: #161b22;
		--ed-ok: #3fb950; --ed-error: #f85149; --ed-warn: #d29922; --ed-run: #58a6ff; --ed-accent: #58a6ff;
	}
}
.esteira-dash * { box-sizing: border-box; }
.esteira-dash h3 { margin: 0 0 8px; font-size: 15px; }
.esteira-dash button { font: inherit; padding: 4px 10px; border: 1px solid var(--ed-line); border-radius: 6px; background: var(--ed-panel); color: var(--ed-fg); cursor: pointer; }
.esteira-dash button:hover:not(:disabled) { border-color: var(--ed-accent); }
.esteira-dash button:disabled { opacity: .5; cursor: default; }
.esteira-dash button.ed-primary { background: var(--ed-accent); border-color: var(--ed-accent); color: var(--ed-bg); }
.esteira-dash button.ed-danger { color: var(--ed-error); }
.esteira-dash input, .esteira-dash select, .esteira-dash textarea { font: inherit; padding: 4px 8px; border: 1px solid var(--ed-line); border-radius: 6px; background: var(--ed-bg); color: var(--ed-fg); }
.esteira-dash textarea { width: 100%; font-family: ui-monospace, monospace; }
.esteira-dash pre { margin: 4px 0; padding: 6px 8px; background: var(--ed-panel); border-radius: 6px; overflow: auto; font-size: 12px; }
.esteira-dash .ed-muted { color: var(--ed-muted); }
.esteira-dash .ed-error { color: var(--ed-error); }
.esteira-dash .ed-toolbar { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; flex-wrap: wrap; }
.esteira-dash table { width: 100%; border-collapse: collapse; }
.esteira-dash th, .esteira-dash td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--ed-line); }
.esteira-dash tr[data-selectable] { cursor: pointer; }
.esteira-dash tr[data-selectable]:hover { background: var(--ed-panel); }
.esteira-dash .ed-badge { padding: 1px 8px; border-radius: 10px; border: 1px solid currentColor; font-size: 12px; }
.esteira-dash [data-status="ok"] > .ed-line .ed-sym, .esteira-dash .ed-badge[data-status="ok"] { color: var(--ed-ok); }
.esteira-dash [data-status="error"] > .ed-line .ed-sym, .esteira-dash [data-status="timeout"] > .ed-line .ed-sym,
.esteira-dash .ed-badge[data-status="error"] { color: var(--ed-error); }
.esteira-dash [data-status="running"] > .ed-line .ed-sym, .esteira-dash .ed-badge[data-status="running"] { color: var(--ed-run); }
.esteira-dash [data-status="suspended"] > .ed-line .ed-sym, .esteira-dash .ed-badge[data-status="suspended"],
.esteira-dash .ed-badge[data-status="cancelled"] { color: var(--ed-warn); }
.esteira-dash ul.ed-tree, .esteira-dash ul.ed-tree ul { list-style: none; margin: 0; padding-left: 18px; border-left: 1px dashed var(--ed-line); }
.esteira-dash ul.ed-tree { padding-left: 0; border-left: 0; }
.esteira-dash .ed-line { display: flex; gap: 8px; align-items: baseline; padding: 2px 0; }
.esteira-dash .ed-sym { width: 1.2em; text-align: center; }
.esteira-dash .ed-tag { color: var(--ed-muted); font-size: 12px; }
.esteira-dash .ed-timeline { list-style: none; margin: 0; padding: 0; font-family: ui-monospace, monospace; font-size: 12px; }
.esteira-dash .ed-timeline li { display: flex; gap: 12px; padding: 2px 0; }
.esteira-dash .ed-timeline .ed-at { width: 6em; text-align: right; color: var(--ed-muted); }
.esteira-dash .ed-wait, .esteira-dash .ed-actions { border: 1px solid var(--ed-line); border-radius: 8px; padding: 10px; margin-bottom: 10px; }
.esteira-dash .ed-field { display: flex; flex-direction: column; gap: 2px; margin-bottom: 8px; }
.esteira-dash .ed-buttons { display: flex; gap: 8px; margin-top: 8px; }
`;

/** Renders the stylesheet once; put it near the root of the app (the components do not inject it). */
export function DashboardStyles() {
	return <style>{dashboardCss}</style>;
}
