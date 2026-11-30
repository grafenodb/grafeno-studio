import { useCallback, useEffect, useMemo, useRef, useState } from "react";


import { type AlgorithmInfo, type QueryResult, type Transaction, describeError, go, labelColor } from "../api.ts";
import { ACTIVE_SCRIPT, clientStorage, migrateLegacyScripts, orderStoredScripts, requestPersistentBrowserStorage, resolveOwner, type StoredScript } from "../client-storage.ts";
import { Chart, canChart } from "../components/Chart.tsx";
import { type CodeEditorHandle, CodeEditor } from "../components/CodeEditor.tsx";
import { JsonTree } from "../components/JsonTree.tsx";
import { MiniGraph, hasGraph } from "../components/MiniGraph.tsx";
import { ResultTable } from "../components/ResultTable.tsx";
import { TraceViewer } from "../components/TraceViewer.tsx";
import { useStudio } from "../context.ts";
import { saveText } from "../desktop.ts";
import { PSEUDO_PROPERTIES, type Statement, errorPosition, splitStatements, statementAt } from "../gq.ts";
import { Icon } from "../icons.tsx";
import { exportScriptLibrary, importScriptLibrary, type ScriptLibrary } from "../script-library.ts";

type Script = StoredScript;
type Library = ScriptLibrary;

interface Run {
  statement: Statement;
  status: "ok" | "error";
  result?: QueryResult;
  error?: string;
  /** Where the error is in the script (1-based). */
  at?: { line: number; column: number };
  ms: number;
  message?: string;
}

function canRecordTrace(source: string) {
  return /^(?:MATCH\b|OPTIONAL\s+MATCH\b|CREATE\s*\(|MERGE\b|UNWIND\b|CALL\b|RETURN\b|WITH\b)/i.test(source);
}

interface ScriptOutput {
  runs: Run[];
  tab: "messages" | number;
  mode: "table" | "json" | "graph" | "chart" | "profile" | "trace";
  namespace?: string;
}

const EMPTY_OUTPUT: ScriptOutput = { runs: [], tab: "messages", mode: "table" };

const LAYOUT_KEY = "grafeno.studio.scripts.split";
const SCRIPT_ORDER = "scripts.order";
const LEGACY_WELCOME = `// Grafeno script: GQ statements, each ending with ;
// Ctrl+Enter runs the statement under the cursor (or the selection),
// F5 or Ctrl+Shift+Enter runs the whole script. Each statement is its own transaction.

CREATE (ana:Person {name: 'Ana', @text: 'Ana writes Rust and likes tea'})
  -[:works_at {@valid_from: '2024-01-01'}]->(acme:Company {name: 'Acme'})
RETURN ana, acme;

MATCH (p:Person)-[w:works_at]->(c:Company)
RETURN p.name AS person, c.name AS company, w.@valid_from AS since;

MATCH (n)
RETURN labels(n) AS labels, count(*) AS nodes
ORDER BY nodes DESC;
`;

const SNIPPETS: { name: string; text: string }[] = [
  { name: "All nodes", text: "MATCH (n)\nRETURN n\nLIMIT 100;" },
  { name: "Nodes per label", text: "MATCH (n)\nRETURN labels(n) AS labels, count(*) AS nodes\nORDER BY nodes DESC;" },
  { name: "All facts", text: "MATCH (a)-[r]->(b)\nRETURN a, type(r) AS fact, b, r.@valid_from, r.@valid_to\nLIMIT 100;" },
  { name: "As of a date", text: "MATCH (a)-[r]->(b)\nVALID AT '2024-06-01'\nRETURN a, type(r), b;" },
  { name: "Two hops", text: "MATCH (a {name: 'Ana'})-[*1..2]-(b)\nRETURN DISTINCT b;" },
  { name: "Create a node", text: "CREATE (n:Note {title: 'Hello', @text: 'Searchable text'})\nRETURN n;" },
  { name: "Connect two nodes", text: "MATCH (a {name: 'Ana'}), (b {name: 'Acme'})\nCREATE (a)-[:knows {@valid_from: '2024-01-01'}]->(b);" },
  { name: "Change properties", text: "MATCH (n {name: 'Ana'})\nSET n.city = 'Lima', n.@importance = 0.9\nRETURN n;" },
  { name: "Important memories", text: "MATCH (n)\nWHERE n.@importance >= 0.7\nRETURN n, n.@importance AS importance, n.@accesses AS accesses\nORDER BY importance DESC;" },
  { name: "Delete", text: "MATCH (n:Note {title: 'Hello'})\nDETACH DELETE n;" },
  { name: "Optional match", text: "MATCH (p:Person)\nOPTIONAL MATCH (p)-[:works_at]->(c)\nRETURN p.name, c.name;" },
  { name: "Group and filter (WITH)", text: "MATCH (p:Person)-[:works_at]->(c)\nWITH c, count(p) AS people\nWHERE people > 1\nRETURN c.name, people\nORDER BY people DESC;" },
  { name: "Create if missing (MERGE)", text: "MERGE (t:Tag {name: 'rust'})\nON CREATE SET t.created = true\nON MATCH SET t.seen = true\nRETURN t;" },
  { name: "Rows from a list (UNWIND)", text: "UNWIND ['rust', 'graphs'] AS name\nMERGE (:Tag {name: name});" },
  { name: "Classify (CASE)", text: "MATCH (p:Person)\nRETURN p.name,\n  CASE WHEN p.age < 30 THEN 'young' ELSE 'experienced' END AS band;" },
  { name: "Labels (CALL)", text: "CALL db.labels() YIELD label, count\nRETURN label, count ORDER BY count DESC;" },
  { name: "Full-text search (CALL)", text: "CALL db.search('rust', 10) YIELD node, score\nRETURN node, score;" },
  { name: "Search a full-text index", text: "CALL db.searchIndex('notes', '\"graph memory\" +agent -draft', {limit: 10, fragments: true})\nYIELD node, score, fragments\nRETURN node, score, fragments;" },
  { name: "Similar nodes", text: "MATCH (n:Doc {title: 'Graphs'})\nCALL db.similar(n, {index: 'docs', limit: 5}) YIELD node, score\nRETURN node, score;" },
  { name: "Statistics", text: "MATCH (p:Person)\nRETURN count(p), avg(p.age), stdev(p.age), median(p.age),\n  percentileCont(p.age, 0.9) AS p90, min(p.age), max(p.age);" },
  { name: "Group by month", text: "MATCH (n:Note)\nWITH date.truncate('month', n.@created_at) AS month, count(*) AS notes\nRETURN date(month) AS month, notes ORDER BY month;" },
  { name: "How long facts held", text: "MATCH (p)-[r:works_at]->(c)\nRETURN p.name, c.name,\n  duration.between(r.@valid_from, coalesce(r.@valid_to, datetime())) AS held;" },
  { name: "Valid at each month", text: "CALL temporal.series('2024-01-01', '2024-12-01', 'P1M') YIELD at\nOPTIONAL MATCH (p)-[r:works_at]->(c) VALID AT at\nRETURN date(at) AS month, count(r) AS facts ORDER BY month;" },
  { name: "Create an index", text: "CREATE INDEX FOR (p:Person) ON (p.age);\n\nSHOW INDEXES;" },
  { name: "Composite index", text: "CREATE INDEX person_name FOR (p:Person) ON (p.last, p.first);" },
  { name: "Full-text index", text: "CREATE FULLTEXT INDEX notes FOR (n:Note) ON EACH [n.title, n.body]\nOPTIONS {analyzer: 'english', weights: {title: 3}};" },
  { name: "Vector index", text: "CREATE VECTOR INDEX docs FOR (d:Doc) ON (d.embedding)\nOPTIONS {dimension: 768, similarity: 'cosine', m: 16, ef_search: 64};" },
  { name: "Vector index on the embeddings", text: "CREATE VECTOR INDEX docs FOR (d:Doc) ON (d.@embedding)\nOPTIONS {dimension: 768, ef_search: 64};" },
  { name: "Indexing policy", text: "ALTER NAMESPACE docs SET INDEXING {mode: 'hybrid', exclude: ['raw'],\n  labels: {Doc: {properties: {title: ['exact', 'fulltext']}}}};\n\nSHOW INDEXES;" },
  { name: "Write in batches", text: "UNWIND range(1, 100000) AS i\nCALL { WITH i CREATE (:Reading {i: i}) } IN TRANSACTIONS OF 10000 ROWS;" },
  { name: "Switch an alias", text: "CREATE ALIAS people FOR NAMESPACE people_v1;\nALTER ALIAS people SET NAMESPACE people_v2;" },
  { name: "Unique constraint", text: "CREATE CONSTRAINT FOR (p:Person) REQUIRE p.email IS UNIQUE;" },
  { name: "Required property", text: "CREATE CONSTRAINT person_name FOR (p:Person) REQUIRE p.name IS NOT NULL;" },
  { name: "Explicit transaction", text: "BEGIN;\nCREATE (:Note {title: 'Atomic change'});\nCREATE (:Tag {name: 'transaction'});\nCOMMIT;" },
  { name: "Server settings", text: "SHOW SETTINGS;" },
  { name: "Maintenance window", text: "ALTER SERVER SET maintenance.window = '01:00-03:00';\n\n-- Back to the default (every night, 03:00-05:00 UTC)\n-- ALTER SERVER RESET maintenance;" },
  { name: "Fuzzy index", text: "CREATE FUZZY INDEX FOR (p:Person) ON (p.name);\n\nCALL db.searchFuzzy('Person', 'name', 'maria garsia', 10, 'jaro_winkler')\nYIELD node, score\nRETURN node, score;" },
  { name: "Match rule (probabilistic)", text: "CREATE OR REPLACE MATCH RULE FOR :Person {\n  strong_keys: ['national_id'],\n  model: 'fellegi_sunter', same: 0.95, review: 0.5,\n  blocking: [\n    ['phonetic_es(first_word(surname))', 'year(born_on)'],\n    ['born_on'],\n    ['first_word(surname)', 'first_word(name)'],\n    ['initials(name)', 'initials(surname)', 'year(born_on)']\n  ],\n  fields: [\n    {key: 'surname', measure: 'jaro_winkler', frequency: true},\n    {key: 'name', measure: 'jaro_winkler', weight: 1.5},\n    {key: 'name', measure: 'phonetic_es', weight: 0.5, bias: -0.5},\n    {key: 'born_on', measure: 'date', days: 365, frequency: true},\n    {key: 'sex', measure: 'exact'}\n  ]};\n\nSHOW MATCH RULES;" },
  { name: "Train a match rule", text: "TRAIN MATCH RULE FOR :Person {sample: 300, random_pairs: 50000};" },
  { name: "Find the same person", text: "CALL db.match('Person',\n  {surname: 'Garsia Lopes', name: 'Maria Jose', born_on: '1985-12-03', sex: 'F'}, 10)\nYIELD node, score, decision, fields, bits\nRETURN node, score, decision, bits,\n  [f IN fields | f.key + ' ' + f.level + ' ' + toString(round(f.bits, 1))] AS why;" },
  { name: "Similar text", text: "RETURN text.jaroWinkler('martha', 'marhta') AS jaro_winkler,\n  text.levenshtein('kitten', 'sitting') AS edits,\n  text.phonetic('Vásquez') = text.phonetic('Basques') AS sounds_alike;" },
  { name: "Query plan (EXPLAIN)", text: "EXPLAIN MATCH (p:Person)-[:works_at]->(c)\nRETURN p.name, c.name;" },
  { name: "Cost per step (PROFILE)", text: "PROFILE MATCH (p:Person)-[:works_at]->(c)\nRETURN c.name, count(p);" },
];

function newId(): string {
  return Math.random().toString(36).slice(2, 10);
}

function createScript(owner: string, name: string, text: string, namespace: string | null): Script {
  const now = Date.now();
  return { owner, id: newId(), name, text, namespace, createdAt: now, updatedAt: now, lastOpenedAt: now };
}

function nextScriptName(scripts: Script[]): string {
  const highest = scripts.reduce((value, script) => {
    const match = /^Script (\d+)$/.exec(script.name);
    return match ? Math.max(value, Number(match[1])) : value;
  }, 0);
  return `Script ${highest + 1}`;
}

function changes(stats: QueryResult["stats"]): string {
  return Object.entries(stats)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => `${count} ${key.replaceAll("_", " ")}`)
    .join(", ");
}

function lineOf(text: string, offset: number): number {
  return text.slice(0, offset).split("\n").length;
}

function csvCell(value: unknown): string {
  let text: string;
  if (value === null || value === undefined) text = "";
  else if (typeof value === "object" && "id" in (value as object)) text = String((value as { id: string }).id);
  else if (typeof value === "object") text = JSON.stringify(value);
  else text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Saves text as a file: a save dialog in the desktop app, a download in a browser. */
function download(name: string, text: string, type: string): void {
  void saveText(name, text, type);
}

function elapsedTime(ms: number): string {
  const tenths = Math.floor(ms / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = Math.floor(tenths / 10) % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${tenths % 10}`;
}

export function ScriptsView() {
  const { client, connection, namespace, setNamespace, schema, revision, supports, changed, confirm, toast } = useStudio();
  const [library, setLibrary] = useState<Library>(() => {
    const script = createScript("", "Script 1", "", null);
    return { scripts: [script], active: script.id };
  });
  const [owner, setOwner] = useState<string | null>(null);
  const [libraryReady, setLibraryReady] = useState(false);
  const [saveState, setSaveState] = useState<"loading" | "saving" | "saved" | "error">("loading");
  const [outputs, setOutputs] = useState<Record<string, ScriptOutput>>({});
  const [running, setRunning] = useState(false);
  const [runProgress, setRunProgress] = useState<{ startedAt: number; current: number; total: number; script: string } | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [stopOnError, setStopOnError] = useState(true);
  const [recordTrace, setRecordTrace] = useState(false);
  const [algorithms, setAlgorithms] = useState<AlgorithmInfo[]>([]);
  const [properties, setProperties] = useState<string[]>([]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [split, setSplit] = useState(() => Number(localStorage.getItem(LAYOUT_KEY)) || 52);
  const [showSchema, setShowSchema] = useState(true);
  const editor = useRef<CodeEditorHandle>(null);
  const stop = useRef(false);
  const workspace = useRef<HTMLDivElement>(null);
  const scriptTabs = useRef<HTMLDivElement>(null);

  const active = library.scripts.find((script) => script.id === library.active) ?? library.scripts[0];
  const output = outputs[active.id] ?? EMPTY_OUTPUT;
  const { runs, tab, mode } = output;
  const patchOutput = useCallback((id: string, patch: Partial<ScriptOutput>) => {
    setOutputs((current) => ({ ...current, [id]: { ...(current[id] ?? EMPTY_OUTPUT), ...patch } }));
  }, []);
  const setTab = (next: ScriptOutput["tab"]) => patchOutput(active.id, { tab: next });
  const setMode = (next: ScriptOutput["mode"]) => patchOutput(active.id, { mode: next });

  useEffect(() => {
    if (!runProgress) return;
    const timer = window.setInterval(() => setElapsedMs(performance.now() - runProgress.startedAt), 100);
    return () => window.clearInterval(timer);
  }, [runProgress?.startedAt]);

  useEffect(() => {
    window.requestAnimationFrame(() => {
      scriptTabs.current?.querySelector<HTMLElement>(`[data-script-id="${active.id}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }, [active.id]);

  useEffect(() => {
    let alive = true;
    setLibraryReady(false);
    setSaveState("loading");
    void resolveOwner(client, connection)
      .then(async (resolved) => {
        await migrateLegacyScripts(resolved);
        if (!alive) return;
        let scripts = await clientStorage.scripts(resolved);
        if (!alive) return;
        scripts = scripts.map((script) =>
          script.name === "Welcome" && script.text === LEGACY_WELCOME
            ? { ...script, name: "Script 1", text: "", updatedAt: Date.now() }
            : script,
        );
        let activeId = await clientStorage.setting(resolved, ACTIVE_SCRIPT);
        scripts = orderStoredScripts(scripts, await clientStorage.setting(resolved, SCRIPT_ORDER));
        if (!alive) return;
        if (scripts.length === 0) {
          // A stable first id also makes React development remounts idempotent:
          // two overlapping initial loads cannot leave two blank Script 1 records.
          const script = { ...createScript(resolved, "Script 1", "", null), id: "script-1" };
          scripts = [script];
          activeId = script.id;
          await clientStorage.putScript(script);
          await clientStorage.putSetting(resolved, ACTIVE_SCRIPT, script.id);
        }
        if (!scripts.some((script) => script.id === activeId)) activeId = scripts[0].id;
        if (!alive) return;
        setOwner(resolved);
        setLibrary({ scripts, active: activeId! });
        setLibraryReady(true);
        setSaveState("saved");
        void requestPersistentBrowserStorage();
      })
      .catch((problem) => {
        if (!alive) return;
        const fallbackOwner = `${connection.url}|${connection.user ?? "anonymous"}`;
        setOwner(fallbackOwner);
        setLibrary((current) => ({
          ...current,
          scripts: current.scripts.map((script) => ({ ...script, owner: fallbackOwner })),
        }));
        setLibraryReady(true);
        setSaveState("error");
        toast(`Local scripts are unavailable: ${describeError(problem)}`, "error");
      });
    return () => {
      alive = false;
    };
  }, [client, connection, toast]);

  useEffect(() => {
    if (!libraryReady || !owner) return;
    setSaveState("saving");
    const timer = window.setTimeout(() => {
      void Promise.all([
        ...library.scripts.map((script) => clientStorage.putScript(script)),
        clientStorage.putSetting(owner, ACTIVE_SCRIPT, library.active),
        clientStorage.putSetting(owner, SCRIPT_ORDER, JSON.stringify(library.scripts.map((script) => script.id))),
      ])
        .then(() => setSaveState("saved"))
        .catch(() => setSaveState("error"));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [library, libraryReady, owner]);

  const update = (patch: Partial<Script>, id = active.id) =>
    setLibrary((current) => ({
      ...current,
      scripts: current.scripts.map((script) => (script.id === id ? { ...script, ...patch, updatedAt: Date.now() } : script)),
    }));

  const addScript = (name: string, text: string) => {
    if (!owner) return;
    const script = createScript(owner, name, text, namespace);
    setLibrary((current) => ({ scripts: [...current.scripts, script], active: script.id }));
  };

  const closeScript = async (script: Script) => {
    if (script.text.trim() && !(await confirm({ title: `Delete the script “${script.name}”?`, message: "Its text is lost unless you saved it to a file.", confirm: "Delete", danger: true }))) {
      return;
    }
    setLibrary((current) => {
      const scripts = current.scripts.filter((item) => item.id !== script.id);
      if (scripts.length === 0 && owner) scripts.push(createScript(owner, "Script 1", "", namespace));
      const active = current.active === script.id ? scripts[Math.max(0, current.scripts.indexOf(script) - 1)]?.id ?? scripts[0].id : current.active;
      return { scripts, active };
    });
    setOutputs((current) => {
      const next = { ...current };
      delete next[script.id];
      return next;
    });
    if (owner) {
      try {
        await clientStorage.deleteScript(owner, script.id);
      } catch (problem) {
        toast(`The script closed but its local record could not be removed: ${describeError(problem)}`, "error");
      }
    }
  };

  useEffect(() => {
    let alive = true;
    void client.algorithms().then((items) => alive && setAlgorithms(items)).catch(() => alive && setAlgorithms([]));
    return () => { alive = false; };
  }, [client]);

  useEffect(() => {
    let alive = true;
    const graph = client.namespace(namespace);
    void Promise.allSettled([
      graph.query("MATCH (n) RETURN keys(n) AS properties LIMIT 200"),
      graph.query("MATCH ()-[r]->() RETURN keys(r) AS properties LIMIT 200"),
    ]).then((results) => {
      if (!alive) return;
      const found = new Set<string>();
      for (const result of results) {
        if (result.status !== "fulfilled") continue;
        for (const row of result.value.rows) {
          for (const value of row) {
            if (Array.isArray(value)) value.forEach((key) => typeof key === "string" && found.add(key));
          }
        }
      }
      setProperties([...found].sort((left, right) => left.localeCompare(right)));
    });
    return () => { alive = false; };
  }, [client, namespace, revision]);

  const labels = useMemo(
    () => ({ labels: Object.keys(schema.labels), edgeLabels: Object.keys(schema.edgeLabels), properties, algorithms }),
    [schema, properties, algorithms],
  );

  const execute = useCallback(
    async (all: boolean) => {
      if (running) return;
      const scriptId = active.id;
      const selectedTab = tab;
      const script = active.text;
      const selection = editor.current?.selection();
      let statements: Statement[];
      if (selection) {
        statements = splitStatements(selection.text).map((statement) => {
          const from = statement.from + selection.from;
          return { ...statement, from, to: statement.to + selection.from, line: lineOf(script, from) };
        });
      } else if (all) {
        statements = splitStatements(script);
      } else {
        const statement = statementAt(script, editor.current?.cursor() ?? 0);
        statements = statement ? [statement] : [];
      }
      if (statements.length === 0) {
        toast("Nothing to run: write a statement first.", "info");
        return;
      }
      setElapsedMs(0);
      setRunProgress({ startedAt: performance.now(), current: 1, total: statements.length, script: active.name });
      setRunning(true);
      stop.current = false;
      const graph = client.namespace(namespace);
      const done: Run[] = [];
      let wrote = false;
      let transaction: Transaction | null = null;
      patchOutput(scriptId, { runs: [], namespace });
      for (const [index, statement] of statements.entries()) {
        if (stop.current) break;
        setRunProgress((progress) => progress ? { ...progress, current: index + 1 } : null);
        editor.current?.mark({ running: [statement.from, statement.to] });
        const started = performance.now();
        try {
          const source = statement.text.replace(/;\s*$/, "").trim();
          const command = source.toUpperCase().replace(/\s+/g, " ");
          if (command === "BEGIN" || command === "BEGIN READ ONLY") {
            if (transaction) throw new Error("A transaction is already open in this run.");
            transaction = await graph.begin({ readOnly: command.endsWith("READ ONLY") });
            done.push({ statement, status: "ok", message: command.endsWith("READ ONLY") ? "Read-only transaction started" : "Transaction started", ms: performance.now() - started });
            patchOutput(scriptId, { runs: [...done] });
            continue;
          }
          if (command === "COMMIT" || command === "ROLLBACK") {
            if (!transaction) throw new Error(`${command} needs an open transaction in this run.`);
            if (command === "COMMIT") await transaction.commit();
            else await transaction.rollback();
            transaction = null;
            done.push({ statement, status: "ok", message: command === "COMMIT" ? "Transaction committed" : "Transaction rolled back", ms: performance.now() - started });
            patchOutput(scriptId, { runs: [...done] });
            continue;
          }
          const alreadyTraced = /^TRACE\b/i.test(source);
          const traceRequested = recordTrace && !alreadyTraced && canRecordTrace(source);
          const result = transaction
            ? await transaction.query(traceRequested ? `TRACE ${source}` : source)
            : traceRequested
              ? await graph.query(source, {}, { trace: true })
              : await graph.query(source);
          done.push({ statement, status: "ok", result, ms: performance.now() - started });
          if (changes(result.stats)) wrote = true;
        } catch (problem) {
          const error = describeError(problem);
          const position = errorPosition(error);
          let at: Run["at"];
          if (position) {
            const lineStart = script.lastIndexOf("\n", statement.from - 1) + 1;
            at = {
              line: statement.line + position.line - 1,
              column: position.line === 1 ? statement.from - lineStart + position.column : position.column,
            };
          }
          done.push({ statement, status: "error", error, at, ms: performance.now() - started });
          patchOutput(scriptId, { runs: [...done] });
          if (stopOnError) break;
        }
        patchOutput(scriptId, { runs: [...done] });
      }
      if (transaction) {
        await transaction.rollback().catch(() => undefined);
        const statement = done.at(-1)?.statement ?? statements[0];
        done.push({ statement, status: "error", error: "Open transaction rolled back because the run ended without COMMIT.", ms: 0 });
        patchOutput(scriptId, { runs: [...done] });
      }
      const failed = done.find((run) => run.status === "error");
      editor.current?.mark(failed ? { error: failed.at?.line ?? failed.statement.line } : null);
      if (failed?.at) editor.current?.goto(failed.at.line, failed.at.column);
      // Show the last result that has rows, unless something failed.
      const lastTable = [...done.keys()].reverse().find((index) => (done[index].result?.columns.length ?? 0) > 0);
      if (selectedTab !== "messages") patchOutput(scriptId, { tab: failed || lastTable === undefined ? "messages" : lastTable });
      if (wrote) changed();
      setRunning(false);
      setRunProgress(null);
    },
    [running, active.id, active.name, active.text, tab, client, namespace, stopOnError, recordTrace, changed, toast, patchOutput],
  );

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("grafeno:query-state", { detail: { running } }));
    return () => {
      window.dispatchEvent(new CustomEvent("grafeno:query-state", { detail: { running: false } }));
    };
  }, [running]);

  useEffect(() => {
    const run = () => void execute(false);
    const runAll = () => void execute(true);
    const stopRun = () => { stop.current = true; };
    const create = () => addScript(nextScriptName(library.scripts), "");
    const resetLayout = () => {
      setSplit(52);
      setShowSchema(true);
      try {
        localStorage.setItem(LAYOUT_KEY, "52");
      } catch {
        // Layout persistence is optional.
      }
    };
    window.addEventListener("grafeno:query-run", run);
    window.addEventListener("grafeno:query-run-all", runAll);
    window.addEventListener("grafeno:query-stop", stopRun);
    window.addEventListener("grafeno:query-new", create);
    window.addEventListener("grafeno:layout-reset", resetLayout);
    return () => {
      window.removeEventListener("grafeno:query-run", run);
      window.removeEventListener("grafeno:query-run-all", runAll);
      window.removeEventListener("grafeno:query-stop", stopRun);
      window.removeEventListener("grafeno:query-new", create);
      window.removeEventListener("grafeno:layout-reset", resetLayout);
    };
  }, [execute, library.scripts.length, owner, namespace]);

  const startDrag = (event: React.PointerEvent) => {
    event.preventDefault();
    const box = workspace.current?.getBoundingClientRect();
    if (!box) return;
    const startY = event.clientY;
    const startSplit = split;
    const move = (e: PointerEvent) => {
      const percent = Math.min(85, Math.max(15, startSplit + ((e.clientY - startY) / box.height) * 100));
      setSplit(percent);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setSplit((value) => {
        try {
          localStorage.setItem(LAYOUT_KEY, String(Math.round(value)));
        } catch {
          // Only a convenience.
        }
        return value;
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const tables = runs.map((run, index) => ({ run, index })).filter(({ run }) => (run.result?.columns.length ?? 0) > 0 || Boolean(run.result?.trace));
  const current = typeof tab === "number" ? runs[tab]?.result : undefined;
  const total = runs.reduce((sum, run) => sum + run.ms, 0);
  const openNode = useCallback((id: string) => {
    if (output.namespace && output.namespace !== namespace) setNamespace(output.namespace);
    go("explorer", id);
  }, [namespace, output.namespace, setNamespace]);

  const importLibrary = async (file: File) => {
    if (!owner) return;
    try {
      const imported = importScriptLibrary(await file.text(), owner, library.scripts.map((script) => script.id), newId);
      setLibrary((current) => ({ scripts: [...current.scripts, ...imported.scripts], active: imported.active }));
      toast(`Imported ${imported.scripts.length} script${imported.scripts.length === 1 ? "" : "s"}.`, "ok");
    } catch (problem) {
      toast(describeError(problem), "error");
    }
  };

  const exportLibrary = () => {
    const day = new Date().toISOString().slice(0, 10);
    download(`grafeno-scripts-${day}.json`, exportScriptLibrary(library), "application/json");
  };

  if (!libraryReady) {
    return (
      <div className="scripts">
        <div className="workspace script-library-loading">
          <Icon name="clock" size={18} />
          <span>Loading the local script library…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="scripts">
      {showSchema && (
        <aside className="schema">
          <div className="schema-head">
            <span>Schema</span>
            <span className="muted small schema-namespace">{namespace}</span>
            <button className="ghost icon-button schema-close" onClick={() => setShowSchema(false)} aria-label="Close schema">
              <Icon name="x" size={14} />
            </button>
          </div>
          <SchemaGroup title="Node labels" empty="No nodes yet.">
            {Object.entries(schema.labels)
              .sort((a, b) => b[1] - a[1])
              .map(([label, count]) => (
                <SchemaItem
                  key={label}
                  color={labelColor(label)}
                  name={label}
                  count={count}
                  onInsert={() => editor.current?.insert(`:${label}`)}
                  onQuery={() => editor.current?.insert(`\nMATCH (n:${label})\nRETURN n\nLIMIT 100;\n`)}
                />
              ))}
          </SchemaGroup>
          <SchemaGroup title="Fact types" empty="No facts yet.">
            {Object.entries(schema.edgeLabels)
              .sort((a, b) => b[1] - a[1])
              .map(([label, count]) => (
                <SchemaItem
                  key={label}
                  name={label}
                  count={count}
                  mono
                  onInsert={() => editor.current?.insert(`:${label}`)}
                  onQuery={() => editor.current?.insert(`\nMATCH (a)-[r:${label}]->(b)\nRETURN a, r, b\nLIMIT 100;\n`)}
                />
              ))}
          </SchemaGroup>
          <SchemaGroup title="Snippets">
            {SNIPPETS.map((snippet) => (
              <button key={snippet.name} className="schema-item" onClick={() => editor.current?.insert(`\n${snippet.text}\n`)} title={snippet.text}>
                <Icon name="file" size={13} className="faint" />
                <span className="grow-text">{snippet.name}</span>
              </button>
            ))}
          </SchemaGroup>
          <SchemaGroup title="Pseudo-properties" collapsed>
            {PSEUDO_PROPERTIES.map((name) => (
              <button key={name} className="schema-item mono" onClick={() => editor.current?.insert(`.${name}`)}>
                {name}
              </button>
            ))}
          </SchemaGroup>
        </aside>
      )}

      <div className="workspace" ref={workspace}>
        <div
          className="script-tabs"
          ref={scriptTabs}
          onWheel={(event) => {
            if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || event.currentTarget.scrollWidth <= event.currentTarget.clientWidth) return;
            event.currentTarget.scrollLeft += event.deltaY;
            event.preventDefault();
          }}
        >
          <button className="ghost icon-button" onClick={() => setShowSchema((value) => !value)} title={showSchema ? "Hide schema" : "Show schema"}>
            <Icon name={showSchema ? "chevronLeft" : "chevronRight"} />
          </button>
          {library.scripts.map((script) => (
            <div
              key={script.id}
              data-script-id={script.id}
              className={script.id === active.id ? "script-tab active" : "script-tab"}
              onClick={() => {
                if (script.id !== active.id) {
                  setLibrary((current) => ({ ...current, active: script.id }));
                }
              }}
              onDoubleClick={() => setRenaming(script.id)}
              title="Double-click to rename"
            >
              <Icon name="file" size={13} />
              {renaming === script.id ? (
                <input
                  autoFocus
                  defaultValue={script.name}
                  onBlur={(event) => {
                    update({ name: event.target.value.trim() || script.name }, script.id);
                    setRenaming(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                    if (event.key === "Escape") setRenaming(null);
                  }}
                />
              ) : (
                <span>{script.name}</span>
              )}
              <button
                className="tab-x"
                onClick={(event) => {
                  event.stopPropagation();
                  void closeScript(script);
                }}
                aria-label={`Close ${script.name}`}
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          ))}
          <button className="ghost icon-button" onClick={() => addScript(nextScriptName(library.scripts), "")} title="New script">
            <Icon name="plus" />
          </button>
        </div>

        <div className="script-toolbar">
          {running ? (
            <button className="danger" onClick={() => (stop.current = true)}>
              <Icon name="x" /> Stop
            </button>
          ) : (
            <>
              <button className="primary" onClick={() => void execute(false)} title="Run the statement under the cursor, or the selection (Ctrl+Enter)">
                <Icon name="play" /> Run <kbd>Ctrl ⏎</kbd>
              </button>
              <button onClick={() => void execute(true)} title="Run every statement (F5)">
                <Icon name="playAll" /> Run all <kbd>F5</kbd>
              </button>
            </>
          )}
          <button className="ghost" onClick={() => editor.current?.format()} title="Format the selection, or the whole script (Shift+Alt+F)">
            <Icon name="braces" /> Format
          </button>
          <label className="check small">
            <input type="checkbox" checked={stopOnError} onChange={(event) => setStopOnError(event.target.checked)} /> Stop on error
          </label>
          {supports("query.trace") && (
            <label className="check small" title="Record the nodes and facts visited so the walk can be replayed">
              <input type="checkbox" checked={recordTrace} onChange={(event) => setRecordTrace(event.target.checked)} /> Record walk
            </label>
          )}
          <span className={`local-save-state ${saveState}`} title="Scripts are stored only on this computer">
            <Icon name={saveState === "error" ? "x" : saveState === "saving" || saveState === "loading" ? "clock" : "check"} size={13} />
            {saveState === "loading" ? "Loading library…" : saveState === "saving" ? "Saving…" : saveState === "error" ? "Local save unavailable" : "Saved locally"}
          </span>
          <div className="spacer" />
          <label className="ghost button" title="Add a .gq file to this local library">
            <Icon name="folder" /> Open
            <input
              type="file"
              accept=".gq,.cypher,.cql,.txt"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void file.text().then((text) => addScript(file.name.replace(/\.[^.]+$/, ""), text));
              }}
            />
          </label>
          <button className="ghost" onClick={() => download(`${active.name}.gq`, active.text, "text/plain")} title="Download this script as a .gq file">
            <Icon name="save" /> Save
          </button>
          <label className="ghost button" title="Merge a Grafeno script library from this computer">
            <Icon name="upload" /> Import library
            <input
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void importLibrary(file);
              }}
            />
          </label>
          <button className="ghost" onClick={exportLibrary} title="Download all local scripts as a portable library">
            <Icon name="download" /> Export library
          </button>
          <a className="ghost button" href="https://github.com/grafenodb/grafeno/blob/main/docs/query-language.md" target="_blank" rel="noreferrer">
            Reference
          </a>
        </div>

        <div className="editor-pane" style={{ height: `${split}%` }}>
          <CodeEditor ref={editor} value={active.text} onChange={(text) => update({ text })} onRun={(all) => void execute(all)} schema={() => labels} />
        </div>

        <div className="splitter" onPointerDown={startDrag} role="separator" aria-orientation="horizontal" />

        <div className="results">
          <div className="result-tabs">
            <div className="result-tab-list" role="tablist" aria-label="Script output">
              <button className={tab === "messages" ? "result-tab active" : "result-tab"} onClick={() => setTab("messages")}>
                Messages
                {runs.some((run) => run.status === "error") && <span className="badge danger">!</span>}
              </button>
              {tables.map(({ run, index }, position) => (
                <button key={index} className={tab === index ? "result-tab active" : "result-tab"} onClick={() => { setTab(index); if (run.result?.trace && run.result.columns.length === 0) setMode("trace"); }}>
                  Result {position + 1} <span className="badge">{run.result!.trace ? `${run.result!.trace!.events.length} steps` : run.result!.rows.length}</span>
                </button>
              ))}
            </div>
            {current && (
              <div className="result-actions" aria-label="Result view and export options">
                <div className="segmented">
                  <button className={mode === "table" ? "active" : ""} onClick={() => setMode("table")}>
                    <Icon name="table" size={14} /> Table
                  </button>
                  <button className={mode === "json" ? "active" : ""} onClick={() => setMode("json")}>
                    <Icon name="braces" size={14} /> JSON
                  </button>
                  <button className={mode === "graph" ? "active" : ""} onClick={() => setMode("graph")} disabled={!hasGraph(current.rows)}>
                    <Icon name="graph" size={14} /> Graph
                  </button>
                  <button className={mode === "chart" ? "active" : ""} onClick={() => setMode("chart")} disabled={!canChart(current.columns, current.rows)}>
                    <Icon name="overview" size={14} /> Chart
                  </button>
                  {current.profile && (
                    <button className={mode === "profile" ? "active" : ""} onClick={() => setMode("profile")}>
                      <Icon name="clock" size={14} /> Profile
                    </button>
                  )}
                  {current.trace && (
                    <button className={mode === "trace" ? "active" : ""} onClick={() => setMode("trace") }>
                      <Icon name="playAll" size={14} /> Walk
                    </button>
                  )}
                </div>
                <button
                  className="ghost small-button"
                  onClick={() =>
                    download(
                      `${active.name}.csv`,
                      [current.columns.map(csvCell).join(","), ...current.rows.map((row) => row.map(csvCell).join(","))].join("\n"),
                      "text/csv",
                    )
                  }
                >
                  <Icon name="download" size={14} /> CSV
                </button>
                <button className="ghost small-button" onClick={() => download(`${active.name}.json`, JSON.stringify(current, null, 2), "application/json")}>
                  <Icon name="download" size={14} /> JSON
                </button>
              </div>
            )}
          </div>
          {running && runProgress && (
            <div className="script-progress" role="timer" aria-live="off">
              <span className="script-progress-dot" aria-hidden="true" />
              <span className="script-progress-label">
                {runProgress.script}: statement {runProgress.current} of {runProgress.total}
              </span>
              <span className="script-progress-time"><Icon name="clock" size={13} /> {elapsedTime(elapsedMs)} elapsed</span>
            </div>
          )}
          <div className="result-body">
            {tab === "messages" ? (
              runs.length === 0 ? (
                <div className="muted pad small">{running ? "Running…" : "Results and messages appear here."}</div>
              ) : (
                <div className="messages">
                  {runs.map((run, index) => (
                    <button
                      key={index}
                      className={run.status === "error" ? "message error-message" : "message"}
                      onClick={() => {
                        if (run.status === "error" && run.at) editor.current?.goto(run.at.line, run.at.column);
                        else if (run.result?.columns.length) setTab(index);
                        else editor.current?.goto(run.statement.line, 1);
                      }}
                    >
                      <Icon name={run.status === "error" ? "x" : "check"} size={14} />
                      <span className="mono faint">line {run.at?.line ?? run.statement.line}</span>
                      <span className="grow-text">
                        {run.status === "error"
                          ? run.error
                          : run.message ?? (run.result ? [run.result.columns.length ? `${run.result.rows.length} rows` : "", run.result.trace ? `${run.result.trace.events.length} traversal events` : "", changes(run.result.stats)].filter(Boolean).join(" · ") || "Done" : "Done")}
                      </span>
                      <span className="muted small mono">{run.ms.toFixed(0)} ms</span>
                    </button>
                  ))}
                  {!running && (
                    <div className="muted small pad">
                      {runs.length} statement{runs.length === 1 ? "" : "s"} · {total.toFixed(0)} ms
                    </div>
                  )}
                </div>
              )
            ) : current ? (
              mode === "trace" && current.trace ? (
                <TraceViewer trace={current.trace} />
              ) : mode === "chart" && canChart(current.columns, current.rows) ? (
                <Chart key={`${tab}-${current.columns.join(",")}`} columns={current.columns} rows={current.rows} />
              ) : mode === "profile" && current.profile ? (
                <ResultTable
                  columns={["step", "operation", "rows", "reads", "ms", "details"]}
                  rows={current.profile.map((step) => [step.step, step.operation, step.rows ?? null, step.reads ?? null, (step.time_ms ?? 0).toFixed(2), step.details])}
                />
              ) : mode === "json" ? (
                <JsonTree value={rowsAsObjects(current.columns, current.rows)} />
              ) : mode === "graph" && hasGraph(current.rows) ? (
                <MiniGraph rows={current.rows} onOpen={openNode} />
              ) : (
                <ResultTable columns={current.columns} rows={current.rows} onOpenNode={openNode} />
              )
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Each row as an object keyed by its column, for the JSON view: a column
 * that repeats a name keeps it with its position (`name (2)`). */
export function rowsAsObjects(columns: string[], rows: unknown[][]): Record<string, unknown>[] {
  const keys = columns.map((column, at) => (columns.indexOf(column) === at ? column : `${column} (${at + 1})`));
  return rows.map((row) => Object.fromEntries(keys.map((key, at) => [key, row[at] ?? null])));
}

function SchemaGroup({ title, children, empty, collapsed }: { title: string; children: React.ReactNode; empty?: string; collapsed?: boolean }) {
  const [open, setOpen] = useState(!collapsed);
  const items = Array.isArray(children) ? children.flat() : [children];
  return (
    <div className="schema-group">
      <button className="schema-title" onClick={() => setOpen((value) => !value)}>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={13} />
        {title}
      </button>
      {open && (items.filter(Boolean).length === 0 ? <div className="muted small schema-empty">{empty}</div> : children)}
    </div>
  );
}

function SchemaItem({
  name,
  count,
  color,
  mono,
  onInsert,
  onQuery,
}: {
  name: string;
  count: number;
  color?: string;
  mono?: boolean;
  onInsert: () => void;
  onQuery: () => void;
}) {
  return (
    <div className="schema-item">
      <button className="schema-name" onClick={onInsert} title={`Insert :${name}`}>
        {color ? <span className="dot" style={{ background: color }} /> : <span className="faint mono">→</span>}
        <span className={mono ? "mono grow-text" : "grow-text"}>{name}</span>
        <span className="faint small">{count}</span>
      </button>
      <button className="ghost icon-button" onClick={onQuery} title="Insert a query for it">
        <Icon name="play" size={12} />
      </button>
    </div>
  );
}

