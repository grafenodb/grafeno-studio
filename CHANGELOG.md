# Changes to Grafeno Studio and Grafeno Desktop

Grafeno Studio (the interface) and Grafeno Desktop (the Studio in native
windows) are one product with one version, released apart from the
Grafeno engine and tagged `v<version>`. A version's section here
is its release's notes; the release workflow refuses a tag whose version
has no section, or whose version differs from `desktop/Cargo.toml`,
`desktop/tauri.conf.json` and `studio/package.json`.

Each version says which engines it works with. It speaks to engines only
through their HTTP API, checks each one on connecting (`GET /v1/about`),
and hides what an engine lacks.

## 0.7.1 (2026-12-09)

Watching agents at work: the whole graph, tasks they hold, a graph that
stays drawn, and lists of facts, hyperedges and engrams.

- **Works with**: Grafeno engines of HTTP API version 1, from engine 0.1.0,
  as before. Held tasks need an engine with collaboration (0.10.0 and
  later; goals, 0.10.1).
- **Added**: a node limit beside **Show all** in the Graph view: 60, 200,
  500, 1,000 or 5,000 nodes, or **No limit** for every node, with the facts
  between them. The choice is kept.
- **Added**: **Refresh** in the Graph view (toolbar, right-click menu and
  `R`): what is drawn is read again, keeping the drawing, its layout and
  its pins; so are the namespace's counts.
- **Changed**: the Graph view stays drawn while other views or tabs are
  shown, and Live keeps watching; coming back finds the graph as it was.
- **Added**: tasks an agent holds (reserved or in progress) are drawn with
  a dashed ring and a small square in the holder's color, and named
  "held by …".
- **Fixed**: hiding an agent or a source in Live now hides it at once: its
  queued walks stop, and its entries leave the list (they kept playing).
- **Added**: under each namespace in the sidebar, **Held tasks** (the tasks
  agents hold, with who holds each), **Facts**, **Hyperedges** and
  **Engrams** lists, besides Nodes, Graph and Query. Facts and
  hyperedges show the nodes they connect; a node opens in the Explorer
  tab and the list's tab stays open. Engrams are listed strongest first.
  **Facts** used to open the Graph view, which now has its own entry.
- **Added**: a **Held tasks** filter in the Explorer, and "held by …" on
  tasks in its list.

## 0.7.0 (2026-12-09)

The engrams and the associative palace of engine 0.10.0, live traversal
of reads and writes in the Graph view, a 3D view, and hyperedges as part
of the graph.

- **Works with**: Grafeno engines of HTTP API version 1, from engine 0.1.0,
  as before. Engrams and the palace's associations need engine 0.10.0;
  Live needs an engine with `live.traversal` (0.8.0 and later).
- **Added**: engrams in the Graph view: each is drawn as rings in its own
  color, brighter and larger the stronger it is (its strength now, faded
  since its last use), named by strength and reason, with solid lines to
  its members as thick as it is strong; an **Engrams** switch hides them
  apart from other hyperedges. With Live on, an engram a walk touches is
  read again, so strengthening and pruning show as they happen. In 2D and
  3D.
- **Added**: in Palaces, on engines with `engrams` (0.10.0): a **Used
  with** tab for a room (the rooms its memories were used together with,
  strongest first, the memories that bridge them, whether a door joins
  them, and the members anchored nowhere); an **Engrams** switch on Walk
  (memories used together are one step each, shown as `~used with~`);
  and, under Enter, the decisions, experiences and memories from
  elsewhere the engine packed with the room. Review shows the door it
  proposes between rooms used together.
- **Added**: a **3D** view of the graph, beside the flat one (the 2D/3D
  switch in the Graph view's controls, remembered between visits). Nodes
  are lit spheres and nearer things are drawn larger and brighter; drag to
  orbit, right-drag or shift-drag to pan, wheel to zoom, and it turns
  slowly on its own until touched (a button turns that off). Selection,
  the inspector, the context menu, double-click to expand and Live (the
  walkers, what they light and what they make) work as in 2D.
- **Changed**: hyperedges are drawn apart from nodes in the graph: a
  diamond in their own color with a dashed rim, joined to their
  participants by dotted lines without arrows.
- **Added**: **Live** in the Graph view (engines with `live.traversal`):
  what reads walk in the namespace (queries, memory tools, traversals,
  from any client) is played back on the graph as it happens. A walker
  moves along each edge from where the walk stands and lights the node it
  reaches; what it passed fades slowly. Nodes and facts a walk reaches
  that are not drawn yet are read and added first. Walks of different
  activities play at the same time, and steps speed up when many are
  queued. A panel lists the latest walks with the work they came from
  (`query`, `tool:recall`, `http:k-hop`…) and who asked; sources can be
  hidden, and steps the engine dropped because the view fell behind are
  counted. The engine stores none of it, and while Live is on the
  Studio's own requests are quiet, so it does not watch itself. Needs
  `read` and `schema` in the namespace. Not in Grafeno Desktop yet: its
  requests go through the app, which does not stream.
- **Changed**: Live shows who did each walk (the agent an MCP server works
  as, else the account), each in its own color, with a filter per agent;
  hyperedges read are walked from the hyperedge to each participant; and
  what writes make is seen forming: a node made spreads rings, and a fact
  or hyperedge made grows from one node to the other (engines that send
  `new_node`, `new_edge` and `new_hyper`).
- **Changed**: hyperedges are part of the Graph view; the Hyperedges view
  is gone (its links open the Graph view on the hyperedge). **List** finds
  a hyperedge by label and draws it with its participants; with two nodes
  or more selected, **Relate them in a hyperedge…** creates one, a role for
  each; the inspector shows a selected hyperedge, to end, retract or
  delete it.


## 0.6.0 (2026-11-29)

The script editor for engine 0.7.0's statements, a container image, and
fixes to results and walks.

- **Works with**: Grafeno engines of HTTP API version 1, from engine 0.1.0,
  as before. The statements its editor completes and its snippets show
  (server settings, match rules, their training and blocking) need
  engine 0.7.0; older engines answer them with an error.
- **Added**: a container image, `ghcr.io/<owner>/grafeno-studio`, pushed
  with each release: the web build served by nginx as an unprivileged user
  on port 8080; with `GRAFENO_URL`, the engine's routes (`/v1`, `/health`)
  are passed to it, so the Studio and the engine share an origin. Checks
  build and test it on every change.
- **Added**: the script editor knows the engine's newer statements:
  `SHOW SETTINGS`, `ALTER SERVER SET/RESET`, `SHOW MATCH RULES`, `CREATE
  [OR REPLACE] MATCH RULE`, `TRAIN MATCH RULE`, `DROP MATCH RULE`, `CREATE
  FUZZY INDEX`, `db.match`, `db.searchFuzzy` and the `text.*` functions,
  with snippets for server settings, the maintenance window, a fuzzy
  index, a probabilistic match rule with blocking passes, training it,
  finding the same person and similar text.
- **Added**: the script editor formats GQ, and its tabs can be reordered
  by dragging and closed from a menu (this tab, the others, those to the
  right).
- **Changed**: the JSON view of a result gives each row as an object keyed
  by its columns, not a list of values.
- **Changed**: a walk (Record walk) shows each step with the names of its
  nodes and the types of its facts instead of their ids, and its graph
  keeps to its column instead of lying under the step and the controls.
- **Changed**: connecting takes the server's address and token first;
  signing in with an account is the other choice. A saved connection is
  opened again when the Studio reloads. The Overview refreshes the
  namespaces and their statistics on request and creates a namespace.
- **Changed**: Grafeno Desktop on Windows shows the Studio's own menus
  instead of the browser's context menu.
- **Fixed**: scrolling a result of more than 300 rows left the screen
  blank.

## 0.5.0 (2026-11-28)

Storage and indexing, for engine 0.6.0's storage work.

- **Works with**: Grafeno engines of HTTP API version 1, from engine 0.1.0,
  as before. Engines report no capability for the storage routes, so the
  Studio asks for `GET /v1/storage` once on connecting: Storage, indexing
  policies and aliases show only on engines that answer it (engine
  0.6.0); vector indexes on `@embedding` need engine 0.5.3.
- **Added**: a Storage view (owners): what the database takes on disk
  (the file, what is stored, free pages, space lost inside pages, each
  table largest first, each namespace's records on request), the work
  pending, whether values are compressed and the dictionaries trained per
  namespace, and the last compaction. **Compact now** gives the space
  deletes freed back while the server keeps working (optionally packing
  partly filled pages too) and shows the file before and after, the
  passes and the longest one, what a request waited at most.
- **Added**: storage migrations in the Storage view: every migration
  recorded in the file with its options, state and steps (done of
  estimated, results, errors), resuming one that stopped, and a new one
  planned first (a dry run that writes nothing) and then run: re-encoding
  records (compressed, envelope or JSON), retraining dictionaries,
  rebuilding indexes, verifying every record, the full-text and vector
  link formats and an indexing policy for the chosen namespaces.
- **Added**: indexing policies per namespace. A new namespace (a **+** in
  the namespaces sidebar, or New namespace in Ctrl+K) takes its policy
  with it, and Administration shows and changes the current one's: the
  mode (the server's default, automatic, hybrid or manual), rules per
  label and property (exact, range, full-text or none), exclusions, and
  the most automatic indexes a label gets. Overview lists each namespace's
  policy.
- **Added**: the index list says each index's origin (manual, or auto when
  the namespace's policy made it) and how many reads used it since the
  server started.
- **Added**: vector indexes on the node embeddings: Administration creates
  them on `@embedding` by default (with a dimension, nothing to fill),
  and marks them in the list; a list property stays available.
- **Added**: namespace aliases in Administration: create one, move it to
  another namespace in one commit, drop it.
- **Added**: script snippets for a vector index on the embeddings, an
  indexing policy, a write in batches (`CALL { … } IN TRANSACTIONS`) and
  switching an alias, and their keywords in completion.
- **Fixed**: the index form wraps its fields instead of letting the last
  ones overflow.
- **The client**: `@grafenodb/client` 0.4.0, whose methods for storage,
  migrations, compaction, indexing policies and aliases the Studio calls.
- **Fixed**: Grafeno Desktop showed an engine's raw message ("is open in
  another process …") instead of its own when a file was already open in
  another window or the service, with engines from 0.5.1.

## 0.4.0 (2026-11-22)

Hyperedges, for engine 0.5.0.

- **Works with**: Grafeno engines of HTTP API version 1, from engine 0.1.0,
  as before. Hyperedges need engine 0.5.0 (the `hyperedges` capability).
- **Added**: a Hyperedges view (shown when the engine reports the
  `hyperedges` capability): a namespace's hyperedges by label, each with
  its participants in their roles, properties and time, to end, retract
  or delete. A node's detail lists the hyperedges it takes part in, and
  the graph draws each hyperedge between drawn nodes as a small node
  joined to its participants, each line named by the role (a checkbox
  turns it off); selecting one shows it in the inspector.
- **Changed**: deleting nodes on an engine with hyperedges takes them out
  of the hyperedges they are in (one left with a single node is deleted),
  instead of failing.
- **The client**: `@grafenodb/client` 0.3.0.

## 0.3.0 (2026-11-13)

The Studio for engine 0.3.0: an agent's palaces seen as the agent reads
them, GraphML and CSV for other graph tools, and the published TypeScript
client in place of a copy of it.

- **Works with**: Grafeno engines of HTTP API version 1, from engine 0.1.0,
  as before. What a version lacks stays hidden: Palaces needs engine 0.3.0
  (the `tools` capability); GraphML and CSV need an engine that reports
  `import.graphml`.
- **Fixed**: Grafeno Desktop failed to open a database file about one time
  in 64: the engine took a session token starting with `-` for an option.
  The token now goes in one argument (`--token=…`).
- **The published client**: the Studio calls the engine through
  `@grafenodb/client` 0.2.2 from npm instead of a copy of the client kept
  in this repository, which is removed. With it, a transaction whose
  commit fails reports that failure as it is, with no rollback tried after
  it.
- **Palaces**: a view of an agent's palaces, read through the engine's
  memory tools and writing nothing: rooms and doors, a room entered with
  its checkpoint, its loci, a reflection on what is known and not known
  there, walks from a topic with how each memory was found and what
  supports it, routes along relations, and a palace's review proposals.
  Shown for engines with the `tools` capability.
- **GraphML and CSV**: Administration exports a namespace as GraphML, or as
  CSV of its nodes or its facts (typed headers), and imports those files,
  listing the rows it could not read and why. Shown for engines that report
  `import.graphml`; JSON Lines export and import stay as they were.
- **Unified application chrome**: Windows and Linux no longer add a native
  File/Edit/View menu above the shared Studio interface.
- **Stable script workspaces**: script tabs keep their explicit order and
  scroll horizontally; each script retains its own output while switching
  scripts or Studio views, and Messages remains selected when requested.
- **Focused query editing**: new libraries start with an empty `Script 1`,
  chart controls stay separate from their plot, and completion now covers
  namespace properties, dotted functions, procedures and engine algorithms.
- **Grafeno phase 16**: stored nulls and explicit property removal, explicit
  transactions in scripts, advanced indexes and constraints, named full-text
  and vector search, hybrid retrieval and the new analysis algorithms are
  available from the shared Web and Desktop interface.
- **Recorded query walks**: engines with `query.trace` can record a script's
  traversal and replay its anchors, expansions, filters and rows over the
  graph, entirely in the client.

## 0.2.1 (2026-11-08)

This release introduces the redesigned Grafeno Studio workspace across Web,
Windows and Linux while preserving compatibility with Grafeno HTTP API v1.

- **Graph database workspace**: a modern, light-first interface with Grafeno's
  visual identity, full-width module navigation and a hierarchical namespace
  explorer.
- **Restorable workspace tabs**: tools open as closable, namespace-aware
  documents and restore locally without retaining inactive graph renderers.
- **Improved data tools**: structured JSON results, complete JSON export,
  per-cell copy actions and shared saved-server management.
- **Graph workspace**: improved discovery, creation, analysis and filtering
  controls with clearer node and fact inspection.
- **One Overview document**: changing namespace updates the existing Overview
  tab instead of creating duplicate tabs.
- **Local script library**: scripts remain stored on the user's device through
  IndexedDB on Web and bundled SQLite on Desktop.
- **Responsive Web and Desktop parity**: the same production Studio bundle is
  used by browsers and the Windows/Linux clients.
- **Stable navigation**: namespace and tab changes avoid unnecessary view
  remounts, while sidebar transitions no longer expose compressed content.
- **Session controls**: signing out, disconnecting or closing a local database
  is available from a fixed action in the top-right header.
- **Packaging**: Windows NSIS/MSI, Linux DEB/RPM/AppImage and the hosted Studio
  ZIP are built from the same validated source.

## 0.2.0 (2026-11-07)

The first release on its own: the interface and the desktop app left the
engine's repository (engine phase 15).

- **Works with**: Grafeno engines of HTTP API version 1, from engine 0.1.0
  (older development builds without `GET /v1/about` are recognized from
  `/health`). Opening database files needs an installed engine with
  `grafeno serve --stop-with-stdin` and `grafeno restore` (engine 0.1.0).
- **Grafeno Desktop has no engine inside**: a database file opens with the
  engine installed on the computer, started for that window on a loopback
  port with a token of its own, and stopped cleanly with the file, the
  window or the app; without an engine, the start screen links to its
  installers.
- **Connections**: several windows, each with its own connection; saved
  servers; the local service found on its default address; clusters by
  their members. Connecting checks the server's token first, then an
  administrator signs in (or the first one is made, on a server with no
  accounts).
- **Grafeno's mark**, as the Grafeno site has it, in the Studio and the
  desktop app's icons.
- **The Studio**: checks each engine (`connect()`), refuses one with no API
  version in common, hides the views an engine lacks, and backs up through
  `GET /v1/backup`.
- **Graph benchmark**: a deterministic 1k–100k+-node benchmark is available
  in hosted Studio and Desktop builds and records time to first frame, pan
  frame rate, main-thread long tasks and the active layout mode.
- **Large script results stay responsive**: result graphs draw at most the
  2,000 most connected nodes and say how many were omitted; tables over 300
  rows keep only their visible window in the DOM.
- **Layout off the main thread**: graph physics runs in a module Web Worker
  and streams transferable position buffers while drawing and input remain
  responsive; unsupported hosts retain an automatic main-thread fallback.
- **Large graphs use WebGL2**: above 3,000 nodes, instanced nodes and edges
  render on the GPU with color picking for interaction; small graphs retain
  their existing Canvas look, and Canvas remains the automatic fallback.
- **Readable detail at every zoom**: large graphs prioritize visible labels
  by degree, progressively reveal lower-priority edges, and reserve arrows
  and edge labels for close views while keeping focused items visible.
- **Optional WebGPU layout for 100k+ nodes**: capable browsers and Desktop
  hosts run an approximate linear-cost compute layout; missing secure-context
  support, adapters, shader failures and device loss fall back automatically
  to the worker's d3-force layout.
- **Web and Desktop graph parity**: both releases use the same worker,
  WebGL2 renderer, zoom-aware detail, GPU picking and optional WebGPU paths
  from the shared Studio build.
- **Local script library**: scripts are isolated by server account and kept
  only on the user's computer, in IndexedDB on the web and bundled SQLite on
  Desktop. Existing `localStorage` scripts migrate automatically.
- **Portable scripts**: complete local libraries can be imported and
  exported as versioned JSON without credentials; individual `.gq` files
  remain supported and the toolbar reports local save state.
- **Responsive workspace**: compact and narrow layouts center page content,
  scroll dense toolbars safely, expose the script schema as a drawer, adapt
  forms and dialogs, and move graph inspection into a bottom sheet.
- **Graphene data workspace**: an icon-led toolbar exposes every Studio
  module across the top while a contextual namespace tree anchors the side,
  giving dense graph data the structure of a desktop administration client;
  Canvas and WebGL nodes retain the mark's green palette and geometry.
- **Restorable workspace documents**: tools open as closable namespace-aware
  tabs while node selections update the existing Explorer document; tabs
  restore locally per connection and keep inactive graph renderers unmounted.
  Ctrl+PageUp/PageDown cycles tabs and Ctrl+W closes the active one.
- **Data tools**: query results add a collapsible JSON tree, complete JSON
  copy and per-cell copy actions; the web connection screen now shares the
  saved-server list used by Desktop, including select and forget actions.
- **Graph workspace**: grouped discovery and analysis controls, loaded-graph
  label and fact filters, temporal filtering, and clearer contextual
  inspectors refine Graph Explorer without increasing its bounded loading.
- **One Overview document**: switching namespaces updates the global Overview
  tab instead of accumulating one Overview tab for every namespace.
- **Workspace validation**: the shared production bundle passes the complete
  Studio and Desktop test suites and the responsive shell matrix from
  1920×1080 through 1024×768 before native installer packaging.
- **Packaging validation**: Windows NSIS/MSI and Linux DEB/RPM packages build
  from the shared Studio bundle; package inspection confirms Desktop does not
  carry the Grafeno engine. AppImage and signing remain release-CI outputs.
- **Professional IDE chrome**: a dedicated left-aligned product identity row,
  full-width module bar, neutral dark surfaces, live System theme behavior and
  a reusable contextual inspector make the shared Web/Desktop workspace denser
  and more predictable without changing Grafeno's API contracts.
- **Stable workspace navigation**: sidebar transitions no longer expose
  compressed content, namespace and tab changes reuse the active view whenever
  possible, and a fixed header action closes or signs out of the current session.
- **Installers**: Windows (`.exe`, `.msi`, for the current user), Linux
  (`.deb`, `.rpm`, `.AppImage`); none carries an engine or installs a
  service. The Studio's web build as a `.zip`, for a web server.
