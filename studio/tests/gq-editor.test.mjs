import assert from "node:assert/strict";
import { test } from "node:test";

import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";

import { formatGq } from "../src/gq-format.ts";
import { gqCompletion, gqLexicalContext } from "../src/gq.ts";

const schema = () => ({ labels: ["Person", "Note"], edgeLabels: ["works_at"], properties: ["name", "age"] });

function complete(source, explicit = false) {
  return gqCompletion(schema)(new CompletionContext(EditorState.create({ doc: source }), source.length, explicit));
}

test("formatting separates clauses and preserves literals, comments, and label case", () => {
  const source = "// return is a comment\nmatch(n:Person {name:'return;create'})return n.name as name order by name desc;";
  const formatted = formatGq(source);
  assert.equal(formatted, "// return is a comment\nMATCH (n:Person {name:'return;create'})\nRETURN n.name AS name\nORDER BY name DESC;");
  assert.equal(formatGq(formatted), formatted);
});

test("formatting indents a subquery and keeps statements separate", () => {
  const source = "CALL { WITH i CREATE (:Reading {i: i}) } IN TRANSACTIONS OF 10000 ROWS;match (n) return n;";
  assert.equal(formatGq(source), "CALL {\n  WITH i\n  CREATE (:Reading {i: i})\n} IN TRANSACTIONS OF 10000 ROWS;\n\nMATCH (n)\nRETURN n;");
});

test("completion ignores comments and strings", () => {
  assert.equal(complete("// match"), null);
  assert.equal(complete("RETURN 'match"), null);
  assert.equal(gqLexicalContext("RETURN 'closed' MA", 18).protected, false);
});

test("completion offers labels only in graph patterns", () => {
  assert.ok(complete("MATCH (n:Pe").options.some((item) => item.label === "Person"));
  assert.ok(!complete("CREATE (n {kind:Pe").options.some((item) => item.label === "Person"));
});

test("completion includes script variables, metadata, and GQ phrases", () => {
  assert.ok(complete("MATCH (person:Person) RETURN per").options.some((item) => item.label === "person"));
  assert.ok(complete("MATCH (n) RETURN n.@im").options.some((item) => item.label === "@importance"));
  assert.ok(complete("OPT").options.some((item) => item.label === "OPTIONAL MATCH"));
  assert.ok(complete("", true).options.some((item) => item.label === "MATCH"));
});
