import { useCallback, useEffect, useState } from "react";

import { describeError, formatTime } from "../api.ts";
import { useStudio } from "../context.ts";
import { Icon } from "../icons.tsx";
import { PolicyEditor } from "../components/IndexingPolicyPanel.tsx";
import {
  type Compaction,
  type StorageEncoding,
  type FulltextFormat,
  type IndexingPolicy,
  type LinkFormat,
  type Migration,
  type MigrationOptions,
  type PolicyForm,
  type StorageReport,
  compactionSummary,
  compressionText,
  formToPolicy,
  formatBytes,
  largestTables,
  policyToForm,
  tableBytes,
} from "../storage-api.ts";

/** Microseconds since the epoch, or a date as text, for people. */
function when(value: number | string | undefined | null): string {
  if (value === undefined || value === null) return "—";
  return typeof value === "number" ? formatTime(value) : value;
}

const STATE_CLASS: Record<string, string> = { completed: "ok", failed: "danger", rollback_required: "danger", paused: "warning", in_progress: "warning" };

function StateBadge({ state }: { state: string }) {
  return <span className={`badge ${STATE_CLASS[state] ?? ""}`}>{state.replaceAll("_", " ")}</span>;
}

/** What the database takes on disk, compaction, and storage migrations (owners). */
export function StorageView() {
  const { client, namespaces, confirm, toast, changed } = useStudio();
  const [report, setReport] = useState<StorageReport | null>(null);
  const [migrations, setMigrations] = useState<Migration[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [compacted, setCompacted] = useState<Compaction | null>(null);
  const [maximum, setMaximum] = useState(false);
  const [withNamespaces, setWithNamespaces] = useState(false);

  const load = useCallback(async () => {
    try {
      const [shown, recorded] = await Promise.all([client.storage({ namespaces: withNamespaces }), client.storageMigrations()]);
      setReport(shown);
      setMigrations([...recorded].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at), undefined, { numeric: true })));
      setError(null);
    } catch (problem) {
      setError(describeError(problem));
    }
  }, [client, withNamespaces]);

  useEffect(() => {
    void load();
  }, [load]);

  const compact = async () => {
    const ok = await confirm({
      title: "Compact the database now?",
      message: maximum
        ? "Gives back the free pages and packs partly filled ones. Requests that come during a pass wait for it."
        : "Gives back the free pages to the system. Requests that come during a pass wait for it.",
      confirm: "Compact",
    });
    if (!ok) return;
    setBusy("compact");
    try {
      const result = await client.compactStorage({ maximum });
      setCompacted(result);
      toast(`Compacted: ${compactionSummary(result)}.`, "ok");
      await load();
    } catch (problem) {
      toast(describeError(problem), "error");
    } finally {
      setBusy(null);
    }
  };

  const tables = report ? largestTables(report.tables) : [];
  const largest = tables[0] ? tableBytes(tables[0]) : 1;
  const last = report?.last_compaction;
  const fragmented = report?.fragmented_bytes ?? 0;

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Storage</h1>
        <div className="row">
          <label className="check small" title="Counts each namespace's records: reads them all">
            <input type="checkbox" checked={withNamespaces} onChange={(event) => setWithNamespaces(event.target.checked)} /> Per namespace
          </label>
          <button onClick={() => void load()}>
            <Icon name="history" /> Refresh
          </button>
        </div>
      </div>
      {error && <div className="error">{error}</div>}

      {report && (
        <>
          <div className="cards storage-cards">
            {[
              ["File", formatBytes(report.file_bytes), `layout ${report.layout} · pages of ${formatBytes(report.page_size)}`],
              ["Stored", formatBytes(report.stored_bytes), `${formatBytes(report.metadata_bytes)} of B-tree metadata`],
              ["Free", formatBytes(report.free_bytes), "free pages a compaction gives back"],
              ["Fragmented", formatBytes(fragmented), "space lost inside pages (packed by a maximum compaction)"],
              ["Compression", compressionText(report.compression), `${report.dictionaries.length} ${report.dictionaries.length === 1 ? "dictionary" : "dictionaries"}`],
            ].map(([label, value, hint]) => (
              <div className="panel card" key={label}>
                <div className="muted small">{label}</div>
                <div className="storage-figure">{value}</div>
                <div className="faint small">{hint}</div>
              </div>
            ))}
          </div>

          <div className="panel stack">
            <h2>Pending work</h2>
            {report.pending.length === 0 ? (
              <p className="muted small" style={{ margin: 0 }}>Nothing waits: no free space worth compacting, no migration left, every namespace has its dictionaries.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Kind</th><th>What</th><th>Space</th></tr></thead>
                  <tbody>
                    {report.pending.map((item, index) => (
                      <tr key={`${item.kind}-${index}`}>
                        <td><span className="badge warning">{item.kind}</span></td>
                        <td>{item.detail}</td>
                        <td className="mono">{item.bytes === undefined ? "—" : formatBytes(item.bytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="panel stack">
            <h2>Compaction</h2>
            <p className="muted small" style={{ margin: 0 }}>
              Gives the space that deletes freed back to the system while the server keeps working. Each pass holds the database for a moment: requests that come meanwhile wait for it instead of failing.
            </p>
            <div className="row">
              <button className="primary" disabled={busy !== null} onClick={() => void compact()}>
                {busy === "compact" ? "Compacting…" : "Compact now"}
              </button>
              <label className="check small" title="Also packs partly filled pages: the space lost inside pages comes back too, and takes longer">
                <input type="checkbox" checked={maximum} onChange={(event) => setMaximum(event.target.checked)} /> Maximum (pack pages too)
              </label>
            </div>
            {compacted && <CompactionFacts title="Just now" result={compacted} />}
            {last && !compacted && <CompactionFacts title={`Last, ended ${when(last[0])}`} result={last[1]} />}
            {!last && !compacted && <div className="muted small">No compaction since the server started.</div>}
          </div>

          <div className="panel stack">
            <h2>Tables, largest first</h2>
            <div className="table-wrap">
              <table className="storage-tables">
                <thead>
                  <tr><th>Table</th><th>Entries</th><th>Stored</th><th>Metadata</th><th>Fragmented</th><th>Pages</th><th /></tr>
                </thead>
                <tbody>
                  {tables.map((table) => (
                    <tr key={table.name}>
                      <td className="mono">{table.name}</td>
                      <td className="mono">{table.entries.toLocaleString()}</td>
                      <td className="mono">{formatBytes(table.stored_bytes)}</td>
                      <td className="mono">{formatBytes(table.metadata_bytes)}</td>
                      <td className="mono">{formatBytes(table.fragmented_bytes)}</td>
                      <td className="mono" title={`height ${table.tree_height}`}>{(table.leaf_pages + table.branch_pages).toLocaleString()}</td>
                      <td><span className="meter"><span style={{ width: `${(tableBytes(table) / largest) * 100}%` }} /></span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {report.namespaces && (
            <div className="panel stack">
              <h2>Namespaces</h2>
              <NamespaceUsageTable rows={report.namespaces} />
            </div>
          )}

          <div className="panel stack">
            <h2>Compression dictionaries</h2>
            <p className="muted small" style={{ margin: 0 }}>
              Trained per namespace and kind of value; the server trains the ones namespaces with 1,000 values or more lack, in the background.
            </p>
            {report.dictionaries.length === 0 ? (
              <div className="muted small">No dictionaries yet.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Namespace</th><th>Kind</th><th>Size</th><th>Samples</th><th>Trained</th></tr></thead>
                  <tbody>
                    {report.dictionaries.map((dictionary) => (
                      <tr key={String(dictionary.id)}>
                        <td>{dictionary.namespace || <span className="muted">the file's logs</span>}</td>
                        <td className="mono">{dictionary.kind}</td>
                        <td className="mono">{formatBytes(dictionary.bytes)}</td>
                        <td className="mono">{dictionary.samples.toLocaleString()}</td>
                        <td className="muted small">{when(dictionary.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      <MigrationsPanel
        migrations={migrations}
        namespaces={namespaces.map((info) => info.name)}
        onDone={async () => {
          await load();
          changed();
        }}
      />
    </div>
  );
}

function CompactionFacts({ title, result }: { title: string; result: Compaction }) {
  return (
    <div className="small stack tight">
      <div className={result.stopped ? "error" : "ok"}>
        {title}: {compactionSummary(result)}
        {result.stopped ? ` · stopped: ${result.stopped}` : result.finished ? " · nothing left to move" : ""}
      </div>
      <dl className="facts small">
        <dt>before</dt><dd>{formatBytes(result.before)}</dd>
        <dt>after</dt><dd>{formatBytes(result.after)}</dd>
        <dt>passes</dt><dd>{result.passes}</dd>
        <dt>longest pass</dt><dd>{result.longest_pass_ms} ms (what a request waited at most)</dd>
        <dt>took</dt><dd>{result.millis} ms</dd>
      </dl>
    </div>
  );
}

function NamespaceUsageTable({ rows: given }: { rows: object[] }) {
  const rows = given as Record<string, unknown>[];
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const value = (key: string, item: unknown) => {
    if (typeof item === "number") return key.endsWith("bytes") ? formatBytes(item) : item.toLocaleString();
    return item === null || item === undefined ? "—" : typeof item === "object" ? JSON.stringify(item) : String(item);
  };
  return (
    <div className="table-wrap">
      <table>
        <thead><tr>{columns.map((column) => <th key={column}>{column.replaceAll("_", " ")}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>{columns.map((column) => <td key={column} className={typeof row[column] === "number" ? "mono" : ""}>{value(column, row[column])}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface MigrationForm {
  namespaces: string[];
  encoding: "" | StorageEncoding;
  retrain: boolean;
  reindex: boolean;
  verify: boolean;
  fulltext: "" | FulltextFormat;
  vectorLinks: "" | LinkFormat;
  batchSize: string;
  setIndexing: boolean;
  indexing: PolicyForm;
}

const NEW_FORM: MigrationForm = {
  namespaces: [],
  encoding: "",
  retrain: false,
  reindex: false,
  verify: true,
  fulltext: "",
  vectorLinks: "",
  batchSize: "",
  setIndexing: false,
  indexing: policyToForm({ mode: "automatic" }),
};

function migrationOptions(form: MigrationForm): { options: MigrationOptions } | { error: string } {
  const options: MigrationOptions = {};
  if (form.namespaces.length) options.namespaces = form.namespaces;
  if (form.encoding) options.encoding = form.encoding;
  if (form.retrain) options.retrain = true;
  if (form.reindex) options.reindex = true;
  if (form.verify) options.verify = true;
  if (form.fulltext) options.fulltext = form.fulltext;
  if (form.vectorLinks) options.vector_links = form.vectorLinks;
  if (form.batchSize.trim()) {
    const size = Number(form.batchSize);
    if (!Number.isInteger(size) || size < 1) return { error: "Records per batch must be a whole number from 1." };
    options.batch_size = size;
  }
  if (form.setIndexing) {
    const policy = formToPolicy(form.indexing);
    if ("error" in policy) return policy;
    options.indexing = policy.policy as IndexingPolicy;
  }
  return { options };
}

function optionsText(options: MigrationOptions): string {
  const parts: string[] = [];
  if (options.encoding) parts.push(`encoding ${options.encoding}${options.retrain ? " (retrain)" : ""}`);
  if (options.reindex) parts.push("reindex");
  if (options.verify) parts.push("verify");
  if (options.fulltext) parts.push(`full-text ${options.fulltext}`);
  if (options.vector_links) parts.push(`vector links ${options.vector_links}`);
  if (options.indexing) parts.push(`indexing ${options.indexing.mode ?? "default"}`);
  if (options.batch_size) parts.push(`batches of ${options.batch_size}`);
  parts.push(options.namespaces?.length ? options.namespaces.join(", ") : "every namespace");
  return parts.join(" · ");
}

function MigrationSteps({ migration }: { migration: Migration }) {
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Step</th><th>Namespace</th><th>Done</th><th>State</th><th>Result</th></tr></thead>
        <tbody>
          {migration.steps.length === 0 && <tr><td colSpan={5} className="muted">Nothing to do.</td></tr>}
          {migration.steps.map((step, index) => (
            <tr key={index}>
              <td className="mono">{step.kind}</td>
              <td>{step.namespace || <span className="muted">the file</span>}</td>
              <td className="mono">
                {step.done.toLocaleString()} / {step.estimate.toLocaleString()}{" "}
                <span className="meter"><span style={{ width: `${step.estimate ? Math.min(100, (step.done / step.estimate) * 100) : step.state === "completed" ? 100 : 0}%` }} /></span>
              </td>
              <td><StateBadge state={step.state} /></td>
              <td className="small">{step.error ? <span className="error-text">{step.error}</span> : step.result ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MigrationsPanel({ migrations, namespaces, onDone }: { migrations: Migration[]; namespaces: string[]; onDone: () => Promise<void> }) {
  const { client, confirm, toast } = useStudio();
  const [form, setForm] = useState<MigrationForm>(NEW_FORM);
  const [plan, setPlan] = useState<Migration | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const update = (change: Partial<MigrationForm>) => {
    setForm((current) => ({ ...current, ...change }));
    setPlan(null);
  };

  const send = async (dryRun: boolean, resume?: string) => {
    const built = resume ? { options: {} } : migrationOptions(form);
    if ("error" in built) {
      toast(built.error, "error");
      return;
    }
    if (!dryRun) {
      const ok = await confirm({
        title: resume ? `Resume migration ${resume}?` : "Run this migration?",
        message: "It runs to its end through the writer, in batches whose checkpoint is saved with them: if it stops, it can be resumed.",
        confirm: resume ? "Resume" : "Run",
      });
      if (!ok) return;
    }
    setBusy(resume ? `resume-${resume}` : dryRun ? "plan" : "run");
    try {
      const result = resume ? await client.resumeStorageMigration(resume) : dryRun ? await client.planStorageMigration(built.options) : await client.runStorageMigration(built.options);
      if (dryRun) setPlan(result);
      else {
        setPlan(null);
        setOpen(result.id);
        toast(`Migration ${result.id}: ${result.state.replaceAll("_", " ")}.`, result.state === "completed" ? "ok" : "error");
        await onDone();
      }
    } catch (problem) {
      toast(describeError(problem), "error");
    } finally {
      setBusy(null);
    }
  };

  const built = migrationOptions(form);

  const toggleNamespace = (name: string) =>
    update({ namespaces: form.namespaces.includes(name) ? form.namespaces.filter((item) => item !== name) : [...form.namespaces, name] });

  return (
    <div className="panel stack">
      <h2>Storage migrations</h2>
      <p className="muted small" style={{ margin: 0 }}>
        Rewrite records into another encoding, rebuild indexes, change the full-text or vector formats, give namespaces an indexing policy (building the indexes it wants for their data) and check that every record reads as before. Plan one first: nothing is written.
      </p>

      <div className="migration-form">
        <div className="field">
          Namespaces <span className="hint">none chosen: every one</span>
          <div className="chips">
            {namespaces.map((name) => (
              <button key={name} type="button" className={form.namespaces.includes(name) ? "chip active" : "chip"} onClick={() => toggleNamespace(name)}>
                {name}
              </button>
            ))}
          </div>
        </div>
        <div className="migration-options">
          <label className="field">
            Encoding
            <select value={form.encoding} onChange={(event) => update({ encoding: event.target.value as MigrationForm["encoding"] })}>
              <option value="">Keep</option>
              <option value="compressed">Compressed</option>
              <option value="envelope">Envelope (uncompressed)</option>
              <option value="json">JSON (readable by earlier releases)</option>
            </select>
          </label>
          <label className="field">
            Full-text indexes
            <select value={form.fulltext} onChange={(event) => update({ fulltext: event.target.value as MigrationForm["fulltext"] })}>
              <option value="">Keep</option>
              <option value="postings">Postings (smaller)</option>
              <option value="entries">Entries (earlier format)</option>
            </select>
          </label>
          <label className="field">
            Vector links
            <select value={form.vectorLinks} onChange={(event) => update({ vectorLinks: event.target.value as MigrationForm["vectorLinks"] })}>
              <option value="">Keep</option>
              <option value="numbers">Numbers (smaller)</option>
              <option value="ids">Ids (earlier format)</option>
            </select>
          </label>
          <label className="field">
            Records per batch
            <input type="number" min={1} value={form.batchSize} placeholder="10000" onChange={(event) => update({ batchSize: event.target.value })} />
          </label>
        </div>
        <div className="row">
          <label className="check small" title="Rebuild every index (with a new full-text format, the existing ones are rebuilt in it)">
            <input type="checkbox" checked={form.reindex} onChange={(event) => update({ reindex: event.target.checked })} /> Reindex
          </label>
          <label className="check small" title="Check each namespace at the end, and that every record reads as before">
            <input type="checkbox" checked={form.verify} onChange={(event) => update({ verify: event.target.checked })} /> Verify
          </label>
          <label className="check small" title="With compressed encoding: train new dictionaries even where there are some">
            <input type="checkbox" checked={form.retrain} disabled={form.encoding !== "compressed"} onChange={(event) => update({ retrain: event.target.checked })} /> Retrain dictionaries
          </label>
          <label className="check small" title="Give each namespace this indexing policy, and create the indexes it wants for the data already there">
            <input type="checkbox" checked={form.setIndexing} onChange={(event) => update({ setIndexing: event.target.checked })} /> Set an indexing policy
          </label>
        </div>
        {form.setIndexing && <PolicyEditor form={form.indexing} onChange={(indexing) => update({ indexing })} />}
        <div className="row">
          <button disabled={busy !== null} onClick={() => void send(true)}>
            {busy === "plan" ? "Planning…" : "Plan (dry run)"}
          </button>
          <button className="primary" disabled={busy !== null} onClick={() => void send(false)}>
            {busy === "run" ? "Running…" : "Run"}
          </button>
          <span className={"error" in built ? "error-text small" : "muted small"}>{"error" in built ? built.error : optionsText(built.options)}</span>
        </div>
      </div>

      {plan && (
        <div className="stack tight">
          <h3>Plan</h3>
          <MigrationSteps migration={plan} />
        </div>
      )}

      <h3>Recorded</h3>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Migration</th><th>Options</th><th>State</th><th>Steps</th><th>Updated</th><th /></tr></thead>
          <tbody>
            {migrations.length === 0 && <tr><td colSpan={6} className="muted">No migrations recorded in this file.</td></tr>}
            {migrations.map((migration) => {
              const resumable = migration.state === "paused" || migration.state === "in_progress" || migration.state === "failed";
              return [
                <tr key={migration.id} className="clickable" onClick={() => setOpen(open === migration.id ? null : migration.id)}>
                  <td className="mono">{migration.id}</td>
                  <td className="small">{optionsText(migration.options)}</td>
                  <td><StateBadge state={migration.state} /></td>
                  <td className="mono">{migration.steps.filter((step) => step.state === "completed").length} / {migration.steps.length}</td>
                  <td className="muted small">{when(migration.updated_at)}</td>
                  <td>
                    {resumable && (
                      <button disabled={busy !== null} onClick={(event) => { event.stopPropagation(); void send(false, migration.id); }}>
                        {busy === `resume-${migration.id}` ? "Resuming…" : "Resume"}
                      </button>
                    )}
                  </td>
                </tr>,
                open === migration.id && (
                  <tr key={`${migration.id}-steps`}>
                    <td colSpan={6}><MigrationSteps migration={migration} /></td>
                  </tr>
                ),
              ];
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
