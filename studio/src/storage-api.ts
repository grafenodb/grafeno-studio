// Studio's side of the engine's storage and indexing work (after engine
// 0.5.3): which of it an engine has, and how its reports and policies read
// for people. The routes themselves are `@grafenodb/client` 0.4.0's methods
// (`storage`, `compactStorage`, `storageMigrations`, `planStorageMigration`,
// `runStorageMigration`, `resumeStorageMigration`, `createNamespace`,
// `setIndexing`, `aliases`, `setAlias`, `deleteAlias`), called by the views.

import type {
  Alias,
  Compaction,
  Grafeno,
  IndexingMode,
  IndexingPolicy,
  IndexKind,
  Migration,
  MigrationOptions,
  NamespaceInfo,
  StorageEncoding,
  StorageReport,
  TableUsage,
} from "@grafenodb/client";
import { GrafenoError } from "@grafenodb/client";

export type { Alias, Compaction, IndexingMode, IndexingPolicy, IndexKind, Migration, MigrationOptions, StorageEncoding, StorageReport, TableUsage };
export type FulltextFormat = NonNullable<MigrationOptions["fulltext"]>;
export type LinkFormat = NonNullable<MigrationOptions["vector_links"]>;

/** A namespace, with the policy engines after 0.5.3 report. */
export type Namespace = NamespaceInfo;

/**
 * What of the storage routes the engine has, as capabilities: engines report
 * none for them, so the storage report is asked for once. `storage` when it
 * answers (owners), `indexing` and `aliases` when the route exists (a 403
 * for others too); an engine of 0.5.3 or earlier answers 404.
 */
export async function storageCapabilities(client: Grafeno): Promise<string[]> {
  try {
    await client.storage();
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
export function tableBytes(table: TableUsage): number {
  return table.stored_bytes + table.metadata_bytes + table.fragmented_bytes;
}

/** The tables that hold something, largest first. */
export function largestTables(tables: TableUsage[]): TableUsage[] {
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
