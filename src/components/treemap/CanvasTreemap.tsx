import { hierarchy, treemap, treemapSquarify } from "d3-hierarchy";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import type { FileCategory, StorageNode } from "../../contracts/storage";
import type { DepthMode } from "../../stores/storageStore";
import { categories, formatAge, formatBytes, formatCount, formatShare, isSmallFilesGroup } from "./colors";
import {
  clampExactAreaTarget,
  solveResizableLayout,
  type BlockResizeTarget,
  type StripAnchor,
} from "./resizableLayout";

interface Rect {
  node: StorageNode;
  header: boolean;
  depth: number;
  x: number;
  y: number;
  w: number;
  h: number;
  rawX: number;
  rawY: number;
  rawW: number;
  rawH: number;
}

type ResizeEdge = "left" | "right" | "top" | "bottom";

interface EdgeHit {
  rect: Rect;
  edge: ResizeEdge;
}

interface DragState {
  pointerId: number;
  nodeId: number;
  edge: ResizeEdge;
  origRawX: number;
  origRawY: number;
  origRawW: number;
  origRawH: number;
  blockArea: number;
  anchorX: StripAnchor;
  anchorY: StripAnchor;
}

interface GuidePreview {
  x: number;
  y: number;
  w: number;
  h: number;
  edge: ResizeEdge;
}

interface Props {
  root: StorageNode;
  nodes: ReadonlyMap<number, StorageNode>;
  selectedIds: number[];
  hoveredNodeId: number | null;
  excludedIds: number[];
  category: FileCategory | null;
  query: string;
  searchMatchIds: ReadonlySet<number> | null;
  depthMode: DepthMode;
  driveBytes: number;
  compact?: boolean;
  customLayoutTarget?: BlockResizeTarget | null;
  onCustomLayoutChange?: (target: BlockResizeTarget | null) => void;
  getPath: (node: StorageNode) => string | null;
  onSelect: (node: StorageNode | null) => void;
  onToggleSelect: (node: StorageNode) => void;
  onHover: (id: number | null) => void;
  onOpen: (id: number) => void;
  onUp: () => void;
  onContextMenu: (node: StorageNode, clientX: number, clientY: number) => void;
}

const TILE_LIMIT = 500;
const HEADER_HEIGHT = 22;
const INNER_PAD = 3;
const TILE_HALF_GAP = 2; // 4px inset gap between adjacent top-level tiles
const TILE_RADIUS = 6;
const TRANSITION_MS = 160;
const EDGE_HIT_PX = 7;
const MIN_RESIZE_W = 64;
const MIN_RESIZE_H = 44;

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function getVisibleChildren(
  node: StorageNode,
  nodes: ReadonlyMap<number, StorageNode>,
  excluded: ReadonlySet<number>,
  limit: number,
): StorageNode[] {
  const out: StorageNode[] = [];
  for (const id of node.childrenIds) {
    if (excluded.has(id)) continue;
    const child = nodes.get(id);
    if (child && child.sizeBytes > 0) out.push(child);
    if (out.length === limit) break;
  }
  return out;
}

function squarifyLevel(
  items: StorageNode[],
  ox: number,
  oy: number,
  width: number,
  height: number,
  paddingOuter: number,
  paddingInner: number,
): { node: StorageNode; x: number; y: number; w: number; h: number; rawX: number; rawY: number; rawW: number; rawH: number }[] {
  if (!items.length || width < 4 || height < 4) return [];
  const rootDatum = { id: -1, children: items };
  const tree = hierarchy<{ id: number; node?: StorageNode; children?: StorageNode[] }>(
    rootDatum,
    (d) => (d.children ? d.children.map((node) => ({ id: node.id, node })) : undefined),
  )
    .sum((d) => d.node?.sizeBytes ?? 0)
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));

  const layoutTree = treemap<{ id: number; node?: StorageNode; children?: StorageNode[] }>()
    .tile(treemapSquarify)
    .size([width, height])
    .round(true)
    .paddingOuter(paddingOuter)
    .paddingInner(paddingInner)(tree);

  const out: { node: StorageNode; x: number; y: number; w: number; h: number; rawX: number; rawY: number; rawW: number; rawH: number }[] = [];
  for (const leaf of layoutTree.leaves()) {
    const node = leaf.data.node;
    if (!node) continue;
    const w = leaf.x1 - leaf.x0;
    const h = leaf.y1 - leaf.y0;
    if (w >= 2 && h >= 2) {
      const rx = ox + leaf.x0;
      const ry = oy + leaf.y0;
      out.push({ node, x: rx, y: ry, w, h, rawX: rx, rawY: ry, rawW: w, rawH: h });
    }
  }
  return out;
}

function computeAdaptiveLayout(
  root: StorageNode,
  nodes: ReadonlyMap<number, StorageNode>,
  excluded: ReadonlySet<number>,
  depthMode: DepthMode,
  width: number,
  height: number,
  customLayoutTarget: BlockResizeTarget | null,
): Rect[] {
  if (width <= 0 || height <= 0) return [];
  const viewportArea = width * height;
  const maxDepth = depthMode === "auto" ? 3 : depthMode;
  const rects: Rect[] = [];
  let budget = TILE_LIMIT;

  function expand(parent: StorageNode, ox: number, oy: number, w: number, h: number, depth: number) {
    if (budget <= 0) return;
    const children = getVisibleChildren(parent, nodes, excluded, budget);
    if (!children.length) return;

    let placed: {
      node: StorageNode;
      x: number;
      y: number;
      w: number;
      h: number;
      rawX: number;
      rawY: number;
      rawW: number;
      rawH: number;
    }[];

    if (depth === 1) {
      const byId = new Map(children.map((child) => [child.id, child]));
      const solved = solveResizableLayout(
        children.map((child) => ({ id: child.id, sizeBytes: child.sizeBytes })),
        w,
        h,
        customLayoutTarget,
        ox,
        oy,
      );
      placed = [];
      for (const r of solved.rects) {
        const node = byId.get(r.id);
        if (!node) continue;
        const insetX = r.w > TILE_HALF_GAP * 2 + 2 ? TILE_HALF_GAP : 0;
        const insetY = r.h > TILE_HALF_GAP * 2 + 2 ? TILE_HALF_GAP : 0;
        const vw = r.w - insetX * 2;
        const vh = r.h - insetY * 2;
        if (vw >= 2 && vh >= 2) {
          placed.push({
            node,
            x: r.x + insetX,
            y: r.y + insetY,
            w: vw,
            h: vh,
            rawX: r.x,
            rawY: r.y,
            rawW: r.w,
            rawH: r.h,
          });
        }
      }
    } else {
      placed = squarifyLevel(children, ox, oy, w, h, 2, 4);
    }

    budget -= placed.length;

    for (const item of placed) {
      const canHaveChildren =
        depth < maxDepth
        && item.node.isDir
        && !isSmallFilesGroup(item.node.name)
        && item.node.childrenIds.length > 0
        && budget > 0;

      let shouldExpand = false;
      if (canHaveChildren) {
        if (depthMode === "auto") {
          const areaRatio = (item.w * item.h) / viewportArea;
          shouldExpand = item.w >= 170 && item.h >= 105 && areaRatio >= 0.035;
        } else {
          shouldExpand = item.w >= 96 && item.h >= 60;
        }
      }

      const childNodes = shouldExpand ? getVisibleChildren(item.node, nodes, excluded, budget) : [];
      const isHeader = shouldExpand && childNodes.length > 0;

      rects.push({
        node: item.node,
        header: isHeader,
        depth,
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
        rawX: item.rawX,
        rawY: item.rawY,
        rawW: item.rawW,
        rawH: item.rawH,
      });

      if (isHeader) {
        expand(
          item.node,
          item.x + INNER_PAD,
          item.y + HEADER_HEIGHT,
          item.w - INNER_PAD * 2,
          item.h - HEADER_HEIGHT - INNER_PAD,
          depth + 1,
        );
      }
    }
  }

  expand(root, 0, 0, width, height, 1);
  return rects;
}

function outline(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, inset = 0, radius = TILE_RADIUS) {
  const rw = Math.max(0, w - 2 * inset);
  const rh = Math.max(0, h - 2 * inset);
  const r = Math.min(radius, rw / 2, rh / 2);
  ctx.beginPath();
  ctx.roundRect(x + inset, y + inset, rw, rh, r);
}

function fitText(ctx: CanvasRenderingContext2D, label: string, available: number): string {
  if (available <= 6) return "";
  if (ctx.measureText(label).width <= available) return label;
  const characters = Array.from(label);
  let left = 0;
  let right = characters.length;
  while (left < right) {
    const mid = Math.ceil((left + right) / 2);
    if (ctx.measureText(`${characters.slice(0, mid).join("")}…`).width <= available) left = mid;
    else right = mid - 1;
  }
  return left > 0 ? `${characters.slice(0, left).join("")}…` : "";
}

function paintTile(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  category: FileCategory | null,
  query: string,
  searchMatchIds: ReadonlySet<number> | null,
  lifted = false,
) {
  const { node, header, x, y, w, h } = rect;
  if (w < 2 || h < 2) return;
  const { fill, accent } = categories[node.category];

  const categoryMatches = !category || node.category === category;
  const searchActive = Boolean(query);
  const queryMatches = !searchActive
    || node.name.toLowerCase().includes(query)
    || Boolean(searchMatchIds?.has(node.id));
  const matches = categoryMatches && queryMatches;

  const baseOpacity = matches ? 1 : searchActive ? 0.18 : 0.24;

  ctx.save();
  ctx.globalAlpha = header ? baseOpacity * 0.56 : baseOpacity;
  outline(ctx, x, y, w, h, 0, TILE_RADIUS);
  ctx.fillStyle = fill;
  ctx.fill();

  // Subtle tonal depth cushion gradient (borderless, no harsh stroke)
  if (w >= 14 && h >= 14) {
    const grad = ctx.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, lifted ? "rgba(255, 255, 255, 0.12)" : "rgba(255, 255, 255, 0.06)");
    grad.addColorStop(0.45, lifted ? "rgba(255, 255, 255, 0.03)" : "rgba(255, 255, 255, 0.0)");
    grad.addColorStop(1, "rgba(0, 0, 0, 0.16)");
    ctx.fillStyle = grad;
    ctx.fill();
  }

  ctx.globalAlpha = baseOpacity;

  // Diagonal hatch for "Other / Small files"
  if (isSmallFilesGroup(node.name)) {
    ctx.save();
    outline(ctx, x, y, w, h, 0, TILE_RADIUS);
    ctx.clip();
    ctx.beginPath();
    for (let offset = x - h; offset < x + w; offset += 9) {
      ctx.moveTo(offset, y + h);
      ctx.lineTo(offset + h, y);
    }
    ctx.strokeStyle = "rgba(255,255,255,0.075)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  // Text rendering with strict measureText fitting
  if (w < 56 || h < 24) {
    ctx.restore();
    return;
  }

  ctx.textBaseline = "middle";
  const label = isSmallFilesGroup(node.name) && node.childrenIds.length > 0
    ? `Other (${formatCount.format(node.childrenIds.length)} items)`
    : node.name;
  const size = formatBytes(node.sizeBytes);

  if (header) {
    ctx.font = "11px 'JetBrains Mono', ui-monospace, monospace";
    const sizeMeasured = ctx.measureText(size).width;
    const showSize = w >= sizeMeasured + 76;
    const reservedRight = showSize ? sizeMeasured + 12 : 0;
    if (showSize) {
      ctx.fillStyle = accent;
      ctx.fillText(size, x + w - 8 - sizeMeasured, y + 11.5);
    }
    ctx.font = "600 11.5px Inter, 'Segoe UI', sans-serif";
    ctx.fillStyle = "#f1f5f9";
    const fitted = fitText(ctx, label, w - 16 - reservedRight);
    if (fitted) ctx.fillText(fitted, x + 8, y + 11.5);
    ctx.restore();
    return;
  }

  const showSize = w >= 80 && h >= 40;
  ctx.font = "500 12px Inter, 'Segoe UI', sans-serif";
  ctx.fillStyle = "#f1f5f9";
  const fittedName = fitText(ctx, label, w - 14);
  if (fittedName) {
    ctx.fillText(fittedName, x + 7, y + (showSize ? 14 : h / 2));
  }
  if (showSize) {
    ctx.font = "11px 'JetBrains Mono', ui-monospace, monospace";
    ctx.fillStyle = accent;
    const fittedSize = fitText(ctx, size, w - 14);
    if (fittedSize) ctx.fillText(fittedSize, x + 7, y + 30);
  }
  ctx.restore();
}

function drawCheckBadge(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  if (w < 26 || h < 22) return;
  const r = 8;
  const cx = x + w - r - 6;
  const cy = y + r + 6;

  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = "#6cb8d8";
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx - 3.6, cy + 0.2);
  ctx.lineTo(cx - 1.1, cy + 2.7);
  ctx.lineTo(cx + 3.8, cy - 2.6);
  ctx.strokeStyle = "#091119";
  ctx.lineWidth = 1.8;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.restore();
}

function drawEdgePillHandle(ctx: CanvasRenderingContext2D, rect: Rect, edge: ResizeEdge, active: boolean) {
  ctx.save();
  ctx.shadowColor = active ? "rgba(108, 184, 216, 0.72)" : "rgba(108, 184, 216, 0.48)";
  ctx.shadowBlur = active ? 12 : 8;
  ctx.fillStyle = active ? "rgba(142, 212, 240, 0.95)" : "rgba(108, 184, 216, 0.85)";

  if (edge === "left" || edge === "right") {
    const px = edge === "left" ? rect.rawX : rect.rawX + rect.rawW;
    const pillH = Math.max(20, Math.min(48, rect.h * 0.42));
    const pillW = active ? 4.5 : 3.5;
    const py = rect.y + (rect.h - pillH) / 2;
    ctx.beginPath();
    ctx.roundRect(px - pillW / 2, py, pillW, pillH, pillW / 2);
    ctx.fill();
  } else {
    const py = edge === "top" ? rect.rawY : rect.rawY + rect.rawH;
    const pillW = Math.max(20, Math.min(48, rect.w * 0.42));
    const pillH = active ? 4.5 : 3.5;
    const px = rect.x + (rect.w - pillW) / 2;
    ctx.beginPath();
    ctx.roundRect(px, py - pillH / 2, pillW, pillH, pillH / 2);
    ctx.fill();
  }
  ctx.restore();
}

export function CanvasTreemap({
  root,
  nodes,
  selectedIds,
  hoveredNodeId,
  excludedIds,
  category,
  query,
  searchMatchIds,
  depthMode,
  driveBytes,
  compact = false,
  customLayoutTarget = null,
  onCustomLayoutChange,
  getPath,
  onSelect,
  onToggleSelect,
  onHover,
  onOpen,
  onUp,
  onContextMenu,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ringsRef = useRef<HTMLCanvasElement>(null);
  const hoverRafRef = useRef(0);
  const animRafRef = useRef(0);
  const dragRafRef = useRef(0);
  const currentRectsRef = useRef<Map<number, Rect>>(new Map());
  const prevRootIdRef = useRef<number | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);

  const [size, setSize] = useState({ width: 0, height: 0, ratio: 1 });
  const [pointerHover, setPointerHover] = useState<{ rect: Rect; x: number; y: number } | null>(null);
  const [edgeHover, setEdgeHover] = useState<EdgeHit | null>(null);
  const [draggingEdge, setDraggingEdge] = useState<ResizeEdge | null>(null);
  const [guidePreview, setGuidePreview] = useState<GuidePreview | null>(null);

  const { width, height, ratio } = size;
  const excludedSet = useMemo(() => new Set(excludedIds), [excludedIds]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const targetRects = useMemo(
    () => computeAdaptiveLayout(root, nodes, excludedSet, depthMode, width, height, customLayoutTarget),
    [root, nodes, excludedSet, depthMode, width, height, customLayoutTarget],
  );
  const topLevelRects = useMemo(() => targetRects.filter((r) => r.depth === 1), [targetRects]);
  const totalTopLevelBytes = useMemo(
    () => topLevelRects.reduce((sum, r) => sum + r.node.sizeBytes, 0),
    [topLevelRects],
  );
  const hitRects = useMemo(() => [...targetRects].reverse(), [targetRects]);

  const hoveredRect = useMemo(() => {
    if (draggingEdge || edgeHover) return null;
    if (pointerHover && targetRects.includes(pointerHover.rect)) return pointerHover.rect;
    if (hoveredNodeId !== null) return targetRects.find((r) => r.node.id === hoveredNodeId) ?? null;
    return null;
  }, [draggingEdge, edgeHover, pointerHover, targetRects, hoveredNodeId]);

  const bitmapWidth = Math.max(1, Math.round(width * ratio));
  const bitmapHeight = Math.max(1, Math.round(height * ratio));

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    let resolution: MediaQueryList | null = null;

    const measure = () => {
      const bounds = element.getBoundingClientRect();
      const nextRatio = Math.min(window.devicePixelRatio || 1, 2);
      setSize((prev) =>
        Math.abs(prev.width - bounds.width) < 0.5
        && Math.abs(prev.height - bounds.height) < 0.5
        && prev.ratio === nextRatio
          ? prev
          : { width: bounds.width, height: bounds.height, ratio: nextRatio },
      );
    };

    const watchRatio = () => {
      resolution?.removeEventListener("change", watchRatio);
      resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      resolution.addEventListener("change", watchRatio);
      measure();
    };

    const observer = new ResizeObserver(measure);
    observer.observe(element);
    watchRatio();
    return () => {
      resolution?.removeEventListener("change", watchRatio);
      observer.disconnect();
    };
  }, []);

  // Main tile paint with smooth 160ms easeOutCubic transitions (and live mid-drag interpolation)
  useLayoutEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx || width <= 0 || height <= 0) return;

    cancelAnimationFrame(animRafRef.current);

    const drawFrame = (frameRects: Rect[]) => {
      ctx.setTransform(bitmapWidth / width, 0, 0, bitmapHeight / height, 0, 0);
      ctx.clearRect(0, 0, width, height);
      for (const rect of frameRects) {
        paintTile(ctx, rect, category, query, searchMatchIds);
      }
      currentRectsRef.current = new Map(frameRects.map((r) => [r.node.id, r]));
    };

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const prevMap = currentRectsRef.current;
    const rootChanged = prevRootIdRef.current !== null && prevRootIdRef.current !== root.id;
    const shouldAnimate = !reducedMotion && prevMap.size > 0 && (rootChanged || targetRects.some((r) => {
      const prev = prevMap.get(r.node.id);
      return prev && (
        Math.abs(prev.x - r.x) > 1.5
        || Math.abs(prev.y - r.y) > 1.5
        || Math.abs(prev.w - r.w) > 1.5
        || Math.abs(prev.h - r.h) > 1.5
      );
    }));

    const drilledFrom = prevMap.get(root.id);

    if (!shouldAnimate) {
      drawFrame(targetRects);
      prevRootIdRef.current = root.id;
    } else {
      const startTime = performance.now();
      const origins = targetRects.map((target) => {
        const existing = prevMap.get(target.node.id);
        if (existing) return existing;
        if (drilledFrom) {
          return {
            ...target,
            x: drilledFrom.x + (target.x / width) * drilledFrom.w,
            y: drilledFrom.y + (target.y / height) * drilledFrom.h,
            w: (target.w / width) * drilledFrom.w,
            h: (target.h / height) * drilledFrom.h,
          };
        }
        return {
          ...target,
          x: target.x + target.w * 0.08,
          y: target.y + target.h * 0.08,
          w: target.w * 0.84,
          h: target.h * 0.84,
        };
      });

      const step = (now: number) => {
        const rawT = Math.min(1, (now - startTime) / TRANSITION_MS);
        const t = easeOutCubic(rawT);
        const interpolated: Rect[] = targetRects.map((target, i) => {
          const from = origins[i];
          return {
            ...target,
            x: from.x + (target.x - from.x) * t,
            y: from.y + (target.y - from.y) * t,
            w: from.w + (target.w - from.w) * t,
            h: from.h + (target.h - from.h) * t,
          };
        });
        drawFrame(interpolated);
        if (rawT < 1) {
          animRafRef.current = requestAnimationFrame(step);
        } else {
          prevRootIdRef.current = root.id;
        }
      };

      animRafRef.current = requestAnimationFrame(step);
    }

    let alive = true;
    if (document.fonts.status === "loading") {
      void document.fonts.ready.then(() => {
        if (alive) drawFrame(targetRects);
      });
    }
    return () => {
      alive = false;
      cancelAnimationFrame(animRafRef.current);
    };
  }, [bitmapWidth, bitmapHeight, category, height, query, root.id, searchMatchIds, targetRects, width]);

  // Overlay canvas: hover zoom-in, borderless multi-select tint + corner check badge, resize pill handle & exact-area drag preview
  useLayoutEffect(() => {
    const ctx = ringsRef.current?.getContext("2d");
    if (!ctx || width <= 0 || height <= 0) return;
    ctx.setTransform(bitmapWidth / width, 0, 0, bitmapHeight / height, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // 1. Multi-selected tiles: soft translucent sky-tint overlay + corner check badge (no harsh border)
    if (selectedSet.size > 0) {
      for (const rect of targetRects) {
        if (!selectedSet.has(rect.node.id)) continue;
        ctx.save();
        outline(ctx, rect.x, rect.y, rect.w, rect.h, 0, TILE_RADIUS);
        ctx.fillStyle = "rgba(108, 184, 216, 0.2)";
        ctx.fill();
        ctx.restore();
        drawCheckBadge(ctx, rect.x, rect.y, rect.w, rect.h);
      }
    }

    // 2. Hover zoom-in effect: expand hovered leaf tile outward by +2px on each side with soft shadow + crisp tile on top
    if (hoveredRect) {
      const isSelected = selectedSet.has(hoveredRect.node.id);
      if (!hoveredRect.header && !reducedMotion) {
        const expand = 2;
        const expanded: Rect = {
          ...hoveredRect,
          x: Math.max(1, hoveredRect.x - expand),
          y: Math.max(1, hoveredRect.y - expand),
          w: Math.min(width - 2, hoveredRect.w + expand * 2),
          h: Math.min(height - 2, hoveredRect.h + expand * 2),
        };
        ctx.save();
        ctx.shadowColor = "rgba(0, 0, 0, 0.48)";
        ctx.shadowBlur = 14;
        ctx.shadowOffsetY = 4;
        outline(ctx, expanded.x, expanded.y, expanded.w, expanded.h, 0, TILE_RADIUS + 1);
        ctx.fillStyle = categories[expanded.node.category].fill;
        ctx.fill();
        ctx.restore();

        paintTile(ctx, expanded, category, query, searchMatchIds, true);

        if (isSelected) {
          ctx.save();
          outline(ctx, expanded.x, expanded.y, expanded.w, expanded.h, 0, TILE_RADIUS + 1);
          ctx.fillStyle = "rgba(108, 184, 216, 0.18)";
          ctx.fill();
          ctx.restore();
          drawCheckBadge(ctx, expanded.x, expanded.y, expanded.w, expanded.h);
        }
      } else {
        // Expanded folder header or reduced-motion: gentle luminous tonal lift without hiding children
        ctx.save();
        const highlightH = hoveredRect.header ? Math.min(HEADER_HEIGHT, hoveredRect.h) : hoveredRect.h;
        outline(ctx, hoveredRect.x, hoveredRect.y, hoveredRect.w, highlightH, 0, TILE_RADIUS);
        ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
        ctx.fill();
        ctx.restore();
      }
    }

    // 3. Edge resize pill handle (hover or active drag)
    if (edgeHover && !draggingEdge) {
      drawEdgePillHandle(ctx, edgeHover.rect, edgeHover.edge, false);
    }

    // 4. Live exact-area dashed guide preview while dragging an edge
    if (guidePreview && draggingEdge) {
      ctx.save();
      outline(ctx, guidePreview.x, guidePreview.y, guidePreview.w, guidePreview.h, 1, TILE_RADIUS);
      ctx.fillStyle = "rgba(108, 184, 216, 0.07)";
      ctx.fill();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = "rgba(142, 212, 240, 0.72)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();

      const activeRect = dragRef.current
        ? topLevelRects.find((r) => r.node.id === dragRef.current?.nodeId)
        : null;
      if (activeRect) {
        drawEdgePillHandle(ctx, activeRect, draggingEdge, true);
      }
    }
  }, [
    bitmapWidth,
    bitmapHeight,
    category,
    draggingEdge,
    edgeHover,
    guidePreview,
    height,
    hoveredRect,
    query,
    searchMatchIds,
    selectedSet,
    targetRects,
    topLevelRects,
    width,
  ]);

  useEffect(() => () => {
    cancelAnimationFrame(hoverRafRef.current);
    cancelAnimationFrame(animRafRef.current);
    cancelAnimationFrame(dragRafRef.current);
  }, []);

  function canvasCoords(event: { clientX: number; clientY: number; currentTarget: HTMLCanvasElement }) {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return null;
    return {
      x: ((event.clientX - bounds.left) * width) / bounds.width,
      y: ((event.clientY - bounds.top) * height) / bounds.height,
    };
  }

  function findEdgeHit(x: number, y: number): EdgeHit | null {
    if (!onCustomLayoutChange || topLevelRects.length < 2) return null;
    let best: { hit: EdgeHit; dist: number } | null = null;

    for (const rect of topLevelRects) {
      if (rect.w < MIN_RESIZE_W || rect.h < MIN_RESIZE_H) continue;

      const inY = y >= rect.rawY + 4 && y <= rect.rawY + rect.rawH - 4;
      const inX = x >= rect.rawX + 4 && x <= rect.rawX + rect.rawW - 4;

      if (inY) {
        // Right edge (skip outer right wall)
        if (rect.rawX + rect.rawW < width - 4) {
          const d = Math.abs(x - (rect.rawX + rect.rawW));
          if (d <= EDGE_HIT_PX && (!best || d < best.dist)) {
            best = { hit: { rect, edge: "right" }, dist: d };
          }
        }
        // Left edge (skip outer left wall)
        if (rect.rawX > 4) {
          const d = Math.abs(x - rect.rawX);
          if (d <= EDGE_HIT_PX && (!best || d < best.dist)) {
            best = { hit: { rect, edge: "left" }, dist: d };
          }
        }
      }

      if (inX) {
        // Bottom edge (skip outer bottom wall)
        if (rect.rawY + rect.rawH < height - 4) {
          const d = Math.abs(y - (rect.rawY + rect.rawH));
          if (d <= EDGE_HIT_PX && (!best || d < best.dist)) {
            best = { hit: { rect, edge: "bottom" }, dist: d };
          }
        }
        // Top edge (skip outer top wall)
        if (rect.rawY > 4) {
          const d = Math.abs(y - rect.rawY);
          if (d <= EDGE_HIT_PX && (!best || d < best.dist)) {
            best = { hit: { rect, edge: "top" }, dist: d };
          }
        }
      }
    }

    return best?.hit ?? null;
  }

  function locate(event: { clientX: number; clientY: number; currentTarget: HTMLCanvasElement }) {
    const pt = canvasCoords(event);
    if (!pt) return null;
    const rect = hitRects.find((hit) => pt.x >= hit.x && pt.x < hit.x + hit.w && pt.y >= hit.y && pt.y < hit.y + hit.h);
    return rect ? { rect, x: pt.x, y: pt.y } : null;
  }

  function handlePointerDown(event: PointerEvent<HTMLCanvasElement>) {
    if (event.button === 3) {
      event.preventDefault();
      onUp();
      return;
    }
    if (event.button !== 0 || !onCustomLayoutChange) return;

    const pt = canvasCoords(event);
    if (!pt) return;
    const hit = findEdgeHit(pt.x, pt.y);
    if (!hit || totalTopLevelBytes <= 0) return;

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);

    const { rect, edge } = hit;
    const blockArea = (rect.node.sizeBytes / totalTopLevelBytes) * width * height;
    const midX = rect.rawX + rect.rawW / 2;
    const midY = rect.rawY + rect.rawH / 2;

    const anchorX: StripAnchor = edge === "left"
      ? "end"
      : edge === "right"
        ? "start"
        : (midX > width / 2 ? "end" : "start");
    const anchorY: StripAnchor = edge === "top"
      ? "end"
      : edge === "bottom"
        ? "start"
        : (midY > height / 2 ? "end" : "start");

    dragRef.current = {
      pointerId: event.pointerId,
      nodeId: rect.node.id,
      edge,
      origRawX: rect.rawX,
      origRawY: rect.rawY,
      origRawW: rect.rawW,
      origRawH: rect.rawH,
      blockArea,
      anchorX,
      anchorY,
    };

    setDraggingEdge(edge);
    setEdgeHover(hit);
    setPointerHover(null);
    onHover(null);
    setGuidePreview({
      x: rect.rawX,
      y: rect.rawY,
      w: rect.rawW,
      h: rect.rawH,
      edge,
    });
  }

  function handlePointerMove(event: PointerEvent<HTMLCanvasElement>) {
    const pt = canvasCoords(event);
    if (!pt) return;

    const drag = dragRef.current;
    if (drag) {
      const isHoriz = drag.edge === "left" || drag.edge === "right";
      const rawW = drag.edge === "right"
        ? pt.x - drag.origRawX
        : drag.edge === "left"
          ? (drag.origRawX + drag.origRawW) - pt.x
          : drag.origRawW;
      const rawH = drag.edge === "bottom"
        ? pt.y - drag.origRawY
        : drag.edge === "top"
          ? (drag.origRawY + drag.origRawH) - pt.y
          : drag.origRawH;

      const clamped = clampExactAreaTarget(
        drag.blockArea,
        width,
        height,
        rawW,
        rawH,
        isHoriz ? "w" : "h",
      );

      const guideX = drag.anchorX === "end"
        ? Math.max(0, Math.min(width - clamped.width, drag.origRawX + drag.origRawW - clamped.width))
        : Math.max(0, Math.min(width - clamped.width, drag.origRawX));
      const guideY = drag.anchorY === "end"
        ? Math.max(0, Math.min(height - clamped.height, drag.origRawY + drag.origRawH - clamped.height))
        : Math.max(0, Math.min(height - clamped.height, drag.origRawY));

      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = requestAnimationFrame(() => {
        setGuidePreview({
          x: guideX,
          y: guideY,
          w: clamped.width,
          h: clamped.height,
          edge: drag.edge,
        });
        onCustomLayoutChange?.({
          nodeId: drag.nodeId,
          orientation: isHoriz ? "col" : "row",
          anchorX: drag.anchorX,
          anchorY: drag.anchorY,
          targetWidth: clamped.width,
          targetHeight: clamped.height,
        });
      });
      return;
    }

    const edge = findEdgeHit(pt.x, pt.y);
    const next = edge ? null : locate(event);
    cancelAnimationFrame(hoverRafRef.current);
    hoverRafRef.current = requestAnimationFrame(() => {
      setEdgeHover(edge);
      setPointerHover(next);
      onHover(next?.rect.node.id ?? null);
    });
  }

  function finishDrag(event: PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    if (event.currentTarget.hasPointerCapture(drag.pointerId)) {
      event.currentTarget.releasePointerCapture(drag.pointerId);
    }
    dragRef.current = null;
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 60);
    setDraggingEdge(null);
    setGuidePreview(null);
    setEdgeHover(null);
  }

  function handleClick(event: MouseEvent<HTMLCanvasElement>) {
    if (suppressClickRef.current || dragRef.current) return;
    const hit = locate(event)?.rect.node ?? null;
    if (!hit) {
      onSelect(null);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      onToggleSelect(hit);
    } else {
      onSelect(hit);
    }
  }

  const activeEdge = draggingEdge ?? edgeHover?.edge ?? null;
  const cursor = activeEdge === "left" || activeEdge === "right"
    ? "ew-resize"
    : activeEdge === "top" || activeEdge === "bottom"
      ? "ns-resize"
      : hoveredRect
        ? "pointer"
        : "default";

  const tooltipNode = !draggingEdge && !edgeHover && pointerHover && targetRects.includes(pointerHover.rect)
    ? pointerHover.rect.node
    : null;

  return (
    <div ref={containerRef} className={`relative ${compact ? "min-h-[180px]" : "min-h-[240px]"} flex-1 overflow-hidden rounded-lg bg-[var(--bg-inset)]`}>
      <canvas
        ref={canvasRef}
        width={bitmapWidth}
        height={bitmapHeight}
        className="block size-full touch-none"
        aria-label="Adaptive storage space treemap"
        style={{ cursor }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onPointerLeave={() => {
          if (dragRef.current) return;
          cancelAnimationFrame(hoverRafRef.current);
          setEdgeHover(null);
          setPointerHover(null);
          onHover(null);
        }}
        onClick={handleClick}
        onDoubleClick={(event) => {
          if (suppressClickRef.current || dragRef.current) return;
          const target = locate(event)?.rect.node;
          if (target?.isDir) onOpen(target.id);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (dragRef.current) return;
          const hit = locate(event)?.rect.node;
          if (hit) {
            onContextMenu(hit, event.clientX, event.clientY);
          }
        }}
        onAuxClick={(event) => {
          if (event.button === 3) event.preventDefault();
        }}
      />
      <canvas
        ref={ringsRef}
        width={bitmapWidth}
        height={bitmapHeight}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 size-full"
      />
      {pointerHover && tooltipNode && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-20 w-max max-w-[min(310px,calc(100%_-_16px))] space-y-1 rounded-md bg-[rgba(11,15,23,0.96)] px-2.5 py-2 text-xs shadow-[0_14px_36px_rgba(0,0,0,0.55)] backdrop-blur-md"
          style={{
            left: Math.max(8, Math.min(pointerHover.x + 14, Math.max(8, width - 318))),
            top: pointerHover.y > height - 156 ? undefined : pointerHover.y + 14,
            bottom: pointerHover.y > height - 156 ? height - pointerHover.y + 12 : undefined,
          }}
        >
          <div className="wrap-anywhere font-medium text-[var(--text-primary)]">{tooltipNode.name}</div>
          {getPath(tooltipNode) && (
            <div className="wrap-anywhere text-[11px] text-muted">{getPath(tooltipNode)}</div>
          )}
          <div className="num text-[var(--text-secondary)]">
            {formatBytes(tooltipNode.sizeBytes)} · {formatCount.format(tooltipNode.sizeBytes)} bytes
          </div>
          <div className="text-[11px] text-muted">
            {formatShare(tooltipNode.sizeBytes, root.sizeBytes)} of view · {formatShare(tooltipNode.sizeBytes, driveBytes)} of drive
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-muted">
            <span>{formatCount.format(tooltipNode.fileCount)} {tooltipNode.fileCount === 1 ? "file" : "files"}</span>
            {tooltipNode.modifiedUnix ? <span>· {formatAge(tooltipNode.modifiedUnix)}</span> : null}
            <span className="status-tag text-[10.5px]" style={{ color: categories[tooltipNode.category].accent }}>
              {categories[tooltipNode.category].label}
            </span>
          </div>
          <div className="pt-0.5 text-[10px] text-[var(--text-caption)]">
            Drag block edges to resize · Ctrl+Click to multi-select
          </div>
        </div>
      )}
    </div>
  );
}
