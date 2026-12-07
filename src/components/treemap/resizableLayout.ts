import { hierarchy, treemap, treemapSquarify } from "d3-hierarchy";

export interface LayoutBlockInput {
  id: number;
  sizeBytes: number;
}

export interface LayoutBlockRect {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type StripOrientation = "row" | "col";
export type StripAnchor = "start" | "end";

export interface BlockResizeTarget {
  nodeId: number;
  orientation?: StripOrientation;
  anchorX?: StripAnchor;
  anchorY?: StripAnchor;
  targetWidth: number;
  targetHeight: number;
}

export interface ExactAreaDimensions {
  width: number;
  height: number;
}

interface HierarchyDatum {
  id: number;
  sizeBytes?: number;
  children?: LayoutBlockInput[];
}

const EPS = 1e-6;
const MITM_LIMIT = 14;

/**
 * Exact-area squarified treemap layout over [ox, ox + width] x [oy, oy + height].
 * Uses unrounded coordinates and zero internal padding so total area and per-block
 * area ratios match sizeBytes / totalBytes with floating-point precision.
 */
export function squarifyExact(
  items: readonly LayoutBlockInput[],
  ox: number,
  oy: number,
  width: number,
  height: number,
): LayoutBlockRect[] {
  const valid = items.filter((item) => item.sizeBytes > 0);
  if (valid.length === 0 || width <= EPS || height <= EPS) return [];
  if (valid.length === 1) {
    return [{ id: valid[0].id, x: ox, y: oy, w: width, h: height }];
  }

  const rootDatum: HierarchyDatum = { id: -1, children: valid };
  const root = hierarchy<HierarchyDatum>(
    rootDatum,
    (d) => (d.children ? d.children.map((item) => ({ id: item.id, sizeBytes: item.sizeBytes })) : undefined),
  )
    .sum((d) => d.sizeBytes ?? 0)
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));

  const layout = treemap<HierarchyDatum>()
    .tile(treemapSquarify)
    .size([width, height])
    .round(false)
    .paddingOuter(0)
    .paddingInner(0)(root);

  const out: LayoutBlockRect[] = [];
  for (const leaf of layout.leaves()) {
    const w = Math.max(0, leaf.x1 - leaf.x0);
    const h = Math.max(0, leaf.y1 - leaf.y0);
    out.push({
      id: leaf.data.id,
      x: ox + leaf.x0,
      y: oy + leaf.y0,
      w,
      h,
    });
  }
  return out;
}

/**
 * Clamp a cursor-requested (targetWidth, targetHeight) for a block of exact area
 * `blockArea` so that `width * height === blockArea`, both stay inside the canvas,
 * and ergonomic minimums [56, W * 0.92] x [40, H * 0.92] are respected whenever
 * geometrically feasible.
 */
export function clampExactAreaTarget(
  blockArea: number,
  canvasWidth: number,
  canvasHeight: number,
  requestedWidth: number,
  requestedHeight: number,
  primaryAxis: "w" | "h" = "w",
): ExactAreaDimensions {
  const safeW = Math.max(EPS, canvasWidth);
  const safeH = Math.max(EPS, canvasHeight);
  const clampedArea = Math.max(EPS, Math.min(blockArea, safeW * safeH));

  const absMinW = clampedArea / safeH;
  const absMaxW = safeW;

  const prefMinW = Math.min(56, safeW);
  const prefMaxW = Math.min(safeW, Math.max(prefMinW, safeW * 0.92));
  const prefMinH = Math.min(40, safeH);
  const prefMaxH = Math.min(safeH, Math.max(prefMinH, safeH * 0.92));

  const ergMinW = Math.max(absMinW, prefMinW, clampedArea / Math.max(EPS, prefMaxH));
  const ergMaxW = Math.min(absMaxW, prefMaxW, clampedArea / Math.max(EPS, prefMinH));

  const rawW = primaryAxis === "h"
    ? clampedArea / Math.max(EPS, requestedHeight)
    : Math.max(EPS, requestedWidth);

  let finalW: number;
  if (ergMinW <= ergMaxW + EPS) {
    finalW = Math.max(ergMinW, Math.min(ergMaxW, rawW));
  } else {
    // Block is either too small (< 56*40) or too large (> 92% of viewport) for ergonomic bounds;
    // clamp strictly to geometric feasibility so w * h === blockArea and stays inside canvas.
    finalW = Math.max(absMinW, Math.min(absMaxW, rawW));
  }

  finalW = Math.max(absMinW, Math.min(absMaxW, finalW));
  const finalH = clampedArea / finalW;
  return { width: finalW, height: finalH };
}

interface SubsetResult {
  included: LayoutBlockInput[];
  excluded: LayoutBlockInput[];
  sum: number;
}

function enumerateHalf(items: readonly LayoutBlockInput[]): { sum: number; mask: number }[] {
  const count = 1 << items.length;
  const out = new Array<{ sum: number; mask: number }>(count);
  out[0] = { sum: 0, mask: 0 };
  for (let bit = 0; bit < items.length; bit++) {
    const step = 1 << bit;
    const val = items[bit].sizeBytes;
    for (let i = 0; i < step; i++) {
      out[step + i] = {
        sum: out[i].sum + val,
        mask: out[i].mask | step,
      };
    }
  }
  return out;
}

/**
 * Fast (< 0.5 ms) subset-sum approximation:
 * - Globally optimal via meet-in-the-middle for <= 14 items.
 * - For > 14 items, runs meet-in-the-middle on the 14 largest items, tops off
 *   the best under-target subset greedily with the smaller tail items, and
 *   compares against a full greedy pass as well as empty/full boundary sets.
 */
function findBestSubset(othersSortedDesc: readonly LayoutBlockInput[], desiredSum: number): SubsetResult {
  const n = othersSortedDesc.length;
  if (n === 0 || desiredSum <= EPS) {
    return { included: [], excluded: [...othersSortedDesc], sum: 0 };
  }

  let totalAll = 0;
  for (let i = 0; i < n; i++) totalAll += othersSortedDesc[i].sizeBytes;
  if (desiredSum >= totalAll - EPS) {
    return { included: [...othersSortedDesc], excluded: [], sum: totalAll };
  }

  const headCount = Math.min(MITM_LIMIT, n);
  const head = othersSortedDesc.slice(0, headCount);
  const tail = othersSortedDesc.slice(headCount);

  const mid = headCount >> 1;
  const leftArr = enumerateHalf(head.slice(0, mid));
  const rightArr = enumerateHalf(head.slice(mid));
  rightArr.sort((a, b) => a.sum - b.sum);

  let bestDiff = desiredSum; // empty set baseline
  let bestSum = 0;
  let bestHeadMask = 0;

  // Also track the best head subset with sum <= desiredSum so tail items can fill the residual
  let bestUnderSum = 0;
  let bestUnderMask = 0;

  if (Math.abs(totalAll - desiredSum) < bestDiff) {
    bestDiff = Math.abs(totalAll - desiredSum);
    bestSum = totalAll;
    bestHeadMask = -1; // sentinel meaning "all items"
  }

  for (let i = 0; i < leftArr.length; i++) {
    const l = leftArr[i];
    const rem = desiredSum - l.sum;

    // Binary search rightArr for first entry with sum >= rem
    let lo = 0;
    let hi = rightArr.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (rightArr[m].sum < rem) lo = m + 1;
      else hi = m;
    }

    // Check candidate at lo (>= rem)
    if (lo < rightArr.length) {
      const r = rightArr[lo];
      const s = l.sum + r.sum;
      const diff = Math.abs(s - desiredSum);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestSum = s;
        bestHeadMask = l.mask | (r.mask << mid);
      }
    }

    // Check candidate at lo - 1 (< rem, so s <= desiredSum)
    if (lo > 0) {
      const r = rightArr[lo - 1];
      const s = l.sum + r.sum;
      const diff = Math.abs(s - desiredSum);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestSum = s;
        bestHeadMask = l.mask | (r.mask << mid);
      }
      if (s <= desiredSum && s > bestUnderSum) {
        bestUnderSum = s;
        bestUnderMask = l.mask | (r.mask << mid);
      }
    }
  }

  // Build candidate 1: MITM best head (+ greedy tail if applicable)
  let bestFlags = new Uint8Array(n);
  if (bestHeadMask === -1) {
    bestFlags.fill(1);
  } else {
    for (let bit = 0; bit < headCount; bit++) {
      if ((bestHeadMask & (1 << bit)) !== 0) bestFlags[bit] = 1;
    }
  }

  // Candidate 2: bestUnderMask + greedy fill from tail items
  if (tail.length > 0) {
    const candFlags = new Uint8Array(n);
    for (let bit = 0; bit < headCount; bit++) {
      if ((bestUnderMask & (1 << bit)) !== 0) candFlags[bit] = 1;
    }
    let curSum = bestUnderSum;
    for (let j = 0; j < tail.length; j++) {
      const val = tail[j].sizeBytes;
      if (curSum + val <= desiredSum) {
        curSum += val;
        candFlags[headCount + j] = 1;
      } else if (Math.abs(curSum + val - desiredSum) < Math.abs(curSum - desiredSum)) {
        curSum += val;
        candFlags[headCount + j] = 1;
        break;
      }
    }
    const candDiff = Math.abs(curSum - desiredSum);
    if (candDiff < bestDiff) {
      bestDiff = candDiff;
      bestSum = curSum;
      bestFlags = candFlags;
    }

    // Candidate 3: pure greedy pass over all items descending
    const greedyFlags = new Uint8Array(n);
    let greedySum = 0;
    for (let i = 0; i < n; i++) {
      const val = othersSortedDesc[i].sizeBytes;
      if (greedySum + val <= desiredSum) {
        greedySum += val;
        greedyFlags[i] = 1;
      }
    }
    const greedyDiff = Math.abs(greedySum - desiredSum);
    if (greedyDiff < bestDiff) {
      bestDiff = greedyDiff;
      bestSum = greedySum;
      bestFlags = greedyFlags;
    }
  }

  const included: LayoutBlockInput[] = [];
  const excluded: LayoutBlockInput[] = [];
  for (let i = 0; i < n; i++) {
    if (bestFlags[i] === 1) included.push(othersSortedDesc[i]);
    else excluded.push(othersSortedDesc[i]);
  }
  return { included, excluded, sum: bestSum };
}

export interface ResizableLayoutResult {
  rects: LayoutBlockRect[];
  chosenOrientation: StripOrientation | null;
}

/**
 * Dual-Strip Subset-Sum Area-Preserving Solver.
 *
 * When `target` is null or its `nodeId` is not present, falls back to exact
 * squarified layout. Otherwise places the target block `T` in either a horizontal
 * primary strip (`row`) or vertical primary strip (`col`) alongside an optimal
 * subset `S` of sibling blocks so that:
 *   1. Every block's rendered area equals (sizeBytes / totalBytes) * width * height.
 *   2. Total rendered area equals width * height with zero overlaps and zero gaps.
 *   3. `T`'s resulting (w, h) matches the user's dragged target shape as closely as possible.
 */
export function solveResizableLayout(
  items: readonly LayoutBlockInput[],
  width: number,
  height: number,
  target: BlockResizeTarget | null,
  ox = 0,
  oy = 0,
): ResizableLayoutResult {
  const valid = items.filter((item) => item.sizeBytes > 0);
  if (valid.length === 0 || width <= EPS || height <= EPS) {
    return { rects: [], chosenOrientation: null };
  }
  if (valid.length === 1 || !target) {
    return {
      rects: squarifyExact(valid, ox, oy, width, height),
      chosenOrientation: null,
    };
  }

  const targetItem = valid.find((item) => item.id === target.nodeId);
  if (!targetItem) {
    return {
      rects: squarifyExact(valid, ox, oy, width, height),
      chosenOrientation: null,
    };
  }

  const totalSize = valid.reduce((sum, item) => sum + item.sizeBytes, 0);
  const viewportArea = width * height;
  const targetArea = (targetItem.sizeBytes / totalSize) * viewportArea;

  const primaryAxis = target.orientation === "row" ? "h" : "w";
  const clamped = clampExactAreaTarget(
    targetArea,
    width,
    height,
    target.targetWidth,
    target.targetHeight,
    primaryAxis,
  );

  const others = valid
    .filter((item) => item.id !== targetItem.id)
    .sort((a, b) => b.sizeBytes - a.sizeBytes);

  // Candidate A: Horizontal Primary Strip (row)
  // H_strip = ((size_T + size_S) / totalSize) * height
  // W_T     = (size_T / (size_T + size_S)) * width
  const desiredSRow = Math.max(0, (clamped.height / height) * totalSize - targetItem.sizeBytes);
  const subsetRow = findBestSubset(others, desiredSRow);
  const stripSizeRow = targetItem.sizeBytes + subsetRow.sum;
  const rowH = (stripSizeRow / totalSize) * height;
  const rowW = (targetItem.sizeBytes / stripSizeRow) * width;
  const rowErr = ((rowW - clamped.width) / width) ** 2 + ((rowH - clamped.height) / height) ** 2;

  // Candidate B: Vertical Primary Strip (col)
  // W_strip = ((size_T + size_S) / totalSize) * width
  // H_T     = (size_T / (size_T + size_S)) * height
  const desiredSCol = Math.max(0, (clamped.width / width) * totalSize - targetItem.sizeBytes);
  const subsetCol = findBestSubset(others, desiredSCol);
  const stripSizeCol = targetItem.sizeBytes + subsetCol.sum;
  const colW = (stripSizeCol / totalSize) * width;
  const colH = (targetItem.sizeBytes / stripSizeCol) * height;
  const colErr = ((colW - clamped.width) / width) ** 2 + ((colH - clamped.height) / height) ** 2;

  const chooseRow = Math.abs(rowErr - colErr) <= 1e-12
    ? target.orientation !== "col"
    : rowErr < colErr;

  const anchorX: StripAnchor = target.anchorX ?? "start";
  const anchorY: StripAnchor = target.anchorY ?? "start";
  const rects: LayoutBlockRect[] = [];

  if (chooseRow) {
    const stripY = anchorY === "end" ? oy + (height - rowH) : oy;
    const restY = anchorY === "end" ? oy : oy + rowH;
    const restH = Math.max(0, height - rowH);

    const targetX = anchorX === "end" ? ox + (width - rowW) : ox;
    const siblingX = anchorX === "end" ? ox : ox + rowW;
    const siblingW = Math.max(0, width - rowW);

    rects.push({ id: targetItem.id, x: targetX, y: stripY, w: rowW, h: rowH });

    if (subsetRow.included.length > 0 && siblingW > EPS && rowH > EPS) {
      rects.push(...squarifyExact(subsetRow.included, siblingX, stripY, siblingW, rowH));
    }
    if (subsetRow.excluded.length > 0 && width > EPS && restH > EPS) {
      rects.push(...squarifyExact(subsetRow.excluded, ox, restY, width, restH));
    }

    return { rects, chosenOrientation: "row" };
  }

  const stripX = anchorX === "end" ? ox + (width - colW) : ox;
  const restX = anchorX === "end" ? ox : ox + colW;
  const restW = Math.max(0, width - colW);

  const targetY = anchorY === "end" ? oy + (height - colH) : oy;
  const siblingY = anchorY === "end" ? oy : oy + colH;
  const siblingH = Math.max(0, height - colH);

  rects.push({ id: targetItem.id, x: stripX, y: targetY, w: colW, h: colH });

  if (subsetCol.included.length > 0 && colW > EPS && siblingH > EPS) {
    rects.push(...squarifyExact(subsetCol.included, stripX, siblingY, colW, siblingH));
  }
  if (subsetCol.excluded.length > 0 && restW > EPS && height > EPS) {
    rects.push(...squarifyExact(subsetCol.excluded, restX, oy, restW, height));
  }

  return { rects, chosenOrientation: "col" };
}
