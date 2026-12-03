import { useCallback, useEffect, useRef, useState } from "react";

import { type Edge, type NodeWithText, describeError, displayName, go, labelColor, loadConnection } from "../api.ts";
import { useStudio } from "../context.ts";
import { isDesktop } from "../desktop.ts";
import { type EdgeInput, GraphEngine, type NodeInput } from "../graph/engine.ts";
import { enginePalette, useThemeVersion } from "../graph/theme.ts";
import { Icon } from "../icons.tsx";
import { type LiveBatch, LiveGraph, QUIET_HEADER, liveUrl, parseEvents } from "../live.ts";

/** How long a walked node or edge keeps glowing (ms). */
const FADE = 2400;
/** Batches listed in the feed. */
const FEED = 80;

interface FeedEntry {
  key: number;
  at: Date;
  source: string;
  by?: string;
  nodes: number;
  edges: number;
}

type Status = "stopped" | "connecting" | "watching" | "error";

/**
 * Live traversal: what reads walk in the namespace (queries, memory tools,
 * traversals, from any client), drawn as it happens and left to fade. The
 * engine keeps none of it; the Studio's own reads here are quiet, so they
 * do not show up.
 */
export function LiveView() {
  const { client, connection, namespace } = useStudio();
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<GraphEngine | null>(null);
  const graph = useRef(new LiveGraph());
  const names = useRef(new Map<string, NodeWithText>());
  const labels = useRef(new Map<string, Edge>());
  const hidden = useRef(new Set<string>());
  const [status, setStatus] = useState<Status>("stopped");
  const [error, setError] = useState<string | null>(null);
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [counts, setCounts] = useState({ batches: 0, events: 0, lost: 0 });
  const [sources, setSources] = useState<string[]>([]);
  const [, setHiddenVersion] = useState(0);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  const abort = useRef<AbortController | null>(null);
  const theme = useThemeVersion();

  useEffect(() => {
    if (!canvas.current) return;
    const created = new GraphEngine(
      canvas.current,
      { select: () => undefined, open: (id) => go("explorer", id), menu: () => undefined, connect: () => undefined },
      enginePalette(),
    );
    engine.current = created;
    return () => {
      created.destroy();
      engine.current = null;
    };
  }, []);

  useEffect(() => {
    engine.current?.setPalette(enginePalette());
  }, [theme]);

  /** Draws the walked part of the graph again, with the names known so far. */
  const redraw = useCallback(() => {
    const nodes: NodeInput[] = [...graph.current.nodes.keys()].map((id) => {
      const node = names.current.get(id);
      return {
        id,
        name: node ? displayName(node) : id.slice(-8),
        color: labelColor(node?.labels[0] ?? ""),
        size: 9,
      };
    });
    const edges: EdgeInput[] = [...graph.current.edges].map(([id, edge]) => ({
      id,
      from: edge.from,
      to: edge.to,
      label: labels.current.get(id)?.label ?? "",
    }));
    engine.current?.setData(nodes, edges);
  }, []);

  // The glow fades every frame; the drawing changes when the walked part does.
  useEffect(() => {
    if (status !== "watching") return;
    let frame = 0;
    let drawn = -1;
    let lastDraw = 0;
    const tick = (now: number) => {
      const current = graph.current;
      if (current.version !== drawn && now - lastDraw > 200) {
        drawn = current.version;
        lastDraw = now;
        redraw();
      }
      const glow = current.glow(Date.now(), FADE);
      engine.current?.pulse(glow.nodes, glow.edges);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [status, redraw]);

  // Names and edge labels, read quietly (so this view does not watch itself).
  useEffect(() => {
    if (status !== "watching") return;
    let busy = false;
    const timer = window.setInterval(async () => {
      if (busy) return;
      const nodes = [...graph.current.nodes.keys()].filter((id) => !names.current.has(id)).slice(0, 200);
      const edges = [...graph.current.edges.keys()].filter((id) => !labels.current.has(id)).slice(0, 200);
      if (nodes.length === 0 && edges.length === 0) return;
      busy = true;
      try {
        const read = await client.request<{ nodes: (NodeWithText | null)[]; edges: (Edge | null)[] }>(
          "POST",
          `/v1/${encodeURIComponent(namespace)}/read-many`,
          { nodes, edges },
          { [QUIET_HEADER]: "1" },
        );
        read.nodes.forEach((node, i) => node && names.current.set(nodes[i], node));
        read.edges.forEach((edge, i) => edge && labels.current.set(edges[i], edge));
        // Nodes gone (or hidden from this caller) keep their id as a name.
        nodes.forEach((id, i) => {
          if (!read.nodes[i]) names.current.set(id, { id, labels: [], props: {} } as unknown as NodeWithText);
        });
        redraw();
      } catch {
        // Names come on the next round.
      } finally {
        busy = false;
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [status, client, namespace, redraw]);

  const take = useCallback((batch: LiveBatch) => {
    const source = batch.activity?.source ?? "other";
    setSources((known) => (known.includes(source) ? known : [...known, source].sort()));
    let nodes = 0;
    let edges = 0;
    for (const event of batch.events) {
      if (event.kind === "node") nodes += 1;
      else edges += 1;
    }
    setCounts((c) => ({ ...c, batches: c.batches + 1, events: c.events + batch.events.length }));
    if (hidden.current.has(source) || pausedRef.current) return;
    graph.current.apply(batch, Date.now());
    setFeed((entries) =>
      [{ key: Math.random(), at: new Date(), source, by: batch.activity?.by, nodes, edges }, ...entries].slice(0, FEED),
    );
  }, []);

  const stop = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    setStatus("stopped");
  }, []);

  const start = useCallback(async () => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setStatus("connecting");
    // The session's newest token: the client renews it and keeps it there.
    const saved = loadConnection();
    const token = saved && saved.url === connection.url ? saved.token : connection.token;
    const base = connection.url.split(",")[0].trim();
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
          message = "The session was renewed: start again.";
        }
        throw new Error(message);
      }
      setStatus("watching");
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const parsed = parseEvents(buffer + chunk.value);
        buffer = parsed.rest;
        for (const message of parsed.messages) {
          if (message.type === "batch") take(message.batch);
          else setCounts((c) => ({ ...c, lost: c.lost + message.count }));
        }
      }
      if (!controller.signal.aborted) {
        setError("The server ended the stream.");
        setStatus("error");
      }
    } catch (problem) {
      if (controller.signal.aborted) return;
      setError(describeError(problem));
      setStatus("error");
    }
  }, [client, connection, namespace, take]);

  // A new namespace starts afresh; leaving the view ends the stream.
  useEffect(() => {
    graph.current.clear();
    names.current.clear();
    labels.current.clear();
    setFeed([]);
    setSources([]);
    setCounts({ batches: 0, events: 0, lost: 0 });
    engine.current?.setData([], []);
    return () => {
      abort.current?.abort();
      abort.current = null;
      setStatus("stopped");
    };
  }, [namespace]);

  const clear = () => {
    graph.current.clear();
    setFeed([]);
    setCounts({ batches: 0, events: 0, lost: 0 });
    engine.current?.setData([], []);
    engine.current?.pulse(new Map(), new Map());
  };

  const toggle = (source: string) => {
    if (hidden.current.has(source)) hidden.current.delete(source);
    else hidden.current.add(source);
    setHiddenVersion((v) => v + 1);
  };

  const watching = status === "watching" || status === "connecting";
  if (isDesktop) {
    return (
      <div className="stack">
        <h1>Live traversal</h1>
        <div className="panel">
          <p className="muted" style={{ margin: 0 }}>
            Grafeno Desktop sends its requests through the app, which does not stream yet. Open the Studio in a
            browser (served by <code>grafeno serve</code>) to watch reads walk the graph.
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="live-view">
      <div className="live-head">
        <div>
          <h1>Live traversal</h1>
          <p className="muted small">
            What reads walk in <strong>{namespace}</strong> as they walk it: queries, memory tools and traversals from
            any client. Nothing is stored; walked nodes and edges glow and fade.
          </p>
        </div>
        <div className="live-actions">
          <span className={`live-status ${status}`}>
            <span className="live-dot" /> {status === "watching" ? (paused ? "Paused" : "Watching") : status === "connecting" ? "Connecting…" : status === "error" ? "Stopped" : "Not watching"}
          </span>
          {watching ? (
            <>
              <button onClick={() => setPaused((p) => !p)}>{paused ? "Resume" : "Pause"}</button>
              <button onClick={stop}>Stop</button>
            </>
          ) : (
            <button className="primary" onClick={start}>
              <Icon name="graph" /> Start watching
            </button>
          )}
          <button className="ghost" onClick={clear}>Clear</button>
        </div>
      </div>
      {error && <div className="error">{error}</div>}
      <div className="live-stage">
        <div className="live-canvas">
          <canvas ref={canvas} title="Drag nodes to move them · double-click to open one" />
          {graph.current.nodes.size === 0 && (
            <div className="live-empty muted">
              {watching ? "Waiting for a walk: run a query, a recall or a traversal from any client." : "Start watching to see the walks."}
            </div>
          )}
        </div>
        <aside className="live-side">
          <div className="live-counts">
            <span><strong>{counts.batches.toLocaleString()}</strong> batches</span>
            <span><strong>{counts.events.toLocaleString()}</strong> steps</span>
            <span className={counts.lost > 0 ? "live-lost" : ""} title="Steps the server dropped because this view fell behind">
              <strong>{counts.lost.toLocaleString()}</strong> lost
            </span>
          </div>
          {sources.length > 0 && (
            <div className="live-sources">
              {sources.map((source) => (
                <label key={source} className="live-source">
                  <input type="checkbox" checked={!hidden.current.has(source)} onChange={() => toggle(source)} />
                  <span className="mono">{source}</span>
                </label>
              ))}
            </div>
          )}
          <ol className="live-feed">
            {feed.map((entry) => (
              <li key={entry.key}>
                <span className="mono live-source-name">{entry.source}</span>
                {entry.by && <span className="muted small"> by {entry.by}</span>}
                <span className="muted small live-feed-count">
                  {entry.nodes} nodes · {entry.edges} edges · {entry.at.toLocaleTimeString()}
                </span>
              </li>
            ))}
          </ol>
        </aside>
      </div>
    </div>
  );
}
