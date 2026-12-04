import assert from "node:assert/strict";
import { test } from "node:test";

import { WalkPlayer, liveUrl, parseEvents, walked } from "../src/live.ts";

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

const walk = [
  { kind: "node", id: "a" },
  { kind: "edge", id: "ab", from: "a", to: "b" },
  { kind: "node", id: "b" },
  { kind: "edge", id: "bc", from: "b", to: "c" },
  { kind: "node", id: "c" },
];

test("what a batch walks, each once", () => {
  assert.deepEqual(walked(batch(walk)), { nodes: ["a", "b", "c"], edges: ["ab", "bc"] });
});

test("a walk plays step by step: a walker goes along each edge, then lights the node it reaches", () => {
  const player = new WalkPlayer({ step: 100, fastest: 100, fade: 1000 });
  player.add(batch(walk), 0);
  let frame = player.frame(0);
  assert.deepEqual([...frame.nodes.keys()], ["a"], "only the start is lit");
  assert.equal(frame.tokens.length, 0);
  // a is lit, then the walker leaves for b after a short pause.
  frame = player.frame(90);
  assert.equal(frame.tokens.length, 1);
  assert.equal(frame.tokens[0].edge, "ab");
  assert.equal(frame.tokens[0].from, "a");
  assert.ok(frame.tokens[0].t > 0 && frame.tokens[0].t < 1, "on its way");
  assert.ok(!frame.nodes.has("b"), "b is not reached yet");
  assert.ok(!frame.edges.has("ab"), "the edge lights once walked");
  frame = player.frame(165);
  assert.ok(frame.nodes.has("b"), "b reached");
  assert.ok(frame.edges.has("ab"));
  assert.equal(frame.tokens[0]?.edge, "bc", "and on to c, without stopping at b again");
  frame = player.frame(400);
  assert.ok(frame.nodes.has("c"));
  assert.equal(frame.tokens.length, 0);
  assert.ok(player.busy(400));
});

test("what was walked fades slowly, brightest first, then goes", () => {
  const player = new WalkPlayer({ step: 100, fastest: 100, fade: 1000 });
  player.add(batch([{ kind: "node", id: "a" }]), 0);
  const levels = [0, 250, 500, 750, 999].map((now) => player.frame(now).nodes.get("a") ?? 0);
  assert.equal(levels[0], 1);
  for (let i = 1; i < levels.length; i++) assert.ok(levels[i] < levels[i - 1], `fading at step ${i}`);
  assert.ok(levels[1] > 0.8, "still bright a while after");
  assert.equal(player.frame(1000).nodes.size, 0);
  assert.ok(!player.busy(1000));
});

test("steps get quicker when many are queued, never quicker than the fastest", () => {
  const player = new WalkPlayer({ step: 300, fastest: 40 });
  assert.equal(player.stepLength(1), 300);
  assert.ok(player.stepLength(40) < 300);
  assert.equal(player.stepLength(10_000), 40);
});

test("walks of different activities play at the same time; one activity's batches play in turn", () => {
  const player = new WalkPlayer({ step: 100, fastest: 100, fade: 5000 });
  const one = (events, id) => ({ activity: { id, source: "query" }, ns: "team", events });
  player.add(one([{ kind: "edge", id: "ab", from: "a", to: "b" }], 1), 0);
  player.add(one([{ kind: "edge", id: "cd", from: "c", to: "d" }], 2), 0);
  player.add(one([{ kind: "edge", id: "bx", from: "b", to: "x" }], 1), 0);
  const frame = player.frame(50);
  assert.deepEqual(frame.tokens.map((token) => token.edge).sort(), ["ab", "cd"], "two walkers at once");
  assert.ok(!frame.tokens.some((token) => token.edge === "bx"), "the second batch waits for the first");
  assert.deepEqual(player.frame(150).tokens.map((token) => token.edge), ["bx"]);
});

test("steps on nodes not drawn are skipped, and a long queue drops its oldest steps", () => {
  const player = new WalkPlayer({ step: 100, fastest: 100, queue: 2 });
  player.add(batch(walk), 0);
  assert.equal(player.dropped, 3);
  const frame = player.frame(0, (id) => id !== "c");
  assert.equal(frame.tokens.length, 0, "b to c is not drawn");
  assert.equal(frame.nodes.size, 0);
  player.clear();
  assert.ok(!player.busy(0));
});

test("the stream's address", () => {
  assert.equal(liveUrl("http://127.0.0.1:7810/", "my team", 64), "http://127.0.0.1:7810/v1/my%20team/live?capacity=64");
  assert.equal(liveUrl("http://h", "t"), "http://h/v1/t/live");
});
