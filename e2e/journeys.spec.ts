import {
	caretAtEnd,
	documentTab,
	expect,
	launch,
	openManuscript,
	openProject,
	replaceWord,
	test
} from './harness';
import type { Page } from '@playwright/test';

test('a first launch asks before anything is looked up online', async ({ page }) => {
	await launch(page, '?consent=unasked');

	const prompt = page.getByRole('dialog', { name: 'Look up citation details online?' });
	await expect(prompt).toBeVisible();
	await prompt.getByRole('button', { name: 'Stay offline' }).click();

	await expect(prompt).toBeHidden();
	await expect(page.getByRole('button', { name: /^Thesis/ })).toBeVisible();
});

test('open a project, then its manuscript', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	// The word count and save state are read from the document, so they prove
	// it loaded rather than merely that the editor mounted.
	await expect(page.getByText('Saved')).toBeVisible();
});

// M1a-1 AC-4, for M0-3: nothing is stored, and the editor still mounts and
// cites, in the bundled default style.
test('with no citation style stored, the editor mounts and cites', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	await expect(page.locator('.ProseMirror')).toContainText('(Vaswani, 2017)');
	const fake = await page.evaluate(() => [
		...(window.__ERTI_FAKE__?.stores.get('settings-store.json')?.keys() ?? [])
	]);
	expect(fake).not.toContain('cslXml');
});

// M6-8: the picker is a Combobox the manuscript drives. The caret stays in
// the text, and the manuscript says which source is active.
test('cite from the @ picker without leaving the keyboard', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	const editor = page.locator('.ProseMirror');
	const citations = editor.locator('[data-type="citation"]');
	const before = await citations.count();

	const paragraph = await caretAtEnd(page, 'Pre-trained bidirectional encoders');
	await page.keyboard.type(' @att');

	const picker = page.getByRole('listbox', { name: 'Citation suggestions' });
	const option = picker.getByRole('option', { name: /Attention Is All You Need/ });
	await expect(option).toBeVisible();
	await expect(editor).toHaveAttribute('aria-activedescendant', (await option.getAttribute('id'))!);

	await page.keyboard.press('Enter');
	await expect(option).toHaveAttribute('aria-selected', 'true');
	await expect(editor).toBeFocused();
	await page.keyboard.press('Tab');

	await expect(picker).toBeHidden();
	await expect(citations).toHaveCount(before + 1);
	await expect(editor).not.toHaveAttribute('aria-activedescendant');
	await expect(editor).not.toContainText('@att');
	await expect(paragraph).toContainText('wide range of tasks. (Vaswani, 2017)');
});

test('Escape closes the @ picker and gives the keys back to the manuscript', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	const editor = page.locator('.ProseMirror');
	await caretAtEnd(page, 'Pre-trained bidirectional encoders');
	await page.keyboard.type(' @att');
	const picker = page.getByRole('listbox', { name: 'Citation suggestions' });
	await expect(picker).toBeVisible();

	await page.keyboard.press('Escape');
	await expect(picker).toBeHidden();
	await expect(editor).not.toHaveAttribute('aria-expanded');
	await expect(editor).not.toHaveAttribute('aria-activedescendant');
	// Enter is the manuscript's again: a new paragraph, not a source chosen.
	const paragraphs = await editor.locator('p').count();
	await page.keyboard.press('Enter');
	await expect(editor.locator('p')).toHaveCount(paragraphs + 1);
});

// The same picker, opened on a citation to edit it. The fixture's citation
// has a bare id, as older documents stored one.
test('a citation opens the picker on its work, and Escape gives Enter back', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	const editor = page.locator('.ProseMirror');
	const citations = editor.locator('[data-type="citation"]');
	await citations.first().click();

	const picker = page.getByRole('listbox', { name: 'Citation suggestions' });
	await expect(picker.getByRole('option', { name: /Attention Is All You Need/ })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	await expect(editor).toHaveAttribute('aria-expanded', 'true');

	await page.keyboard.press('Escape');
	await expect(picker).toBeHidden();
	await expect(editor).not.toHaveAttribute('aria-expanded');
	const paragraphs = await editor.locator('p').count();
	await page.keyboard.press('Enter');
	await expect(editor.locator('p')).toHaveCount(paragraphs + 1);
	await expect(citations).toHaveCount(1);
});

test('each rail panel opens', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	await page.getByRole('button', { name: 'Outline' }).click();
	await expect(page.getByRole('navigation', { name: 'Document outline' })).toContainText(
		'Introduction'
	);

	// Following, the panel lists what's close to the paragraph the cursor is
	// in (M3-5), so the cursor goes to the one the marks are about.
	await page.locator('.ProseMirror p', { hasText: 'Sequence models built on recurrence' }).click();
	await page.getByRole('button', { name: 'Notes' }).click();
	await expect(page.getByRole('searchbox', { name: 'Search your notes' })).toBeVisible();
	await expect(page.getByText('Core claim; contrast with the RNN section')).toBeVisible();
	// Each mark names its paper.
	await expect(page.getByText('· vaswani-2017.pdf').first()).toBeVisible();
	await expect(page.getByText('unknown paper')).toHaveCount(0);

	await page.getByRole('button', { name: 'Sources' }).click();
	await expect(page.getByRole('heading', { name: 'Sources (3)' })).toBeVisible();

	await page.getByRole('button', { name: 'Files' }).click();
	await expect(page.getByText('papers')).toBeVisible();
});

test('settings open and close', async ({ page }) => {
	await launch(page);
	await openProject(page);

	await page.getByRole('button', { name: 'Settings' }).click();
	const settings = page.getByRole('dialog', { name: 'Settings' });
	await expect(settings).toBeVisible();

	for (const tab of ['Citations', 'Reading', 'Page setup', 'Appearance', 'General']) {
		await settings.getByRole('tab', { name: tab }).click();
		await expect(settings.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
	}

	await settings.getByRole('button', { name: 'Close settings' }).click();
	await expect(settings).toBeHidden();
});

// M1a-12 AC-5
test('the log folder opens from Settings', async ({ page }) => {
	await launch(page);
	await openProject(page);

	await page.getByRole('button', { name: 'Settings' }).click();
	const settings = page.getByRole('dialog', { name: 'Settings' });
	await settings.getByRole('button', { name: 'Open log folder' }).click();

	await expect
		.poll(() => page.evaluate(() => window.__ERTI_FAKE__!.calls.map((c) => c.cmd)))
		.toContain('open_log_folder');
});

// M1a-12 AC-3
test('an error nothing caught is said once, and logged', async ({ page, errors }) => {
	// Thrown on purpose, so not the journey's failure.
	errors.expected.push(/The outline lost its place/);
	await launch(page);
	await openProject(page);

	// Thrown twice from outside any handler, as a bug in a redraw would be.
	await page.evaluate(() => {
		for (let i = 0; i < 2; i++) {
			setTimeout(() => {
				throw new Error('The outline lost its place');
			});
		}
	});

	const toast = page.getByText(
		'Something went wrong: The outline lost its place. Details are in the log.'
	);
	await expect(toast).toHaveCount(1);
	const logged = () =>
		page.evaluate(() =>
			window.__ERTI_FAKE__!.logs.filter((l) => l.message.includes('The outline lost its place'))
		);
	await expect.poll(async () => (await logged()).length).toBe(1);
	expect((await logged())[0].message).toMatch(/^Uncaught error: Error: The outline lost its place/);
});

// M1a-8 AC-6, UX-12
test('a co-author’s citation renders from the manuscript, and can be kept', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);
	// Chapters switch from the document bar.
	await documentTab(page, 'Shared chapter').click();

	// Rendered from the file's own sources, dotted, not an error.
	const away = page.locator('.ProseMirror [data-type="citation"][data-away]');
	await expect(away).toContainText('Kuhn');

	await away.hover();
	const tip = page.getByRole('dialog', { name: 'Source from the manuscript' });
	await expect(tip).toContainText('From the manuscript: not in your library');
	await tip.getByRole('button', { name: 'Add to library' }).click();

	// Now the library's own, so no longer marked.
	await expect(page.getByText('Added to your library.')).toBeVisible();
	await expect(away).toHaveCount(0);
	await expect(page.locator('.ProseMirror [data-type="citation"]')).toContainText('Kuhn');
});

// M1b-5, UX-2
test('a book with no PDF can be entered by hand, and joins the project', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await page.getByRole('button', { name: 'Sources' }).click();
	await expect(page.getByRole('heading', { name: 'Sources (3)' })).toBeVisible();

	// M1b-5 AC-1: kind first, then that kind's fields, the required ones marked.
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: /Enter details…/ }).click();
	const sidebar = page.getByRole('complementary', { name: 'New source' });
	await sidebar.getByRole('button', { name: 'Kind of source' }).click();
	await page.getByRole('option', { name: 'Book', exact: true }).click();
	await sidebar.getByRole('textbox', { name: 'Title (required)' }).fill('Orality and Literacy');
	await sidebar.getByRole('textbox', { name: 'Publisher' }).fill('Methuen');
	await sidebar.getByRole('textbox', { name: 'Date', exact: true }).fill('1982');
	await sidebar.getByRole('button', { name: 'Add a person' }).click();
	await sidebar.getByRole('textbox', { name: 'Family name' }).fill('Ong');
	await sidebar.getByRole('textbox', { name: 'Given names' }).fill('Walter J.');
	await sidebar.getByRole('button', { name: 'Add to library' }).click();

	// M1b-5 AC-2: in the library and this project.
	await expect(
		page.getByText('Added “Orality and Literacy” to your library and this project.')
	).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Sources (4)' })).toBeVisible();
	const row = page.getByRole('button', { name: /^Book Orality and Literacy/ });
	await expect(row).toContainText('Ong, Walter J.');
	// M1b-5 AC-4: beside the row, with the action that gives it one.
	await expect(page.getByText('No file')).toBeVisible();
	await expect(
		page.getByRole('button', { name: 'Attach PDF to Orality and Literacy' })
	).toBeAttached();

	const added = await page.evaluate(() =>
		[...window.__ERTI_FAKE__!.state.library.values()].find((s) => s.csl_json?.includes('Orality'))
	);
	expect(added?.sha256).toMatch(/^erti:[0-9a-f-]{36}$/);
	expect(added?.resolved_via).toBe('by-hand');
});

// M1b-6, UX-2
test('a DOI is looked up and added, and one in the library already opens it', async ({ page }) => {
	// doi.org answered here: nothing leaves the machine, and nothing else is asked.
	const asked: string[] = [];
	await page.route(/^https:\/\/(doi\.org|api\.crossref\.org)\//, (route) => {
		const url = route.request().url();
		asked.push(url);
		// Anything else, such as the project's unread scan searched for now that
		// lookups are on, finds nothing citable.
		if (url !== 'https://doi.org/10.1038/nature14539') {
			return route.fulfill({
				headers: { 'access-control-allow-origin': '*' },
				json: { message: { items: [] } }
			});
		}
		return route.fulfill({
			headers: { 'access-control-allow-origin': '*' },
			json: {
				type: 'article-journal',
				title: 'Deep learning',
				DOI: '10.1038/nature14539',
				author: [{ family: 'LeCun', given: 'Yann' }],
				issued: { 'date-parts': [[2015]] },
				reference: [{ key: 'ref1' }]
			}
		});
	});
	await launch(page, '?consent=granted');
	await openProject(page);
	await page.getByRole('button', { name: 'Sources' }).click();
	await expect(page.getByRole('heading', { name: 'Sources (3)' })).toBeVisible();

	// M1b-6 AC-1: looked up at doi.org, then in the library and this project.
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: /From a DOI…/ }).click();
	const dialog = page.getByRole('dialog', { name: 'Add from a DOI' });
	await dialog.getByRole('textbox', { name: 'DOI' }).fill('https://doi.org/10.1038/nature14539');
	await dialog.getByRole('button', { name: 'Look up' }).click();

	await expect(
		page.getByText('Added “Deep learning” to your library and this project.')
	).toBeVisible();
	await expect(dialog).toBeHidden();
	await expect(page.getByRole('heading', { name: 'Sources (4)' })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Paper Deep learning/ })).toContainText('LeCun');
	await expect(page.getByRole('complementary', { name: 'Edit source' })).toBeVisible();
	const added = await page.evaluate(() =>
		[...window.__ERTI_FAKE__!.state.library.values()].find((s) => s.doi?.includes('nature'))
	);
	expect(added).toMatchObject({ doi: '10.1038/nature14539', resolved_via: 'manual' });
	expect(added?.sha256).toMatch(/^erti:[0-9a-f-]{36}$/);
	expect(JSON.parse(added!.csl_json!)).not.toHaveProperty('reference');
	expect(asked.filter((url) => url.includes('nature14539'))).toHaveLength(1);

	// M1b-6 AC-3: the same DOI, in another case, opens it instead of adding it.
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: /From a DOI…/ }).click();
	await dialog.getByRole('textbox', { name: 'DOI' }).fill('10.1038/NATURE14539');
	await dialog.getByRole('textbox', { name: 'DOI' }).press('Enter');
	await expect(page.getByText('“Deep learning” is in this project already.')).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Sources (4)' })).toBeVisible();
	expect(asked.filter((url) => url.includes('nature14539'))).toHaveLength(1);
});

// M1b-6 AC-2, UX-2
test('with lookups off, a DOI is entered by hand, filled in', async ({ page }) => {
	const asked: string[] = [];
	page.on('request', (request) => {
		if (/doi\.org|crossref/.test(request.url())) asked.push(request.url());
	});
	await launch(page);
	await openProject(page);
	await page.getByRole('button', { name: 'Sources' }).click();

	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: /From a DOI…/ }).click();
	const dialog = page.getByRole('dialog', { name: 'Add from a DOI' });
	await expect(dialog).toContainText('Online lookups are off.');
	await expect(dialog.getByRole('button', { name: 'Look up' })).toHaveCount(0);
	await dialog.getByRole('textbox', { name: 'DOI' }).fill('doi:10.1038/nature14539');
	await dialog.getByRole('button', { name: 'Enter details' }).click();

	const sidebar = page.getByRole('complementary', { name: 'New source' });
	await expect(sidebar).toContainText('DOI 10.1038/nature14539, with no file');
	await sidebar.getByRole('button', { name: 'Kind of source' }).click();
	await page.getByRole('option', { name: 'Journal Article', exact: true }).click();
	await expect(sidebar.getByRole('textbox', { name: 'DOI', exact: true })).toHaveValue(
		'10.1038/nature14539'
	);
	await sidebar
		.getByRole('textbox', { name: 'Title (required)', exact: true })
		.fill('Deep learning');
	await sidebar.getByRole('textbox', { name: 'Publication Title (required)' }).fill('Nature');
	await sidebar.getByRole('button', { name: 'Add to library' }).click();

	await expect(page.getByRole('heading', { name: 'Sources (4)' })).toBeVisible();
	const added = await page.evaluate(() =>
		[...window.__ERTI_FAKE__!.state.library.values()].find((s) => s.doi?.includes('nature'))
	);
	expect(added).toMatchObject({ doi: '10.1038/nature14539', resolved_via: 'by-hand' });
	expect(asked).toEqual([]);
});

// M1b-7, UX-2 and UX-3
// M1b-9 AC-1, AC-4, AC-6, UX-6
test('a bibliography is previewed against the library, then imported into the project', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	await page.evaluate(() => {
		const fake = window.__ERTI_FAKE__!;
		// Zotero keeps its PDFs outside the project, where Erti hasn't been shown.
		const paper = [...fake.files.keys()].find((p) => p.endsWith('vaswani-2017.pdf'))!;
		fake.files.set('/fake/home/Zotero/storage/AB12/ong.pdf', fake.files.get(paper)!);
		fake.files.set(
			'/fake/home/Zotero/library.bib',
			`@inproceedings{devlin2019,
  title = {{BERT}: Pre-training of Deep Bidirectional Transformers for Language Understanding},
  author = {Devlin, Jacob},
  year = {2019},
  doi = {https://doi.org/10.18653/V1/N19-1423}
}

@inproceedings{vaswani2017,
  title = {Attention is all you need},
  author = {Vaswani, Ashish and Shazeer, Noam},
  year = {2017}
}

@book{ong1982,
  title = {Orality and Literacy},
  author = {Ong, Walter J.},
  publisher = {Methuen},
  year = {1982},
  file = {Full Text:storage/AB12/ong.pdf:application/pdf}
}

@article{lecun2015,
  title = {Deep learning},
  author = {LeCun, Yann and Bengio, Yoshua and Hinton, Geoffrey},
  journal = {Nature},
  year = {2015},
  doi = {10.1038/nature14539},
  file = {:/fake/home/Zotero/storage/CD34/lecun.pdf:PDF}
}

@misc{untitled,
  author = {Nobody},
  year = {2001}
}
`
		);
		fake.dialogAnswers.push('/fake/home/Zotero/library.bib', '/fake/home/Zotero');
	});
	await page.getByRole('button', { name: 'Sources' }).click();
	await expect(page.getByRole('heading', { name: 'Sources (3)' })).toBeVisible();

	// AC-1, AC-4: what's new and what the library has, before anything is written.
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: /Import a bibliography…/ }).click();
	const dialog = page.getByRole('dialog', { name: 'Import library.bib' });
	await expect(dialog.getByTestId('import-summary')).toHaveText(
		'5 entries · 2 new · 2 already in your library (matched by DOI or title) · 2 PDFs not found · 1 unreadable'
	);
	await expect(
		dialog.getByRole('list', { name: 'Couldn’t read' }).getByRole('listitem')
	).toHaveText([/untitled, line \d+: It has no title\./]);
	// AC-4: the PDFs it names, looked for again once Erti is shown their folder.
	await expect(
		dialog.getByRole('list', { name: 'PDFs not found' }).getByRole('listitem')
	).toHaveText([
		'/fake/home/Zotero/storage/AB12/ong.pdf',
		'/fake/home/Zotero/storage/CD34/lecun.pdf'
	]);
	await dialog.getByRole('button', { name: 'Choose folder…' }).click();
	await expect(dialog.getByTestId('import-summary')).toHaveText(
		'5 entries · 2 new · 2 already in your library (matched by DOI or title) · 1 with a PDF that will be attached · 1 PDF not found · 1 unreadable'
	);
	await expect(
		dialog.getByRole('list', { name: 'PDFs not found' }).getByRole('listitem')
	).toHaveText(['/fake/home/Zotero/storage/CD34/lecun.pdf']);
	const before = await page.evaluate(() => window.__ERTI_FAKE__!.state.library.size);
	expect(before).toBe(3);

	// AC-6: written, into the project as asked, and listed as imported just now.
	await dialog.getByRole('checkbox', { name: 'Also add them to this project' }).click();
	await dialog.getByRole('button', { name: 'Import 2' }).click();
	await expect(
		page.getByText(
			'Imported 2 sources into your library and this project. Attached 1 PDF, which Erti is reading now.'
		)
	).toBeVisible();
	await expect(dialog).toBeHidden();
	await expect(page.getByRole('heading', { name: 'Sources (5)' })).toBeVisible();
	await expect(page.getByText('Imported just now')).toBeVisible();
	await expect(page.getByRole('button', { name: /^Book Orality and Literacy/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Paper Deep learning/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /Attention Is All You Need/ })).toHaveCount(0);
	const imported = await page.evaluate(() =>
		[...window.__ERTI_FAKE__!.state.library.values()].filter((s) => s.resolved_via === 'import')
	);
	expect(imported.map((s) => [s.zotero_type, s.doi])).toEqual([
		['book', null],
		['journalArticle', '10.1038/nature14539']
	]);

	// AC-4: the PDF is the book's file, read as a scan reads it.
	await expect(page.getByText('ong.pdf processed successfully')).toBeVisible();
	await expect(page.getByText('ong.pdf', { exact: true })).toBeVisible();
	const ong = imported.find((s) => s.zotero_type === 'book')!.sha256;
	const aliases = await page.evaluate(() =>
		Object.fromEntries(window.__ERTI_FAKE__!.state.aliases)
	);
	expect(Object.values(aliases)).toContain(ong);

	await page.getByRole('button', { name: 'Clear filter' }).click();
	await expect(page.getByRole('button', { name: /Attention Is All You Need/ })).toBeVisible();
});

test('a PDF attached to a source is read, and its File tab says where it lives', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	// A book entered by hand, and two PDFs of it outside the project folder.
	await page.evaluate(() => {
		const fake = window.__ERTI_FAKE__!;
		fake.state.library.set('erti:ong', {
			sha256: 'erti:ong',
			file_name: '',
			path: null,
			csl_json: JSON.stringify({
				type: 'book',
				title: 'Orality and Literacy',
				author: [{ family: 'Ong', given: 'Walter J.' }]
			}),
			zotero_type: 'book',
			doi: null,
			resolved_via: 'by-hand',
			state: 'ready',
			last_error: null
		});
		fake.state.project.add('erti:ong');
		const paper = [...fake.files.keys()].find((p) => p.endsWith('vaswani-2017.pdf'))!;
		for (const name of ['ong-orality.pdf', 'ong-1982-scan.pdf']) {
			fake.files.set(`/fake/home/Downloads/${name}`, fake.files.get(paper)!);
		}
		fake.dialogAnswers.push(
			'/fake/home/Downloads/ong-orality.pdf',
			'/fake/home/Downloads/ong-1982-scan.pdf'
		);
	});

	await page.getByRole('button', { name: 'Sources' }).click();
	await expect(page.getByRole('heading', { name: 'Sources (4)' })).toBeVisible();

	// M1b-7 AC-1: from the row, read as a scan reads it, and the row follows.
	await page.getByRole('button', { name: /^Book Orality and Literacy/ }).hover();
	await page.getByRole('button', { name: 'Attach PDF to Orality and Literacy' }).click();
	await expect(page.getByText('ong-orality.pdf processed successfully')).toBeVisible();
	await expect(page.getByText('ong-orality.pdf', { exact: true })).toBeVisible();
	await expect(page.getByText('· Reading…')).toHaveCount(0);
	// The file is the book, not a fifth source.
	await expect(page.getByRole('heading', { name: 'Sources (4)' })).toBeVisible();
	const aliases = await page.evaluate(() =>
		Object.fromEntries(window.__ERTI_FAKE__!.state.aliases)
	);
	expect(Object.values(aliases)).toContain('erti:ong');

	// M1b-7 AC-3: where it lives, with Show in folder.
	await page.getByRole('button', { name: /^Book Orality and Literacy/ }).click();
	const sidebar = page.getByRole('complementary', { name: 'Edit source' });
	await sidebar.getByRole('tab', { name: 'File' }).click();
	await expect(sidebar.getByText('/fake/home/Downloads/ong-orality.pdf')).toBeVisible();
	await sidebar.getByRole('button', { name: 'Show in folder' }).click();
	await expect
		.poll(() => page.evaluate(() => window.__ERTI_FAKE__!.opened))
		.toContain('/fake/home/Downloads/ong-orality.pdf');

	// M1b-7 AC-2: a second file of the same work.
	await sidebar.getByRole('button', { name: 'Attach another…' }).click();
	await expect(sidebar.getByText('/fake/home/Downloads/ong-1982-scan.pdf')).toBeVisible();
	await expect(sidebar.getByRole('button', { name: 'Open' })).toHaveCount(2);
	await expect(page.getByRole('heading', { name: 'Sources (4)' })).toBeVisible();

	// M1b-7 AC-3: Open shows it in a tab, leaving the Sources view.
	await sidebar
		.getByRole('listitem')
		.filter({ hasText: 'ong-orality.pdf' })
		.getByRole('button', { name: 'Open' })
		.click();
	await expect(page.getByRole('heading', { name: /Sources/ })).toHaveCount(0);
	await expect(page.getByRole('tab', { name: /ong-orality\.pdf/ })).toBeVisible();
});

// M1b-4, UX-4
test('removing a source asks first, and its citations then render from the manuscript', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	// Chapter 1 is from before 1.0, so it carries no copy of what it cites:
	// removal has to give it one first, or its citation turns into an error.
	const chapter = () =>
		page.evaluate(() => {
			const files = window.__ERTI_FAKE__!.files;
			const path = [...files.keys()].find((p) => p.endsWith('Chapter 1.erti.json'))!;
			return { text: files.get(path) as string, backup: files.has(`${path}.format0.bak`) };
		});
	expect((await chapter()).text).not.toContain('"erti"');

	await page.getByRole('button', { name: 'Sources' }).click();
	await page.getByRole('button', { name: /Attention Is All You Need/ }).click();
	const sidebar = page.getByRole('complementary', { name: 'Edit source' });
	await sidebar.getByRole('button', { name: 'Remove from library…' }).click();

	// M1b-4 AC-1: what it touches, before anything happens.
	const dialog = page.getByRole('dialog', {
		name: 'Remove “Attention Is All You Need” from your library?'
	});
	// The planted chapter (M4 Verify) cites it too.
	await expect(dialog).toContainText('Cited 2 times in Chapter 1 and Planted in this project.');
	await expect(dialog).toContainText(/\d+ highlights? will be deleted\./);
	await expect(dialog).toContainText('It’s in this project’s folder');
	await dialog.getByRole('button', { name: 'Remove' }).click();

	// M1b-4 AC-4
	await expect(
		page.getByText('Removed. You can restore it from a library backup in Settings › Library.')
	).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Sources (2)' })).toBeVisible();
	await expect(sidebar).toBeHidden();

	// M1b-4 AC-2: its marks went with it.
	await page.getByRole('button', { name: 'Notes' }).click();
	await expect(page.getByText('· vaswani-2017.pdf')).toHaveCount(0);

	// M1b-4 AC-3: dotted, from the chapter's own copy, not an error. The copy
	// was written by the removal, with the pre-1.0 file kept beside it.
	const carried = await chapter();
	expect(JSON.parse(carried.text).erti.format).toBe(1);
	expect(carried.backup).toBe(true);
	// The chapter is still open in its tab, and is read again as the editor returns.
	await page.getByRole('button', { name: 'Files' }).click();
	await expect(page.locator('.ProseMirror')).toContainText('Attention in Low-Resource Translation');
	const away = page.locator('.ProseMirror [data-type="citation"][data-away]');
	await expect(away).toContainText('Vaswani');
});

// After M1b-4 (#222): a reader left open on a removed source would go on
// offering to save marks the library can no longer take.
test('removing a source closes its PDF, and leaves the manuscript open', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	await page.getByText('papers', { exact: true }).click();
	await page.getByText('vaswani-2017.pdf').click();
	await expect(page.getByText('Sample Paper for the Erti Harness').first()).toBeVisible();
	const tabs = page.getByRole('tablist', { name: 'Open files' });
	await expect(tabs.getByRole('tab', { name: /^vaswani-2017/ })).toBeVisible();

	await page.getByRole('button', { name: 'Sources' }).click();
	await page.getByRole('button', { name: /Attention Is All You Need/ }).click();
	await page.getByRole('button', { name: 'Remove from library…' }).click();
	await page
		.getByRole('dialog', { name: /^Remove “Attention/ })
		.getByRole('button', { name: 'Remove' })
		.click();
	await expect(page.getByRole('heading', { name: 'Sources (2)' })).toBeVisible();

	await page.getByRole('button', { name: 'Files' }).click();
	await expect(tabs.getByRole('tab', { name: /^vaswani-2017/ })).toHaveCount(0);
	await expect(page.getByText('Sample Paper for the Erti Harness')).toHaveCount(0);
	await expect(tabs.getByRole('tab', { name: /Chapter 1/ })).toBeVisible();
	await expect(page.locator('.ProseMirror')).toContainText('Attention in Low-Resource Translation');
});

// M1a-8 AC-1, AC-7
test('saving a chapter from before 1.0 upgrades it, and keeps the old file beside it', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	await page.locator('.ProseMirror').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' More.');

	// "Saved" shows before the edit too; wait for the file itself to change.
	await expect
		.poll(() =>
			page.evaluate(() => {
				const files = window.__ERTI_FAKE__!.files;
				const path = [...files.keys()].find((p) => p.endsWith('Chapter 1.erti.json'))!;
				return (files.get(path) as string).includes('"erti"');
			})
		)
		.toBe(true);

	const written = await page.evaluate(() => {
		const files = window.__ERTI_FAKE__!.files;
		const path = [...files.keys()].find((p) => p.endsWith('Chapter 1.erti.json'))!;
		return {
			file: JSON.parse(files.get(path) as string),
			backup: files.has(`${path}.format0.bak`)
		};
	});
	expect(written.file.type).toBe('doc');
	expect(written.file.erti.format).toBe(1);
	// The one work Chapter 1 cites travels with it.
	expect(Object.keys(written.file.erti.sources)).toHaveLength(1);
	expect(written.backup).toBe(true);
});

// Opening isn't citing: a manuscript without a reference list keeps it that
// way, however long it's open. An update fired while the editor was being set
// up once looked like the first citation arriving, and brought one in.
test('opening a manuscript with no reference list leaves it without one', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	await expect(page.locator('.ProseMirror')).toContainText('(Vaswani, 2017)');
	// Past the project's scan too, which reloads the sources and re-renders.
	await expect(page.getByText('scan-chapter.pdf processed successfully')).toBeVisible();
	await page.waitForTimeout(500);
	await expect(page.locator('.ProseMirror [data-type="bibliography"]')).toHaveCount(0);
});

// M1a-8 AC-4: read-only belongs to the file from a newer Erti, not to whatever
// is opened after it. A new document once stayed read-only under that file's
// banner.
test('a new document after one from a newer Erti can be written in', async ({ page }) => {
	await launch(page);
	await page.waitForFunction(() => window.__ERTI_FAKE__ !== undefined);
	await page.evaluate(() => {
		const files = window.__ERTI_FAKE__!.files;
		const chapter = [...files.keys()].find((p) => p.endsWith('/Chapter 1.erti.json'))!;
		const away = 'e'.repeat(64);
		files.set(
			chapter.replace('Chapter 1', 'Future chapter'),
			JSON.stringify({
				type: 'doc',
				content: [
					{
						type: 'paragraph',
						content: [
							{ type: 'text', text: 'Written later ' },
							{ type: 'citation', attrs: { id: JSON.stringify([away]) } }
						]
					}
				],
				erti: {
					format: 99,
					savedWith: '9.0.0',
					sources: {
						[away]: { id: away, type: 'book', title: 'Later', author: [{ family: 'Later' }] }
					}
				}
			})
		);
	});
	await openProject(page);
	await openManuscript(page);

	await documentTab(page, 'Future chapter').click();
	const banner = page.getByText('This document was saved by a newer Erti.');
	await expect(banner).toBeVisible();
	await expect(page.locator('.ProseMirror')).toHaveAttribute('contenteditable', 'false');

	await page.getByRole('button', { name: '+ New' }).click();
	await page.getByRole('textbox', { name: 'Name for the new document' }).fill('Chapter two');
	await page.keyboard.press('Enter');
	await expect(documentTab(page, 'Chapter two')).toHaveAttribute('aria-selected', 'true');

	await expect(banner).toBeHidden();
	const editor = page.locator('.ProseMirror');
	await expect(editor).toHaveAttribute('contenteditable', 'true');
	await editor.click();
	await page.keyboard.type('A fresh start.');
	await expect(editor).toContainText('A fresh start.');
});

// M1c-2 AC-1, AC-3: the Menu primitive, open in a real browser. jsdom can't
// position it, so its component test can't see it on screen.
test('the text-style menu opens from the keyboard and makes a heading', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	// Whichever paragraph the cursor ends up in: under load the document can
	// still be settling when the click lands, and the menu is what's tested.
	const headings = page.locator('.ProseMirror h2');
	await expect(headings).toHaveCount(1);
	await page.locator('.ProseMirror p').first().click();
	await page.getByRole('button', { name: 'Text style' }).focus();
	await page.keyboard.press('Enter');
	const menu = page.getByRole('menu');
	await expect(menu).toBeVisible();
	await expect(menu.getByRole('menuitem')).toHaveText(['Heading 1', 'Heading 2', 'Heading 3']);

	await menu.getByRole('menuitem', { name: 'Heading 2' }).click();
	await expect(menu).toBeHidden();
	await expect(headings).toHaveCount(2);
});

// M1c-3 AC-2, AC-3: Settings on the Dialog primitive. The trap measures what's
// tabbable, which only a browser with layout can show.
test('Settings keeps focus inside, and Escape gives it back to the Settings button', async ({
	page
}) => {
	await launch(page);
	await openProject(page);

	const opener = page.getByRole('button', { name: 'Settings' });
	await opener.click();
	const dialog = page.getByRole('dialog', { name: 'Settings' });
	await expect(dialog).toBeVisible();

	for (let i = 0; i < 40; i++) {
		await page.keyboard.press('Tab');
		const inside = await dialog.evaluate((node) => node.contains(document.activeElement));
		expect(inside, `Tab ${i + 1} left the dialog`).toBe(true);
	}

	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await expect(opener).toBeFocused();
});

test('a note on a source is written in its Notes tab, beside the marks on its PDF', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	await page.getByRole('button', { name: 'Sources' }).click();
	await page.getByRole('button', { name: /Attention Is All You Need/ }).click();
	const sidebar = page.getByRole('complementary', { name: 'Edit source' });

	// M1b-8 AC-1: the marks made in its PDF are counted and listed.
	await sidebar.getByRole('tab', { name: 'Notes (2)' }).click();
	const marks = sidebar.getByRole('region', { name: 'Marked in the PDF' });
	await expect(marks.getByRole('listitem')).toHaveCount(2);

	// M1b-8 AC-2: note, quote, page and label, saved with ⌘↩.
	await sidebar.getByRole('button', { name: 'New note' }).click();
	const form = sidebar.getByRole('form', { name: 'New note' });
	await form.getByRole('textbox', { name: /^Note/ }).fill('Attention replaces recurrence.');
	await form
		.getByRole('textbox', { name: /^Quote/ })
		.fill('dispensing with recurrence and convolutions entirely');
	await form.getByRole('textbox', { name: /^Page/ }).fill('1');
	await form.getByRole('button', { name: 'Label' }).click();
	await page.getByRole('option', { name: 'Evidence' }).click();
	await form.getByRole('textbox', { name: /^Page/ }).press('ControlOrMeta+Enter');

	await expect(form).toHaveCount(0);
	await expect(sidebar.getByRole('tab', { name: 'Notes (3)' })).toBeVisible();
	const note = sidebar.getByRole('list', { name: 'Notes' }).getByRole('listitem');
	await expect(note).toContainText('Evidence');
	await expect(note).toContainText('p. 1');
	await expect(note).toContainText('Attention replaces recurrence.');
	const kept = await page.evaluate(() => [...window.__ERTI_FAKE__!.state.sourceNotes.values()]);
	expect(kept).toEqual([
		expect.objectContaining({
			body: 'Attention replaces recurrence.',
			quote: 'dispensing with recurrence and convolutions entirely',
			page_label: '1',
			label_id: 'evidence'
		})
	]);

	// Changed, then deleted once asked.
	await note.getByRole('button', { name: 'Edit' }).click();
	const editing = sidebar.getByRole('form', { name: 'Change the note' });
	await editing.getByRole('textbox', { name: /^Note/ }).fill('Recurrence, gone.');
	await editing.getByRole('button', { name: 'Save' }).click();
	await expect(note).toContainText('Recurrence, gone.');
	await note.getByRole('button', { name: 'Edit' }).click();
	await sidebar.getByRole('button', { name: 'Delete' }).click();
	await page
		.getByRole('dialog', { name: 'Delete this note?' })
		.getByRole('button', { name: 'Delete' })
		.click();
	await expect(sidebar.getByRole('tab', { name: 'Notes (2)' })).toBeVisible();
});

// M1b-8 AC-3: from the Sources view, where the editor isn't, to the place the
// writer left off in the manuscript.
test('a note with a page cites its source at that page, where the writer left off', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);
	// The cursor at the start of the opening paragraph, not the end the editor opens at.
	const opening = page.locator('.ProseMirror p').first();
	await opening.click({ position: { x: 2, y: 2 } });
	await page.keyboard.press('Home');

	await page.getByRole('button', { name: 'Sources' }).click();
	await page.getByRole('button', { name: /Attention Is All You Need/ }).click();
	const sidebar = page.getByRole('complementary', { name: 'Edit source' });
	await sidebar.getByRole('tab', { name: /^Notes/ }).click();
	await sidebar.getByRole('button', { name: 'New note' }).click();
	await sidebar.getByRole('textbox', { name: /^Note/ }).fill('Eight heads.');
	await sidebar.getByRole('textbox', { name: /^Page/ }).fill('3');
	await sidebar.getByRole('textbox', { name: /^Page/ }).press('ControlOrMeta+Enter');

	await sidebar.getByRole('button', { name: 'Cite with p. 3' }).click();

	await expect(opening).toContainText('(Vaswani, 2017, p. 3) Sequence models built on recurrence');
	await expect(page.getByRole('heading', { name: /^Sources/ })).toHaveCount(0);
	// And the cursor after it, so the next words follow the citation: the
	// editor's own focus, a tick after it opens, once put the cursor back.
	await page.keyboard.type('Next.');
	await expect(opening).toContainText('(Vaswani, 2017, p. 3) Next.');

	// Kept in the file as the page, beside the work, not only as the words shown.
	const cited = () =>
		page.evaluate(() => {
			const files = window.__ERTI_FAKE__!.files;
			const path = [...files.keys()].find((p) => p.endsWith('Chapter 1.erti.json'))!;
			const opening = JSON.parse(files.get(path) as string).content[2].content;
			return opening.find((node: { type: string }) => node.type === 'citation').attrs;
		});
	await expect.poll(async () => (await cited()).locators).toBeTruthy();
	const { id, locators } = await cited();
	expect(Object.values(locators)).toEqual(['3']);
	expect(JSON.parse(id)).toEqual(Object.keys(locators));
});

test('a note on a source is found in the Notes panel, by its words and by its meaning', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	await page.getByRole('button', { name: 'Sources' }).click();
	await page.getByRole('button', { name: /Attention Is All You Need/ }).click();
	const sidebar = page.getByRole('complementary', { name: 'Edit source' });
	await sidebar.getByRole('tab', { name: /^Notes/ }).click();
	await sidebar.getByRole('button', { name: 'New note' }).click();
	await sidebar
		.getByRole('textbox', { name: /^Note/ })
		.fill('Heads attend to positions jointly, which recurrence cannot.');
	await sidebar.getByRole('textbox', { name: /^Page/ }).fill('4');
	await sidebar.getByRole('textbox', { name: /^Page/ }).press('ControlOrMeta+Enter');
	await expect(sidebar.getByRole('button', { name: 'Cite with p. 4' })).toBeVisible();

	await page.getByRole('button', { name: 'Notes', exact: true }).click();
	const search = page.getByRole('searchbox', { name: 'Search your notes' });
	await search.fill('recurrence cannot');
	await search.press('Enter');
	const found = page.getByText('Heads attend to positions jointly, which recurrence cannot.');
	await expect(found).toBeVisible();
	await expect(page.getByText('· Attention Is All You Need')).toBeVisible();
	await expect(page.getByText('· p. 4', { exact: true })).toBeVisible();

	// By meaning, which only finds it if saving the note prepared it.
	await search.fill('positions jointly');
	await page.getByRole('radio', { name: 'Meaning' }).click();
	await expect(found).toBeVisible();
	await expect(page.getByText('Nothing found by meaning.')).toHaveCount(0);
});

// M4-5 to M4-7, and the M4 Verify: the planted chapter, checked in the app.
test('the Check panel finds the planted chapter’s findings, shows one beside its source, and fixes one', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);
	await documentTab(page, 'Planted').click();
	await expect(page.locator('.ProseMirror')).toContainText('almost overnight');

	await page.getByRole('button', { name: 'Check' }).click();
	// Never on its own (AC-6).
	await expect(
		page.getByText('Check this document’s sentences against your library.')
	).toBeVisible();
	await page.getByRole('button', { name: 'Run check' }).click();

	// Three sources: the harness's PDFs are one sample file, read on opening the
	// project, so the scan with no details holds the same words as Vaswani.
	await expect(
		page.getByText(
			'5 sentences checked against 3 sources in your library and 2 other documents in this project.'
		)
	).toBeVisible();
	const group = (title: string) => page.getByRole('region', { name: title });
	await expect(group('Matches a source, no citation nearby')).toContainText('Vaswani 2017 · p. 1');
	await expect(group('Quoted, but the words differ from the source')).toContainText('source says');
	await expect(group('Cited to one source, matches another')).toContainText('cited to Devlin 2019');
	await expect(group('Reused from another document in this project')).toContainText('Chapter 1');

	// Chosen: that sentence alone is underlined, and the paper opens beside it.
	await group('Matches a source, no citation nearby')
		.getByRole('button', { name: /Attention-only models/ })
		.first()
		.click();
	await expect(page.locator('.erti-check-sentence')).toHaveCount(1);
	await expect(page.locator('.erti-check-sentence')).toContainText('almost overnight');
	await expect(page.getByRole('tab', { name: /vaswani-2017\.pdf/ })).toBeVisible();
	await expect(page.locator('.ProseMirror')).toBeVisible();

	// A fix checks the sentence again, and the finding clears (M4-6 AC-2).
	// Cited to Vaswani, the scan's copy of the words is explained too.
	await group('Matches a source, no citation nearby')
		.getByRole('button', { name: 'Cite', exact: true })
		.first()
		.click();
	await expect(group('Matches a source, no citation nearby')).toHaveCount(0);
	await expect(page.getByText('The document has changed since this check.')).toHaveCount(0);

	// Dismissed, it waits in its own group (M4-7 AC-3).
	await group('Reused from another document in this project')
		.getByRole('button', { name: 'Dismiss' })
		.click();
	await expect(page.getByRole('button', { name: 'Dismissed (1)' })).toBeVisible();

	// The writer's own edit makes it stale (AC-5).
	await replaceWord(page, 'entirely the writer', 'nothing', 'little');
	await expect(page.getByText('The document has changed since this check.')).toBeVisible();

	// A new document hasn't been checked: the last one's findings aren't its.
	await page.getByRole('button', { name: '+ New' }).click();
	await page.getByRole('textbox', { name: 'Name for the new document' }).fill('Chapter three');
	await page.keyboard.press('Enter');
	await expect(documentTab(page, 'Chapter three')).toHaveAttribute('aria-selected', 'true');
	await expect(
		page.getByText('Check this document’s sentences against your library.')
	).toBeVisible();
	await expect(page.getByText('The document has changed since this check.')).toHaveCount(0);
});

/** Chapter 1's snapshots on the fake disk, oldest first, with their labels. */
function chapterSnapshots(page: import('@playwright/test').Page) {
	return page.evaluate(() => {
		const files = window.__ERTI_FAKE__!.files;
		const dir = [...files.keys()]
			.find((p) => p.endsWith('/.erti/history/Chapter 1/snapshots.json'))!
			.replace('/snapshots.json', '');
		const index = JSON.parse(files.get(`${dir}/snapshots.json`) as string).snapshots;
		return [...files.keys()]
			.filter((p) => p.startsWith(`${dir}/2`))
			.sort()
			.map((p) => {
				const name = p.slice(dir.length + 1);
				return { name, text: files.get(p) as string, ...index[name] };
			});
	});
}

// M5-1 AC-2: a snapshot while writing (the newest is a day old), and on
// leaving the document; nothing for one opened and left unchanged.
test('writing keeps a snapshot, and so does closing the document after more', async ({ page }) => {
	// The page's clock, still running, so the ten-minute rule can be passed
	// without waiting it out.
	await page.clock.install();
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	// Opening saves the chapter in format 1, half a second after it shows, and
	// with the newest snapshot a day old that save keeps one. Typing raced it:
	// a sentence that arrived in time was folded into that save, one that
	// didn't missed the snapshot. So the opening save is waited for, and the
	// writing comes eleven minutes later.
	await expect
		.poll(async () => (await chapterSnapshots(page)).map((s) => s.trigger))
		.toEqual(['writing', 'close', 'writing']);
	expect((await chapterSnapshots(page))[2].words).toBe(39);
	await page.clock.fastForward('11:00');

	await page.locator('.ProseMirror').click();
	await page.keyboard.press('End');
	// One input, not a key at a time: the save after half a second's pause is
	// the one that takes the snapshot, and on a busy machine a pause between
	// keys would snapshot half a sentence.
	await page.keyboard.insertText(' A first new sentence.');
	await expect
		.poll(async () => (await chapterSnapshots(page)).map((s) => s.trigger))
		.toEqual(['writing', 'close', 'writing', 'writing']);
	const writing = (await chapterSnapshots(page)).at(-1)!;
	expect(writing.text).toContain('A first new sentence.');
	expect(writing.words).toBe(43);

	// Within ten minutes: saved, but no snapshot while writing.
	await page.keyboard.insertText(' And a second.');
	await expect
		.poll(() =>
			page.evaluate(() =>
				(
					window.__ERTI_FAKE__!.files.get(
						[...window.__ERTI_FAKE__!.files.keys()].find((p) => p.endsWith('/Chapter 1.erti.json'))!
					) as string
				).includes('And a second.')
			)
		)
		.toBe(true);
	expect(await chapterSnapshots(page)).toHaveLength(4);

	// Leaving it for another document keeps that on close.
	await documentTab(page, 'Planted').click();
	await expect
		.poll(async () => (await chapterSnapshots(page)).map((s) => s.trigger).at(-1))
		.toBe('close');
	expect((await chapterSnapshots(page)).at(-1)!.text).toContain('And a second.');
	await documentTab(page, 'Chapter 1').click();
	await documentTab(page, 'Planted').click();
	// A switch takes its close snapshot before the next document shows, so
	// once Planted is on screen any snapshot of Chapter 1 has been asked for.
	await expect(page.locator('.ProseMirror')).toContainText('almost overnight');
	expect(await chapterSnapshots(page)).toHaveLength(5);
});

// M5-1 AC-4, M5 Verify: restore yesterday's snapshot in the harness.
test('History shows yesterday’s version, and restoring it keeps today’s', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);
	const cut = 'Before attention-only models, low-resource translation relied on transfer';
	await expect(page.locator('.ProseMirror')).not.toContainText(cut);

	await page.getByRole('button', { name: 'Chapter 1 menu' }).click();
	await page.getByRole('menuitem', { name: 'History…' }).click();

	await expect(page.getByRole('heading', { name: 'History of Chapter 1' })).toBeVisible();
	// Opening the chapter saved it in format 1, and the newest snapshot was a
	// day old, so today's version is kept too, and shown first.
	const today = page.getByRole('region', { name: 'Today' });
	await expect(today.getByRole('button', { name: /while writing · −18 words/ })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(page.getByLabel('The snapshot, read-only')).not.toContainText(cut);
	const yesterday = page.getByRole('region', { name: 'Yesterday' });
	await yesterday.getByRole('button', { name: /on close · \+30 words/ }).click();
	await expect(page.getByLabel('The snapshot, read-only')).toContainText(cut);
	await expect(page.getByText(/^History uses \d+ KB$/)).toBeVisible();

	await page.getByRole('button', { name: 'Restore this version' }).click();
	await expect(
		page.getByText('Restored. Your previous version is saved as a snapshot.')
	).toBeVisible();
	await expect(page.locator('.ProseMirror')).toContainText(cut);

	// Today's version was already a snapshot (the restore kept no second copy
	// of the same bytes), so the restore can be undone from History.
	await page.getByRole('button', { name: 'Chapter 1 menu' }).click();
	await page.getByRole('menuitem', { name: 'History…' }).click();
	await today.getByRole('button', { name: /while writing · −18 words/ }).click();
	await expect(page.getByLabel('The snapshot, read-only')).not.toContainText(cut);
	await page.getByRole('button', { name: 'Back to the document' }).click();
	await expect(page.locator('.ProseMirror')).toContainText(cut);
});

// M5-7 AC-1, AC-2
test('the document menu renames a document with its history, copies it, and deletes it to the bin', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);
	const files = () => page.evaluate(() => [...window.__ERTI_FAKE__!.files.keys()]);
	const historyOf = (stem: string) => (path: string) => path.includes(`/.erti/history/${stem}/`);
	expect((await files()).some(historyOf('Chapter 1'))).toBe(true);

	await page.getByRole('button', { name: 'Chapter 1 menu' }).click();
	await expect(page.getByRole('menuitem')).toHaveText([
		'Rename…',
		'Duplicate',
		'History…',
		'Delete…'
	]);

	// Renamed in its tab, and never to another document's name.
	await page.getByRole('menuitem', { name: 'Rename…' }).click();
	const field = page.getByRole('textbox', { name: 'Name for Chapter 1' });
	await expect(field).toBeFocused();
	await page.keyboard.type('Planted');
	await expect(field).toHaveAccessibleDescription('A document called "Planted" is already here.');
	await field.fill('Introduction');
	await page.keyboard.press('Enter');
	await expect(documentTab(page, 'Introduction')).toHaveAttribute('aria-selected', 'true');
	await expect(
		page.getByRole('tablist', { name: 'Open files' }).getByRole('tab', { name: /Introduction/ })
	).toBeVisible();

	// Its history moved with it, and History finds it there.
	expect((await files()).some(historyOf('Chapter 1'))).toBe(false);
	expect((await files()).some(historyOf('Introduction'))).toBe(true);
	await page.getByRole('button', { name: 'Introduction menu' }).click();
	await page.getByRole('menuitem', { name: 'History…' }).click();
	await expect(page.getByRole('heading', { name: 'History of Introduction' })).toBeVisible();
	await expect(
		page.getByRole('region', { name: 'Yesterday' }).getByRole('button', { name: /on close/ })
	).toBeVisible();
	await page.getByRole('button', { name: 'Back to the document' }).click();

	// What's written next goes to the new name.
	await page.locator('.ProseMirror p').last().click();
	await page.keyboard.press('End');
	await page.keyboard.type(' Renamed.');
	await expect
		.poll(() =>
			page.evaluate(() =>
				[...window.__ERTI_FAKE__!.files].find(([p]) => p.endsWith('/Introduction.erti.json'))
			)
		)
		.toEqual([expect.any(String), expect.stringContaining('Renamed.')]);
	expect((await files()).some((p) => p.endsWith('/Chapter 1.erti.json'))).toBe(false);

	// A copy beside it, offered rather than opened.
	await page.getByRole('button', { name: 'Introduction menu' }).click();
	await page.getByRole('menuitem', { name: 'Duplicate' }).click();
	await expect(page.getByText('Made “Introduction copy”')).toBeVisible();
	await expect(documentTab(page, 'Introduction copy')).toHaveAttribute('aria-selected', 'false');
	await expect(documentTab(page, 'Introduction')).toHaveAttribute('aria-selected', 'true');

	// Deleted after asking: to the bin, its history kept.
	await page.getByRole('button', { name: 'Introduction menu' }).click();
	await page.getByRole('menuitem', { name: 'Delete…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Delete “Introduction”?' });
	await expect(dialog).toContainText('Its history stays with the project.');
	await dialog.getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByText('Moved “Introduction” to the bin')).toBeVisible();
	await expect(documentTab(page, 'Introduction')).toHaveCount(0);
	await expect(
		page.getByRole('tablist', { name: 'Documents' }).getByRole('tab', { selected: true })
	).toHaveCount(1);
	expect(
		await page.evaluate(() => window.__ERTI_FAKE__!.state.trashed.map((p) => p.split('/').pop()))
	).toEqual(['Introduction.erti.json']);
	expect((await files()).some(historyOf('Introduction'))).toBe(true);
	expect((await files()).some((p) => p.endsWith('/Introduction copy.erti.json'))).toBe(true);
});

test('find & replace finds the writer’s words, never a citation’s, and undoes in one step', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);
	const manuscript = page.locator('.ProseMirror');
	await expect(manuscript).toContainText('Vaswani');

	await manuscript.getByText('Pre-trained bidirectional').click();
	await page.keyboard.press('ControlOrMeta+f');
	const find = page.getByRole('textbox', { name: 'Find' });
	await expect(find).toBeFocused();
	const count = page.getByRole('search').getByRole('status');

	await find.fill('translation');
	await expect(count).toHaveText(/^[12] of 2$/);
	await expect(manuscript.locator('.erti-find-match')).toHaveCount(2);
	await page.keyboard.press('Enter');
	await expect(manuscript.locator('.erti-find-current')).toHaveCount(1);

	// The citation reads "Vaswani", but its words are the library's.
	await find.fill('Vaswani');
	await expect(count).toHaveText('No matches');

	await page.keyboard.press('ControlOrMeta+Alt+f');
	await find.fill('translation');
	await page.getByRole('textbox', { name: 'Replace with' }).fill('MT');
	await page.getByRole('button', { name: 'Replace all' }).click();
	await expect(count).toHaveText('Replaced 2');
	await expect(manuscript).toContainText('Attention in Low-Resource MT');
	await expect(manuscript).not.toContainText(/translation/i);

	await find.press('Escape');
	await expect(page.getByRole('search')).toBeHidden();
	await expect(manuscript.locator('.erti-find-match')).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+z');
	await expect(manuscript).toContainText('Attention in Low-Resource Translation');
	await expect(manuscript).toContainText('dominated machine translation');
});

test('the manuscript asks to be spellchecked', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	// M5-3 AC-1: whether the misspellings are then marked is the platform's,
	// and is checked by hand in the release matrix (AC-2).
	await expect(page.locator('.ProseMirror')).toHaveAttribute('spellcheck', 'true');
});

test('the Export menu writes a Word document where asked, and shows it in its folder', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);
	const path = '/fake/home/Documents/Thesis/Chapter 1.docx';
	await page.evaluate((answer) => window.__ERTI_FAKE__!.dialogAnswers.push(answer), path);

	// M5-6 AC-1: one menu, the check first and the formats after it.
	await page.getByRole('button', { name: 'Export' }).click();
	await expect(page.getByRole('menuitem')).toHaveText([
		'Check attribution first…',
		'PDF…',
		'Word document (.docx)…',
		'LaTeX bundle…'
	]);
	await page.getByRole('menuitem', { name: 'Word document (.docx)…' }).click();

	// M5-6 AC-2: said, and one click from the file.
	const toast = page
		.locator('[data-toasts]')
		.getByRole('status')
		.filter({ hasText: 'Exported Chapter 1.docx' });
	await expect(toast).toBeVisible();
	await toast.getByRole('button', { name: 'Show in folder' }).click();
	const fake = await page.evaluate((written) => {
		const backend = window.__ERTI_FAKE__!;
		const bytes = backend.files.get(written);
		return {
			opened: backend.opened,
			zip: bytes instanceof Uint8Array ? [bytes[0], bytes[1]] : null
		};
	}, path);
	expect(fake.opened).toContain(path);
	// A .docx is a zip: "PK".
	expect(fake.zip).toEqual([0x50, 0x4b]);
});

test('the Export menu writes a PDF where asked, on the page the editor draws', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);
	const path = '/fake/home/Documents/Thesis/Chapter 1.pdf';
	await page.evaluate((answer) => window.__ERTI_FAKE__!.dialogAnswers.push(answer), path);
	// The print sheet is never opened: it picks its own paper (M5-4 AC-2).
	await page.evaluate(() => {
		window.print = () => {
			throw new Error('the print sheet was opened');
		};
	});

	await page.getByRole('button', { name: 'Export' }).click();
	await page.getByRole('menuitem', { name: 'PDF…' }).click();

	// UX-8: said, and one click from the file.
	const toast = page
		.locator('[data-toasts]')
		.getByRole('status')
		.filter({ hasText: 'Exported Chapter 1.pdf' });
	await expect(toast).toBeVisible();
	await toast.getByRole('button', { name: 'Show in folder' }).click();
	const fake = await page.evaluate((written) => {
		const backend = window.__ERTI_FAKE__!;
		const bytes = backend.files.get(written);
		return {
			opened: backend.opened,
			text: bytes instanceof Uint8Array ? new TextDecoder().decode(bytes) : null
		};
	}, path);
	expect(fake.opened).toContain(path);
	// M5-4 AC-2: the default setup's sheet, Letter, with the margin left to
	// the page box.
	expect(fake.text).toMatch(/^%PDF-1\.7\n% sheet 8\.5x11in, margin 0in\n/);
});

/** Fifteen to twenty pages, by the fonts to hand: long enough that a fraction of a pixel a page would show. */
async function fillManuscript(page: Page) {
	await page.locator('.ProseMirror').evaluate((element) => {
		const sentence =
			'The rate of retreat depends on sediment supply as much as on storm frequency. ';
		const content: unknown[] = [];
		for (let section = 1; section <= 24; section++) {
			content.push({
				type: 'heading',
				attrs: { level: 2 },
				content: [{ type: 'text', text: `Section ${section}` }]
			});
			for (let paragraph = 0; paragraph < 5; paragraph++) {
				content.push({
					type: 'paragraph',
					content: [{ type: 'text', text: sentence.repeat(5) }]
				});
			}
		}
		// TipTap keeps the editor on its element.
		const { editor } = element as unknown as {
			editor: { commands: { setContent: (doc: unknown) => void } };
		};
		editor.commands.setContent({ type: 'doc', content });
	});
	await expect
		.poll(() => page.locator('.rm-page-break .rm-page-footer').count())
		.toBeGreaterThan(10);
}

/**
 * The manuscript through Chromium's print engine, which is WebView2's on
 * Windows, after the recount the export makes (`settle` in exports.ts): each
 * sheet's size, and each page number with its height on the sheet.
 */
async function printed(page: Page) {
	await page.locator('.ProseMirror').evaluate((element) => {
		const { editor } = element as unknown as {
			editor: { view: { dispatch: (tr: unknown) => void }; state: { tr: unknown } };
		};
		editor.view.dispatch(editor.state.tr);
	});
	const onScreen = await page.locator('.rm-page-break .rm-page-footer').count();
	await page.emulateMedia({ media: 'print' });
	// On the page box's own sheet, as src-tauri/src/pdf.rs asks WebView2 for it.
	const sheet = await page.locator('.ProseMirror').evaluate((element) => {
		const style = getComputedStyle(element);
		return {
			width: style.getPropertyValue('--rm-page-width'),
			height: style.getPropertyValue('--rm-page-height')
		};
	});
	const bytes = await page.pdf(sheet);
	await page.emulateMedia({ media: 'screen' });

	const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
	const pdf = await getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
	const sheets = [];
	for (let n = 1; n <= pdf.numPages; n++) {
		const sheet = await pdf.getPage(n);
		const { width, height } = sheet.getViewport({ scale: 1 });
		const { items } = await sheet.getTextContent();
		const lines = (items as { str: string; transform: number[] }[]).filter((i) => i.str.trim());
		const number = lines.find((line) => /^Page \d+ of \d+$/.test(line.str.trim()));
		sheets.push({
			width: Math.round(width),
			height: Math.round(height),
			number: number?.str.trim(),
			// PDF's origin is the foot of the sheet.
			numberAt: number?.transform[5],
			text: lines.map((line) => line.str).join(' '),
			// The text's left edge and its first baseline.
			left: Math.min(...lines.map((line) => line.transform[4])),
			top: Math.max(...lines.map((line) => line.transform[5]))
		});
	}
	return { onScreen, sheets };
}

/** How many lines of a paragraph print must keep together at a sheet's foot. */
async function orphansInPrint(page: Page) {
	await page.emulateMedia({ media: 'print' });
	const orphans = await page
		.locator('.ProseMirror p')
		.first()
		.evaluate((paragraph) => getComputedStyle(paragraph).orphans);
	await page.emulateMedia({ media: 'screen' });
	return orphans;
}

test('a PDF has a sheet for every page, each number at the foot of its own', async ({ page }) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);
	await fillManuscript(page);

	// M5-4 AC-1, through a real print engine: pages, running heads, and none of
	// the app. On Letter, then on A4, whose page box is a fraction off A4
	// (paper.ts says why) and whose sheet Chromium snaps to whole device dots.
	for (const [paper, size] of [
		['US Letter', [612, 792]],
		['A4', [596, 842]]
	] as const) {
		if (paper === 'A4') {
			await page.getByRole('button', { name: 'Settings' }).click();
			await page.getByRole('tab', { name: 'Page setup' }).click();
			await page.getByRole('radio', { name: /^A4/ }).click();
		}
		const { onScreen, sheets } = await printed(page);
		// The paginator has placed every line; the printer moves none.
		expect(await orphansInPrint(page)).toBe('1');

		expect(sheets.length, paper).toBe(onScreen);
		// In the foot of the sheet, below the text, wherever the footer's
		// padding puts it exactly.
		const foot = sheets[0].numberAt!;
		expect(foot, paper).toBeLessThan(108);
		sheets.forEach((sheet, index) => {
			expect([sheet.width, sheet.height], paper).toEqual(size);
			expect(sheet.number, `${paper}, sheet ${index + 1}`).toBe(`Page ${index + 1} of ${onScreen}`);
			// Where the first one is, to the point: nothing creeps.
			expect(sheet.numberAt!, `${paper}, sheet ${index + 1}`).toBeCloseTo(foot, 0);
		});
		expect(sheets[0].text).toContain('Section 1');
		for (const chrome of ['Chapter 1.erti.json', 'Export', 'Sources']) {
			expect(sheets.map((sheet) => sheet.text).join(' ')).not.toContain(chrome);
		}
	}

	// Pages off while writing: the PDF is still on sheets, each with the
	// margin once, from the sheet (Normal, an inch, 72pt).
	await page.getByRole('switch', { name: 'Show page breaks while writing' }).click();
	// A flowing column is the printer's to break, two lines at least.
	expect(await orphansInPrint(page)).toBe('2');
	const { sheets } = await printed(page);
	expect(sheets.length).toBeGreaterThan(1);
	for (const [index, sheet] of sheets.entries()) {
		expect(sheet.left, `sheet ${index + 1}`).toBeCloseTo(72, 0);
		// A line's baseline sits below its top: by most of 12pt, or of a
		// heading's larger type where a sheet opens with one.
		expect(sheet.height - sheet.top, `sheet ${index + 1}`).toBeGreaterThan(72);
		expect(sheet.height - sheet.top, `sheet ${index + 1}`).toBeLessThan(72 + 24);
	}
});

test('Check attribution first, from the Export menu, runs the check in its panel', async ({
	page
}) => {
	await launch(page);
	await openProject(page);
	await openManuscript(page);

	await page.getByRole('button', { name: 'Export' }).click();
	await page.getByRole('menuitem', { name: 'Check attribution first…' }).click();

	// Run, not just opened: choosing it was the asking (UX-7 AC-6).
	await expect(page.getByText(/sentences? checked against/)).toBeVisible();
});

test('the split between the manuscript and a paper is dragged, moved from the keyboard, and kept for the window', async ({
	page
}) => {
	await launch(page);
	await expect(page.getByRole('button', { name: /^Thesis/ })).toBeVisible();
	// This window's split as a session before left it (M5-9 AC-1: per window).
	await page.evaluate(() =>
		window.__ERTI_FAKE__!.stores.get('settings-store.json')!.set('splitRatio', { main: 0.4 })
	);
	await openProject(page);
	await openManuscript(page);
	await page.getByRole('button', { name: 'Split the view' }).click();

	const handle = page.getByRole('separator', { name: 'Resize the split' });
	await expect(handle).toHaveAttribute('aria-valuenow', '40');

	const widths = () =>
		handle.evaluate((h) =>
			[...h.parentElement!.children]
				.filter((c) => c !== h)
				.map((c) => c.getBoundingClientRect().width)
		);
	const saved = () =>
		page.evaluate(
			() =>
				(
					window.__ERTI_FAKE__!.stores.get('settings-store.json')!.get('splitRatio') as Record<
						string,
						number
					>
				).main
		);

	// Dragged as far right as it goes, the paper keeps 280 px (AC-1).
	const box = (await handle.boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(page.viewportSize()!.width - 2, box.y + box.height / 2, { steps: 8 });
	await page.mouse.up();
	const [, paper] = await widths();
	expect(paper).toBeGreaterThanOrEqual(280);
	expect(paper).toBeLessThan(282);
	expect(await saved()).toBeGreaterThan(0.6);

	// From the keyboard: Home to the other limit, then 2% at a time.
	await handle.focus();
	await page.keyboard.press('Home');
	const [manuscript] = await widths();
	expect(manuscript).toBeGreaterThanOrEqual(280);
	expect(manuscript).toBeLessThan(282);
	const least = Number(await handle.getAttribute('aria-valuenow'));
	await page.keyboard.press('ArrowRight');
	await expect(handle).toHaveAttribute('aria-valuenow', String(least + 2));

	// A double-click puts it back even, and that's what's kept.
	await handle.dblclick();
	await expect(handle).toHaveAttribute('aria-valuenow', '50');
	expect(await saved()).toBe(0.5);
});

test('the library is moved to a picked folder, backed up, and restored from a backup in Settings', async ({
	page
}) => {
	await launch(page);
	await expect(page.getByRole('button', { name: /^Thesis/ })).toBeVisible();
	await page.getByRole('button', { name: 'Settings' }).click();
	await page.getByRole('tab', { name: 'Library' }).click();
	const panel = page.getByRole('tabpanel', { name: 'Library' });
	await expect(panel.getByText('~/Erti/library.db')).toBeVisible();

	// M5-10 AC-1: moved, then open where it went.
	await page.evaluate(() => window.__ERTI_FAKE__!.dialogAnswers.push('/fake/home/Dropbox'));
	await panel.getByRole('button', { name: 'Move library…' }).click();
	await expect(panel.getByText('~/Dropbox/library.db')).toBeVisible();
	await expect(panel.getByText('~/Dropbox/backups')).toBeVisible();
	await expect(
		page.locator('[data-toasts]').getByText('Moved the library to ~/Dropbox/library.db')
	).toBeVisible();

	// M5-10 AC-2: backed up now, said in the last-backup line.
	await panel.getByRole('button', { name: 'Back up now' }).click();
	await expect(panel.getByText(/^Today, \d\d:\d\d · 7 daily and 4 weekly kept$/)).toBeVisible();

	// Restored from the day before's, which starts the window again and says so.
	await panel.getByRole('button', { name: 'Restore from a backup…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Restore from a backup' });
	await dialog.getByRole('radio', { name: /^Yesterday/ }).click();
	await dialog.getByRole('button', { name: 'Restore this backup' }).click();

	const restored = page
		.locator('[data-toasts]')
		.getByRole('status')
		.filter({ hasText: 'Restored your library from a backup' });
	await expect(restored).toBeVisible();
	await expect(restored).toContainText(/kept in the backup folder as library-replaced-/);
	await restored.getByRole('button', { name: 'Open backup folder' }).click();
	await expect
		.poll(() =>
			page.evaluate(() => window.__ERTI_FAKE__!.calls.some((c) => c.cmd === 'open_backup_folder'))
		)
		.toBe(true);
});

// M1b-11: a project made from Zotero, then kept in step with it.
test('a new project from Zotero: ticked, previewed, imported, then synced', async ({ page }) => {
	await launch(page, '?recents=none');
	await page.waitForFunction(() => window.__ERTI_FAKE__ !== undefined);
	await page.evaluate(() => window.__ERTI_FAKE__!.dialogAnswers.push('/fake/home/Documents'));

	await page.getByRole('button', { name: 'New project…' }).click();
	const dialog = page.getByRole('dialog', { name: 'New project' });
	await dialog.getByRole('textbox', { name: 'Name' }).fill('Social capital');
	await dialog.getByRole('button', { name: 'Choose…' }).click();
	await expect(dialog.getByText('Makes the folder “Social capital” there.')).toBeVisible();
	await dialog.getByRole('radio', { name: /From Zotero/ }).click();

	// AC-3, AC-4: Zotero's tree; a collection ticked whole, and one paper from another.
	const tree = dialog.getByRole('tree', { name: 'Zotero library' });
	await tree.getByRole('treeitem', { name: /^Thesis/ }).focus();
	await page.keyboard.press('Space');
	await tree.getByRole('treeitem', { name: /^Methods/ }).click();
	await tree.getByRole('treeitem', { name: /^Bowling Alone/ }).click();
	await expect(tree.getByRole('treeitem', { name: /^My Library/ })).toHaveAttribute(
		'aria-checked',
		'mixed'
	);

	// AC-5: what it comes to, before anything is written.
	await expect(dialog.getByTestId('zotero-summary')).toHaveText(
		'3 new works · 3 PDFs to attach · 1 PDF can’t be attached'
	);
	await dialog.getByRole('button', { name: 'Create project' }).click();

	// AC-1, AC-6: the project opens on its sources, their PDFs where Zotero keeps them.
	await expect(dialog).toBeHidden();
	await expect(page.getByText(/Imported 3 sources from Zotero/)).toBeVisible();
	await page.getByRole('button', { name: 'Sources' }).click();
	await expect(page.getByRole('heading', { name: 'Sources (3)' })).toBeVisible();
	const state = await page.evaluate(() => {
		const fake = window.__ERTI_FAKE__!;
		return {
			root: fake.state.root,
			attached: [...fake.state.library.values()]
				.map((s) => s.path)
				.filter((p) => p?.startsWith('/fake/home/Zotero/'))
				.sort()
		};
	});
	expect(state.root).toBe('/fake/home/Documents/Social capital');
	expect(state.attached).toEqual([
		'/fake/home/Zotero/storage/ATTACHA2/putnam-2000.pdf',
		'/fake/home/Zotero/storage/ATTACHB3/ostrom-1990.pdf',
		'/fake/home/Zotero/storage/ATTACHC4/fukuyama-1995.pdf'
	]);

	// AC-8: in step, nothing new yet; a paper added in Zotero is, and Sync brings it.
	const line = page.getByTestId('zotero-sync');
	// Bowling Alone is all of Methods, so ticking it ticked the collection.
	await expect(line).toContainText('Following Thesis, Methods in Zotero · nothing new');
	await page.evaluate(() =>
		window.__ERTI_FAKE__!.state.zotero.papers.push({
			library: 'user',
			key: 'NEWPAPR2',
			item_type: 'book',
			fields: [{ name: 'title', base: null, value: 'Making Democracy Work' }],
			creators: [
				{ creator_type: 'author', first_name: 'Robert D.', last_name: 'Putnam', single: false }
			],
			pdfs: [],
			in: ['CHAPTER2']
		})
	);
	await page.getByRole('button', { name: 'Files' }).click();
	await page.getByRole('button', { name: 'Sources' }).click();
	await expect(line).toContainText('1 new');
	await line.getByRole('button', { name: 'Sync' }).click();
	await expect(page.getByRole('heading', { name: 'Sources (4)' })).toBeVisible();
	await expect(line).toContainText('nothing new');
});
