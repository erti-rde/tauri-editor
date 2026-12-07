import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { browser } from '@wdio/globals';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

import { expect, openProject } from './app.mjs';

/**
 * M5-4 AC-2: the PDF export prints straight to a file in WebKitGTK, the
 * webview the plan named as the risk, and what comes out is the manuscript as
 * the editor paginates it: a sheet for every page box, each Letter, each page
 * number at the foot of its own sheet, and nothing of the app around it.
 *
 * The save dialog is the platform's own and can't be driven over WebDriver, so
 * the command is called as the Export menu calls it, once the dialog has
 * answered. Everything after the dialog is the real path: Rust, WebKitGTK's
 * print operation, GTK's file printer and the print stylesheet.
 */

const TITLE = 'Coastal Erosion and Sediment Supply';
const SENTENCE =
	'The rate of retreat depends on sediment supply as much as on storm frequency, and the record is long.';

/**
 * About six Letter pages: enough that drift between sheets would show, and
 * few enough to paginate in time in the network capture, which runs the app
 * under strace.
 */
function manuscript() {
	const content = [
		{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: TITLE }] }
	];
	for (let section = 1; section <= 6; section++) {
		content.push({
			type: 'heading',
			attrs: { level: 2 },
			content: [{ type: 'text', text: `Section ${section}` }]
		});
		for (let paragraph = 1; paragraph <= 5; paragraph++) {
			content.push({
				type: 'paragraph',
				content: [{ type: 'text', text: Array(4).fill(SENTENCE).join(' ') }]
			});
		}
	}
	return { type: 'doc', content };
}

/** The PDF's pages: their size in points, and their text with its height. */
async function readPdf(bytes) {
	const pdf = await getDocument({ data: bytes, isEvalSupported: false }).promise;
	const pages = [];
	for (let n = 1; n <= pdf.numPages; n++) {
		const page = await pdf.getPage(n);
		const { width, height } = page.getViewport({ scale: 1 });
		const { items } = await page.getTextContent();
		pages.push({
			width,
			height,
			text: items.map((item) => item.str).join(' '),
			// PDF's origin is the bottom of the sheet.
			lines: items.map((item) => ({ str: item.str, y: item.transform[5] }))
		});
	}
	return pages;
}

describe('a PDF of the manuscript', () => {
	it('opens a long manuscript, paginated on Letter', async () => {
		writeFileSync(
			join(process.env.ERTI_E2E_PROJECT, 'Long.erti.json'),
			JSON.stringify(manuscript())
		);
		await openProject();
		// A row opens a manuscript only once the project's list of documents has
		// it (TreeItem.svelte), and that list catches up with a file written
		// before launch a moment after the tree does: a click before then opens
		// nothing. The document bar shows the same list, so it's waited for.
		await browser.waitUntil(
			() =>
				browser.execute(() =>
					Boolean(
						document.querySelector('[aria-label="Documents"] [role="tab"][aria-label="Long"]')
					)
				),
			{ timeout: 15_000, timeoutMsg: 'the project never listed the long manuscript' }
		);
		await browser.execute(() =>
			[...document.querySelectorAll('[role="treeitem"]')]
				.find((row) => row.textContent?.includes('Long.erti.json'))
				?.click()
		);
		await browser.waitUntil(
			() =>
				browser.execute(
					(title) => document.querySelector('.ProseMirror')?.textContent?.includes(title) ?? false,
					TITLE
				),
			{ timeout: 15_000, timeoutMsg: 'the long manuscript never opened' }
		);
		await browser.waitUntil(
			async () =>
				(await browser.execute(
					() => document.querySelectorAll('.rm-page-break .rm-page-footer').length
				)) > 3,
			{ timeout: 30_000, timeoutMsg: 'the manuscript never ran to several pages' }
		);
	});

	it('prints every page the editor draws, each on its own Letter sheet', async () => {
		// The recount the Export menu makes first (`settle` in exports.ts).
		await browser.execute(() => {
			const { editor } = document.querySelector('.ProseMirror');
			editor.view.dispatch(editor.state.tr);
		});
		const onScreen = await browser.execute(() =>
			[...document.querySelectorAll('.rm-page-footer')]
				.map((footer) => footer.textContent.trim())
				.filter((text) => text.startsWith('Page'))
		);
		const total = onScreen.length;

		// As the Export menu asks for it with the default page setup.
		const result = await browser.executeAsync((done) => {
			window.__TAURI_INTERNALS__
				.invoke('print_to_pdf', { page: { widthIn: 8.5, heightIn: 11, marginIn: 0 } })
				.then(
					(pdf) => done({ pdf }),
					(error) => done({ error: JSON.stringify(error) })
				);
		});
		expect(result.error).toBeUndefined();
		const bytes = Uint8Array.from(Buffer.from(result.pdf, 'base64'));
		writeFileSync(join(process.env.ERTI_E2E_PROJECT, 'Long.pdf'), bytes);
		const pages = await readPdf(bytes);

		expect(pages.length).toBe(total);
		for (const page of pages) {
			expect(Math.round(page.width)).toBe(612);
			expect(Math.round(page.height)).toBe(792);
		}

		// Each sheet has its footer at its foot: a sheet of the wrong size would
		// carry it up the page, or onto the next one. WebKit draws the numbers,
		// which are CSS counters, as shapes rather than text, so it's the word
		// "Page" that is found; one sheet a page box says the numbers are right.
		const feet = pages.map(
			(page) => page.lines.find((line) => line.str.trim().startsWith('Page'))?.y
		);
		expect(feet.map((y) => y !== undefined && y < 108)).toEqual(pages.map(() => true));
		for (const y of feet) expect(Math.abs(y - feet[0])).toBeLessThan(1);

		// The manuscript, and nothing of the app around it.
		expect(pages[0].text).toContain(TITLE);
		const everything = pages.map((page) => page.text).join(' ');
		for (const chrome of ['Long.erti.json', 'Export', 'Sources']) {
			expect(everything).not.toContain(chrome);
		}
	});
});
