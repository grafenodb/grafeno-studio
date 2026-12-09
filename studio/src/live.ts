// Live traversal (engines with `live.traversal`): the nodes and edges reads
// walk, streamed by `GET /v1/{ns}/live` as server-sent events. Nothing is
// stored by the engine; the Graph view plays the walks back step by step
// and lets them fade.

/**
 * One step, as the engine sends it: a node read, an edge followed, a
 * hyperedge read (one step per participant), and what writes made once
 * they committed.
 */
export type LiveEvent =
  | { kind: "node"; id: string }
  | { kind: "edge"; id: string; from: string; to: string }
  | { kind: "hyper"; id: string; node: string }
  | { kind: "new_node"; id: string }
  | { kind: "new_edge"; id: string; from: string; to: string }
  | { kind: "new_hyper"; id: string; node: string };

export interface LiveActivity {
  id: number;
  source: string;
  /** The account that asked, when known. */
  by?: string;
  /** The agent the client says it works as (not checked by the server). */
  agent?: string;
}

/** Ids that stand for a hyperedge drawn as a small node. */
export const HYPER = "hyperedge:";

/** The id of the line from a hyperedge's node to one of its participants. */
export const hyperLink = (hyperedge: string, node: string) => `${HYPER}${hyperedge}>${node}`;

/** Who a batch is shown as: the agent, else the account, else nothing. */
export const whoOf = (batch: LiveBatch): string | undefined => batch.activity?.agent ?? batch.activity?.by;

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

/** The nodes, edges and hyperedges a batch walks or makes, each once, in the order first met. */
export function walked(batch: LiveBatch): { nodes: string[]; edges: string[]; hyperedges: string[] } {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  const hyperedges = new Set<string>();
  for (const event of batch.events) {
    switch (event.kind) {
      case "node":
      case "new_node":
        nodes.add(event.id);
        break;
      case "edge":
      case "new_edge":
        nodes.add(event.from);
        nodes.add(event.to);
        edges.add(event.id);
        break;
      case "hyper":
      case "new_hyper":
        nodes.add(event.node);
        hyperedges.add(event.id);
        break;
    }
  }
  return { nodes: [...nodes], edges: [...edges], hyperedges: [...hyperedges] };
}

/** What made it in a batch: nodes, edges and hyperedges. */
export function made(batch: LiveBatch): { nodes: number; edges: number; hyperedges: number } {
  const hyperedges = new Set<string>();
  let nodes = 0;
  let edges = 0;
  for (const event of batch.events) {
    if (event.kind === "new_node") nodes += 1;
    else if (event.kind === "new_edge") edges += 1;
    else if (event.kind === "new_hyper") hyperedges.add(event.id);
  }
  return { nodes, edges, hyperedges: hyperedges.size };
}

/** A step to play: a node lit, a node made, or a walker going from one node to another. */
type Step =
  | { kind: "node"; id: string }
  | { kind: "born"; id: string }
  | { kind: "edge"; id: string; from: string; to: string; made: boolean };

/** The steps of an event: a hyperedge's participants are reached from the hyperedge's node. */
function steps(event: LiveEvent): Step[] {
  switch (event.kind) {
    case "node":
      return [{ kind: "node", id: event.id }];
    case "new_node":
      return [{ kind: "born", id: event.id }];
    case "edge":
    case "new_edge":
      return [{ kind: "edge", id: event.id, from: event.from, to: event.to, made: event.kind === "new_edge" }];
    case "hyper":
    case "new_hyper":
      return [{ kind: "edge", id: hyperLink(event.id, event.node), from: `${HYPER}${event.id}`, to: event.node, made: event.kind === "new_hyper" }];
    default:
      // A kind this Studio does not know yet.
      return [];
  }
}

/**
 * A walker going along an edge: `t` runs from 0 at `from` to 1 at `to`.
 * `made` when the edge is being made (a write), not walked; `who` is the
 * agent or account whose work it is.
 */
export interface Token {
  edge: string;
  from: string;
  to: string;
  t: number;
  made: boolean;
  who?: string;
}

/**
 * What to draw at one moment: how bright each node and edge is (0–1), the
 * walkers on their way, and the nodes just made (1 when made, fading to 0).
 */
export interface WalkFrame {
  nodes: Map<string, number>;
  edges: Map<string, number>;
  tokens: Token[];
  born: Map<string, number>;
}

interface Lane {
  steps: Step[];
  who?: string;
  /** When the next step starts (ms). */
  next: number;
  /** Where the walk stands: the node it reached last. */
  at: string | null;
}

interface Flight {
  edge: string;
  from: string;
  to: string;
  start: number;
  end: number;
  made: boolean;
  who?: string;
}

export interface WalkTiming {
  /** How long one step takes when a walk has few steps queued (ms). */
  step: number;
  /** The shortest a step gets when many are queued (ms). */
  fastest: number;
  /** How long a node or edge keeps glowing once walked (ms). */
  fade: number;
  /** Steps kept queued per walk; older ones are dropped (and counted). */
  queue: number;
}

export const DEFAULT_TIMING: WalkTiming = { step: 320, fastest: 45, fade: 2600, queue: 400 };

/**
 * Plays walks back as they happened, one step after the other: a walker
 * goes along each edge from where the walk stands, lights the node it
 * reaches, and what it passed fades slowly. Each activity walks on its own,
 * so walks from several clients play at the same time. Steps on nodes the
 * view does not draw are skipped (`drawn`).
 */
export class WalkPlayer {
  readonly timing: WalkTiming;
  private readonly lanes = new Map<string, Lane>();
  private readonly flights: Flight[] = [];
  private readonly litNodes = new Map<string, number>();
  private readonly litEdges = new Map<string, number>();
  private readonly bornNodes = new Map<string, number>();
  /** Steps dropped because a walk queued more than `timing.queue`. */
  dropped = 0;

  constructor(timing: Partial<WalkTiming> = {}) {
    this.timing = { ...DEFAULT_TIMING, ...timing };
  }

  /** Queues a batch's steps after the ones of the same activity still to play. */
  add(batch: LiveBatch, now: number): void {
    const key = batch.activity ? `${batch.activity.source}#${batch.activity.id}` : `batch#${Math.random()}`;
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = { steps: [], next: now, at: null, who: whoOf(batch) };
      this.lanes.set(key, lane);
    }
    if (lane.steps.length === 0 && lane.next < now) lane.next = now;
    for (const event of batch.events) lane.steps.push(...steps(event));
    const over = lane.steps.length - this.timing.queue;
    if (over > 0) {
      lane.steps.splice(0, over);
      this.dropped += over;
    }
  }

  /** Drops the steps still to play of the walks `which` picks (by agent or source). */
  drop(which: (lane: { who?: string; source: string }) => boolean): void {
    for (const [key, lane] of this.lanes) {
      if (which({ who: lane.who, source: key.split("#")[0] })) {
        lane.steps.length = 0;
        this.lanes.delete(key);
      }
    }
  }

  /** Whether anything still moves or glows: when not, nothing needs drawing. */
  busy(now: number): boolean {
    if (this.flights.length > 0) return true;
    for (const lane of this.lanes.values()) if (lane.steps.length > 0) return true;
    for (const at of this.litNodes.values()) if (now - at < this.timing.fade) return true;
    for (const at of this.litEdges.values()) if (now - at < this.timing.fade) return true;
    for (const at of this.bornNodes.values()) if (now - at < this.timing.fade) return true;
    return false;
  }

  /** How long a step takes with `queued` steps waiting: quicker as more wait. */
  stepLength(queued: number): number {
    const { step, fastest } = this.timing;
    return Math.max(fastest, Math.min(step, (step * 12) / Math.max(1, queued)));
  }

  /** Advances the walks to `now` and says what to draw. */
  frame(now: number, drawn: (id: string) => boolean = () => true): WalkFrame {
    for (const [key, lane] of this.lanes) {
      while (lane.steps.length > 0 && lane.next <= now) {
        const step = lane.steps.shift()!;
        const start = lane.next;
        if (step.kind === "node" || step.kind === "born") {
          // A node the walker just reached is not walked twice.
          if (step.kind === "node" && step.id === lane.at) continue;
          if (!drawn(step.id)) continue;
          this.litNodes.set(step.id, start);
          if (step.kind === "born") this.bornNodes.set(step.id, start);
          lane.at = step.id;
          lane.next = start + this.stepLength(lane.steps.length) * (step.kind === "born" ? 1.4 : 0.6);
          continue;
        }
        if (!drawn(step.from) || !drawn(step.to)) continue;
        // A connection being made takes longer than one walked: it is drawn.
        const length = this.stepLength(lane.steps.length) * (step.made ? 2 : 1);
        if (lane.at !== step.from) this.litNodes.set(step.from, start);
        this.flights.push({ edge: step.id, from: step.from, to: step.to, start, end: start + length, made: step.made, who: lane.who });
        lane.at = step.to;
        lane.next = start + length;
      }
      if (lane.steps.length === 0 && lane.next < now - this.timing.fade) this.lanes.delete(key);
    }
    const tokens: Token[] = [];
    for (let i = this.flights.length - 1; i >= 0; i--) {
      const flight = this.flights[i];
      if (now >= flight.end) {
        this.litEdges.set(flight.edge, flight.end);
        this.litNodes.set(flight.to, flight.end);
        this.flights.splice(i, 1);
      } else if (now >= flight.start) {
        tokens.push({
          edge: flight.edge,
          from: flight.from,
          to: flight.to,
          t: (now - flight.start) / (flight.end - flight.start),
          made: flight.made,
          who: flight.who,
        });
      }
    }
    tokens.reverse();
    const nodes = new Map<string, number>();
    const edges = new Map<string, number>();
    const level = (at: number) => {
      const left = 1 - (now - at) / this.timing.fade;
      // Bright at once, then a slow ease out.
      return left <= 0 ? 0 : left * left * (3 - 2 * left);
    };
    for (const [id, at] of this.litNodes) {
      const value = at > now ? 0 : level(at);
      if (value > 0) nodes.set(id, value);
      else if (at <= now) this.litNodes.delete(id);
    }
    for (const [id, at] of this.litEdges) {
      const value = at > now ? 0 : level(at);
      if (value > 0) edges.set(id, value);
      else if (at <= now) this.litEdges.delete(id);
    }
    const born = new Map<string, number>();
    for (const [id, at] of this.bornNodes) {
      const value = at > now ? 0 : 1 - (now - at) / this.timing.fade;
      if (value > 0) born.set(id, value);
      else if (at <= now) this.bornNodes.delete(id);
    }
    return { nodes, edges, tokens, born };
  }

  clear(): void {
    this.lanes.clear();
    this.flights.length = 0;
    this.litNodes.clear();
    this.litEdges.clear();
    this.bornNodes.clear();
    this.dropped = 0;
  }
}

/** The stream's address for a namespace. */
export function liveUrl(base: string, namespace: string, capacity?: number): string {
  const query = capacity ? `?capacity=${capacity}` : "";
  return `${base.replace(/\/+$/, "")}/v1/${encodeURIComponent(namespace)}/live${query}`;
}
