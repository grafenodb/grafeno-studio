// Live traversal (engines with `live.traversal`): the nodes and edges reads
// walk, streamed by `GET /v1/{ns}/live` as server-sent events. Nothing is
// stored by the engine; this keeps only what is drawn, and lets it fade.

/** One step of a walk, as the engine sends it. */
export type LiveEvent = { kind: "node"; id: string } | { kind: "edge"; id: string; from: string; to: string };

export interface LiveActivity {
  id: number;
  source: string;
  by?: string;
}

export interface LiveBatch {
  activity?: LiveActivity;
  ns: string;
  events: LiveEvent[];
}

export type LiveMessage = { type: "batch"; batch: LiveBatch } | { type: "lost"; count: number };

/** The header that keeps the Studio's own reads out of the stream. */
export const QUIET_HEADER = "x-grafeno-quiet";

/**
 * Splits server-sent events out of `buffer`: the complete ones as messages
 * (other event names and comments are skipped), and what is left.
 */
export function parseEvents(buffer: string): { messages: LiveMessage[]; rest: string } {
  const text = buffer.replace(/\r\n?/g, "\n");
  const messages: LiveMessage[] = [];
  let start = 0;
  let end: number;
  while ((end = text.indexOf("\n\n", start)) >= 0) {
    const block = text.slice(start, end);
    start = end + 2;
    let name = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line === "" || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") name = value;
      else if (field === "data") data.push(value);
    }
    if (data.length === 0) continue;
    try {
      const value = JSON.parse(data.join("\n"));
      if (name === "batch") messages.push({ type: "batch", batch: value as LiveBatch });
      else if (name === "lost") messages.push({ type: "lost", count: Number((value as { count: number }).count) || 0 });
    } catch {
      // A malformed event is skipped; the next ones still count.
    }
  }
  return { messages, rest: text.slice(start) };
}

interface Seen {
  /** When it was last walked (ms). */
  at: number;
  hits: number;
}

interface SeenEdge extends Seen {
  from: string;
  to: string;
}

/**
 * The part of the graph walked lately: nodes and edges with when they were
 * last walked. Beyond `max` nodes, the ones walked longest ago go (with
 * their edges).
 */
export class LiveGraph {
  readonly nodes = new Map<string, Seen>();
  readonly edges = new Map<string, SeenEdge>();
  /** Bumped whenever a node or edge comes or goes: the drawing must change. */
  version = 0;

  readonly max: number;

  constructor(max = 400) {
    this.max = max;
  }

  /** Takes in a batch walked at `now`. Only `source` filters, when given. */
  apply(batch: LiveBatch, now: number): void {
    let grew = false;
    const touch = (id: string) => {
      const seen = this.nodes.get(id);
      if (seen) {
        seen.at = now;
        seen.hits += 1;
        // Most recent last, so the oldest come first when evicting.
        this.nodes.delete(id);
        this.nodes.set(id, seen);
      } else {
        this.nodes.set(id, { at: now, hits: 1 });
        grew = true;
      }
    };
    for (const event of batch.events) {
      if (event.kind === "node") {
        touch(event.id);
      } else {
        touch(event.from);
        touch(event.to);
        const seen = this.edges.get(event.id);
        if (seen) {
          seen.at = now;
          seen.hits += 1;
        } else {
          this.edges.set(event.id, { at: now, hits: 1, from: event.from, to: event.to });
          grew = true;
        }
      }
    }
    if (this.nodes.size > this.max) {
      for (const id of [...this.nodes.keys()].slice(0, this.nodes.size - this.max)) this.nodes.delete(id);
      for (const [id, edge] of this.edges) {
        if (!this.nodes.has(edge.from) || !this.nodes.has(edge.to)) this.edges.delete(id);
      }
      grew = true;
    }
    if (grew) this.version += 1;
  }

  /** How bright each node and edge is at `now`: 1 when just walked, 0 after `fade` ms. */
  glow(now: number, fade: number): { nodes: Map<string, number>; edges: Map<string, number> } {
    const level = (at: number) => Math.max(0, 1 - (now - at) / fade);
    const nodes = new Map<string, number>();
    const edges = new Map<string, number>();
    for (const [id, seen] of this.nodes) {
      const value = level(seen.at);
      if (value > 0) nodes.set(id, value);
    }
    for (const [id, seen] of this.edges) {
      const value = level(seen.at);
      if (value > 0) edges.set(id, value);
    }
    return { nodes, edges };
  }

  clear(): void {
    this.nodes.clear();
    this.edges.clear();
    this.version += 1;
  }
}

/** The stream's address for a namespace. */
export function liveUrl(base: string, namespace: string, capacity?: number): string {
  const query = capacity ? `?capacity=${capacity}` : "";
  return `${base.replace(/\/+$/, "")}/v1/${encodeURIComponent(namespace)}/live${query}`;
}
