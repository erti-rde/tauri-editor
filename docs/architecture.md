# How Erti is built

A map for whoever builds the next thing: where each concern lives, how data moves, the rules
that must not break, and step-by-step recipes for the changes that come up again and again.
The decisions behind it are in [adr/](adr/README.md). Where a recipe will change once a
planned item lands, it says so.

## The shape

```
┌──────────────────────── webview (SvelteKit, Svelte 5, TipTap, pdf.js) ────────────────────────┐
│ routes/+page.svelte   landing → project → workspace; owns the rail and which panel is open    │
│ lib/workspace         tabs + split view                 lib/editor     manuscript (TipTap)    │
│ lib/pdfreader         reader, marks, labels             lib/notes      Notes panel, follow     │
│ lib/metadata-explorer Sources view + edit sidebar       lib/outline    table of contents       │
│ lib/ingest            PURE: extract, chunk, resolve, pipeline decisions                        │
│ lib/citations         PURE: citeproc engine, whole-document render, sanitize                   │
│ lib/export            PURE: LaTeX, BibTeX              lib/theme      tokens, palettes, contrast│
│ lib/import            PURE: .bib, .ris, CSL-JSON → CSL items; what the library has already      │
│ lib/attribution       sentence walk, normalisation, classification (pure); Check panel (M4)    │
│ lib/history           snapshot rules, History view (M5) lib/ui        primitives               │
│ lib/stores            app state + IPC wrappers                                                 │
└───────────────────────────────────────┬───────────────────────────────────────────────────────┘
                                        │ lib/ipc: 70 typed commands (ADR 011); only results cross, never vectors
┌─────────────────────────────── Rust core (src-tauri/src) ─────────────────────────────────────┐
│ lib.rs            plugins, managed state, the command list (generate_handler!)                │
│ db_commands.rs    commands over the two databases        commands.rs   fs listing, embedding   │
│ db/schema.rs      migrations (frozen)  db/queries.rs     every SQL statement                   │
│ db/index.rs       vectors in memory, search by meaning (ADR 005)                               │
│ ml/mod.rs         ONNX session (all-MiniLM-L6-v2)        latex.rs      detect + compile TeX    │
│ attribution/      shingle matcher (ADR 006): manuscript indexed, corpus streamed past it       │
│ history.rs        snapshots under .erti/history (ADR 007): take, restore, thin on open         │
│ documents.rs      a manuscript renamed (its history too), duplicated, or put in the bin        │
│ fs_errors.rs      human messages for OS errors                                                 │
└───────────────┬──────────────────────────────────────┬────────────────────────────────────────┘
        ~/Erti/library.db                        <project>/.erti/project.db
   sources, aliases, chunks, annotations,    documents, source_set, metadata overrides,
   source notes, labels, reading positions   settings (belongs to the folder)
   (follows the paper)
```

Manuscripts are files, not rows: `<project>/*.erti.json`. The folder is the source of truth
for which documents exist. Settings that belong to the person (style, consent, appearance) live
in the Tauri store `settings-store.json`.

## How data moves

- **Opening a project.** `Landing` → `+page.svelte` calls `open_library` (creates/migrates
  `library.db`) and `open_project` (creates/migrates `.erti/project.db`) → `read_directory` →
  Explorer. `utils/pdf_handlers.ts` then ingests new or unfinished PDFs.
- **Ingest.** `hash_file` (identity = SHA-256) → `register_source` →
  `ingest/pipeline.ts` decides what to process → pdf.js text → `ingest/extract.ts` (geometry,
  columns, headers) → `ingest/chunk.ts` → `embed_chunks` (Rust, ONNX) → `store_chunks`.
  Metadata: `ingest/identifiers.ts` (offline DOI/arXiv) → `ingest/resolve.ts` (doi.org,
  Crossref; **only with consent**) → `set_source_metadata`.
- **Writing.** TipTap in `editor/Editor.svelte`, with extensions in `editor/extensions`. Saved
  by `editor/autosave.ts` (no overlapping writes, flush on close). A citation is a node holding
  source ids. `stores/citationStore.ts` + `citations/document.ts` render **every** citation
  in the document together (disambiguation, ibid., note numbers). Output goes through
  `citations/sanitize.ts`.
- **Finding sources.** Selection → `search_sources` (Rust embeds the text, scores chunks on the
  library's in-memory index, `db/index.rs`) →
  `extensions/citation/Result.svelte`. A result, like a mark, carries two ids: `source_id`, the
  work to cite (ADR 003), and `sha256`, the file "Show in PDF" opens.
- **Works and aliases.** `alias_source` in `db/queries.rs` is the only write to
  `source_aliases`, and never leaves a chain. Rust resolves with `queries::resolve`; the webview
  gets the map from `source_aliases` and resolves with `citations/aliases.ts`. Both agree on
  `tests/fixtures/aliases.json`. The `source_set` and overrides keep the id they were given and
  are resolved when read.
- **Reading.** `pdfreader/PdfReader.svelte` + `viewer.ts` (pdf.js) → marks in
  `stores/annotations.svelte.ts` → `save_annotation` + `embed_annotation`. Notes on a source:
  `metadata-explorer/SourceNotes.svelte` → `save_source_note` + `embed_source_note`. The Notes
  panel searches both with `search_notes`, each result a `Hit` saying which kind it is.
  `notes/draftContext.ts` carries the paragraph under the cursor to the panel.
- **Importing a bibliography.** `import/index.ts` reads `.bib`, `.ris` or CSL-JSON into CSL
  items through the shape guard (`guard/`). The BibTeX parser is loaded with `import()` on the
  first `.bib`, never at startup (ADR 009). `import/dedupe.ts` says which the library has
  already, by DOI, then by title, year and first author, against `library_works`.
  `metadata-explorer/ImportBibliography.svelte` shows that before anything is written, then
  `bibliography.ts` writes the new ones with `import_sources`, a batch at a time: `erti:<uuid>`
  works with no file, resolved `'import'`. The PDFs their `file` fields name are looked for with
  `pdfs_found`, which is scoped as `attach_file` is: one outside the project or a folder the user
  has picked is "not found", and the preview offers **Choose folder…**. Those found are attached
  with `attach_file` and read with `ingestAll`, as a folder scan reads them.
- **A project from Zotero (M1b-11, ADR 012).** `landing/NewProject.svelte` → `create_project`
  (the folder, inside a dialog pick) → `open_project`. The tree is `zotero/ZoteroPicker.svelte`,
  over `zotero_tree` and `zotero_items`; Rust (`src-tauri/src/zotero/`) reads a checked copy of
  `zotero.sqlite` each time and never takes a Zotero path from the webview. The ticked
  selection (`zotero/selection.ts`) goes to `zotero_read`, whose raw items
  `import/zotero.ts` maps to CSL with the Zotero schema's own maps; then the bibliography import
  runs (`importEntries`), and `zotero_attach` attaches each PDF by its Zotero key. What the
  project follows is `zotero_follow`, what it has is `zotero_imported` (project migration 3), and
  `zotero_sync_plan` says what's new since. The data folder is in `library.db` (migration 7).
- **Checking attribution (M4, ADR 006).** `attribution/sentences.ts` walks the manuscript into
  sentences → `check_attribution` (Rust indexes their word 6-grams, then streams every chunk,
  the quotes of marks and source notes, and the project's other manuscripts past them, in one
  pass) → spans and the passages they name → `attribution/classify.ts` says what each span is.
  Both sides normalise words alike: `attribution/normalise.rs` and `normalise.ts` agree on
  `tests/fixtures/attribution/normalise.json`.
  The Check panel (`attribution/CheckPanel.svelte`, state in `check.svelte.ts`) runs this only
  when asked, and reaches the manuscript through `editor/checkEditor.ts`, which the editor hands
  over as it does the outline: it reads the sentences, tracks each finding's sentence through
  edits (`extensions/CheckMarks.ts`), underlines the chosen one, and makes the fixes. A fix
  checks its sentence again at once. Dismissals live in the project (`dismissed_findings`,
  project migration 2), keyed by the sentence's normalised words. Every word the panel shows
  is in `attribution/copy.ts`.
- **Version history (M5-1, ADR 007).** After each save, the editor asks `take_snapshot` with
  the words it wrote (`history/snapshots.ts` says when: only for a manuscript this session has
  written). `history.rs` decides whether that is a snapshot: while writing, not within ten
  minutes of the last; never the bytes the newest already holds. It copies the saved file to
  `.erti/history/<stem>/<UTC>.erti.json` and labels it in `snapshots.json` beside it. A close,
  a document switch, opening History and quitting ask too. History (`history/HistoryView.svelte`,
  opened from the document bar's **⋯**) takes the workspace's place, as Sources does: the
  editor is gone while it shows, so `restore_snapshot` copies the snapshot over the file, after
  keeping the file as it was, and the editor reads it afresh on return. `open_project` thins
  every document's history. The fake backend keeps the same files (`harness/fakeHistory.ts`).
- **The document menu (M5-7, UX-9).** The **⋯** on the open document's tab: Rename…,
  Duplicate, History…, Delete…. Each saves first, then asks Rust (`documents.rs`), since the
  webview has no `remove` or `rename`. Rename moves the file, then its history folder (joining
  one a deleted document of that name left), and the editor carries on under the new path.
  Delete moves the file to the system's bin with the `trash` crate and leaves its history; the
  editor opens another document, or a new one if it was the last.
- **Find & replace (M5-2).** ⌘F in the editor opens `editor/ManuscriptFind.svelte`, the
  `FindBar` primitive over the top of the manuscript; the searching is
  `extensions/FindReplace.ts`. It reads each textblock as one
  string whose offsets are document positions, with any inline node (a citation, an image, a
  line break) as one object character no query contains, so a citation's words are never
  matched, and a match never runs across one. The matches are decorations, found again on every
  edit while the bar is open. Replace all is one transaction, closed off from the typing before
  it, so it is one step for undo.
- **Exporting.** The toolbar's **Export ▾** menu runs `export/exports.ts` (UX-8), which settles
  the document (citations rendered, then autosave flushed), writes, and ends with a toast holding
  **Show in folder**. "Check attribution first…" runs the check, and the page shows its panel
  whenever one runs. PDF: `window.print()` with the print stylesheet. LaTeX: `export/latex.ts` +
  `export/bibtex.ts` → the project's `export/` → `compile_latex` if TeX exists. Word: asks
  where, then `export/docx.ts`, a pure function from the document, its rendered notes, the
  images' bytes and the page setup (`toDocxPageSetup`) to bytes, on the `docx` package. It's
  loaded with `import()` on export, never with the editor; a test fails on a static import.

## Rules that must not break

| Rule                                                                                  | Why / where                                 |
| ------------------------------------------------------------------------------------- | ------------------------------------------- |
| A source's id is its content hash (or `erti:<uuid>` without a file, from M1b)         | ADR 003; renames and duplicates collapse    |
| An id from a manuscript, search or note is resolved before it's cited or looked up    | ADR 003; `canonical()` in Rust and TS       |
| Shipped migrations are frozen and idempotent; a library backup precedes any migration | `schema.rs` header; ADR 008                 |
| Decisions live in pure TS modules; components orchestrate; vectors never cross IPC    | ADR 001                                     |
| Citation HTML is untrusted and goes through `sanitize.ts`                             | Manuscripts travel between people           |
| Manuscripts keep `type: "doc"` at the root                                            | ADR 002 amendment; older versions stay safe |
| Every network host is in the README list **and** CSP `connect-src`, behind consent    | `networkAllowlist.test.ts`                  |
| UI is built from `lib/ui` primitives and tokens; nothing new speaks unasked           | ADR 010; docs/ux.md                         |
| Every quality or speed claim comes from a committed, re-runnable measurement          | plan.md, testing.md                         |
| CSS added at runtime goes through `setRuntimeStyles`, never a `<style>` element       | The CSP refuses it in the app, not in tests |

## State

- **New state modules** use Svelte 5 runes in a `*.svelte.ts` file exporting one object, as in
  `stores/annotations.svelte.ts` and `stores/documents.svelte.ts`.
- **Existing `writable` stores** (`citationStore`, `outlineStore`, `draftContext`, …) stay until
  a change touches them. Don't mix both in one module.
- **Components** keep only local UI state. Anything two siblings share goes in a store, since
  the layout makes panels siblings.

## Recipes

Each recipe ends with what to test. Run `pnpm verify` before opening the PR (CLAUDE.md).

### Add a backend command

1. Write the SQL in `db/queries.rs` as a named function (no SQL in commands).
2. Add the command in `db_commands.rs` (or `commands.rs` for non-database work) with both
   `#[tauri::command]` and `#[specta::specta]`, returning `Result<T, AppError>`. Run CPU work in
   `spawn_blocking`. **A path from the webview goes through `scope::authorise` first** (M1a-3):
   put the body in a `*_in(&DbState, …)` function the command calls, so tests can reach it.
   **A write that adds, changes, removes or moves a row with a vector** (a passage, a mark, a
   source note) then calls `state.refresh_index(&[Changed::…])`, whether or not it succeeded,
   naming the rows it touched. The index reads them back and swaps them in (M2-2). Test it with
   `matches_a_rebuild` in `tests/retrieval_index.rs`.
3. Give the error its kind where it's known: `?` on `state.library()` and friends (already a
   `Conflict` when nothing is open), `.or_database()` on the query layer's string errors,
   `.or_model()` on inference, and `AppError::from_io` for files. `Classify` won't compile on an
   error that already has a kind, so a kind can't be overwritten by accident.
4. Any type crossing IPC derives `specta::Type`. A 64-bit field needs
   `#[specta(type = specta_typescript::Number)]`, which says it fits in a JS number; prefer
   `u32` for parameters. `Option` fields in inputs get `#[specta(optional)]`.
5. Register it in `ipc_builder()` in `lib.rs`, then run `pnpm ipc:bindings`. The typed
   `commands.yourCommand(…)` appears in `src/lib/ipc/bindings.ts`.
6. Call it from TS as `call(commands.yourCommand(…))`, or `run(…)` when it returns nothing, and
   show failures with `describeError`. Importing `invoke` directly is an ESLint error.
7. Add its handler to `fakeCommands` in `src/lib/harness/fakeBackend.ts`. The fake is typed
   from the bindings, so `pnpm check` fails until it's there. Make it behave like the query
   (ordering, limits, which errors), not a canned answer: journeys and vitest both run on it.

Test: a Rust integration test in `src-tauri/tests/` that goes **through the command**, not just
the query (see `tests/ipc_errors.rs` for why). CI fails if `bindings.ts` is stale.

### Change the database schema

1. Add a `Migration { to, sql, skip_if }` to `LIBRARY_MIGRATIONS` or `PROJECT_MIGRATIONS` in
   `db/schema.rs`, and bump `LIBRARY_VERSION`/`PROJECT_VERSION`.
2. Make it idempotent: `IF NOT EXISTS`, or `skip_if` for `ALTER TABLE ADD COLUMN`. Never edit a
   shipped migration; add another.
3. Add its fingerprint to `expected` in `tests/schema_migrations.rs`
   (`shipped_migrations_are_frozen`).

Test: upgrade from the previous version built by the real migrations; run twice (idempotent).
The library backup before the upgrade is automatic (`db/backup.rs`,
`tests/library_backups.rs`); nothing to add for it.

### Add a setting

1. Declare it in `SETTINGS` in `src/lib/settings/index.ts`: key, type, default, where it lives,
   and an `accepts` check. A value of the wrong type reads as the default, so an older build's
   leftovers can't crash a newer one.
2. Read with `readSetting('name')` and write with `writeSetting('name', value)`, which saves the
   file. Importing `@tauri-apps/plugin-store` anywhere else is an ESLint error.
3. Renaming a key: change `key` and list the old one in `renamedFrom`. It's moved on first read.
   Never reuse an old key for a different meaning.
4. Add the control to the right Settings tab.

Test: `settings.test.ts` already checks every declared setting's default on an empty file, and
that its default passes its own `accepts`. Test what the setting changes where it's used.

### Add a rail panel

1. Add the name to `PanelNames` in `src/types/page.ts`.
2. Add an `IconButton` to `side-panel/Panel.svelte` (label required).
3. Render it in `routes/+page.svelte`'s panel switch, inside a `Panel` (M1c).

Test: a component test for its states (empty, failed, content), and a harness journey that
opens it.

### Add a UI element

Use a primitive from `lib/ui` ([design-system.md](design-system.md)). If none fits, add the
primitive there with a catalogue entry and a component test, then use it. Tokens only: no
numbers or colours in classes.

### Reach a new network host

Stop: this needs the maintainer (CLAUDE.md). When agreed, the host goes into the README's list,
CSP `connect-src` in `tauri.conf.json`, and `ALLOWED_HOSTS` in `networkAllowlist.test.ts`, all
in the same PR. The request goes through the consent gate.

### Add a pure module (parser, formatter, rule)

Put it in the `lib/` folder of its domain, with no Tauri, Svelte or `$lib` alias imports
(ADR 001), and a `*.test.ts` beside it. Hostile fixtures if it reads files from other people.

### Log something

`log.error('Could not save the notes', error)` from `$lib/log`, the only logger (M1a-12; ESLint
refuses `console`). The message is Erti's own words, and may name a file. Anything the user
wrote goes in the second argument or nowhere: the logger writes an error's name, its message
with quoted text removed and a few stack frames, and only the shape of anything else. Rust uses
`log::warn!` and friends, into the same file. Something thrown that nothing catches is logged
and toasted by `catchUnhandled`, so a failure you can handle should be caught and said where it
happens.

### Look at the UI or the real app

See "Seeing the app" in [CLAUDE.md](../CLAUDE.md): the fake-backend harness in a browser,
and probe builds for the real webview.

### Test against the backend

- **A journey** (Playwright, `e2e/`): start from `launch(page)` in `e2e/harness.ts`. Every
  journey fails on a console error or a command the fake doesn't handle, without asking. A
  journey that throws on purpose names it in `errors.expected`; `backend.logs` holds the lines
  the log would have.
- **A component or store** (vitest): `useFakeBackend()` from `$lib/harness/testing` instead of
  `vi.mock('@tauri-apps/…')`. `backend()` exposes its files, stores and calls to assert on.
  Change the world with `useFakeBackend(() => ({ ...defaultFixture(), … }))`.
- **A plugin call the app hasn't made before** gets a handler in `src/lib/harness/install.ts`.

## Known rough edges

Tracked in the plan, and listed here so nobody trips over them:

- `utils/pdf_handlers.ts` is untested orchestration outside `lib/`. It moves into
  `lib/ingest` when M1b-7 touches it.
- `Editor.svelte` (750 lines) and `PdfReader.svelte` (1,869) mix decisions with orchestration.
  Extract when touched (M1a-7 does the manuscript part).
