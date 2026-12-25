import { useEffect, useRef, useState } from "react";
import type { DecodedGif } from "../../../packages/core/src/gifDecoder";
import type { DiagramEdge, DiagramGraph, DiagramNode } from "./api";
import { edgeGeometry, edgeStickerPoint } from "./diagramGeometry";
import { loadGifFrames } from "./gifFrames";

interface GifDecorationCanvasProps {
  layer: "node" | "edge";
  graph: DiagramGraph;
  viewWidth: number;
  viewHeight: number;
  token: string | null;
}

const NODE_FILL = "#1b2330";
const STICKER_SIZE = 28;

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function nodePath(ctx: CanvasRenderingContext2D, node: DiagramNode): void {
  if (node.kind === "shape" && node.shape === "diamond") {
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    ctx.beginPath();
    ctx.moveTo(cx, node.y);
    ctx.lineTo(node.x + node.w, cy);
    ctx.lineTo(cx, node.y + node.h);
    ctx.lineTo(node.x, cy);
    ctx.closePath();
    return;
  }
  let radius = 8;
  if (node.kind === "group") radius = 14;
  else if (node.kind === "icon") radius = 12;
  else if (node.kind === "legend") radius = 8;
  else if (node.kind === "note") radius = 6;
  else if (node.kind === "shape") {
    if (node.shape === "pill") radius = Math.min(node.h / 2, node.w / 2);
    else if (node.shape === "cylinder" || node.shape === "document") {
      radius = Math.min(14, node.h * 0.22);
    }
  }
  roundRectPath(ctx, node.x, node.y, node.w, node.h, radius);
}

function frameIndexAt(gif: DecodedGif, elapsedMs: number): number {
  if (gif.frames.length <= 1) return 0;
  let total = 0;
  for (const frame of gif.frames) total += frame.delayMs;
  if (total <= 0) return 0;
  let remaining = elapsedMs % total;
  for (let index = 0; index < gif.frames.length; index += 1) {
    remaining -= (gif.frames[index] as { delayMs: number }).delayMs;
    if (remaining < 0) return index;
  }
  return gif.frames.length - 1;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(query.matches);
    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/**
 * Canvas-only GIF Decorations. The node layer sits behind the SVG so labels and
 * selection strokes stay on top; the edge layer sits above the SVG for stickers.
 * Animates while visible, pauses when offscreen, and shows only the first frame
 * under reduced motion. Cleans up timers, observers and buffers on unmount.
 */
export function GifDecorationCanvas({
  layer,
  graph,
  viewWidth,
  viewHeight,
  token,
}: GifDecorationCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef<((elapsedMs: number) => void) | null>(null);
  const elapsedRef = useRef(0);
  const [visible, setVisible] = useState(true);
  const [gifState, setGifState] = useState("idle");
  const [frames, setFrames] = useState<Record<string, DecodedGif | null>>({});
  const reducedMotion = usePrefersReducedMotion();

  const decoratedNodes = layer === "node" ? graph.nodes.filter((node) => node.gifAssetId) : [];
  const decoratedEdges = layer === "edge" ? graph.edges.filter((edge) => edge.gifAssetId) : [];
  const decorationCount = decoratedNodes.length + decoratedEdges.length;
  const assetKey = [
    ...new Set([
      ...decoratedNodes.map((node) => node.gifAssetId as string),
      ...decoratedEdges.map((edge) => edge.gifAssetId as string),
    ]),
  ]
    .sort()
    .join(",");

  useEffect(() => {
    if (!token || !assetKey) {
      setFrames({});
      return;
    }
    const ids = assetKey.split(",");
    let cancelled = false;
    void Promise.all(
      ids.map(async (assetId) => [assetId, await loadGifFrames(token, assetId)] as const),
    ).then((entries) => {
      if (cancelled) return;
      setFrames(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [token, assetKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setVisible(entry.isIntersecting);
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: layer, graph and view size drive the draw
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resolvedNodes = decoratedNodes
      .map((node) => ({ node, gif: frames[node.gifAssetId as string] ?? null }))
      .filter((item): item is { node: DiagramNode; gif: DecodedGif } => item.gif !== null);
    const resolvedEdges = decoratedEdges
      .map((edge) => ({ edge, gif: frames[edge.gifAssetId as string] ?? null }))
      .filter((item): item is { edge: DiagramEdge; gif: DecodedGif } => item.gif !== null);
    const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
    const offscreen = document.createElement("canvas");
    const offscreenCtx = offscreen.getContext("2d");

    function drawGifCover(
      ctx: CanvasRenderingContext2D,
      gif: DecodedGif,
      frameIndex: number,
      x: number,
      y: number,
      width: number,
      height: number,
    ): void {
      if (!offscreenCtx) return;
      const frame = gif.frames[frameIndex] ?? gif.frames[0];
      if (!frame) return;
      if (offscreen.width !== gif.width || offscreen.height !== gif.height) {
        offscreen.width = gif.width;
        offscreen.height = gif.height;
      }
      offscreenCtx.putImageData(
        new ImageData(new Uint8ClampedArray(frame.rgba), gif.width, gif.height),
        0,
        0,
      );
      const coverScale = Math.max(width / gif.width, height / gif.height);
      const sourceWidth = width / coverScale;
      const sourceHeight = height / coverScale;
      ctx.drawImage(
        offscreen,
        (gif.width - sourceWidth) / 2,
        (gif.height - sourceHeight) / 2,
        sourceWidth,
        sourceHeight,
        x,
        y,
        width,
        height,
      );
    }

    function drawNode(
      ctx: CanvasRenderingContext2D,
      node: DiagramNode,
      gif: DecodedGif,
      frameIndex: number,
    ): void {
      ctx.save();
      nodePath(ctx, node);
      ctx.fillStyle = NODE_FILL;
      ctx.fill();
      ctx.restore();
      const placement = node.gifPlacement ?? "tile";
      ctx.save();
      nodePath(ctx, node);
      ctx.clip();
      if (placement === "background") {
        drawGifCover(ctx, gif, frameIndex, node.x, node.y, node.w, node.h);
        ctx.fillStyle = "rgba(10, 12, 18, 0.5)";
        ctx.fillRect(node.x, node.y, node.w, node.h);
      } else {
        const size = Math.max(14, Math.min(node.h - 12, 34));
        const tileX = node.x + 8;
        const tileY = node.y + (node.h - size) / 2;
        ctx.save();
        roundRectPath(ctx, tileX, tileY, size, size, 6);
        ctx.clip();
        drawGifCover(ctx, gif, frameIndex, tileX, tileY, size, size);
        ctx.restore();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
        ctx.lineWidth = 1;
        roundRectPath(ctx, tileX, tileY, size, size, 6);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawEdge(
      ctx: CanvasRenderingContext2D,
      edge: DiagramEdge,
      gif: DecodedGif,
      frameIndex: number,
    ): void {
      const from = nodeById.get(edge.from);
      const to = nodeById.get(edge.to);
      if (!from || !to) return;
      const geometry = edgeGeometry(edge, from, to);
      const point = edgeStickerPoint(edge, geometry, edge.gifPlacement ?? "midpoint");
      const half = STICKER_SIZE / 2;
      ctx.save();
      roundRectPath(
        ctx,
        point.x - half - 2,
        point.y - half - 2,
        STICKER_SIZE + 4,
        STICKER_SIZE + 4,
        9,
      );
      ctx.fillStyle = "#0e0e12";
      ctx.fill();
      ctx.restore();
      ctx.save();
      roundRectPath(ctx, point.x - half, point.y - half, STICKER_SIZE, STICKER_SIZE, 7);
      ctx.clip();
      drawGifCover(
        ctx,
        gif,
        frameIndex,
        point.x - half,
        point.y - half,
        STICKER_SIZE,
        STICKER_SIZE,
      );
      ctx.restore();
    }

    const draw = (elapsedMs: number): void => {
      elapsedRef.current = elapsedMs;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      const pixelWidth = Math.max(1, Math.round(rect.width * dpr));
      const pixelHeight = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const scale = Math.min(rect.width / viewWidth, rect.height / viewHeight);
      const offsetX = (rect.width - viewWidth * scale) / 2;
      const offsetY = (rect.height - viewHeight * scale) / 2;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.translate(offsetX, offsetY);
      ctx.scale(scale, scale);
      if (layer === "node") {
        for (const item of resolvedNodes) {
          drawNode(ctx, item.node, item.gif, frameIndexAt(item.gif, elapsedMs));
        }
      } else {
        for (const item of resolvedEdges) {
          drawEdge(ctx, item.edge, item.gif, frameIndexAt(item.gif, elapsedMs));
        }
      }
    };

    drawRef.current = draw;
    const hasGifs = resolvedNodes.length > 0 || resolvedEdges.length > 0;
    const animated =
      hasGifs &&
      (resolvedNodes.some((item) => item.gif.frames.length > 1) ||
        resolvedEdges.some((item) => item.gif.frames.length > 1));
    if (!hasGifs) {
      setGifState("idle");
      draw(0);
      return () => {
        drawRef.current = null;
      };
    }
    if (reducedMotion) {
      setGifState("reduced-motion");
      draw(0);
      return () => {
        drawRef.current = null;
      };
    }
    if (!visible) {
      setGifState("paused-offscreen");
      draw(0);
      return () => {
        drawRef.current = null;
      };
    }
    if (!animated) {
      setGifState("static");
      draw(0);
      return () => {
        drawRef.current = null;
      };
    }
    setGifState("playing");
    const start = performance.now();
    let frameKey = "";
    let raf = 0;
    const tick = (now: number) => {
      const elapsed = now - start;
      const key = [
        ...resolvedNodes.map((item) => `n:${item.node.id}:${frameIndexAt(item.gif, elapsed)}`),
        ...resolvedEdges.map((item) => `e:${item.edge.id}:${frameIndexAt(item.gif, elapsed)}`),
      ].join("|");
      if (key !== frameKey) {
        frameKey = key;
        draw(elapsed);
      }
      raf = requestAnimationFrame(tick);
    };
    draw(0);
    frameKey = [
      ...resolvedNodes.map((item) => `n:${item.node.id}:${frameIndexAt(item.gif, 0)}`),
      ...resolvedEdges.map((item) => `e:${item.edge.id}:${frameIndexAt(item.gif, 0)}`),
    ].join("|");
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      drawRef.current = null;
    };
  }, [layer, graph, frames, visible, reducedMotion, viewWidth, viewHeight]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      drawRef.current?.(elapsedRef.current);
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      className={`diagramGifLayer ${layer === "node" ? "diagramGifNodeLayer" : "diagramGifEdgeLayer"}`}
      data-gif-layer={layer}
      data-gif-state={gifState}
      data-gif-decorations={decorationCount}
      data-gif-offscreen={visible ? "false" : "true"}
      data-gif-reduced-motion={reducedMotion ? "true" : "false"}
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="diagramGifCanvas" />
    </div>
  );
}
