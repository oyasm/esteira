/**
 * Ways to see a Mermaid diagram: the code itself, a Markdown fence, a standalone HTML page (Mermaid from a
 * CDN, rendered in the browser) and a mermaid.live link. The link carries the diagram compressed in the URL
 * fragment (#pako:...), which the browser does not send to the server. Layer: cli
 */
import { writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { Io } from "./io";

const escapeHTML = (text: string) =>
	text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** A page that renders the diagram (and shows the text tree under it, when given). */
export function mermaidPage(
	title: string,
	code: string,
	tree?: string,
): string {
	const below =
		tree === undefined ? "" : `\n<pre class="tree">${escapeHTML(tree)}</pre>`;
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHTML(title)}</title>
<style>
body { font: 14px Inter, system-ui, sans-serif; margin: 2rem; color: #14110f; background: #f7f2e8; }
h1 { font-size: 1.1rem; font-weight: 700; }
pre.tree { font: 13px/1.7 "JetBrains Mono", ui-monospace, monospace; color: #f7f2e8; background: #14110f; padding: 1rem 1.4rem; border-radius: 10px; }
@media (prefers-color-scheme: dark) { body { color: #f7f2e8; background: #14110f; } pre.tree { background: #1e1a17; } }
</style>
</head>
<body>
<h1>${escapeHTML(title)}</h1>
<pre class="mermaid">
${escapeHTML(code)}
</pre>${below}
<script type="module">
import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";
const dark = matchMedia("(prefers-color-scheme: dark)").matches;
mermaid.initialize({ startOnLoad: true, theme: dark ? "dark" : "default", securityLevel: "strict" });
</script>
</body>
</html>
`;
}

const base64url = (bytes: Uint8Array) => {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
};

/** A mermaid.live link that opens the diagram in its editor (the state as mermaid.live serializes it). */
export async function mermaidLiveLink(code: string): Promise<string> {
	const state = JSON.stringify({
		code,
		mermaid: JSON.stringify({ theme: "default" }, null, 2),
		autoSync: true,
		updateDiagram: true,
	});
	const stream = new Blob([state])
		.stream()
		.pipeThrough(new CompressionStream("deflate"));
	const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
	return `https://mermaid.live/edit#pako:${base64url(bytes)}`;
}

/** The options every command that draws shares. */
export interface DrawOptions {
	/** Print the Mermaid code. */
	readonly mermaid?: boolean;
	/** Print a mermaid.live link. */
	readonly link?: boolean;
	/** Write an HTML page to the temporary directory and open it. */
	readonly open?: boolean;
	/** Write the diagram to a file: .html (page), .md (fenced) or anything else (the code). */
	readonly out?: string;
}

/** The file content for --out, by extension. */
export function fileContent(
	path: string,
	title: string,
	code: string,
	tree?: string,
): string {
	const ext = extname(path).toLowerCase();
	if (ext === ".html" || ext === ".htm") return mermaidPage(title, code, tree);
	if (ext === ".md" || ext === ".markdown")
		return `# ${title}\n\n\`\`\`mermaid\n${code}\n\`\`\`\n`;
	return `${code}\n`;
}

const safeName = (name: string) => name.replace(/[^\w.-]+/g, "_") || "pipe";

/** Prints, writes and opens the diagram as the options ask; out is already an absolute path. */
export async function emitDiagram(
	io: Io,
	title: string,
	code: string,
	tree: string | undefined,
	options: DrawOptions,
	say: { wrote(file: string): void; opening(file: string): void } = {
		wrote: (file) => io.err(`wrote ${file}`),
		opening: (file) => io.err(`opening ${file}`),
	},
): Promise<void> {
	if (options.mermaid) io.out(code);
	if (options.out) {
		await writeFile(options.out, fileContent(options.out, title, code, tree));
		say.wrote(options.out);
	}
	if (options.link) io.out(await mermaidLiveLink(code));
	if (options.open) {
		const file = join(
			io.tmpdir,
			`esteira-${safeName(title)}-${Date.now().toString(36)}.html`,
		);
		await writeFile(file, mermaidPage(title, code, tree));
		say.opening(file);
		io.open(file);
	}
}
