import { hierarchy, treemap, treemapSquarify } from "d3-hierarchy";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import type { FileCategory, StorageNode } from "../../contracts/storage";
import type { DepthMode } from "../../stores/storageStore";
import { categories, formatAge, formatBytes, formatCount, formatShare, isSmallFilesGroup } from "./colors";

interface Rect {
  node: StorageNode;
  header: boolean;
  depth: number;
  x: number;
  y: number;
  w: number;
  h: number;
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
const TRANSITION_MS = 180;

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
): { node: StorageNode; x: number; y: number; w: number; h: number }[] {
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

  const out: { node: StorageNode; x: number; y: number; w: number; h: number }[] = [];
  for (const leaf of layoutTree.leaves()) {
    const node = leaf.data.node;
    if (!node) continue;
    const w = leaf.x1 - leaf.x0;
    const h = leaf.y1 - leaf.y0;
    if (w >= 2 && h >= 2) {
      out.push({ node, x: ox + leaf.x0, y: oy + leaf.y0, w, h });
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

    const padOuter = depth === 1 ? 4 : 2;
    const padInner = depth === 1 ? 4 : 3;
    const placed = squarifyLevel(children, ox, oy, w, h, padOuter, padInner);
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
          // Explicit depth mode: still enforce minimum ergonomic geometry to avoid crushed headers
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

function outline(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, inset = 0, radius = 6) {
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

  // Base fill
  ctx.save();
  ctx.globalAlpha = header ? baseOpacity * 0.56 : baseOpacity;
  outline(ctx, x, y, w, h, 0, 6);
  ctx.fillStyle = fill;
  ctx.fill();

  // Subtle depth cushion gradient (light top highlight -> soft bottom shade)
  if (w >= 14 && h >= 14) {
    const grad = ctx.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, "rgba(255, 255, 255, 0.065)");
    grad.addColorStop(0.45, "rgba(255, 255, 255, 0.0)");
    grad.addColorStop(1, "rgba(0, 0, 0, 0.16)");
    ctx.fillStyle = grad;
    ctx.fill();
  }

  // Border & top-inner highlight
  ctx.globalAlpha = baseOpacity;
  ctx.strokeStyle = header ? "rgba(255,255,255,0.11)" : "rgba(255,255,255,0.085)";
  ctx.lineWidth = 1;
  ctx.stroke();

  if (w >= 24 && h >= 16) {
    ctx.beginPath();
    ctx.moveTo(x + 5, y + 0.75);
    ctx.lineTo(x + w - 5, y + 0.75);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.11)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Diagonal hatch for "Other / Small files"
  if (isSmallFilesGroup(node.name)) {
    ctx.save();
    outline(ctx, x, y, w, h, 0, 6);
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
  const prevRectsRef = useRef<Map<number, Rect>>(new Map());
  const prevRootIdRef = useRef<number | null>(null);

  const [size, setSize] = useState({ width: 0, height: 0, ratio: 1 });
  const [pointerHover, setPointerHover] = useState<{ rect: Rect; x: number; y: number } | null>(null);

  const { width, height, ratio } = size;
  const excludedSet = useMemo(() => new Set(excludedIds), [excludedIds]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const targetRects = useMemo(
    () => computeAdaptiveLayout(root, nodes, excludedSet, depthMode, width, height),
    [root, nodes, excludedSet, depthMode, width, height],
  );
  const hitRects = useMemo(() => [...targetRects].reverse(), [targetRects]);

  const hoveredRect = useMemo(() => {
    if (pointerHover && targetRects.includes(pointerHover.rect)) return pointerHover.rect;
    if (hoveredNodeId !== null) return targetRects.find((r) => r.node.id === hoveredNodeId) ?? null;
    return null;
  }, [pointerHover, targetRects, hoveredNodeId]);

  const bitmapWidth = Math.max(1, Math.round(width * ratio));
  const bitmapHeight = Math.max(1, Math.round(height * ratio));

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    let resolution: MediaQueryList | null = null;

    const measure = () => {
      const bounds = element.getBoundingClientRect();
      const nextRatio = Math.min(window.devicePixelRatio || 1, 3);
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

  // Main tile paint with smooth 180ms easeOutCubic zoom transitions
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
    };

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const prevMap = prevRectsRef.current;
    const rootChanged = prevRootIdRef.current !== null && prevRootIdRef.current !== root.id;
    const shouldAnimate = !reducedMotion && prevMap.size > 0 && (rootChanged || targetRects.some((r) => {
      const prev = prevMap.get(r.node.id);
      return prev && (Math.abs(prev.x - r.x) > 2 || Math.abs(prev.y - r.y) > 2 || Math.abs(prev.w - r.w) > 2);
    }));

    // Find anchor rect if drilling into a tile that existed previously
    const drilledFrom = prevMap.get(root.id);

    if (!shouldAnimate) {
      drawFrame(targetRects);
      prevRectsRef.current = new Map(targetRects.map((r) => [r.node.id, r]));
      prevRootIdRef.current = root.id;
    } else {
      const startTime = performance.now();
      const origins = targetRects.map((target) => {
        const existing = prevMap.get(target.node.id);
        if (existing) return existing;
        if (drilledFrom) {
          // Expanding out from the drilled folder's previous rectangle
          return {
            ...target,
            x: drilledFrom.x + (target.x / width) * drilledFrom.w,
            y: drilledFrom.y + (target.y / height) * drilledFrom.h,
            w: (target.w / width) * drilledFrom.w,
            h: (target.h / height) * drilledFrom.h,
          };
        }
        // Subtle zoom-in from slightly inset rect on step-out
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
          prevRectsRef.current = new Map(targetRects.map((r) => [r.node.id, r]));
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

  // Overlay rings (hover + multi-select)
  useLayoutEffect(() => {
    const ctx = ringsRef.current?.getContext("2d");
    if (!ctx || width <= 0 || height <= 0) return;
    ctx.setTransform(bitmapWidth / width, 0, 0, bitmapHeight / height, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // Draw hover highlight
    if (hoveredRect && !selectedSet.has(hoveredRect.node.id)) {
      outline(ctx, hoveredRect.x, hoveredRect.y, hoveredRect.w, hoveredRect.h, 0.5, 6);
      ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
      ctx.fill();
      ctx.strokeStyle = "rgba(230, 240, 252, 0.72)";
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    // Draw sky-blue selection rings for single or multi-select
    if (selectedSet.size > 0) {
      for (const rect of targetRects) {
        if (!selectedSet.has(rect.node.id)) continue;
        outline(ctx, rect.x, rect.y, rect.w, rect.h, 1, 6);
        ctx.fillStyle = "rgba(56, 189, 248, 0.12)";
        ctx.fill();
        ctx.strokeStyle = "#56ccf2";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  }, [bitmapWidth, bitmapHeight, height, hoveredRect, selectedSet, targetRects, width]);

  useEffect(() => () => {
    cancelAnimationFrame(hoverRafRef.current);
    cancelAnimationFrame(animRafRef.current);
  }, []);

  function locate(event: { clientX: number; clientY: number; currentTarget: HTMLCanvasElement }) {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return null;
    const x = ((event.clientX - bounds.left) * width) / bounds.width;
    const y = ((event.clientY - bounds.top) * height) / bounds.height;
    const rect = hitRects.find((hit) => x >= hit.x && x < hit.x + hit.w && y >= hit.y && y < hit.y + hit.h);
    return rect ? { rect, x, y } : null;
  }

  function handlePointerMove(event: PointerEvent<HTMLCanvasElement>) {
    const next = locate(event);
    cancelAnimationFrame(hoverRafRef.current);
    hoverRafRef.current = requestAnimationFrame(() => {
      setPointerHover(next);
      onHover(next?.rect.node.id ?? null);
    });
  }

  function handleClick(event: MouseEvent<HTMLCanvasElement>) {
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

  const tooltipNode = pointerHover && targetRects.includes(pointerHover.rect) ? pointerHover.rect.node : null;

  return (
    <div ref={containerRef} className={`relative ${compact ? "min-h-[180px]" : "min-h-[240px]"} flex-1 overflow-hidden rounded-lg bg-[var(--bg-inset)]`}>
      <canvas
        ref={canvasRef}
        width={bitmapWidth}
        height={bitmapHeight}
        className="block size-full"
        aria-label="Adaptive storage space treemap"
        style={{ cursor: hoveredRect ? "pointer" : "default" }}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => {
          cancelAnimationFrame(hoverRafRef.current);
          setPointerHover(null);
          onHover(null);
        }}
        onClick={handleClick}
        onDoubleClick={(event) => {
          const target = locate(event)?.rect.node;
          if (target?.isDir) onOpen(target.id);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          const hit = locate(event)?.rect.node;
          if (hit) {
            onContextMenu(hit, event.clientX, event.clientY);
          }
        }}
        onPointerDown={(event) => {
          if (event.button === 3) {
            event.preventDefault();
            onUp();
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
          className="pointer-events-none absolute z-20 w-max max-w-[min(310px,calc(100%_-_16px))] space-y-1 rounded-md border border-[var(--border-hover)] bg-[rgba(11,15,23,0.95)] px-2.5 py-2 text-xs shadow-xl backdrop-blur-md"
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
            Ctrl+Click to multi-select · Right-click for actions
          </div>
        </div>
      )}
    </div>
  );
}
