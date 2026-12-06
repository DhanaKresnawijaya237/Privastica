import { hierarchy, treemap, treemapSquarify } from "d3-hierarchy";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { FileCategory, StorageNode } from "../../contracts/storage";
import { categories, formatBytes, formatCount, formatShare, isSmallFilesGroup } from "./colors";

const tileLimit = 500;

interface Tile {
  node: StorageNode;
  children?: Tile[];
  header?: boolean;
}

interface Rect {
  node: StorageNode;
  header: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Props {
  root: StorageNode;
  nodes: ReadonlyMap<number, StorageNode>;
  selectedId?: number;
  category: FileCategory | null;
  query: string;
  driveBytes: number;
  getPath: (node: StorageNode) => string | null;
  onSelect: (node: StorageNode | null) => void;
  onOpen: (id: number) => void;
  onUp: () => void;
}

function getTiles(node: StorageNode, nodes: ReadonlyMap<number, StorageNode>, limit: number): Tile[] {
  const tiles: Tile[] = [];
  for (const id of node.childrenIds) {
    const child = nodes.get(id);
    if (child && child.sizeBytes > 0) tiles.push({ node: child });
    if (tiles.length === limit) break;
  }
  return tiles;
}

function layout(root: StorageNode, nodes: ReadonlyMap<number, StorageNode>, width: number, height: number): Rect[] {
  if (width <= 0 || height <= 0) return [];
  const children = getTiles(root, nodes, tileLimit);
  let remaining = tileLimit - children.length;
  for (const tile of children) {
    if (tile.node.childrenIds.length > remaining || !remaining || isSmallFilesGroup(tile.node.name)) continue;
    const nested = getTiles(tile.node, nodes, remaining);
    if (nested.length) {
      tile.children = nested;
      tile.header = true;
      remaining -= nested.length;
    }
  }
  const tree = hierarchy<Tile>({ node: root, children }).sum(({ node, children: inner }) => {
    const covered = inner?.reduce((size, child) => size + child.node.sizeBytes, 0) ?? 0;
    return Math.max(0, node.sizeBytes - covered);
  }).sort((a, b) => (b.value ?? 0) - (a.value ?? 0));

  return treemap<Tile>().tile(treemapSquarify).size([width, height]).round(true)
    .paddingOuter(4).paddingInner(4)
    .paddingTop(({ depth }) => depth === 1 ? 22 : 4)
    .paddingRight(({ depth }) => depth === 1 ? 3 : 4)
    .paddingBottom(({ depth }) => depth === 1 ? 3 : 4)
    .paddingLeft(({ depth }) => depth === 1 ? 3 : 4)(tree)
    .descendants().slice(1)
    .filter(({ x0, y0, x1, y1 }) => x1 - x0 >= 2 && y1 - y0 >= 2)
    .map(({ data, x0, y0, x1, y1 }) => ({
      node: data.node, header: Boolean(data.header), x: x0, y: y0, w: x1 - x0, h: y1 - y0,
    }));
}

function outline(ctx: CanvasRenderingContext2D, { x, y, w, h }: Rect, inset = 0) {
  ctx.beginPath();
  ctx.roundRect(x + inset, y + inset, Math.max(0, w - 2 * inset), Math.max(0, h - 2 * inset), 6);
}

function fitText(ctx: CanvasRenderingContext2D, label: string, available: number) {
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

function paintTile(ctx: CanvasRenderingContext2D, rect: Rect, category: FileCategory | null, query: string) {
  const { node, header, x, y, w, h } = rect;
  const { fill, accent } = categories[node.category];
  const matches = (!category || node.category === category) && (!query || node.name.toLowerCase().includes(query));
  const opacity = matches ? 1 : 0.25;
  ctx.globalAlpha = header ? opacity * 0.58 : opacity;
  outline(ctx, rect);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.globalAlpha = opacity;
  ctx.strokeStyle = "rgba(255,255,255,0.09)";
  ctx.lineWidth = 1;
  ctx.stroke();

  if (isSmallFilesGroup(node.name)) {
    ctx.save();
    ctx.clip();
    ctx.beginPath();
    for (let offset = x - h; offset < x + w; offset += 8) {
      ctx.moveTo(offset, y + h);
      ctx.lineTo(offset + h, y);
    }
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.stroke();
    ctx.restore();
  }

  if (w < 64 || h < 28) return;
  ctx.textBaseline = "middle";
  ctx.font = "500 12px Inter, Segoe UI, sans-serif";
  ctx.fillStyle = "#f1f5f9";
  const label = isSmallFilesGroup(node.name) && node.childrenIds.length > 0
    ? `Other (${formatCount.format(node.childrenIds.length)} small items)` : node.name;
  const size = formatBytes(node.sizeBytes);
  const showSize = w >= 88 && h >= 42;
  if (header) {
    ctx.font = "11px 'JetBrains Mono', monospace";
    const sizeWidth = showSize ? ctx.measureText(size).width + 10 : 0;
    if (showSize) {
      ctx.fillStyle = accent;
      ctx.fillText(size, x + w - 8 - (sizeWidth - 10), y + 11);
    }
    ctx.font = "500 12px Inter, Segoe UI, sans-serif";
    ctx.fillStyle = "#f1f5f9";
    ctx.fillText(fitText(ctx, label, w - 16 - sizeWidth), x + 8, y + 11);
    return;
  }
  ctx.fillText(fitText(ctx, label, w - 16), x + 8, y + (showSize ? 13 : h / 2));
  if (showSize) {
    ctx.font = "11px 'JetBrains Mono', monospace";
    ctx.fillStyle = accent;
    ctx.fillText(size, x + 8, y + 29);
  }
}

export function CanvasTreemap({ root, nodes, selectedId, category, query, driveBytes, getPath,
  onSelect, onOpen, onUp }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const rings = useRef<HTMLCanvasElement>(null);
  const pending = useRef(0);
  const [size, setSize] = useState({ width: 0, height: 0, ratio: 1 });
  const [hover, setHover] = useState<{ rect: Rect; x: number; y: number } | null>(null);
  const { width, height, ratio } = size;
  const rects = useMemo(() => layout(root, nodes, width, height), [root, nodes, width, height]);
  const hitRects = useMemo(() => [...rects].reverse(), [rects]);
  const hovered = hover && rects.includes(hover.rect) ? hover.rect : null;
  const bitmapWidth = Math.round(width * ratio);
  const bitmapHeight = Math.round(height * ratio);

  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let resolution: MediaQueryList;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 3);
      setSize((previous) => previous.width === width && previous.height === height && previous.ratio === ratio
        ? previous : { width, height, ratio });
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
      resolution.removeEventListener("change", watchRatio);
      observer.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !width || !height) return;
    const draw = () => {
      ctx.setTransform(bitmapWidth / width, 0, 0, bitmapHeight / height, 0, 0);
      ctx.clearRect(0, 0, width, height);
      for (const rect of rects) paintTile(ctx, rect, category, query);
    };
    draw();
    let current = true;
    if (document.fonts.status === "loading") void document.fonts.ready.then(() => { if (current) draw(); });
    return () => { current = false; };
  }, [bitmapWidth, bitmapHeight, category, height, query, rects, width]);

  useLayoutEffect(() => {
    const ctx = rings.current?.getContext("2d");
    if (!ctx || !width || !height) return;
    ctx.setTransform(bitmapWidth / width, 0, 0, bitmapHeight / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const selected = rects.find(({ node }) => node.id === selectedId);
    if (hovered && hovered !== selected) {
      outline(ctx, hovered, 0.5);
      ctx.strokeStyle = "rgba(230,240,252,0.68)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    if (selected) {
      outline(ctx, selected, 1);
      ctx.strokeStyle = "#8fd7f3";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }, [bitmapWidth, bitmapHeight, height, hovered, rects, selectedId, width]);

  useEffect(() => () => cancelAnimationFrame(pending.current), []);

  function locate(event: { clientX: number; clientY: number; currentTarget: HTMLCanvasElement }) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * width / bounds.width;
    const y = (event.clientY - bounds.top) * height / bounds.height;
    const rect = hitRects.find((hit) => x >= hit.x && x < hit.x + hit.w && y >= hit.y && y < hit.y + hit.h);
    return rect ? { rect, x, y } : null;
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    const next = locate(event);
    cancelAnimationFrame(pending.current);
    pending.current = requestAnimationFrame(() => setHover(next));
  }

  const node = hovered?.node;
  return (
    <div className="relative h-[clamp(330px,46vh,510px)] overflow-hidden rounded-lg bg-[var(--bg-inset)]">
      <canvas ref={canvas} width={bitmapWidth} height={bitmapHeight} className="block size-full"
        aria-label="Storage space treemap" style={{ cursor: hovered ? "pointer" : "default" }}
        onPointerMove={move}
        onPointerLeave={() => { cancelAnimationFrame(pending.current); setHover(null); }}
        onClick={(event) => onSelect(locate(event)?.rect.node ?? null)}
        onDoubleClick={(event) => {
          const target = locate(event)?.rect.node;
          if (target?.isDir) onOpen(target.id);
        }}
        onContextMenu={(event) => { event.preventDefault(); onUp(); }}
        onPointerDown={(event) => {
          if (event.button === 3) { event.preventDefault(); onUp(); }
        }}
        onAuxClick={(event) => { if (event.button === 3) event.preventDefault(); }} />
      <canvas ref={rings} width={bitmapWidth} height={bitmapHeight} aria-hidden="true"
        className="pointer-events-none absolute inset-0 size-full" />
      {hover && node && (
        <div role="tooltip" className="pointer-events-none absolute z-10 w-max max-w-[min(300px,calc(100%_-_16px))] space-y-1 rounded-md border border-[var(--border-hover)] bg-[var(--bg-inset)] px-2.5 py-2 text-xs shadow-lg"
          style={{
            left: Math.max(8, Math.min(hover.x + 12, width - 308)),
            top: hover.y > height - 148 ? undefined : hover.y + 14,
            bottom: hover.y > height - 148 ? height - hover.y + 10 : undefined,
          }}>
          <div className="wrap-anywhere font-medium">{node.name}</div>
          <div className="wrap-anywhere text-muted">{getPath(node)}</div>
          <div className="num text-[var(--text-secondary)]">{formatBytes(node.sizeBytes)} · {formatCount.format(node.sizeBytes)} bytes</div>
          <div className="text-muted">{formatShare(node.sizeBytes, root.sizeBytes)} of folder · {formatShare(node.sizeBytes, driveBytes)} of drive</div>
          <div className="flex flex-wrap items-center gap-2 text-muted">
            <span>{formatCount.format(node.fileCount)} {node.fileCount === 1 ? "file" : "files"}</span>
            <span className="status-tag" style={{ color: categories[node.category].accent }}>{categories[node.category].label}</span>
          </div>
        </div>
      )}
    </div>
  );
}
