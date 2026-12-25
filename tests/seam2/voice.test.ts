import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { callListBoards, callTool, connectMcp, type McpSession } from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

const WEBM_BYTES = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81,
  0x04, 0x42, 0xf3, 0x81, 0x08, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d,
]);
const SPOKEN_BYTES = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x77, 0x65, 0x62, 0x6d,
]);

interface VoiceMedia {
  id: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  transcript: string | null;
  filename: string | null;
  media_class?: string;
}

interface VoiceCard {
  id: string;
  board_id: string;
  kind: string;
  body: { text: string; asset_id?: string; filename?: string };
  x: number;
  y: number;
  rev: number;
  media?: VoiceMedia | null;
}

interface ContentBlock {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

setDefaultTimeout(20_000);

let ws: TestWorkspace;
let session: McpSession | null = null;

beforeEach(() => {
  ws = new TestWorkspace();
  session = null;
});

afterEach(async () => {
  if (session) await session.close().catch(() => {});
  session = null;
  await ws.dispose();
});

test("get_media returns audio metadata with duration and no transcript, and voice Cards work through create_nodes, update_nodes and get_node", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha");
  const audioHash = createHash("sha256").update(WEBM_BYTES).digest("hex");
  const upload = await fetch(
    `http://127.0.0.1:${open.port}/api/gardens/${garden.id}/assets?filename=note.webm&duration_ms=2100`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${open.token}`,
        "content-type": "audio/webm;codecs=opus",
      },
      body: new Blob([WEBM_BYTES as BlobPart]),
    },
  );
  expect(upload.status).toBe(201);

  const notesDir = path.join(garden.dir, "notes");
  mkdirSync(notesDir, { recursive: true });
  writeFileSync(path.join(notesDir, "spoken.webm"), SPOKEN_BYTES);
  const spokenHash = createHash("sha256").update(SPOKEN_BYTES).digest("hex");

  session = await connectMcp(ws, { cwd: garden.dir });
  const boards = await callListBoards(session);
  const map = boards.result?.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");

  const created = await callTool<{ ok: boolean; ids: string[]; cards: VoiceCard[] }>(
    session,
    "create_nodes",
    {
      board_id: map.id,
      nodes: [
        {
          kind: "voice",
          asset_id: audioHash,
          filename: "note.webm",
          caption: "Recorded note",
          x: 10,
          y: 20,
        },
        { kind: "voice", file_path: "notes/spoken.webm" },
      ],
    },
  );
  expect(created.isError).toBe(false);
  expect(created.result?.ok).toBe(true);
  expect(created.result?.ids).toHaveLength(2);
  const [assetCard, fileCard] = created.result?.cards ?? [];
  if (!assetCard || !fileCard) throw new Error("Expected two voice cards");
  expect(assetCard).toMatchObject({
    kind: "voice",
    body: { text: "Recorded note", asset_id: audioHash, filename: "note.webm" },
    x: 10,
    y: 20,
    rev: 1,
  });
  expect(fileCard).toMatchObject({
    kind: "voice",
    body: { asset_id: spokenHash, filename: "spoken.webm" },
    rev: 1,
  });

  const node = await callTool<VoiceCard>(session, "get_node", { id: assetCard.id });
  expect(node.isError).toBe(false);
  expect(node.result).toMatchObject({
    id: assetCard.id,
    kind: "voice",
    body: { text: "Recorded note", asset_id: audioHash, filename: "note.webm" },
  });
  expect(node.result?.media).toMatchObject({
    id: audioHash,
    mime: "audio/webm",
    size: WEBM_BYTES.length,
    width: null,
    height: null,
    duration_ms: 2100,
    filename: "note.webm",
    transcript: null,
  });

  const fileNode = await callTool<VoiceCard>(session, "get_node", { id: fileCard.id });
  expect(fileNode.isError).toBe(false);
  expect(fileNode.result?.media).toMatchObject({
    id: spokenHash,
    mime: "audio/webm",
    size: SPOKEN_BYTES.length,
    filename: "spoken.webm",
    transcript: null,
  });

  const mediaResponse = await session.client.callTool({
    name: "get_media",
    arguments: { asset_id: audioHash },
  });
  expect(mediaResponse.isError).toBeFalsy();
  const mediaBlocks = mediaResponse.content as ContentBlock[];
  expect(mediaBlocks).toHaveLength(1);
  expect(mediaBlocks[0]?.type).toBe("text");
  const summary = JSON.parse(mediaBlocks[0]?.text ?? "{}") as Record<string, unknown>;
  expect(summary).toMatchObject({
    id: audioHash,
    mime: "audio/webm",
    size: WEBM_BYTES.length,
    duration_ms: 2100,
    filename: "note.webm",
    transcript: null,
    media_class: "audio",
  });
  expect(summary).not.toHaveProperty("transcription");
  expect(mediaResponse.structuredContent).toMatchObject({
    id: audioHash,
    duration_ms: 2100,
    media_class: "audio",
    transcript: null,
  });

  const updated = await callTool<{ ok: boolean; cards: VoiceCard[] }>(session, "update_nodes", {
    nodes: [
      {
        id: assetCard.id,
        patch: { body: { text: "Agent caption" } },
        expected_rev: 1,
      },
    ],
  });
  expect(updated.isError).toBe(false);
  expect(updated.result?.cards[0]).toMatchObject({
    id: assetCard.id,
    kind: "voice",
    body: { text: "Agent caption", asset_id: audioHash, filename: "note.webm" },
    rev: 2,
  });
});
