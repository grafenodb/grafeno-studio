import type { HyperEdge, Node } from "@grafenodb/client";

/** The label of an engram: a hyperedge joining memories used together. */
export const ENGRAM = "Engram";

/** Strength an engram loses by half when unused this long (the engine's default). */
const ENGRAM_HALF_LIFE_MS = 90 * 86_400_000;

/** An engram's strength now: its strength at its last activation, faded since. */
export function engramStrength(hyperedge: HyperEdge, now: number): number {
  const strength = typeof hyperedge.props.strength === "number" ? hyperedge.props.strength : 0.5;
  const last = typeof hyperedge.props.last_activation === "string" ? Date.parse(hyperedge.props.last_activation) : NaN;
  const age = Number.isFinite(last) ? Math.max(0, now - last) : 0;
  return Math.max(0, Math.min(1, strength * 0.5 ** (age / ENGRAM_HALF_LIFE_MS)));
}

/** Whether a node is a task an agent holds now (reserved or in progress), and who holds it. */
export function holderOf(node: Node): string | undefined {
  if (!node.labels.includes("Task")) return undefined;
  const status = node.props.status;
  const owner = node.props.owner;
  return (status === "reserved" || status === "in_progress") && typeof owner === "string" ? owner : undefined;
}

/** The GQ that lists the tasks agents hold. */
export const HELD_TASKS = "MATCH (n:Task) WHERE n.status IN ['reserved', 'in_progress'] RETURN n LIMIT 500";
