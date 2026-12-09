import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { HyperEdge } from "@grafenodb/client";

import { type Edge, type Node, describeError, displayName, formatTime, go, labelColor, loadConnection, setQuietReads } from "../api.ts";
import { HyperedgeCard, useParticipantNames } from "../components/Hyperedges.tsx";
import { NodeDetail } from "../components/NodeDetail.tsx";
import { useStudio } from "../context.ts";
import { isDesktop } from "../desktop.ts";
import { type EdgeInput, GraphEngine, type NodeInput, type Target } from "../graph/engine.ts";
import { Graph3DEngine } from "../graph/engine3d.ts";
import { loadExpandedGraph } from "../graph/expansion.ts";
import { cssVar, enginePalette, useThemeVersion } from "../graph/theme.ts";
import { Icon, type IconName } from "../icons.tsx";
import { ENGRAM, engramStrength, holderOf } from "../graph/engram.ts";
import { HYPER, type LiveBatch, QUIET_HEADER, WalkPlayer, hyperLink, liveUrl, made, parseEvents, walked, whoOf } from "../live.ts";
import { useTask } from "../ui.tsx";

/** Radius of a node, and of one whose neighbors are shown. */
const SIZE = 11;
const SIZE_EXPANDED = 13;

/** Graph algorithms that color nodes by group, run on the whole namespace. */
const COLOR_BY = {
  label: { title: "Label" },
  louvain: { title: "Community (Louvain)", settings: {} },
  leiden: { title: "Community (Leiden)", settings: {} },
  labelPropagation: { title: "Community (label propagation)", settings: {} },
  wcc: { title: "Connected component", settings: {} },
} as const;

/** Graph algorithms that size nodes by a score. */
const SIZE_BY = {
  none: { title: "Same size" },
  pageRank: { title: "PageRank", settings: { direction: "both" } },
  degree: { title: "Degree", settings: {} },
  betweenness: { title: "Betweenness", settings: { direction: "both", sample: 300 } },
  kCore: { title: "K-core", settings: {} },
  eigenvector: { title: "Eigenvector", settings: { direction: "both" } },
  harmonic: { title: "Harmonic centrality", settings: { direction: "both" } },
  clustering: { title: "Clustering coefficient", settings: {} },
} as const;

type ColorBy = keyof typeof COLOR_BY;
type SizeBy = keyof typeof SIZE_BY;

/** Group or score per node id, from one algorithm run. */
type Analysis = { values: Map<string, number>; groups: number; max: number };

type Menu = { x: number; y: number; target: Target; nodes: string[] };

const CLUSTER = "cluster:";

/** Hyperedges read for the nodes drawn, at most. */
const MAX_HYPEREDGES = 500;

/** Walks listed in the live panel. */
const FEED = 6;

interface FeedEntry {
  key: number;
  at: Date;
  source: string;
  /** The agent (or account) whose work it was. */
  who?: string;
  nodes: number;
  edges: number;
  /** What it made: nodes, facts and hyperedges. */
  made: { nodes: number; edges: number; hyperedges: number };
}

/** A color per agent (or account), the same for a name every time. */
function whoColor(who: string | undefined): string | undefined {
  if (!who) return undefined;
  let hash = 0;
  for (const char of who) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return cssVar(`--series-${(Math.abs(hash) % 8) + 1}`);
}

/** How many nodes “Show all” draws; `all` draws every node. */
const LIMITS = ["60", "200", "500", "1000", "5000", "all"] as const;
type Limit = (typeof LIMITS)[number];
const LIMIT_KEY = "grafeno.graph.limit";
/** Facts read for a limited “Show all”, per node drawn, at most. */
const FACTS_PER_NODE = 20;


/** A hyperedge being made from the nodes selected: its label and a role for each. */
interface Draft {
  label: string;
  roles: Record<string, string>;
}

type LiveStatus = "off" | "connecting" | "watching" | "error";

/** Ids that stand for a node of the namespace (not a community or a hyperedge). */
const isNode = (id: string) => !id.startsWith(CLUSTER) && !id.startsWith(HYPER);

async function analyze(
  graph: ReturnType<ReturnType<typeof useStudio>["client"]["namespace"]>,
  name: string,
  settings: Record<string, unknown>,
): Promise<Analysis> {
  const result = await graph.algorithm(name, { settings });
  const values = new Map<string, number>();
  for (const row of result.rows as [{ id: string }, number][]) values.set(row[0].id, Number(row[1]));
  const all = [...values.values()];
  return { values, groups: new Set(all).size, max: Math.max(0, ...all) };
}

export function GraphView({ seed }: { seed?: string }) {
  const { client, connection, namespace, revision, newNode, newEdge, confirm, changed, toast, supports } = useStudio();
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const minimap = useRef<HTMLCanvasElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const filterBox = useRef<HTMLDivElement>(null);
  const filterMenu = useRef<HTMLDivElement>(null);
  const engine = useRef<GraphEngine | Graph3DEngine | null>(null);
  // Flat (2D) or in space (3D); the choice is kept between visits.
  const [mode, setMode] = useState<"2d" | "3d">(() => (localStorage.getItem("grafeno.graph.mode") === "3d" ? "3d" : "2d"));
  const [spin, setSpin] = useState(true);
  const rootRequest = useRef(0);
  const [limit, setLimit] = useState<Limit>(() => {
    const saved = localStorage.getItem(LIMIT_KEY);
    return (LIMITS as readonly string[]).includes(saved ?? "") ? (saved as Limit) : "60";
  });
  /** What “Show all” read: drawn with what expansions and walks bring. */
  const bulk = useRef<{ nodes: Map<string, Node>; edges: Map<string, Edge>; limit: Limit } | null>(null);
  /** Bumped to read the drawn graph again without clearing it. */
  const [reload, setReload] = useState(0);
  // A seed may be a hyperedge (`hyperedge:<id>`): its participants are drawn.
  const seedNode = seed && !seed.startsWith(HYPER) ? seed : undefined;
  const [expanded, setExpanded] = useState<string[]>(seedNode ? [seedNode] : []);
  const [nodes, setNodes] = useState(new Map<string, Node>());
  const [edges, setEdges] = useState(new Map<string, Edge>());
  const [hidden, setHidden] = useState(new Set<string>());
  const [collapsed, setCollapsed] = useState(new Set<number>());
  const [selected, setSelected] = useState<string[]>(seed ? [seed] : []);
  const [hyperOpen, setHyperOpen] = useState(false);
  const [hyperList, setHyperList] = useState<HyperEdge[]>([]);
  const [hyperLabel, setHyperLabel] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const hyperBox = useRef<HTMLDivElement>(null);
  const hyperMenu = useRef<HTMLDivElement>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [search, setSearch] = useState("");
  const [validAt, setValidAt] = useState("");
  const [labelFilter, setLabelFilter] = useState("");
  const [edgeFilter, setEdgeFilter] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [colorBy, setColorBy] = useState<ColorBy>("label");
  const [sizeBy, setSizeBy] = useState<SizeBy>("none");
  const [groups, setGroups] = useState<Analysis | null>(null);
  const [scores, setScores] = useState<Analysis | null>(null);
  const [showMap, setShowMap] = useState(true);
  const [hyperedges, setHyperedges] = useState(new Map<string, HyperEdge>());
  const [showHyperedges, setShowHyperedges] = useState(true);
  // Engrams (hyperedges labeled `Engram`) can be hidden apart from the rest.
  const [showEngrams, setShowEngrams] = useState(true);
  const hyperedgesOn = supports("hyperedges") && showHyperedges;
  const { busy, run } = useTask();
  const theme = useThemeVersion();
  // Live traversal: walks streamed by the engine, played back on this graph.
  const canLive = supports("live.traversal") && !isDesktop;
  const [liveStatus, setLiveStatus] = useState<LiveStatus>("off");
  const [liveError, setLiveError] = useState<string | null>(null);
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [liveCounts, setLiveCounts] = useState({ walks: 0, steps: 0, lost: 0 });
  const [sources, setSources] = useState<string[]>([]);
  const [agents, setAgents] = useState<string[]>([]);
  const [mutedSources, setMutedSources] = useState(new Set<string>());
  const muted = useRef(mutedSources);
  muted.current = mutedSources;
  const liveAbort = useRef<AbortController | null>(null);
  const player = useRef(new WalkPlayer());
  /** Nodes and facts walks brought in, kept when the expansion loads again. */
  const liveNodes = useRef(new Map<string, Node>());
  const liveEdges = useRef(new Map<string, Edge>());
  const liveHyperedges = useRef(new Map<string, HyperEdge>());
  const known = useRef({ nodes, edges, hyperedges });
  known.current = { nodes, edges, hyperedges };
  const drawnIds = useRef(new Set<string>());
  // What a new engine (on turning 2D or 3D) starts from.
  const latestDrawn = useRef<{ nodes: NodeInput[]; edges: EdgeInput[] }>({ nodes: [], edges: [] });
  const latestSelection = useRef<{ nodes: string[]; edge: string | null }>({ nodes: [], edge: null });
  const latestSpin = useRef(true);

  const expand = useCallback((id: string) => {
    rootRequest.current++;
    setExpanded((current) => (current.includes(id) ? current : [...current, id]));
  }, []);

  useEffect(() => () => { rootRequest.current++; bulk.current = null; }, [client, namespace]);
  const names = useMemo(() => new Map([...nodes.values()].map((node) => [node.id, displayName(node)])), [nodes]);
  const nameOf = (id: string) => names.get(id) ?? id;
  const labelOptions = useMemo(() => [...new Set([...nodes.values()].flatMap((node) => node.labels))].sort(), [nodes]);
  const edgeOptions = useMemo(() => [...new Set([...edges.values()].map((edge) => edge.label))].sort(), [edges]);

  useEffect(() => {
    if (!filtersOpen) return;
    const close = (event: MouseEvent) => {
      const target = event.target as globalThis.Node;
      if (!filterBox.current?.contains(target) && !filterMenu.current?.contains(target)) setFiltersOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [filtersOpen]);

  // Handlers bound once read the latest values from here.
  const latest = useRef({ expand, newEdge, nameOf, collapsed, setCollapsed });
  latest.current = { expand, newEdge, nameOf, collapsed, setCollapsed };

  // The engine lives as long as the view, and is made again when the view turns 2D or 3D.
  useEffect(() => {
    if (!canvas.current) return;
    localStorage.setItem("grafeno.graph.mode", mode);
    const Engine = mode === "3d" ? Graph3DEngine : GraphEngine;
    const created = new Engine(
      canvas.current,
      {
        select: (ids, edge) => {
          setSelected(ids);
          setSelectedEdge(edge);
          setMenu(null);
        },
        open: (id) => {
          if (id.startsWith(HYPER)) {
            created.select([id]);
          } else if (id.startsWith(CLUSTER)) {
            const group = Number(id.slice(CLUSTER.length));
            latest.current.setCollapsed((current) => new Set([...current].filter((c) => c !== group)));
          } else {
            latest.current.expand(id);
          }
        },
        menu: (target, x, y, ids) => setMenu({ target, x, y, nodes: ids }),
        connect: (from, to) => {
          if (!isNode(from) || !isNode(to)) return;
          const { nameOf: name } = latest.current;
          latest.current.newEdge({ from: { id: from, name: name(from) }, to: { id: to, name: name(to) } });
        },
      },
      enginePalette(),
    );
    engine.current = created;
    created.attachMinimap(minimap.current);
    created.setData(latestDrawn.current.nodes, latestDrawn.current.edges);
    created.select(latestSelection.current.nodes, latestSelection.current.edge);
    if (created instanceof Graph3DEngine) created.setSpin(latestSpin.current);
    // For checks in the browser console while developing.
    if (import.meta.env.DEV) (window as unknown as { graphEngine?: GraphEngine | Graph3DEngine }).graphEngine = created;
    return () => {
      created.destroy();
      engine.current = null;
    };
  }, [mode]);

  useEffect(() => {
    latestSpin.current = spin;
    if (engine.current instanceof Graph3DEngine) engine.current.setSpin(spin);
  }, [spin]);

  useEffect(() => {
    engine.current?.setPalette(enginePalette());
  }, [theme]);

  // Keep fitting clear of the floating toolbar and inspector.
  const inspectorOpen = selected.length > 0 || selectedEdge !== null;
  useEffect(() => {
    const update = () => {
      const area = host.current?.getBoundingClientRect();
      const bar = toolbar.current?.getBoundingClientRect();
      if (!area || !bar) return;
      engine.current?.setInsets({
        top: bar.bottom - area.top + 8,
        left: bar.left - area.left,
        right: inspectorOpen ? 410 : 12,
        bottom: 40,
      });
    };
    update();
    const observer = new ResizeObserver(update);
    if (host.current) observer.observe(host.current);
    if (toolbar.current) observer.observe(toolbar.current);
    return () => observer.disconnect();
  }, [inspectorOpen, mode]);

  // A new expansion invalidates the previous one, also when clearing or changing filters.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    const filter = validAt ? { valid_at: validAt } : undefined;
    void loadExpandedGraph(client.namespace(namespace), expanded, filter, signal)
      .then((result) => {
        if (signal.aborted) return;
        setNodes(new Map([...(bulk.current?.nodes ?? []), ...liveNodes.current, ...result.nodes]));
        setEdges(new Map([...(bulk.current?.edges ?? []), ...liveEdges.current, ...result.edges]));
        setError(null);
      })
      .catch((problem) => {
        if (!signal.aborted) setError(describeError(problem));
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [client, namespace, expanded, validAt, revision, reload]);

  // The hyperedges of the nodes loaded, in one query.
  useEffect(() => {
    if (!hyperedgesOn || nodes.size === 0) {
      setHyperedges(new Map());
      return;
    }
    let current = true;
    const ids = [...nodes.keys()];
    client
      .namespace(namespace)
      .query(`MATCH (n) WHERE n.@id IN $ids MATCH HYPEREDGE h [(n)] RETURN DISTINCT h LIMIT ${MAX_HYPEREDGES}`, { ids })
      .then((result) => {
        if (!current) return;
        const found = new Map<string, HyperEdge>(liveHyperedges.current);
        for (const row of result.rows as [HyperEdge][]) if (row[0]?.participants) found.set(row[0].id, row[0]);
        setHyperedges(found);
      })
      .catch((problem) => current && setError(describeError(problem)));
    return () => {
      current = false;
    };
  }, [client, namespace, nodes, hyperedgesOn, revision]);

  // Run the chosen algorithms on the whole namespace (again after changes).
  useEffect(() => {
    let current = true;
    const graph = client.namespace(namespace);
    const color = COLOR_BY[colorBy];
    const size = SIZE_BY[sizeBy];
    Promise.all([
      "settings" in color ? analyze(graph, colorBy, color.settings) : null,
      "settings" in size ? analyze(graph, sizeBy, size.settings) : null,
    ])
      .then(([byGroup, byScore]) => {
        if (!current) return;
        setGroups(byGroup);
        setScores(byScore);
        if (!byGroup) setCollapsed(new Set());
      })
      .catch((problem) => current && setError(describeError(problem)));
    return () => {
      current = false;
    };
  }, [client, namespace, colorBy, sizeBy, revision]);

  // What the engine draws: visible nodes, collapsed communities as one node
  // each, and the facts between what is left.
  const drawn = useMemo(() => {
    const now = Date.now() * 1000;
    const groupOf = (id: string) => groups?.values.get(id);
    const placeOf = (id: string): string | null => {
      if (hidden.has(id)) return null;
      if (labelFilter && !nodes.get(id)?.labels.includes(labelFilter)) return null;
      const group = groupOf(id);
      return group !== undefined && collapsed.has(group) ? `${CLUSTER}${group}` : id;
    };
    const colorOf = (id: string) => {
      const group = groupOf(id);
      return group === undefined ? labelColor(nodes.get(id)?.labels[0] ?? "") : cssVar(`--series-${(group % 8) + 1}`);
    };
    const sizeOf = (id: string) => {
      const score = scores?.values.get(id);
      if (scores && score !== undefined && scores.max > 0) return 8 + 18 * Math.sqrt(score / scores.max);
      return expanded.includes(id) ? SIZE_EXPANDED : SIZE;
    };
    const out: NodeInput[] = [];
    const clusters = new Map<number, number>();
    for (const node of nodes.values()) {
      const place = placeOf(node.id);
      if (place === null) continue;
      if (place !== node.id) {
        const group = groupOf(node.id)!;
        clusters.set(group, (clusters.get(group) ?? 0) + 1);
        continue;
      }
      const holder = holderOf(node);
      out.push({
        id: node.id,
        name: holder ? `${displayName(node)} · held by ${holder}` : displayName(node),
        color: colorOf(node.id),
        size: sizeOf(node.id),
        ring: expanded.includes(node.id),
        // Always set, so a task let go loses its mark.
        held: holder ? (whoColor(holder) ?? cssVar("--accent")) : undefined,
      });
    }
    for (const [group, count] of clusters) {
      out.push({
        id: `${CLUSTER}${group}`,
        name: `Community ${group}`,
        color: cssVar(`--series-${(group % 8) + 1}`),
        size: Math.min(34, 12 + Math.sqrt(count) * 4),
        count,
      });
    }
    const links: EdgeInput[] = [];
    const merged = new Map<string, EdgeInput & { n: number }>();
    for (const edge of edges.values()) {
      if (edgeFilter && edge.label !== edgeFilter) continue;
      const from = placeOf(edge.from);
      const to = placeOf(edge.to);
      if (!from || !to || !nodes.has(edge.from) || !nodes.has(edge.to)) continue;
      const ended = edge.valid_to !== null && edge.valid_to <= now;
      if (from === edge.from && to === edge.to) {
        links.push({ id: edge.id, from, to, label: edge.label, ended });
        continue;
      }
      if (from === to) continue;
      // Facts into or out of a collapsed community become one edge.
      const key = `${from}>${to}`;
      const known = merged.get(key);
      if (known) {
        known.n += 1;
        known.label = `${known.n} facts`;
      } else {
        merged.set(key, { id: `${CLUSTER}${key}`, from, to, label: edge.label, n: 1 });
      }
    }
    links.push(...merged.values());
    // Each hyperedge with two visible participants or more: a small node,
    // and a line to each, named by its role.
    for (const hyperedge of hyperedges.values()) {
      const engram = hyperedge.label === ENGRAM;
      if (engram && !showEngrams) continue;
      const ends = hyperedge.participants
        .map((participant) => ({ participant, place: nodes.has(participant.node) ? placeOf(participant.node) : null }))
        .filter((end): end is { participant: (typeof hyperedge.participants)[number]; place: string } => end.place !== null);
      if (new Set(ends.map((end) => end.place)).size < 2) continue;
      const id = `${HYPER}${hyperedge.id}`;
      if (engram) {
        const strength = engramStrength(hyperedge, now / 1000);
        const reason = typeof hyperedge.props.reason === "string" ? ` · ${hyperedge.props.reason}` : "";
        out.push({ id, name: `engram ${strength.toFixed(2)}${reason}`, color: cssVar("--engram"), size: 5 + 5 * strength, shape: "engram", strength });
        for (const place of new Set(ends.map((end) => end.place))) {
          links.push({ id: hyperLink(hyperedge.id, place), from: id, to: place, label: "used together", engram: strength });
        }
        continue;
      }
      out.push({ id, name: hyperedge.label, color: cssVar("--warning"), size: 7, shape: "hyper" });
      // One line to each place, named by the roles played there.
      const roles = new Map<string, string[]>();
      for (const end of ends) roles.set(end.place, [...(roles.get(end.place) ?? []), ...(end.participant.role ? [end.participant.role] : [])]);
      for (const [place, named] of roles) {
        links.push({ id: hyperLink(hyperedge.id, place), from: id, to: place, label: named.join(", "), ended: hyperedge.valid_to !== null && hyperedge.valid_to <= now, member: true });
      }
    }
    return { nodes: out, edges: links };
    // The theme changes the series colors, read from CSS.
  }, [nodes, edges, hyperedges, hidden, collapsed, groups, scores, expanded, labelFilter, edgeFilter, theme, showEngrams]);

  latestDrawn.current = drawn;
  latestSelection.current = { nodes: selected, edge: selectedEdge };
  useEffect(() => {
    engine.current?.setData(drawn.nodes, drawn.edges);
    drawnIds.current = new Set(drawn.nodes.map((node) => node.id));
  }, [drawn]);

  // ------------------------------------------------------------ live traversal

  /** Brings in what a walk reaches that is not loaded yet, read quietly. */
  const bringIn = useCallback(
    async (batch: LiveBatch) => {
      const { nodes: ids, edges: edgeIds, hyperedges: hyperIds } = walked(batch);
      const nodesMissing = ids.filter((id) => !known.current.nodes.has(id)).slice(0, 300);
      const edgesMissing = edgeIds.filter((id) => !known.current.edges.has(id)).slice(0, 300);
      // Hyperedges are read one by one (quietly: this view is watching).
      // An engram a walk touched may have been strengthened (or pruned): read it again.
      const touchedEngrams = hyperIds.filter((id) => known.current.hyperedges.get(id)?.label === ENGRAM);
      const hyperMissing = [...hyperIds.filter((id) => !known.current.hyperedges.has(id)), ...touchedEngrams].slice(0, 50);
      let grew = false;
      if (hyperMissing.length > 0) {
        const graph = client.namespace(namespace);
        const found = await Promise.all(hyperMissing.map((id) => graph.getHyperedge(id).catch(() => null)));
        for (const hyperedge of found) {
          if (hyperedge && (!known.current.hyperedges.has(hyperedge.id) || hyperedge.label === ENGRAM)) {
            liveHyperedges.current.set(hyperedge.id, hyperedge);
            grew = true;
          }
        }
        if (grew) setHyperedges((current) => new Map([...current, ...liveHyperedges.current]));
      }
      if (nodesMissing.length === 0 && edgesMissing.length === 0) return grew;
      const read = await client.request<{ nodes: (Node | null)[]; edges: (Edge | null)[] }>(
        "POST",
        `/v1/${encodeURIComponent(namespace)}/read-many`,
        { nodes: nodesMissing, edges: edgesMissing },
        { [QUIET_HEADER]: "1" },
      );
      read.nodes.forEach((node) => {
        if (node && !known.current.nodes.has(node.id)) {
          liveNodes.current.set(node.id, node);
          grew = true;
        }
      });
      read.edges.forEach((edge) => {
        if (edge && !known.current.edges.has(edge.id)) {
          liveEdges.current.set(edge.id, edge);
          grew = true;
        }
      });
      if (!grew) return false;
      setNodes((current) => new Map([...current, ...liveNodes.current]));
      setEdges((current) => new Map([...current, ...liveEdges.current]));
      return true;
    },
    [client, namespace],
  );

  const stopLive = useCallback(() => {
    liveAbort.current?.abort();
    liveAbort.current = null;
    setQuietReads(false);
    setLiveStatus("off");
  }, []);

  const startLive = useCallback(async () => {
    liveAbort.current?.abort();
    const controller = new AbortController();
    liveAbort.current = controller;
    setLiveError(null);
    setLiveStatus("connecting");
    // This view's own reads stay out of what it watches.
    setQuietReads(true);
    // The session's newest token: the client renews it and keeps it there.
    const saved = loadConnection();
    const token = saved && saved.url === connection.url ? saved.token : connection.token;
    const base = connection.url.split(",")[0].trim();
    // Batches play in the order they came, each once what it reaches is drawn.
    let queue = Promise.resolve();
    const take = (batch: LiveBatch) => {
      const source = batch.activity?.source ?? "other";
      const who = whoOf(batch);
      setSources((list) => (list.includes(source) ? list : [...list, source].sort()));
      if (who) setAgents((list) => (list.includes(who) ? list : [...list, who].sort()));
      setLiveCounts((c) => ({ ...c, steps: c.steps + batch.events.length }));
      if (muted.current.has(source) || (who && muted.current.has(`@${who}`))) return;
      queue = queue.then(async () => {
        if (controller.signal.aborted) return;
        // Hidden while it waited its turn: it does not play.
        if (muted.current.has(source) || (who && muted.current.has(`@${who}`))) return;
        const grew = await bringIn(batch).catch(() => false);
        // New nodes get a place before the walk reaches them.
        if (grew) await new Promise((done) => setTimeout(done, 120));
        if (controller.signal.aborted) return;
        player.current.add(batch, performance.now());
        const { nodes: ids, edges: edgeIds } = walked(batch);
        setLiveCounts((c) => ({ ...c, walks: c.walks + 1 }));
        setFeed((entries) =>
          [{ key: Math.random(), at: new Date(), source, who, nodes: ids.length, edges: edgeIds.length, made: made(batch) }, ...entries].slice(0, FEED),
        );
      });
    };
    try {
      const response = await fetch(liveUrl(base, namespace), {
        headers: { accept: "text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        let message = `${response.status} ${response.statusText}`;
        try {
          message = ((await response.json()) as { error?: { message?: string } }).error?.message ?? message;
        } catch {
          // The status says enough.
        }
        if (response.status === 401 && connection.refresh) {
          await client.refreshSession().catch(() => undefined);
          message = "The session was renewed: turn Live on again.";
        }
        throw new Error(message);
      }
      setLiveStatus("watching");
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const parsed = parseEvents(buffer + chunk.value);
        buffer = parsed.rest;
        for (const message of parsed.messages) {
          if (message.type === "batch") take(message.batch);
          else setLiveCounts((c) => ({ ...c, lost: c.lost + message.count }));
        }
      }
      if (!controller.signal.aborted) throw new Error("The server ended the stream.");
    } catch (problem) {
      if (controller.signal.aborted) return;
      setQuietReads(false);
      setLiveError(describeError(problem));
      setLiveStatus("error");
    }
  }, [client, connection, namespace, bringIn]);

  // The walks play on every frame while live; nothing is drawn when idle.
  const liveOn = liveStatus === "watching" || liveStatus === "connecting";
  useEffect(() => {
    if (!liveOn) return;
    let frame = 0;
    let lit = false;
    const tick = () => {
      const now = performance.now();
      const walker = player.current;
      if (walker.busy(now) || lit) {
        const shown = walker.frame(now, (id) => drawnIds.current.has(id));
        lit = shown.nodes.size > 0 || shown.edges.size > 0 || shown.tokens.length > 0 || shown.born.size > 0;
        engine.current?.pulse(
          shown.nodes,
          shown.edges,
          shown.tokens.map((token) => ({ ...token, color: whoColor(token.who) })),
          shown.born,
        );
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      player.current.clear();
      engine.current?.pulse(new Map(), new Map(), [], new Map());
    };
  }, [liveOn]);

  // A new namespace or server ends the stream; so does leaving the view.
  useEffect(() => {
    liveNodes.current.clear();
    liveEdges.current.clear();
    liveHyperedges.current.clear();
    setFeed([]);
    setSources([]);
    setAgents([]);
    setLiveCounts({ walks: 0, steps: 0, lost: 0 });
    return () => {
      liveAbort.current?.abort();
      liveAbort.current = null;
      setQuietReads(false);
      setLiveStatus("off");
    };
  }, [client, namespace]);

  const muteSource = (source: string) =>
    setMutedSources((current) => {
      const next = new Set(current);
      if (next.has(source)) next.delete(source);
      else {
        next.add(source);
        // What it queued stops now, not once the queue drains.
        player.current.drop((lane) => (source.startsWith("@") ? lane.who === source.slice(1) : lane.source === source));
      }
      return next;
    });
  const shownFeed = feed.filter((entry) => !mutedSources.has(entry.source) && !(entry.who && mutedSources.has(`@${entry.who}`)));

  // The node (or hyperedge) the view was opened on starts selected, once it is drawn.
  const seeded = useRef(false);
  const pendingSelect = useRef<string | null>(seed ?? null);
  useEffect(() => {
    const wanted = pendingSelect.current;
    if (!wanted || !drawn.nodes.some((node) => node.id === wanted)) return;
    pendingSelect.current = null;
    seeded.current = true;
    engine.current?.select([wanted]);
    engine.current?.focus(wanted);
  }, [drawn]);

  /** Draws a hyperedge: its participants are loaded, and it is selected once drawn. */
  const showHyperedge = useCallback(
    async (id: string) => {
      try {
        const hyperedge = known.current.hyperedges.get(id) ?? (await client.namespace(namespace).getHyperedge(id));
        liveHyperedges.current.set(hyperedge.id, hyperedge);
        setHyperedges((current) => new Map([...current, [hyperedge.id, hyperedge]]));
        rootRequest.current++;
        setExpanded((current) => [...new Set([...current, ...hyperedge.participants.map((p) => p.node)])]);
        pendingSelect.current = `${HYPER}${hyperedge.id}`;
        setShowHyperedges(true);
        setHyperOpen(false);
      } catch (problem) {
        setError(describeError(problem));
      }
    },
    [client, namespace],
  );

  // Opened on a hyperedge: draw it. The view stays mounted, so a later
  // seed (another node or hyperedge to show) is added to what is drawn.
  const firstSeed = useRef(seed);
  useEffect(() => {
    if (!seed) return;
    if (seed.startsWith(HYPER)) {
      void showHyperedge(seed.slice(HYPER.length));
      return;
    }
    if (seed === firstSeed.current) return;
    firstSeed.current = undefined;
    pendingSelect.current = seed;
    expand(seed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  // The hyperedges of the namespace, for the list (a page, by label).
  useEffect(() => {
    if (!hyperOpen) return;
    let current = true;
    client
      .namespace(namespace)
      .listHyperedges({ label: hyperLabel || undefined, limit: 100 })
      .then((page) => current && setHyperList(page.items.filter((edge) => edge.expired_at === null)))
      .catch((problem) => current && setError(describeError(problem)));
    return () => {
      current = false;
    };
  }, [client, namespace, hyperOpen, hyperLabel, revision]);

  useEffect(() => {
    if (!hyperOpen) return;
    const close = (event: MouseEvent) => {
      const target = event.target as globalThis.Node;
      if (!hyperBox.current?.contains(target) && !hyperMenu.current?.contains(target)) setHyperOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [hyperOpen]);

  /** Starts a hyperedge relating these nodes. */
  const startDraft = (ids: string[]) => {
    const real = ids.filter(isNode);
    if (real.length < 2) return;
    setDraft({ label: "", roles: Object.fromEntries(real.map((id) => [id, ""])) });
  };

  const createHyperedge = () => {
    if (!draft) return;
    const label = draft.label.trim();
    if (!label) {
      setError("A hyperedge needs a label, such as decision or meeting.");
      return;
    }
    return run(async () => {
      const created = await client.namespace(namespace).createHyperedge({
        label,
        participants: Object.entries(draft.roles).map(([node, role]) => (role.trim() ? { node, role: role.trim() } : { node })),
      });
      const id = (created as { id: string }).id;
      setDraft(null);
      toast("Hyperedge created.", "ok");
      changed();
      await showHyperedge(id);
    });
  };

  // ------------------------------------------------------------ actions

  const addFromSearch = async () => {
    const query = search.trim();
    if (!query) return;
    const request = ++rootRequest.current;
    try {
      if (/^[0-9a-f-]{36}$/i.test(query)) {
        expand(query);
        return;
      }
      // A node already drawn: fly to it.
      const lower = query.toLowerCase();
      const onScreen = [...nodes.values()].find((node) => !hidden.has(node.id) && displayName(node).toLowerCase().includes(lower));
      if (onScreen && engine.current?.screenOf(onScreen.id)) {
        engine.current.focus(onScreen.id);
        setSearch("");
        return;
      }
      const graph = client.namespace(namespace);
      const byName = await graph.query(
        "MATCH (n) WHERE toLower(coalesce(n.name, n.title, n.label, '')) CONTAINS toLower($q) RETURN n.@id LIMIT 5",
        { q: query },
      );
      if (request !== rootRequest.current) return;
      const hits = await graph.searchText(query, 5);
      if (request !== rootRequest.current) return;
      const ids = [...new Set([...(byName.rows as string[][]).map((row) => row[0]), ...hits.map((hit) => hit.node)])];
      if (ids.length === 0) {
        setError(`Nothing is named or says “${query}”.`);
        return;
      }
      setExpanded((current) => [...new Set([...current, ...ids])]);
      setSearch("");
    } catch (problem) {
      if (request === rootRequest.current) setError(describeError(problem));
    }
  };

  /** Reads up to `wanted` nodes (every one for `all`) and the facts between them. */
  const readBulk = useCallback(
    async (wanted: Limit) => {
      const ns = client.namespace(namespace);
      const most = wanted === "all" ? Infinity : Number(wanted);
      const nodesRead = new Map<string, Node>();
      let after: string | undefined;
      do {
        const page = await ns.listNodes({ after, limit: Math.min(1000, most - nodesRead.size) });
        for (const node of page.items) nodesRead.set(node.id, node);
        after = page.next ?? undefined;
      } while (after && nodesRead.size < most);
      const edgesRead = new Map<string, Edge>();
      const scan = wanted === "all" ? Infinity : Math.max(2000, most * FACTS_PER_NODE);
      let scanned = 0;
      after = undefined;
      do {
        const page = await ns.listEdges({ after, limit: 1000, ...(validAt ? { valid_at: validAt } : {}) });
        scanned += page.items.length;
        for (const edge of page.items) if (nodesRead.has(edge.from) && nodesRead.has(edge.to)) edgesRead.set(edge.id, edge);
        after = page.next ?? undefined;
      } while (after && scanned < scan);
      return { nodes: nodesRead, edges: edgesRead, limit: wanted };
    },
    [client, namespace, validAt],
  );

  const showAll = (wanted: Limit = limit) => {
    const request = ++rootRequest.current;
    return run(async () => {
      try {
        const read = await readBulk(wanted);
        if (request !== rootRequest.current) return;
        bulk.current = read;
        setHidden(new Set());
        setExpanded([]);
        setReload((n) => n + 1);
      } catch (problem) {
        if (request === rootRequest.current) throw problem;
      }
    });
  };

  /** Reads what is drawn again (and what “Show all” drew), keeping the drawing. */
  const refresh = () =>
    run(async () => {
      if (bulk.current) {
        const request = rootRequest.current;
        const read = await readBulk(bulk.current.limit);
        if (request !== rootRequest.current) return;
        bulk.current = read;
      }
      // The whole Studio reads again (the namespace's counts too).
      changed();
    });

  const chooseLimit = (wanted: Limit) => {
    setLimit(wanted);
    localStorage.setItem(LIMIT_KEY, wanted);
    void showAll(wanted);
  };

  const clear = () => {
    rootRequest.current++;
    bulk.current = null;
    liveNodes.current.clear();
    liveEdges.current.clear();
    liveHyperedges.current.clear();
    setHyperedges(new Map());
    setNodes(new Map());
    setEdges(new Map());
    setExpanded([]);
    setHidden(new Set());
    setCollapsed(new Set());
    setSelected([]);
    setSelectedEdge(null);
    engine.current?.select([]);
  };

  const hide = (ids: string[]) => {
    rootRequest.current++;
    setHidden((current) => new Set([...current, ...ids.filter(isNode)]));
    setSelected([]);
    engine.current?.select([]);
  };

  const collapseGroupOf = (id: string) => {
    const group = groups?.values.get(id);
    if (group === undefined) return;
    setCollapsed((current) => new Set([...current, group]));
    setSelected([]);
    engine.current?.select([]);
  };

  const deleteNodes = async (ids: string[]) => {
    const real = ids.filter(isNode);
    if (real.length === 0) return;
    const ok = await confirm({
      title: real.length === 1 ? `Delete “${nameOf(real[0])}”?` : `Delete ${real.length} nodes?`,
      message: "Their facts are deleted with them. It cannot be undone.",
      confirm: "Delete",
      danger: true,
    });
    if (!ok) return;
    rootRequest.current++;
    await run(async () => {
      const graph = client.namespace(namespace);
      for (const id of real) await graph.deleteNode(id);
      setExpanded((current) => current.filter((id) => !real.includes(id)));
      setSelected([]);
      toast(real.length === 1 ? "Node deleted." : `${real.length} nodes deleted.`, "ok");
      changed();
    });
  };

  const edgeAction = async (edge: Edge, action: "invalidate" | "retract" | "delete") => {
    const graph = client.namespace(namespace);
    const title = `${nameOf(edge.from)} —${edge.label}→ ${nameOf(edge.to)}`;
    if (action !== "invalidate") {
      const ok = await confirm({
        title: action === "delete" ? "Delete this fact?" : "Retract this fact?",
        message: action === "delete" ? `${title}. Its history is lost.` : `${title} was a mistake; KNOWN AT queries still see it.`,
        confirm: action === "delete" ? "Delete" : "Retract",
        danger: action === "delete",
      });
      if (!ok) return;
    }
    await run(async () => {
      if (action === "delete") await graph.deleteEdge(edge.id);
      else if (action === "retract") await graph.retractEdge(edge.id);
      else await graph.invalidateEdge(edge.id, new Date().toISOString());
      toast(action === "invalidate" ? "Fact ended today." : action === "delete" ? "Fact deleted." : "Fact retracted.", "ok");
      setSelectedEdge(null);
      changed();
    });
  };

  const onKey = (event: React.KeyboardEvent) => {
    if (event.target instanceof Element && event.target.closest("input, textarea, select, .inspector")) return;
    const key = event.key.toLowerCase();
    if (key === "escape") {
      if (filtersOpen) {
        setFiltersOpen(false);
        event.preventDefault();
        return;
      }
      setMenu(null);
      setSelected([]);
      setSelectedEdge(null);
      engine.current?.select([]);
    } else if (key === "delete" && selected.length > 0) {
      void deleteNodes(selected);
    } else if (key === "r" && !event.ctrlKey && !event.metaKey) {
      void refresh();
    } else if (key === "f") {
      engine.current?.fit(true, selected.length > 1 ? selected : undefined);
    } else if (key === "h" && selected.length > 0) {
      hide(selected);
    } else if (key === "p" && selected.length > 0) {
      const pinned = selected.every((id) => engine.current?.isPinned(id));
      engine.current?.pin(selected, !pinned);
    } else if (key === "+" || key === "=") {
      engine.current?.zoomBy(1.3);
    } else if (key === "-") {
      engine.current?.zoomBy(1 / 1.3);
    } else {
      return;
    }
    event.preventDefault();
  };

  // ------------------------------------------------------------ menus

  type Item = { icon: IconName; label: string; run: () => void; danger?: boolean; hint?: string } | "sep";
  const menuItems = (current: Menu): Item[] => {
    const e = engine.current;
    if (current.target.kind === "node") {
      const id = current.target.id;
      if (id.startsWith(HYPER)) {
        return [{ icon: "target", label: "Center on it", run: () => e?.focus(id) }];
      }
      if (id.startsWith(CLUSTER)) {
        const group = Number(id.slice(CLUSTER.length));
        return [{ icon: "expand", label: "Expand the community", run: () => setCollapsed((c) => new Set([...c].filter((g) => g !== group))) }];
      }
      const ids = current.nodes.length > 1 ? current.nodes : [id];
      const pinned = ids.every((one) => e?.isPinned(one));
      if (ids.length > 1) {
        return [
          { icon: "fit", label: `Frame these ${ids.length} nodes`, hint: "F", run: () => e?.fit(true, ids) },
          { icon: "expand", label: "Expand all of them", run: () => { rootRequest.current++; setExpanded((c) => [...new Set([...c, ...ids])]); } },
          ...(supports("hyperedges") ? [{ icon: "cluster" as IconName, label: "Relate them in a hyperedge…", run: () => startDraft(ids) }] : []),
          { icon: "pin", label: pinned ? "Unpin them" : "Pin them", hint: "P", run: () => e?.pin(ids, !pinned) },
          { icon: "eyeOff", label: "Hide them", hint: "H", run: () => hide(ids) },
          "sep",
          { icon: "trash", label: `Delete ${ids.length} nodes`, danger: true, hint: "Del", run: () => void deleteNodes(ids) },
        ];
      }
      return [
        { icon: "expand", label: "Expand neighbors", hint: "double-click", run: () => expand(id) },
        { icon: "link", label: "Connect to…", hint: "drag the +", run: () => newEdge({ from: { id, name: nameOf(id) } }) },
        { icon: "pin", label: pinned ? "Unpin" : "Pin here", hint: "P", run: () => e?.pin([id], !pinned) },
        { icon: "target", label: "Center on it", run: () => e?.focus(id) },
        { icon: "eyeOff", label: "Hide", hint: "H", run: () => hide([id]) },
        ...(groups?.values.has(id) ? [{ icon: "cluster" as IconName, label: "Collapse its community", run: () => collapseGroupOf(id) }] : []),
        "sep",
        { icon: "trash", label: "Delete node", danger: true, hint: "Del", run: () => void deleteNodes([id]) },
      ];
    }
    if (current.target.kind === "edge") {
      const edge = edges.get(current.target.id);
      if (!edge) return [];
      return [
        { icon: "clock", label: "End it today", run: () => void edgeAction(edge, "invalidate") },
        { icon: "ban", label: "Retract (a mistake)", run: () => void edgeAction(edge, "retract") },
        "sep",
        { icon: "trash", label: "Delete fact", danger: true, run: () => void edgeAction(edge, "delete") },
      ];
    }
    return [
      { icon: "fit", label: "Fit to screen", hint: "F", run: () => e?.fit(true) },
      { icon: "graph", label: "Lay out again", run: () => e?.reheat() },
      { icon: "pin", label: "Unpin all", run: () => e?.unpinAll() },
      { icon: "refresh", label: "Refresh", hint: "R", run: () => void refresh() },
      ...(hidden.size > 0 ? [{ icon: "undo" as IconName, label: `Show ${hidden.size} hidden`, run: () => setHidden(new Set()) }] : []),
      ...(collapsed.size > 0 ? [{ icon: "cluster" as IconName, label: "Expand every community", run: () => setCollapsed(new Set()) }] : []),
      ...(groups && collapsed.size === 0
        ? [{ icon: "cluster" as IconName, label: "Collapse every community", run: () => setCollapsed(new Set(groups.values.values())) }]
        : []),
      "sep",
      { icon: "node", label: "New node", run: () => newNode({ onCreated: (id) => expand(id) }) },
    ];
  };

  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent) => {
      if (!(event.target instanceof Element && event.target.closest(".context-menu"))) setMenu(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menu]);

  const edge = selectedEdge ? edges.get(selectedEdge) : undefined;
  const single = selected.length === 1 && isNode(selected[0]) ? selected[0] : null;
  const hyperSelected = selected.length === 1 && selected[0].startsWith(HYPER) ? hyperedges.get(selected[0].slice(HYPER.length)) : undefined;
  // Participants not drawn are named too.
  const participantNames = useParticipantNames(hyperSelected ? [hyperSelected] : []);
  const visible = drawn.nodes.length;
  const drawnHyperedges = drawn.nodes.filter((node) => node.id.startsWith(HYPER)).length;
  const drawnFacts = drawn.edges.filter((link) => !link.id.startsWith(HYPER)).length;
  const activeFilters = Number(Boolean(labelFilter)) + Number(Boolean(edgeFilter)) + Number(Boolean(validAt));
  const inspectorTitle = single ? nameOf(single) : hyperSelected ? hyperSelected.label : edge ? edge.label : `${selected.length} nodes`;
  const inspectorKind = single ? "Node inspector" : hyperSelected ? "Hyperedge" : edge ? "Fact inspector" : "Selection";

  return (
    <div className="graph" aria-busy={loading} ref={host} tabIndex={-1} onKeyDown={onKey}>
      <div className="canvas">
        <canvas className="graph-canvas" ref={canvas} aria-label="Graph canvas" />
      </div>
      <div className="graph-toolbar" ref={toolbar}>
        <div className="graph-toolbar-group graph-find-tools">
          <div className="input-icon grow">
            <Icon name="search" />
            <input
              placeholder="Find a node, text or id"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void addFromSearch()}
            />
          </div>
          <button onClick={() => void addFromSearch()}>Add</button>
          <button onClick={() => void showAll()} disabled={busy} title={limit === "all" ? "Draw every node and the facts between them" : `Draw the first ${limit} nodes and the facts between them`}>
            Show all
          </button>
          <select
            className="graph-limit"
            value={limit}
            onChange={(e) => chooseLimit(e.target.value as Limit)}
            disabled={busy}
            title="How many nodes “Show all” draws"
            aria-label="Nodes to draw"
          >
            {LIMITS.map((value) => (
              <option key={value} value={value}>
                {value === "all" ? "No limit" : `${Number(value).toLocaleString()} nodes`}
              </option>
            ))}
          </select>
        </div>
        <span className="toolbar-sep" />
        <button className="primary" onClick={() => newNode({ onCreated: (id) => expand(id) })}>
          <Icon name="node" /> Node
        </button>
        <span className="toolbar-sep" />
        <div className="graph-toolbar-group graph-analysis-tools">
          <label className="row small nowrap" title="Color nodes by a graph algorithm run on the whole namespace">
            Color
            <select value={colorBy} onChange={(e) => setColorBy(e.target.value as ColorBy)}>
              {Object.entries(COLOR_BY).map(([key, option]) => (
                <option key={key} value={key}>{option.title}</option>
              ))}
            </select>
          </label>
          <label className="row small nowrap" title="Size nodes by a centrality score over the whole namespace">
            Size
            <select value={sizeBy} onChange={(e) => setSizeBy(e.target.value as SizeBy)}>
              {Object.entries(SIZE_BY).map(([key, option]) => (
                <option key={key} value={key}>{option.title}</option>
              ))}
            </select>
          </label>
        </div>
        {supports("hyperedges") && (
          <>
            <span className="toolbar-sep" />
            <label className="row small nowrap" title="Draw each hyperedge as a small node joined to its participants">
              <input type="checkbox" checked={showHyperedges} onChange={(event) => setShowHyperedges(event.target.checked)} />
              Hyperedges
            </label>
            <label className="row small nowrap" title="Draw engrams (groups of memories used together) as rings, brighter the stronger they are">
              <input type="checkbox" checked={showEngrams} onChange={(event) => setShowEngrams(event.target.checked)} disabled={!showHyperedges} />
              Engrams
            </label>
            <div className="graph-filter-anchor" ref={hyperBox}>
              <button className={hyperOpen ? "graph-filter-button active" : "graph-filter-button"} onClick={() => setHyperOpen((value) => !value)} aria-expanded={hyperOpen} title="Find a hyperedge and draw it with its participants">
                <Icon name="cluster" size={14} /> List
              </button>
            </div>
          </>
        )}
        {canLive && (
          <>
            <span className="toolbar-sep" />
            <button
              className={liveOn ? "graph-live-button active" : "graph-live-button"}
              onClick={() => (liveOn ? stopLive() : void startLive())}
              aria-pressed={liveOn}
              title="Watch reads from any client walk this graph as they happen (nothing is stored)"
            >
              <span className={`live-dot ${liveStatus}`} /> Live
            </button>
          </>
        )}
        <span className="toolbar-sep" />
        <div className="graph-filter-anchor" ref={filterBox}>
          <button className={activeFilters ? "graph-filter-button active" : "graph-filter-button"} onClick={() => setFiltersOpen((value) => !value)} aria-expanded={filtersOpen}>
            <Icon name="filter" size={14} /> Filters
            {activeFilters > 0 && <span className="badge">{activeFilters}</span>}
          </button>
        </div>
      </div>
      {filtersOpen && (
        <div className="graph-filter-menu" ref={filterMenu}>
          <header>
            <div><strong>Visible graph</strong><span>Filter the nodes and facts already loaded.</span></div>
            <button className="ghost icon-button" aria-label="Close filters" onClick={() => setFiltersOpen(false)}><Icon name="x" size={14} /></button>
          </header>
          <label className="field small">Node label
            <select value={labelFilter} onChange={(event) => setLabelFilter(event.target.value)}>
              <option value="">All labels</option>
              {labelOptions.map((label) => <option value={label} key={label}>{label}</option>)}
            </select>
          </label>
          <label className="field small">Fact type
            <select value={edgeFilter} onChange={(event) => setEdgeFilter(event.target.value)}>
              <option value="">All fact types</option>
              {edgeOptions.map((label) => <option value={label} key={label}>{label}</option>)}
            </select>
          </label>
          <label className="field small" title="Reload loaded roots with facts that were true on this date">Valid at
            <input type="date" value={validAt} onChange={(event) => setValidAt(event.target.value)} />
          </label>
          <footer>
            <button className="ghost" disabled={activeFilters === 0} onClick={() => { setLabelFilter(""); setEdgeFilter(""); setValidAt(""); }}>Reset filters</button>
          </footer>
        </div>
      )}

      {hyperOpen && (
        <div className="graph-filter-menu graph-hyper-menu" ref={hyperMenu}>
          <header>
            <div><strong>Hyperedges</strong><span>Facts that relate several nodes, each in a role. Choose one to draw it.</span></div>
            <button className="ghost icon-button" aria-label="Close hyperedges" onClick={() => setHyperOpen(false)}><Icon name="x" size={14} /></button>
          </header>
          <div className="input-icon">
            <Icon name="filter" />
            <input value={hyperLabel} onChange={(event) => setHyperLabel(event.target.value.trim())} placeholder="Filter by label…" />
          </div>
          <ul className="graph-hyper-list">
            {hyperList.length === 0 && (
              <li className="muted small">
                {hyperLabel ? `No hyperedges labeled ${hyperLabel}.` : "No hyperedges yet: select two nodes or more and relate them, or let an agent record one."}
              </li>
            )}
            {hyperList.map((edge) => (
              <li key={edge.id}>
                <button className="ghost" onClick={() => void showHyperedge(edge.id)}>
                  <span className="mono accent">{edge.label}</span>
                  <span className="faint small"> · {edge.participants.length} nodes</span>
                  {edge.participants.some((p) => p.role) && (
                    <span className="faint small"> · {[...new Set(edge.participants.map((p) => p.role).filter(Boolean))].join(", ")}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="graph-controls" role="toolbar" aria-label="View">
          <div className="graph-mode" role="group" aria-label="Dimensions">
            <button className={mode === "2d" ? "ghost active" : "ghost"} aria-pressed={mode === "2d"} onClick={() => setMode("2d")} title="Flat view">
              2D
            </button>
            <button className={mode === "3d" ? "ghost active" : "ghost"} aria-pressed={mode === "3d"} onClick={() => setMode("3d")} title="3D view: drag to orbit, right-drag to pan, wheel to zoom">
              3D
            </button>
          </div>
          {mode === "3d" && (
            <button className={spin ? "ghost icon-button active" : "ghost icon-button"} aria-pressed={spin} onClick={() => setSpin((v) => !v)} title="Turn slowly when idle">
              <Icon name="refresh" />
            </button>
          )}
          <button className="ghost icon-button" onClick={() => engine.current?.zoomBy(1 / 1.3)} title="Zoom out (−)">
            <Icon name="zoomOut" />
          </button>
          <button className="ghost icon-button" onClick={() => engine.current?.zoomBy(1.3)} title="Zoom in (+)">
            <Icon name="zoomIn" />
          </button>
          <button className="ghost icon-button" onClick={() => engine.current?.fit(true)} title="Fit to screen (F, or double-click the background)">
            <Icon name="fit" />
          </button>
          <button className="ghost icon-button" onClick={() => engine.current?.reheat()} title="Lay out again">
            <Icon name="graph" />
          </button>
          <button className="ghost icon-button" onClick={() => engine.current?.unpinAll()} title="Unpin every node">
            <Icon name="pin" />
          </button>
          <button className="ghost icon-button" onClick={() => void refresh()} disabled={busy} title="Refresh: read what is drawn again, keeping the drawing (R)">
            <Icon name="refresh" />
          </button>
          {mode === "2d" && (
            <button className={showMap ? "ghost icon-button active" : "ghost icon-button"} onClick={() => setShowMap((v) => !v)} title="Minimap">
              <Icon name="map" />
            </button>
          )}
          <button className="ghost icon-button" onClick={clear} title="Clear the canvas">
            <Icon name="eraser" />
          </button>
      </div>

      <div className="canvas-status small">
        {visible - drawnHyperedges} nodes · {drawnFacts} facts
        {drawnHyperedges > 0 && ` · ${drawnHyperedges} hyperedge${drawnHyperedges === 1 ? "" : "s"}`}
        {hidden.size > 0 && ` · ${hidden.size} hidden`}
        {labelFilter && ` · label ${labelFilter}`}
        {edgeFilter && ` · fact ${edgeFilter}`}
        {validAt && ` · valid on ${validAt}`}
        {groups && ` · ${groups.groups} ${colorBy === "wcc" ? "components" : "communities"}`}
        {scores && ` · sized by ${SIZE_BY[sizeBy].title}`}
        <span className="faint"> · drag to move and pin · shift-drag to select · drag the + to connect · right-click for more</span>
      </div>
      <canvas className="minimap" ref={minimap} hidden={!showMap || visible === 0 || mode === "3d"} aria-label="Minimap" />

      {error && (
        <div className="canvas-error error" onClick={() => setError(null)}>
          {error}
        </div>
      )}
      {expanded.length === 0 && visible === 0 && !liveOn && (
        <div className="hint">
          <div className="empty-art" aria-hidden="true" />
          <p>Find a node above, press “Show all”, or create a node.</p>
        </div>
      )}
      {expanded.length > 0 && visible === 0 && activeFilters > 0 && (
        <div className="hint">
          <Icon name="filter" size={28} />
          <p>No loaded item matches the current filters.</p>
          <button className="primary" onClick={() => { setLabelFilter(""); setEdgeFilter(""); setValidAt(""); }}>Reset filters</button>
        </div>
      )}

      {expanded.length === 0 && visible === 0 && liveOn && (
        <div className="hint">
          <div className="empty-art" aria-hidden="true" />
          <p>{liveStatus === "connecting" ? "Connecting…" : "Waiting for a walk: a query, a recall or a traversal from any client draws here."}</p>
        </div>
      )}

      {(liveOn || liveStatus === "error") && (
        <section className="graph-live-panel" aria-label="Live traversal">
          <header>
            <strong><span className={`live-dot ${liveStatus}`} /> Live</strong>
            <span className="muted small">
              {liveCounts.walks.toLocaleString()} walks · {liveCounts.steps.toLocaleString()} steps
              {liveCounts.lost > 0 && <span className="live-lost"> · {liveCounts.lost.toLocaleString()} lost</span>}
            </span>
          </header>
          {liveError && <div className="error small">{liveError}</div>}
          {agents.length > 0 && (
            <div className="graph-live-sources">
              {agents.map((who) => (
                <label key={who} className="row small nowrap" title="Show or hide the work of this agent">
                  <input type="checkbox" checked={!mutedSources.has(`@${who}`)} onChange={() => muteSource(`@${who}`)} />
                  <strong style={{ color: whoColor(who) }}>{who}</strong>
                </label>
              ))}
            </div>
          )}
          {sources.length > 0 && (
            <div className="graph-live-sources">
              {sources.map((source) => (
                <label key={source} className="row small nowrap" title="Show or hide the walks of this source">
                  <input type="checkbox" checked={!mutedSources.has(source)} onChange={() => muteSource(source)} />
                  <span className="mono">{source}</span>
                </label>
              ))}
            </div>
          )}
          <ol className="graph-live-feed">
            {shownFeed.map((entry) => (
              <li key={entry.key}>
                {entry.who && (
                  <strong className="graph-live-who" style={{ color: whoColor(entry.who) }}>{entry.who} </strong>
                )}
                <span className="mono">{entry.source}</span>
                {entry.made.nodes + entry.made.edges + entry.made.hyperedges > 0 ? (
                  <span className="graph-live-made">
                    {" "}made {[
                      entry.made.nodes && `${entry.made.nodes} node${entry.made.nodes === 1 ? "" : "s"}`,
                      entry.made.edges && `${entry.made.edges} fact${entry.made.edges === 1 ? "" : "s"}`,
                      entry.made.hyperedges && `${entry.made.hyperedges} hyperedge${entry.made.hyperedges === 1 ? "" : "s"}`,
                    ].filter(Boolean).join(", ")}
                  </span>
                ) : (
                  <span className="faint"> · {entry.nodes} nodes · {entry.edges} edges</span>
                )}
                <span className="faint"> · {entry.at.toLocaleTimeString()}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {menu && (
        <div className="context-menu menu" style={{ left: menu.x, top: menu.y }} onContextMenu={(e) => e.preventDefault()}>
          {menuItems(menu).map((item, index) =>
            item === "sep" ? (
              <div key={`sep-${index}`} className="menu-sep" />
            ) : (
              <button
                key={item.label}
                className={item.danger ? "menu-item danger-item" : "menu-item"}
                onClick={() => {
                  setMenu(null);
                  item.run();
                }}
              >
                <span className="row nowrap">
                  <Icon name={item.icon} size={15} /> {item.label}
                </span>
                {item.hint && <kbd>{item.hint}</kbd>}
              </button>
            ),
          )}
        </div>
      )}

      {inspectorOpen && (
        <aside className="inspector graph-inspector" aria-label={inspectorKind}>
          <div className="graph-inspector-title">
            <div>
              <span>{inspectorKind}</span>
              <strong>{inspectorTitle}</strong>
            </div>
            <button
              className="ghost icon-button"
              onClick={() => {
                setSelected([]);
                setSelectedEdge(null);
                engine.current?.select([]);
              }}
              aria-label="Close inspector"
            >
              <Icon name="x" />
            </button>
          </div>
          <div className="inspector-head">
            {single && (
              <>
                <button className="small-button" onClick={() => expand(single)}>
                  <Icon name="expand" size={14} /> Expand
                </button>
                <button className="small-button" onClick={() => newEdge({ from: { id: single, name: nameOf(single) } })}>
                  <Icon name="link" size={14} /> Connect to…
                </button>
                <button
                  className="small-button"
                  onClick={() => engine.current?.pin([single], !engine.current.isPinned(single))}
                  title="Pin or unpin (P)"
                >
                  <Icon name="pin" size={14} />
                </button>
              </>
            )}
          </div>
          {single && <NodeDetail key={single} id={single} compact />}
          {hyperSelected && <HyperedgeCard edge={hyperSelected} names={participantNames} />}
          {selected.length > 1 && (
            <div className="stack tight">
              <p className="muted small">Drag any of them to move them together. Right-click for more.</p>
              <button onClick={() => engine.current?.fit(true, selected)}>
                <Icon name="fit" /> Frame them
              </button>
              <button onClick={() => engine.current?.pin(selected, true)}>
                <Icon name="pin" /> Pin them
              </button>
              <button onClick={() => engine.current?.pin(selected, false)}>Unpin them</button>
              {supports("hyperedges") && selected.filter(isNode).length >= 2 && !draft && (
                <button onClick={() => startDraft(selected)} title="One fact that relates them all, each in a role">
                  <Icon name="cluster" /> Relate them in a hyperedge…
                </button>
              )}
              {draft && (
                <form
                  className="graph-hyper-draft stack tight"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void createHyperedge();
                  }}
                >
                  <label className="field small">
                    Label
                    <input autoFocus value={draft.label} placeholder="decision, meeting, collaboration…" onChange={(event) => setDraft({ ...draft, label: event.target.value })} />
                  </label>
                  {Object.keys(draft.roles).map((id) => (
                    <label key={id} className="field small">
                      Role of {nameOf(id)}
                      <input
                        value={draft.roles[id]}
                        placeholder="proposer, reviewer, subject… (optional)"
                        onChange={(event) => setDraft({ ...draft, roles: { ...draft.roles, [id]: event.target.value } })}
                      />
                    </label>
                  ))}
                  <div className="row">
                    <button type="submit" className="primary" disabled={busy}>Create hyperedge</button>
                    <button type="button" className="ghost" onClick={() => setDraft(null)}>Cancel</button>
                  </div>
                </form>
              )}
              <button onClick={() => hide(selected)}>
                <Icon name="eyeOff" /> Hide them
              </button>
              <button className="danger ghost" onClick={() => void deleteNodes(selected)} disabled={busy}>
                <Icon name="trash" /> Delete them
              </button>
            </div>
          )}
          {selected.length === 1 && selected[0].startsWith(CLUSTER) && (
            <div className="stack tight">
              <p className="muted small">A collapsed community. Double-click it to expand it.</p>
              <button onClick={() => setCollapsed((c) => new Set([...c].filter((g) => `${CLUSTER}${g}` !== selected[0])))}>
                <Icon name="expand" /> Expand it
              </button>
            </div>
          )}
          {edge && (
            <div className="detail compact">
              <div className="edge-title">
                <span>{nameOf(edge.from)}</span>
                <span className="mono accent">—{edge.label}→</span>
                <span>{nameOf(edge.to)}</span>
              </div>
              <dl className="facts small">
                <dt>@id</dt>
                <dd className="mono">{edge.id}</dd>
                <dt>valid</dt>
                <dd>
                  {edge.valid_from !== null ? formatTime(edge.valid_from).slice(0, 10) : "always"} →{" "}
                  {edge.valid_to !== null ? formatTime(edge.valid_to).slice(0, 10) : "now"}
                </dd>
                <dt>recorded</dt>
                <dd>{formatTime(edge.recorded_at)}</dd>
                {edge.recorded_by && (
                  <>
                    <dt>recorded by</dt>
                    <dd className="mono">{edge.recorded_by}</dd>
                  </>
                )}
              </dl>
              {Object.keys(edge.props).length > 0 && <pre>{JSON.stringify(edge.props, null, 2)}</pre>}
              <div className="stack tight">
                <button onClick={() => void edgeAction(edge, "invalidate")} disabled={busy || (edge.valid_to ?? Infinity) <= Date.now() * 1000}>
                  <Icon name="clock" /> End it today (keeps history)
                </button>
                <button onClick={() => void edgeAction(edge, "retract")} disabled={busy}>
                  <Icon name="ban" /> Retract (it was a mistake)
                </button>
                <button className="danger ghost" onClick={() => void edgeAction(edge, "delete")} disabled={busy}>
                  <Icon name="trash" /> Delete
                </button>
              </div>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
