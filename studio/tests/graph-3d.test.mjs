import assert from "node:assert/strict";
import { test } from "node:test";

import { focal, layoutStep, project, sphereOf } from "../src/graph/engine3d.ts";

const camera = (over = {}) => ({ yaw: 0, pitch: 0, distance: 500, target: { x: 0, y: 0, z: 0 }, ...over });

test("the point looked at lands at the center of the screen", () => {
  const p = project({ x: 0, y: 0, z: 0 }, camera({ yaw: 1.1, pitch: -0.4 }), 400, 300, focal(600));
  assert.ok(p);
  assert.ok(Math.abs(p.x - 400) < 1e-9 && Math.abs(p.y - 300) < 1e-9);
  assert.equal(p.depth, 500);
});

test("nearer points are drawn larger and farther ones smaller", () => {
  const f = focal(600);
  const near = project({ x: 10, y: 0, z: -200 }, camera(), 0, 0, f);
  const far = project({ x: 10, y: 0, z: 200 }, camera(), 0, 0, f);
  assert.ok(near && far);
  assert.ok(near.scale > far.scale);
  assert.ok(near.depth < far.depth);
  assert.ok(Math.abs(near.x) > Math.abs(far.x));
});

test("turning the camera half way round mirrors the picture", () => {
  const f = focal(600);
  const front = project({ x: 50, y: 0, z: 0 }, camera(), 0, 0, f);
  const back = project({ x: 50, y: 0, z: 0 }, camera({ yaw: Math.PI }), 0, 0, f);
  assert.ok(front && back);
  assert.ok(Math.abs(front.x + back.x) < 1e-9);
});

test("points behind the camera are not drawn", () => {
  assert.equal(project({ x: 0, y: 0, z: -600 }, camera(), 0, 0, focal(600)), null);
});

const body = (id, x, y, z) => ({ id, size: 10, x, y, z, vx: 0, vy: 0, vz: 0, pinned: false });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

test("unlinked bodies push apart and linked ones settle near each other", () => {
  const bodies = [body("a", 0, 0, 0), body("b", 5, 0, 0), body("c", 0, 5, 1), body("d", 400, 300, -200)];
  const links = [
    [0, 1],
    [1, 2],
  ];
  let alpha = 1;
  for (let i = 0; i < 400; i++) {
    layoutStep(bodies, links, alpha);
    alpha *= 0.99;
  }
  for (const b of bodies) assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z));
  assert.ok(distance(bodies[0], bodies[1]) > 20, "linked bodies do not overlap");
  assert.ok(distance(bodies[0], bodies[1]) < 250, "linked bodies stay close");
});

test("the layout uses the third dimension", () => {
  const bodies = Array.from({ length: 30 }, (_, i) => body(String(i), Math.cos(i) * 50, Math.sin(i) * 50, (i % 3) - 1));
  const links = bodies.slice(1).map((_, i) => [i, i + 1]);
  let alpha = 1;
  for (let i = 0; i < 300; i++) {
    layoutStep(bodies, links, alpha);
    alpha *= 0.99;
  }
  const zs = bodies.map((b) => b.z);
  assert.ok(Math.max(...zs) - Math.min(...zs) > 40, "bodies spread along z too");
});

test("pinned bodies stay where they are", () => {
  const bodies = [body("a", 0, 0, 0), body("b", 3, 0, 0)];
  bodies[0].pinned = true;
  for (let i = 0; i < 50; i++) layoutStep(bodies, [], 1);
  assert.deepEqual([bodies[0].x, bodies[0].y, bodies[0].z], [0, 0, 0]);
  assert.ok(bodies[1].x > 3);
});

test("a bounding sphere holds every point", () => {
  const points = [
    { x: -10, y: 0, z: 0 },
    { x: 10, y: 0, z: 0 },
    { x: 0, y: 100, z: 0 },
  ];
  const sphere = sphereOf(points);
  assert.ok(sphere);
  for (const p of points) assert.ok(Math.hypot(p.x - sphere.center.x, p.y - sphere.center.y, p.z - sphere.center.z) <= sphere.radius + 1e-9);
  assert.equal(sphereOf([]), null);
});
