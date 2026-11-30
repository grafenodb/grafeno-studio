// GQ support for the script editor: syntax highlighting, completion and
// splitting a script into statements.

import { type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { StreamLanguage, type StringStream } from "@codemirror/language";

export const KEYWORDS = [
  "MATCH", "OPTIONAL", "WHERE", "RETURN", "WITH", "UNWIND", "AS", "DISTINCT", "ORDER", "BY", "ASC", "DESC",
  "SKIP", "LIMIT", "CREATE", "SET", "REMOVE", "DELETE", "DETACH", "RETRACT", "VALID", "KNOWN", "AT", "AND",
  "OR", "XOR", "NOT", "IN", "IS", "NULL", "TRUE", "FALSE", "STARTS", "ENDS", "CONTAINS",
  "MERGE", "ON", "UNWIND", "UNION", "ALL", "CALL", "YIELD", "FOREACH", "CASE", "WHEN", "THEN",
  "ELSE", "END", "EXISTS", "EXPLAIN", "PROFILE", "INDEX", "INDEXES", "CONSTRAINT", "CONSTRAINTS",
  "DROP", "SHOW", "FOR", "REQUIRE", "UNIQUE", "IF", "NAMESPACE", "COMMENT", "BEGIN", "COMMIT", "ROLLBACK",
  "READ", "ONLY", "FULLTEXT", "VECTOR", "EACH", "OPTIONS", "TYPED", "TRACE",
  "TRANSACTIONS", "OF", "ROWS", "ALTER", "INDEXING", "ALIAS", "ALIASES", "NAMESPACES",
  "FUZZY", "SETTINGS", "SERVER", "RESET", "RULE", "RULES", "TRAIN", "EVENT", "SUBSCRIPTION", "SUBSCRIPTIONS",
];

export const FUNCTIONS = [
  "all", "any", "none", "single", "reduce", "exists", "head", "size",
  "stdev", "stdevp", "variance", "variancep", "median", "percentileCont", "percentileDisc", "mode",
  "duration", "duration.between", "duration.inDays", "duration.inMonths", "duration.inSeconds",
  "date.truncate", "datetime", "timestamp", "log", "log10", "exp", "sign", "pi", "e",
  "abs", "avg", "ceil", "coalesce", "collect", "count", "date", "endNode", "floor", "id", "keys", "labels",
  "last", "length", "max", "min", "now", "properties", "range", "replace", "round", "split", "sqrt",
  "startNode", "substring", "sum", "time", "toFloat", "toInteger", "toLower", "toString", "toUpper", "trim",
  "type",
  "text.similarity", "text.jaroWinkler", "text.jaro", "text.levenshtein", "text.damerau", "text.dice",
  "text.jaccard", "text.lcs", "text.soundex", "text.phonetic", "text.normalize", "text.ngrams",
];

export const PSEUDO_PROPERTIES = [
  "@id", "@labels", "@text", "@embedding", "@sources", "@created_at", "@updated_at", "@importance",
  "@accesses", "@last_access", "@label", "@from", "@to", "@valid_from", "@valid_to", "@recorded_at",
  "@expired_at",
];

const PROCEDURES = [
  { label: "db.labels", detail: "List node labels and counts" },
  { label: "db.search", detail: "Full-text or hybrid search" },
  { label: "db.searchIndex", detail: "Search a named full-text index" },
  { label: "db.searchVector", detail: "Search a vector or named vector index" },
  { label: "db.searchVectors", detail: "Search several vectors" },
  { label: "db.similar", detail: "Find nodes similar to a node" },
  { label: "temporal.series", detail: "Generate a temporal series" },
  { label: "db.match", detail: "Records that may be the same, by the label's match rule" },
  { label: "db.searchFuzzy", detail: "Similar texts through a fuzzy index" },
  { label: "db.indexes", detail: "List the indexes" },
];

export interface GqCompletionSchema {
  labels: string[];
  edgeLabels: string[];
  properties?: string[];
  algorithms?: { name: string; arguments: string; description: string }[];
}

const KEYWORD_SET = new Set(KEYWORDS);
const FUNCTION_SET = new Set(FUNCTIONS.map((name) => name.toLowerCase()));
const CLAUSE_COMPLETIONS = [
  "OPTIONAL MATCH", "ORDER BY", "DETACH DELETE", "CREATE INDEX", "CREATE FULLTEXT INDEX", "CREATE VECTOR INDEX",
  "CREATE FUZZY INDEX", "SHOW SETTINGS", "ALTER SERVER SET", "ALTER SERVER RESET", "SHOW MATCH RULES",
  "CREATE MATCH RULE FOR", "CREATE OR REPLACE MATCH RULE FOR", "TRAIN MATCH RULE FOR", "DROP MATCH RULE FOR",
];

/** The editor's lightweight lexical context, including the nearest open delimiter. */
export function gqLexicalContext(source: string, offset: number): { protected: boolean; delimiter?: string } {
  const stack: string[] = [];
  let quote = "";
  let comment = false;
  for (let i = 0; i < offset; i += 1) {
    const char = source[i];
    if (comment) { if (char === "\n") comment = false; continue; }
    if (quote) {
      if (char === "\\" && quote !== "`") { i += 1; continue; }
      if (char === quote) quote = "";
      continue;
    }
    if (char === "/" && source[i + 1] === "/") { comment = true; i += 1; continue; }
    if (char === "'" || char === '"' || char === "`") { quote = char; continue; }
    if (char === "(" || char === "[" || char === "{") stack.push(char);
    else if (char === ")" || char === "]" || char === "}") stack.pop();
  }
  return { protected: Boolean(quote || comment), delimiter: stack.at(-1) };
}

function algorithmCompletion(algorithm: NonNullable<GqCompletionSchema["algorithms"]>[number]) {
  const label = algorithm.name.startsWith("algo.") ? algorithm.name : `algo.${algorithm.name}`;
  return {
    label,
    type: "function" as const,
    detail: algorithm.description || algorithm.arguments,
    apply: `${label}(`,
  };
}

interface State {
  /** The quote of a string that continues on the next line. */
  quote: string | null;
}

function readString(stream: StringStream, state: State): string {
  const quote = state.quote!;
  while (!stream.eol()) {
    const char = stream.next();
    if (char === "\\") stream.next();
    else if (char === quote) {
      state.quote = null;
      break;
    }
  }
  return "string";
}

/** Highlighting for GQ, a Cypher-style language. */
export const gqLanguage = StreamLanguage.define<State>({
  name: "gq",
  startState: () => ({ quote: null }),
  token(stream, state) {
    if (state.quote) return readString(stream, state);
    if (stream.eatSpace()) return null;
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    const char = stream.peek()!;
    if (char === "'" || char === '"') {
      stream.next();
      state.quote = char;
      return readString(stream, state);
    }
    if (char === "`") {
      stream.next();
      while (!stream.eol() && stream.next() !== "`");
      return "variableName";
    }
    if (stream.match(/^\$[\w]+/)) return "variableName.special";
    if (stream.match(/^@[a-z_]+/i)) return "propertyName.special";
    if (stream.match(/^-?\d+(\.\d+)?([eE][+-]?\d+)?/)) return "number";
    if (stream.match(/^:[A-Za-z_][\w]*/)) return "typeName";
    if (stream.match(/^[A-Za-z_][\w]*/)) {
      const word = stream.current();
      if (KEYWORD_SET.has(word.toUpperCase())) return "keyword";
      if (FUNCTION_SET.has(word.toLowerCase()) && stream.peek() === "(") return "function(variableName)";
      return "variableName";
    }
    if (stream.match(/^(->|<-|<>|<=|>=|=~|\.\.)/)) return "operator";
    stream.next();
    return /[()[\]{}]/.test(char) ? "bracket" : /[,;.]/.test(char) ? "punctuation" : "operator";
  },
  languageData: { commentTokens: { line: "//" } },
});

/** Completion for GQ syntax plus the connected namespace and engine capabilities. */
export function gqCompletion(schema: () => GqCompletionSchema) {
  return (context: CompletionContext): CompletionResult | null => {
    const document = context.state.doc.toString();
    if (gqLexicalContext(document, context.pos).protected) return null;
    const label = context.matchBefore(/:[A-Za-z_]\w*|:/);
    if (label && ["(", "["].includes(gqLexicalContext(document, label.from).delimiter ?? "")) {
      const { labels, edgeLabels } = schema();
      return {
        from: label.from + 1,
        options: [
          ...[...new Set(labels)].map((name) => ({ label: name, type: "type", detail: "node label" })),
          ...[...new Set(edgeLabels.filter((name) => !labels.includes(name)))].map((name) => ({ label: name, type: "type", detail: "edge label" })),
        ],
        validFor: /^\w*$/,
      };
    }
    const pseudo = context.matchBefore(/@\w*/);
    if (pseudo) {
      return {
        from: pseudo.from,
        options: PSEUDO_PROPERTIES.map((name) => ({ label: name, type: "property" })),
        validFor: /^@\w*$/,
      };
    }
    const qualified = context.matchBefore(/[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\.\w*$/);
    if (qualified) {
      const current = qualified.text.toLowerCase();
      const available = schema();
      const callable = [
        ...FUNCTIONS.filter((name) => name.includes(".")).map((label) => ({ label, type: "function", apply: `${label}(` })),
        ...PROCEDURES.map((procedure) => ({ ...procedure, type: "function", apply: `${procedure.label}(` })),
        ...(available.algorithms ?? []).map(algorithmCompletion),
      ];
      const namespace = current.split(".")[0];
      if (["algo", "db", "temporal", "date", "duration"].includes(namespace)) {
        return { from: qualified.from, options: callable, validFor: /^[\w.]*$/ };
      }
      const dot = qualified.text.lastIndexOf(".");
      const inferred = new Set(available.properties ?? []);
      for (const match of document.matchAll(/[{,]\s*([A-Za-z_]\w*)\s*:/g)) inferred.add(match[1]);
      for (const match of document.matchAll(/\b[A-Za-z_]\w*\.([A-Za-z_]\w*)/g)) inferred.add(match[1]);
      return {
        from: qualified.from + dot + 1,
        options: [
          ...[...inferred].sort().map((name) => ({ label: name, type: "property", detail: "node or fact property" })),
          ...PSEUDO_PROPERTIES.map((name) => ({ label: name, type: "property", detail: "Grafeno metadata" })),
        ],
        validFor: /^@?\w*$/,
      };
    }
    const word = context.matchBefore(/\w*/);
    if (!word || (word.from === word.to && !context.explicit)) return null;
    const variables = new Set<string>();
    for (const match of document.matchAll(/\(([A-Za-z_]\w*)|\[([A-Za-z_]\w*)\b|\bAS\s+([A-Za-z_]\w*)/gi)) {
      const name = match[1] ?? match[2] ?? match[3];
      if (name && !KEYWORD_SET.has(name.toUpperCase())) variables.add(name);
    }
    return {
      from: word.from,
      options: [
        ...KEYWORDS.map((name) => ({ label: name, type: "keyword" })),
        ...CLAUSE_COMPLETIONS.map((name) => ({ label: name, type: "keyword" })),
        ...[...variables].map((name) => ({ label: name, type: "variable" })),
        ...FUNCTIONS.map((name) => ({ label: name, type: "function", apply: `${name}(` })),
        ...PROCEDURES.map((procedure) => ({ ...procedure, type: "function", apply: `${procedure.label}(` })),
        ...(schema().algorithms ?? []).map(algorithmCompletion),
      ],
      validFor: /^\w*$/,
    };
  };
}

export interface Statement {
  text: string;
  /** Offset of the statement's first character in the script. */
  from: number;
  to: number;
  /** 1-based line of `from`. */
  line: number;
}

/**
 * Splits a script at the semicolons that are outside strings, backtick
 * names and comments. Empty statements (only blanks and comments) are left
 * out.
 */
export function splitStatements(script: string): Statement[] {
  const statements: Statement[] = [];
  let start = 0;
  let i = 0;
  const push = (end: number) => {
    const raw = script.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const text = raw.trim();
    const meaningful = text.replace(/\/\/[^\n]*/g, "").trim();
    if (meaningful) {
      const from = start + lead;
      statements.push({ text, from, to: from + text.length, line: script.slice(0, from).split("\n").length });
    }
  };
  while (i < script.length) {
    const char = script[i];
    if (char === "/" && script[i + 1] === "/") {
      while (i < script.length && script[i] !== "\n") i += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      i += 1;
      while (i < script.length && script[i] !== char) {
        if (script[i] === "\\" && char !== "`") i += 1;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (char === ";") {
      push(i);
      start = i + 1;
    }
    i += 1;
  }
  push(script.length);
  return statements;
}

/** The statement under the cursor (or the last one before it). */
export function statementAt(script: string, offset: number): Statement | undefined {
  const statements = splitStatements(script);
  return (
    statements.find((statement) => offset >= statement.from && offset <= statement.to + 1) ??
    [...statements].reverse().find((statement) => statement.to <= offset) ??
    statements[0]
  );
}

/** The line and column a GQ error message names, if any. */
export function errorPosition(message: string): { line: number; column: number } | null {
  const match = message.match(/\(line (\d+), column (\d+)\)\s*$/);
  return match ? { line: Number(match[1]), column: Number(match[2]) } : null;
}
