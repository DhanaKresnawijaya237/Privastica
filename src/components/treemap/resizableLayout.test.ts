/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import {
  clampExactAreaTarget,
  solveResizableLayout,
  type BlockResizeTarget,
  type LayoutBlockInput,
  type LayoutBlockRect,
} from "./resizableLayout.ts";

function assertValidTiling(
  items: readonly LayoutBlockInput[],
  rects: readonly LayoutBlockRect[],
  width: number,
  height: number,
  label: string,
) {
  const validItems = items.filter((item) => item.sizeBytes > 0);
  const totalBytes = validItems.reduce((sum, item) => sum + item.sizeBytes, 0);
  const expectedTotalArea = width * height;

  assert.equal(rects.length, validItems.length, `${label}: every positive-size block must be placed`);

  const byId = new Map(validItems.map((item) => [item.id, item]));
  const seen = new Set<number>();
  let actualTotalArea = 0;

  for (const r of rects) {
    assert.ok(!seen.has(r.id), `${label}: duplicate block id ${r.id}`);
    seen.add(r.id);

    // Out-of-bounds checks
    assert.ok(r.x >= -1e-4, `${label}: block ${r.id} x=${r.x} < 0`);
    assert.ok(r.y >= -1e-4, `${label}: block ${r.id} y=${r.y} < 0`);
    assert.ok(r.x + r.w <= width + 1e-4, `${label}: block ${r.id} right=${r.x + r.w} > ${width}`);
    assert.ok(r.y + r.h <= height + 1e-4, `${label}: block ${r.id} bottom=${r.y + r.h} > ${height}`);
    assert.ok(r.w >= 0 && r.h >= 0, `${label}: block ${r.id} negative dimensions`);

    const area = r.w * r.h;
    actualTotalArea += area;

    const item = byId.get(r.id);
    assert.ok(item, `${label}: unknown block id ${r.id}`);
    if (!item) throw new Error(`${label}: unknown block id ${r.id}`);
    const expectedArea = (item.sizeBytes / totalBytes) * expectedTotalArea;
    const relErr = Math.abs(area - expectedArea) / Math.max(1, expectedArea);
    assert.ok(
      relErr < 0.005,
      `${label}: block ${r.id} area=${area.toFixed(3)} expected=${expectedArea.toFixed(3)} relErr=${relErr}`,
    );
  }

  // Total area within 1% tolerance (actually < 0.01%)
  const totalRelErr = Math.abs(actualTotalArea - expectedTotalArea) / expectedTotalArea;
  assert.ok(
    totalRelErr < 0.01,
    `${label}: totalArea=${actualTotalArea.toFixed(3)} expected=${expectedTotalArea.toFixed(3)}`,
  );

  // Zero overlaps between any pair of rectangles
  const eps = 1e-4;
  for (let i = 0; i < rects.length; i++) {
    const a = rects[i];
    for (let j = i + 1; j < rects.length; j++) {
      const b = rects[j];
      const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      assert.ok(
        overlapX <= eps || overlapY <= eps,
        `${label}: overlap between ${a.id} and ${b.id} (${overlapX.toFixed(3)} x ${overlapY.toFixed(3)})`,
      );
    }
  }
}

test("2-block wide, tall, and square viewports preserve exact area with zero overlaps", () => {
  const items: LayoutBlockInput[] = [
    { id: 1, sizeBytes: 700_000 },
    { id: 2, sizeBytes: 300_000 },
  ];

  const viewports: [string, number, number][] = [
    ["wide", 1400, 400],
    ["tall", 420, 1100],
    ["square", 800, 800],
  ];

  for (const [name, w, h] of viewports) {
    // Default layout
    const base = solveResizableLayout(items, w, h, null);
    assertValidTiling(items, base.rects, w, h, `2-block ${name} default`);

    // Drag block 1 very wide (forces S = empty in row mode)
    const wideRes = solveResizableLayout(items, w, h, {
      nodeId: 1,
      orientation: "row",
      targetWidth: w * 0.9,
      targetHeight: (0.7 * w * h) / (w * 0.9),
    });
    assertValidTiling(items, wideRes.rects, w, h, `2-block ${name} wide`);

    // Drag block 1 very tall (forces S = empty in col mode)
    const tallRes = solveResizableLayout(items, w, h, {
      nodeId: 1,
      orientation: "col",
      anchorX: "end",
      anchorY: "end",
      targetWidth: (0.7 * w * h) / (h * 0.9),
      targetHeight: h * 0.9,
    });
    assertValidTiling(items, tallRes.rects, w, h, `2-block ${name} tall`);
  }
});

test("10-block dataset hits near-exact target shape and preserves all block areas across orientations and anchors", () => {
  const items: LayoutBlockInput[] = [
    { id: 1, sizeBytes: 250 },
    { id: 2, sizeBytes: 180 },
    { id: 3, sizeBytes: 140 },
    { id: 4, sizeBytes: 110 },
    { id: 5, sizeBytes: 90 },
    { id: 6, sizeBytes: 75 },
    { id: 7, sizeBytes: 60 },
    { id: 8, sizeBytes: 45 },
    { id: 9, sizeBytes: 30 },
    { id: 10, sizeBytes: 20 },
  ];

  const width = 1000;
  const height = 600;
  const totalBytes = items.reduce((s, i) => s + i.sizeBytes, 0);
  const block1Area = (items[0].sizeBytes / totalBytes) * width * height; // 150_000

  const targets: BlockResizeTarget[] = [
    { nodeId: 1, targetWidth: 600, targetHeight: block1Area / 600, anchorX: "start", anchorY: "start" },
    { nodeId: 1, targetWidth: 300, targetHeight: block1Area / 300, anchorX: "end", anchorY: "start" },
    { nodeId: 1, targetWidth: 920, targetHeight: block1Area / 920, anchorX: "start", anchorY: "end" },
    { nodeId: 4, targetWidth: 450, targetHeight: ((110 / totalBytes) * width * height) / 450, anchorX: "end", anchorY: "end" },
  ];

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    const res = solveResizableLayout(items, width, height, t);
    assertValidTiling(items, res.rects, width, height, `10-block target #${i}`);

    const placed = res.rects.find((r) => r.id === t.nodeId);
    assert.ok(placed, "target block must exist");
    if (!placed) throw new Error("target block must exist");
    // Verify the solver moved the block meaningfully toward the requested width
    const clamped = clampExactAreaTarget(
      (items.find((it) => it.id === t.nodeId)!.sizeBytes / totalBytes) * width * height,
      width,
      height,
      t.targetWidth,
      t.targetHeight,
    );
    assert.ok(
      Math.abs(placed.w - clamped.width) / width < 0.12,
      `target #${i}: placed.w=${placed.w.toFixed(1)} too far from requested ${clamped.width.toFixed(1)}`,
    );
  }
});

test("50-block stress test across wide, tall, and square viewports with exact area and fast runtime", () => {
  // Deterministic Zipf-like distribution of 50 blocks
  const items: LayoutBlockInput[] = Array.from({ length: 50 }, (_, idx) => ({
    id: idx + 1,
    sizeBytes: Math.round(1_000_000 / Math.pow(idx + 1, 1.15)) + 5_000,
  }));

  const viewports: [string, number, number][] = [
    ["wide", 1440, 480],
    ["tall", 480, 1280],
    ["square", 900, 900],
  ];

  const totalBytes = items.reduce((s, i) => s + i.sizeBytes, 0);

  for (const [name, w, h] of viewports) {
    const area1 = (items[0].sizeBytes / totalBytes) * w * h;
    const area12 = (items[11].sizeBytes / totalBytes) * w * h;

    const t0 = performance.now();
    const res1 = solveResizableLayout(items, w, h, {
      nodeId: 1,
      targetWidth: w * 0.72,
      targetHeight: area1 / (w * 0.72),
    });
    const res2 = solveResizableLayout(items, w, h, {
      nodeId: 12,
      anchorX: "end",
      anchorY: "end",
      targetWidth: Math.max(80, Math.sqrt(area12) * 1.8),
      targetHeight: area12 / Math.max(80, Math.sqrt(area12) * 1.8),
    });
    const elapsedMs = performance.now() - t0;

    assertValidTiling(items, res1.rects, w, h, `50-block ${name} large-target`);
    assertValidTiling(items, res2.rects, w, h, `50-block ${name} mid-target`);
    assert.ok(elapsedMs < 25, `50-block ${name} took ${elapsedMs.toFixed(2)}ms (expected fast interactive solve)`);
  }
});

test("edge cases: empty S (full width), full S (full height), tiny block, and unknown target id", () => {
  const items: LayoutBlockInput[] = [
    { id: 10, sizeBytes: 500 },
    { id: 20, sizeBytes: 300 },
    { id: 30, sizeBytes: 199 },
    { id: 40, sizeBytes: 1 },
  ];
  const width = 1000;
  const height = 500;

  // Request full width for block 10 -> S = empty
  const fullW = solveResizableLayout(items, width, height, {
    nodeId: 10,
    targetWidth: width,
    targetHeight: 250,
  });
  assertValidTiling(items, fullW.rects, width, height, "edge full-width");

  // Request full height for block 10 -> S = all or col S = empty
  const fullH = solveResizableLayout(items, width, height, {
    nodeId: 10,
    targetWidth: 500,
    targetHeight: height,
  });
  assertValidTiling(items, fullH.rects, width, height, "edge full-height");

  // Tiny block (0.1% of area)
  const tiny = solveResizableLayout(items, width, height, {
    nodeId: 40,
    targetWidth: 100,
    targetHeight: 5,
  });
  assertValidTiling(items, tiny.rects, width, height, "edge tiny-block");

  // Unknown nodeId falls back cleanly
  const fallback = solveResizableLayout(items, width, height, {
    nodeId: 9999,
    targetWidth: 300,
    targetHeight: 300,
  });
  assertValidTiling(items, fallback.rects, width, height, "edge unknown-id");
  assert.equal(fallback.chosenOrientation, null);
});

test("clampExactAreaTarget strictly preserves blockArea and stays inside canvas", () => {
  const cases = [
    { area: 120_000, w: 1000, h: 600, reqW: 5000, reqH: 20 },
    { area: 120_000, w: 1000, h: 600, reqW: 10, reqH: 5000 },
    { area: 570_000, w: 1000, h: 600, reqW: 990, reqH: 580 }, // 95% of viewport
    { area: 400, w: 1000, h: 600, reqW: 80, reqH: 5 }, // tiny block < 56*40
  ];

  for (const c of cases) {
    const out = clampExactAreaTarget(c.area, c.w, c.h, c.reqW, c.reqH);
    assert.ok(out.width > 0 && out.width <= c.w + 1e-6);
    assert.ok(out.height > 0 && out.height <= c.h + 1e-6);
    assert.ok(Math.abs(out.width * out.height - c.area) / c.area < 1e-6);
  }
});
