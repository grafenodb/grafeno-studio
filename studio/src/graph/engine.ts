// A graph you can handle: a live force simulation (d3-force) drawn on a
// canvas of its own. Drag any node and the rest reacts; dragged nodes stay
// pinned where they were left. Pan with inertia, zoom at the cursor, lasso
// and shift-click to select several, drag from a node's handle to connect
// it to another. The engine knows nothing of Grafeno: the view gives it
// nodes and edges and listens to what the user does.

import { GraphLayout, type LayoutMode } from "./layout.ts";
import { graphLevelOfDetail, usesWebGL, WebGLGraphRenderer } from "./webgl-renderer.ts";

export interface NodeInput {
  id: string;
  name: string;
  color: string;
  /** Radius in world units. */
  size: number;
  /** A drawn ring, for nodes whose neighbors are shown. */
  ring?: boolean;
  /** A collapsed group of nodes, drawn with its count. */
  count?: number;
  /**
   * `hyper`: a hyperedge (a fact relating several nodes), drawn as a diamond,
   * not a node. `engram`: a group of memories used together, drawn as rings
   * whose brightness is its strength.
   */
  shape?: "node" | "hyper" | "engram";
  /** An engram's strength now, 0 to 1. */
  strength?: number;
  /**
   * A task an agent holds (reserved or in progress): the holder's color,
   * drawn as a dashed ring around the node.
   */
  held?: string;
}

export interface EdgeInput {
  id: string;
  from: string;
  to: string;
  label: string;
  /** Facts that ended are dashed. */
  ended?: boolean;
  /** A line from a hyperedge to one of its participants: dotted, with no arrow. */
  member?: boolean;
  /** A line from an engram to a member: solid, as strong as the engram (0 to 1). */
  engram?: number;
}

export interface GraphNode extends NodeInput {
  pinned: boolean;
  x?: number;
  y?: number;
  fx?: number | null;
  fy?: number | null;
}

export interface GraphEdge extends Omit<EdgeInput, "from" | "to"> {
  source: GraphNode;
  target: GraphNode;
  /** Offset of the curve's control point, for parallel edges. */
  bend: number;
}

/** A walker on its way along an edge (live traversal): `t` from 0 at `from` to 1 at `to`. */
export interface WalkToken {
  edge: string;
  from: string;
  to: string;
  t: number;
  /** A connection being made (drawn as it grows) rather than walked. */
  made?: boolean;
  /** Its color (whose work it is); the accent when not given. */
  color?: string;
}

export type Target = { kind: "node"; id: string } | { kind: "edge"; id: string } | { kind: "canvas" };

export interface Events {
  /** The selection changed: nodes, or one edge. */
  select: (nodes: string[], edge: string | null) => void;
  /** Double-click on a node. */
  open: (id: string) => void;
  /** Right-click, at client coordinates. */
  menu: (target: Target, x: number, y: number, nodes: string[]) => void;
  /** A drag from a node's handle ended on another node. */
  connect: (from: string, to: string) => void;
  /** The view moved or zoomed (for the minimap and overlays). */
  view?: () => void;
  /** A frame was painted; used by the development benchmark. */
  frame?: (at: number) => void;
  /** Reports whether layout runs in the worker or the fallback. */
  layout?: (mode: LayoutMode) => void;
  /** Reports the renderer selected for the current graph size. */
  renderer?: (mode: "canvas2d" | "webgl2") => void;
}

export interface Palette {
  text: string;
  muted: string;
  faint: string;
  accent: string;
  panel: string;
  font: string;
  mono: string;
}

/** Room taken by floating panels, so fitting keeps nodes visible. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

type Point = { x: number; y: number };
type View = { x: number; y: number; k: number };

type Drag =
  | { kind: "none" }
  | { kind: "pan"; start: Point; origin: Point; last: Point; time: number; velocity: Point; moved: boolean }
  | { kind: "nodes"; ids: string[]; start: Point; origins: Map<string, Point>; moved: boolean; additive: boolean; hit: string }
  | { kind: "lasso"; points: Point[] }
  | { kind: "connect"; from: string; at: Point; over: string | null };

/** The six corners of a pointy-top hexagon of radius 1 (graphene). */
const HEX = Array.from({ length: 6 }, (_, i) => {
  const angle = Math.PI / 6 + (i * Math.PI) / 3;
  return { x: Math.cos(angle), y: Math.sin(angle) };
});

/** A diamond of half-diagonal `radius`: a hyperedge, set apart from the hexagons of nodes. */
export function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y - radius);
  ctx.lineTo(x + radius, y);
  ctx.lineTo(x, y + radius);
  ctx.lineTo(x - radius, y);
  ctx.closePath();
}

/**
 * A hyperedge: a diamond with a dashed rim and a cross inside, with
 * `ring` (0–1) for how lit it is (selected or focused).
 */
/**
 * Marks a task an agent holds: a dashed ring in the holder's color and a
 * small filled square (a lock) at its top right.
 */
export function drawHeld(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, k: number, dimmed: boolean): void {
  ctx.save();
  ctx.globalAlpha = dimmed ? 0.25 : 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.4 / k;
  ctx.setLineDash([5 / k, 3 / k]);
  ctx.beginPath();
  ctx.arc(x, y, r + 7 / k, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  const side = Math.max(4 / k, r * 0.42);
  ctx.fillStyle = color;
  ctx.fillRect(x + r * 0.7, y - r * 0.7 - side, side, side);
  ctx.restore();
}

/**
 * Draws an engram: a core and rings around it, brighter and wider the
 * stronger it is, so strong groups of memories stand out and fading ones fade.
 */
export function drawEngram(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  panel: string,
  k: number,
  strength: number,
  lit: number,
  dimmed: boolean,
): void {
  const s = Math.max(0, Math.min(1, strength));
  ctx.save();
  ctx.globalAlpha = dimmed ? 0.04 : 0.08 + 0.22 * s + 0.12 * lit;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, radius * (1.6 + 1.2 * s), 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = dimmed ? 0.2 : 0.98;
  ctx.fillStyle = panel;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.globalAlpha = dimmed ? 0.25 : 0.45 + 0.55 * s;
  ctx.lineWidth = (1.2 + lit + 1.2 * s) / k;
  ctx.stroke();
  ctx.globalAlpha = dimmed ? 0.15 : 0.25 + 0.35 * s;
  ctx.lineWidth = 1 / k;
  ctx.beginPath();
  ctx.arc(x, y, radius * 1.45, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = dimmed ? 0.2 : 0.4 + 0.6 * s;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(1.6 / k, radius * (0.25 + 0.25 * s)), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function drawHyperedge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  panel: string,
  k: number,
  lit: number,
  dimmed: boolean,
): void {
  const r = radius * 1.45;
  ctx.save();
  ctx.globalAlpha = dimmed ? 0.05 : 0.16 + 0.14 * lit;
  ctx.fillStyle = color;
  diamond(ctx, x, y, r * 1.9);
  ctx.fill();
  ctx.globalAlpha = dimmed ? 0.2 : 0.98;
  ctx.fillStyle = panel;
  diamond(ctx, x, y, r);
  ctx.fill();
  ctx.globalAlpha = dimmed ? 0.25 : 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = (1.6 + lit) / k;
  ctx.setLineDash([3 / k, 2.2 / k]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineWidth = 1.2 / k;
  ctx.beginPath();
  ctx.moveTo(x - r * 0.42, y);
  ctx.lineTo(x + r * 0.42, y);
  ctx.moveTo(x, y - r * 0.42);
  ctx.lineTo(x, y + r * 0.42);
  ctx.stroke();
  ctx.restore();
}

function hexagon(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  ctx.beginPath();
  for (let index = 0; index < HEX.length; index++) {
    const px = x + HEX[index].x * radius;
    const py = y + HEX[index].y * radius;
    if (index === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

const MIN_ZOOM = 0.08;
const MAX_ZOOM = 6;
const CLICK = 4;

function inside(point: Point, polygon: Point[]): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export class GraphEngine {
  private readonly ctx: CanvasRenderingContext2D;
  private nodes: GraphNode[] = [];
  private edges: GraphEdge[] = [];
  private byId = new Map<string, GraphNode>();
  private neighbors = new Map<string, Set<string>>();
  private edgeById = new Map<string, GraphEdge>();
  private incident = new Map<string, GraphEdge[]>();
  private decorated: GraphNode[] = [];
  private labelPriority: GraphNode[] = [];
  private readonly layout: GraphLayout;
  private webgl: WebGLGraphRenderer | null | undefined;
  private useWebgl = false;
  private transform: View = { x: 0, y: 0, k: 1 };
  private width = 0;
  private height = 0;
  private dpr = 1;
  private selected = new Set<string>();
  private selectedEdge: string | null = null;
  /** Live traversal: how brightly each node and edge glows (0–1). */
  private pulsedNodes = new Map<string, number>();
  private pulsedEdges = new Map<string, number>();
  private tokens: WalkToken[] = [];
  /** Nodes just made (live traversal): 1 when made, fading to 0. */
  private born = new Map<string, number>();
  private hover: Target = { kind: "canvas" };
  private drag: Drag = { kind: "none" };
  private frame = 0;
  private tween: { from: View; to: View; start: number; length: number } | null = null;
  private inertia: Point | null = null;
  private minimap: HTMLCanvasElement | null = null;
  private insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private fitted = false;
  private pendingFit = false;
  private readonly observer: ResizeObserver;
  private readonly cleanup: (() => void)[] = [];

  private readonly canvas: HTMLCanvasElement;
  private readonly events: Events;
  private palette: Palette;

  constructor(canvas: HTMLCanvasElement, events: Events, palette: Palette) {
    this.canvas = canvas;
    this.events = events;
    this.palette = palette;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2D canvas");
    this.ctx = ctx;
    this.layout = new GraphLayout(
      (positions) => {
        if (positions.length !== this.nodes.length * 2) return;
        const dragged = this.drag.kind === "nodes" && this.drag.moved ? new Set(this.drag.ids) : null;
        for (let index = 0; index < this.nodes.length; index++) {
          if (dragged?.has(this.nodes[index].id)) continue;
          this.nodes[index].x = positions[index * 2];
          this.nodes[index].y = positions[index * 2 + 1];
        }
        if (this.pendingFit) {
          this.pendingFit = false;
          this.fit(false);
        }
        this.request();
      },
      (mode) => this.events.layout?.(mode),
    );
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.listen();
    this.resize();
  }

  // ------------------------------------------------------------ data

  /**
   * Replaces the graph. Known nodes keep their place (and pins); new ones
   * grow out of a neighbor already drawn.
   */
  setData(nodes: NodeInput[], edges: EdgeInput[]): void {
    const previous = this.byId;
    const known = new Map<string, GraphNode>();
    const wanted = new Set(nodes.map((node) => node.id));
    const fresh: GraphNode[] = [];
    for (const input of nodes) {
      const old = previous.get(input.id);
      const node: GraphNode = old ? Object.assign(old, input) : { ...input, pinned: false };
      if (!old) fresh.push(node);
      known.set(node.id, node);
    }
    this.byId = known;
    this.nodes = [...known.values()];
    this.neighbors = new Map();
    this.edgeById = new Map();
    this.incident = new Map();
    const pairs = new Map<string, GraphEdge[]>();
    this.edges = [];
    for (const input of edges) {
      const source = known.get(input.from);
      const target = known.get(input.to);
      if (!source || !target || !wanted.has(input.from) || !wanted.has(input.to)) continue;
      const edge: GraphEdge = { id: input.id, label: input.label, ended: input.ended, member: input.member, engram: input.engram, source, target, bend: 0 };
      this.edges.push(edge);
      this.edgeById.set(edge.id, edge);
      if (!this.incident.has(source.id)) this.incident.set(source.id, []);
      this.incident.get(source.id)!.push(edge);
      if (source !== target) {
        if (!this.incident.has(target.id)) this.incident.set(target.id, []);
        this.incident.get(target.id)!.push(edge);
      }
      const key = input.from < input.to ? `${input.from}|${input.to}` : `${input.to}|${input.from}`;
      pairs.set(key, [...(pairs.get(key) ?? []), edge]);
      for (const [a, b] of [
        [input.from, input.to],
        [input.to, input.from],
      ]) {
        if (!this.neighbors.has(a)) this.neighbors.set(a, new Set());
        this.neighbors.get(a)!.add(b);
      }
    }
    // Parallel edges fan out; the bend is relative to one direction, so
    // edges going the other way flip it.
    for (const group of pairs.values()) {
      group.forEach((edge, index) => {
        if (group.length === 1 || edge.source === edge.target) return;
        const offset = (index - (group.length - 1) / 2) * 30;
        edge.bend = edge.source.id < edge.target.id ? offset : -offset;
      });
    }
    // New nodes start beside a neighbor that has a place.
    for (const node of fresh) {
      const anchor = [...(this.neighbors.get(node.id) ?? [])].map((id) => known.get(id)).find((other) => other && other.x !== undefined && !fresh.includes(other));
      const angle = Math.random() * Math.PI * 2;
      const radius = anchor ? 30 + Math.random() * 30 : 80 + Math.random() * 120;
      node.x = (anchor?.x ?? 0) + Math.cos(angle) * radius;
      node.y = (anchor?.y ?? 0) + Math.sin(angle) * radius;
    }
    for (const id of [...this.selected]) if (!known.has(id)) this.selected.delete(id);
    if (this.selectedEdge && !this.edges.some((edge) => edge.id === this.selectedEdge)) this.selectedEdge = null;
    const changed = fresh.length > 0 || previous.size !== known.size;
    this.layout.setData(
      this.nodes.map((node) => ({ id: node.id, size: node.size, x: node.x ?? 0, y: node.y ?? 0, pinned: node.pinned })),
      this.edges.map((edge) => ({ from: edge.source.id, to: edge.target.id })),
      changed ? (fresh.length === this.nodes.length ? 1 : 0.6) : 0,
    );
    this.decorated = this.nodes.filter((node) => node.ring || node.count !== undefined || node.held !== undefined);
    this.labelPriority = [...this.nodes].sort((a, b) => (this.neighbors.get(b.id)?.size ?? 0) - (this.neighbors.get(a.id)?.size ?? 0));
    if (usesWebGL(this.nodes.length) && this.webgl === undefined) this.webgl = WebGLGraphRenderer.create(this.canvas);
    this.useWebgl = usesWebGL(this.nodes.length, this.webgl !== null && this.webgl !== undefined);
    this.webgl?.setVisible(this.useWebgl);
    this.events.renderer?.(this.useWebgl ? "webgl2" : "canvas2d");
    if (this.useWebgl) {
      this.webgl!.resize(this.width, this.height, this.dpr);
      this.webgl!.setData(this.nodes, this.edges);
    }
    if (!this.fitted && this.nodes.length > 0) {
      this.fitted = true;
      this.pendingFit = true;
    }
    this.request();
  }

  /**
   * Lights nodes and edges just walked (live traversal), each from 0 to 1,
   * and draws the walkers still on their way; nothing in the layout moves.
   */
  pulse(nodes: Map<string, number>, edges: Map<string, number>, tokens: WalkToken[] = [], born = new Map<string, number>()): void {
    this.pulsedNodes = nodes;
    this.pulsedEdges = edges;
    this.tokens = tokens;
    this.born = born;
    this.request();
  }

  /** Changes colors and sizes without moving anything. */
  restyle(update: (node: GraphNode) => void): void {
    for (const node of this.nodes) update(node);
    this.layout.setData(
      this.nodes.map((node) => ({ id: node.id, size: node.size, x: node.x ?? 0, y: node.y ?? 0, pinned: node.pinned })),
      this.edges.map((edge) => ({ from: edge.source.id, to: edge.target.id })),
      0.15,
    );
    if (this.useWebgl) this.webgl?.setData(this.nodes, this.edges);
    this.request();
  }

  setPalette(palette: Palette): void {
    this.palette = palette;
    this.request();
  }

  setInsets(insets: Insets): void {
    this.insets = insets;
  }

  attachMinimap(canvas: HTMLCanvasElement | null): void {
    this.minimap = canvas;
    if (!canvas) return;
    const move = (event: PointerEvent) => {
      const bounds = this.bounds();
      if (!bounds) return;
      const rect = canvas.getBoundingClientRect();
      const { scale, ox, oy } = this.minimapScale(bounds, rect.width, rect.height);
      const world = { x: (event.clientX - rect.left - ox) / scale, y: (event.clientY - rect.top - oy) / scale };
      this.centerOn(world, this.transform.k, false);
    };
    const down = (event: PointerEvent) => {
      canvas.setPointerCapture(event.pointerId);
      move(event);
      canvas.addEventListener("pointermove", move);
    };
    const up = () => canvas.removeEventListener("pointermove", move);
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointerup", up);
    this.cleanup.push(() => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointerup", up);
    });
    this.request();
  }

  // ------------------------------------------------------------ commands

  selection(): string[] {
    return [...this.selected];
  }

  select(ids: string[], edge: string | null = null): void {
    this.selected = new Set(ids.filter((id) => this.byId.has(id)));
    this.selectedEdge = edge;
    this.request();
  }

  pin(ids: string[], pinned: boolean): void {
    const points: { id: string; x: number; y: number; pinned: boolean }[] = [];
    for (const id of ids) {
      const node = this.byId.get(id);
      if (!node) continue;
      node.pinned = pinned;
      node.fx = pinned ? node.x : null;
      node.fy = pinned ? node.y : null;
      points.push({ id, x: node.x ?? 0, y: node.y ?? 0, pinned });
    }
    this.layout.pin(points);
    this.request();
  }

  isPinned(id: string): boolean {
    return this.byId.get(id)?.pinned ?? false;
  }

  unpinAll(): void {
    this.pin(
      this.nodes.map((node) => node.id),
      false,
    );
  }

  /** Lays the graph out again from the current places. */
  reheat(): void {
    this.layout.reheat();
  }

  /** Frames every node (or the given ones) in the free area. */
  fit(animate = true, ids?: string[]): void {
    const bounds = this.bounds(ids);
    if (!bounds) return;
    const free = {
      w: Math.max(80, this.width - this.insets.left - this.insets.right - 80),
      h: Math.max(80, this.height - this.insets.top - this.insets.bottom - 80),
    };
    const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min(free.w / (bounds.w || 1), free.h / (bounds.h || 1), 1.6)));
    this.centerOn({ x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 }, k, animate);
  }

  /** Flies to a node and selects it. */
  focus(id: string): void {
    const node = this.byId.get(id);
    if (!node || node.x === undefined || node.y === undefined) return;
    this.select([id]);
    this.centerOn({ x: node.x, y: node.y }, Math.max(this.transform.k, 1.2), true);
    this.events.select([id], null);
  }

  zoomBy(factor: number): void {
    const center = this.freeCenter();
    this.zoomAround(center, this.transform.k * factor, true);
  }

  /** Moves the viewport in screen pixels (also used by the benchmark). */
  panBy(dx: number, dy: number): void {
    this.transform = { ...this.transform, x: this.transform.x + dx, y: this.transform.y + dy };
    this.tween = null;
    this.inertia = null;
    this.request();
    this.events.view?.();
  }

  /** Screen position of a node, relative to the canvas. */
  screenOf(id: string): Point | null {
    const node = this.byId.get(id);
    if (!node || node.x === undefined || node.y === undefined) return null;
    return this.toScreen({ x: node.x, y: node.y });
  }

  zoom(): number {
    return this.transform.k;
  }

  destroy(): void {
    this.layout.stop();
    this.webgl?.destroy();
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    for (const undo of this.cleanup) undo();
  }

  // ------------------------------------------------------------ geometry

  private toWorld(point: Point): Point {
    return { x: (point.x - this.transform.x) / this.transform.k, y: (point.y - this.transform.y) / this.transform.k };
  }

  private toScreen(point: Point): Point {
    return { x: point.x * this.transform.k + this.transform.x, y: point.y * this.transform.k + this.transform.y };
  }

  private freeCenter(): Point {
    return {
      x: this.insets.left + (this.width - this.insets.left - this.insets.right) / 2,
      y: this.insets.top + (this.height - this.insets.top - this.insets.bottom) / 2,
    };
  }

  private bounds(ids?: string[]): { x: number; y: number; w: number; h: number } | null {
    const list = ids ? ids.map((id) => this.byId.get(id)).filter((node): node is GraphNode => !!node) : this.nodes;
    if (list.length === 0) return null;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const node of list) {
      const r = node.size + 20;
      x0 = Math.min(x0, (node.x ?? 0) - r);
      y0 = Math.min(y0, (node.y ?? 0) - r);
      x1 = Math.max(x1, (node.x ?? 0) + r);
      y1 = Math.max(y1, (node.y ?? 0) + r);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  private centerOn(world: Point, k: number, animate: boolean): void {
    const center = this.freeCenter();
    const to = { k, x: center.x - world.x * k, y: center.y - world.y * k };
    if (!animate) {
      this.transform = to;
      this.tween = null;
    } else {
      this.tween = { from: { ...this.transform }, to, start: performance.now(), length: 420 };
    }
    this.inertia = null;
    this.request();
    this.events.view?.();
  }

  private zoomAround(screen: Point, k: number, animate = false): void {
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
    const world = this.toWorld(screen);
    const to = { k: clamped, x: screen.x - world.x * clamped, y: screen.y - world.y * clamped };
    if (animate) this.tween = { from: { ...this.transform }, to, start: performance.now(), length: 240 };
    else this.transform = to;
    this.request();
    this.events.view?.();
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    this.webgl?.resize(this.width, this.height, this.dpr);
    if (!this.fitted || this.nodes.length === 0) this.transform = { ...this.transform, ...this.centeredOrigin() };
    this.request();
  }

  private centeredOrigin(): Point {
    const center = this.freeCenter();
    return { x: center.x, y: center.y };
  }

  /** The node at a screen point, the nearest within its radius. */
  private nodeAt(screen: Point): GraphNode | null {
    if (this.useWebgl && this.webgl) {
      const picked = this.webgl.pick(screen.x, screen.y);
      return picked?.kind === "node" ? (this.nodes[picked.index] ?? null) : null;
    }
    const world = this.toWorld(screen);
    let best: GraphNode | null = null;
    let bestDistance = Infinity;
    for (const node of this.nodes) {
      const d = Math.hypot((node.x ?? 0) - world.x, (node.y ?? 0) - world.y);
      const reach = node.size + 4 / this.transform.k;
      if (d < reach && d < bestDistance) {
        best = node;
        bestDistance = d;
      }
    }
    return best;
  }

  private curve(edge: GraphEdge): { a: Point; c: Point; b: Point } {
    const a = { x: edge.source.x ?? 0, y: edge.source.y ?? 0 };
    const b = { x: edge.target.x ?? 0, y: edge.target.y ?? 0 };
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const normal = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
    return { a, b, c: { x: mid.x + normal.x * edge.bend, y: mid.y + normal.y * edge.bend } };
  }

  private edgeAt(screen: Point): GraphEdge | null {
    if (this.useWebgl && this.webgl) {
      const picked = this.webgl.pick(screen.x, screen.y);
      return picked?.kind === "edge" ? (this.edges[picked.index] ?? null) : null;
    }
    const world = this.toWorld(screen);
    const tolerance = 6 / this.transform.k;
    let best: GraphEdge | null = null;
    let bestDistance = tolerance;
    for (const edge of this.edges) {
      let d: number;
      if (edge.source === edge.target) {
        const r = edge.source.size * 1.2;
        d = Math.abs(Math.hypot(world.x - (edge.source.x ?? 0), world.y - ((edge.source.y ?? 0) - edge.source.size - r)) - r);
      } else {
        const { a, b, c } = this.curve(edge);
        // The quadratic curve as a few segments.
        d = Infinity;
        let previous = a;
        for (let i = 1; i <= 8; i++) {
          const t = i / 8;
          const point = {
            x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x,
            y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y,
          };
          d = Math.min(d, distanceToSegment(world, previous, point));
          previous = point;
        }
      }
      if (d < bestDistance) {
        best = edge;
        bestDistance = d;
      }
    }
    return best;
  }

  /** Where the connect handle of a node sits, in screen coordinates. */
  private handleOf(node: GraphNode): Point {
    const center = this.toScreen({ x: node.x ?? 0, y: node.y ?? 0 });
    const r = node.size * this.transform.k + 9;
    return { x: center.x + r * Math.cos(-Math.PI / 4), y: center.y + r * Math.sin(-Math.PI / 4) };
  }

  private handleNode(): GraphNode | null {
    if (this.selected.size !== 1) return null;
    return this.byId.get([...this.selected][0]) ?? null;
  }

  // ------------------------------------------------------------ input

  private local(event: MouseEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private listen(): void {
    const canvas = this.canvas;
    const on = <K extends keyof HTMLElementEventMap>(type: K, handler: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => {
      canvas.addEventListener(type, handler as EventListener, options);
      this.cleanup.push(() => canvas.removeEventListener(type, handler as EventListener));
    };

    on("pointerdown", (event) => {
      if (event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      this.tween = null;
      this.inertia = null;
      const point = this.local(event);
      const handle = this.handleNode();
      if (handle && Math.hypot(point.x - this.handleOf(handle).x, point.y - this.handleOf(handle).y) < 10) {
        this.drag = { kind: "connect", from: handle.id, at: point, over: null };
        this.request();
        return;
      }
      const node = this.nodeAt(point);
      if (node) {
        const additive = event.shiftKey || event.ctrlKey || event.metaKey;
        const ids = this.selected.has(node.id) && !additive ? [...this.selected] : [node.id];
        const origins = new Map(ids.map((id) => [id, { x: this.byId.get(id)!.x ?? 0, y: this.byId.get(id)!.y ?? 0 }]));
        this.drag = { kind: "nodes", ids, start: this.toWorld(point), origins, moved: false, additive, hit: node.id };
        return;
      }
      if (event.shiftKey) {
        this.drag = { kind: "lasso", points: [point] };
        return;
      }
      this.drag = {
        kind: "pan",
        start: point,
        origin: { x: this.transform.x, y: this.transform.y },
        last: point,
        time: performance.now(),
        velocity: { x: 0, y: 0 },
        moved: false,
      };
    });

    on("pointermove", (event) => {
      const point = this.local(event);
      const drag = this.drag;
      if (drag.kind === "pan") {
        const dx = point.x - drag.start.x;
        const dy = point.y - drag.start.y;
        if (!drag.moved && Math.hypot(dx, dy) < CLICK) return;
        drag.moved = true;
        const now = performance.now();
        const dt = Math.max(1, now - drag.time);
        drag.velocity = { x: (point.x - drag.last.x) / dt, y: (point.y - drag.last.y) / dt };
        drag.last = point;
        drag.time = now;
        this.transform = { ...this.transform, x: drag.origin.x + dx, y: drag.origin.y + dy };
        canvas.style.cursor = "grabbing";
        this.request();
        this.events.view?.();
      } else if (drag.kind === "nodes") {
        const world = this.toWorld(point);
        const dx = world.x - drag.start.x;
        const dy = world.y - drag.start.y;
        if (!drag.moved && Math.hypot(dx, dy) * this.transform.k < CLICK) return;
        if (!drag.moved) {
          drag.moved = true;
        }
        const points: { id: string; x: number; y: number }[] = [];
        for (const id of drag.ids) {
          const node = this.byId.get(id);
          const origin = drag.origins.get(id);
          if (!node || !origin) continue;
          node.fx = origin.x + dx;
          node.fy = origin.y + dy;
          // Follow the pointer at once, not at the next simulation tick.
          node.x = node.fx;
          node.y = node.fy;
          points.push({ id, x: node.x, y: node.y });
        }
        this.layout.drag(points, true);
        canvas.style.cursor = "grabbing";
        this.request();
      } else if (drag.kind === "lasso") {
        drag.points.push(point);
        this.request();
      } else if (drag.kind === "connect") {
        drag.at = point;
        const over = this.nodeAt(point);
        drag.over = over && over.id !== drag.from ? over.id : null;
        this.request();
      } else {
        this.updateHover(point);
      }
    });

    const finish = (event: PointerEvent) => {
      const drag = this.drag;
      this.drag = { kind: "none" };
      canvas.style.cursor = "";
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      const point = this.local(event);
      if (drag.kind === "pan") {
        if (!drag.moved) {
          this.clickAt(point, event.shiftKey || event.ctrlKey || event.metaKey);
        } else if (Math.hypot(drag.velocity.x, drag.velocity.y) > 0.25 && performance.now() - drag.time < 80) {
          this.inertia = { x: drag.velocity.x * 16, y: drag.velocity.y * 16 };
          this.request();
        }
      } else if (drag.kind === "nodes") {
        if (!drag.moved) {
          this.clickAt(point, drag.additive);
        } else {
          // Left where the user put them.
          const points: { id: string; x: number; y: number; pinned: boolean }[] = [];
          for (const id of drag.ids) {
            const node = this.byId.get(id);
            if (!node) continue;
            node.pinned = true;
            points.push({ id, x: node.x ?? 0, y: node.y ?? 0, pinned: true });
          }
          this.layout.drag(points, false);
          this.layout.pin(points);
        }
      } else if (drag.kind === "lasso") {
        const caught = this.nodes.filter((node) => inside(this.toScreen({ x: node.x ?? 0, y: node.y ?? 0 }), drag.points)).map((node) => node.id);
        const additive = event.ctrlKey || event.metaKey;
        this.selected = new Set(additive ? [...this.selected, ...caught] : caught);
        this.selectedEdge = null;
        this.events.select([...this.selected], null);
      } else if (drag.kind === "connect" && drag.over) {
        this.events.connect(drag.from, drag.over);
      }
      this.request();
    };
    on("pointerup", finish);
    on("pointercancel", finish);

    on("pointerleave", () => {
      if (this.drag.kind === "none" && this.hover.kind !== "canvas") {
        this.hover = { kind: "canvas" };
        this.request();
      }
    });

    on(
      "wheel",
      (event) => {
        event.preventDefault();
        const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0016));
        this.tween = null;
        this.zoomAround(this.local(event), this.transform.k * factor);
      },
      { passive: false },
    );

    on("dblclick", (event) => {
      const node = this.nodeAt(this.local(event));
      if (node) this.events.open(node.id);
      else this.fit(true);
    });

    on("contextmenu", (event) => {
      event.preventDefault();
      const point = this.local(event);
      const node = this.nodeAt(point);
      if (node) {
        if (!this.selected.has(node.id)) {
          this.selected = new Set([node.id]);
          this.selectedEdge = null;
          this.events.select([node.id], null);
        }
        this.events.menu({ kind: "node", id: node.id }, event.clientX, event.clientY, [...this.selected]);
      } else {
        const edge = this.edgeAt(point);
        if (edge) {
          this.selected.clear();
          this.selectedEdge = edge.id;
          this.events.select([], edge.id);
          this.events.menu({ kind: "edge", id: edge.id }, event.clientX, event.clientY, []);
        } else {
          this.events.menu({ kind: "canvas" }, event.clientX, event.clientY, [...this.selected]);
        }
      }
      this.request();
    });
  }

  private clickAt(point: Point, additive: boolean): void {
    const node = this.nodeAt(point);
    if (node) {
      if (additive) {
        if (this.selected.has(node.id)) this.selected.delete(node.id);
        else this.selected.add(node.id);
      } else {
        this.selected = new Set([node.id]);
      }
      this.selectedEdge = null;
      this.events.select([...this.selected], null);
      return;
    }
    const edge = this.edgeAt(point);
    if (edge) {
      this.selected.clear();
      this.selectedEdge = edge.id;
      this.events.select([], edge.id);
      return;
    }
    if (!additive) {
      this.selected.clear();
      this.selectedEdge = null;
      this.events.select([], null);
    }
  }

  private updateHover(point: Point): void {
    const handle = this.handleNode();
    let cursor = "";
    let hover: Target = { kind: "canvas" };
    if (handle && Math.hypot(point.x - this.handleOf(handle).x, point.y - this.handleOf(handle).y) < 10) {
      cursor = "crosshair";
    } else {
      const node = this.nodeAt(point);
      if (node) {
        hover = { kind: "node", id: node.id };
        cursor = "grab";
      } else {
        const edge = this.edgeAt(point);
        if (edge) {
          hover = { kind: "edge", id: edge.id };
          cursor = "pointer";
        }
      }
    }
    this.canvas.style.cursor = cursor;
    const same = hover.kind === this.hover.kind && (hover.kind === "canvas" || (this.hover.kind !== "canvas" && hover.id === this.hover.id));
    if (!same) {
      this.hover = hover;
      this.request();
    }
  }

  // ------------------------------------------------------------ drawing

  private request(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.step();
      this.draw();
      this.drawMinimap();
      this.events.frame?.(performance.now());
    });
  }

  /** Advances the view's own motion: tweens and inertia. */
  private step(): void {
    if (this.tween) {
      const t = Math.min(1, (performance.now() - this.tween.start) / this.tween.length);
      const ease = 1 - (1 - t) ** 3;
      const { from, to } = this.tween;
      this.transform = { x: from.x + (to.x - from.x) * ease, y: from.y + (to.y - from.y) * ease, k: from.k + (to.k - from.k) * ease };
      if (t >= 1) this.tween = null;
      this.events.view?.();
      this.request();
    }
    if (this.inertia) {
      this.transform = { ...this.transform, x: this.transform.x + this.inertia.x, y: this.transform.y + this.inertia.y };
      this.inertia = { x: this.inertia.x * 0.9, y: this.inertia.y * 0.9 };
      if (Math.hypot(this.inertia.x, this.inertia.y) < 0.2) this.inertia = null;
      this.events.view?.();
      this.request();
    }
  }

  /** The node whose neighborhood is lit: the hovered one, or the only selected one. */
  private focusNode(): string | null {
    if (this.drag.kind === "nodes" && this.drag.moved) return this.drag.hit;
    if (this.hover.kind === "node") return this.hover.id;
    if (this.selected.size === 1) return [...this.selected][0];
    return null;
  }

  private draw(): void {
    const { ctx, palette } = this;
    const { x, y, k } = this.transform;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    const focus = this.focusNode();
    const lit = focus ? new Set([focus, ...(this.neighbors.get(focus) ?? [])]) : null;
    const hoverEdge = this.hover.kind === "edge" ? this.hover.id : null;
    const webglDrawn = this.useWebgl && !!this.webgl?.render(this.nodes, this.transform, palette);
    if (this.useWebgl && !webglDrawn) {
      this.useWebgl = false;
      this.webgl?.setVisible(false);
      this.events.renderer?.("canvas2d");
    }

    if (!webglDrawn) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(k, k);

    // Edges first, under the nodes.
    const width = 1.3 / Math.sqrt(k);
    for (const edge of this.edges) {
      const touches = !!focus && (edge.source.id === focus || edge.target.id === focus);
      const highlighted = touches || edge.id === this.selectedEdge || edge.id === hoverEdge;
      const dimmed = !!lit && !touches && edge.id !== this.selectedEdge;
      ctx.globalAlpha = dimmed ? 0.12 : highlighted ? 1 : 0.55;
      ctx.strokeStyle = highlighted ? palette.accent : palette.muted;
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = highlighted ? width * 1.9 : width;
      if (edge.engram !== undefined) {
        // An engram's line to a member: soft and solid, as strong as the engram.
        ctx.strokeStyle = highlighted ? palette.accent : edge.source.color;
        ctx.globalAlpha = dimmed ? 0.08 : highlighted ? 1 : 0.25 + 0.6 * edge.engram;
        ctx.lineWidth = (highlighted ? 1.9 : 1) * width * (0.8 + 2.2 * edge.engram);
        ctx.lineCap = "round";
        this.drawEdge(edge, false);
        ctx.lineCap = "butt";
        continue;
      }
      if (edge.member) {
        // A hyperedge's line to a participant: dotted, in the hyperedge's color.
        ctx.strokeStyle = highlighted ? palette.accent : edge.source.color;
        ctx.globalAlpha = dimmed ? 0.1 : highlighted ? 1 : 0.7;
        ctx.setLineDash([1.5, 3.5]);
        ctx.lineCap = "round";
        this.drawEdge(edge, false);
        ctx.lineCap = "butt";
        continue;
      }
      ctx.setLineDash(edge.ended ? [5, 4] : []);
      this.drawEdge(edge);
    }
    ctx.setLineDash([]);

    // Nodes echo the mark: a quiet halo, dark graphene cell and bright atom.
    for (const node of this.nodes) {
      const nx = node.x ?? 0;
      const ny = node.y ?? 0;
      const r = node.size;
      const dimmed = !!lit && !lit.has(node.id);
      const selected = this.selected.has(node.id);
      const active = node.id === focus || selected;
      if (node.shape === "engram") {
        drawEngram(ctx, nx, ny, r, node.color, palette.panel, k, node.strength ?? 0.5, active ? 1 : 0, dimmed);
        if (selected) {
          ctx.lineWidth = 2.2 / k;
          ctx.strokeStyle = palette.accent;
          ctx.beginPath();
          ctx.arc(nx, ny, r * 1.5 + 6 / k, 0, Math.PI * 2);
          ctx.stroke();
        }
        continue;
      }
      if (node.shape === "hyper") {
        drawHyperedge(ctx, nx, ny, r, node.color, palette.panel, k, active ? 1 : 0, dimmed);
        if (selected) {
          ctx.lineWidth = 2.2 / k;
          ctx.strokeStyle = palette.accent;
          diamond(ctx, nx, ny, r * 1.45 + 6 / k);
          ctx.stroke();
        }
        continue;
      }
      ctx.globalAlpha = dimmed ? 0.035 : active ? 0.24 : 0.11;
      ctx.fillStyle = node.color;
      ctx.beginPath();
      ctx.arc(nx, ny, r * 2.15, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.globalAlpha = dimmed ? 0.18 : 0.98;
      ctx.fillStyle = palette.panel;
      ctx.shadowColor = node.color;
      ctx.shadowBlur = active ? 13 / k : 0;
      hexagon(ctx, nx, ny, r);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.globalAlpha = dimmed ? 0.18 : active ? 1 : 0.78;
      ctx.lineWidth = (active ? 2 : 1.35) / k;
      ctx.strokeStyle = node.color;
      ctx.stroke();
      ctx.restore();

      ctx.globalAlpha = dimmed ? 0.16 : 0.96;
      ctx.fillStyle = node.color;
      ctx.beginPath();
      ctx.arc(nx, ny, Math.max(2.4 / k, r * 0.34), 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = dimmed ? 0.08 : 0.66;
      ctx.fillStyle = palette.text;
      ctx.beginPath();
      ctx.arc(nx - r * 0.1, ny - r * 0.12, Math.max(0.8 / k, r * 0.09), 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = dimmed ? 0.22 : 1;
      if (node.count !== undefined) {
        ctx.lineWidth = 1.4 / k;
        ctx.strokeStyle = node.color;
        ctx.beginPath();
        ctx.arc(nx, ny, r + 5, 0, Math.PI * 2);
        ctx.stroke();
      } else if (node.ring) {
        ctx.lineWidth = 1 / k;
        ctx.strokeStyle = palette.muted;
        ctx.beginPath();
        ctx.arc(nx, ny, r + 3.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (node.held) drawHeld(ctx, nx, ny, r, node.held, k, dimmed);
      if (selected) {
        ctx.lineWidth = 2.2 / k;
        ctx.strokeStyle = palette.accent;
        hexagon(ctx, nx, ny, r + 6 / k);
        ctx.stroke();
      }
      if (node.pinned) {
        ctx.fillStyle = palette.text;
        ctx.beginPath();
        ctx.arc(nx + r * 0.78, ny - r * 0.78, Math.max(2, r * 0.18), 0, Math.PI * 2);
        ctx.fill();
      }
    }
      ctx.restore();
    } else {
      this.drawWebglHighlights(focus, hoverEdge);
      this.drawHyperOverlay(lit);
    }
    ctx.globalAlpha = 1;

    this.drawPulses();
    this.drawLabels(lit, focus);
    this.drawOverlays();
  }

  /** The glow of what was just walked: brighter edges, and a ring and halo on nodes. */
  private drawPulses(): void {
    if (this.pulsedNodes.size === 0 && this.pulsedEdges.size === 0 && this.tokens.length === 0 && this.born.size === 0) return;
    const { ctx, palette } = this;
    const { x, y, k } = this.transform;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(k, k);
    ctx.strokeStyle = palette.accent;
    ctx.fillStyle = palette.accent;
    for (const [id, level] of this.pulsedEdges) {
      const edge = this.edgeById.get(id);
      if (!edge) continue;
      ctx.globalAlpha = 0.25 + 0.75 * level;
      ctx.lineWidth = (1.2 + 3 * level) / Math.sqrt(k);
      this.drawEdge(edge);
    }
    for (const [id, level] of this.pulsedNodes) {
      const node = this.byId.get(id);
      if (!node || node.x === undefined || node.y === undefined) continue;
      ctx.globalAlpha = 0.28 * level;
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.size * (2.2 + 1.4 * level), 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.35 + 0.65 * level;
      ctx.lineWidth = (1 + 1.6 * level) / k;
      hexagon(ctx, node.x, node.y, node.size + 5 / k);
      ctx.stroke();
    }
    // A node just made: rings that spread out from it.
    for (const [id, level] of this.born) {
      const node = this.byId.get(id);
      if (!node || node.x === undefined || node.y === undefined) continue;
      const spread = 1 - level;
      for (const ring of [0, 0.35]) {
        const at = spread - ring;
        if (at < 0) continue;
        ctx.globalAlpha = Math.max(0, 0.85 * (1 - at));
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2.4 / k;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.size + 4 + at * node.size * 3.2, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    for (const token of this.tokens) this.drawToken(token);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  /** Where a walker is along its edge, `t` from its `from` end, in world space; null when not drawn. */
  private along(token: WalkToken, t: number): Point | null {
    const from = this.byId.get(token.from);
    const to = this.byId.get(token.to);
    if (!from || !to || from.x === undefined || from.y === undefined || to.x === undefined || to.y === undefined) return null;
    const edge = this.edgeById.get(token.edge);
    if (!edge || edge.source === edge.target || edge.bend === 0) {
      return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    }
    const { a, b, c } = this.curve(edge);
    // The curve runs source to target; a walk may go against it.
    const u = edge.source.id === token.from ? t : 1 - t;
    const v = 1 - u;
    return { x: v * v * a.x + 2 * v * u * c.x + u * u * b.x, y: v * v * a.y + 2 * v * u * c.y + u * u * b.y };
  }

  /** A walker: the stretch of edge it has covered, lit, and a bright head with a short tail. */
  private drawToken(token: WalkToken): void {
    const { ctx, palette } = this;
    const k = this.transform.k;
    const t = token.t * token.t * (3 - 2 * token.t);
    const head = this.along(token, t);
    if (!head) return;
    const color = token.color ?? palette.accent;
    const samples = 16;
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = color;
    ctx.lineWidth = (token.made ? 3.6 : 3) / Math.sqrt(k);
    ctx.lineCap = "round";
    // A connection being made: what is left of it is still a faint dashed
    // line, and it grows from its start.
    if (token.made) {
      ctx.save();
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 1.2 / Math.sqrt(k);
      ctx.setLineDash([4 / k, 4 / k]);
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const point = this.along(token, t + ((1 - t) * i) / samples)!;
        if (i === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();
      ctx.restore();
    }
    ctx.beginPath();
    for (let i = 0; i <= samples; i++) {
      const point = this.along(token, (t * i) / samples)!;
      if (i === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    }
    ctx.stroke();
    const radius = 5.5 / Math.sqrt(k);
    // The tail: fading dots behind the head.
    for (let i = 1; i <= 4; i++) {
      const back = this.along(token, Math.max(0, t - i * 0.05));
      if (!back) continue;
      ctx.globalAlpha = (token.made ? 0 : 0.45) * (1 - i / 5);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(back.x, back.y, radius * (1 - i * 0.15), 0, Math.PI * 2);
      ctx.fill();
    }
    const glow = ctx.createRadialGradient(head.x, head.y, 0, head.x, head.y, radius * 3.2);
    glow.addColorStop(0, color);
    glow.addColorStop(1, "transparent");
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(head.x, head.y, radius * 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(head.x, head.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.text;
    ctx.beginPath();
    ctx.arc(head.x, head.y, radius * 0.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineCap = "butt";
  }

  /** Hyperedges over a large WebGL graph, which draws every node alike: their diamonds in the 2D overlay. */
  private drawHyperOverlay(lit: Set<string> | null): void {
    const { ctx, palette } = this;
    const { x, y, k } = this.transform;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(k, k);
    for (const node of this.nodes) {
      if (node.x === undefined || node.y === undefined) continue;
      if (node.shape === "engram") {
        drawEngram(ctx, node.x, node.y, node.size, node.color, palette.panel, k, node.strength ?? 0.5, this.selected.has(node.id) ? 1 : 0, !!lit && !lit.has(node.id));
        continue;
      }
      if (node.shape !== "hyper") continue;
      drawHyperedge(ctx, node.x, node.y, node.size, node.color, palette.panel, k, this.selected.has(node.id) ? 1 : 0, !!lit && !lit.has(node.id));
    }
    ctx.restore();
  }

  /** Interaction detail kept in the 2D overlay above the large WebGL graph. */
  private drawWebglHighlights(focus: string | null, hoverEdge: string | null): void {
    const { ctx, palette } = this;
    const { x, y, k } = this.transform;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(k, k);
    const edges = new Map<string, GraphEdge>();
    if (focus) for (const edge of this.incident.get(focus) ?? []) edges.set(edge.id, edge);
    if (hoverEdge) {
      const edge = this.edgeById.get(hoverEdge);
      if (edge) edges.set(edge.id, edge);
    }
    if (this.selectedEdge) {
      const edge = this.edgeById.get(this.selectedEdge);
      if (edge) edges.set(edge.id, edge);
    }
    ctx.strokeStyle = palette.accent;
    ctx.fillStyle = palette.accent;
    ctx.lineWidth = 2.2 / k;
    for (const edge of edges.values()) {
      ctx.setLineDash(edge.ended ? [5, 4] : []);
      this.drawEdge(edge, graphLevelOfDetail(k).arrows);
    }
    ctx.setLineDash([]);

    const nodes = new Map<string, GraphNode>();
    if (focus) {
      const node = this.byId.get(focus);
      if (node) nodes.set(node.id, node);
    }
    if (this.hover.kind === "node") {
      const node = this.byId.get(this.hover.id);
      if (node) nodes.set(node.id, node);
    }
    for (const id of this.selected) {
      const node = this.byId.get(id);
      if (node) nodes.set(id, node);
    }
    for (const node of this.decorated) nodes.set(node.id, node);
    for (const node of nodes.values()) {
      const nx = node.x ?? 0;
      const ny = node.y ?? 0;
      const selected = this.selected.has(node.id);
      const active = selected || node.id === focus;
      ctx.globalAlpha = active ? 0.2 : 0.1;
      ctx.fillStyle = node.color;
      ctx.beginPath();
      ctx.arc(nx, ny, active ? node.size * 2.15 : node.size * 1.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = active ? palette.accent : node.color;
      ctx.lineWidth = (selected ? 2.2 : 1.2) / k;
      hexagon(ctx, nx, ny, node.size + (selected ? 6 / k : 3 / k));
      ctx.stroke();
      if (node.held) drawHeld(ctx, nx, ny, node.size, node.held, k, false);
      if (node.pinned) {
        ctx.fillStyle = palette.text;
        ctx.beginPath();
        ctx.arc(nx + node.size * 0.78, ny - node.size * 0.78, Math.max(2, node.size * 0.18), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawEdge(edge: GraphEdge, arrowed = true): void {
    const { ctx } = this;
    const arrow = 7;
    if (edge.source === edge.target) {
      const r = edge.source.size * 1.2;
      const cx = edge.source.x ?? 0;
      const cy = (edge.source.y ?? 0) - edge.source.size - r * 0.6;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }
    const { a, b, c } = this.curve(edge);
    // Stop at the target's edge so the arrow tip shows.
    const angle = Math.atan2(b.y - c.y, b.x - c.x);
    const end = { x: b.x - Math.cos(angle) * (edge.target.size + 3), y: b.y - Math.sin(angle) * (edge.target.size + 3) };
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    const lineEnd = arrowed ? { x: end.x - Math.cos(angle) * arrow * 0.6, y: end.y - Math.sin(angle) * arrow * 0.6 } : end;
    if (edge.bend === 0) ctx.lineTo(lineEnd.x, lineEnd.y);
    else ctx.quadraticCurveTo(c.x, c.y, lineEnd.x, lineEnd.y);
    ctx.stroke();
    if (!arrowed) return;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(end.x, end.y);
    ctx.lineTo(end.x - Math.cos(angle - 0.42) * arrow, end.y - Math.sin(angle - 0.42) * arrow);
    ctx.lineTo(end.x - Math.cos(angle + 0.42) * arrow, end.y - Math.sin(angle + 0.42) * arrow);
    ctx.closePath();
    ctx.fill();
    if (edge.ended) ctx.setLineDash([5, 4]);
  }

  /** Labels in screen space, so they stay crisp and the same size. */
  private drawLabels(lit: Set<string> | null, focus: string | null): void {
    const { ctx, palette } = this;
    const k = this.transform.k;
    ctx.textAlign = "center";
    ctx.lineJoin = "round";
    // Edge labels: on the lit edges, the hovered or selected one, or all when close.
    const hoverEdge = this.hover.kind === "edge" ? this.hover.id : null;
    ctx.font = `500 10px ${palette.mono}`;
    ctx.textBaseline = "middle";
    const many = this.edges.length > 400;
    const labelEdges = this.useWebgl ? this.largeLabelEdges(focus, hoverEdge) : this.edges;
    for (const edge of labelEdges) {
      const touches = !!focus && (edge.source.id === focus || edge.target.id === focus);
      const show = edge.id === hoverEdge || edge.id === this.selectedEdge || touches || (!lit && !many && k > 1.15);
      if (!show || edge.source === edge.target) continue;
      const { a, b, c } = this.curve(edge);
      const mid = this.toScreen({ x: 0.25 * a.x + 0.5 * c.x + 0.25 * b.x, y: 0.25 * a.y + 0.5 * c.y + 0.25 * b.y });
      const text = edge.label;
      const w = ctx.measureText(text).width + 10;
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = palette.panel;
      ctx.beginPath();
      ctx.roundRect(mid.x - w / 2, mid.y - 8, w, 16, 8);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = touches || edge.id === hoverEdge || edge.id === this.selectedEdge ? palette.accent : palette.muted;
      ctx.fillText(text, mid.x, mid.y + 0.5);
    }
    // Node labels: when nodes are big enough on screen, or lit.
    ctx.font = `500 12px ${palette.font}`;
    ctx.textBaseline = "top";
    const labelNodes = this.useWebgl ? this.largeLabelNodes(focus) : this.nodes;
    for (const node of labelNodes) {
      const r = node.size * k;
      const isLit = !!lit && lit.has(node.id);
      const show = this.useWebgl || isLit || this.selected.has(node.id) || (!lit && (r >= 7 || k > 0.9)) || node.count !== undefined;
      if (!show || node.x === undefined || node.y === undefined) continue;
      if (lit && !isLit && !this.selected.has(node.id)) continue;
      const p = this.toScreen({ x: node.x, y: node.y });
      if (p.x < -100 || p.y < -40 || p.x > this.width + 100 || p.y > this.height + 40) continue;
      const text = node.count !== undefined ? `${node.name} · ${node.count}` : node.name;
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = palette.panel;
      ctx.strokeText(text, p.x, p.y + r + 6);
      ctx.fillStyle = node.id === focus ? palette.accent : palette.text;
      ctx.fillText(text.length > 40 ? `${text.slice(0, 39)}…` : text, p.x, p.y + r + 6);
    }
  }

  private largeLabelEdges(focus: string | null, hoverEdge: string | null): GraphEdge[] {
    if (!graphLevelOfDetail(this.transform.k).edgeLabels) return [];
    const result = new Map<string, GraphEdge>();
    if (focus) for (const edge of (this.incident.get(focus) ?? []).slice(0, 250)) result.set(edge.id, edge);
    for (const id of [hoverEdge, this.selectedEdge]) {
      if (!id) continue;
      const edge = this.edgeById.get(id);
      if (edge) result.set(id, edge);
    }
    return [...result.values()];
  }

  private largeLabelNodes(focus: string | null): GraphNode[] {
    const result = new Map<string, GraphNode>();
    const lod = graphLevelOfDetail(this.transform.k);
    const add = (id: string, forced = false) => {
      const node = this.byId.get(id);
      if (!node || result.size >= lod.maximumLabels || result.has(id)) return;
      if (!forced) {
        if (node.size * this.transform.k < lod.minimumLabelPixels || node.x === undefined || node.y === undefined) return;
        const point = this.toScreen({ x: node.x, y: node.y });
        if (point.x < -80 || point.y < -40 || point.x > this.width + 80 || point.y > this.height + 40) return;
      }
      result.set(id, node);
    };
    if (focus) {
      add(focus, true);
      for (const id of this.neighbors.get(focus) ?? []) add(id);
    }
    for (const id of this.selected) add(id, true);
    for (const node of this.decorated) add(node.id, true);
    for (const node of this.labelPriority) add(node.id);
    return [...result.values()];
  }

  private drawOverlays(): void {
    const { ctx, palette } = this;
    const drag = this.drag;
    // The connect handle of the selected node.
    const handle = this.handleNode();
    if (handle && drag.kind !== "nodes") {
      const p = this.handleOf(handle);
      ctx.globalAlpha = 1;
      ctx.fillStyle = palette.accent;
      ctx.shadowColor = palette.accent;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = palette.panel;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(p.x - 3.2, p.y);
      ctx.lineTo(p.x + 3.2, p.y);
      ctx.moveTo(p.x, p.y - 3.2);
      ctx.lineTo(p.x, p.y + 3.2);
      ctx.stroke();
    }
    if (drag.kind === "connect") {
      const from = this.screenOf(drag.from);
      if (from) {
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 5]);
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        const to = drag.over ? (this.screenOf(drag.over) ?? drag.at) : drag.at;
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
        ctx.setLineDash([]);
        if (drag.over && to) {
          const node = this.byId.get(drag.over)!;
          ctx.beginPath();
          ctx.arc(to.x, to.y, node.size * this.transform.k + 8, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
    if (drag.kind === "lasso" && drag.points.length > 1) {
      ctx.strokeStyle = palette.accent;
      ctx.fillStyle = palette.accent;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      drag.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.globalAlpha = 0.08;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  private minimapScale(bounds: { x: number; y: number; w: number; h: number }, w: number, h: number) {
    const scale = Math.min((w - 12) / (bounds.w || 1), (h - 12) / (bounds.h || 1));
    return { scale, ox: (w - bounds.w * scale) / 2 - bounds.x * scale, oy: (h - bounds.h * scale) / 2 - bounds.y * scale };
  }

  private drawMinimap(): void {
    const canvas = this.minimap;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0) return;
    if (canvas.width !== Math.round(rect.width * this.dpr)) {
      canvas.width = Math.round(rect.width * this.dpr);
      canvas.height = Math.round(rect.height * this.dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    const bounds = this.bounds();
    if (!bounds) return;
    const { scale, ox, oy } = this.minimapScale(bounds, rect.width, rect.height);
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = this.palette.muted;
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    const edgeStep = this.useWebgl ? Math.max(1, Math.ceil(this.edges.length / 5_000)) : 1;
    for (let index = 0; index < this.edges.length; index += edgeStep) {
      const edge = this.edges[index];
      ctx.moveTo((edge.source.x ?? 0) * scale + ox, (edge.source.y ?? 0) * scale + oy);
      ctx.lineTo((edge.target.x ?? 0) * scale + ox, (edge.target.y ?? 0) * scale + oy);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    const nodeStep = this.useWebgl ? Math.max(1, Math.ceil(this.nodes.length / 5_000)) : 1;
    for (let index = 0; index < this.nodes.length; index += nodeStep) {
      const node = this.nodes[index];
      ctx.fillStyle = node.color;
      ctx.beginPath();
      ctx.arc((node.x ?? 0) * scale + ox, (node.y ?? 0) * scale + oy, Math.max(1.5, node.size * scale), 0, Math.PI * 2);
      ctx.fill();
    }
    // The part of the graph on screen.
    const top = this.toWorld({ x: 0, y: 0 });
    const bottom = this.toWorld({ x: this.width, y: this.height });
    ctx.strokeStyle = this.palette.accent;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(top.x * scale + ox, top.y * scale + oy, (bottom.x - top.x) * scale, (bottom.y - top.y) * scale);
  }
}
