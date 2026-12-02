/**
 * Rules added to the page at runtime, as constructed stylesheets (M5-4).
 *
 * The CSP has no `style-src`, so it falls back to `default-src 'self'`, and the
 * webview refuses every `<style>` element written after load. Two were: the
 * paginator's own sheet (running heads' spacing, the page-number counter, the
 * footer's two sides) and the page setup's `@page` rule. The browser harness
 * has no CSP, so only the real app lost them: page numbers printed as
 * "Page of 11", and each PDF page ran two inches into the next.
 *
 * A constructed stylesheet is CSSOM, which the CSP doesn't govern, so this is
 * how Erti adds rules without opening the CSP to inline styles, which a script
 * from a hostile manuscript could use as well.
 */

const sheets = new Map<string, CSSStyleSheet>();

const constructable = () =>
	typeof document !== 'undefined' &&
	'adoptedStyleSheets' in document &&
	typeof CSSStyleSheet !== 'undefined' &&
	typeof CSSStyleSheet.prototype.replaceSync === 'function';

/** Put `css` in the page under `id`, replacing whatever `id` held before. */
export function setRuntimeStyles(id: string, css: string): void {
	if (typeof document === 'undefined') return;

	if (!constructable()) {
		// Only test environments get here: every webview Erti runs in builds
		// stylesheets. A `<style>` element is what they'd see, minus the CSP.
		let style = document.getElementById(id);
		if (!style) {
			style = document.createElement('style');
			style.id = id;
			document.head.appendChild(style);
		}
		style.textContent = css;
		return;
	}

	let sheet = sheets.get(id);
	if (!sheet) {
		sheet = new CSSStyleSheet();
		sheets.set(id, sheet);
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
	}
	sheet.replaceSync(css);
}

/**
 * Re-add, as a constructed sheet, the `<style>` elements a library wrote
 * itself, and take the elements away. Under the CSP they were never applied;
 * without it (the harness) they'd otherwise apply twice.
 */
export function adoptWrittenStyles(id: string, selector: string): void {
	if (typeof document === 'undefined') return;
	const written = [...document.querySelectorAll<HTMLStyleElement>(selector)];
	if (written.length === 0) return;

	// Each editor writes the same sheet again; one copy is enough.
	setRuntimeStyles(id, written[written.length - 1].textContent ?? '');
	if (constructable()) for (const style of written) style.remove();
}
