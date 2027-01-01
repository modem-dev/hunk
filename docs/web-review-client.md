# Web review client: page, assets, and policy

> **Status (2026-11-13): released.** The daemon serves an offline page for a live review:
> toolbar, files sidebar, one top-to-bottom stream of every file with the review's notes and
> agent marks, note authoring, the palette, the side panel, the minimap, and previews, driven by
> the terminal's shortcuts. It opens through `--web`, `hunk session open`, or the terminal's
> "Open in browser" ([`web-review-plan.md`](web-review-plan.md)).

This records how the client is built and what the spike measured about Pierre on the web.

## Client modules and state ownership

```text
packages/hunk/src/web/
  main.tsx                     entry; starts the session for this page's address
  app/ReviewApp.tsx            composes the page; owns view preferences, theme, and commands
  app/Toolbar.tsx              title, counts, totals, status; layout/wrap/line-number toggles
  app/ReviewBar.tsx            bottom bar: viewed progress, next unviewed, key hints, notes, copy
  app/ThemeMenu.tsx            the theme button and its listbox
  app/ReviewControls.tsx       shared filter field, refresh, copy review link
  app/focusReturn.ts           where focus goes when the focused control is removed
  app/useReviewInteraction.tsx composers, note commands, shared toggles, refresh
  app/useReviewTools.tsx       palette, go-to-file, help, deep links and history
  commands/webLocalCommands.ts the page's Ctrl/Cmd chords; re-exports its hunk.web.* commands
  palette/paletteEntries.ts    palette rows and help sections from the command tables
  palette/PickerDialog.tsx     the combobox + listbox dialog both pickers use
  palette/HelpOverlay.tsx      the keyboard help dialog
  palette/fuzzy.ts             subsequence scoring for both pickers
  navigation/deepLink.ts       #at=<address> read, written, and resolved
  actions/reviewActions.ts     posts review actions; typed outcomes; the stale-generation retry
  actions/toasts.tsx           failure toasts in an aria-live region
  actions/announcer.tsx        spoken navigation and note results, in one hidden live region
  actions/copyHunk.ts          copies the selected hunk's raw diff text (`Y`)
  commands/webCommandTable.ts  every catalogued command classified; handlers by catalog id
  commands/keyboard.ts         DOM key events -> shared chord grammar; browser-reserved chords
  commands/useWebKeyboard.ts   the one keydown listener that runs page commands
  sidebar/FileSidebar.tsx      flat mode (shared projection); lazy-loads tree mode
  sidebar/TreeSidebar.tsx      tree mode over @pierre/trees, in review order
  stream/ReviewStream.tsx      the windowed stream, reveals, viewport anchoring, scrolling
  stream/hunkGeometry.ts       hunk and gap rows from the model; their measured bounds
  stream/FileSection.tsx       sticky header, placeholders, reserved heights
  stream/fileProjection.ts     ReviewFile -> Pierre metadata, gaps, reserved rows
  stream/PierreFileView.tsx    drives Pierre's vanilla FileDiff and the page's gap separators
  theme/themeIndex.ts          built-in themes as CSS custom properties; per-browser choice
  view/viewPreferences.ts      layout/wrap/line numbers/sidebar, per browser
  session/reviewSession.ts     reads the page address once; wires and owns the pieces below
  transport/apiClient.ts       requests with the capability header; ranged, verified reads
  transport/eventReader.ts     fetch-stream SSE records -> shared event contract -> events
  transport/eventStream.ts     keeps the stream open; one shared reconnect scheduler
  transport/webCryptoDigest.ts Web Crypto SHA-256 as the assemblers' async digest
  mirror/clientReviewMirror.ts orders publications; loads each generation's files
  mirror/clientSharedStateMirror.ts fetches and orders shared-state snapshots
  notes/noteProjection.ts      places a file's visible notes per line; titles and thread depth
  notes/noteCards.ts           note cards as DOM for Pierre's line annotations
  notes/stmlDom.ts             STML markup to DOM through the shared parser and roles
  notes/stmlCodeHighlight.ts   Colors STML code blocks with the page's Shiki highlighter
  notes/noteTargets.ts         a picked line or range -> hunk, target, expanded-line proof
  notes/composerViewport.ts    the line `c` writes on; scrolling an open composer into view
  notes/composerStore.ts       open composers per tab; drafts in sessionStorage
  notes/noteActions.ts         composer -> notes/add-user or notes/edit-user; removal intents
  notes/NoteComposerView.tsx   one composer form in the diff flow
  session/capability.ts        moves the capability from the address into tab storage
  session/sessionEnded.ts      tells controls the session ended; they disable, reading stays
  stream/highlightGeometry.ts  agent marks and find matches measured over drawn characters
  find/findSession.ts          one search: counts per file, the current match, marks (pure)
  find/findController.ts       when typing searches, files are counted, and the page moves
  find/findGeometry.ts         what is on screen, and scrolling long lines sideways to a match
  find/FindBar.tsx             the find bar: field, count, previous, next, close
  find/useFindInDiff.tsx       wires find to the stream, the command, the marks, and focus
  mirror/fileIndex.ts          per-file index entries and the pluggable index source
  mirror/fileLoadOrder.ts      which file a free read takes: jump target, viewport, the rest
  store/clientReviewStore.ts   the page's local core/review store and gap source loads
  panel/SidePanel.tsx          the docked, resizable, tabbed side panel frame
  panel/usePaneOverlay.ts      the sidebar and panel over the stream in a narrow window
  panel/panelPreferences.ts    panel open state, width, and tab, per browser
  panel/panelCommands.ts       binds page commands with plain chords into the keyboard path
  panel/overviewInput.ts       the page's files and shared notes -> the shared overview selector
  reviewInfo/ReviewInfo.tsx    the header naming the pull request, commit, or comparison
  reviewInfo/reviewTitles.ts   the tab's and toolbar's names for a review
  overview/OverviewTab.tsx     the Overview tab: totals, roles, kinds, directories, notes
  notesPanel/NotesTab.tsx      the Notes tab: every visible note as threads by file
  notesPanel/noteFilters.ts    the tab's own author and text filters
  minimap/minimapProjection.ts geometry -> track bins, marks, and scroll mapping (pure)
  minimap/Minimap.tsx          the canvas minimap at the stream's right edge
  previews/                    image previews and rendered Markdown (slots in FileSection)
```

- **Capability.** Read from the fragment's `capability` parameter once (`capability.ts`), then
  kept in this tab's `sessionStorage` under `hunk.review.capability:<session>` and removed from
  the address bar with `history.replaceState`, which keeps every other fragment parameter (the
  semantic address C6 adds). A reload reads it back from storage; with neither, the page says to
  run `hunk session open`. The API client sends it in the `hunk-review-capability` header. It
  never enters a path, a query string, a log, or `localStorage`; "Copy link" rebuilds the full
  review URL with it on demand.
- **Transport** (`apiClient.ts`, `eventReader.ts`, `eventStream.ts`) owns requests, the event
  stream, and reconnects. Resource windows are assembled by the shared `ReviewChunkAssembler`
  and verified with Web Crypto through `finishAsync`; events are decoded by the shared
  `reviewEventProtocol.ts` parsers and `ReviewEventAssembler`. Reconnects use
  `createReconnectScheduler` from `@hunk/session-broker-core/lifecycle` (500 ms doubling to
  8 s, reset by any delivered event); the stream stops for good on `disconnect` or
  `unauthorized`. Failures are `ReviewApiError` carrying the review vocabulary's code, shown
  through `reviewErrorCatalog`.
- **Mirror** (`clientReviewMirror.ts`) owns the published position and the files. It classifies
  every publication with `classifyReviewPublication`; a gap (a reload, or the first
  publication) loads that generation's `canonical-file` resources with bounded parallelism,
  through one `createSupersedeQueue`, parsing each with `parseCanonicalReviewFile`. Each free
  read slot takes the next file from `fileLoadOrder.ts`: a jump's target still waiting for its
  file (an agent's navigate, a deep link, go-to-file, a sidebar click), then the files the
  stream is about to draw, then the rest in document order; the page names them with
  `prioritize`, and reads not yet started follow the new order. The first generation is
  published progressively — a wanted file within a frame, the rest batched every 250 ms, since
  each published document re-renders the whole stream — and a later one replaces the shown
  document only once complete, and a failed reload keeps the old one. A
  generation that arrives while the first is still loading replaces nothing finished, so it
  loads progressively too and a failure reaches the `failed` stage.
  Per-file index entries (path, change kind, stats, flags, line counts, hunk count) are
  projected from canonical files today; `ReviewFileIndexSource` lets the shared-state route
  supply them up front.
- **Store** (`clientReviewStore.ts`) owns page-local review state: a `core/review`
  `ReviewStore` over the mirrored document. Selection, reveal, and expansion are local by
  product decision; `selection/*` and `expansion/toggle` are applied with
  `applyReviewIntent` and never sent. Shared intents are refused until the page can author
  them. Each new document is adopted with `document/reconcile`, so selection and expansion
  survive a reload by file key. Gap source is loaded on demand from the file's `source`
  resource into the store's source-status vocabulary.
- **Shared state** (`clientSharedStateMirror.ts`). Every publication is offered to it before the file
  mirror; it fetches `GET /state` when the generation changes or `sharedStateRevision` moves,
  never for a selection moving elsewhere, orders bodies by `classifyReviewPublication` and then
  by shared revision, supersedes in-flight fetches with the shared queue, and validates with
  `parseReviewSharedState`. The file mirror asks it for each generation's file index, which
  fixes document order and fills the sidebar, totals, and reserved heights before any canonical
  file loads (catalog order is only the fallback when the route fails). The store adopts a
  snapshot once the file mirror shows its generation: `filter/set`, `notes/set-visibility`, and
  the stored notes replaced with the snapshot's live and reviewer notes, resolution kept;
  sidecar annotations stay out of the store, as in every surface, and reach annotated navigation
  through `buildReviewAnnotationIndexFromNotes`, with every file the sidecar names
  (`agentContext`, even without a summary or annotations) as a stop on the annotated-file tour.
  The snapshot says what the terminal shows: a reload that changes a file's content moves each
  note with its unchanged lines (`core/review/noteReanchoring.ts`), and marks a note it cannot
  follow `stale` at its last anchor, even when its hunk is gone, and never hides it
  (`reconcileReviewNoteResolution` in `core/review/state.ts`); sidecar STML bodies are
  present only when the session enabled `--experimental`.
- **Digests.** A resource descriptor in the published catalog is usually unmeasured, and the
  HTTP surface sends no digest header, so for those reads the client checks size and window
  rules and relies on the daemon having verified the bytes. Measured descriptors are verified
  end to end.

## Routes

| Path                        | Serves                                         | Auth       |
| --------------------------- | ---------------------------------------------- | ---------- |
| `GET /review/<session>/`    | The page document, byte-identical for any id   | none       |
| `GET /review-assets/<name>` | One hashed script or stylesheet from the build | none       |
| `/review-api/<session>/...` | Publication, resources, events, actions        | capability |

Paths come from `packages/hunk/src/session/reviewHttpProtocol.ts`
(`HUNK_REVIEW_PAGE_PATH_PREFIX`, `HUNK_REVIEW_ASSET_PATH_PREFIX`, `parseReviewPagePath`), which
the client imports too. `/review-assets` is its own first segment, so no session id can collide
with it. The document never reveals whether a session exists and contains no secret: the
script reads the session from the path and the capability from `location.hash`, and presents
the capability only in the `hunk-review-capability` header.

`packages/hunk/src/session/broker/reviewPageServer.ts` serves both routes behind the daemon's
Host and Origin checks, after the review API, and declines every other path. GET and HEAD only
(`405` with `allow: GET, HEAD` otherwise). Assets are looked up by name in the build manifest,
never by filesystem path, so a traversal attempt has nothing to traverse to.

Headers:

- Every response: `x-content-type-options: nosniff`, `referrer-policy: no-referrer`,
  `x-frame-options: DENY`, `cross-origin-resource-policy: same-origin`. No CORS headers. One
  exception: see `HUNK_REVIEW_FRAME_ORIGINS` below.
- Document: the page CSP below, `cache-control: no-store`,
  `cross-origin-opener-policy: same-origin`, and `content-type: text/html; charset=utf-8`.
- Assets: `cache-control: public, max-age=31536000, immutable` (names carry a content hash),
  `text/javascript` or `text/css` with `charset=utf-8`, and
  `default-src 'none'; frame-ancestors 'none'; base-uri 'none'` as their own policy.
- `404` for unknown names, `503` when the running build carries no page.

## Content security policy

Measured in headless Chromium by rendering one multi-hunk TypeScript diff in split and unified
layouts with `@pierre/diffs/react` and a small `@pierre/trees/react` tree, tightening the policy
until it broke, then confirmed end to end by `test/web/review-page.e2e.ts`, which fails on any
`securitypolicyviolation` or console error.

```text
default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline';
connect-src 'self'; img-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

| Directive                          | Why                                                                                                                                                                                                                                                                                     |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default-src 'none'`               | Nothing loads unless named below: no images, fonts, workers, frames, media, or manifests.                                                                                                                                                                                               |
| `script-src 'self'`                | The entry and its lazy chunks come from `/review-assets`. No `'unsafe-eval'`: Shiki's JavaScript regex engine uses `RegExp`, not `eval`.                                                                                                                                                |
| `style-src 'self' 'unsafe-inline'` | The page stylesheet is `'self'`. Pierre writes token colors as `style` attributes in HTML it injects, and both Pierre and Trees add `<style>` elements in their shadow roots for themes; neither is hashable. Constructable stylesheets (`adoptedStyleSheets`) are not governed by CSP. |
| `connect-src 'self'`               | `fetch` to the same-origin review API.                                                                                                                                                                                                                                                  |
| `img-src blob:`                    | Image previews only: the page reads a file's bytes through the verified resource path, sniffs the type, and shows a `blob:` URL it minted through `<img>`. No remote, `data:`, or same-origin images; blobs are raster types only, never SVG.                                           |
| `base-uri 'none'`                  | No `<base>` can redirect the absolute asset paths.                                                                                                                                                                                                                                      |
| `form-action 'none'`               | The page submits no forms.                                                                                                                                                                                                                                                              |
| `frame-ancestors 'none'`           | The page cannot be framed by default (with `x-frame-options: DENY` for older engines).                                                                                                                                                                                                  |

`HUNK_REVIEW_FRAME_ORIGINS` relaxes only the last row, and only for the document: a daemon started
with it names those loopback origins in `frame-ancestors` and leaves out `x-frame-options`, which
cannot name an origin. Assets and API responses stay locked. A malformed value locks framing and is
reported on the daemon's stderr; `--web` and `hunk daemon restart` refuse it before they start one.

Not needed and therefore absent: `'wasm-unsafe-eval'` (the build stubs `shiki/wasm`, see below),
`worker-src` (highlighting runs on the main thread), any image source but `blob:` (Trees icons
are an inline SVG sprite, and the document declares no favicon), and `data:` anywhere.
`require-trusted-types-for 'script'` is not possible: Pierre renders through `innerHTML`.

## Build and distribution

`scripts/build/build-web.ts` (`bun run build:web`) bundles `packages/hunk/src/web/main.tsx` with
`Bun.build` for browsers: minified ESM, code splitting, `[name]-[hash].[ext]` for every file, and
`process.env.NODE_ENV` set to `production`. It writes `index.html` (absolute
`/review-assets/...` references, no inline script or style) and `manifest.json` listing every
servable asset. The build refuses any output whose name the page grammar would not serve or
whose extension has no declared content type. A plugin replaces `shiki/wasm` with a module that
throws, so the 460 KB Oniguruma binary never ships and the policy never needs WASM.

| Distribution     | Where the page lives           | How                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compiled binary  | Embedded `hunk-web-assets.bin` | `build-bin.ts` builds the page and packs every file gzip-compressed into one archive passed to `bun build --compile`; the daemon finds it in `Bun.embeddedFiles` and serves the files still compressed (`content-encoding: gzip`, inflated only for a client that refuses gzip).                                                                                                                              |
| npm (`dist/npm`) | `dist/npm/web/`                | `build-npm.ts` builds into it; `main.js` reads it from beside itself. The prebuilt meta package copies it with the rest of `dist/npm`.                                                                                                                                                                                                                                                                        |
| Source checkout  | `packages/hunk/dist/web/`      | `reviewPageAssets.ts` runs `scripts/build/build-web.ts` when the build is missing, at most once per daemon: page requests are unauthenticated, so a failed build is remembered and answered with the 503 until the daemon restarts. An existing build is reused; rerun `bun run build:web` after changing the client, and a running daemon serves the new build: it re-reads `manifest.json` on every lookup. |

Output is generated and ignored by Git. `check:pack` and `check:prebuilt-pack` read the
manifest and fail unless the document, the manifest, and every listed asset are in the pack.

## Sizes (Bun 1.4.4, Pierre diffs 1.5.2, Trees 1.0.0-beta.6)

| Measure                                                 | Bytes                                             |
| ------------------------------------------------------- | ------------------------------------------------- |
| Entry chunk (React DOM, Pierre diffs, Shiki core, page) | 820 KB (243 KB gzip)                              |
| Tree sidebar chunk (`@pierre/trees`, Preact), lazy      | about 240 KB                                      |
| Theme index                                             | 60 KB (11 KB gzip)                                |
| Page stylesheet                                         | 8 KB                                              |
| Lazy chunks for one TypeScript diff                     | TypeScript grammar 181 KB, its Shiki theme ~31 KB |
| Whole build (every Shiki grammar and theme)             | 10.2 MB (1.8 MB as gzip)                          |
| Added to the compiled binary                            | about 1.8 MB                                      |

Grammars and themes are separate chunks because Pierre resolves them through Shiki's dynamic
imports; a page fetches only the languages and themes it shows. The largest single grammar
(Emacs Lisp) is 780 KB and is never fetched unless such a file is reviewed.

## The review page

- **Regions.** The toolbar mirrors the terminal's title line — title, file count, total
  `+A -D` — plus connection and load state; view controls sit on the right. The sidebar is
  navigation only: choosing a file is a `selection/select-file` with a file-top reveal that
  scrolls the stream, never a filter. Scrolling reports the hunk at the viewport's middle back
  as `selection/anchor`, which moves the sidebar highlight and the selection and nothing else.
  Tree rows are laid out as the terminal's are — change letter, name, badges, no file-type
  icon — with the letter from `reviewFileChangeGlyph`, through stylesheet rules generated
  from it into the tree's shadow root.
- **What the review is of.** When the review's source described it, a header above the summary
  strip shows the same descriptor as the terminal's review-info pane (`presentation.review`,
  validated by `core/reviewDescriptor.ts` on both ends): a pull request's state, title (a link to
  its page), number, author, repository, and branches; a commit's title, author, age, and
  copyable revision; or a comparison's refs and commits, behind a button past two. State names,
  short revisions, and ages come from `core/review/reviewInfo.ts`, which the terminal uses too.
  It follows a reload, and a review that describes nothing has no header. A pull request's
  changeset is titled after a temporary patch file, so the toolbar and the tab name it by its
  number instead.
- **Shared with the terminal.** File names, `old -> new` labels, state suffixes, change-kind
  letters, `*N`/`+N`/`-N` badges, and the flat and tree projections come from
  `core/review/fileLabels.ts`, which the terminal's `ui/lib/files.ts` now delegates to (audit
  E1). Gap addresses, the empty-file reason, and gap expansion come from `core/review`;
  `reviewFileWithExpandedGaps` folds an expanded gap into its hunk as context, which is the
  form a whole-file renderer needs. Auto layout uses `DEFAULT_AUTO_SPLIT_MIN_WIDTH` in measured
  monospace columns, and Pierre gets the terminal's own highlight options
  (`core/documents/highlightRenderOptions.ts`: `word-alt`, the tokenizing bound). Wording of
  placeholders and gap rows is the page's own, as each surface's is.
- **Gaps.** Pierre's React wrapper cannot host custom hunk separators, so each file drives
  Pierre's vanilla `FileDiff` with a separator function that returns page-owned buttons. A
  click applies `expansion/toggle` locally; the store loads the `source` resource and the plan
  folds the gap in, with loading, error, and too-large states from the shared source-status
  vocabulary. Pierre's own expansion is never used, and `collapsedContextThreshold: 0` keeps
  every gap the model addresses collapsed. A folded-in gap leaves no separator, so the page
  overlays its own collapse control on the gap's first line, and the file header offers "Hide
  expanded lines" for all of them. A separator also names what the next hunk is in, from the
  `hunkContext` on that hunk (`reviewGapHunkContext`), since the page draws no `@@` rows.
- **Windowing.** Every file is a section whose body height is reserved from the plan's row
  count (split or unified, minus folded gap lines) until mounted. Sections mount Pierre within
  1.5 viewports of the visible area and unmount beyond it, keeping their last measured height. A layout or wrap change drops every
  remembered height and hunk geometry in the render that sees it (`streamMeasurements.ts`), and a
  file that collapses drops its geometry, so a reveal never lands on offsets from a drawing that
  is gone.
  The stream reports the sections in that window, loaded or not, so the missing ones load
  first. While the first generation is still loading, a revealed target is held in place
  against files landing above it until the reader's own input.
  Native scroll anchoring absorbs height changes above the reader, and a reload re-pins the
  top file and offset for a moment while files re-render. Pierre's `Virtualizer`/`CodeView`
  were not used: they own scrolling of the whole document, which would put sticky headers,
  placeholders, and the sidebar jump inside Pierre.
- **Theme.** `build-web.ts` writes every built-in theme's resolved `AppTheme` tokens, from
  `ui/themes.ts` itself, to `themes-<hash>.json` (60 KB, 11 KB gzip), named in the document's
  `<meta name="hunk-theme-index">`. The page sets them as `--hunk-*` properties and maps the
  same tokens onto Pierre's `--diffs-*-override` and the tree's `--trees-*-override` properties;
  Pierre highlights with the theme's Shiki theme. The `terminal` theme is omitted. The default
  is GitHub dark or light by `prefers-color-scheme`; a choice is kept in `localStorage`.
- **Not rendered yet.** Moved-line marks (`lineMoveKinds`): Pierre 1.5.2 exposes no per-line
  class or decoration hook in its diff renderer for them (rechecked for the keyboard change; its
  types mention "moved" only for renamed files). The toolbar says "Hunk review" until
  presentation defaults arrive.

## Notes, agent marks, and presentation defaults

- **Notes** are cards in the diff flow, one Pierre line annotation per anchor line,
  placed by `noteProjection.ts`: visibility and threads from
  `selectVisibleThreadedStoredReviewNotes` and `reviewNoteVisibleByPolicy`, the line from
  `reviewNoteAnchorLine`, and the owner hunk's canonical line when that line sits in collapsed
  context. A card shows the terminal's title (`Your note`, the author, or `Agent note`, with the
  age), its lines (`R12–R14`), a stale mark, then the STML body or the summary and muted
  rationale; replies indent under their root, capped at three levels. Titles, ages, and line
  labels are `core/review/noteLabels.ts`, which the terminal's inline notes now use too. Pierre
  puts an annotation below its line; the terminal draws a card above its range.
- **Sidebar badges** count each file's visible notes (`*N`). When the session left sidecar
  notes out of the snapshot (`omittedSidecarNotes`), the toolbar says how many. A note written
  through the review link (`originalSource: "browser"`) is titled by its author, or "Browser
  note", never "Your note": anyone holding the link may have written it.
- **Agent marks** are measured over the characters Pierre drew (`highlightGeometry.ts`) and
  painted in their tone; Pierre has no character-range decoration hook.
- **Agent reveal.** When `agentReveal.token` grows, the page selects its hunk and reveals its
  line or note card. The token present in the first shared state the page reads is history and
  moves nothing; one that first arrives after that is revealed once the document is ready.
- **Focus report.** When the reader's scroll settles or the selection jumps (keyboard, sidebar,
  palette, or click), the page posts a debounced `selection/anchor` through the action sender,
  so a headless session's `hunk session context` reports where the reader is. Failures are dropped and never retried, nothing is sent while a
  newer generation loads, and no other selection action is ever sent.

## Writing to the review

- **Action sender** (`actions/reviewActions.ts`). Every write is one envelope:
  the current generation, `expectedStateRevision` where a precondition matters, and the actor
  `{ clientId, kind: "browser" }` with a random per-tab `clientId` (never stored). Outcomes are
  typed (`{ ok: true, applied }` or `{ ok: false, code, message }`), and messages are always
  `reviewErrorCatalog.ts` sentences. The retry policy lives only here: on `stale-generation`
  the sender waits (up to 5 s) for the mirror to show a newer generation and sends again, at
  most twice, only while the caller says the action is still meaningful; otherwise it reports.
  Failures from a composer show in it (`role="alert"`); others become a toast in an
  `aria-live` region.
- **Notes.** `c` (or a gutter click) opens a composer on a line; `E`, `R`, and `D` act on the
  active note, as do the Edit / Reply / Delete buttons on a card. Saves are the direct intents
  `notes/add-user { fileKey, hunkIndex, body, target?, parentId?, expandedLineProof? }` and
  `notes/edit-user { noteId, body }`; deletes are `notes/remove-user` or `notes/remove-live`,
  which the session refuses with `note-has-replies` while replies remain. Bodies are checked
  first with the shared `isBlankReviewNoteBody` and `reviewNoteWithinSizeLimit`. A composer
  stays open, marked sending, until `/state` carries the note at or after the revision the
  save returned. `Ctrl+Enter` (`⌘+Enter` on macOS) saves; `Esc` cancels, asking first when the
  body is not empty. Composers never use the terminal's shared draft slot. A composer cannot be
  discarded while its save is in flight (Cancel is disabled and `Esc` does nothing until the
  session answers), so a refusal always finds the draft and shows its message.
- **Line ranges.** Hovering a line shows Pierre's gutter button; a click opens a composer on
  that line, and a drag (or shift-click) across line numbers on one side opens one on the
  range, through Pierre's line selection. Targets come from `noteTargets.ts`: a range must be
  fully drawn by the hunk; a line only an expanded gap drew is sent with its
  `expandedLineProof` (audit B10). The session accepts proof for one line only, so a range
  reaching into expanded context narrows to its first line. Several composers may be open. A
  new-note composer is keyed by file and the line it ends on, so a second pick ending on the
  same line retargets that composer (keeping its text) and focuses it; a reply or edit
  composer is keyed by its note, so a note has at most one wherever its card is drawn.
- **Drafts** are kept in this tab's `sessionStorage` (`hunk.review.drafts:<session>`, keyed by
  file key and anchor or note), so they survive a reload; saving or cancelling clears them, and
  a draft whose file's content identity changed is marked and offers only Discard. A draft
  whose file left the review is kept in storage and returns if the file does; the reader's
  text is never discarded for them. A composer whose line is not drawn (its expanded gap was
  collapsed, or a reload restored it with the gap closed) hangs from its owner hunk's line, as a
  note card does (`reviewComposerPlacement`), so an open draft on a file in the review is always
  visible.
- **Stable annotations.** Each file's Pierre line annotations keep their identity while their
  content is unchanged (`stableAnnotations.ts`), and every composer renders in its own host
  element with its own React root that moves into whichever slot Pierre draws, so an agent
  comment or a viewed toggle landing elsewhere never remounts an open composer, drops its
  "Discard this draft?" confirmation, or takes the reader's focus; a composer that held focus
  when its own line's slot was redrawn gets it back.
- **Shared toggles.** `a` sends `notes/set-visibility`; the filter field (`/`, the catalog's
  focus-filter command, which has no default chord) sends `filter/set` after 300 ms. Both are
  shared with the terminal and every other window, as the field's hint says.
- **Refresh.** The toolbar button and `r` post `/refresh`, the one host-only command the page
  runs (allowlisted in `BROWSER_ALLOWED_HOST_COMMANDS`, audit F4); the server paces refreshes at
  2 s, and the button reads "Refreshing…" until it answers.
- **Presentation defaults.** The toolbar shows `presentation.title` (the source label is its
  tooltip) and the shared filter. The session's theme, view options, and resolved keymap are
  the starting point; this browser's own theme and view choices win and persist, and the theme
  menu's "Use session theme" clears the override. A custom session theme applies its tokens;
  code highlights with its base Shiki theme, or GitHub's for its appearance, because Pierre
  takes a highlight theme by name or as a whole Shiki theme, so the theme's `syntaxColors` and
  scope overrides are not applied in the browser.
- **Shared filter.** Files the session's filter hides leave the stream and the sidebar, and the
  planner walks the same visible stream.

## Commands and keyboard

- **One table, keyed by the catalog.** `commands/webCommandTable.ts` classifies all 55
  commands of `core/run/commandCatalog.ts` in one record keyed by `AppCommandId`, so a new
  catalog entry fails to typecheck, and fails `webCommandTable.test.ts`, until the page decides
  about it. Identity, titles, and chords come from the catalog; the page supplies handlers
  only for what it implements.

  | Class                | Count | Commands                                                                                                                                                                         |
  | -------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Implemented          | 38    | navigation and annotated navigation, scrolling, view keys, the gap toggle, notes (`c` `E` `R` `D`, save, previous/next), `a`, copy hunk (`Y`), focus filter, refresh, help (`?`) |
  | Deferred: renderer   | 1     | hunk headers (`m`): Pierre draws `@@` rows only in its built-in separator modes, which cannot coexist with the page's gap separators                                             |
  | Host-only (audit F4) | 5     | quit, edit in `$EDITOR`, agent skill, feedback, open in browser; extension commands are never in the table. Refresh is host-only but allowlisted (above)                         |
  | Terminal-only        | 12    | focus-area toggle (Tab is native), visual selection and copy (native selection), line-cursor align and styles, menu bar, copy decorations, file presentations                    |

- **Semantic commands lower, never re-derive.** Hunk and file navigation and the gap toggle go
  through `lowerAppCommandToReviewIntent` and `applyReviewIntent` on the page's local store,
  so `]` plans the same move, with the same clamp and cross-file rules, as in the terminal.
- **Keymap.** Chords are the shared grammar (`extension-api/keys.ts`) and labels the shared
  `core/run/keyChordLabels.ts`, which the terminal's `ui/lib/keymap.ts` now re-exports (audit
  F3). The page starts from the catalog's default chords; the host's resolved keymap from the
  shared-state route replaces them through the same `WebKeymap` shape, and carries the page's
  own remappable `hunk.web.*` commands beside the catalog's. The host applies the browser's
  slash-for-filter default before resolving user bindings, so a slash remap or explicit filter
  unbind is never replaced by a page-side fallback. `keyboard.ts` maps a DOM
  `KeyboardEvent` onto the grammar's structural key event (Caps Lock `G` is `G`, never `g`) and
  masks what the browser owns: every Ctrl, Cmd, or Alt chord (so `ctrl+d`/`ctrl+u` stay the
  browser's and `d`/`u` page), Tab, and the function keys. A printable symbol typed through
  AltGr (Windows reports Ctrl and Alt together, or the `AltGraph` state) or Option (macOS
  reports Alt alone) is the character, so `[` `]` `{` `}` work on German and Nordic layouts;
  Alt with a letter or digit, and any Ctrl or Cmd chord, stay the browser's. Nothing fires in
  a text field. A focused control keeps the keys that operate it: Space and Enter on a button,
  Space on a checkbox (the "Viewed" boxes), the arrow keys on a radio or range input, the
  scroll keys (arrows, paging, Home, End, Space) in a focused scroll region such as the side
  panel body, and the arrow and paging keys in a composite widget (the layout radio group, the
  theme listbox, the files tree). Letter shortcuts still run from a scroll region. Toggle
  commands (`V`, `p`, the view toggles) run once per press and ignore key auto-repeat.
- **Reveal and anchoring.** A `hunk` reveal puts the selected hunk just under the sticky file
  header, `file-top` puts the header at the top, `none` leaves the viewport alone. A hunk in a
  file that has not mounted is scrolled to by estimate and corrected when the file draws. When
  the reader scrolls by hand and the scroll settles, the hunk nearest the viewport's middle
  becomes the selection through `selection/anchor` — the terminal's policy, now
  `reviewHunkIndexAtOffset` in `core/review/viewportAnchor.ts` (audit B11) — so the next `]`
  continues from there. A target the page just revealed holds the selection while it stays
  where the reveal put it, so files mounting nearby cannot steal it.
- **Mouse parity.** Clicking a hunk's rows selects it without scrolling; clicking a sidebar row
  selects the file and jumps. The selected hunk carries the terminal's accent rail, measured
  from the rows Pierre drew for the hunk's model rows (`hunkGeometry.ts`); expanded gap lines
  are not part of the hunk. Focus runs toolbar, sidebar, stream, with visible rings.
- **Structure for assistive technology.** The first tab stop is a "Skip to review" link that
  focuses the stream without touching the address, whose fragment is the deep link. The review
  column is the `main` landmark, the review title its `h1`, and each file header an `h2`; the
  side panel and dialogs head their own sections. The sidebar's edge is a window splitter like
  the side panel's: arrows, Home, and End.
- **Focus return.** Removing the focused control never leaves focus on `<body>`
  (`app/focusReturn.ts`): a saved, edited, or replied-to note's card takes it from the
  composer, a cancelled new note and a deleted note give it to the stream, a hidden sidebar or
  side panel to its toolbar toggle, and Escape in the filter to the stream. Refresh keeps it.
  Focus that was elsewhere is not moved.
- **Announcements.** One polite region (`actions/announcer.tsx`) speaks the place a reveal
  reaches ("src/app/main.ts, hunk 2 of 2", with the note's text when navigation lands on a
  note), 400 ms after navigation pauses, so a held `]` speaks once. It also speaks "Note
  saved", "Note deleted", and agent notes shown or hidden. Scrolling is silent.
- **Gap affordances.** A collapsed gap that can expand shows the terminal's `▾`; context that
  cannot shows `··· ···`. An expanded gap is collapsible in place from a "Hide N unchanged
  lines" control over its first line (the terminal's wording), as well as from the header.
  Pierre slots a custom separator into the line-number gutter, so the row sizes itself to the
  code column (or to the diff, under wrapped lines) and gives that width back as a negative
  margin: it spans the diff without widening the gutter to fit its words.

## Palette, help, go-to-file, and deep links

- **Page-only commands.** `core/run/webLocalCommandCatalog.ts` declares what only a page can
  do under `hunk.web.*` ids: the palette (`Ctrl+K`, `⌘K` on macOS), go to file (`Ctrl+P` /
  `⌘P`), find in the diff (`Ctrl+F` / `⌘F`), copy review link, copy link to this hunk or note,
  use session theme, and files as a tree or a list. The rule: a command with a terminal meaning goes in the shared catalog and is
  classified in `webCommandTable.ts`; only a command with none is declared there. These ids
  never reach the catalog or a review action. The declaration lives in `core/run` because the
  host reads it: `app/review/sharedState.ts` folds the user's `[keybindings]` over the
  remappable ones beside the catalog and publishes them in the review's keymap, and the
  terminal surfaces read the names to accept an entry for one without binding it. These
  three are the only modified chords the page claims from the browser (`Ctrl+P` would print);
  they are matched in `commands/webLocalCommands.ts`, never enter the keymap, and are not
  remappable. Find gives its chord back when pressed in its own field, over a modal dialog, or
  before a review is shown.
- **Palette.** Lists exactly the implemented catalog commands (host-only and terminal-only ones
  never are) and the page's own, each with its title, category, and the chord the page binds
  (`paletteEntries.ts`). Fuzzy subsequence matching; recently run commands lead (ids kept in
  `localStorage`, no review data). An ARIA combobox owning a listbox; Escape closes and focus
  returns to what had it.
- **Help** (`?`). The sections and wording are `core/run/helpSections.ts`, shared with the
  terminal's help dialog (`ui/lib/helpContent.ts` now reads them from there). A row shows only
  commands the page implements and binds, with the page's chords; terminal-only rows (F10)
  are dropped, and a Browser section lists the page's own chords and the composer's save chord.
- **Go to file.** Fuzzy over the files the shared filter leaves visible, with the sidebar's
  change letter and stats (`core/review/fileLabels.ts`).
- **Deep links (audit G3).** The fragment carries `at=<address>` in the shared grammar,
  `core/review/address.ts` (file, hunk, line, note over percent-encoded semantic ids, strictly
  parsed), beside the capability parameter, which is stripped on load and never written here.
  The address is resolved once the document arrives, before the page writes its own position;
  an address the review cannot honor moves nothing and says so. A target shared state hides
  (the filter, hidden agent notes) is named in a toast with its reason; a file this browser's
  "Hide viewed" hides is revealed instead (see Viewed files). Navigating rewrites the
  current history entry (`replaceState`); a deliberate jump (go to file, a sidebar file) adds
  one (`pushState`), so Back and Forward return through them, unless the reader is already
  where the jump lands (clicking the same file again adds nothing). "Copy link to this hunk or
  note" copies the full link with the capability, on purpose. A link pasted into a tab already
  on the session navigates within the page; `watchReviewCapability` moves its key into tab
  storage and out of the address on `hashchange` and `popstate`, and history writes never carry
  it.

## Find in the diff

The page mounts only the files near the viewport, so the browser's own find misses the rest.
`hunk.web.findInDiff` opens a bar, in the summary strip's row so no code moves, that searches
every file the stream shows, under the shared filter and "Hide viewed".

- **Shared search.** Matching, smart case, visiting order, and counting an unchanged line once
  are `core/review/search.ts`, which the terminal's bundled content search also uses;
  `test/review-conformance/searchFixtures.ts` holds both to the same matches. It searches hunk
  lines, not the unchanged lines inside gaps.
- **Bounded marks.** The count and stepping cover every match, but a file paints at most 2,000
  marks and a line at most 100, kept around the current match. Each mark is measured and drawn on
  its own, so a one-letter query over a long file would otherwise hold the page for seconds.
- **Page-local.** The query is never sent, and find works after the session ends. A jump moves
  the selection, which the focus report sends as for any other jump.
- **Long reviews.** The search waits for a 120 ms pause, then counts files in 8 ms slices from the
  file on screen, and moves before the total is known. Only counts are kept; matches are built for
  the file stepped into, and marks for files near the viewport. Files are counted as they land,
  and a reload finds the current match again.
- **Moving.** A match on screen is only selected. Any other uses the reveal point and a local
  `selection/select`, which also opens a collapsed file and returns rendered Markdown to its diff.
  Unwrapped code then scrolls sideways to the match.
- **Scroll anchoring** is off for up to 3 s around a jump. Quick steps between far files mount and
  drop many at once; Chrome's anchoring then moved the viewport thousands of pixels, which the
  stream took for the reader scrolling. The stream's reveal hold keeps the line in place instead.
- **Marks** share `highlightGeometry.ts` with agent marks. It indexes the drawn lines once per
  measurement and reuses one `Range`: the browser updates every live range on each DOM change,
  and one per mark made replacing 6,000 marks take seconds.

## Side panel and review tools

- **Panel.** A right-hand panel docked beside the stream: tabs (ARIA tabs pattern), a close
  button, and a left-edge resizer (260–640 px). Open state, width, and tab persist per browser
  under `hunk.review.panel`; without a stored choice it stays closed at every width, and
  opens on Notes when the review has notes, else Overview. The summary strip above the stream
  (`overview/SummaryStrip.tsx`, outside the scrolling stream so its geometry is untouched) has
  an Overview button that opens it. The toolbar's last button toggles it; the stream's width
  for `auto` layout subtracts it.
- **Narrow windows** (`panel/usePaneOverlay.ts`). At 700 CSS px or less, which includes a desktop
  at 400% zoom, a docked sidebar or panel would leave the code a sliver, so each covers the stream
  instead, one at a time, over a scrim. Neither is open on load, whatever is stored, and opening or
  closing one stores nothing, so widening the window brings the docked choices back. The stream
  keeps its full width, so `auto` layout does not change behind a pane. Opening moves focus into the
  pane and makes the covered review `inert`; the toolbar and review bar stay in view and usable,
  so the pane is not a modal dialog. Escape, the scrim, and the toggle close it and return focus to
  what opened it. A file or note choice closes it and focuses the stream, as does any `review`
  command except scrolling, which is ignored while the stream is covered.
- **Commands.** The panel's commands are page commands in `core/run/webLocalCommandCatalog.ts`,
  so the palette and help list them: `p` toggles the panel and `O` shows the Overview. A page
  command may declare plain `keys` in the shared chord grammar; `panel/panelCommands.ts` binds
  every remappable page command through the page's keymap, using the chords the host resolved
  for it (the shipped ones only for a keymap that carries no entry for the id), and a test
  keeps the shipped chords off every catalog default.
- **Overview.** Every figure is `selectReviewOverview` (`core/review/overview.ts`) over the
  visible files and the shared state's notes and viewed marks: totals with a `≥` lower-bound
  mark, "meaningful" totals beside them (tests, docs, and generated files excluded by the path
  policy in `core/review/fileRoles.ts`), the change-kind breakdown, a size class (Kubernetes'
  `size/*` thresholds on meaningful lines), per-directory rollups largest first (single-child
  chains compacted), the largest files by churn, notes per file by origin, and viewed progress
  once a file is marked. Bars are decorative stacks of the badge colors; every row states its
  numbers in text with `+`/`−` signs. A file row jumps to the file, a directory row to its
  first file. The conformance corpus runs the selector over a live host and over the shared
  state the page reads, so both report the same numbers.
- **Notes.** Every visible note as threads grouped by file, from `selectReviewNoteList`
  (`core/review/noteList.ts`): stored notes in the order keyboard note navigation walks
  (`selectNavigableStoredReviewNotes`), sidecar annotations placed beside them by owner hunk and
  line, first on a shared line as the terminal draws them. Threads show their root with a reply
  count until expanded. The tab's author filter (agent, reviewer, browser-written —
  `originalSource: "browser"`) and text search are its own and change nothing else. Choosing a
  note applies `selection/select` locally with a note reveal and `activeNoteId` for a stored
  note (a sidecar note is revealed by id), so the stream scrolls to the card; nothing is sent.
  `N` (`hunk.web.showNotes`, a page command listed in the palette and help) opens the tab. Read-only: notes are written in the stream.
- **Minimap.** A 44 px canvas at the stream's right edge, drawn from geometry, never from the
  DOM: the stream hands over each file's body height as it lays it out (measured once drawn,
  reserved from rows before, `ReviewStreamController.bodyHeights`), and hunks sit at their row
  fractions from `reviewHunkRowFractions` in `core/review/geometry.ts`. `minimapProjection.ts`
  coarsens to one bin per device pixel, so cost is linear in files, hunks, and track pixels; a
  2,000-file review repaints in well under a frame (the `hunk-minimap-redraw` performance
  measure). It marks file boundaries (when a file's band is at least 3 px), added and removed
  regions in the badge colors, notes, agent marks, the selected hunk, viewed files dimmed, and
  the viewport. Click and drag center the viewport there. It repaints on scroll (one frame at
  most), resize, layout, gaps, notes, reload, and theme, and hides below a 1000 px viewport or
  a 560 px stream; the page command `hunk.web.toggleMinimap` (palette) turns it off or on for
  this browser. Mouse only and `aria-hidden`: the stream scrolls from the keyboard. The
  stream's measured width now follows the page once it mounts (it read 0 before, so `auto`
  layout always chose unified).
- **Image previews.** A binary file whose path names a raster image format and whose first
  bytes carry that format's signature (`previews/imageSniff.ts`: PNG/APNG, JPEG, GIF, WebP, BMP,
  ICO) replaces "Binary file skipped" with a preview: side by side, swipe, or onion skin, with
  dimensions and byte sizes over a checkerboard; an added or deleted image shows its one side.
  Each side's `bytes` resource is read whole (refused past 16 MiB with the catalog's
  `resource-too-large`), wrapped in a `Blob` typed from the sniffed signature, shown only through
  `<img>`, and its URL revoked on unmount. Small images are enlarged by a whole factor (at most
  8×, pixelated); both sides share one box in the stacked modes. Bytes that are not an image or
  do not decode keep the placeholder; a failed read shows the catalog message. Reads queue at
  the daemon while the session's share of the read budget is busy instead of failing.
  - _Raster only._ Every blob the page mints has a type from the fixed `PREVIEW_IMAGE_MIMES`
    allow-list, checked again just before `URL.createObjectURL`. SVG is refused: inside `<img>`
    it is inert, but "Open image in new tab" on a `blob:` URL typed `image/svg+xml` renders it
    as a document in the review origin, and whether its script runs there depends on whether
    the browser applies the page's CSP to blob documents. A text SVG keeps its ordinary text
    diff, as before; a binary one keeps "Binary file skipped". AVIF is refused because its
    decoded size cannot be bounded cheaply from the container (the `ispe` box is one of several
    item properties, and sequences add more).
  - _Bounded decode._ A few-KB file can declare a size that decodes to gigabytes, and previews
    mount on scroll with swipe and onion skin decoding both sides. Before a blob exists, the
    header dimensions are read for every accepted format (PNG `IHDR`; GIF logical screen; JPEG's
    first SOF segment, walking marker lengths; WebP `VP8 `/`VP8L`/`VP8X`; BMP core and info DIB
    headers; every ICO entry and the PNG or DIB it points to, so a lying directory cannot hide a
    large embedded image). The readers are bounds-checked and return nothing on truncated or
    malformed bytes; an image whose size cannot be read is not previewed. One past 16,384 px on
    a side or 50 megapixels in total shows the placeholder with its size ("Image too large to
    preview: 30000 × 30000").
- **Rendered Markdown.** A Markdown file with a `source` resource gets a header toggle between
  its diff and its rendered new text (old text for a deleted file). `previews/markdown.ts`
  parses a subset (headings, paragraphs, emphasis, strong, strikethrough, inline and fenced
  code, lists, block quotes, links, rules, pipe tables) into a tree with no node that carries
  markup, and `MarkdownView.tsx` builds React elements from it: raw HTML stays text, only
  `http:`/`https:` links render (with `rel="noopener noreferrer"` and `target="_blank"`), and
  images show their alt text. The choice is per file and per tab.
  - _Linear work on hostile text._ The source is attacker-authored and parsed on the main
    thread, so the parser uses no regular expressions: block and inline syntax is recognized by
    forward scans with no backtracking (a cubic heading pattern once took 11 s on 4 KB). Inline
    lookahead (`]`, link targets, code-span closers) comes from per-line tables built in one
    pass, so unmatched openers never rescan. Emphasis is paired in one delimiter-stack pass per
    line with CommonMark's flanking rules, skipping code spans, escapes, links, and autolinks as
    units, so a closer never lands inside a code span or after a backslash and mixed runs such
    as `*a **b** c*` and `**bold *it***` nest. Lists keep a tab as indentation and a loose list
    (blank lines between items) as one list; a table needs a divider with the header's column
    count. Each nesting level
    (capped at 12) reads its lines a bounded number of times; tests assert the parser's step
    count stays within a fixed multiple of the input length, with wall-clock bounds as a backstop.
  - _Bounded output._ Lines over 10,000 characters skip block detection and render as paragraph
    text, and are not scanned for inline markup. Tables keep at most 64 columns, say so only when that
    cap cut something (extra cells in a shorter table are dropped quietly), and never pad short rows (padding let 12 KB of pipes produce 4 million cells).
    A document stops at 50,000 nodes with a visible "Preview truncated" note. Sources over
    512 KiB are not parsed at all: the rendered view says why and shows the diff beneath.

## Viewed files

A file's "Viewed" mark is shared review state (`files/set-viewed`, sent through
`actions/reviewActions.ts`): the terminal, every page, and the Overview see the same marks, and
the shared-state snapshot lists only marks that still match each file's `contentIdentity`.

- **Marking.** Each file header has a "Viewed" checkbox; each flat sidebar row has one beside
  its button; tree rows show the mark as a decoration (`✓` viewed, `Δ` changed since viewed),
  because Pierre's tree rows take text decorations only. `V` (`hunk.web.toggleViewed`; the
  catalog's `v` is visual selection) and the palette toggle the selected file. A toggle starts
  from the mark the file is heading to, so a double press or double click inverts instead of
  sending the same value twice, and sends go out in order per file. The gesture captures the
  file's content identity: a send refused for a reload in progress is sent again against the
  new generation only while the file still has that identity, so a mark is never applied to
  content the reader did not see.
- **Composers.** Opening a composer (`c`, reply, edit, a gutter pick) first shows that file's
  diff: a rendered Markdown file returns to Diff and a collapsed viewed file expands.
- **Composer placement** (`notes/composerViewport.ts`). `c` writes on the selected hunk's default
  line while that line is in view, else on the hunk's drawn line nearest the middle of the
  viewport, so a tall hunk never opens its composer off screen. A composer just asked for that
  sits past an edge is scrolled clear of it, once: one that remounts as its file does never pulls
  the viewport. Canceling gives back the place that scroll moved the reader from, unless they
  have scrolled since.
- **Progress.** The review bar along the bottom shows "12 of 47 viewed" over the files the
  shared filter leaves visible, counted by `countReviewViewedFiles` in `core/review/overview.ts`,
  which the Overview tab uses too. Beside it, "Next unviewed" names the first file after the
  selected one (wrapping) not marked viewed (`viewed/nextUnviewed.ts`) and opens it through
  the sidebar's jump. The bar also shows key hints read from the page keymap by command id
  (`app/reviewBarHints.ts`; hidden from assistive technology, since help is the accessible
  list), the note count, which opens the Notes tab, and "Copy notes for agent", which copies
  the visible notes as Markdown (`core/review/notesMarkdown.ts`). Its actions are page-local, so they
  work after the session ends.
- **Changed since viewed.** The snapshot cannot say a file _was_ viewed before its content
  changed, so the page remembers per session and per browser the content each file was last
  seen marked at (`viewed/viewedFiles.ts`, `localStorage` key `hunk.review.viewed.<session>`,
  not written while empty, and other sessions' keys beyond the eight most recently listed are
  pruned on load).
  A file remembered at other content and not marked now shows "Changed since viewed" until it
  is marked again or cleared. A mark the snapshot stops listing while the file still has the
  remembered content was cleared by someone (this page, another browser, the terminal), not
  dropped by a change, so it is forgotten and cannot later turn into "Changed since viewed".
- **Collapsing.** A viewed file's body collapses to one row ("Viewed · show changes") that
  expands it on click; an expanded viewed file offers "Collapse" in its header. A hunk reveal
  into a collapsed file (a note jump, an agent's navigation, a deep link) expands it in the same
  render so the stream lands on the hunk, and hunk navigation (`[`, `]`, `{`, `}`) that enters
  a collapsed file opens it even when it crosses in at the file's top. File navigation (`,`,
  `.`, the sidebar) lands on the collapsed row and leaves it collapsed. Collapsed bodies are not
  `.file-body`, so they never replace a file's measured height; each body is observed from
  creation to removal, so one re-created by expanding is measured like the first.
- **Hide viewed.** A per-browser toolbar toggle (`hunk.web.toggleHideViewed`, `localStorage`
  key `hunk.review.hideViewed`) removes viewed files from the stream, the sidebar, and the
  minimap, and the page's store passes them to the planner as its `hiddenFileKeys` fact, so
  relative navigation walks past them the way it walks past filtered files.
  - _Hiding the selected file._ When the selected file becomes hidden (marked viewed with the
    toggle on, or the toggle turned on), the selection moves to the next shown file, else the
    previous one (`selectNearestShownFileKey` in `core/review/selectors.ts`), without scrolling,
    so navigation continues. This differs on purpose from the shared filter, which keeps a
    filtered-out selection: hiding follows from finishing the file. With nothing shown, the
    stream says every file is viewed and hidden and offers "Show viewed files".
  - _Explicit jumps reveal._ Relative navigation never lands on a hidden file, so any reveal
    that does was asked for by name: a deep link, back and forward, go to file, an Overview
    row, a Notes-tab row, or an agent's `hunk session navigate`. That one file is shown,
    expanded, despite "Hide viewed" until the next explicit jump lands elsewhere or the toggle
    is flipped; scrolling away keeps it. An agent saying "look here" is never dropped, and a
    deep link to such a file lands rather than explaining why it cannot.

## Pierre findings that shaped the client

- **Rendering model.** Each file is a `<diffs-container>` custom element with an open shadow
  root, an adopted base stylesheet, a theme `<style>`, and HTML injected from Shiki's HAST. Page
  CSS does not reach inside; theme through Pierre's options, its `--diffs-*` custom properties,
  or the `unsafeCSS` option (one more `<style>`, already allowed).
- **Theming.** `theme` takes a bundled name or `{ dark, light }` with `themeType: "system"`;
  custom Shiki themes are `ThemeRegistration` objects. Hunk's `AppTheme` tokens will need a
  mapping to a Shiki theme plus `--diffs-*` overrides.
- **Windowing.** Pierre ships `Virtualizer`/`useVirtualizer` and a multi-item `CodeView` with
  scroll targets and `VirtualFileMetrics`. M4 should evaluate `CodeView` against the plan's
  "reserve heights from `splitLineCount`/`unifiedLineCount`" approach before writing its own.
- **Inline notes.** `lineAnnotations` plus `renderAnnotation` render React content in the diff
  flow beside a line, the slot for note cards.
- **Line selection.** `enableLineSelection` with `onLineSelectionStart`, `onLineSelectionChange`,
  `onLineSelectionEnd`, and `onLineSelected`, plus a controlled `selectedLines` range and
  `renderGutterUtility` — the hooks for mouse line-range comments.
- **Workers.** Highlighting runs on the main thread. Pierre's `WorkerPoolContextProvider` takes
  a `workerFactory: () => Worker`; adopting it needs a second build entry for
  `@pierre/diffs/worker/worker.js`, an asset name in the manifest, and `worker-src 'self'`.
- **Input.** The shared `ReviewFile` is already Pierre-shaped (hunks, content blocks, line
  arrays, row counts), so the page hands Pierre parsed metadata from the canonical file instead
  of re-parsing the `patch` resource. Pierre treats metadata with an unchanged `cacheKey` as
  the same diff, so the projection derives the key from the content identity plus the filled
  gaps.
- **Trees.** `useFileTree({ paths, initialExpansion, search })` plus `<FileTree model>`, keyed by
  canonical path strings, with `setGitStatus` and icon configuration. It renders through Preact
  inside a shadow root, costs about 240 KB of entry chunk, and is still a beta: pinned exactly.
  `1.0.0` was published three days before this spike and is held back by the repository's
  seven-day `minimumReleaseAge`; `1.0.0-beta.6` is the newest eligible release.

## Tests

- `packages/hunk/src/session/broker/reviewPageServer.test.ts` — headers, content types, 404s,
  traversal, HEAD, methods, gzip negotiation, identical documents, no capability-shaped token,
  and the route inside a real daemon behind its Host/Origin checks.
- `packages/hunk/src/session/broker/reviewPageAssets.test.ts` — manifest grammar, directory and
  archive stores, and the source build running at most once per daemon.
- `packages/hunk/src/web/**/*.test.ts` — the API client (window boundaries, digest and size
  refusals, bounded parallelism, abort), event reader (SSE splitting, chunked reassembly,
  digest refusal), event stream (backoff with a fake clock, terminal states), mirror (ordering,
  progressive load, wanted files first, supersede, failed reload), load order, and store
  (local intents, gap source, reload).
- `test/review-conformance/` registers the browser mirror as an ordering consumer, the
  browser event reader as an event consumer, and the browser file projection as a geometry
  consumer (gaps, empty reasons, and the rows an expanded gap puts in Pierre's metadata), and
  the composer's blank-body check against the note-body corpus.
- `test/web/review-stream.e2e.ts` drives a rich review (rename, new, deleted, binary,
  too-large, gaps, a non-ASCII path, many files): progressive load, sidebar and stream jumps,
  layout and theme switching, gap expansion, reload keeping the reader's place, and axe;
  `test/web/review-large.e2e.ts` keeps a 2,000-file review responsive and draws a file jumped
  to with go-to-file or `hunk session navigate` long before the rest have loaded.
  `test/web/review-screenshots.e2e.ts` captures the page when `HUNK_WEB_SCREENSHOT_DIR` is set.
  `test/web/review-notes.e2e.ts` drives a headless session with the agent's own commands:
  sidecar and STML notes, live comments added, batched, replied to (and a reviewer reply),
  removed, and cleared; `hunk session navigate`; agent highlights; annotated navigation; a
  custom theme from config with the session-theme override; the reader's position reported to
  `hunk session context`; notes and position across a reload; and axe with notes showing.
  `test/web/review-languages.e2e.ts` highlights `.mts` and `.cts` files.
  `test/web/review-palette.e2e.ts` covers the palette (recent first, focus restored, axe),
  help, go to file with the filter, deep links on load, back and forward, and copied links.
  `test/web/review-find.e2e.ts` covers find: unmounted files, count and wrap, focus return, the
  chord left to the browser, the filter, collapsed and rendered files, a reload, an ended
  session, long lines, axe, and phone width.
  `test/web/review-interactive.e2e.ts` writes through the page: the note lifecycle confirmed by
  `hunk session comment list`, a gutter-drag range and a note inside an expanded gap, drafts
  across a reload, filter and visibility reaching a second page, refresh after a file edit, the
  capability leaving the address, `too-many-notes`, a stale generation retried, and axe with a
  composer open.
  `test/web/review-viewed.e2e.ts` marks files from the header, the flat sidebar, and `V`;
  checks progress, the Overview, and a second page; collapses and expands; hides viewed files
  and navigates past them; shows "Changed since viewed" after a reload; and runs axe.
  `test/web/review-shell.e2e.ts` covers Space on the "Viewed" checkboxes, AltGr and Option
  hunk keys, the side panel's scroll keys, composers on collapsed and rendered files, a viewed
  mark racing a reload, double and held `V`, the tree sidebar's reclick and directory rows,
  repeated jumps in history, a pasted link's key, dialog focus restore, and a refused filter.
  `test/web/review-keyboard.e2e.ts` drives the page from the keyboard: hunk and file
  navigation with reveals under the sticky header, scroll-then-navigate anchoring, paging,
  the view keys and theme menu, the gap toggle, click-to-select, input-focus and
  browser-shortcut suppression, focus order, and axe with the theme menu open.
  `bun run test:web` builds the page first, so a stale bundle is never what runs.
- `test/web/review-page.e2e.ts` (`bun run build:web && bun run test:web`) — Chromium against a
  daemon and session run from source, asserting connection, file count, a highlighted Pierre
  diff, and zero CSP violations or console errors. Every page test runs Hunk itself as the
  session: `hunk patch <file> --web`, or `hunk diff --staged --web` in a git repository that
  `test/web/fixtures/rich-review.ts` writes (with an agent-context sidecar fixing the review
  order), and reloads it with `hunk session reload`. Set `HUNK_TEST_EXECUTABLE` to a compiled
  binary (after `bun run build:bin`) to run the daemon and session from it and exercise the
  embedded archive.
