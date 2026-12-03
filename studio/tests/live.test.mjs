import assert from "node:assert/strict";
import { test } from "node:test";

import { LiveGraph, liveUrl, parseEvents } from "../src/live.ts";

const batch = (events, source = "query") => ({ activity: { id: 1, source }, ns: "team", events });

test("server-sent events are split into batches and losses, the rest kept", () => {
  const first = JSON.stringify(batch([{ kind: "node", id: "a" }]));
  const { messages, rest } = parseEvents(`event: batch\ndata: ${first}\n\n: keep-alive\n\nevent: lost\r\ndata: {"count":3}\r\n\r\nevent: batch\ndata: {"ns"`);
  assert.deepEqual(messages, [
    { type: "batch", batch: batch([{ kind: "node", id: "a" }]) },
    { type: "lost", count: 3 },
  ]);
  assert.equal(rest, 'event: batch\ndata: {"ns"');
  const next = parseEvents(rest + ':"team","events":[]}\n\n');
  assert.equal(next.messages.length, 1);
  assert.equal(next.rest, "");
});

test("a malformed event is skipped", () => {
  const { messages } = parseEvents("event: batch\ndata: {nope\n\nevent: lost\ndata: {\"count\":1}\n\n");
  assert.deepEqual(messages, [{ type: "lost", count: 1 }]);
});

test("walked nodes and edges glow and fade", () => {
  const graph = new LiveGraph();
  graph.apply(batch([{ kind: "node", id: "a" }, { kind: "edge", id: "ab", from: "a", to: "b" }]), 1000);
  assert.deepEqual([...graph.nodes.keys()], ["a", "b"]);
  assert.equal(graph.edges.get("ab").from, "a");
  const version = graph.version;
  let glow = graph.glow(1500, 1000);
  assert.equal(glow.nodes.get("a"), 0.5);
  assert.equal(glow.edges.get("ab"), 0.5);
  glow = graph.glow(2000, 1000);
  assert.equal(glow.nodes.size, 0, "faded out");
  // Walking it again lights it without changing the drawing.
  graph.apply(batch([{ kind: "node", id: "a" }]), 2000);
  assert.equal(graph.version, version);
  assert.equal(graph.nodes.get("a").hits, 3, "the node, the edge from it, the node again");
  assert.equal(graph.glow(2000, 1000).nodes.get("a"), 1);
});

test("beyond the most nodes kept, the ones walked longest ago go with their edges", () => {
  const graph = new LiveGraph(2);
  graph.apply(batch([{ kind: "edge", id: "ab", from: "a", to: "b" }]), 1);
  graph.apply(batch([{ kind: "node", id: "a" }]), 2);
  graph.apply(batch([{ kind: "node", id: "c" }]), 3);
  assert.deepEqual([...graph.nodes.keys()].sort(), ["a", "c"]);
  assert.equal(graph.edges.size, 0);
  graph.clear();
  assert.equal(graph.nodes.size, 0);
});

test("the stream's address", () => {
  assert.equal(liveUrl("http://127.0.0.1:7810/", "my team", 64), "http://127.0.0.1:7810/v1/my%20team/live?capacity=64");
  assert.equal(liveUrl("http://h", "t"), "http://h/v1/t/live");
});
