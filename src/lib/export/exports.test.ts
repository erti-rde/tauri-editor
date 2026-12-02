import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Editor, JSONContent } from '@tiptap/core';

const tauri = vi.hoisted(() => ({
	save: vi.fn(),
	writeFile: vi.fn(),
	writeTextFile: vi.fn(),
	mkdir: vi.fn(),
	reveal: vi.fn(),
	detect: vi.fn(),
	compile: vi.fn(),
	toast: vi.fn(),
	errorToast: vi.fn(),
	toDocx: vi.fn(),
	printToPdf: vi.fn()
}));

vi.mock('@tauri-apps/api/path', () => ({ join: async (...parts: string[]) => parts.join('/') }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: tauri.save }));
vi.mock('@tauri-apps/plugin-fs', () => ({
	writeFile: tauri.writeFile,
	writeTextFile: tauri.writeTextFile,
	mkdir: tauri.mkdir
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: tauri.reveal }));
vi.mock('$lib/ipc', () => ({
	commands: {
		detectTexToolchain: tauri.detect,
		compileLatex: tauri.compile,
		printToPdf: tauri.printToPdf
	},
	call: (pending: unknown) => pending
}));
vi.mock('$lib/ui/Toast.svelte', () => ({ toast: tauri.toast, errorToast: tauri.errorToast }));
vi.mock('$lib/stores/citationStore', () => ({
	citationStore: {
		renderDocument: () => ({ notes: [{ index: 1, text: 'Smith, <i>Coasts</i>.' }] }),
		getAllSourcesAsJson: () => ({}),
		canonicalId: (id: string) => id
	}
}));
vi.mock('./docx', () => ({ toDocx: tauri.toDocx }));

import { createExports } from './exports';

function exportsFor(doc: JSONContent, title: string | null = 'Chapter 2') {
	const updateAllCitation = vi.fn();
	const dispatch = vi.fn();
	const tr = { steps: [] };
	const editor = {
		getJSON: () => doc,
		state: { doc: { descendants: () => {} }, tr },
		view: { dispatch },
		commands: { updateAllCitation }
	} as unknown as Editor;
	const flush = vi.fn(async () => true);
	const exports = createExports({
		editor: () => editor,
		flush,
		title: () => title,
		directory: () => '/projects/thesis'
	});
	return { exports, flush, updateAllCitation, dispatch, tr };
}

const doc: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };
const lastToast = () => tauri.toast.mock.lastCall?.[0];

beforeEach(() => {
	vi.clearAllMocks();
	tauri.toDocx.mockResolvedValue(new Uint8Array([0x50, 0x4b]));
	tauri.reveal.mockResolvedValue(undefined);
});

describe('M5-6 Word…', () => {
	it('asks where to save, beside the project, as a Word document', async () => {
		const { exports } = exportsFor(doc);
		tauri.save.mockResolvedValue('/Users/ana/Desktop/Chapter 2.docx');

		await exports.word();

		expect(tauri.save).toHaveBeenCalledWith(
			expect.objectContaining({
				defaultPath: '/projects/thesis/Chapter 2.docx',
				filters: [{ name: 'Word document', extensions: ['docx'] }]
			})
		);
		expect(tauri.writeFile).toHaveBeenCalledWith(
			'/Users/ana/Desktop/Chapter 2.docx',
			new Uint8Array([0x50, 0x4b])
		);
	});

	it('writes the document as saved, its citations rendered, with their notes', async () => {
		const { exports, flush, updateAllCitation } = exportsFor(doc);
		tauri.save.mockResolvedValue('/out/Chapter 2.docx');

		await exports.word();

		// Rendered first: that's an edit, and the save after it writes it.
		expect(updateAllCitation.mock.invocationCallOrder[0]).toBeLessThan(
			flush.mock.invocationCallOrder[0]
		);
		expect(tauri.toDocx).toHaveBeenCalledWith(
			doc,
			expect.objectContaining({
				title: 'Chapter 2',
				notes: [{ index: 1, text: 'Smith, <i>Coasts</i>.' }],
				page: expect.objectContaining({ width: 12240, margin: 1440 })
			})
		);
	});

	it('M5-6 AC-2: ends with a toast that shows the file in its folder', async () => {
		const { exports } = exportsFor(doc);
		tauri.save.mockResolvedValue('/out/Chapter 2.docx');

		await exports.word();

		expect(lastToast()).toMatchObject({
			kind: 'success',
			title: 'Exported Chapter 2.docx',
			action: { label: 'Show in folder' }
		});
		lastToast().action.run();
		expect(tauri.reveal).toHaveBeenCalledWith('/out/Chapter 2.docx');
	});

	it('writes nothing when the save is cancelled', async () => {
		const { exports } = exportsFor(doc);
		tauri.save.mockResolvedValue(null);

		await exports.word();

		expect(tauri.writeFile).not.toHaveBeenCalled();
		expect(tauri.toast).not.toHaveBeenCalled();
	});

	it('says which images it couldn’t read, rather than leaving them out quietly', async () => {
		// jsdom decodes no images, so this one can't be read.
		const { exports } = exportsFor({
			type: 'doc',
			content: [{ type: 'image', attrs: { src: 'asset://localhost/figure.png' } }]
		});
		tauri.save.mockResolvedValue('/out/Chapter 2.docx');

		await exports.word();

		expect(lastToast().description).toBe(
			'1 image couldn’t be read, and is named in brackets where it goes.'
		);
	});

	it('says why when it fails', async () => {
		const { exports } = exportsFor(doc);
		tauri.save.mockResolvedValue('/out/Chapter 2.docx');
		tauri.writeFile.mockRejectedValue(new Error('The disk is full.'));

		await exports.word();

		expect(tauri.errorToast).toHaveBeenCalledWith(
			'Couldn’t export the Word document',
			'The disk is full.'
		);
	});

	it('does nothing with no document open', async () => {
		const { exports } = exportsFor(doc, null);

		await exports.word();

		expect(tauri.save).not.toHaveBeenCalled();
	});
});

describe('M5-6 LaTeX bundle…', () => {
	it('M5-6 AC-2: writes the bundle and offers to show it, when there’s no TeX to compile it', async () => {
		const { exports } = exportsFor(doc);
		tauri.detect.mockResolvedValue({ engine: null, bibliography: null });

		await exports.latex();

		expect(tauri.writeTextFile).toHaveBeenCalledWith(
			'/projects/thesis/export/main.tex',
			expect.stringContaining('\\begin{document}')
		);
		expect(lastToast()).toMatchObject({
			kind: 'success',
			title: 'Wrote main.tex and references.bib',
			action: { label: 'Show in folder' }
		});
		lastToast().action.run();
		expect(tauri.reveal).toHaveBeenCalledWith('/projects/thesis/export/main.tex');
	});

	it('M5-6 AC-2: shows the PDF it compiled', async () => {
		const { exports } = exportsFor(doc);
		tauri.detect.mockResolvedValue({ engine: 'tectonic', bibliography: null });
		tauri.compile.mockResolvedValue({
			ok: true,
			pdf: '/projects/thesis/export/main.pdf',
			log: ''
		});

		await exports.latex();

		expect(lastToast()).toMatchObject({ title: 'Compiled main.pdf' });
		lastToast().action.run();
		expect(tauri.reveal).toHaveBeenCalledWith('/projects/thesis/export/main.pdf');
	});

	it('M5-6 AC-2: shows what TeX said when it couldn’t compile', async () => {
		const { exports } = exportsFor(doc);
		tauri.detect.mockResolvedValue({ engine: 'pdflatex', bibliography: null });
		tauri.compile.mockResolvedValue({ ok: false, pdf: null, log: '! Undefined control sequence.' });

		await exports.latex();

		expect(tauri.writeTextFile).toHaveBeenCalledWith(
			'/projects/thesis/export/compile.log',
			'! Undefined control sequence.'
		);
		expect(lastToast()).toMatchObject({
			kind: 'danger',
			title: 'pdflatex couldn’t compile main.tex'
		});
		lastToast().action.run();
		expect(tauri.reveal).toHaveBeenCalledWith('/projects/thesis/export/compile.log');
	});
});

describe('M5-4 PDF…', () => {
	// "%PDF-1.7", as Rust sends a file across IPC.
	const PDF = btoa('%PDF-1.7');
	const PDF_BYTES = new Uint8Array([...'%PDF-1.7'].map((c) => c.charCodeAt(0)));

	beforeEach(() => {
		tauri.printToPdf.mockResolvedValue(PDF);
		// An earlier test fills the disk.
		tauri.writeFile.mockResolvedValue(undefined);
	});

	it('asks where to save, beside the project, as a PDF', async () => {
		const { exports } = exportsFor(doc);
		tauri.save.mockResolvedValue('/Users/ana/Desktop/Chapter 2.pdf');

		await exports.pdf();

		expect(tauri.save).toHaveBeenCalledWith(
			expect.objectContaining({
				defaultPath: '/projects/thesis/Chapter 2.pdf',
				filters: [{ name: 'PDF', extensions: ['pdf'] }]
			})
		);
		expect(tauri.writeFile).toHaveBeenCalledWith('/Users/ana/Desktop/Chapter 2.pdf', PDF_BYTES);
	});

	it('prints the document as saved, its citations current', async () => {
		const { exports, flush, updateAllCitation } = exportsFor(doc);
		tauri.save.mockResolvedValue('/out/Chapter 2.pdf');

		await exports.pdf();

		expect(updateAllCitation.mock.invocationCallOrder[0]).toBeLessThan(
			flush.mock.invocationCallOrder[0]
		);
		expect(flush.mock.invocationCallOrder[0]).toBeLessThan(
			tauri.printToPdf.mock.invocationCallOrder[0]
		);
	});

	it('counts the pages again before printing, so every “of N” is current', async () => {
		const { exports, flush, dispatch, tr } = exportsFor(doc);
		tauri.save.mockResolvedValue('/out/Chapter 2.pdf');

		await exports.pdf();

		// A transaction that changes nothing, after the save and before the print.
		expect(dispatch).toHaveBeenCalledWith(tr);
		expect(flush.mock.invocationCallOrder[0]).toBeLessThan(dispatch.mock.invocationCallOrder[0]);
		expect(dispatch.mock.invocationCallOrder[0]).toBeLessThan(
			tauri.printToPdf.mock.invocationCallOrder[0]
		);
	});

	it('M5-4 AC-2: prints on the page box the editor draws, not the printer’s paper', async () => {
		const { exports } = exportsFor(doc);
		tauri.save.mockResolvedValue('/out/Chapter 2.pdf');

		await exports.pdf();

		// The default setup: Letter, paginated, so the box carries the margin.
		expect(tauri.printToPdf).toHaveBeenCalledWith({ widthIn: 8.5, heightIn: 11, marginIn: 0 });
	});

	it('never uses the print sheet', async () => {
		const print = vi.spyOn(window, 'print').mockImplementation(() => {});
		const { exports } = exportsFor(doc);
		tauri.save.mockResolvedValue('/out/Chapter 2.pdf');

		await exports.pdf();

		expect(print).not.toHaveBeenCalled();
		print.mockRestore();
	});

	it('UX-8: ends with a toast that shows the file in its folder', async () => {
		const { exports } = exportsFor(doc);
		tauri.save.mockResolvedValue('/out/Chapter 2.pdf');

		await exports.pdf();

		expect(lastToast()).toMatchObject({ kind: 'success', title: 'Exported Chapter 2.pdf' });
		lastToast().action.run();
		expect(tauri.reveal).toHaveBeenCalledWith('/out/Chapter 2.pdf');
	});

	it('does nothing when the dialog is cancelled', async () => {
		const { exports } = exportsFor(doc);
		tauri.save.mockResolvedValue(null);

		await exports.pdf();

		expect(tauri.printToPdf).not.toHaveBeenCalled();
		expect(tauri.writeFile).not.toHaveBeenCalled();
		expect(tauri.toast).not.toHaveBeenCalled();
	});

	it('does nothing with no document open', async () => {
		const { exports } = exportsFor(doc, null);

		await exports.pdf();

		expect(tauri.save).not.toHaveBeenCalled();
	});

	it('says so when the platform can’t print it, and writes nothing', async () => {
		const { exports } = exportsFor(doc);
		tauri.save.mockResolvedValue('/out/Chapter 2.pdf');
		tauri.printToPdf.mockRejectedValue(new Error('The PDF couldn’t be written: Printer not found'));

		await exports.pdf();

		expect(tauri.writeFile).not.toHaveBeenCalled();
		expect(tauri.errorToast).toHaveBeenCalledWith(
			'Couldn’t export the PDF',
			'The PDF couldn’t be written: Printer not found'
		);
	});
});
