import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { type OpenResult, TestWorkspace, mutateGardenSqlite } from "../helpers/workspace";

const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";
const GIF_B64 = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const PDF_BYTES = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n",
);
const MP4_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x00,
  0x69, 0x73, 0x6f, 0x6d,
]);

interface AssetMeta {
  id: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  alt: string | null;
  transcript: string | null;
  filename: string | null;
  source: Record<string, unknown>;
  created_at: string;
}

interface CardDto {
  id: string;
  board_id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z: number;
  body: { text: string; asset_id?: string; filename?: string };
  style: Record<string, unknown>;
  rev: number;
  updated_by: string | null;
  updated_at: string;
}

interface ApiErrorBody {
  error: { code: string; message: string };
}

setDefaultTimeout(20_000);

let ws: TestWorkspace;

beforeEach(() => {
  ws = new TestWorkspace();
});

afterEach(async () => {
  await ws.dispose();
});

async function mapBoardId(open: OpenResult, garden: { id: string }): Promise<string> {
  const response = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${garden.id}/boards`,
  );
  const map = response.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  return map.id;
}

async function uploadBytes(
  open: OpenResult,
  gardenId: string,
  bytes: Uint8Array,
  options: { mime?: string; filename?: string; token?: string | null } = {},
): Promise<{ status: number; body: { asset: AssetMeta; deduped: boolean } & ApiErrorBody }> {
  const headers: Record<string, string> = {};
  const token = options.token === undefined ? open.token : options.token;
  if (token) headers.authorization = `Bearer ${token}`;
  if (options.mime) headers["content-type"] = options.mime;
  const params = new URLSearchParams();
  if (options.filename) params.set("filename", options.filename);
  const query = params.toString();
  const response = await fetch(
    `http://127.0.0.1:${open.port}/api/gardens/${gardenId}/assets${query ? `?${query}` : ""}`,
    { method: "POST", headers, body: new Blob([bytes as BlobPart]) },
  );
  const body = (await response.json().catch(() => null)) as {
    asset: AssetMeta;
    deduped: boolean;
  } & ApiErrorBody;
  return { status: response.status, body };
}

async function fetchAssetMeta(
  open: OpenResult,
  assetId: string,
  token: string | null = open.token,
): Promise<{ status: number; body: { asset: AssetMeta } & ApiErrorBody }> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`http://127.0.0.1:${open.port}/api/assets/${assetId}/meta`, {
    headers,
  });
  const body = (await response.json().catch(() => null)) as { asset: AssetMeta } & ApiErrorBody;
  return { status: response.status, body };
}

async function fetchAssetBytes(
  open: OpenResult,
  assetId: string,
  token: string | null = open.token,
): Promise<{ status: number; bytes: Uint8Array; contentType: string | null }> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`http://127.0.0.1:${open.port}/api/assets/${assetId}`, {
    headers,
  });
  return {
    status: response.status,
    bytes: new Uint8Array(await response.arrayBuffer()),
    contentType: response.headers.get("content-type"),
  };
}

test("stores Assets by SHA-256, dedupes across Cards, and keeps shared Assets after removing one reference and restarting", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open, garden);
  const pngBytes = new Uint8Array(Buffer.from(PNG_B64, "base64"));
  const gifBytes = new Uint8Array(Buffer.from(GIF_B64, "base64"));
  const pngHash = createHash("sha256").update(pngBytes).digest("hex");
  const gifHash = createHash("sha256").update(gifBytes).digest("hex");

  const first = await uploadBytes(open, garden.id, pngBytes, {
    mime: "image/png",
    filename: "shot.png",
  });
  expect(first.status).toBe(201);
  expect(first.body.deduped).toBe(false);
  expect(first.body.asset).toMatchObject({
    id: pngHash,
    mime: "image/png",
    size: pngBytes.length,
    width: 2,
    height: 2,
    duration_ms: null,
    alt: null,
    transcript: null,
    filename: "shot.png",
  });
  expect(first.body.asset.created_at).toBeString();

  const duplicate = await uploadBytes(open, garden.id, pngBytes, {
    mime: "image/png",
    filename: "copy.png",
  });
  expect(duplicate.status).toBe(201);
  expect(duplicate.body.deduped).toBe(true);
  expect(duplicate.body.asset.id).toBe(pngHash);

  const gif = await uploadBytes(open, garden.id, gifBytes, {
    mime: "image/gif",
    filename: "anim.gif",
  });
  expect(gif.status).toBe(201);
  expect(gif.body.asset).toMatchObject({
    id: gifHash,
    mime: "image/gif",
    size: gifBytes.length,
    width: 1,
    height: 1,
    filename: "anim.gif",
  });
  expect(gifHash).not.toBe(pngHash);

  const pdf = await uploadBytes(open, garden.id, PDF_BYTES, {
    mime: "application/pdf",
    filename: "doc.pdf",
  });
  expect(pdf.status).toBe(201);
  expect(pdf.body.asset).toMatchObject({ mime: "application/pdf", filename: "doc.pdf" });
  const video = await uploadBytes(open, garden.id, MP4_BYTES, {
    mime: "video/mp4",
    filename: "clip.mp4",
  });
  expect(video.status).toBe(201);
  expect(video.body.asset).toMatchObject({ mime: "video/mp4", filename: "clip.mp4" });

  const created = await ws.api<{ cards: CardDto[] } & ApiErrorBody>(
    open,
    `/api/boards/${boardId}/cards`,
    {
      method: "POST",
      body: {
        cards: [
          {
            kind: "image",
            body: { asset_id: pngHash, filename: "shot.png", text: "Screenshot" },
            x: 10,
            y: 20,
            w: 300,
            h: 200,
            rot: 4,
            style: { tone: "cool" },
          },
          { kind: "image", body: { asset_id: pngHash, text: "Same bytes again" } },
          { kind: "gif", body: { asset_id: gifHash, filename: "anim.gif" } },
          { kind: "video", body: { asset_id: video.body.asset.id, filename: "clip.mp4" } },
          { kind: "file/pdf", body: { asset_id: pdf.body.asset.id, filename: "doc.pdf" } },
        ],
      },
    },
  );
  expect(created.status).toBe(201);
  expect(created.body.cards).toHaveLength(5);
  const [firstImage, secondImage, gifCard, videoCard, pdfCard] = created.body.cards;
  if (!firstImage || !secondImage || !gifCard || !videoCard || !pdfCard) {
    throw new Error("Expected five media cards");
  }
  expect(firstImage).toMatchObject({
    board_id: boardId,
    kind: "image",
    body: { text: "Screenshot", asset_id: pngHash, filename: "shot.png" },
    x: 10,
    y: 20,
    w: 300,
    h: 200,
    rot: 4,
    style: { tone: "cool" },
    rev: 1,
    updated_by: "you",
  });
  expect(secondImage).toMatchObject({
    kind: "image",
    body: { text: "Same bytes again", asset_id: pngHash },
    rev: 1,
  });
  expect(secondImage.body.filename).toBeUndefined();
  expect(secondImage.w).toBeGreaterThan(0);
  expect(secondImage.h).toBeGreaterThan(0);
  expect(gifCard).toMatchObject({ kind: "gif", body: { asset_id: gifHash } });
  expect(videoCard).toMatchObject({ kind: "video", body: { asset_id: video.body.asset.id } });
  expect(pdfCard).toMatchObject({ kind: "file/pdf", body: { asset_id: pdf.body.asset.id } });

  const board = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${boardId}`);
  expect(board.status).toBe(200);
  expect(board.body.cards.map((card) => card.kind)).toEqual([
    "image",
    "image",
    "gif",
    "video",
    "file/pdf",
  ]);

  const meta = await fetchAssetMeta(open, pngHash);
  expect(meta.status).toBe(200);
  expect(meta.body.asset).toMatchObject({
    id: pngHash,
    mime: "image/png",
    filename: "shot.png",
    size: pngBytes.length,
  });
  const bytes = await fetchAssetBytes(open, pngHash);
  expect(bytes.status).toBe(200);
  expect(bytes.contentType).toBe("image/png");
  expect(Array.from(bytes.bytes)).toEqual(Array.from(pngBytes));

  expect((await uploadBytes(open, garden.id, pngBytes, { token: null })).status).toBe(401);
  expect((await uploadBytes(open, garden.id, pngBytes, { token: "wrong" })).status).toBe(401);
  expect((await fetchAssetMeta(open, pngHash, null)).status).toBe(401);
  expect((await fetchAssetBytes(open, pngHash, null)).status).toBe(401);
  expect((await fetchAssetBytes(open, pngHash, "wrong")).status).toBe(401);

  const updated = await ws.api<{ card: CardDto } & ApiErrorBody>(
    open,
    `/api/cards/${firstImage.id}`,
    {
      method: "PATCH",
      body: {
        patch: {
          body: { text: "Updated caption" },
          x: 120,
          w: 340,
          rot: -8,
        },
        expected_rev: 1,
      },
    },
  );
  expect(updated.status).toBe(200);
  expect(updated.body.card).toMatchObject({
    id: firstImage.id,
    kind: "image",
    body: { text: "Updated caption", asset_id: pngHash, filename: "shot.png" },
    x: 120,
    w: 340,
    rot: -8,
    rev: 2,
  });
  const badPatch = await ws.api<ApiErrorBody>(open, `/api/cards/${firstImage.id}`, {
    method: "PATCH",
    body: { patch: { body: { asset_id: "not-a-hash" } }, expected_rev: 2 },
  });
  expect(badPatch.status).toBe(400);
  expect(badPatch.body.error.code).toBe("invalid");

  const deleted = await ws.api<{ ok: boolean; id: string }>(
    open,
    `/api/cards/${firstImage.id}?expected_rev=2`,
    { method: "DELETE" },
  );
  expect(deleted.status).toBe(200);
  const afterDelete = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${boardId}/cards`);
  expect(afterDelete.body.cards.map((card) => card.id)).not.toContain(firstImage.id);
  expect(afterDelete.body.cards.find((card) => card.id === secondImage.id)?.body.asset_id).toBe(
    pngHash,
  );
  const stillReadable = await fetchAssetBytes(open, pngHash);
  expect(stillReadable.status).toBe(200);
  expect(Array.from(stillReadable.bytes)).toEqual(Array.from(pngBytes));

  const deleteSecond = await ws.api<{ ok: boolean }>(
    open,
    `/api/cards/${secondImage.id}?expected_rev=1`,
    { method: "DELETE" },
  );
  expect(deleteSecond.status).toBe(200);
  expect((await fetchAssetBytes(open, pngHash)).status).toBe(200);

  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const afterRestart = await ws.api<{ cards: CardDto[] }>(reopened, `/api/boards/${boardId}`);
  expect(afterRestart.status).toBe(200);
  expect(afterRestart.body.cards.map((card) => card.kind)).toEqual(["gif", "video", "file/pdf"]);
  expect(afterRestart.body.cards[0]?.body.asset_id).toBe(gifHash);
  const persisted = await fetchAssetBytes(reopened, pngHash);
  expect(persisted.status).toBe(200);
  expect(Array.from(persisted.bytes)).toEqual(Array.from(pngBytes));
  const dedupedAfterRestart = await uploadBytes(reopened, garden.id, pngBytes, {
    mime: "image/png",
    filename: "again.png",
  });
  expect(dedupedAfterRestart.body.deduped).toBe(true);
  expect(dedupedAfterRestart.body.asset.id).toBe(pngHash);
});

test("rejects invalid uploads, malformed Asset ids and media Cards that reference missing Assets", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open, garden);

  const empty = await uploadBytes(open, garden.id, new Uint8Array(), {
    mime: "image/png",
    filename: "empty.png",
  });
  expect(empty.status).toBe(400);
  expect(empty.body.error.code).toBe("invalid");

  const html = await uploadBytes(open, garden.id, new TextEncoder().encode("<h1>hi</h1>"), {
    mime: "text/html",
    filename: "page.html",
  });
  expect(html.status).toBe(400);
  expect(html.body.error.code).toBe("invalid");

  const badId = await fetchAssetMeta(open, "not-a-hash");
  expect(badId.status).toBe(400);
  expect(badId.body.error.code).toBe("invalid");

  const missingId = "0".repeat(64);
  const missingMeta = await fetchAssetMeta(open, missingId);
  expect(missingMeta.status).toBe(404);
  expect(missingMeta.body.error.code).toBe("not_found");
  expect((await fetchAssetBytes(open, missingId)).status).toBe(404);

  const missingAssetCard = await ws.api<ApiErrorBody>(open, `/api/boards/${boardId}/cards`, {
    method: "POST",
    body: { cards: [{ kind: "image", body: { asset_id: missingId } }] },
  });
  expect(missingAssetCard.status).toBe(404);
  expect(missingAssetCard.body.error.code).toBe("not_found");

  for (const card of [
    { kind: "image" },
    { kind: "image", body: {} },
    { kind: "image", body: { asset_id: "not-a-hash" } },
  ]) {
    const invalid = await ws.api<ApiErrorBody>(open, `/api/boards/${boardId}/cards`, {
      method: "POST",
      body: { cards: [card] },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe("invalid");
  }

  const unknownGarden = await uploadBytes(open, "not-a-garden", new Uint8Array([1, 2, 3]), {
    mime: "image/png",
    filename: "x.png",
  });
  expect(unknownGarden.status).toBe(404);
  expect(unknownGarden.body.error.code).toBe("not_found");
});

test("sticker Cards are media-backed like GIF and image Cards", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open, garden);
  const gifBytes = new Uint8Array(Buffer.from(GIF_B64, "base64"));
  const gif = await uploadBytes(open, garden.id, gifBytes, {
    mime: "image/gif",
    filename: "heart.gif",
  });
  expect(gif.status).toBe(201);
  const gifHash = gif.body.asset.id;

  const created = await ws.api<{
    cards: Array<{
      id: string;
      kind: string;
      body: { text: string; asset_id?: string; filename?: string };
      rev: number;
    }>;
  }>(open, `/api/boards/${boardId}/cards`, {
    method: "POST",
    body: {
      cards: [
        {
          kind: "sticker",
          body: { asset_id: gifHash, filename: "heart.gif", text: "Pixel heart" },
          x: 40,
          y: 60,
        },
      ],
    },
  });
  expect(created.status).toBe(201);
  const sticker = created.body.cards[0];
  if (!sticker) throw new Error("Expected sticker card");
  expect(sticker).toMatchObject({
    kind: "sticker",
    body: { text: "Pixel heart", asset_id: gifHash, filename: "heart.gif" },
    rev: 1,
  });
  const updated = await ws.api<{
    card: {
      kind: string;
      body: { text: string; asset_id?: string; filename?: string };
      rev: number;
    };
  }>(open, `/api/cards/${sticker.id}`, {
    method: "PATCH",
    body: { patch: { body: { text: "Updated sticker" } }, expected_rev: 1 },
  });
  expect(updated.status).toBe(200);
  expect(updated.body.card).toMatchObject({
    kind: "sticker",
    body: { text: "Updated sticker", asset_id: gifHash, filename: "heart.gif" },
    rev: 2,
  });
  const fetched = await ws.api<{
    card: { kind: string; body: { text: string; asset_id?: string } };
  }>(open, `/api/cards/${sticker.id}`);
  expect(fetched.status).toBe(200);
  expect(fetched.body.card).toMatchObject({
    kind: "sticker",
    body: { text: "Updated sticker", asset_id: gifHash },
  });
  const missingAsset = await ws.api<ApiErrorBody>(open, `/api/boards/${boardId}/cards`, {
    method: "POST",
    body: { cards: [{ kind: "sticker", body: { asset_id: "0".repeat(64) } }] },
  });
  expect(missingAsset.status).toBe(404);
  expect(missingAsset.body.error.code).toBe("not_found");
});

test("rejects active or malformed MIME types and escapes stored asset MIME data in SVG exports", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open, garden);
  const pngBytes = new Uint8Array(Buffer.from(PNG_B64, "base64"));

  for (const mime of [
    'image/png" onerror="alert(1)',
    'image/png; onerror="alert(1)',
    "image/png<script>alert(1)</script>",
    "image/svg+xml",
    "text/html",
    "application/javascript",
    "application/xhtml+xml",
  ]) {
    const rejected = await uploadBytes(open, garden.id, pngBytes, { mime, filename: "bad.png" });
    expect(rejected.status, mime).toBe(400);
    expect(rejected.body.error.code, mime).toBe("invalid");
  }

  const accepted = await uploadBytes(open, garden.id, pngBytes, {
    mime: "image/png; charset=binary",
    filename: "shot.png",
  });
  expect(accepted.status).toBe(201);
  expect(accepted.body.asset.mime).toBe("image/png");
  const created = await ws.api<{ cards: Array<{ id: string }> }>(
    open,
    `/api/boards/${boardId}/cards`,
    {
      method: "POST",
      body: {
        cards: [
          {
            kind: "image",
            body: { asset_id: accepted.body.asset.id, filename: "shot.png", text: "Shot" },
          },
        ],
      },
    },
  );
  expect(created.status).toBe(201);

  // Simulate legacy/corrupt stored metadata created before MIME validation existed.
  mutateGardenSqlite(garden.dbPath, "UPDATE assets SET mime = ? WHERE id = ?", [
    'image/png" onerror="alert(1)',
    accepted.body.asset.id,
  ]);
  const exported = await fetch(`http://127.0.0.1:${open.port}/api/boards/${boardId}/export/svg`, {
    headers: { authorization: `Bearer ${open.token}` },
  });
  expect(exported.status).toBe(200);
  const svg = await exported.text();
  expect(svg).toContain('<image href="data:image/png;base64,');
  expect(svg).not.toContain('onerror="alert(1)');
  expect(svg).not.toContain("image/png&quot; onerror");
  const hrefs = [...svg.matchAll(/<image href="([^"]*)"/g)].map((match) => match[1]);
  expect(hrefs.length).toBeGreaterThan(0);
  for (const href of hrefs) expect(href).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);

  const oversizedGif = new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0xff, 0xff, 0xff, 0xff, 0x00,
  ]);
  const rejectedGif = await uploadBytes(open, garden.id, oversizedGif, {
    mime: "image/gif",
    filename: "huge-header.gif",
  });
  expect(rejectedGif.status).toBe(400);
  expect(rejectedGif.body.error.code).toBe("invalid");
  expect(rejectedGif.body.error.message).toContain("dimensions");
});
