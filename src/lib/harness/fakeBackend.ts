import type {
	AttachedFile,
	commands,
	Annotation,
	AttributionMatches,
	DismissedFinding,
	MatchedPassage,
	AnnotationLabel,
	AppError,
	ErrorKind,
	Hit,
	HitKind,
	NewChunk,
	ScoredAnnotation,
	ScoredChunk,
	ScoredSourceNote,
	Source,
	SourceNote
} from '$lib/ipc';

import { words as normalisedWords } from '$lib/attribution/normalise';

import { fakeHistory } from './fakeHistory';
import { fakeZoteroCommands, type FakeZotero } from './fakeZotero';
import { manuscriptParagraphs, matchSpans } from './fakeMatcher';
import { defaultBackups, type FakeBackup, type Fixture, type LibrarySource } from './fixture';

/**
 * Erti's Rust side, in memory (M1a-1).
 *
 * One handler per generated command, typed from the bindings (ADR 011): a
 * command added or changed in Rust stops this file compiling until the fake
 * agrees with it. That is the point — a fake that drifts from the real thing
 * tests an app nobody runs.
 *
 * It behaves like the database rather than returning canned answers: saving a
 * mark and then listing marks returns it, a failed source is offered for ingest
 * again, and a project only sees its own sources. Anything it is asked that it
 * doesn't implement throws rather than answering `null`, because a quiet `null`
 * is how the spike hid which commands it had never heard of.
 */

type Commands = typeof commands;
type MaybePromise<T> = T | Promise<T>;

/** What a generated command resolves to on success. */
type Data<R> =
	Awaited<R> extends { status: 'ok'; data: infer T } | { status: 'error'; error: unknown }
		? T
		: Awaited<R>;

export type FakeCommands = {
	[K in keyof Commands]: (
		...args: Parameters<Commands[K]>
	) => MaybePromise<Data<ReturnType<Commands[K]>>>;
};

/**
 * A failure as Rust reports it. Thrown as a plain object, not an `Error`: the
 * generated wrapper only turns non-`Error` rejections into `{ status: 'error' }`,
 * exactly as it does for a real `AppError`.
 */
export function appError(kind: ErrorKind, message: string): AppError {
	return { kind, message };
}

/** A deterministic stand-in for SHA-256, for files the fixture didn't name. */
export function fakeHash(text: string): string {
	let h = 0x811c9dc5;
	let out = '';
	for (let round = 0; out.length < 64; round++) {
		for (let i = 0; i < text.length; i++) {
			h ^= text.charCodeAt(i) + round;
			h = Math.imul(h, 0x01000193) >>> 0;
		}
		out += h.toString(16).padStart(8, '0');
	}
	return out.slice(0, 64);
}

/** Words, for a similarity that ranks the way a person would expect. */
function words(text: string): Set<string> {
	return new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
}

/**
 * The cosine of the two texts' sets of words: 0 to 1, as the model's is.
 *
 * A cosine rather than the share of the query's words found, because the
 * panel leaves out what scores under a floor measured on the real model's
 * cosines (M3-5). A paragraph shares only a few of its words with a short note,
 * so the share alone put every note under it.
 */
export function overlap(query: string, text: string): number {
	const q = words(query);
	const t = words(text);
	if (q.size === 0 || t.size === 0) return 0;
	let hits = 0;
	for (const w of q) if (t.has(w)) hits++;
	return hits / Math.sqrt(q.size * t.size);
}

/** A vector with the model's dimensions, stable for the same text. */
function vector(text: string): number[] {
	const seed = fakeHash(text);
	return Array.from({ length: 384 }, (_, i) => (parseInt(seed[i % 64], 16) - 7.5) / 7.5);
}

const now = () => new Date().toISOString();

export interface FakeState {
	root: string | null;
	/** What the user picked in a dialog this session, as `scope::Grants` holds it. */
	granted: string[];
	libraryOpen: boolean;
	/** Where the library's file is, as Rust's `library_path` reads it. */
	libraryPath: string;
	/** Its backups, newest first. */
	backups: FakeBackup[];
	/** Every source the library knows, by hash. */
	library: Map<string, LibrarySource>;
	/** The open project's sources. */
	project: Set<string>;
	/** Each project folder's sources, as each has its own `project.db`. */
	projects: Map<string, Set<string>>;
	/** Each project folder's Zotero follows and imports, kept while another is open. */
	zoteroProjects: Map<string, Pick<FakeZotero, 'follow' | 'imported'>>;
	/** Project-local metadata corrections. */
	overrides: Map<string, string>;
	/** Dismissed attribution findings, in the order dismissed (M4-7). */
	dismissed: DismissedFinding[];
	/** Alias → canonical id, as `source_aliases` holds them. Never chained. */
	aliases: Map<string, string>;
	chunks: Map<string, NewChunk[]>;
	marks: Map<string, Annotation>;
	/** Notes on a work (ADR 004), by id, in the order first written. */
	sourceNotes: Map<string, SourceNote>;
	/** Marks with a vector, and the text it was made from. */
	embedded: Map<string, string>;
	labels: AnnotationLabel[];
	images: Map<string, number[]>;
	positions: Map<string, number>;
	embeddingMeta: { model_id: string; dims: number } | null;
	/** Manuscripts moved to the system's trash, newest last (M5-7). */
	trashed: string[];
	/** Zotero on this computer (M1b-11), or none. */
	zotero: FakeZotero;
}

export function stateFrom(fixture: Fixture): FakeState {
	const library = new Map(fixture.sources.map((s) => [s.sha256, structuredClone(s)]));
	const project = new Set(library.keys());
	return {
		root: null,
		granted: [],
		libraryOpen: false,
		libraryPath: fixture.libraryPath,
		backups: structuredClone(fixture.backups ?? defaultBackups()).sort(
			(a, b) => b.takenAt - a.takenAt
		),
		library,
		project,
		projects: new Map([[fixture.root, project]]),
		zoteroProjects: new Map(),
		overrides: new Map(),
		dismissed: [],
		aliases: new Map(Object.entries(fixture.aliases ?? {})),
		// Each ready source can be found by its own title and its marked passages,
		// which is enough for the suggestions panel to have something to show.
		chunks: new Map(
			fixture.sources
				.filter((s) => s.state === 'ready')
				.map((s) => [
					s.sha256,
					[
						{ text: JSON.parse(s.csl_json ?? '{}').title ?? s.file_name, embedding: [] },
						...fixture.marks
							.filter((m) => m.sha256 === s.sha256 && m.quote)
							.map((m) => ({ text: m.quote!, embedding: [], page_start: m.page }))
					]
				])
		),
		marks: new Map(fixture.marks.map((m) => [m.id, structuredClone(m)])),
		sourceNotes: new Map((fixture.notes ?? []).map((n) => [n.id, structuredClone(n)])),
		embedded: new Map(fixture.marks.map((m) => [m.id, `${m.quote ?? ''}\n${m.note ?? ''}`])),
		labels: structuredClone(fixture.labels),
		images: new Map(),
		positions: new Map(),
		embeddingMeta: { model_id: 'all-MiniLM-L6-v2', dims: 384 },
		trashed: [],
		zotero: structuredClone(fixture.zotero) ?? {
			detected: null,
			linked: null,
			libraries: [],
			papers: [],
			pdfs: {},
			follow: [],
			imported: {}
		}
	};
}

/** Where fixture files come from, so `read_directory` and the fs plugin agree. */
export interface Disk {
	list(): string[];
	has(path: string): boolean;
	/** The URL a PDF is served from, when the path is one. */
	pdfUrl(path: string): string | undefined;
	/** A text file's contents, when the path is one. */
	text(path: string): string | undefined;
	/** Write a text file, making its folders: what Rust's own writes do. */
	write(path: string, text: string): void;
	remove(path: string): void;
}

const NOT_OPEN_LIBRARY = appError('Conflict', "The library isn't open yet.");
const NOT_OPEN_PROJECT = appError('Conflict', 'No project is open.');

/**
 * @param settings The global settings store, which `move_library` records the
 *   library's new path in as Rust does.
 */
export function fakeCommands(
	state: FakeState,
	disk: Disk,
	settings: Map<string, unknown> = new Map()
): FakeCommands {
	const history = fakeHistory(disk);
	/** A manuscript of the open project that's there, as `documents::existing`. */
	const existing = (document: string) => {
		const found = history.locate(root(), document);
		if (!disk.has(found.manuscript)) throw notFound(found.manuscript);
		return found;
	};
	const seconds = () => Math.floor(Date.now() / 1000);
	const library = () => {
		if (!state.libraryOpen) throw NOT_OPEN_LIBRARY;
		return state.library;
	};
	const root = () => {
		library();
		if (state.root === null) throw NOT_OPEN_PROJECT;
		return state.root;
	};
	// As `queries::resolve`: one lookup, and an unknown id is its own.
	const canon = (id: string) => state.aliases.get(id) ?? id;

	/** As `queries::normalise_doi`: lowercase, bare of a resolver's prefix. */
	function normaliseDoi(doi: unknown): string | null {
		if (typeof doi !== 'string') return null;
		const lower = doi.trim().toLowerCase();
		const prefix = [
			'https://doi.org/',
			'http://doi.org/',
			'https://dx.doi.org/',
			'http://dx.doi.org/',
			'doi:'
		].find((p) => lower.startsWith(p));
		const bare = (prefix ? lower.slice(prefix.length) : lower).trim();
		return bare || null;
	}

	/** As `queries::source_for_doi`: the column, else the details' own DOI, normalised. */
	function doiOwner(doi: string): string | null {
		const wanted = normaliseDoi(doi);
		if (!wanted) return null;
		for (const s of state.library.values()) {
			let own: unknown = s.doi;
			if (own === null) {
				try {
					own = (JSON.parse(s.csl_json ?? '') as { DOI?: unknown }).DOI ?? null;
				} catch {
					own = null;
				}
			}
			// Rust compares whatever's stored as text; a DOI that isn't a string
			// (a number in imported details) is no match, never an error.
			if (normaliseDoi(own) === wanted) return canon(s.sha256);
		}
		return null;
	}

	/** As `checked_work`: an `erti:` id and a title. The DOI, normalised. */
	function checkWork(id: string, cslJson: string): string | null {
		if (!/^erti:[0-9a-f-]{36}$/i.test(id)) {
			throw appError('InvalidInput', "That isn't an id for a source entered by hand.");
		}
		const csl = JSON.parse(cslJson) as { title?: unknown; DOI?: unknown };
		if (typeof csl.title !== 'string' || !csl.title.trim()) {
			throw appError('InvalidInput', 'Give the source a title.');
		}
		return normaliseDoi(csl.DOI);
	}

	function insertWork(
		id: string,
		cslJson: string,
		zoteroType: string,
		doi: string | null,
		resolvedVia: string
	) {
		state.library.set(id, {
			sha256: id,
			file_name: '',
			path: null,
			csl_json: cslJson,
			zotero_type: zoteroType,
			doi,
			resolved_via: resolvedVia,
			state: 'ready',
			last_error: null
		});
	}

	/** As `add_work_in`: by hand, or from a DOI, and never a DOI twice. */
	function addWork(id: string, cslJson: string, zoteroType: string, fromDoi: boolean) {
		library();
		const doi = checkWork(id, cslJson);
		if (fromDoi && !doi) throw appError('InvalidInput', 'Those details have no DOI.');
		if (doi && doiOwner(doi)) {
			throw appError('Conflict', 'A source with that DOI is already in the library.');
		}
		if (state.library.has(id)) {
			throw appError('Conflict', 'A source with that id is already in the library.');
		}
		insertWork(id, cslJson, zoteroType, doi, fromDoi ? 'manual' : 'by-hand');
		if (state.root !== null) state.project.add(id);
	}
	const projectWorks = () => new Set([...state.project].map(canon));
	// As `queries::work_and_files`: the work, then every file attached to it.
	const workAndFiles = (id: string) => {
		const work = canon(id);
		const files = [...state.aliases].filter(([, w]) => w === work).map(([alias]) => alias);
		return [work, ...files.sort()];
	};
	// An override made on an alias still corrects the work, unless the work has
	// its own. A work with no file opens its alias's, and says whose file it is.
	const effective = (s: LibrarySource): Source => {
		const aliases = [...state.aliases].filter(([, work]) => work === s.sha256).map(([a]) => a);
		const override = [s.sha256, ...aliases].map((id) => state.overrides.get(id)).find(Boolean);
		const file = s.path ? s : aliases.map((a) => state.library.get(a)).find((f) => f?.path);
		return {
			...s,
			csl_json: override ?? s.csl_json,
			path: file?.path ?? null,
			file_sha256: file?.sha256 ?? null,
			file_name: file?.file_name ?? s.file_name,
			// The file's own reading, which for an attached PDF isn't the work's.
			file_state: file?.state ?? null,
			file_error: file?.last_error ?? null
		};
	};
	const titleOf = (id: string): string | null => {
		const title = JSON.parse(state.library.get(id)?.csl_json ?? '{}').title;
		return typeof title === 'string' ? title : null;
	};
	const newestFirst = () =>
		[...state.marks.values()].sort((a, b) => b.created_at.localeCompare(a.created_at));
	// Project first, then by score: the order both Rust searches use.
	const projectFirst = <T extends { in_project: boolean; similarity: number | null }>(a: T, b: T) =>
		Number(b.in_project) - Number(a.in_project) || (b.similarity ?? 0) - (a.similarity ?? 0);
	const fileName = (sha: string) => state.library.get(sha)?.file_name ?? null;
	const scored = (m: Annotation, similarity: number): ScoredAnnotation => ({
		...m,
		similarity,
		source_id: canon(m.sha256),
		in_project: projectWorks().has(canon(m.sha256)),
		file_name: fileName(m.sha256)
	});
	const scoredNote = (n: SourceNote, similarity: number): ScoredSourceNote => ({
		...n,
		similarity,
		source_id: canon(n.sha256),
		in_project: projectWorks().has(canon(n.sha256)),
		title: titleOf(canon(n.sha256)) ?? fileName(canon(n.sha256))
	});
	// As `source_note_text`: the words quoted, then the note.
	const noteText = (n: SourceNote) =>
		[n.quote?.trim(), n.body.trim()].filter(Boolean).join(' \u2014 ');
	// Every passage, scored, inside the scope: what the index ranks.
	const passages = (query: string, includeLibrary: boolean): ScoredChunk[] => {
		const results: ScoredChunk[] = [];
		const works = projectWorks();
		for (const [sha256, chunks] of state.chunks) {
			const source_id = canon(sha256);
			const in_project = works.has(source_id);
			if (!in_project && !includeLibrary) continue;
			chunks.forEach((chunk, idx) =>
				results.push({
					sha256,
					source_id,
					idx,
					text: chunk.text,
					page_start: chunk.page_start ?? null,
					section: chunk.section ?? null,
					title: titleOf(source_id) ?? titleOf(sha256) ?? fileName(sha256),
					similarity: overlap(query, chunk.text),
					in_project
				})
			);
		}
		return results;
	};
	const notFound = (path: string) => appError('NotFound', `${path} doesn't exist any more.`);

	const fake: FakeCommands = {
		readDirectory(path) {
			const prefix = path.endsWith('/') ? path : `${path}/`;
			if (!disk.has(path)) throw notFound(path);
			// Hidden entries are skipped, as Rust skips them: `.erti` holds the
			// project database and is not something to show as a file.
			const below = disk.list().filter(
				(p) =>
					p.startsWith(prefix) &&
					!p
						.slice(prefix.length)
						.split('/')
						.some((part) => part.startsWith('.'))
			);
			return tree(prefix, below);
		},

		// There's no log folder to show; journeys check the call was made.
		openLogFolder() {
			return null;
		},

		async readPdfFile(path) {
			const url = disk.pdfUrl(path);
			if (!url) throw notFound(path);
			const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
			let binary = '';
			for (let i = 0; i < bytes.length; i += 0x8000) {
				binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
			}
			return btoa(binary);
		},

		embedChunks(chunks) {
			return chunks.map((chunk_text) => ({ chunk_text, embedding: vector(chunk_text) }));
		},

		openLibrary(path) {
			state.libraryOpen = true;
			state.libraryPath = path;
			return null;
		},

		// As `db::relocate` (M5-10).
		libraryBackups() {
			library();
			const backups = `${state.libraryPath.slice(0, state.libraryPath.lastIndexOf('/'))}/backups`;
			return {
				path: state.libraryPath,
				folder: backups,
				backups: state.backups.map(({ name, takenAt, replaced = false }) => ({
					name,
					takenAt,
					beforeVersion: Number(/-before-v(\d+)\.db$/.exec(name)?.[1]) || null,
					replaced
				})),
				keepDays: 7,
				keepWeeks: 4
			};
		},

		backUpLibrary() {
			library();
			const now = Date.now();
			const name = `library-${new Date(now).toISOString().slice(0, 10)}.db`;
			state.backups = [{ name, takenAt: now }, ...state.backups.filter((b) => b.name !== name)];
			return null;
		},

		restoreLibrary(name) {
			library();
			if (!state.backups.some((b) => b.name === name)) {
				throw appError(
					'NotFound',
					"That backup isn't in the backup folder any more. Open the folder to see what's there."
				);
			}
			const now = Date.now();
			const at = new Date(now).toISOString();
			const stem = `library-replaced-${at.slice(0, 10)}-${at.slice(11, 19).replaceAll(':', '')}`;
			const taken = (n: string) => state.backups.some((b) => b.name === n);
			let replaced = `${stem}.db`;
			for (let n = 2; taken(replaced); n++) replaced = `${stem}-${n}.db`;
			// Kept beside the backups, and listed with them so it can be restored.
			state.backups = [{ name: replaced, takenAt: now, replaced: true }, ...state.backups];
			return { replaced };
		},

		moveLibrary(folder) {
			library();
			const within = (path: string, granted: string) =>
				path === granted || path.startsWith(`${granted}/`);
			if (![...(state.root ? [state.root] : []), ...state.granted].some((f) => within(folder, f))) {
				throw appError(
					'PermissionDenied',
					'Erti can only open files inside the project folder or your library.'
				);
			}
			const name = state.libraryPath.slice(state.libraryPath.lastIndexOf('/') + 1);
			const to = `${folder}/${name}`;
			if (to === state.libraryPath) return { path: to, backupsLeft: 0 };
			if (disk.has(to)) {
				throw appError(
					'Conflict',
					`There's already a ${name} in that folder. Choose another folder, or move that file out first.`
				);
			}
			state.libraryPath = to;
			settings.set('libraryPath', to);
			return { path: to, backupsLeft: 0 };
		},

		openBackupFolder() {
			library();
			return null;
		},

		openProject(projectRoot) {
			library();
			// What a project follows in Zotero is in its own `project.db` too:
			// kept with the project being left, and the one opened brings its own.
			// Before any is open, what the fixture set is the first one's.
			const { follow, imported } = state.zotero;
			if (state.root !== null) state.zoteroProjects.set(state.root, { follow, imported });
			const kept =
				state.zoteroProjects.get(projectRoot) ??
				(state.root === null ? { follow, imported } : { follow: [], imported: {} });
			state.zotero.follow = kept.follow;
			state.zotero.imported = kept.imported;

			state.root = projectRoot;
			// A folder opened for the first time starts with no sources.
			if (!state.projects.has(projectRoot)) state.projects.set(projectRoot, new Set());
			state.project = state.projects.get(projectRoot)!;
			return null;
		},

		projectRoot: () => root(),

		// A folder Erti has opened before carries `.erti/project.db`, as in Rust,
		// which also answers false for a path that isn't absolute.
		recentProjectsPresent: (paths) =>
			paths.map(
				(path, i) =>
					i < 100 &&
					path.startsWith('/') &&
					!path.startsWith('//') &&
					disk.has(`${path}/.erti/project.db`)
			),

		hashFile(path) {
			if (!disk.has(path)) throw notFound(path);
			const known = [...state.library.values()].find((s) => s.path === path);
			return known?.sha256 ?? fakeHash(path);
		},

		registerSource(sha256, path, file_name) {
			root();
			const existing = state.library.get(sha256);
			state.project.add(sha256);
			if (existing) {
				existing.path = path;
				return false;
			}
			state.library.set(sha256, {
				sha256,
				file_name,
				path,
				csl_json: null,
				zotero_type: null,
				doi: null,
				resolved_via: null,
				state: 'pending',
				last_error: null
			});
			return true;
		},

		detectTexToolchain: () => ({ engine: null, bibliography: null }),

		compileLatex: () => ({
			ok: false,
			pdf: null,
			log: 'The browser harness has no TeX installation.'
		}),

		/**
		 * A PDF that's only a header and the sheet it was asked for, so a journey
		 * can check what reached the printer. Refuses what `PdfPage::check` does.
		 */
		printToPdf(page) {
			const { widthIn, heightIn, marginIn } = page;
			const within = (n: number | null, low: number, high: number): n is number =>
				typeof n === 'number' && Number.isFinite(n) && n >= low && n <= high;
			if (
				!within(widthIn, 1, 20) ||
				!within(heightIn, 1, 20) ||
				!within(marginIn, 0, 3) ||
				2 * marginIn >= Math.min(widthIn, heightIn)
			) {
				throw appError(
					'InvalidInput',
					'That page size can’t be printed. Choose a paper in Page setup and try again.'
				);
			}
			return btoa(`%PDF-1.7\n% sheet ${widthIn}x${heightIn}in, margin ${marginIn}in\n%%EOF\n`);
		},

		sourcesNeedingIngest() {
			root();
			return [...state.project]
				.flatMap((sha) => state.library.get(sha) ?? [])
				.filter((s) => s.state === 'pending' || s.state === 'failed')
				.map((s) => s.sha256)
				.sort();
		},

		storeChunks(sha256, chunks) {
			const source = library().get(sha256);
			if (!source) throw appError('NotFound', `No source ${sha256}.`);
			state.chunks.set(sha256, chunks);
			source.state = 'ready';
			source.last_error = null;
			return null;
		},

		markIngestFailed(sha256, error) {
			const source = library().get(sha256);
			if (source) {
				source.state = 'failed';
				source.last_error = error;
			}
			return null;
		},

		setSourceMetadata(sha256, cslJson, zoteroType, doi, resolvedVia) {
			const source = library().get(sha256);
			if (!source) throw appError('NotFound', `No source ${sha256}.`);
			Object.assign(source, {
				csl_json: cslJson,
				zotero_type: zoteroType,
				doi,
				resolved_via: resolvedVia
			});
			return null;
		},

		projectSources() {
			root();
			// A removed work stays in the project's set, as in Rust, and isn't listed.
			return [...projectWorks()]
				.flatMap((sha) => {
					const source = state.library.get(sha);
					return source ? [effective(source)] : [];
				})
				.sort((a, b) => a.file_name.localeCompare(b.file_name));
		},

		sourceAliases() {
			library();
			return Object.fromEntries(state.aliases);
		},

		addSourceFromManuscript(id, cslJson) {
			root();
			state.project.add(id);
			if (state.library.has(id)) return false;
			const csl = JSON.parse(cslJson);
			state.library.set(id, {
				sha256: id,
				file_name: '',
				path: null,
				csl_json: cslJson,
				zotero_type: typeof csl.zotero_type === 'string' ? csl.zotero_type : null,
				doi: typeof csl.DOI === 'string' ? csl.DOI : null,
				resolved_via: 'manuscript',
				state: 'ready',
				last_error: null
			});
			return true;
		},

		addToProject(sha256) {
			root();
			if (!state.library.has(sha256)) throw appError('NotFound', `No source ${sha256}.`);
			state.project.add(sha256);
			return null;
		},

		setMetadataOverride(sha256, cslJson) {
			root();
			state.overrides.set(sha256, cslJson);
			return null;
		},

		searchSources(query, limit, includeLibrary) {
			library();
			return passages(query, !!includeLibrary)
				.sort(projectFirst)
				.slice(0, limit ?? 5);
		},

		embeddingMeta: () => (library(), state.embeddingMeta),

		setEmbeddingMeta(model_id, dims) {
			library();
			state.embeddingMeta = { model_id, dims };
			return null;
		},

		importLegacyMetadata: () => ({
			imported: 0,
			already_present: 0,
			skipped_empty: 0,
			skipped_unprocessed: 0
		}),

		legacyMetadataFor: () => null,
		markLegacyConsumed: () => null,

		saveAnnotation(input) {
			library();
			const previous = state.marks.get(input.id);
			state.marks.set(input.id, {
				id: input.id,
				sha256: input.sha256,
				kind: input.kind,
				label_id: input.label_id ?? null,
				page: input.page,
				rects: input.rects ?? null,
				quote: input.quote ?? null,
				prefix: input.prefix ?? null,
				suffix: input.suffix ?? null,
				char_start: input.char_start ?? null,
				char_end: input.char_end ?? null,
				note: input.note ?? null,
				style: input.style ?? 'fill',
				page_label: input.page_label ?? null,
				origin: input.origin ?? 'erti',
				created_at: previous?.created_at ?? now(),
				updated_at: now()
			});
			return null;
		},

		annotationsForSource(sha256) {
			library();
			return [...state.marks.values()]
				.filter((m) => m.sha256 === sha256)
				.sort((a, b) => a.page - b.page || a.created_at.localeCompare(b.created_at));
		},

		// Every mark in the library, newest first, as Rust returns them: not
		// scoped to the project, and without the paper's name.
		allAnnotations(limit, offset) {
			library();
			const start = offset ?? 0;
			return newestFirst().slice(start, start + (limit ?? 200));
		},

		addSourceByHand(id, cslJson, zoteroType) {
			addWork(id, cslJson, zoteroType, false);
			return null;
		},
		addSourceFromDoi(id, cslJson, zoteroType) {
			addWork(id, cslJson, zoteroType, true);
			return null;
		},
		libraryWorks() {
			return [...library().values()]
				.filter((s) => s.csl_json !== null || s.doi !== null)
				.map((s) => ({ id: canon(s.sha256), csl_json: s.csl_json, doi: s.doi }));
		},
		// As `import_sources_in`: every source checked before any is written,
		// and a DOI or id the library has is skipped rather than refused.
		importSources(sources, toProject) {
			library();
			if (sources.length > 500) {
				throw appError('InvalidInput', 'Import at most 500 sources at a time.');
			}
			const dois = sources.map((s) => checkWork(s.id, s.csl_json));
			if (toProject) root();
			const added: string[] = [];
			const skipped: string[] = [];
			sources.forEach((s, i) => {
				const doi = dois[i];
				if ((doi && doiOwner(doi)) || state.library.has(s.id)) {
					skipped.push(s.id);
					return;
				}
				insertWork(s.id, s.csl_json, s.zotero_type, doi, 'import');
				added.push(s.id);
			});
			if (toProject) added.forEach((id) => state.project.add(id));
			return { added, skipped };
		},
		// As `pdfs_found_in`: in the project, a picked folder or a place the
		// library has a file at, and a PDF.
		pdfsFound(paths) {
			if (paths.length > 1000)
				throw appError('InvalidInput', 'Look for at most 1000 files at a time.');
			const within = (path: string, folder: string) =>
				path === folder || path.startsWith(`${folder}/`);
			return paths.map(
				(path) =>
					disk.pdfUrl(path) !== undefined &&
					([...(state.root ? [state.root] : []), ...state.granted].some((f) => within(path, f)) ||
						[...state.library.values()].some((s) => s.path === path))
			);
		},
		sourceForDoi(doi) {
			library();
			return doiOwner(doi);
		},

		// As `queries::attach_file`: the file keeps its own row, and an alias
		// makes it the work's. Refused rather than moved when another work has it.
		attachFile(work, path) {
			root();
			if (!disk.has(path)) throw notFound(path);
			const known = [...state.library.values()].find((s) => s.path === path);
			const sha256 = known?.sha256 ?? fakeHash(path);
			const target = canon(work);
			if (!state.library.has(target)) {
				throw appError('NotFound', 'That source is no longer in the library.');
			}
			const file_name = path.split('/').pop() ?? path;
			if (sha256 === target || state.aliases.get(sha256) === target) {
				// Picked again from a new place: found, as Rust records it.
				const file = state.library.get(sha256)!;
				if (file.path === path) {
					throw appError('Conflict', 'That PDF is already attached to this source.');
				}
				file.path = path;
				return {
					sha256,
					file_name,
					needs_ingest: file.state !== 'ready',
					merged: null,
					found_again: true
				};
			}
			const owner = state.aliases.get(sha256);
			if (owner) {
				const title = titleOf(owner);
				throw appError(
					'Conflict',
					title
						? `That PDF is already attached to “${title}”.`
						: 'That PDF is already attached to another source.'
				);
			}
			if ([...state.aliases.values()].includes(sha256)) {
				const title = titleOf(sha256);
				throw appError(
					'Conflict',
					`That PDF is ${title ? `“${title}”` : 'a source'}, which has files of its own, so it can't be another source's file.`
				);
			}
			const existing = state.library.get(sha256);
			const merged = existing ? (titleOf(sha256) ?? file_name) : null;
			if (existing) existing.path = path;
			else {
				state.library.set(sha256, {
					sha256,
					file_name,
					path,
					csl_json: null,
					zotero_type: null,
					doi: null,
					resolved_via: null,
					state: 'pending',
					last_error: null
				});
			}
			state.aliases.set(sha256, target);
			// As `alias_source`: the file's own notes move to the work.
			for (const n of state.sourceNotes.values()) if (n.sha256 === sha256) n.sha256 = target;
			const file = state.library.get(sha256)!;
			return {
				sha256,
				file_name,
				needs_ingest: file.state !== 'ready',
				merged,
				found_again: false
			};
		},

		// As `queries::source_file_locations`: the work's own file, then the
		// attached ones by name.
		sourceFiles(id) {
			library();
			const [work, ...attached] = workAndFiles(id);
			const byName = (a: string, b: string) =>
				(state.library.get(a)?.file_name ?? '').localeCompare(
					state.library.get(b)?.file_name ?? ''
				);
			return [work, ...attached.sort(byName)].flatMap((sha256) => {
				const file = state.library.get(sha256);
				if (!file?.path) return [];
				return [
					{
						sha256,
						file_name: file.file_name,
						path: file.path,
						found: disk.has(file.path),
						state: file.state,
						last_error: file.last_error
					}
				];
			});
		},

		sourceRemoval(id) {
			library();
			const files = workAndFiles(id);
			const marks = [...state.marks.values()].filter((m) => files.includes(m.sha256));
			const notes = [...state.sourceNotes.values()].filter((n) => files.includes(n.sha256));
			return {
				notes: notes.length + marks.filter((m) => m.kind === 'page-note').length,
				highlights: marks.filter((m) => m.kind !== 'page-note').length,
				paths: files.flatMap((sha) => state.library.get(sha)?.path ?? []).sort()
			};
		},

		removeSource(id) {
			library();
			const files = workAndFiles(id);
			for (const sha of files) {
				state.library.delete(sha);
				state.chunks.delete(sha);
				state.positions.delete(sha);
			}
			for (const [markId, m] of state.marks) {
				if (!files.includes(m.sha256)) continue;
				state.marks.delete(markId);
				state.embedded.delete(markId);
				state.images.delete(markId);
			}
			for (const [noteId, n] of state.sourceNotes) {
				if (files.includes(n.sha256)) state.sourceNotes.delete(noteId);
			}
			for (const [alias, work] of state.aliases) {
				if (files.includes(alias) || files.includes(work)) state.aliases.delete(alias);
			}
			return null;
		},

		workNotes(id) {
			library();
			const group = workAndFiles(id);
			// As Rust: the work's own file, then attached ones by name; marks file
			// by file, by page within each.
			const files = group
				.flatMap((sha256) => {
					const file = state.library.get(sha256);
					return file?.path ? [{ sha256, file_name: file.file_name }] : [];
				})
				.sort(
					(a, b) =>
						Number(a.sha256 !== group[0]) - Number(b.sha256 !== group[0]) ||
						a.file_name.localeCompare(b.file_name)
				);
			const rank = (sha: string) => {
				const i = files.findIndex((f) => f.sha256 === sha);
				return i === -1 ? files.length : i;
			};
			return {
				notes: [...state.sourceNotes.values()].filter((n) => n.sha256 === group[0]),
				marks: [...state.marks.values()]
					.filter((m) => group.includes(m.sha256))
					.sort(
						(a, b) =>
							rank(a.sha256) - rank(b.sha256) ||
							a.page - b.page ||
							a.created_at.localeCompare(b.created_at)
					),
				files
			};
		},

		// As `save_source_note_in`: trimmed (the body at its end only), blanks
		// absent, kept on the work.
		saveSourceNote(input) {
			library();
			const given = (value: string | null | undefined) => value?.trim() || null;
			const body = input.body.trimEnd();
			const quote = given(input.quote);
			const page_label = given(input.page_label);
			if (!input.id || input.id.length > 200) {
				throw appError('InvalidInput', "That isn't a note id.");
			}
			if (!body.trim() && !quote) {
				throw appError('InvalidInput', "Write a note, or the words you're quoting.");
			}
			if ([...body].length > 200_000 || [...(quote ?? '')].length > 200_000) {
				throw appError('InvalidInput', 'That note is too long to keep.');
			}
			if (page_label && [...page_label].length > 100) {
				throw appError('InvalidInput', 'A page is a number or a short label, such as 853 or xiv.');
			}
			const work = canon(input.sha256);
			if (!state.library.has(work)) {
				throw appError('NotFound', "That source isn't in the library any more.");
			}
			const previous = state.sourceNotes.get(input.id);
			state.sourceNotes.set(input.id, {
				id: input.id,
				sha256: previous?.sha256 ?? work,
				body,
				quote,
				page_label,
				label_id: given(input.label_id),
				created_at: previous?.created_at ?? now(),
				updated_at: now()
			});
			return null;
		},

		deleteSourceNote(id) {
			library();
			state.sourceNotes.delete(id);
			state.embedded.delete(id);
			return null;
		},

		// As `embed_source_note`: the words read back, and skipped when they're
		// what was last embedded. Notes share `embedded` with marks: the ids are
		// uuids either way.
		embedSourceNote(id) {
			library();
			const note = state.sourceNotes.get(id);
			const text = note ? noteText(note) : '';
			if (!text || state.embedded.get(id) === text) return false;
			state.embedded.set(id, text);
			return true;
		},

		// Named as a search result names the work, as in Rust.
		allSourceNotes: () => (
			library(),
			[...state.sourceNotes.values()]
				.sort(
					(a, b) => a.sha256.localeCompare(b.sha256) || a.created_at.localeCompare(b.created_at)
				)
				.map((n) => ({ ...n, title: titleOf(canon(n.sha256)) ?? fileName(canon(n.sha256)) }))
		),

		deleteAnnotation(id) {
			library();
			state.marks.delete(id);
			state.embedded.delete(id);
			return null;
		},

		deleteImportedAnnotations(sha256) {
			library();
			let removed = 0;
			for (const [id, m] of state.marks) {
				if (m.sha256 === sha256 && m.origin === 'imported') {
					state.marks.delete(id);
					removed++;
				}
			}
			return removed;
		},

		annotationLabels: () => (library(), [...state.labels].sort((a, b) => a.position - b.position)),

		saveLabel(label) {
			library();
			state.labels = [...state.labels.filter((l) => l.id !== label.id), label];
			return null;
		},

		deleteLabel(id) {
			library();
			state.labels = state.labels.filter((l) => l.id !== id);
			for (const m of state.marks.values()) if (m.label_id === id) m.label_id = null;
			return null;
		},

		saveReadingPosition(sha256, page) {
			library();
			state.positions.set(sha256, page);
			return null;
		},

		readingPosition: (sha256) => (library(), state.positions.get(sha256) ?? null),

		pathForSource: (sha256) => (library(), state.library.get(sha256)?.path ?? null),

		sourceForPath(path) {
			library();
			return [...state.library.values()].find((s) => s.path === path)?.sha256 ?? null;
		},

		saveAnnotationImage(id, png) {
			library();
			state.images.set(id, png);
			return null;
		},

		annotationImage: (id) => (library(), state.images.get(id) ?? null),

		embedAnnotation(id, text) {
			library();
			if (!text.trim() || state.embedded.get(id) === text) return false;
			state.embedded.set(id, text);
			return true;
		},

		embedPendingAnnotations() {
			library();
			let embedded = 0;
			for (const m of state.marks.values()) {
				if (state.embedded.has(m.id)) continue;
				state.embedded.set(m.id, `${m.quote ?? ''}\n${m.note ?? ''}`);
				embedded++;
			}
			for (const n of state.sourceNotes.values()) {
				if (state.embedded.has(n.id)) continue;
				state.embedded.set(n.id, noteText(n));
				embedded++;
			}
			return embedded;
		},

		// Library-wide, like Rust, marks and source notes together. Literal is
		// SQLite's case-insensitive LIKE on the quote or the note, the project's
		// first and then newest; by meaning scores every note with a vector and
		// puts the project's first.
		searchNotes(query, limit, semantic) {
			library();
			const max = limit ?? 50;
			const notes = [...state.sourceNotes.values()];
			if (!semantic) {
				const needle = query.toLowerCase();
				const has = (text: string | null | undefined) =>
					needle === '' || !!text?.toLowerCase().includes(needle);
				// An empty query filters nothing, as in Rust.
				const hits: Hit[] = [
					...newestFirst()
						.filter((m) => has(m.quote) || has(m.note))
						.map((m) => ({ kind: 'annotation' as const, hit: scored(m, 1) })),
					...notes
						.filter((n) => has(n.quote) || has(n.body))
						.map((n) => ({ kind: 'source_note' as const, hit: scoredNote(n, 1) }))
				];
				const created = (hit: Hit) => (hit.kind === 'chunk' ? '' : hit.hit.created_at);
				return hits
					.sort(
						(a, b) =>
							Number(b.hit.in_project) - Number(a.hit.in_project) ||
							created(b).localeCompare(created(a))
					)
					.slice(0, max);
			}
			const hits: Hit[] = [
				...[...state.marks.values()]
					.filter((m) => state.embedded.has(m.id))
					.map((m) => ({
						kind: 'annotation' as const,
						hit: scored(m, overlap(query, state.embedded.get(m.id)!))
					})),
				...notes
					.filter((n) => state.embedded.has(n.id))
					.map((n) => ({
						kind: 'source_note' as const,
						hit: scoredNote(n, overlap(query, state.embedded.get(n.id)!))
					}))
			];
			return hits.sort((a, b) => projectFirst(a.hit, b.hit)).slice(0, max);
		},

		searchLibrary(query, kinds, limit, includeLibrary) {
			library();
			const wanted = (kind: HitKind) => !kinds?.length || kinds.includes(kind);
			const hits: Hit[] = [];
			if (wanted('chunk')) {
				for (const hit of passages(query, !!includeLibrary)) hits.push({ kind: 'chunk', hit });
			}
			if (wanted('annotation')) {
				for (const m of state.marks.values()) {
					const vector = state.embedded.get(m.id);
					if (vector === undefined) continue;
					const hit = scored(m, overlap(query, vector));
					if (hit.in_project || includeLibrary) hits.push({ kind: 'annotation', hit });
				}
			}
			if (wanted('source_note')) {
				for (const n of state.sourceNotes.values()) {
					const vector = state.embedded.get(n.id);
					if (vector === undefined) continue;
					const hit = scoredNote(n, overlap(query, vector));
					if (hit.in_project || includeLibrary) hits.push({ kind: 'source_note', hit });
				}
			}
			return hits.sort((a, b) => projectFirst(a.hit, b.hit)).slice(0, limit ?? 20);
		},

		// As `check_attribution_in`: marks' and notes' quotes, then the project's
		// other manuscripts by name, then every chunk, through the same matcher.
		checkAttribution(document, sentences): AttributionMatches {
			const projectRoot = root();
			// No sentence long enough to share a shingle: nothing is read.
			if (!sentences.some((s) => normalisedWords(s).length >= 6)) {
				return { spans: [], passages: [], read: 0, sources: 0, documents: 0 };
			}

			const fed: MatchedPassage[] = [];
			const sources: string[] = [];
			const feed = (source: string, passage: MatchedPassage) => {
				sources.push(source);
				fed.push(passage);
			};
			const passage = (
				p: Partial<MatchedPassage> & Pick<MatchedPassage, 'kind' | 'work' | 'text'>
			) => ({
				file: null,
				id: null,
				page: null,
				pageLabel: null,
				...p
			});

			for (const m of state.marks.values()) {
				if (!m.quote?.trim()) continue;
				const work = canon(m.sha256);
				feed(
					work,
					passage({ kind: 'mark', work, file: m.sha256, id: m.id, page: m.page, text: m.quote })
				);
			}
			for (const n of state.sourceNotes.values()) {
				if (!n.quote?.trim()) continue;
				const work = canon(n.sha256);
				feed(
					work,
					passage({ kind: 'note', work, id: n.id, pageLabel: n.page_label, text: n.quote })
				);
			}
			const prefix = `${projectRoot}/`;
			const manuscripts = disk
				.list()
				.filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
				.map((path) => path.slice(prefix.length))
				.filter((name) => name.endsWith('.erti.json') || name === 'magnum_opus.json')
				.filter((name) => name !== document)
				.sort();
			for (const name of manuscripts) {
				let doc: unknown;
				try {
					doc = JSON.parse(disk.text(prefix + name) ?? '');
				} catch {
					continue;
				}
				for (const text of manuscriptParagraphs(doc)) {
					feed(`document:${name}`, passage({ kind: 'document', work: name, text }));
				}
			}
			for (const [sha256, chunks] of state.chunks) {
				const work = canon(sha256);
				for (const chunk of chunks) {
					feed(
						work,
						passage({
							kind: 'chunk',
							work,
							file: sha256,
							page: chunk.page_start ?? null,
							text: chunk.text
						})
					);
				}
			}

			const spans = matchSpans(
				sentences,
				fed.map((p, i) => ({ source: sources[i], text: p.text }))
			);
			const used = [...new Set(spans.map((s) => s.passage))].sort((a, b) => a - b);
			const index = new Map(used.map((fedAt, i) => [fedAt, i]));
			return {
				spans: spans.map((s) => ({ ...s, passage: index.get(s.passage)! })),
				passages: used.map((i) => fed[i]),
				read: fed.length,
				sources: new Set(fed.filter((p) => p.kind !== 'document').map((p) => p.work)).size,
				documents: new Set(fed.filter((p) => p.kind === 'document').map((p) => p.work)).size
			};
		},

		dismissedFindings() {
			root();
			return structuredClone(state.dismissed);
		},

		dismissFinding(finding) {
			root();
			if (!state.dismissed.some((d) => sameFinding(d, finding)))
				state.dismissed.push({ ...finding });
			return null;
		},

		restoreFinding(finding) {
			root();
			state.dismissed = state.dismissed.filter((d) => !sameFinding(d, finding));
			return null;
		},

		snapshotHistory(document) {
			const { dir } = history.locate(root(), document);
			return history.list(dir);
		},

		takeSnapshot(document, trigger, words) {
			const { manuscript, dir } = history.locate(root(), document);
			return history.take(dir, manuscript, trigger, words, seconds());
		},

		readSnapshot(document, file) {
			return history.read(history.locate(root(), document).dir, file);
		},

		restoreSnapshot(document, file, words) {
			const { manuscript, dir } = history.locate(root(), document);
			return history.restore(dir, manuscript, file, words, seconds());
		},

		clearSnapshots(document, olderThanDays) {
			return history.clear(history.locate(root(), document).dir, olderThanDays, seconds());
		},

		// As `documents.rs` (M5-7): a manuscript of the open project, its
		// history moving with a rename, and never over another file.
		renameDocument(document, fileName) {
			const { manuscript, dir } = existing(document);
			if (/[/\\:\0]/.test(fileName) || !fileName.endsWith('.erti.json')) {
				throw appError('InvalidInput', 'That isn’t a name for a document.');
			}
			const stem = fileName.slice(0, -'.erti.json'.length);
			if (!stem || stem.startsWith('.')) {
				throw appError('InvalidInput', 'That isn’t a name for a document.');
			}
			const target = `${root()}/${fileName}`;
			if (target.toLowerCase() !== manuscript.toLowerCase() && disk.has(target)) {
				throw appError(
					'Conflict',
					`A document called “${stem}” is already here. Choose another name.`
				);
			}
			disk.write(target, disk.text(manuscript) ?? '');
			if (target !== manuscript) disk.remove(manuscript);
			history.move(dir, `${root()}/.erti/history/${stem}`);
			return target;
		},

		duplicateDocument(document) {
			const { manuscript } = existing(document);
			const name = manuscript.slice(manuscript.lastIndexOf('/') + 1);
			const title = name.endsWith('.erti.json')
				? name.slice(0, -'.erti.json'.length)
				: 'Untitled document';
			const taken = new Set(disk.list().map((path) => path.toLowerCase()));
			for (let n = 1; ; n++) {
				const copy = `${root()}/${title} copy${n === 1 ? '' : ` ${n}`}.erti.json`;
				if (taken.has(copy.toLowerCase())) continue;
				disk.write(copy, disk.text(manuscript) ?? '');
				return copy;
			}
		},

		trashDocument(document) {
			const { manuscript } = existing(document);
			disk.remove(manuscript);
			state.trashed.push(manuscript);
			return null;
		},

		restoreDefaultLabels: () => (library(), 0),

		nameLabelsAfterColours: () => (library(), 0),

		// As `create_project_in` (M1b-11 AC-1): a named folder in a picked one.
		createProject(parent, name) {
			const trimmed = name.trim();
			if (!trimmed) throw appError('InvalidInput', 'Give the project a name.');
			if (/[/\\:*?"<>|]/.test(trimmed)) {
				throw appError('InvalidInput', 'A project’s name can’t have / \\ : * ? " < > or | in it.');
			}
			if (trimmed.startsWith('.')) {
				throw appError('InvalidInput', 'A project’s name can’t start with a full stop.');
			}
			if (!state.granted.some((g) => parent === g || parent.startsWith(`${g}/`))) {
				throw appError(
					'PermissionDenied',
					'Erti can’t open this folder yet. Choose it with “Open another folder…” to let Erti use it.'
				);
			}
			const folder = `${parent.replace(/\/$/, '')}/${trimmed}`;
			if (disk.has(folder)) {
				throw appError('Conflict', `There’s already a folder called “${trimmed}” there.`);
			}
			// An empty folder, which the fake disk knows by what's in it.
			disk.write(`${folder}/.erti/project.db`, '');
			return folder;
		},

		...fakeZoteroCommands(() => state.zotero, {
			granted: () => state.granted,
			has: (path) => disk.has(path),
			// The fake's own `attachFile`, which answers at once.
			attach: (work, path) => fake.attachFile(work, path) as AttachedFile,
			recorded: (path) => [...state.library.values()].some((s) => s.path === path),
			known: (work) => state.library.has(state.aliases.get(work) ?? work),
			addToProject: (work) => {
				root();
				state.project.add(work);
			},
			fail: (kind, message) => appError(kind, message)
		})
	};
	return fake;
}

const sameFinding = (a: DismissedFinding, b: DismissedFinding) =>
	a.sentenceHash === b.sentenceHash && a.canonicalId === b.canonicalId && a.kind === b.kind;

/** The directory listing `read_directory` returns, built from flat paths. */
function tree(prefix: string, paths: string[]) {
	type Item = { name: string; path: string; is_dir: boolean; children: Item[] | null };
	const top: Item[] = [];
	const dirs = new Map<string, Item>();

	for (const full of paths.sort()) {
		const parts = full.slice(prefix.length).split('/');
		let level = top;
		let at = prefix.slice(0, -1);
		parts.forEach((name, i) => {
			at = `${at}/${name}`;
			const last = i === parts.length - 1;
			if (last) {
				level.push({ name, path: at, is_dir: false, children: null });
				return;
			}
			let dir = dirs.get(at);
			if (!dir) {
				dir = { name, path: at, is_dir: true, children: [] };
				dirs.set(at, dir);
				level.push(dir);
			}
			level = dir.children!;
		});
	}
	return top;
}
