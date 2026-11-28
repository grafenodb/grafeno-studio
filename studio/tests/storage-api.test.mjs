import assert from "node:assert/strict";
import { test } from "node:test";

import { Grafeno } from "@grafenodb/client";

import {
  atLeast,
  capabilitiesOfVersion,
  compactionSummary,
  compressionText,
  formToPolicy,
  formatBytes,
  largestTables,
  policySummary,
  policyToForm,
  storageCapabilities,
} from "../src/storage-api.ts";

const json = (value, status = 200) => new Response(status === 204 ? null : JSON.stringify(value), {
  status,
  headers: status === 204 ? {} : { "content-type": "application/json" },
});

/** A client whose requests are recorded and answered by `answer`. */
function recording(answer = () => json({})) {
  const calls = [];
  const client = new Grafeno({
    url: "http://grafeno.test",
    token: "t",
    fetch: async (url, init = {}) => {
      const call = { method: init.method ?? "GET", url: String(url), body: init.body ? JSON.parse(init.body) : undefined };
      calls.push(call);
      return answer(call);
    },
  });
  return { client, calls };
}

test("the client methods the Studio uses send the documented requests", async () => {
  const { client, calls } = recording();
  await client.storage();
  await client.storage({ namespaces: true });
  await client.compactStorage({ maximum: true });
  await client.planStorageMigration({ encoding: "compressed", verify: true, vector_links: "numbers" });
  await client.runStorageMigration({ reindex: true });
  await client.resumeStorageMigration("m1");
  await client.createNamespace("docs", { description: "d", indexing: { mode: "hybrid", exclude: ["raw"] } });
  await client.setIndexing("a b", { mode: "manual" });
  await client.setAlias("people", "people_v2");
  assert.deepEqual(calls.map((call) => `${call.method} ${new URL(call.url).pathname}${new URL(call.url).search}`), [
    "GET /v1/storage",
    "GET /v1/storage?namespaces=true",
    "POST /v1/storage/compact",
    "POST /v1/storage/migrations",
    "POST /v1/storage/migrations",
    "POST /v1/storage/migrations",
    "POST /v1/namespaces",
    "PATCH /v1/namespaces/a%20b",
    "PUT /v1/aliases/people",
  ]);
  assert.deepEqual(calls[2].body, { maximum: true });
  assert.deepEqual(calls[3].body, { options: { encoding: "compressed", verify: true, vector_links: "numbers" }, dry_run: true });
  assert.deepEqual(calls[4].body, { options: { reindex: true } });
  assert.deepEqual(calls[5].body, { resume: "m1" });
  assert.deepEqual(calls[6].body, { name: "docs", description: "d", indexing: { mode: "hybrid", exclude: ["raw"] } });
  assert.deepEqual(calls[7].body, { indexing: { mode: "manual" } });
  assert.deepEqual(calls[8].body, { namespace: "people_v2" });
});

test("storage capabilities follow what the storage route answers", async () => {
  const answering = (status) => recording(() => (status === 200 ? json({ tables: [] }) : json({ error: { code: "x", message: "no" } }, status))).client;
  assert.deepEqual(await storageCapabilities(answering(200)), ["storage", "indexing", "aliases"]);
  assert.deepEqual(await storageCapabilities(answering(403)), ["indexing", "aliases"]);
  assert.deepEqual(await storageCapabilities(answering(404)), []);
});

test("versions decide the capabilities engines do not report", () => {
  assert.equal(atLeast("0.5.3", "0.5.3"), true);
  assert.equal(atLeast("0.5.10", "0.5.3"), true);
  assert.equal(atLeast("0.6.0-dev", "0.5.3"), true);
  assert.equal(atLeast("0.5.2", "0.5.3"), false);
  assert.deepEqual(capabilitiesOfVersion("0.5.3"), ["vector.embedding"]);
  assert.deepEqual(capabilitiesOfVersion("0.5.0"), []);
  assert.deepEqual(capabilitiesOfVersion(undefined), []);
});

test("sizes, tables and compactions read for people", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KiB");
  assert.equal(formatBytes(272 * 1024 * 1024), "272 MiB");
  assert.equal(formatBytes(null), "—");
  const table = (name, entries, stored, fragmented = 0) => ({ name, entries, stored_bytes: stored, metadata_bytes: 0, fragmented_bytes: fragmented, leaf_pages: 1, branch_pages: 0, tree_height: 1 });
  assert.deepEqual(largestTables([table("empty", 0, 0), table("small", 1, 10), table("big", 5, 10, 4000), table("mid", 3, 2000)]).map((t) => t.name), ["big", "mid", "small"]);
  assert.equal(compressionText("auto"), "auto");
  assert.equal(compressionText({ mode: "off" }), "off");
  const summary = compactionSummary({ before: 4 * 1024 * 1024, after: 1024 * 1024, passes: 2, finished: true, longest_pass_ms: 12, millis: 400 });
  assert.equal(summary, "4.0 MiB → 1.0 MiB · 3.0 MiB back · 2 passes · longest 12 ms · 0.40 s");
});

test("a policy round-trips through the form", () => {
  const policy = {
    mode: "hybrid",
    exclude: ["raw"],
    properties: { email: ["exact"] },
    labels: { Doc: { properties: { title: ["exact", "fulltext"] }, exclude: ["blob"] } },
    max_per_label: 8,
  };
  const form = policyToForm(policy);
  assert.equal(form.mode, "hybrid");
  assert.equal(form.rules.length, 2);
  assert.equal(form.exclusions.length, 2);
  assert.deepEqual(formToPolicy(form), { policy: { mode: "hybrid", properties: { email: ["exact"] }, labels: { Doc: { properties: { title: ["exact", "fulltext"] }, exclude: ["blob"] } }, exclude: ["raw"], max_per_label: 8 } });
  assert.equal(policySummary(policy), "hybrid · 2 rules · 2 excluded");
  assert.equal(policySummary(undefined), "manual (earlier release)");
  assert.equal(policySummary({ mode: "automatic" }), "automatic");
});

test("the form refuses what the engine would", () => {
  const form = policyToForm({ mode: "manual" });
  assert.deepEqual(formToPolicy(form), { policy: { mode: "manual" } });
  assert.match(formToPolicy({ ...form, exclusions: [{ label: "", property: "raw" }] }).error, /manual/);
  const hybrid = policyToForm({ mode: "hybrid" });
  assert.match(formToPolicy({ ...hybrid, rules: [{ label: "Doc", property: "title", kinds: ["none", "exact"] }] }).error, /none/);
  assert.match(formToPolicy({ ...hybrid, rules: [{ label: "Doc", property: "title", kinds: [] }] }).error, /Doc\.title/);
  assert.match(formToPolicy({ ...hybrid, maxPerLabel: "0" }).error, /whole number/);
  // Empty rows are left out.
  assert.deepEqual(formToPolicy({ ...hybrid, rules: [{ label: "", property: " ", kinds: [] }] }), { policy: { mode: "hybrid" } });
});
