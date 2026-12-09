// The graph in three dimensions: a force simulation of its own in space,
// drawn with perspective on a 2D canvas, far things first. Drag to orbit,
// right-drag (or shift-drag) to pan, wheel to zoom; it turns slowly on its
// own until touched. It takes the same data, selection and live traversal
// as the flat engine, so the view can swap one for the other.

import { drawEngram, drawHeld, drawHyperedge, type EdgeInput, type Events, type Insets, type NodeInput, type Palette, type Target, type WalkToken } from "./engine.ts";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Body extends Vec3 {
  id: string;
  size: number;
  vx: number;
  vy: number;
  vz: number;
  pinned: boolean;
}

export interface Camera {
  /** Turn around the vertical axis, in radians. */
  yaw: number;
  /** Tilt up or down, in radians (kept short of the poles). */
  pitch: number;
  /** Distance from the camera to what it looks at. */
  distance: number;
  target: Vec3;
}

/** A point on screen, with its depth (larger is farther) and its scale. */
export interface Projected {
  x: number;
  y: number;
  depth: number;
  scale: number;
}

/** Focal length in pixels for a viewport of this height (a field of view of ~50°). */
export function focal(height: number): number {
  return height / (2 * Math.tan((50 * Math.PI) / 360));
}

/**
 * Where a point in space lands on a screen whose center is `(cx, cy)`;
 * null when it is behind the camera.
 */
export function project(point: Vec3, camera: Camera, cx: number, cy: number, f: number): Projected | null {
  const x0 = point.x - camera.target.x;
  const y0 = point.y - camera.target.y;
  const z0 = point.z - camera.target.z;
  const cosY = Math.cos(camera.yaw);
  const sinY = Math.sin(camera.yaw);
  const x1 = x0 * cosY - z0 * sinY;
  const z1 = x0 * sinY + z0 * cosY;
  const cosP = Math.cos(camera.pitch);
  const sinP = Math.sin(camera.pitch);
  const y2 = y0 * cosP - z1 * sinP;
  const z2 = y0 * sinP + z1 * cosP;
  const depth = camera.distance + z2;
  if (depth < 1) return null;
  const scale = f / depth;
  return { x: cx + x1 * scale, y: cy + y2 * scale, depth, scale };
}

/**
 * One step of the force layout in space: every body pushes the others away,
 * edges pull their ends together, and all are drawn gently to the center.
 * Returns the largest move, so callers know when it has settled.
 */
export function layoutStep(bodies: Body[], links: [number, number][], alpha: number): number {
  const n = bodies.length;
  const charge = 2600;
  // Beyond a few hundred bodies each one feels a sample of the others,
  // weighted up, so a step stays cheap.
  const stride = n > 700 ? Math.ceil(n / 350) : 1;
  for (let i = 0; i < n; i++) {
    const a = bodies[i];
    for (let j = (i % stride) + (stride === 1 ? i + 1 : 0); j < n; j += stride) {
      if (j === i) continue;
      const b = bodies[j];
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let dz = a.z - b.z;
      let d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < 1e-4) {
        dx = (Math.random() - 0.5) * 0.1;
        dy = (Math.random() - 0.5) * 0.1;
        dz = (Math.random() - 0.5) * 0.1;
        d2 = dx * dx + dy * dy + dz * dz;
      }
      const d = Math.sqrt(d2);
      const push = (charge * alpha * stride) / Math.max(d2, 25);
      const fx = (dx / d) * push;
      const fy = (dy / d) * push;
      const fz = (dz / d) * push;
      a.vx += fx;
      a.vy += fy;
      a.vz += fz;
      if (stride === 1) {
        b.vx -= fx;
        b.vy -= fy;
        b.vz -= fz;
      }
    }
  }
  for (const [s, t] of links) {
    const a = bodies[s];
    const b = bodies[t];
    if (a === b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    const rest = 80 + a.size + b.size;
    const pull = ((d - rest) / d) * 0.08 * alpha;
    a.vx += dx * pull;
    a.vy += dy * pull;
    a.vz += dz * pull;
    b.vx -= dx * pull;
    b.vy -= dy * pull;
    b.vz -= dz * pull;
  }
  let moved = 0;
  for (const body of bodies) {
    body.vx -= body.x * 0.004 * alpha;
    body.vy -= body.y * 0.004 * alpha;
    body.vz -= body.z * 0.004 * alpha;
    if (body.pinned) {
      body.vx = body.vy = body.vz = 0;
      continue;
    }
    body.vx *= 0.6;
    body.vy *= 0.6;
    body.vz *= 0.6;
    body.x += body.vx;
    body.y += body.vy;
    body.z += body.vz;
    moved = Math.max(moved, Math.abs(body.vx) + Math.abs(body.vy) + Math.abs(body.vz));
  }
  return moved;
}

/** The center and radius of a set of points (a bounding sphere around their mean). */
export function sphereOf(points: (Vec3 & { size?: number })[]): { center: Vec3; radius: number } | null {
  if (points.length === 0) return null;
  const center = { x: 0, y: 0, z: 0 };
  for (const p of points) {
    center.x += p.x;
    center.y += p.y;
    center.z += p.z;
  }
  center.x /= points.length;
  center.y /= points.length;
  center.z /= points.length;
  let radius = 0;
  for (const p of points) radius = Math.max(radius, Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z) + (p.size ?? 0));
  return { center, radius: Math.max(radius, 40) };
}

interface Node3 extends Body, NodeInput {
  /** Where it was drawn in the last frame. */
  screen: Projected | null;
}

interface Edge3 {
  id: string;
  label: string;
  ended?: boolean;
  member?: boolean;
  engram?: number;
  source: Node3;
  target: Node3;
}

const CLICK = 4;
const PITCH = 1.45;
/** How long the graph waits, untouched, before it turns on its own again (ms). */
const IDLE = 4000;

export class Graph3DEngine {
  private readonly ctx: CanvasRenderingContext2D;
  private nodes: Node3[] = [];
  private edges: Edge3[] = [];
  private byId = new Map<string, Node3>();
  private neighbors = new Map<string, Set<string>>();
  private links: [number, number][] = [];
  private alpha = 1;
  private camera: Camera = { yaw: 0.5, pitch: -0.3, distance: 700, target: { x: 0, y: 0, z: 0 } };
  private tween: { from: Camera; to: Camera; start: number; length: number } | null = null;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private selected = new Set<string>();
  private selectedEdge: string | null = null;
  private hover: string | null = null;
  private pulsedNodes = new Map<string, number>();
  private pulsedEdges = new Map<string, number>();
  private tokens: WalkToken[] = [];
  private born = new Map<string, number>();
  private spin = true;
  private touched = -Infinity;
  private fitted = false;
  /** Frame the graph again once the first layout settles, unless the user moved first. */
  private autoFit = false;
  private frame = 0;
  private last = 0;
  private drag: { button: number; start: { x: number; y: number }; last: { x: number; y: number }; moved: boolean; shift: boolean } | null = null;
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
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.listen();
    this.resize();
    this.events.renderer?.("canvas2d");
  }

  // ------------------------------------------------------------ data

  /** Replaces the graph; known nodes keep their place, new ones start beside a neighbor. */
  setData(nodes: NodeInput[], edges: EdgeInput[]): void {
    const previous = this.byId;
    const known = new Map<string, Node3>();
    const fresh: Node3[] = [];
    for (const input of nodes) {
      const old = previous.get(input.id);
      const node: Node3 = old
        ? Object.assign(old, input)
        : { ...input, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, pinned: false, screen: null };
      if (!old) fresh.push(node);
      known.set(node.id, node);
    }
    this.byId = known;
    this.nodes = [...known.values()];
    const index = new Map(this.nodes.map((node, i) => [node.id, i]));
    this.edges = [];
    this.links = [];
    this.neighbors = new Map();
    for (const input of edges) {
      const source = known.get(input.from);
      const target = known.get(input.to);
      if (!source || !target) continue;
      this.edges.push({ id: input.id, label: input.label, ended: input.ended, member: input.member, engram: input.engram, source, target });
      this.links.push([index.get(source.id)!, index.get(target.id)!]);
      for (const [a, b] of [
        [source.id, target.id],
        [target.id, source.id],
      ]) {
        if (!this.neighbors.has(a)) this.neighbors.set(a, new Set());
        this.neighbors.get(a)!.add(b);
      }
    }
    for (const node of fresh) {
      const anchor = [...(this.neighbors.get(node.id) ?? [])].map((id) => known.get(id)).find((other) => other && !fresh.includes(other));
      const spread = anchor ? 40 : 160 + Math.sqrt(this.nodes.length) * 20;
      const u = Math.random() * 2 - 1;
      const angle = Math.random() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      node.x = (anchor?.x ?? 0) + Math.cos(angle) * s * spread;
      node.y = (anchor?.y ?? 0) + u * spread;
      node.z = (anchor?.z ?? 0) + Math.sin(angle) * s * spread;
    }
    for (const id of [...this.selected]) if (!known.has(id)) this.selected.delete(id);
    if (this.selectedEdge && !this.edges.some((edge) => edge.id === this.selectedEdge)) this.selectedEdge = null;
    if (fresh.length > 0 || previous.size !== known.size) this.alpha = Math.max(this.alpha, fresh.length === this.nodes.length ? 1 : 0.6);
    if (!this.fitted && this.nodes.length > 0) {
      // Settle a little first, so the first frame is already framed.
      for (let i = 0; i < 80 && this.alpha > 0.02; i++) this.tick();
      this.fitted = true;
      this.autoFit = true;
      this.fit(false);
    }
    this.request();
  }

  pulse(nodes: Map<string, number>, edges: Map<string, number>, tokens: WalkToken[] = [], born = new Map<string, number>()): void {
    this.pulsedNodes = nodes;
    this.pulsedEdges = edges;
    this.tokens = tokens;
    this.born = born;
    this.request();
  }

  setPalette(palette: Palette): void {
    this.palette = palette;
    this.request();
  }

  setInsets(insets: Insets): void {
    this.insets = insets;
  }

  /** The 3D view has no minimap. */
  attachMinimap(_canvas: HTMLCanvasElement | null): void {}

  /** Turns the slow rotation on or off. */
  setSpin(on: boolean): void {
    this.spin = on;
    this.touched = -Infinity;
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
    for (const id of ids) {
      const node = this.byId.get(id);
      if (node) node.pinned = pinned;
    }
    this.request();
  }

  isPinned(id: string): boolean {
    return this.byId.get(id)?.pinned ?? false;
  }

  unpinAll(): void {
    for (const node of this.nodes) node.pinned = false;
    this.reheat();
  }

  reheat(): void {
    this.alpha = 1;
    this.request();
  }

  /** Frames every node (or the given ones). */
  fit(animate = true, ids?: string[]): void {
    const list = ids ? ids.map((id) => this.byId.get(id)).filter((node): node is Node3 => !!node) : this.nodes;
    const sphere = sphereOf(list);
    if (!sphere) return;
    const w = Math.max(80, this.width - this.insets.left - this.insets.right - 60);
    const h = Math.max(80, this.height - this.insets.top - this.insets.bottom - 60);
    const f = focal(this.height || 600);
    const camera = { ...this.camera, target: sphere.center };
    // A distance that keeps every point in front of the camera, then closer
    // or farther until what is seen just fills the free area.
    const nearest = sphere.radius + 40;
    let distance = Math.max(nearest, (sphere.radius * 2 * f) / Math.min(w, h) + sphere.radius);
    for (let round = 0; round < 6; round++) {
      let hx = 1;
      let hy = 1;
      for (const node of list) {
        const p = project(node, { ...camera, distance }, 0, 0, f);
        if (!p) continue;
        const r = node.size * p.scale;
        hx = Math.max(hx, Math.abs(p.x) + r);
        hy = Math.max(hy, Math.abs(p.y) + r + 18);
      }
      const ratio = Math.max(hx / (w / 2), hy / (h / 2));
      distance = Math.max(nearest, Math.min(20000, distance * ratio));
      if (Math.abs(ratio - 1) < 0.02) break;
    }
    this.moveTo({ ...camera, distance }, animate);
  }

  /** Flies to a node and selects it. */
  focus(id: string): void {
    const node = this.byId.get(id);
    if (!node) return;
    this.select([id]);
    this.moveTo({ ...this.camera, target: { x: node.x, y: node.y, z: node.z }, distance: Math.min(this.camera.distance, 320) }, true);
    this.events.select([id], null);
  }

  zoomBy(factor: number): void {
    this.moveTo({ ...this.camera, distance: this.clampDistance(this.camera.distance / factor) }, true);
  }

  /** Screen position of a node, relative to the canvas. */
  screenOf(id: string): { x: number; y: number } | null {
    const node = this.byId.get(id);
    if (!node) return null;
    const p = this.project(node);
    return p ? { x: p.x, y: p.y } : null;
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.observer.disconnect();
    for (const undo of this.cleanup) undo();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  // ------------------------------------------------------------ camera

  private center(): { x: number; y: number } {
    return {
      x: this.insets.left + (this.width - this.insets.left - this.insets.right) / 2,
      y: this.insets.top + (this.height - this.insets.top - this.insets.bottom) / 2,
    };
  }

  private project(point: Vec3): Projected | null {
    const c = this.center();
    return project(point, this.camera, c.x, c.y, focal(this.height || 600));
  }

  private clampDistance(distance: number): number {
    return Math.min(20000, Math.max(60, distance));
  }

  private moveTo(to: Camera, animate: boolean): void {
    if (!animate) {
      this.camera = to;
      this.tween = null;
    } else {
      this.tween = { from: { ...this.camera, target: { ...this.camera.target } }, to, start: performance.now(), length: 480 };
    }
    this.request();
    this.events.view?.();
  }

  private touch(): void {
    this.touched = performance.now();
    this.autoFit = false;
    this.tween = null;
  }

  // ------------------------------------------------------------ input

  private listen(): void {
    const on = <K extends keyof HTMLElementEventMap>(type: K, handler: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => {
      this.canvas.addEventListener(type, handler as EventListener, options);
      this.cleanup.push(() => this.canvas.removeEventListener(type, handler as EventListener));
    };
    const local = (event: MouseEvent) => {
      const rect = this.canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };
    on("pointerdown", (event) => {
      this.canvas.setPointerCapture(event.pointerId);
      const at = local(event);
      this.drag = { button: event.button, start: at, last: at, moved: false, shift: event.shiftKey };
      this.touch();
    });
    on("pointermove", (event) => {
      const at = local(event);
      if (!this.drag) {
        const hit = this.hitNode(at);
        if (hit !== this.hover) {
          this.hover = hit;
          this.canvas.style.cursor = hit ? "pointer" : "grab";
          this.request();
        }
        return;
      }
      const dx = at.x - this.drag.last.x;
      const dy = at.y - this.drag.last.y;
      this.drag.last = at;
      if (!this.drag.moved && Math.hypot(at.x - this.drag.start.x, at.y - this.drag.start.y) < CLICK) return;
      this.drag.moved = true;
      this.canvas.style.cursor = "grabbing";
      this.touch();
      if (this.drag.button === 2 || this.drag.shift) this.pan(dx, dy);
      else {
        this.camera.yaw += dx * 0.008;
        this.camera.pitch = Math.max(-PITCH, Math.min(PITCH, this.camera.pitch + dy * 0.008));
      }
      this.request();
      this.events.view?.();
    });
    on("pointerup", (event) => {
      const drag = this.drag;
      this.drag = null;
      this.canvas.style.cursor = this.hover ? "pointer" : "grab";
      if (!drag || drag.moved || drag.button !== 0) return;
      const at = local(event);
      const node = this.hitNode(at);
      if (node) {
        const ids = event.shiftKey || event.ctrlKey || event.metaKey ? toggle(this.selected, node) : [node];
        this.select(ids);
        this.events.select(ids, null);
        return;
      }
      const edge = this.hitEdge(at);
      this.select([], edge);
      this.events.select([], edge);
    });
    on("dblclick", (event) => {
      const node = this.hitNode(local(event));
      if (node) this.events.open(node);
      else this.fit(true);
    });
    on("contextmenu", (event) => {
      event.preventDefault();
      const at = local(event);
      if (this.drag?.moved) return;
      const node = this.hitNode(at);
      const edge = node ? null : this.hitEdge(at);
      const target: Target = node ? { kind: "node", id: node } : edge ? { kind: "edge", id: edge } : { kind: "canvas" };
      if (node && !this.selected.has(node)) {
        this.select([node]);
        this.events.select([node], null);
      }
      this.events.menu(target, event.clientX, event.clientY, [...this.selected]);
    });
    on(
      "wheel",
      (event) => {
        event.preventDefault();
        this.touch();
        this.camera.distance = this.clampDistance(this.camera.distance * Math.exp(event.deltaY * 0.0012));
        this.request();
        this.events.view?.();
      },
      { passive: false },
    );
    this.canvas.style.cursor = "grab";
  }

  /** Moves what the camera looks at, in screen pixels at its depth. */
  private pan(dx: number, dy: number): void {
    const scale = this.camera.distance / focal(this.height || 600);
    const cosY = Math.cos(this.camera.yaw);
    const sinY = Math.sin(this.camera.yaw);
    const cosP = Math.cos(this.camera.pitch);
    const sinP = Math.sin(this.camera.pitch);
    // The camera's right and up vectors in world space.
    const right = { x: cosY, y: 0, z: -sinY };
    const up = { x: sinY * sinP, y: cosP, z: cosY * sinP };
    const t = this.camera.target;
    t.x -= (right.x * dx + up.x * dy) * scale;
    t.y -= (right.y * dx + up.y * dy) * scale;
    t.z -= (right.z * dx + up.z * dy) * scale;
  }

  private hitNode(at: { x: number; y: number }): string | null {
    let best: Node3 | null = null;
    for (const node of this.nodes) {
      const p = node.screen;
      if (!p) continue;
      const r = Math.max(6, node.size * p.scale * (node.shape === "hyper" || node.shape === "engram" ? 1.45 : 1)) + 3;
      if (Math.hypot(at.x - p.x, at.y - p.y) > r) continue;
      if (!best || p.depth < best.screen!.depth) best = node;
    }
    return best?.id ?? null;
  }

  private hitEdge(at: { x: number; y: number }): string | null {
    let best: string | null = null;
    let bestDistance = 5;
    for (const edge of this.edges) {
      const a = edge.source.screen;
      const b = edge.target.screen;
      if (!a || !b) continue;
      const d = toSegment(at, a, b);
      if (d < bestDistance) {
        bestDistance = d;
        best = edge.id;
      }
    }
    return best;
  }

  // ------------------------------------------------------------ frames

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.max(1, Math.round(rect.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * this.dpr));
    this.request();
  }

  private tick(): void {
    if (this.alpha <= 0.002) return;
    const moved = layoutStep(this.nodes, this.links, this.alpha);
    this.alpha *= 0.985;
    if (moved < 0.01) this.alpha *= 0.9;
  }

  /** Whether something still moves on its own, so frames keep coming. */
  private moving(now: number): boolean {
    return this.alpha > 0.002 || this.tween !== null || (this.spin && now - this.touched > IDLE && this.nodes.length > 0);
  }

  private request(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0;
      const elapsed = this.last ? Math.min(64, now - this.last) : 16;
      this.last = now;
      // Slow frames take more steps, so the layout settles in about the same time.
      for (let i = 0, steps = Math.min(4, Math.max(1, Math.round(elapsed / 16))); i < steps; i++) this.tick();
      if (this.autoFit && this.alpha < 0.05) {
        this.autoFit = false;
        if (this.touched === -Infinity) this.fit(true);
      }
      if (this.tween) {
        const t = Math.min(1, (now - this.tween.start) / this.tween.length);
        const ease = 1 - (1 - t) ** 3;
        const { from, to } = this.tween;
        this.camera = {
          yaw: from.yaw + (to.yaw - from.yaw) * ease,
          pitch: from.pitch + (to.pitch - from.pitch) * ease,
          distance: from.distance + (to.distance - from.distance) * ease,
          target: {
            x: from.target.x + (to.target.x - from.target.x) * ease,
            y: from.target.y + (to.target.y - from.target.y) * ease,
            z: from.target.z + (to.target.z - from.target.z) * ease,
          },
        };
        if (t >= 1) this.tween = null;
      } else if (this.spin && now - this.touched > IDLE && !this.drag) {
        this.camera.yaw += elapsed * 0.00012;
      }
      this.draw();
      this.events.frame?.(now);
      if (this.moving(now)) this.request();
      else this.last = 0;
    });
  }

  private draw(): void {
    const { ctx, palette } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    for (const node of this.nodes) node.screen = this.project(node);
    const focus = this.hover ?? (this.selected.size === 1 ? [...this.selected][0] : null);
    const lit = focus ? new Set([focus, ...(this.neighbors.get(focus) ?? [])]) : null;
    const depths = this.nodes.map((node) => node.screen?.depth ?? 0).filter((d) => d > 0);
    const near = Math.min(...depths);
    const far = Math.max(...depths);
    /** 1 for the nearest things, fading toward 0.25 for the farthest. */
    const fog = (depth: number) => (far - near < 1 ? 1 : 1 - ((depth - near) / (far - near)) * 0.75);

    // Edges, far ones first.
    const order = [...this.edges].sort((a, b) => (b.source.screen?.depth ?? 0) + (b.target.screen?.depth ?? 0) - (a.source.screen?.depth ?? 0) - (a.target.screen?.depth ?? 0));
    ctx.lineCap = "round";
    for (const edge of order) {
      const a = edge.source.screen;
      const b = edge.target.screen;
      if (!a || !b) continue;
      const glow = this.pulsedEdges.get(edge.id) ?? 0;
      const highlighted = edge.id === this.selectedEdge || (lit !== null && lit.has(edge.source.id) && lit.has(edge.target.id) && (edge.source.id === focus || edge.target.id === focus));
      const dimmed = lit !== null && !highlighted;
      const depth = fog((a.depth + b.depth) / 2);
      ctx.globalAlpha = (dimmed ? 0.12 : highlighted ? 1 : 0.55) * depth + glow * 0.45;
      ctx.strokeStyle = glow > 0 || highlighted ? palette.accent : edge.member || edge.engram !== undefined ? edge.source.color : palette.faint;
      ctx.lineWidth = Math.max(0.6, ((highlighted ? 1.8 : 1.1) + glow * 2.2 + 2 * (edge.engram ?? 0)) * Math.sqrt((a.scale + b.scale) / 2));
      ctx.setLineDash(edge.member ? [1.5, 4] : edge.ended ? [6, 4] : []);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      if (!edge.member && edge.engram === undefined && (highlighted || glow > 0.2)) this.arrow(a, b, edge.target);
    }
    ctx.setLineDash([]);

    // Walkers and connections being made.
    for (const token of this.tokens) {
      const from = this.byId.get(token.from);
      const to = this.byId.get(token.to);
      if (!from || !to) continue;
      const at = { x: from.x + (to.x - from.x) * token.t, y: from.y + (to.y - from.y) * token.t, z: from.z + (to.z - from.z) * token.t };
      const p = this.project(at);
      const start = from.screen;
      if (!p || !start) continue;
      const color = token.color ?? palette.accent;
      if (token.made) {
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
      const r = Math.max(2.5, 5 * Math.sqrt(p.scale));
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Nodes, far ones first.
    const nodes = this.nodes.filter((node) => node.screen).sort((a, b) => b.screen!.depth - a.screen!.depth);
    for (const node of nodes) {
      const p = node.screen!;
      const grown = this.born.get(node.id);
      const r = Math.max(1.5, node.size * p.scale * (grown !== undefined ? 1 - grown * 0.6 : 1));
      const glow = this.pulsedNodes.get(node.id) ?? 0;
      const selected = this.selected.has(node.id);
      const dimmed = lit !== null && !lit.has(node.id);
      const depth = fog(p.depth);
      if (glow > 0) {
        ctx.globalAlpha = glow * 0.35;
        ctx.fillStyle = palette.accent;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * (2 + glow), 0, Math.PI * 2);
        ctx.fill();
      }
      if (grown !== undefined) {
        ctx.globalAlpha = grown;
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * (1.4 + (1 - grown) * 2.5), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (node.shape === "engram") {
        ctx.save();
        ctx.globalAlpha = dimmed ? 0.4 : Math.max(0.35, depth);
        drawEngram(ctx, p.x, p.y, r, node.color, palette.panel, 1, node.strength ?? 0.5, selected ? 1 : glow, dimmed);
        ctx.restore();
      } else if (node.shape === "hyper") {
        ctx.save();
        ctx.globalAlpha = dimmed ? 0.4 : Math.max(0.35, depth);
        drawHyperedge(ctx, p.x, p.y, r, node.color, palette.panel, 1, selected ? 1 : glow, dimmed);
        ctx.restore();
      } else {
        ctx.globalAlpha = dimmed ? 0.18 : Math.max(0.3, depth);
        const shade = ctx.createRadialGradient(p.x - r * 0.35, p.y - r * 0.4, r * 0.1, p.x, p.y, r);
        shade.addColorStop(0, "#ffffff");
        shade.addColorStop(0.25, node.color);
        shade.addColorStop(1, node.color);
        ctx.fillStyle = shade;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha *= 0.45;
        ctx.fillStyle = "#000000";
        ctx.beginPath();
        ctx.arc(p.x + r * 0.15, p.y + r * 0.2, r * 0.95, 0.15 * Math.PI, 0.95 * Math.PI);
        ctx.arc(p.x, p.y, r, 0.95 * Math.PI, 0.15 * Math.PI, true);
        ctx.fill();
        if (node.ring) {
          ctx.globalAlpha = dimmed ? 0.2 : depth;
          ctx.strokeStyle = node.color;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 3, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (node.held) drawHeld(ctx, p.x, p.y, r, node.held, 1, dimmed);
      }
      if (selected || node.id === this.hover) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        if (node.shape === "hyper") {
          const d = r * 1.45 + 6;
          ctx.moveTo(p.x, p.y - d);
          ctx.lineTo(p.x + d, p.y);
          ctx.lineTo(p.x, p.y + d);
          ctx.lineTo(p.x - d, p.y);
          ctx.closePath();
        } else ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (node.count !== undefined && r > 6) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = palette.panel;
        ctx.font = `600 ${Math.round(Math.min(14, r))}px ${palette.mono}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(node.count), p.x, p.y);
      }
    }

    // Labels: the near and the lit, not every one.
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    let shown = 0;
    const taken: { x0: number; y0: number; x1: number; y1: number }[] = [];
    for (let i = nodes.length - 1; i >= 0 && shown < 40; i--) {
      const node = nodes[i];
      const p = node.screen!;
      const important = this.selected.has(node.id) || node.id === this.hover || (this.pulsedNodes.get(node.id) ?? 0) > 0.3 || (lit?.has(node.id) ?? false);
      const r = node.size * p.scale;
      if (!important && (r < 7 || (lit !== null && !lit.has(node.id)))) continue;
      const size = Math.round(Math.max(10, Math.min(14, 9 + r * 0.25)));
      ctx.font = `${important ? 600 : 400} ${size}px ${palette.font}`;
      const text = node.name.length > 40 ? `${node.name.slice(0, 39)}…` : node.name;
      const top = p.y + r * (node.shape === "hyper" || node.shape === "engram" ? 1.45 : 1) + 5;
      const half = ctx.measureText(text).width / 2;
      const box = { x0: p.x - half - 2, y0: top - 1, x1: p.x + half + 2, y1: top + size + 2 };
      // Nearer labels are drawn first; a farther one that would cover them is left out.
      if (!important && taken.some((b) => b.x0 < box.x1 && box.x0 < b.x1 && b.y0 < box.y1 && box.y0 < b.y1)) continue;
      taken.push(box);
      shown++;
      ctx.globalAlpha = important ? 1 : fog(p.depth);
      ctx.fillStyle = important ? palette.text : palette.muted;
      ctx.fillText(text, p.x, top);
    }
    ctx.globalAlpha = 1;
  }

  private arrow(a: Projected, b: Projected, target: Node3): void {
    const { ctx } = this;
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const back = target.size * b.scale + 2;
    const x = b.x - Math.cos(angle) * back;
    const y = b.y - Math.sin(angle) * back;
    const size = Math.max(4, 7 * Math.sqrt(b.scale));
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - Math.cos(angle - 0.45) * size, y - Math.sin(angle - 0.45) * size);
    ctx.lineTo(x - Math.cos(angle + 0.45) * size, y - Math.sin(angle + 0.45) * size);
    ctx.closePath();
    ctx.fill();
  }
}

function toggle(set: Set<string>, id: string): string[] {
  return set.has(id) ? [...set].filter((one) => one !== id) : [...set, id];
}

function toSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
