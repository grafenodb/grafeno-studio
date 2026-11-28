// The engine's storage and indexing routes (engine phases 1-13 of its
// storage roadmap): what the database takes on disk, online compaction,
// storage migrations, namespace indexing policies and aliases.
//
// The published client (`@grafenodb/client` 0.3.0) has no typed methods for
// these routes yet, so they go through its generic `request`, all here: when
// the client gains them, only this file changes.

import type { Grafeno, NamespaceInfo } from "@grafenodb/client";
import { GrafenoError } from "@grafenodb/client";

// ------------------------------------------------------------------ types

/** One redb table, as `GET /v1/storage` reports it. */
export interface StorageTable {
  name: string;
  entries: number;
  stored_bytes: number;
  metadata_bytes: number;
  fragmented_bytes: number;
  leaf_pages: number;
  branch_pages: number;
  tree_height: number;
}

/** Work the storage could do, or a migration waiting. */
export interface PendingWork {
  /** `migration`, `indexing`, `train`, `compact` or `pack`. */
  kind: string;
  detail: string;
  /** Bytes it would give back at most, when it is space. */
  bytes?: number;
}

/** A compression dictionary trained for a namespace and kind of value. */
export interface Dictionary {
  id: number | string;
  namespace: string;
  kind: string;
  bytes: number;
  samples: number;
  created_at: number | string;
}

/** What an online compaction did (`POST /v1/storage/compact`). */
export interface Compaction {
  before: number | null;
  after: number | null;
  passes: number;
  finished: boolean;
  longest_pass_ms: number;
  millis: number;
  stopped?: string;
}

/** Each namespace's records, with `?namespaces=true`. */
export interface NamespaceUsage {
  namespace?: string;
  name?: string;
  [key: string]: unknown;
}

/** `GET /v1/storage` (owners). */
export interface StorageReport {
  layout: number;
  page_size: number;
  tables: StorageTable[];
  stored_bytes: number;
  metadata_bytes: number;
  fragmented_bytes: number;
  allocated_bytes: number;
  file_bytes: number | null;
  free_bytes: number;
  namespaces?: NamespaceUsage[];
  pending: PendingWork[];
  /** `auto` or `off`; later engines may report an object. */
  compression: unknown;
  dictionaries: Dictionary[];
  /** When the last online compaction of the server's process ended, and what it did. */
  last_compaction?: [number | string, Compaction];
}

export type MigrationState = "pending" | "in_progress" | "paused" | "completed" | "failed" | "rollback_required";
export type Encoding = "compressed" | "json" | "envelope";
export type FulltextFormat = "postings" | "entries";
export type LinkFormat = "numbers" | "ids";

export interface MigrationOptions {
  namespaces?: string[];
  encoding?: Encoding;
  retrain?: boolean;
  reindex?: boolean;
  verify?: boolean;
  batch_size?: number;
  indexing?: IndexingPolicy;
  fulltext?: FulltextFormat;
  vector_links?: LinkFormat;
}

export interface MigrationStep {
  /** `train`, `index`, `reencode`, `reindex` or `verify`. */
  kind: string;
  namespace: string;
  estimate: number;
  done: number;
  state: MigrationState;
  cursor?: [string, string];
  error?: string;
  result?: string;
}

export interface Migration {
  id: string;
  options: MigrationOptions;
  engine?: string;
  layout?: number;
  layout_after?: number;
  state: MigrationState;
  steps: MigrationStep[];
  before: { namespace: string; nodes: number; edges: number; hyperedges: number; digest: string }[];
  created_at: number | string;
  updated_at: number | string;
}

export type IndexingMode = "default" | "automatic" | "manual" | "hybrid";
export type IndexKind = "exact" | "range" | "fulltext" | "none";

/** A namespace's indexing policy, as the engine keeps it. */
export interface IndexingPolicy {
  mode?: IndexingMode;
  exclude?: string[];
  labels?: Record<string, { properties?: Record<string, IndexKind[]>; exclude?: string[] }>;
  properties?: Record<string, IndexKind[]>;
  max_per_label?: number;
}

/** A namespace, with the policy engines with indexing policies report. */
export type Namespace = NamespaceInfo & { language?: string; indexing?: IndexingPolicy };

export interface Alias {
  name: string;
  namespace: string;
  updated_at: number | string;
  previous?: string;
}

// ------------------------------------------------------------- the routes

/** What the database takes on disk; each namespace's records with `namespaces` (reads them all). */
export function storageReport(client: Grafeno, options: { namespaces?: boolean } = {}): Promise<StorageReport> {
  return client.request("GET", options.namespaces ? "/v1/storage?namespaces=true" : "/v1/storage");
}

/** Compacts the open file now, pass by pass; requests wait for each pass. */
export function compactStorage(client: Grafeno, options: { maximum?: boolean; max_secs?: number } = {}): Promise<Compaction> {
  return client.request("POST", "/v1/storage/compact", options);
}

/** Every storage migration recorded in the file. */
export function storageMigrations(client: Grafeno): Promise<Migration[]> {
  return client.request("GET", "/v1/storage/migrations");
}

/** Plans (`dry_run`) or runs a migration to its end; `resume` continues an interrupted one. */
export function migrateStorage(client: Grafeno, options: MigrationOptions, run: { dry_run?: boolean; resume?: string } = {}): Promise<Migration> {
  return client.request("POST", "/v1/storage/migrations", { options, ...run });
}

/** Every namespace, with its indexing policy. */
export function namespacesWithPolicies(client: Grafeno): Promise<Namespace[]> {
  return client.request("GET", "/v1/namespaces");
}

/** Creates a namespace; `indexing` is its policy (the server's default without one). */
export function createNamespace(client: Grafeno, name: string, options: { description?: string; indexing?: IndexingPolicy } = {}): Promise<Namespace> {
  return client.request("POST", "/v1/namespaces", { name, ...options });
}

/** Gives a namespace another policy (`null`: the server's default). Builds no index. */
export function setNamespaceIndexing(client: Grafeno, name: string, indexing: IndexingPolicy | null): Promise<Namespace> {
  return client.request("PATCH", `/v1/namespaces/${encodeURIComponent(name)}`, { indexing });
}

export function aliases(client: Grafeno): Promise<Alias[]> {
  return client.request("GET", "/v1/aliases");
}

/** Creates an alias, or moves it to another namespace, in one commit. */
export function setAlias(client: Grafeno, name: string, namespace: string): Promise<Alias> {
  return client.request("PUT", `/v1/aliases/${encodeURIComponent(name)}`, { namespace });
}

export function dropAlias(client: Grafeno, name: string): Promise<void> {
  return client.request("DELETE", `/v1/aliases/${encodeURIComponent(name)}`);
}

/**
 * What of these routes the engine has, as capabilities: engines report none
 * for them, so the storage report is asked for once. `storage` when it
 * answers (owners), `indexing` and `aliases` when the route exists (a 403
 * for others too).
 */
export async function storageCapabilities(client: Grafeno): Promise<string[]> {
  try {
    await storageReport(client);
    return ["storage", "indexing", "aliases"];
  } catch (problem) {
    if (problem instanceof GrafenoError && problem.status === 403) return ["indexing", "aliases"];
    return [];
  }
}

// ------------------------------------------------------------- formatting

/** A size for people: bytes, KiB, MiB or GiB. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (Math.abs(value) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

/** What a table takes in the file: stored bytes, metadata and space lost inside its pages. */
export function tableBytes(table: StorageTable): number {
  return table.stored_bytes + table.metadata_bytes + table.fragmented_bytes;
}

/** The tables that hold something, largest first. */
export function largestTables(tables: StorageTable[]): StorageTable[] {
  return tables.filter((table) => table.entries > 0 || tableBytes(table) > 0).sort((a, b) => tableBytes(b) - tableBytes(a) || a.name.localeCompare(b.name));
}

/** `auto`, `off`, or whatever a later engine says, as text. */
export function compressionText(compression: unknown): string {
  if (typeof compression === "string") return compression;
  if (compression && typeof compression === "object") {
    const mode = (compression as Record<string, unknown>).mode;
    if (typeof mode === "string") return mode;
  }
  return compression === undefined || compression === null ? "—" : JSON.stringify(compression);
}

/** How much a compaction gave back, as text. */
export function compactionSummary(result: Compaction): string {
  const freed = result.before !== null && result.after !== null ? result.before - result.after : null;
  const parts = [
    `${formatBytes(result.before)} → ${formatBytes(result.after)}`,
    freed !== null ? `${formatBytes(freed)} back` : null,
    `${result.passes} ${result.passes === 1 ? "pass" : "passes"}`,
    `longest ${result.longest_pass_ms} ms`,
    `${(result.millis / 1000).toFixed(2)} s`,
  ];
  return parts.filter(Boolean).join(" · ");
}

// ---------------------------------------------------- policies as a form

/** One rule of the editor: a label's property (any label when `label` is empty) and what it is indexed for. */
export interface PolicyRule {
  label: string;
  property: string;
  kinds: IndexKind[];
}

/** One exclusion: a property never indexed automatically, in one label or (empty) in every one. */
export interface PolicyExclusion {
  label: string;
  property: string;
}

export interface PolicyForm {
  mode: IndexingMode;
  rules: PolicyRule[];
  exclusions: PolicyExclusion[];
  maxPerLabel: string;
}

/** The policy as rows a form edits. */
export function policyToForm(policy: IndexingPolicy | null | undefined): PolicyForm {
  const rules: PolicyRule[] = [];
  const exclusions: PolicyExclusion[] = [];
  for (const property of policy?.exclude ?? []) exclusions.push({ label: "", property });
  for (const [property, kinds] of Object.entries(policy?.properties ?? {})) rules.push({ label: "", property, kinds: [...kinds] });
  for (const [label, rule] of Object.entries(policy?.labels ?? {})) {
    for (const [property, kinds] of Object.entries(rule.properties ?? {})) rules.push({ label, property, kinds: [...kinds] });
    for (const property of rule.exclude ?? []) exclusions.push({ label, property });
  }
  return { mode: policy?.mode ?? "default", rules, exclusions, maxPerLabel: policy?.max_per_label ? String(policy.max_per_label) : "" };
}

/** The policy a form says, or the problem with it (what the engine would refuse). */
export function formToPolicy(form: PolicyForm): { policy: IndexingPolicy } | { error: string } {
  const policy: IndexingPolicy = { mode: form.mode };
  const rules = form.rules.filter((rule) => rule.property.trim() !== "");
  const exclusions = form.exclusions.filter((exclusion) => exclusion.property.trim() !== "");
  if (form.mode === "manual" && (rules.length > 0 || exclusions.length > 0)) return { error: "A manual policy has no rules or exclusions: choose hybrid." };
  for (const rule of rules) {
    if (rule.kinds.length === 0) return { error: `Choose what ${describeRule(rule)} is indexed for.` };
    if (rule.kinds.includes("none") && rule.kinds.length > 1) return { error: `${describeRule(rule)}: a rule is “none” or kinds of index, not both.` };
  }
  const label = (name: string) => {
    policy.labels ??= {};
    return (policy.labels[name] ??= {});
  };
  for (const rule of rules) {
    const property = rule.property.trim();
    const kinds = [...new Set(rule.kinds)];
    if (rule.label.trim()) (label(rule.label.trim()).properties ??= {})[property] = kinds;
    else (policy.properties ??= {})[property] = kinds;
  }
  for (const exclusion of exclusions) {
    const property = exclusion.property.trim();
    const list = exclusion.label.trim() ? (label(exclusion.label.trim()).exclude ??= []) : (policy.exclude ??= []);
    if (!list.includes(property)) list.push(property);
  }
  if (form.maxPerLabel.trim()) {
    const max = Number(form.maxPerLabel);
    if (!Number.isInteger(max) || max < 1) return { error: "At most per label must be a whole number from 1." };
    policy.max_per_label = max;
  }
  return { policy };
}

function describeRule(rule: PolicyRule): string {
  return rule.label.trim() ? `${rule.label.trim()}.${rule.property.trim()}` : `${rule.property.trim()} (any label)`;
}

/** A policy in a few words, for lists. */
export function policySummary(policy: IndexingPolicy | null | undefined): string {
  if (!policy) return "manual (earlier release)";
  const form = policyToForm(policy);
  const extras = [
    form.rules.length ? `${form.rules.length} ${form.rules.length === 1 ? "rule" : "rules"}` : "",
    form.exclusions.length ? `${form.exclusions.length} excluded` : "",
  ].filter(Boolean);
  return extras.length ? `${form.mode} · ${extras.join(" · ")}` : form.mode;
}

// ------------------------------------------------- capabilities by version

/** `0.5.3` → [0, 5, 3]; anything after the numbers (`-dev`) is ignored. */
function versionParts(version: string): number[] {
  return version.split(/[^0-9.]/)[0].split(".").map((part) => Number(part) || 0);
}

/** Whether `version` is `minimum` or later. */
export function atLeast(version: string, minimum: string): boolean {
  const have = versionParts(version);
  const need = versionParts(minimum);
  for (let index = 0; index < Math.max(have.length, need.length); index += 1) {
    const difference = (have[index] ?? 0) - (need[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}

/** Capabilities engines have from a version on without reporting them. */
export function capabilitiesOfVersion(version: string | undefined): string[] {
  if (!version) return [];
  // Vector indexes on the node embeddings (`ON (d.@embedding)`).
  return atLeast(version, "0.5.3") ? ["vector.embedding"] : [];
}
