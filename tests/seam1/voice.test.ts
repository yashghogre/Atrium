import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

const WEBM_BYTES = new Uint8Array([
  0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81,
  0x04, 0x42, 0xf3, 0x81, 0x08, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d,
]);
const OGG_BYTES = new Uint8Array([
  0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x76, 0x6f,
  0x72, 0x62, 0x69, 0x73,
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
  body: { text: string; asset_id?: string; filename?: string };
  style: Record<string, unknown>;
  rev: number;
  status: string | null;
  tags: string[];
  updated_by: string | null;
  updated_at: string;
}

interface ApiErrorBody {
  error: { code: string; message: string };
}

setDefaultTimeout(30_000);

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

async function uploadAudio(
  open: OpenResult,
  gardenId: string,
  bytes: Uint8Array,
  options: {
    mime?: string;
    filename?: string;
    durationMs?: number | string;
  } = {},
): Promise<{ status: number; body: { asset: AssetMeta; deduped: boolean } & ApiErrorBody }> {
  const headers: Record<string, string> = { authorization: `Bearer ${open.token}` };
  if (options.mime) headers["content-type"] = options.mime;
  const params = new URLSearchParams();
  if (options.filename) params.set("filename", options.filename);
  if (options.durationMs !== undefined) params.set("duration_ms", String(options.durationMs));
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
): Promise<{ status: number; body: { asset: AssetMeta } & ApiErrorBody }> {
  const response = await fetch(`http://127.0.0.1:${open.port}/api/assets/${assetId}/meta`, {
    headers: { authorization: `Bearer ${open.token}` },
  });
  const body = (await response.json().catch(() => null)) as { asset: AssetMeta } & ApiErrorBody;
  return { status: response.status, body };
}

async function fetchAssetBytes(
  open: OpenResult,
  assetId: string,
): Promise<{ status: number; bytes: Uint8Array; contentType: string | null }> {
  const response = await fetch(`http://127.0.0.1:${open.port}/api/assets/${assetId}`, {
    headers: { authorization: `Bearer ${open.token}` },
  });
  return {
    status: response.status,
    bytes: new Uint8Array(await response.arrayBuffer()),
    contentType: response.headers.get("content-type"),
  };
}

test("stores voice Assets by content hash with duration metadata, dedupes bytes, and persists voice Cards across restart", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open, garden);
  const webmHash = createHash("sha256").update(WEBM_BYTES).digest("hex");
  const oggHash = createHash("sha256").update(OGG_BYTES).digest("hex");

  const first = await uploadAudio(open, garden.id, WEBM_BYTES, {
    mime: "audio/webm;codecs=opus",
    filename: "idea.webm",
    durationMs: 1450,
  });
  expect(first.status).toBe(201);
  expect(first.body.deduped).toBe(false);
  expect(first.body.asset).toMatchObject({
    id: webmHash,
    mime: "audio/webm",
    size: WEBM_BYTES.length,
    width: null,
    height: null,
    duration_ms: 1450,
    alt: null,
    transcript: null,
    filename: "idea.webm",
  });

  const duplicate = await uploadAudio(open, garden.id, WEBM_BYTES, {
    mime: "audio/webm",
    filename: "copy.webm",
    durationMs: 9999,
  });
  expect(duplicate.status).toBe(201);
  expect(duplicate.body.deduped).toBe(true);
  expect(duplicate.body.asset).toMatchObject({
    id: webmHash,
    filename: "idea.webm",
    duration_ms: 1450,
  });

  const ogg = await uploadAudio(open, garden.id, OGG_BYTES, { durationMs: 900 });
  expect(ogg.status).toBe(201);
  expect(ogg.body.asset).toMatchObject({
    id: oggHash,
    mime: "audio/ogg",
    duration_ms: 900,
    transcript: null,
  });

  const meta = await fetchAssetMeta(open, webmHash);
  expect(meta.status).toBe(200);
  expect(meta.body.asset).toMatchObject({
    id: webmHash,
    mime: "audio/webm",
    duration_ms: 1450,
    filename: "idea.webm",
  });
  const bytes = await fetchAssetBytes(open, webmHash);
  expect(bytes.status).toBe(200);
  expect(bytes.contentType).toBe("audio/webm");
  expect(Array.from(bytes.bytes)).toEqual(Array.from(WEBM_BYTES));

  const created = await ws.api<{ cards: CardDto[] } & ApiErrorBody>(
    open,
    `/api/boards/${boardId}/cards`,
    {
      method: "POST",
      body: {
        cards: [
          {
            kind: "voice",
            body: { asset_id: webmHash, filename: "idea.webm", text: "Spoken idea" },
            x: 12,
            y: 34,
            w: 300,
            h: 160,
            rot: 2,
            style: { tone: "mint" },
            status: "todo",
            tags: ["voice"],
          },
          { kind: "voice", asset_id: webmHash, caption: "Same recording", filename: "copy.webm" },
        ],
      },
    },
  );
  expect(created.status).toBe(201);
  expect(created.body.cards).toHaveLength(2);
  const [firstVoice, secondVoice] = created.body.cards;
  if (!firstVoice || !secondVoice) throw new Error("Expected two voice cards");
  expect(firstVoice).toMatchObject({
    board_id: boardId,
    kind: "voice",
    body: { text: "Spoken idea", asset_id: webmHash, filename: "idea.webm" },
    x: 12,
    y: 34,
    w: 300,
    h: 160,
    rot: 2,
    style: { tone: "mint" },
    status: "todo",
    tags: ["voice"],
    rev: 1,
    updated_by: "you",
  });
  expect(secondVoice).toMatchObject({
    kind: "voice",
    body: { text: "Same recording", asset_id: webmHash, filename: "copy.webm" },
    rev: 1,
  });
  expect(secondVoice.w).toBeGreaterThan(0);
  expect(secondVoice.h).toBeGreaterThan(0);

  const board = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${boardId}`);
  expect(board.status).toBe(200);
  expect(board.body.cards.map((card) => card.id)).toEqual([firstVoice.id, secondVoice.id]);
  const card = await ws.api<{ card: CardDto } & ApiErrorBody>(open, `/api/cards/${firstVoice.id}`);
  expect(card.status).toBe(200);
  expect(card.body.card).toMatchObject({
    id: firstVoice.id,
    kind: "voice",
    body: { asset_id: webmHash, filename: "idea.webm", text: "Spoken idea" },
  });

  const updated = await ws.api<{ card: CardDto } & ApiErrorBody>(
    open,
    `/api/cards/${firstVoice.id}`,
    {
      method: "PATCH",
      body: {
        patch: { body: { text: "Updated caption", filename: "renamed.webm" } },
        expected_rev: 1,
      },
    },
  );
  expect(updated.status).toBe(200);
  expect(updated.body.card).toMatchObject({
    id: firstVoice.id,
    kind: "voice",
    body: { asset_id: webmHash, text: "Updated caption", filename: "renamed.webm" },
    rev: 2,
  });

  await ws.stopDaemon();
  const reopened = await ws.open("alpha");
  const afterRestart = await ws.api<{ cards: CardDto[] }>(reopened, `/api/boards/${boardId}`);
  expect(afterRestart.status).toBe(200);
  expect(afterRestart.body.cards).toMatchObject([
    {
      id: firstVoice.id,
      kind: "voice",
      body: { asset_id: webmHash, text: "Updated caption", filename: "renamed.webm" },
      rev: 2,
    },
    {
      id: secondVoice.id,
      kind: "voice",
      body: { asset_id: webmHash, text: "Same recording", filename: "copy.webm" },
      rev: 1,
    },
  ]);
  const persistedMeta = await fetchAssetMeta(reopened, webmHash);
  expect(persistedMeta.status).toBe(200);
  expect(persistedMeta.body.asset).toMatchObject({
    id: webmHash,
    mime: "audio/webm",
    duration_ms: 1450,
    transcript: null,
  });
  const persistedBytes = await fetchAssetBytes(reopened, webmHash);
  expect(persistedBytes.status).toBe(200);
  expect(Array.from(persistedBytes.bytes)).toEqual(Array.from(WEBM_BYTES));
  const dedupedAfterRestart = await uploadAudio(reopened, garden.id, WEBM_BYTES, {
    mime: "audio/webm",
    filename: "again.webm",
  });
  expect(dedupedAfterRestart.body.deduped).toBe(true);
  expect(dedupedAfterRestart.body.asset.id).toBe(webmHash);
});

test("rejects invalid voice uploads and voice Cards with structured errors", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const boardId = await mapBoardId(open, garden);
  const missingAssetId = "0".repeat(64);

  for (const durationMs of ["-5", "abc", "1.5"]) {
    const invalidDuration = await uploadAudio(open, garden.id, WEBM_BYTES, {
      mime: "audio/webm",
      durationMs,
    });
    expect(invalidDuration.status, `duration_ms=${durationMs}`).toBe(400);
    expect(invalidDuration.body.error.code, `duration_ms=${durationMs}`).toBe("invalid");
  }

  const empty = await uploadAudio(open, garden.id, new Uint8Array(), { mime: "audio/webm" });
  expect(empty.status).toBe(400);
  expect(empty.body.error.code).toBe("invalid");

  const blocked = await uploadAudio(open, garden.id, WEBM_BYTES, { mime: "text/html" });
  expect(blocked.status).toBe(400);
  expect(blocked.body.error.code).toBe("invalid");

  const oversize = await uploadAudio(open, garden.id, new Uint8Array(50 * 1024 * 1024 + 1), {
    mime: "audio/webm",
  });
  expect(oversize.status).toBe(400);
  expect(oversize.body.error.code).toBe("invalid");

  const invalidCards: Array<[string, Record<string, unknown>, number, string]> = [
    ["voice without body", { kind: "voice" }, 400, "invalid"],
    ["voice with empty body", { kind: "voice", body: {} }, 400, "invalid"],
    [
      "voice with malformed Asset id",
      { kind: "voice", body: { asset_id: "not-a-hash" } },
      400,
      "invalid",
    ],
    [
      "voice with unknown Asset",
      { kind: "voice", body: { asset_id: missingAssetId } },
      404,
      "not_found",
    ],
  ];
  for (const [label, card, status, code] of invalidCards) {
    const result = await ws.api<ApiErrorBody>(open, `/api/boards/${boardId}/cards`, {
      method: "POST",
      body: { cards: [card] },
    });
    expect(result.status, label).toBe(status);
    expect(result.body.error.code, label).toBe(code);
  }

  const valid = await uploadAudio(open, garden.id, WEBM_BYTES, {
    mime: "audio/webm",
    durationMs: 100,
  });
  const created = await ws.api<{ cards: CardDto[] } & ApiErrorBody>(
    open,
    `/api/boards/${boardId}/cards`,
    {
      method: "POST",
      body: { cards: [{ kind: "voice", body: { asset_id: valid.body.asset.id } }] },
    },
  );
  expect(created.status).toBe(201);
  const cardId = created.body.cards[0]?.id;
  if (!cardId) throw new Error("Expected a voice card");
  const badPatch = await ws.api<ApiErrorBody>(open, `/api/cards/${cardId}`, {
    method: "PATCH",
    body: { patch: { body: { asset_id: "not-a-hash" } }, expected_rev: 1 },
  });
  expect(badPatch.status).toBe(400);
  expect(badPatch.body.error.code).toBe("invalid");
});
