/**
 * The page, as one description that both the screen and the printer read.
 *
 * This is the part that has to be ours. Pagination on screen is done by
 * measuring pixels; a PDF is produced by `@page`, which works in inches and
 * millimetres. If those two disagree the editor shows five pages and the
 * export has six — and the author finds out from a journal, not from us.
 *
 * So physical size is the source of truth and pixels are derived from it, at
 * the 96dpi the CSS pixel is defined against. The pagination library ships its
 * own constants, and US Letter there is 1060x818 where the true value is
 * 1056x816: four pixels a page, which is most of a line by page twenty.
 */

/** CSS defines one inch as exactly 96 pixels; a millimetre follows from that. */
const PX_PER_INCH = 96;
const PX_PER_MM = PX_PER_INCH / 25.4;

export type PaperId = 'letter' | 'a4' | 'legal';

export interface Paper {
	id: PaperId;
	label: string;
	/** The page at 96dpi, which is what on-screen pagination measures and what's printed. */
	widthPx: number;
	heightPx: number;
}

const inches = (n: number) => Math.round(n * PX_PER_INCH);

export const PAPERS: readonly Paper[] = [
	{
		id: 'letter',
		label: 'US Letter',
		widthPx: inches(8.5),
		heightPx: inches(11)
	},
	{
		id: 'a4',
		label: 'A4',
		/*
		 * 793.7x1122.5px, and not rounded to the nearest pixel (M5-4).
		 *
		 * Every print engine cuts the manuscript into sheets a page box high, so
		 * a box taller than the sheet spills onto the next one a page at a time.
		 * WebKit cuts at a whole pixel, and first scales the page to the sheet's
		 * width: so the height rounds down, to 1122, and the width up, to 794,
		 * which brings the cut to 1122.9 and the whole pixel it takes to 1122.
		 * Rounded the other way, page 100's number prints an inch and a half up
		 * the next sheet.
		 */
		widthPx: Math.ceil(210 * PX_PER_MM),
		heightPx: Math.floor(297 * PX_PER_MM)
	},
	{
		id: 'legal',
		label: 'US Legal',
		widthPx: inches(8.5),
		heightPx: inches(14)
	}
];

export const DEFAULT_PAPER: PaperId = 'letter';

export function paperById(id: string): Paper {
	return PAPERS.find((p) => p.id === id) ?? PAPERS[0];
}

/**
 * Margins, in inches because that is the unit every submission guideline uses.
 *
 * "One inch on all sides" is what journals ask for and what Word gives by
 * default, so a manuscript written here matches the one a co-author sends back.
 */
export type MarginId = 'narrow' | 'normal' | 'wide';

export interface Margins {
	id: MarginId;
	label: string;
	/** Inches. Uniform on all four sides, which is what guidelines specify. */
	inches: number;
}

export const MARGINS: readonly Margins[] = [
	{ id: 'narrow', label: 'Narrow', inches: 0.5 },
	{ id: 'normal', label: 'Normal', inches: 1 },
	{ id: 'wide', label: 'Wide', inches: 1.5 }
];

export const DEFAULT_MARGIN: MarginId = 'normal';

export function marginById(id: string): Margins {
	return MARGINS.find((m) => m.id === id) ?? MARGINS[1];
}

/**
 * What runs across the top and bottom of every page.
 *
 * Two slots a side, because that is what the underlying pagination supports and
 * what a manuscript actually needs: a running title on one side, a page number
 * on the other. `{page}` and `{total}` are substituted per page.
 */
export interface RunningHeads {
	headerLeft: string;
	headerRight: string;
	footerLeft: string;
	footerRight: string;
}

/**
 * Empty above, a page number below.
 *
 * Every submission guideline asks for a page number and none of them ask for
 * anything else, so that is the whole default. A running title is a per-journal
 * requirement rather than a general one, and an author name in the header is
 * the thing that breaks anonymised peer review — neither belongs in a default
 * someone has to notice and remove.
 */
export const DEFAULT_RUNNING_HEADS: RunningHeads = {
	headerLeft: '',
	headerRight: '',
	footerLeft: '',
	footerRight: 'Page {page} of {total}'
};

/**
 * Line spacing, which for a manuscript is a submission requirement.
 *
 * "Double-spaced throughout" is in the author guidelines of most journals that
 * still send papers out for review, because it leaves room to write between the
 * lines. It is not a typographic preference — a single-spaced submission comes
 * back unread — and until now there was no way to produce one here.
 */
export type SpacingId = 'single' | 'onehalf' | 'double';

export interface Spacing {
	id: SpacingId;
	label: string;
	/** Unitless, so it multiplies whatever size the manuscript is set in. */
	value: number;
	hint: string;
}

export const SPACINGS: readonly Spacing[] = [
	// Not 1: a manuscript set solid is unreadable on screen, and "single" in
	// Word has always meant roughly 1.15 rather than exactly the font size.
	{ id: 'single', label: 'Single', value: 1.15, hint: 'For reading and for a final PDF' },
	{ id: 'onehalf', label: '1.5', value: 1.5, hint: 'Common for theses' },
	{ id: 'double', label: 'Double', value: 2, hint: 'What most journals require' }
];

export const DEFAULT_SPACING: SpacingId = 'single';

export function spacingById(id: string): Spacing {
	return SPACINGS.find((s) => s.id === id) ?? SPACINGS[0];
}

export interface PageSetup {
	paper: PaperId;
	margin: MarginId;
	spacing: SpacingId;
	/** Pages as pages, rather than one unbroken scroll. */
	paginate: boolean;
	/**
	 * Leave the running heads off the first page.
	 *
	 * A title page carries no page number in any style guide, and a running head
	 * on it is the mark of a manuscript put together in a hurry.
	 */
	firstPageBare: boolean;
	runningHeads: RunningHeads;
}

export const DEFAULT_PAGE_SETUP: PageSetup = {
	paper: DEFAULT_PAPER,
	margin: DEFAULT_MARGIN,
	spacing: DEFAULT_SPACING,
	paginate: true,
	firstPageBare: false,
	runningHeads: DEFAULT_RUNNING_HEADS
};

/** Read a stored setup, keeping whatever is usable and defaulting the rest. */
export function normalisePageSetup(raw: Partial<PageSetup> | null | undefined): PageSetup {
	if (!raw || typeof raw !== 'object') return { ...DEFAULT_PAGE_SETUP };

	// Partial<RunningHeads> rather than RunningHeads: this is a file on disk that
	// can be hand-edited, so any of the four may be missing or the wrong type.
	const heads: Partial<RunningHeads> = raw.runningHeads ?? {};
	const text = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback);

	return {
		paper: paperById(String(raw.paper)).id,
		margin: marginById(String(raw.margin)).id,
		spacing: spacingById(String(raw.spacing)).id,
		// Only an explicit false turns pagination off, so a settings file written
		// before this existed still gets pages.
		paginate: raw.paginate !== false,
		// The opposite default: absent means "not asked for", and quietly removing
		// someone's page number from page one would be the surprising choice.
		firstPageBare: raw.firstPageBare === true,
		runningHeads: {
			headerLeft: text(heads.headerLeft, DEFAULT_RUNNING_HEADS.headerLeft),
			headerRight: text(heads.headerRight, DEFAULT_RUNNING_HEADS.headerRight),
			footerLeft: text(heads.footerLeft, DEFAULT_RUNNING_HEADS.footerLeft),
			footerRight: text(heads.footerRight, DEFAULT_RUNNING_HEADS.footerRight)
		}
	};
}

/**
 * The setup as the on-screen paginator wants it: pixels, all of them derived.
 *
 * `contentMargin` is deliberately zero. The vertical margin is already the
 * page's own, and adding a second one here is what makes the last line of a
 * page fall off the bottom of the printed sheet.
 */
export function toPixelConfig(setup: PageSetup) {
	const paper = paperById(setup.paper);
	const margin = Math.round(marginById(setup.margin).inches * PX_PER_INCH);

	return {
		pageWidth: paper.widthPx,
		pageHeight: paper.heightPx,
		marginTop: margin,
		marginBottom: margin,
		marginLeft: margin,
		marginRight: margin,
		contentMarginTop: 0,
		contentMarginBottom: 0
	};
}

/**
 * The same setup as printer instructions.
 *
 * Emitted into a live <style> element rather than written into the stylesheet,
 * because `@page` takes no custom properties: `size: var(--paper)` is not valid
 * CSS, which is why page size could not be a setting before.
 *
 * The size is the PDF's sheet, in the page box's own pixels rather than by
 * name, so the sheet is asked for at the size the pages were cut to (M5-4).
 *
 * The margin depends on who is drawing it, and getting this wrong is the
 * classic doubled-margin bug. When the page is paginated on screen, each page
 * box already carries the margin as real layout, so `@page` must contribute
 * nothing or the PDF comes out with two inches where one was asked for. With
 * pagination off there is no page box, the manuscript is one column, and the
 * margin has to come from here instead.
 */
export function toPageRule(setup: PageSetup): string {
	const paper = paperById(setup.paper);
	const { marginIn } = toPdfPage(setup);

	return `@page { size: ${paper.widthPx}px ${paper.heightPx}px; margin: ${marginIn}in; }`;
}

/**
 * The sheet a PDF export prints on (M5-4), in inches.
 *
 * Measured from the page box the editor draws, not from the paper's nominal
 * size: A4's box is 794x1122px (see PAPERS), within a fifth of a millimetre of
 * A4, which the platforms snap to A4 itself.
 *
 * `toPageRule` asks for the same sheet. The margin is nothing while the page
 * box draws its own.
 */
export function toPdfPage(setup: PageSetup): {
	widthIn: number;
	heightIn: number;
	marginIn: number;
} {
	const paper = paperById(setup.paper);
	return {
		widthIn: paper.widthPx / PX_PER_INCH,
		heightIn: paper.heightPx / PX_PER_INCH,
		marginIn: setup.paginate ? 0 : marginById(setup.margin).inches
	};
}

/**
 * The same setup as LaTeX understands it.
 *
 * Without this the bundle compiles to `article`'s defaults — US Letter, a
 * margin near 1.9in, single-spaced — so the same manuscript exported as a PDF
 * and as a `.tex` came out as two different documents, and a co-author opening
 * it in Overleaf saw something the author never did.
 */
export function toLatexPageSetup(setup: PageSetup) {
	return {
		paperOption: `${paperById(setup.paper).id}paper`,
		marginInches: marginById(setup.margin).inches,
		spacing: spacingById(setup.spacing).value
	};
}

/** Substitute the page placeholders. Used for the print-time running heads. */
export function fillPlaceholders(template: string, page: number, total: number): string {
	return template.replaceAll('{page}', String(page)).replaceAll('{total}', String(total));
}

/** Word measures the page in twentieths of a point: 1440 to the inch. */
const TWIPS_PER_INCH = 1440;

/**
 * Each paper in twips, from its physical size rather than the 96dpi pixels.
 * A4 through the pixels comes out 11910 wide where Word's own A4 is 11906,
 * and a co-author's "A4" that isn't quite is the kind of thing a journal's
 * checker flags.
 */
const PAPER_TWIPS: Record<PaperId, { width: number; height: number }> = {
	letter: { width: 8.5 * TWIPS_PER_INCH, height: 11 * TWIPS_PER_INCH },
	a4: {
		width: Math.round((210 / 25.4) * TWIPS_PER_INCH),
		height: Math.round((297 / 25.4) * TWIPS_PER_INCH)
	},
	legal: { width: 8.5 * TWIPS_PER_INCH, height: 14 * TWIPS_PER_INCH }
};

/** The page as Word's section properties want it (M5-5). */
export interface DocxPageSetup {
	/** Twips. */
	width: number;
	height: number;
	/** Twips, uniform on all four sides. */
	margin: number;
	/** Unitless, as the editor has it: 1.15, 1.5 or 2. */
	spacing: number;
	firstPageBare: boolean;
	runningHeads: RunningHeads;
}

/** The same setup as Word understands it, so the .docx is the PDF's document. */
export function toDocxPageSetup(setup: PageSetup): DocxPageSetup {
	return {
		...PAPER_TWIPS[paperById(setup.paper).id],
		margin: marginById(setup.margin).inches * TWIPS_PER_INCH,
		spacing: spacingById(setup.spacing).value,
		firstPageBare: setup.firstPageBare,
		runningHeads: setup.runningHeads
	};
}
