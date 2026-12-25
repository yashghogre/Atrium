import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  MOCK_GIF_A,
  MOCK_GIF_B,
  MOCK_PROVIDER_KEY,
  type MockGifProvider,
  sha256Hex,
  startMockGifProvider,
} from "../helpers/gifProvider";
import { type OpenResult, TestWorkspace } from "../helpers/workspace";

setDefaultTimeout(20_000);

interface AssetMeta {
  id: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  filename: string | null;
  source: Record<string, unknown>;
  created_at: string;
}

interface CardDto {
  id: string;
  board_id: string;
  kind: string;
  body: { text: string; asset_id?: string; filename?: string };
  x: number;
  y: number;
  w: number;
  h: number;
  rev: number;
}

interface ApiErrorBody {
  error: { code: string; message: string };
}

interface SettingsBody {
  settings: {
    gifPackEnabled: boolean;
    gifProvider: { provider: string; configured: boolean };
  };
}

interface PackItem {
  id: string;
  name: string;
  tags: string[];
  filename: string;
  mime: string;
  width: number;
  height: number;
}

interface PackBody {
  enabled: boolean;
  items: PackItem[];
}

interface GifResult {
  id: string;
  title: string;
  previewUrl: string;
  url: string;
  width: number | null;
  height: number | null;
  assetId: string | null;
}

interface SearchBody {
  provider: string;
  query: string;
  results: GifResult[];
}

interface CacheBody {
  asset: AssetMeta;
  deduped: boolean;
}

let ws: TestWorkspace;
let provider: MockGifProvider & { requestLog: string[] };

beforeEach(async () => {
  ws = new TestWorkspace();
  provider = await startMockGifProvider();
});

afterEach(async () => {
  await ws.dispose();
  await provider.close();
});

async function openAlpha(extraEnv: Record<string, string> = {}) {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha", {
    extraEnv: { ATRIUM_GIF_PROVIDER_URL: provider.url, ...extraEnv },
  });
  return { garden, open };
}

async function mapBoardId(open: OpenResult, gardenId: string): Promise<string> {
  const response = await ws.api<{ boards: Array<{ id: string; space: string }> }>(
    open,
    `/api/gardens/${gardenId}/boards`,
  );
  const map = response.body.boards.find((board) => board.space === "map");
  if (!map) throw new Error("Expected Map board");
  return map.id;
}

async function rawGet(
  open: OpenResult,
  apiPath: string,
  token: string | null = open.token,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(`http://127.0.0.1:${open.port}${apiPath}`, { headers });
}

test("settings store the provider key owner-only without exposing it and keep the local pack off by default", async () => {
  const { garden, open } = await openAlpha();
  const secret = MOCK_PROVIDER_KEY;

  const initial = await ws.api<SettingsBody>(open, "/api/settings");
  expect(initial.status).toBe(200);
  expect(initial.body.settings).toEqual({
    gifPackEnabled: false,
    gifProvider: { provider: "giphy", configured: false },
  });
  expect(JSON.stringify(initial.body)).not.toContain(secret);

  for (const [method, apiPath, body] of [
    ["GET", "/api/settings", undefined],
    ["PUT", "/api/settings/gif-provider/key", { apiKey: secret }],
    ["DELETE", "/api/settings/gif-provider/key", undefined],
    ["PUT", "/api/settings/gif-pack", { enabled: true }],
    ["GET", "/api/gif-pack", undefined],
    ["GET", "/api/gif-pack/items/heart/preview", undefined],
    ["GET", `/api/gardens/${garden.id}/gifs/search?query=cats`, undefined],
    ["POST", `/api/gardens/${garden.id}/gifs/cache`, { source: "cat-1" }],
    ["POST", `/api/gardens/${garden.id}/gif-pack/heart/cache`, undefined],
  ] as const) {
    const response = await ws.api<ApiErrorBody>(open, apiPath, {
      method,
      body,
      token: null,
    });
    expect(response.status, `${method} ${apiPath} without token`).toBe(401);
    expect(response.body.error.code).toBe("unauthorized");
  }

  const pack = await ws.api<PackBody>(open, "/api/gif-pack");
  expect(pack.status).toBe(200);
  expect(pack.body.enabled).toBe(false);
  expect(pack.body.items.map((item) => item.id)).toEqual(["heart", "party", "sparkle"]);
  for (const item of pack.body.items) {
    expect(item).toMatchObject({ mime: "image/gif", width: 40, height: 40 });
    expect(item.name.length).toBeGreaterThan(0);
    expect(item.tags.length).toBeGreaterThan(0);
    expect(item.filename).toBe(`${item.id}.gif`);
  }

  const boardId = await mapBoardId(open, garden.id);
  const cardsBefore = await ws.api<{ cards: CardDto[] }>(open, `/api/boards/${boardId}/cards`);
  expect(cardsBefore.body.cards).toEqual([]);

  const preview = await rawGet(open, "/api/gif-pack/items/heart/preview");
  expect(preview.status).toBe(200);
  expect(preview.headers.get("content-type")).toBe("image/gif");
  const previewBytes = new Uint8Array(await preview.arrayBuffer());
  expect(Array.from(previewBytes)).toEqual(Array.from(MOCK_GIF_A));
  expect((await rawGet(open, "/api/gif-pack/items/heart/preview", null)).status).toBe(401);
  const missingPreview = await rawGet(open, "/api/gif-pack/items/nope/preview");
  expect(missingPreview.status).toBe(404);
  expect(((await missingPreview.json()) as ApiErrorBody).error.code).toBe("not_found");

  for (const invalidKey of [{}, { apiKey: "" }, { apiKey: "   " }, { apiKey: "bad key!" }]) {
    const bad = await ws.api<ApiErrorBody>(open, "/api/settings/gif-provider/key", {
      method: "PUT",
      body: invalidKey,
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("invalid");
  }

  const saved = await ws.api<SettingsBody>(open, "/api/settings/gif-provider/key", {
    method: "PUT",
    body: { apiKey: ` ${secret} ` },
  });
  expect(saved.status).toBe(200);
  expect(saved.body.settings).toEqual({
    gifPackEnabled: false,
    gifProvider: { provider: "giphy", configured: true },
  });
  expect(JSON.stringify(saved.body)).not.toContain(secret);

  const settingsPath = path.join(ws.home, ".atrium", "settings.json");
  expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
  expect(statSync(path.join(ws.home, ".atrium")).mode & 0o777).toBe(0o700);
  expect(readFileSync(settingsPath, "utf8")).toContain(secret);

  const reread = await ws.api<SettingsBody>(open, "/api/settings");
  expect(reread.body.settings.gifProvider.configured).toBe(true);
  expect(JSON.stringify(reread.body)).not.toContain(secret);

  const cleared = await ws.api<SettingsBody>(open, "/api/settings/gif-provider/key", {
    method: "DELETE",
  });
  expect(cleared.status).toBe(200);
  expect(cleared.body.settings.gifProvider.configured).toBe(false);
  expect(JSON.stringify(cleared.body)).not.toContain(secret);
  expect(readFileSync(settingsPath, "utf8")).not.toContain(secret);

  const badPack = await ws.api<ApiErrorBody>(open, "/api/settings/gif-pack", {
    method: "PUT",
    body: { enabled: "yes" },
  });
  expect(badPack.status).toBe(400);
  expect(badPack.body.error.code).toBe("invalid");

  const enabled = await ws.api<SettingsBody>(open, "/api/settings/gif-pack", {
    method: "PUT",
    body: { enabled: true },
  });
  expect(enabled.status).toBe(200);
  expect(enabled.body.settings.gifPackEnabled).toBe(true);
  expect((await ws.api<PackBody>(open, "/api/gif-pack")).body.enabled).toBe(true);

  await ws.stopDaemon();
  const reopened = await ws.open("alpha", {
    extraEnv: { ATRIUM_GIF_PROVIDER_URL: provider.url },
  });
  const afterRestart = await ws.api<SettingsBody>(reopened, "/api/settings");
  expect(afterRestart.body.settings.gifPackEnabled).toBe(true);
  expect(afterRestart.body.settings.gifProvider.configured).toBe(false);
});

test("placing a local pack item caches and dedupes its Asset without adding Cards automatically", async () => {
  const { garden, open } = await openAlpha();
  const boardId = await mapBoardId(open, garden.id);

  const enable = await ws.api<SettingsBody>(open, "/api/settings/gif-pack", {
    method: "PUT",
    body: { enabled: true },
  });
  expect(enable.status).toBe(200);

  const pack = await ws.api<PackBody>(open, "/api/gif-pack");
  const heart = pack.body.items.find((item) => item.id === "heart");
  const party = pack.body.items.find((item) => item.id === "party");
  if (!heart || !party) throw new Error("Expected heart and party pack items");

  const first = await ws.api<CacheBody>(
    open,
    `/api/gardens/${garden.id}/gif-pack/${heart.id}/cache`,
    { method: "POST" },
  );
  expect(first.status).toBe(200);
  expect(first.body.deduped).toBe(false);
  expect(first.body.asset).toMatchObject({
    id: sha256Hex(MOCK_GIF_A),
    mime: "image/gif",
    size: MOCK_GIF_A.length,
    width: 40,
    height: 40,
    filename: "heart.gif",
    source: {
      pack: "atrium-gif-pack",
      packItemId: "heart",
      name: "Pixel Heart",
      tags: ["love", "reaction"],
    },
  });

  const duplicate = await ws.api<CacheBody>(
    open,
    `/api/gardens/${garden.id}/gif-pack/${heart.id}/cache`,
    { method: "POST" },
  );
  expect(duplicate.status).toBe(200);
  expect(duplicate.body.deduped).toBe(true);
  expect(duplicate.body.asset.id).toBe(first.body.asset.id);

  const cardsAfterCaching = await ws.api<{ cards: CardDto[] }>(
    open,
    `/api/boards/${boardId}/cards`,
  );
  expect(cardsAfterCaching.body.cards).toEqual([]);

  const assetBytes = await rawGet(open, `/api/assets/${first.body.asset.id}`);
  expect(assetBytes.status).toBe(200);
  expect(assetBytes.headers.get("content-type")).toBe("image/gif");
  expect(Array.from(new Uint8Array(await assetBytes.arrayBuffer()))).toEqual(
    Array.from(MOCK_GIF_A),
  );

  const second = await ws.api<CacheBody>(
    open,
    `/api/gardens/${garden.id}/gif-pack/${party.id}/cache`,
    { method: "POST" },
  );
  expect(second.status).toBe(200);
  expect(second.body.deduped).toBe(false);
  expect(second.body.asset.id).not.toBe(first.body.asset.id);
  expect(second.body.asset).toMatchObject({ mime: "image/gif", filename: "party.gif" });

  const created = await ws.api<{ cards: CardDto[] } & ApiErrorBody>(
    open,
    `/api/boards/${boardId}/cards`,
    {
      method: "POST",
      body: {
        cards: [
          {
            kind: "gif",
            body: {
              text: "",
              asset_id: first.body.asset.id,
              filename: first.body.asset.filename ?? undefined,
            },
            x: 80,
            y: 90,
          },
          {
            kind: "gif",
            body: {
              text: "",
              asset_id: second.body.asset.id,
              filename: second.body.asset.filename ?? undefined,
            },
            x: 420,
            y: 90,
          },
        ],
      },
    },
  );
  expect(created.status).toBe(201);
  expect(created.body.cards).toHaveLength(2);
  expect(created.body.cards[0]).toMatchObject({
    kind: "gif",
    body: { asset_id: first.body.asset.id, filename: "heart.gif" },
    x: 80,
    y: 90,
  });
  expect(created.body.cards[1]).toMatchObject({
    kind: "gif",
    body: { asset_id: second.body.asset.id, filename: "party.gif" },
  });

  const missing = await ws.api<ApiErrorBody>(
    open,
    `/api/gardens/${garden.id}/gif-pack/nope/cache`,
    { method: "POST" },
  );
  expect(missing.status).toBe(404);
  expect(missing.body.error.code).toBe("not_found");

  const unknownGarden = await ws.api<ApiErrorBody>(
    open,
    "/api/gardens/not-a-garden/gif-pack/heart/cache",
    { method: "POST" },
  );
  expect(unknownGarden.status).toBe(404);
  expect(unknownGarden.body.error.code).toBe("not_found");
});

test("online GIF search marks cached results and caching dedupes by provider id, URL and bytes", async () => {
  const { garden, open } = await openAlpha();
  const secret = MOCK_PROVIDER_KEY;

  const noKey = await ws.api<ApiErrorBody>(
    open,
    `/api/gardens/${garden.id}/gifs/search?query=cats`,
  );
  expect(noKey.status).toBe(400);
  expect(noKey.body.error.code).toBe("invalid");
  expect(noKey.body.error.message).toContain("Settings");
  expect(provider.searchHits).toBe(0);

  const save = await ws.api<SettingsBody>(open, "/api/settings/gif-provider/key", {
    method: "PUT",
    body: { apiKey: secret },
  });
  expect(save.status).toBe(200);

  const search = await ws.api<SearchBody & ApiErrorBody>(
    open,
    `/api/gardens/${garden.id}/gifs/search?query=cats&limit=5`,
  );
  expect(search.status).toBe(200);
  expect(JSON.stringify(search.body)).not.toContain(secret);
  expect(search.body.provider).toBe("giphy");
  expect(search.body.query).toBe("cats");
  expect(search.body.results).toEqual([
    {
      id: "cat-1",
      title: "Cat One",
      previewUrl: `${provider.url}/preview/cat-1.gif`,
      url: `${provider.url}/media/cat-1.gif`,
      width: 40,
      height: 40,
      assetId: null,
    },
    {
      id: "cat-2",
      title: "Cat Two",
      previewUrl: `${provider.url}/preview/cat-2.gif`,
      url: `${provider.url}/media/cat-2.gif`,
      width: 40,
      height: 40,
      assetId: null,
    },
  ]);
  expect(provider.searchHits).toBe(1);
  expect(provider.downloadHits).toEqual({});

  for (const badQuery of ["", "  "]) {
    const invalid = await ws.api<ApiErrorBody>(
      open,
      `/api/gardens/${garden.id}/gifs/search?query=${encodeURIComponent(badQuery)}`,
    );
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe("invalid");
  }
  for (const badLimit of ["0", "51", "abc"]) {
    const invalid = await ws.api<ApiErrorBody>(
      open,
      `/api/gardens/${garden.id}/gifs/search?query=cats&limit=${badLimit}`,
    );
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe("invalid");
  }
  expect(provider.searchHits).toBe(1);

  const cat1Url = `${provider.url}/media/cat-1.gif`;
  const firstCache = await ws.api<CacheBody & ApiErrorBody>(
    open,
    `/api/gardens/${garden.id}/gifs/cache`,
    { method: "POST", body: { source: { providerId: "cat-1", url: cat1Url } } },
  );
  expect(firstCache.status).toBe(200);
  expect(firstCache.body.deduped).toBe(false);
  expect(firstCache.body.asset).toMatchObject({
    id: sha256Hex(MOCK_GIF_A),
    mime: "image/gif",
    size: MOCK_GIF_A.length,
    width: 40,
    height: 40,
    filename: "cat-1.gif",
    source: { provider: "giphy", providerId: "cat-1", sourceUrl: cat1Url },
  });
  expect(provider.lookupHits["cat-1"]).toBe(1);
  expect(provider.downloadHits["cat-1.gif"]).toBe(1);

  const cachedSearch = await ws.api<SearchBody>(
    open,
    `/api/gardens/${garden.id}/gifs/search?query=cats`,
  );
  expect(cachedSearch.body.results.map((result) => result.assetId)).toEqual([
    firstCache.body.asset.id,
    null,
  ]);
  expect(provider.searchHits).toBe(2);

  const againById = await ws.api<CacheBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
    method: "POST",
    body: { source: "cat-1" },
  });
  expect(againById.status).toBe(200);
  expect(againById.body).toMatchObject({
    deduped: true,
    asset: { id: firstCache.body.asset.id },
  });
  expect(provider.lookupHits["cat-1"]).toBe(1);
  expect(provider.downloadHits["cat-1.gif"]).toBe(1);

  const againByUrl = await ws.api<CacheBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
    method: "POST",
    body: { source: cat1Url },
  });
  expect(againByUrl.status).toBe(200);
  expect(againByUrl.body).toMatchObject({
    deduped: true,
    asset: { id: firstCache.body.asset.id },
  });
  expect(provider.downloadHits["cat-1.gif"]).toBe(1);

  const copy = await ws.api<CacheBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
    method: "POST",
    body: { source: "copy-1" },
  });
  expect(copy.status).toBe(200);
  expect(copy.body.deduped).toBe(true);
  expect(copy.body.asset.id).toBe(firstCache.body.asset.id);
  expect(provider.downloadHits["copy-1.gif"]).toBe(1);

  const copySearch = await ws.api<SearchBody>(
    open,
    `/api/gardens/${garden.id}/gifs/search?query=copy`,
  );
  expect(copySearch.body.results).toHaveLength(1);
  expect(copySearch.body.results[0]).toMatchObject({
    id: "copy-1",
    title: "Copy Cat",
    assetId: firstCache.body.asset.id,
  });

  const cat2 = await ws.api<CacheBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
    method: "POST",
    body: { source: "cat-2" },
  });
  expect(cat2.status).toBe(200);
  expect(cat2.body.deduped).toBe(false);
  expect(cat2.body.asset.id).toBe(sha256Hex(MOCK_GIF_B));
  expect(cat2.body.asset.id).not.toBe(firstCache.body.asset.id);
  expect(provider.downloadHits["cat-2.gif"]).toBe(1);

  const plain = await ws.api<CacheBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
    method: "POST",
    body: { source: `${provider.url}/media/plain.gif` },
  });
  expect(plain.status).toBe(200);
  expect(plain.body.deduped).toBe(true);
  expect(plain.body.asset).toMatchObject({ id: firstCache.body.asset.id, mime: "image/gif" });
  expect(provider.downloadHits["plain.gif"]).toBe(1);

  for (const badSource of [
    {},
    { source: "" },
    { source: "bad id!" },
    { source: "ftp://example.com/anim.gif" },
    { source: { url: "javascript:alert(1)" } },
    { source: { url: "not a url" } },
  ]) {
    const invalid = await ws.api<ApiErrorBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
      method: "POST",
      body: badSource,
    });
    expect(invalid.status, JSON.stringify(badSource)).toBe(400);
    expect(invalid.body.error.code, JSON.stringify(badSource)).toBe("invalid");
    expect(JSON.stringify(invalid.body)).not.toContain(secret);
  }

  const missingId = await ws.api<ApiErrorBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
    method: "POST",
    body: { source: "missing-id" },
  });
  expect(missingId.status).toBe(404);
  expect(missingId.body.error.code).toBe("not_found");
  const missingUrl = await ws.api<ApiErrorBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
    method: "POST",
    body: { source: `${provider.url}/media/missing.gif` },
  });
  expect(missingUrl.status).toBe(404);
  expect(missingUrl.body.error.code).toBe("not_found");

  const unknownGarden = await ws.api<ApiErrorBody>(
    open,
    "/api/gardens/not-a-garden/gifs/search?query=cats",
  );
  expect(unknownGarden.status).toBe(404);
  expect(unknownGarden.body.error.code).toBe("not_found");
});

test("provider failures, timeouts and non-GIF downloads return clear structured errors", async () => {
  const { garden, open } = await openAlpha({ ATRIUM_GIF_TIMEOUT_MS: "300" });
  const secret = MOCK_PROVIDER_KEY;
  const save = await ws.api<SettingsBody>(open, "/api/settings/gif-provider/key", {
    method: "PUT",
    body: { apiKey: secret },
  });
  expect(save.status).toBe(200);

  const broken = await ws.api<ApiErrorBody>(
    open,
    `/api/gardens/${garden.id}/gifs/search?query=broken`,
  );
  expect(broken.status).toBe(404);
  expect(broken.body.error.code).toBe("not_found");
  expect(broken.body.error.message).toContain("Giphy search failed with HTTP 500");
  expect(JSON.stringify(broken.body)).not.toContain(secret);

  const slow = await ws.api<ApiErrorBody>(open, `/api/gardens/${garden.id}/gifs/search?query=slow`);
  expect(slow.status).toBe(404);
  expect(slow.body.error.code).toBe("not_found");
  expect(slow.body.error.message.toLowerCase()).toContain("timed out");

  const brokenLookup = await ws.api<ApiErrorBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
    method: "POST",
    body: { source: "broken-id" },
  });
  expect(brokenLookup.status).toBe(404);
  expect(brokenLookup.body.error.code).toBe("not_found");
  expect(brokenLookup.body.error.message).toContain("Giphy GIF lookup failed with HTTP 500");

  const cases: Array<[string, string, string]> = [
    ["not-gif", "invalid", "not a gif"],
    ["lying.gif", "invalid", "not a valid gif"],
    ["empty.gif", "invalid", "empty"],
    ["missing.gif", "not_found", "HTTP 404"],
    ["hang.gif", "not_found", "timed out"],
  ];
  for (const [name, code, messagePart] of cases) {
    const result = await ws.api<ApiErrorBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
      method: "POST",
      body: { source: `${provider.url}/media/${name}` },
    });
    expect(result.status, name).toBe(code === "invalid" ? 400 : 404);
    expect(result.body.error.code, name).toBe(code);
    expect(result.body.error.message.toLowerCase(), name).toContain(messagePart.toLowerCase());
    expect(JSON.stringify(result.body), name).not.toContain(secret);
  }

  const cleared = await ws.api<SettingsBody>(open, "/api/settings/gif-provider/key", {
    method: "DELETE",
  });
  expect(cleared.status).toBe(200);
  const cacheWithoutKey = await ws.api<ApiErrorBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
    method: "POST",
    body: { source: "cat-2" },
  });
  expect(cacheWithoutKey.status).toBe(400);
  expect(cacheWithoutKey.body.error.code).toBe("invalid");
  expect(cacheWithoutKey.body.error.message).toContain("API key");
});

test("blocks SSRF URLs and unsafe redirects while allowing the configured mock provider and its safe redirects", async () => {
  const { garden, open } = await openAlpha();
  const save = await ws.api<SettingsBody>(open, "/api/settings/gif-provider/key", {
    method: "PUT",
    body: { apiKey: MOCK_PROVIDER_KEY },
  });
  expect(save.status).toBe(200);

  const blockedUrls = [
    "http://127.0.0.1:1/secret.gif",
    "http://localhost/media/cat-1.gif",
    "http://10.0.0.1/private.gif",
    "http://172.16.0.5/private.gif",
    "http://192.168.1.2/private.gif",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/loopback.gif",
    "http://[fc00::1]/ula.gif",
    "http://metadata.google.internal/computeMetadata/v1/",
    "https://media.giphy.com@127.0.0.1/evil.gif",
  ];
  for (const url of blockedUrls) {
    const blocked = await ws.api<ApiErrorBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
      method: "POST",
      body: { source: url },
    });
    expect(blocked.status, url).toBe(400);
    expect(blocked.body.error.code, url).toBe("invalid");
  }

  const redirectTarget = encodeURIComponent("http://127.0.0.1:1/internal.gif");
  const blockedRedirect = await ws.api<ApiErrorBody>(open, `/api/gardens/${garden.id}/gifs/cache`, {
    method: "POST",
    body: { source: `${provider.url}/redirect?to=${redirectTarget}` },
  });
  expect(blockedRedirect.status).toBe(400);
  expect(blockedRedirect.body.error.code).toBe("invalid");
  expect(provider.requestLog).toContain("/redirect");

  const allowedRedirectTarget = encodeURIComponent(`${provider.url}/media/cat-1.gif`);
  const allowedRedirect = await ws.api<CacheBody & ApiErrorBody>(
    open,
    `/api/gardens/${garden.id}/gifs/cache`,
    { method: "POST", body: { source: `${provider.url}/redirect?to=${allowedRedirectTarget}` } },
  );
  expect(allowedRedirect.status).toBe(200);
  expect(allowedRedirect.body.asset).toMatchObject({
    id: sha256Hex(MOCK_GIF_A),
    mime: "image/gif",
    filename: "redirect.gif",
  });
  expect(provider.downloadHits["cat-1.gif"]).toBe(1);
});
