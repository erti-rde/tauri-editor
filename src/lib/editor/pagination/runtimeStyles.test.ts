import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Rules added at runtime (M5-4). Under the app's CSP a `<style>` written after
 * load is never applied, so where a constructed stylesheet can be built, that's
 * what is used; jsdom can't, so the element is what the other tests see.
 */

/** A constructed stylesheet, as much of one as runtimeStyles uses. */
class FakeSheet {
	css = '';
	replaceSync(css: string) {
		this.css = css;
	}
}

async function freshModule() {
	vi.resetModules();
	return import('./runtimeStyles');
}

describe('where a stylesheet can be constructed (every webview Erti runs in)', () => {
	beforeEach(() => {
		vi.stubGlobal('CSSStyleSheet', FakeSheet);
		Object.defineProperty(document, 'adoptedStyleSheets', {
			value: [],
			writable: true,
			configurable: true
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		delete (document as { adoptedStyleSheets?: unknown }).adoptedStyleSheets;
		document.head.replaceChildren();
	});

	const adopted = () => document.adoptedStyleSheets as unknown as FakeSheet[];

	it('adds the rules as a sheet, not as a <style> the CSP would refuse', async () => {
		const { setRuntimeStyles } = await freshModule();

		setRuntimeStyles('page-rule', '@page { size: 816px 1056px; }');

		expect(adopted().map((sheet) => sheet.css)).toEqual(['@page { size: 816px 1056px; }']);
		expect(document.querySelector('style')).toBeNull();
	});

	it('replaces what an id held, rather than piling up a sheet per change', async () => {
		const { setRuntimeStyles } = await freshModule();

		setRuntimeStyles('page-rule', '@page { size: 816px 1056px; }');
		setRuntimeStyles('page-rule', '@page { size: 794px 1122px; }');
		setRuntimeStyles('other', '.x {}');

		expect(adopted().map((sheet) => sheet.css)).toEqual(['@page { size: 794px 1122px; }', '.x {}']);
	});

	it('takes over the sheet a library wrote itself, once, and removes its elements', async () => {
		const { adoptWrittenStyles } = await freshModule();
		// Each editor writes the same sheet again.
		for (let i = 0; i < 2; i++) {
			const style = document.createElement('style');
			style.dataset.rmPaginationStyle = '';
			style.textContent = '.rm-page-number::before { content: counter(page-number); }';
			document.head.appendChild(style);
		}

		adoptWrittenStyles('rm-pagination', 'style[data-rm-pagination-style]');

		expect(adopted().map((sheet) => sheet.css)).toEqual([
			'.rm-page-number::before { content: counter(page-number); }'
		]);
		expect(document.querySelectorAll('style[data-rm-pagination-style]')).toHaveLength(0);
	});

	it('does nothing when the library wrote nothing', async () => {
		const { adoptWrittenStyles } = await freshModule();

		adoptWrittenStyles('rm-pagination', 'style[data-rm-pagination-style]');

		expect(adopted()).toEqual([]);
	});
});

describe('where it can’t (jsdom)', () => {
	afterEach(() => {
		document.head.replaceChildren();
	});

	it('falls back to one <style> element per id', async () => {
		const { setRuntimeStyles } = await freshModule();

		setRuntimeStyles('page-rule', 'a {}');
		setRuntimeStyles('page-rule', 'b {}');

		const styles = document.querySelectorAll('style#page-rule');
		expect(styles).toHaveLength(1);
		expect(styles[0].textContent).toBe('b {}');
	});

	it('leaves a library’s own elements where they are, since they apply', async () => {
		const { adoptWrittenStyles } = await freshModule();
		const style = document.createElement('style');
		style.dataset.rmPaginationStyle = '';
		style.textContent = '.a {}';
		document.head.appendChild(style);

		adoptWrittenStyles('rm-pagination', 'style[data-rm-pagination-style]');

		expect(document.querySelectorAll('style[data-rm-pagination-style]')).toHaveLength(1);
	});
});
