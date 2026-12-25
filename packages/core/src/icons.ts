import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { assertGardenWritable } from "./gardenSettings";

/** Curated offline icon catalog: Iconify-style names with self-contained 24x24 SVG bodies. */
export interface CatalogIcon {
  name: string;
  label: string;
  keywords: string[];
  body: string;
}

export const ICON_VIEW_BOX = "0 0 24 24";

function catalogIcon(name: string, label: string, keywords: string[], body: string): CatalogIcon {
  return { name, label, keywords, body };
}

export const ICON_CATALOG: readonly CatalogIcon[] = [
  catalogIcon(
    "logos:postgres",
    "PostgreSQL",
    ["postgres", "postgresql", "database", "sql", "elephant"],
    '<ellipse cx="12" cy="6" rx="8" ry="3.2" fill="#336791"/><path d="M4 6v6c0 1.8 3.6 3.2 8 3.2s8-1.4 8-3.2V6Z" fill="#2b5a80"/><path d="M4 12v6c0 1.8 3.6 3.2 8 3.2s8-1.4 8-3.2v-6Z" fill="#244f70"/><path d="M7 8.5c1.4 1 3.4 1.4 5 1.4s3.6-.4 5-1.4" fill="none" stroke="#9fd0ff" stroke-width="1.2"/>',
  ),
  catalogIcon(
    "logos:mysql",
    "MySQL",
    ["mysql", "database", "sql", "mariadb"],
    '<ellipse cx="12" cy="6" rx="8" ry="3.2" fill="#00758F"/><path d="M4 6v6c0 1.8 3.6 3.2 8 3.2s8-1.4 8-3.2V6Z" fill="#00617A"/><path d="M4 12v6c0 1.8 3.6 3.2 8 3.2s8-1.4 8-3.2v-6Z" fill="#F29111" opacity="0.9"/>',
  ),
  catalogIcon(
    "logos:redis",
    "Redis",
    ["redis", "cache", "database", "key-value"],
    '<path d="M3 8l9-3 9 3-9 3-9-3Z" fill="#DC382D"/><path d="M3 12l9-3 9 3-9 3-9-3Z" fill="#B8271E"/><path d="M3 16l9-3 9 3-9 3-9-3Z" fill="#8F1D16"/><circle cx="7" cy="8" r="1" fill="#fff"/>',
  ),
  catalogIcon(
    "logos:mongodb",
    "MongoDB",
    ["mongodb", "mongo", "database", "nosql"],
    '<path d="M12 2c4 4 6 8 6 12a6 6 0 0 1-12 0c0-4 2-8 6-12Z" fill="#47A248"/><path d="M12 4v17" stroke="#116149" stroke-width="1.4"/>',
  ),
  catalogIcon(
    "logos:docker",
    "Docker",
    ["docker", "container", "whale", "containerization"],
    '<path d="M4 14c0-1.1.9-2 2-2h12a2 2 0 0 1 2 2v3a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-3Z" fill="#2496ED"/><path d="M5 16c2.5 1.4 11.5 1.4 14 0" fill="none" stroke="#bfe3ff" stroke-width="1.2" stroke-linecap="round"/><rect x="6" y="8" width="3" height="3" fill="#2496ED"/><rect x="10" y="8" width="3" height="3" fill="#2496ED"/><rect x="14" y="8" width="3" height="3" fill="#2496ED"/><rect x="8" y="5" width="3" height="3" fill="#55b6f5"/><rect x="12" y="5" width="3" height="3" fill="#55b6f5"/><circle cx="7" cy="16" r="1" fill="#cfe9ff"/>',
  ),
  catalogIcon(
    "logos:kubernetes",
    "Kubernetes",
    ["kubernetes", "k8s", "container", "orchestration"],
    '<path d="M12 2.5l7.5 3.6 1.8 8-5.2 6.4H7.9L2.7 14.1l1.8-8L12 2.5Z" fill="#326CE5"/><circle cx="12" cy="12" r="2.4" fill="#fff"/><path d="M12 5v4M12 15v4M5.5 9l3.8 1.5M14.7 13.5l3.8 1.5M18.5 9l-3.8 1.5M9.3 13.5L5.5 15" fill="none" stroke="#fff" stroke-width="1.3"/>',
  ),
  catalogIcon(
    "logos:react",
    "React",
    ["react", "frontend", "ui", "javascript"],
    '<circle cx="12" cy="12" r="2.2" fill="#61DAFB"/><g fill="none" stroke="#61DAFB" stroke-width="1.3"><ellipse cx="12" cy="12" rx="9" ry="3.8"/><ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(120 12 12)"/></g>',
  ),
  catalogIcon(
    "logos:typescript-icon",
    "TypeScript",
    ["typescript", "ts", "language"],
    '<rect x="3" y="3" width="18" height="18" rx="3" fill="#3178C6"/><path d="M7.5 19h9" stroke="#7db7ee" stroke-width="1.2" stroke-linecap="round"/><text x="12" y="15.5" text-anchor="middle" font-family="Arial, sans-serif" font-size="8" font-weight="700" fill="#fff">TS</text>',
  ),
  catalogIcon(
    "logos:nodejs-icon",
    "Node.js",
    ["node", "nodejs", "javascript", "runtime"],
    '<path d="M12 2l8.7 5v10L12 22l-8.7-5V7L12 2Z" fill="#339933"/><text x="12" y="16" text-anchor="middle" font-family="Arial, sans-serif" font-size="7.5" font-weight="700" fill="#fff">JS</text>',
  ),
  catalogIcon(
    "logos:python",
    "Python",
    ["python", "language", "py"],
    '<path d="M12 2.5c-3 0-5 1.5-5 3.8V9h5.2V10H5.4C3.5 10 2.3 11.7 2.3 14s1.2 3.8 3.1 3.8h1.5v-2.7c0-1.5 1.2-2.7 2.7-2.7h4.8c1.6 0 2.7-1.1 2.7-2.6V6.3c0-2.3-2-3.8-5.1-3.8Z" fill="#3776AB"/><path d="M12 21.5c3 0 5-1.5 5-3.8V15h-5.2v-1h6.8c1.9 0 3.1-1.7 3.1-4s-1.2-3.8-3.1-3.8h-1.5v2.7c0 1.5-1.2 2.7-2.7 2.7H9.6c-1.6 0-2.7 1.1-2.7 2.6v2.2c0 2.3 2 3.8 5.1 3.8Z" fill="#FFD43B"/><circle cx="9.5" cy="5.8" r="1" fill="#fff"/><circle cx="14.5" cy="18.2" r="1" fill="#3776AB"/>',
  ),
  catalogIcon(
    "logos:go",
    "Go",
    ["go", "golang", "language"],
    '<circle cx="12" cy="12" r="9" fill="#00ADD8"/><path d="M7 13.5c1.5 1.2 8.5 1.2 10 0" fill="none" stroke="#e0f7ff" stroke-width="1.2" stroke-linecap="round"/><text x="12" y="11" text-anchor="middle" font-family="Arial, sans-serif" font-size="7.5" font-weight="700" fill="#fff">GO</text>',
  ),
  catalogIcon(
    "logos:rust",
    "Rust",
    ["rust", "language", "cargo"],
    '<circle cx="12" cy="12" r="5" fill="none" stroke="#CE422B" stroke-width="2.4"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M19.1 4.9l-2.8 2.8M7.7 16.3l-2.8 2.8" fill="none" stroke="#CE422B" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="12" r="1.6" fill="#CE422B"/>',
  ),
  catalogIcon(
    "logos:java",
    "Java",
    ["java", "jvm", "language"],
    '<path d="M5 9h12v6a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5V9Z" fill="#007396"/><path d="M17 10h1.6a2.4 2.4 0 0 1 0 4.8H17" fill="none" stroke="#007396" stroke-width="1.6"/><path d="M9 3c-1.2 1.4 1.2 2.2 0 3.6M13 3c-1.2 1.4 1.2 2.2 0 3.6" fill="none" stroke="#F89820" stroke-width="1.4" stroke-linecap="round"/>',
  ),
  catalogIcon(
    "logos:aws",
    "AWS",
    ["aws", "amazon", "cloud"],
    '<path d="M7 16h10a4 4 0 0 0 .6-7.9A6 6 0 0 0 6 7.4 4.3 4.3 0 0 0 7 16Z" fill="#FF9900"/><path d="M5 19c4 1.8 10 1.8 14 0" fill="none" stroke="#FF9900" stroke-width="1.6" stroke-linecap="round"/><path d="M17.5 18l1.8 1.1-1.9.9" fill="none" stroke="#FF9900" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  ),
  catalogIcon(
    "logos:google-cloud-platform",
    "Google Cloud",
    ["gcp", "google cloud", "cloud"],
    '<path d="M7.5 17h9a3.8 3.8 0 0 0 .6-7.5A5.8 5.8 0 0 0 6.4 8.6 4.2 4.2 0 0 0 7.5 17Z" fill="#4285F4"/><path d="M7.5 17H12v-3H6.4a4 4 0 0 0 1.1 3Z" fill="#34A853"/><path d="M12 14h4.5a3.8 3.8 0 0 0 .6-4.5L13.5 12 12 14Z" fill="#EA4335"/><path d="M13.5 12l3.6-2.5A5.8 5.8 0 0 0 6.4 8.6L9 11l4.5 1Z" fill="#FBBC05"/>',
  ),
  catalogIcon(
    "logos:cloudflare",
    "Cloudflare",
    ["cloudflare", "cdn", "cloud", "dns"],
    '<path d="M8 16.5h8.5a3.4 3.4 0 0 0 .6-6.7 5.2 5.2 0 0 0-9.8-1.4A3.8 3.8 0 0 0 8 16.5Z" fill="#F38020"/><path d="M15.8 14.6h1.7a2.1 2.1 0 0 0 .4-4.1 3.2 3.2 0 0 0-2.1-2.2" fill="none" stroke="#FAAE40" stroke-width="1.4" stroke-linecap="round"/>',
  ),
  catalogIcon(
    "logos:nginx",
    "NGINX",
    ["nginx", "web server", "proxy", "load balancer"],
    '<path d="M12 2l8.7 5v10L12 22l-8.7-5V7L12 2Z" fill="#009639"/><path d="M9 16V8l6 8V8" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  ),
  catalogIcon(
    "logos:graphql",
    "GraphQL",
    ["graphql", "api", "query"],
    '<path d="M12 2.8l8 4.6v9.2l-8 4.6-8-4.6V7.4l8-4.6Z" fill="none" stroke="#E10098" stroke-width="1.5"/><circle cx="12" cy="2.8" r="1.4" fill="#E10098"/><circle cx="20" cy="7.4" r="1.4" fill="#E10098"/><circle cx="20" cy="16.6" r="1.4" fill="#E10098"/><circle cx="12" cy="21.2" r="1.4" fill="#E10098"/><circle cx="4" cy="16.6" r="1.4" fill="#E10098"/><circle cx="4" cy="7.4" r="1.4" fill="#E10098"/>',
  ),
  catalogIcon(
    "logos:github-icon",
    "GitHub",
    ["github", "git", "code", "repository"],
    '<circle cx="12" cy="12" r="9.2" fill="#e6edf3"/><path d="M9 19.5v-2.8c-2.5.5-3-1.2-3-1.2-.4-1-1-1.3-1-1.3-.8-.6.1-.6.1-.6.9.1 1.4 1 1.4 1 .8 1.4 2.1 1 2.6.8.1-.6.3-1 .6-1.3-2-.2-4.1-1-4.1-4.5 0-1 .3-1.8.9-2.4-.1-.2-.4-1.1.1-2.3 0 0 .8-.2 2.5 1a8.7 8.7 0 0 1 4.6 0c1.7-1.2 2.5-1 2.5-1 .5 1.2.2 2.1.1 2.3.6.6.9 1.4.9 2.4 0 3.5-2.1 4.3-4.1 4.5.3.3.6.8.6 1.6v3.8" fill="#0d1117"/>',
  ),
  catalogIcon(
    "logos:git-icon",
    "Git",
    ["git", "version control", "scm"],
    '<path d="M12 2.5l9.5 9.5-9.5 9.5L2.5 12 12 2.5Z" fill="#F05032"/><path d="M9 9v6M9 12c0-1.6 1.3-2.5 3-2.5h2.5M14 8.5v2.5" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/><circle cx="9" cy="7.5" r="1.3" fill="#fff"/><circle cx="15" cy="9" r="1.3" fill="#fff"/><circle cx="9" cy="16" r="1.3" fill="#fff"/>',
  ),
  catalogIcon(
    "logos:javascript",
    "JavaScript",
    ["javascript", "js", "language"],
    '<rect x="3" y="3" width="18" height="18" rx="3" fill="#F7DF1E"/><path d="M7.5 19h9" stroke="#b8a200" stroke-width="1.2" stroke-linecap="round"/><text x="12" y="15.5" text-anchor="middle" font-family="Arial, sans-serif" font-size="8" font-weight="700" fill="#1f2937">JS</text>',
  ),
  catalogIcon(
    "logos:linux-tux",
    "Linux",
    ["linux", "tux", "os", "kernel"],
    '<ellipse cx="12" cy="13.5" rx="6.5" ry="7.5" fill="#111827"/><ellipse cx="12" cy="15" rx="4" ry="5.5" fill="#f8fafc"/><ellipse cx="9.8" cy="7.8" rx="2" ry="2.4" fill="#111827"/><ellipse cx="14.2" cy="7.8" rx="2" ry="2.4" fill="#111827"/><ellipse cx="12" cy="10.3" rx="1.3" ry="1" fill="#f59e0b"/><circle cx="9.8" cy="8" r="0.7" fill="#fff"/><circle cx="14.2" cy="8" r="0.7" fill="#fff"/>',
  ),
  catalogIcon(
    "logos:apple",
    "Apple",
    ["apple", "macos", "ios", "os"],
    '<path d="M15.5 12.6c0-2.1 1.7-3.1 1.8-3.2-1-1.4-2.5-1.6-3-1.7-1.3-.1-2.5.8-3.2.8-.7 0-1.7-.8-2.8-.8-1.4 0-2.8.9-3.5 2.2-1.5 2.6-.4 6.5 1.1 8.6.7 1 1.5 2.2 2.6 2.1 1-.1 1.4-.7 2.7-.7 1.2 0 1.6.7 2.7.6 1.1 0 1.8-1 2.5-2 .8-1.2 1.1-2.3 1.1-2.4-.1 0-2-.8-2-3.5Z" fill="#e2e8f0"/><path d="M13.7 5.8c.6-.7 1-1.7.9-2.7-.9.1-1.9.6-2.5 1.3-.5.6-1 1.6-.9 2.6 1 0 2-.5 2.5-1.2Z" fill="#e2e8f0"/>',
  ),
  catalogIcon(
    "logos:android-icon",
    "Android",
    ["android", "mobile", "os"],
    '<path d="M6 10h12v7a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-7Z" fill="#3DDC84"/><path d="M8 10a4 4 0 0 1 8 0" fill="#3DDC84"/><path d="M8.5 5.5L7 3.6M15.5 5.5L17 3.6" stroke="#3DDC84" stroke-width="1.4" stroke-linecap="round"/><circle cx="9.5" cy="8.3" r="0.9" fill="#fff"/><circle cx="14.5" cy="8.3" r="0.9" fill="#fff"/><rect x="4" y="10.5" width="2" height="6" rx="1" fill="#3DDC84"/><rect x="18" y="10.5" width="2" height="6" rx="1" fill="#3DDC84"/>',
  ),
  catalogIcon(
    "logos:stripe",
    "Stripe",
    ["stripe", "payments", "billing"],
    '<rect x="3" y="3" width="18" height="18" rx="4" fill="#635BFF"/><path d="M15 8.6c-1.6-.9-4.3-1.3-5.8-.2-1.7 1.1-1.3 3 .4 3.7 2 .8 4.6.9 4.3 3-.2 1.8-3 2.3-5.4 1.3" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/>',
  ),
  catalogIcon(
    "logos:slack-icon",
    "Slack",
    ["slack", "chat", "team"],
    '<path d="M4 10h7v3H4a1.5 1.5 0 0 1 0-3Z" fill="#36C5F0"/><path d="M13 11h7a1.5 1.5 0 0 1 0 3h-7v-3Z" fill="#2EB67D"/><path d="M10 4h3v7h-3V4a1.5 1.5 0 0 1 3 0Z" fill="#ECB22E"/><path d="M11 13h3v7a1.5 1.5 0 0 1-3 0v-7Z" fill="#E01E5A"/>',
  ),
  catalogIcon(
    "logos:firebase",
    "Firebase",
    ["firebase", "google", "realtime", "database"],
    '<path d="M5 18L8.5 4l4 6.2L14.5 7 19 18H5Z" fill="#FFCA28"/><path d="M5 18l5.5-8.5L14.5 7 19 18H5Z" fill="#FFA000"/><path d="M12.5 10.2L9.5 7l-1 3.5 4 7.5 6-1.5-6-6.3Z" fill="#F57C00"/>',
  ),
  catalogIcon(
    "logos:supabase",
    "Supabase",
    ["supabase", "database", "postgres", "backend"],
    '<path d="M13.5 2.5L4.8 13.2c-.5.6 0 1.5.8 1.5h6.4v6.8l8.7-10.7c.5-.6 0-1.5-.8-1.5h-6.4V2.5Z" fill="#3ECF8E"/>',
  ),
  catalogIcon(
    "logos:vercel-icon",
    "Vercel",
    ["vercel", "deploy", "hosting"],
    '<path d="M12 4l9 15.5H3L12 4Z" fill="#f8fafc"/>',
  ),
];

export type IconSource = "iconify" | "custom";

export interface IconResult {
  /** Canonical icon name: an Iconify name or `custom:<id>`. */
  name: string;
  label: string;
  source: IconSource;
  body: string;
  viewBox: string;
  /** Custom icon id (only for custom icons). */
  id?: string;
  /** Full sanitized SVG (only for custom icons). */
  svg?: string;
}

export interface CustomIconRow {
  id: string;
  name: string;
  svg: string;
  view_box: string;
  created_at: string;
}

export interface CustomIcon {
  id: string;
  name: string;
  icon: string;
  source: "custom";
  svg: string;
  viewBox: string;
  body: string;
  createdAt: string;
}

export class IconError extends Error {
  readonly code: "invalid" | "not_found";

  constructor(code: "invalid" | "not_found", message: string) {
    super(message);
    this.name = "IconError";
    this.code = code;
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";

const ALLOWED_SVG_TAGS = new Set([
  "g",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon",
  "defs",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
  "mask",
  "title",
  "desc",
  "text",
  "tspan",
]);

const DRAWING_TAGS = new Set(["path", "circle", "ellipse", "rect", "line", "polyline", "polygon"]);

const FORBIDDEN_SVG_TAGS = new Set([
  "script",
  "foreignObject",
  "iframe",
  "object",
  "embed",
  "image",
  "use",
  "animate",
  "animateMotion",
  "animateTransform",
  "set",
  "style",
  "link",
  "meta",
  "base",
  "audio",
  "video",
  "handler",
  "feImage",
]);

const ALLOWED_SVG_ATTRS = new Set([
  "id",
  "class",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "stroke-miterlimit",
  "opacity",
  "transform",
  "d",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "width",
  "height",
  "points",
  "offset",
  "stop-color",
  "stop-opacity",
  "viewBox",
  "xmlns",
  "clip-path",
  "clip-rule",
  "mask",
  "gradientUnits",
  "gradientTransform",
  "preserveAspectRatio",
  "color",
  "display",
  "visibility",
  "font-family",
  "font-size",
  "font-weight",
  "text-anchor",
  "dominant-baseline",
  "dx",
  "dy",
  "style",
]);

const ATTR_PATTERN = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const MAX_ICON_NAME = 80;
const MAX_SVG_CHARS = 20_000;

function iconBodyFromSvg(svg: string): string {
  const start = svg.indexOf(">");
  const end = svg.lastIndexOf("</svg>");
  if (start < 0 || end <= start) return "";
  return svg.slice(start + 1, end).trim();
}

function parseRootAttributes(attrText: string, context: string): Map<string, string> {
  const attrs = new Map<string, string>();
  let cursor = 0;
  ATTR_PATTERN.lastIndex = 0;
  let match = ATTR_PATTERN.exec(attrText);
  while (match) {
    if (attrText.slice(cursor, match.index).trim().length > 0) {
      throw new IconError("invalid", `${context} has malformed attributes.`);
    }
    const name = match[1] as string;
    const value = match[2] ?? match[3] ?? "";
    if (name.toLowerCase().startsWith("on")) {
      throw new IconError(
        "invalid",
        `Custom SVG must not contain event handler attributes (${name}).`,
      );
    }
    if (!ALLOWED_SVG_ATTRS.has(name)) {
      throw new IconError("invalid", `Custom SVG attribute "${name}" is not allowed.`);
    }
    attrs.set(name, value);
    cursor = ATTR_PATTERN.lastIndex;
    match = ATTR_PATTERN.exec(attrText);
  }
  if (attrText.slice(cursor).trim().length > 0) {
    throw new IconError("invalid", `${context} has malformed attributes.`);
  }
  return attrs;
}

function checkAttributeValues(attrs: Map<string, string>, context: string): void {
  for (const [name, rawValue] of attrs) {
    const value = rawValue.trim();
    const compact = value.replace(/\s+/g, "").toLowerCase();
    if (name === "xmlns") {
      if (value !== SVG_NS && value !== SVG_NS.replace("http://", "https://")) {
        throw new IconError("invalid", `${context} uses a disallowed xmlns value.`);
      }
      continue;
    }
    if (name === "style" && (value.includes("\\") || value.includes("&"))) {
      throw new IconError(
        "invalid",
        "Custom SVG style attributes must not use escapes or entities.",
      );
    }
    if (
      compact.includes("javascript:") ||
      compact.includes("vbscript:") ||
      compact.includes("data:") ||
      compact.includes("expression(") ||
      compact.includes("@import")
    ) {
      throw new IconError("invalid", `${context} contains a disallowed URL or script value.`);
    }
    if (
      /url\s*\(\s*(['"]?)/i.test(value) &&
      !/^\s*url\(\s*['"]?#[A-Za-z0-9_-]+['"]?\s*\)\s*$/i.test(value)
    ) {
      throw new IconError("invalid", `${context} must not reference external resources.`);
    }
    if (/https?:\/\//i.test(value) || value.startsWith("//")) {
      throw new IconError("invalid", `${context} must not reference external resources.`);
    }
  }
}

function parseViewBox(attrs: Map<string, string>): string {
  const raw = attrs.get("viewBox");
  if (raw !== undefined) {
    const parts = raw
      .trim()
      .split(/[\s,]+/)
      .map((part) => Number(part));
    if (
      parts.length !== 4 ||
      parts.some((part) => !Number.isFinite(part)) ||
      (parts[2] as number) <= 0 ||
      (parts[3] as number) <= 0 ||
      (parts[2] as number) > 10000 ||
      (parts[3] as number) > 10000
    ) {
      throw new IconError(
        "invalid",
        "Custom SVG viewBox must be four finite numbers with positive size.",
      );
    }
    return parts.join(" ");
  }
  const width = Number(attrs.get("width"));
  const height = Number(attrs.get("height"));
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return `0 0 ${width} ${height}`;
  }
  return "0 0 24 24";
}

function validateAllowedTag(tagName: string): void {
  if (FORBIDDEN_SVG_TAGS.has(tagName)) {
    throw new IconError("invalid", `Custom SVG must not contain <${tagName}> elements.`);
  }
  if (!ALLOWED_SVG_TAGS.has(tagName)) {
    throw new IconError("invalid", `Custom SVG element <${tagName}> is not allowed.`);
  }
}

function validateInnerMarkup(inner: string): void {
  const stack: string[] = [];
  let drawingCount = 0;
  let cursor = 0;
  const tagPattern = /<\/?([A-Za-z][\w:.-]*)([^>]*)>/g;
  let match = tagPattern.exec(inner);
  while (match) {
    const text = inner.slice(cursor, match.index);
    if (text.trim().length > 0 && !stack.some((tag) => tag === "text" || tag === "tspan")) {
      throw new IconError("invalid", "Custom SVG must not contain stray text outside elements.");
    }
    const full = match[0];
    const tagName = match[1] as string;
    const attrText = match[2] as string;
    cursor = tagPattern.lastIndex;
    const closing = full.startsWith("</");
    const selfClosing = full.endsWith("/>");
    if (closing) {
      if (attrsHaveContent(attrText)) {
        throw new IconError("invalid", `Custom SVG closing tag </${tagName}> has attributes.`);
      }
      const open = stack.pop();
      if (open !== tagName) {
        throw new IconError("invalid", `Custom SVG has an unexpected closing tag </${tagName}>.`);
      }
      continue;
    }
    validateAllowedTag(tagName);
    if (DRAWING_TAGS.has(tagName)) drawingCount += 1;
    const attrs = parseRootAttributes(
      selfClosing ? attrText.replace(/\/\s*$/, "") : attrText,
      `<${tagName}>`,
    );
    checkAttributeValues(attrs, `<${tagName}>`);
    if (!selfClosing) stack.push(tagName);
    match = tagPattern.exec(inner);
  }
  const tail = inner.slice(cursor);
  if (
    tail.includes("<") ||
    (tail.trim().length > 0 && !stack.some((tag) => tag === "text" || tag === "tspan"))
  ) {
    throw new IconError("invalid", "Custom SVG markup is malformed.");
  }
  if (stack.length > 0) {
    throw new IconError(
      "invalid",
      `Custom SVG has an unclosed <${stack[stack.length - 1]}> element.`,
    );
  }
  if (drawingCount === 0) {
    throw new IconError("invalid", "Custom SVG must contain at least one drawing element.");
  }
}

function attrsHaveContent(attrText: string): boolean {
  return attrText.replace(/\/\s*$/, "").trim().length > 0;
}

export interface SanitizedSvg {
  svg: string;
  viewBox: string;
  body: string;
}

/** Validate and normalize an uploaded SVG so it contains no scripts, handlers, foreign objects or external refs. */
export function sanitizeCustomSvg(raw: unknown): SanitizedSvg {
  if (typeof raw !== "string") {
    throw new IconError("invalid", "Custom SVG must be a string.");
  }
  if (raw.length === 0 || raw.trim().length === 0) {
    throw new IconError("invalid", "Custom SVG cannot be empty.");
  }
  if (raw.length > MAX_SVG_CHARS) {
    throw new IconError("invalid", `Custom SVG must be at most ${MAX_SVG_CHARS} characters.`);
  }
  let source = raw.replace(/<!--[\s\S]*?-->/g, "").trim();
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) {
    throw new IconError("invalid", "Custom SVG must not contain DTD or entity declarations.");
  }
  if (/^\s*<\?xml[\s\S]*?\?>/i.test(source)) {
    source = source.replace(/^\s*<\?xml[\s\S]*?\?>/i, "").trim();
  }
  if (source.includes("<?")) {
    throw new IconError("invalid", "Custom SVG must not contain processing instructions.");
  }
  for (const tag of FORBIDDEN_SVG_TAGS) {
    if (new RegExp(`<\\s*${tag}\\b`, "i").test(source)) {
      throw new IconError("invalid", `Custom SVG must not contain <${tag}> elements.`);
    }
  }
  if (/\son[a-z]+\s*=/i.test(source)) {
    throw new IconError("invalid", "Custom SVG must not contain event handler attributes.");
  }
  if (/(?:xlink:)?href\s*=/i.test(source)) {
    throw new IconError("invalid", "Custom SVG must not contain href references.");
  }
  const rootMatch = /^<svg\b([^>]*)>([\s\S]*)<\/svg>$/i.exec(source);
  if (!rootMatch) {
    throw new IconError("invalid", "Custom SVG must be a single <svg> root element.");
  }
  const rootAttrsText = rootMatch[1] as string;
  const innerRaw = (rootMatch[2] as string).trim();
  if (rootAttrsText.trimEnd().endsWith("/")) {
    throw new IconError("invalid", "Custom SVG must contain at least one drawing element.");
  }
  const rootAttrs = parseRootAttributes(rootAttrsText, "<svg>");
  checkAttributeValues(rootAttrs, "<svg>");
  const viewBox = parseViewBox(rootAttrs);
  validateInnerMarkup(innerRaw);
  if (innerRaw.length === 0) {
    throw new IconError("invalid", "Custom SVG must contain at least one drawing element.");
  }
  const inner = `${innerRaw}`;
  const svg = `<svg xmlns="${SVG_NS}" viewBox="${viewBox}">${inner}</svg>`;
  return { svg, viewBox, body: inner };
}

function validateCustomIconName(raw: unknown): string {
  if (raw === undefined || raw === null) return "Custom icon";
  if (typeof raw !== "string") {
    throw new IconError("invalid", "Custom icon name must be a string.");
  }
  const name = raw.trim();
  if (name.length === 0 || name.length > MAX_ICON_NAME) {
    throw new IconError("invalid", `Custom icon name must be 1 to ${MAX_ICON_NAME} characters.`);
  }
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    if (code < 32 || code === 127) {
      throw new IconError("invalid", "Custom icon name must not contain control characters.");
    }
  }
  return name;
}

function rowToCustomIcon(row: CustomIconRow): CustomIcon {
  return {
    id: row.id,
    name: row.name,
    icon: `custom:${row.id}`,
    source: "custom",
    svg: row.svg,
    viewBox: row.view_box,
    body: iconBodyFromSvg(row.svg),
    createdAt: row.created_at,
  };
}

const CUSTOM_ICON_COLUMNS = "id, name, svg, view_box, created_at";

export function listCustomIcons(db: Database): CustomIcon[] {
  return db
    .query<CustomIconRow, []>(
      `SELECT ${CUSTOM_ICON_COLUMNS} FROM custom_icons ORDER BY created_at ASC, id ASC`,
    )
    .all()
    .map(rowToCustomIcon);
}

export function getCustomIcon(db: Database, id: string): CustomIcon | null {
  const row = db
    .query<CustomIconRow, [string]>(`SELECT ${CUSTOM_ICON_COLUMNS} FROM custom_icons WHERE id = ?`)
    .get(id);
  return row ? rowToCustomIcon(row) : null;
}

export function getCustomIconByIconName(db: Database, icon: string): CustomIcon | null {
  if (!icon.startsWith("custom:")) return null;
  return getCustomIcon(db, icon.slice("custom:".length));
}

const uploadIconSchema = z
  .object({
    name: z.unknown().optional(),
    svg: z.unknown(),
  })
  .strict();

export interface StoreCustomIconResult {
  icon: CustomIcon;
}

/** Validate, sanitize and persist an uploaded custom SVG icon in this Garden. */
export function storeCustomIcon(db: Database, rawInput: unknown): StoreCustomIconResult {
  assertGardenWritable(db);
  const parsed = uploadIconSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new IconError("invalid", "Custom icon upload needs { name?, svg }.");
  }
  const name = validateCustomIconName(parsed.data.name);
  const sanitized = sanitizeCustomSvg(parsed.data.svg);
  const id = randomUUID();
  const now = new Date().toISOString();
  db.query(
    "INSERT INTO custom_icons (id, name, svg, view_box, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(id, name, sanitized.svg, sanitized.viewBox, now);
  return {
    icon: {
      id,
      name,
      icon: `custom:${id}`,
      source: "custom",
      svg: sanitized.svg,
      viewBox: sanitized.viewBox,
      body: sanitized.body,
      createdAt: now,
    },
  };
}

function catalogToResult(entry: CatalogIcon): IconResult {
  return {
    name: entry.name,
    label: entry.label,
    source: "iconify",
    body: entry.body,
    viewBox: ICON_VIEW_BOX,
  };
}

function customToResult(icon: CustomIcon): IconResult {
  return {
    name: icon.icon,
    label: icon.name,
    source: "custom",
    body: icon.body,
    viewBox: icon.viewBox,
    id: icon.id,
    svg: icon.svg,
  };
}

function searchScore(
  haystack: string,
  tokens: string[],
  label: string,
  name: string,
  query: string,
): number {
  if (tokens.length === 0) return 10;
  if (!tokens.every((token) => haystack.includes(token))) return -1;
  const normalizedName = name.toLowerCase();
  const normalizedLabel = label.toLowerCase();
  if (normalizedName === query) return 0;
  if (normalizedName.startsWith(query)) return 1;
  if (normalizedLabel === query) return 2;
  if (normalizedLabel.startsWith(query)) return 3;
  if (normalizedName.includes(query)) return 4;
  if (normalizedLabel.includes(query)) return 5;
  return 6;
}

/** Search both the curated offline catalog and this Garden's custom icons (if a Garden is given). */
export function searchIcons(db: Database | null, query: string, limit = 40): IconResult[] {
  const text = typeof query === "string" ? query.trim().toLowerCase() : "";
  const tokens = text.split(/\s+/).filter(Boolean);
  const scored: Array<{ score: number; order: number; result: IconResult }> = [];
  let order = 0;
  for (const entry of ICON_CATALOG) {
    const haystack = `${entry.name} ${entry.label} ${entry.keywords.join(" ")}`.toLowerCase();
    const score = searchScore(haystack, tokens, entry.label, entry.name, text);
    if (score >= 0) scored.push({ score, order, result: catalogToResult(entry) });
    order += 1;
  }
  for (const icon of db ? listCustomIcons(db) : []) {
    const haystack = `${icon.icon} ${icon.name} custom`.toLowerCase();
    const score = searchScore(haystack, tokens, icon.name, icon.icon, text);
    if (score >= 0) scored.push({ score, order, result: customToResult(icon) });
    order += 1;
  }
  const sorted = scored.sort((left, right) => left.score - right.score || left.order - right.order);
  const max = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.trunc(limit))) : 40;
  return sorted.slice(0, max).map((item) => item.result);
}

const ICONIFY_NAME_RE = /^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9._-]*$/i;

/** Icon names are either Iconify syntax (`collection:name`) or `custom:<id>` for an uploaded icon. */
export function isValidIconNameSyntax(name: string): boolean {
  if (name.startsWith("custom:")) return name.length > "custom:".length;
  return ICONIFY_NAME_RE.test(name);
}

/** Folder-safe icon reference check used by diagram node validation. */
export function resolveIconReference(
  db: Database,
  icon: string,
): { kind: "iconify" | "custom" } | null {
  if (!isValidIconNameSyntax(icon)) {
    // Also accept a bare custom icon id returned from a previous upload.
    return getCustomIcon(db, icon) ? { kind: "custom" } : null;
  }
  if (icon.startsWith("custom:")) {
    return getCustomIconByIconName(db, icon) ? { kind: "custom" } : null;
  }
  return { kind: "iconify" };
}

/** Render metadata for every icon name used by a diagram graph. */
export function iconDataForNames(
  db: Database,
  names: readonly string[],
): Record<
  string,
  { name: string; label: string; body: string; viewBox: string; source: IconSource }
> {
  const result: Record<
    string,
    { name: string; label: string; body: string; viewBox: string; source: IconSource }
  > = {};
  const unique = [...new Set(names)].sort();
  for (const name of unique) {
    if (!name.startsWith("custom:")) {
      const bare = getCustomIcon(db, name);
      if (bare) {
        result[name] = {
          name,
          label: bare.name,
          body: bare.body,
          viewBox: bare.viewBox,
          source: "custom",
        };
        continue;
      }
    }
    if (name.startsWith("custom:")) {
      const custom = getCustomIconByIconName(db, name);
      if (custom) {
        result[name] = {
          name,
          label: custom.name,
          body: custom.body,
          viewBox: custom.viewBox,
          source: "custom",
        };
      }
      continue;
    }
    const entry = ICON_CATALOG.find((item) => item.name === name);
    if (entry) {
      result[name] = {
        name,
        label: entry.label,
        body: entry.body,
        viewBox: ICON_VIEW_BOX,
        source: "iconify",
      };
    }
  }
  return result;
}
