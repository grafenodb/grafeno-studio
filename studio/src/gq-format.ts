import { KEYWORDS } from "./gq.ts";

interface Token {
  text: string;
  from: number;
  to: number;
  kind: "word" | "quoted" | "comment" | "symbol";
}

const KEYWORD_SET = new Set(KEYWORDS);
const CLAUSES = new Set([
  "MATCH", "OPTIONAL", "WHERE", "RETURN", "WITH", "UNWIND", "ORDER", "SKIP", "LIMIT",
  "CREATE", "MERGE", "SET", "REMOVE", "DELETE", "DETACH", "RETRACT", "VALID", "KNOWN",
  "CALL", "YIELD", "UNION", "FOREACH", "SHOW", "ALTER", "DROP", "ON", "BEGIN", "COMMIT",
  "ROLLBACK", "EXPLAIN", "PROFILE", "TRACE",
]);

function tokenize(source: string): Token[] | null {
  const tokens: Token[] = [];
  for (let i = 0; i < source.length;) {
    if (/\s/.test(source[i])) { i += 1; continue; }
    const from = i;
    let kind: Token["kind"] = "symbol";
    const quote = source[i];
    if (source.startsWith("//", i)) {
      kind = "comment";
      i = source.indexOf("\n", i);
      if (i < 0) i = source.length;
    } else if (quote === "'" || quote === '"' || quote === "`") {
      kind = "quoted";
      i += 1;
      let closed = false;
      while (i < source.length) {
        if (source[i] === "\\" && quote !== "`") { i += 2; continue; }
        if (source[i] === quote) { i += 1; closed = true; break; }
        i += 1;
      }
      if (!closed) return null;
    } else if (/[A-Za-z_@$]/.test(quote)) {
      kind = "word";
      i += 1;
      while (i < source.length && /\w/.test(source[i])) i += 1;
    } else {
      i += 1;
    }
    tokens.push({ text: source.slice(from, i), from, to: i, kind });
  }
  return tokens;
}

/** Formats clauses and keyword case without changing strings, comments, or quoted names. */
export function formatGq(source: string): string {
  const tokens = tokenize(source);
  if (!tokens?.length) return source.trim();
  let result = "";
  let previous: Token | undefined;
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  const braceKinds: ("subquery" | "map")[] = [];
  const newline = (count: number) => {
    result = result.trimEnd() + "\n".repeat(count);
  };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const word = token.text.toUpperCase();
    const gap = source.slice(previous?.to ?? 0, token.from);
    const breaks = (gap.match(/\n/g) ?? []).length;
    const afterPrefix = (word === "MATCH" && ["OPTIONAL", "ON"].includes(previous?.text.toUpperCase() ?? "")) ||
      (word === "CREATE" && previous?.text.toUpperCase() === "ON") ||
      (word === "DELETE" && previous?.text.toUpperCase() === "DETACH") ||
      (word === "SET" && ["CREATE", "MATCH"].includes(previous?.text.toUpperCase() ?? "") && tokens[index - 2]?.text.toUpperCase() === "ON");
    const clause = token.kind === "word" && CLAUSES.has(word) && !afterPrefix &&
      parens === 0 && brackets === 0 && previous?.text !== "." && previous?.text !== ":" && tokens[index + 1]?.text !== ":";
    if (token.text === "}" && braceKinds.at(-1) === "subquery" && !result.endsWith("\n")) newline(1);
    else if (previous?.text === ";" && token.kind !== "comment") newline(2);
    else if (breaks) newline(Math.min(breaks, 2));
    else if (clause && result.trim() && !result.endsWith("\n")) newline(1);
    else if (gap && result && !result.endsWith("\n")) result += " ";
    else if (token.kind === "comment" && previous && !result.endsWith("\n") && !gap) result += " ";
    else if (token.text === "(" && previous?.kind === "word" && ["MATCH", "CREATE", "MERGE", "FOREACH"].includes(previous.text.toUpperCase()) && !gap) result += " ";

    if (result.endsWith("\n")) result += "  ".repeat(Math.max(0, braces - Number(token.text === "}")));
    const propertyName = previous?.text === "." || previous?.text === ":" || tokens[index + 1]?.text === ":";
    result += token.kind === "word" && KEYWORD_SET.has(word) && !propertyName ? word : token.text;
    if (token.kind !== "quoted" && token.kind !== "comment") {
      if (token.text === "(") parens += 1;
      else if (token.text === ")") parens = Math.max(0, parens - 1);
      else if (token.text === "[") brackets += 1;
      else if (token.text === "]") brackets = Math.max(0, brackets - 1);
      else if (token.text === "{") {
        braces += 1;
        braceKinds.push(previous?.text.toUpperCase() === "CALL" ? "subquery" : "map");
      } else if (token.text === "}") {
        braces = Math.max(0, braces - 1);
        braceKinds.pop();
      }
    }
    previous = token;
  }
  return result.trimEnd() + (source.endsWith("\n") ? "\n" : "");
}
