import assert from "node:assert/strict";
import { test } from "node:test";

import { WalkPlayer, hyperLink, liveUrl, made, parseEvents, walked, whoOf } from "../src/live.ts";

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
  assert.deepEqual(walked(batch(walk)), { nodes: ["a", "b", "c"], edges: ["ab", "bc"], hyperedges: [] });
  const hyper = batch([
    { kind: "hyper", id: "h", node: "a" },
    { kind: "hyper", id: "h", node: "b" },
    { kind: "new_node", id: "n" },
    { kind: "new_edge", id: "na", from: "n", to: "a" },
  ]);
  assert.deepEqual(walked(hyper), { nodes: ["a", "b", "n"], edges: ["na"], hyperedges: ["h"] });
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

test("who a batch is: the agent, else the account", () => {
  assert.equal(whoOf({ activity: { id: 1, source: "tool:recall", by: "ana", agent: "codex" }, ns: "t", events: [] }), "codex");
  assert.equal(whoOf({ activity: { id: 1, source: "query", by: "ana" }, ns: "t", events: [] }), "ana");
  assert.equal(whoOf({ ns: "t", events: [] }), undefined);
});

test("what a batch made: nodes, facts and hyperedges (one per hyperedge, not per participant)", () => {
  const events = [
    { kind: "new_node", id: "n" },
    { kind: "new_edge", id: "na", from: "n", to: "a" },
    { kind: "new_hyper", id: "h", node: "n" },
    { kind: "new_hyper", id: "h", node: "a" },
    { kind: "node", id: "a" },
  ];
  assert.deepEqual(made(batch(events)), { nodes: 1, edges: 1, hyperedges: 1 });
});

test("a hyperedge read is walked from its node to each participant", () => {
  const player = new WalkPlayer({ step: 100, fastest: 100, fade: 1000 });
  player.add(batch([{ kind: "hyper", id: "h", node: "a" }, { kind: "hyper", id: "h", node: "b" }]), 0);
  let frame = player.frame(50);
  assert.ok(frame.nodes.has("hyperedge:h"), "the hyperedge's node lights first");
  assert.equal(frame.tokens[0].from, "hyperedge:h");
  assert.equal(frame.tokens[0].to, "a");
  assert.equal(frame.tokens[0].edge, hyperLink("h", "a"));
  assert.equal(frame.tokens[0].made, false);
  frame = player.frame(150);
  assert.ok(frame.edges.has(hyperLink("h", "a")));
  assert.equal(frame.tokens[0].to, "b");
});

test("what a write makes plays as it was made: the node is born, then its connections grow, slower than a walk", () => {
  const player = new WalkPlayer({ step: 100, fastest: 100, fade: 1000 });
  const write = { activity: { id: 7, source: "tool:remember", agent: "grok" }, ns: "team", events: [
    { kind: "new_node", id: "n" },
    { kind: "new_edge", id: "na", from: "n", to: "a" },
    { kind: "new_hyper", id: "h", node: "a" },
  ] };
  player.add(write, 0);
  let frame = player.frame(0);
  assert.equal(frame.born.get("n"), 1, "born now");
  assert.ok(frame.nodes.has("n"));
  frame = player.frame(200);
  assert.ok(frame.born.get("n") < 1, "the ring spreads and fades");
  assert.equal(frame.tokens.length, 1);
  const token = frame.tokens[0];
  assert.equal(token.edge, "na");
  assert.equal(token.made, true);
  assert.equal(token.who, "grok", "whose work it is");
  assert.ok(token.t > 0 && token.t < 0.5, "a connection made takes two steps to draw");
  frame = player.frame(360);
  assert.ok(frame.edges.has("na"), "drawn once made");
  assert.equal(frame.tokens[0]?.from, "hyperedge:h");
  assert.equal(frame.tokens[0]?.made, true);
  assert.ok(player.busy(400));
  player.frame(5000);
  assert.ok(!player.busy(5000), "all made and faded");
});

test("a kind this Studio does not know is skipped", () => {
  const player = new WalkPlayer({ step: 100, fastest: 100 });
  player.add(batch([{ kind: "something_new", id: "x" }, { kind: "node", id: "a" }]), 0);
  assert.deepEqual([...player.frame(0).nodes.keys()], ["a"]);
});

test("the stream's address", () => {
  assert.equal(liveUrl("http://127.0.0.1:7810/", "my team", 64), "http://127.0.0.1:7810/v1/my%20team/live?capacity=64");
  assert.equal(liveUrl("http://h", "t"), "http://h/v1/t/live");
});
