import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  MOCK_GIF_A,
  MOCK_GIF_B,
  MOCK_PROVIDER_KEY,
  type MockGifProvider,
  sha256Hex,
  startMockGifProvider,
} from "../helpers/gifProvider";
import { callTool, connectMcp, type McpSession } from "../helpers/mcp";
import { TestWorkspace } from "../helpers/workspace";

setDefaultTimeout(20_000);

interface GifSearchResult {
  id: string;
  title: string;
  previewUrl: string;
  url: string;
  width: number | null;
  height: number | null;
  assetId: string | null;
}

interface GifSearchResponse {
  provider: string;
  query: string;
  results: GifSearchResult[];
}

interface GifCacheResult {
  ok: boolean;
  assetId: string;
  deduped: boolean;
  asset: {
    id: string;
    mime: string;
    size: number;
    width: number | null;
    height: number | null;
    filename: string | null;
    source: Record<string, unknown>;
  };
}

let ws: TestWorkspace;
let provider: MockGifProvider & { requestLog: string[] };
let session: McpSession | null = null;

beforeEach(async () => {
  ws = new TestWorkspace();
  provider = await startMockGifProvider();
  session = null;
});

afterEach(async () => {
  if (session) await session.close().catch(() => {});
  session = null;
  await ws.dispose();
  await provider.close();
});

test("search_gifs and cache_gif run through the MCP stdio child's provider env and dedupe cached GIFs", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha", {
    extraEnv: { ATRIUM_GIF_PROVIDER_URL: provider.url },
  });
  const saved = await ws.api(open, "/api/settings/gif-provider/key", {
    method: "PUT",
    body: { apiKey: MOCK_PROVIDER_KEY },
  });
  expect(saved.status).toBe(200);
  await ws.stopDaemon();

  session = await connectMcp(ws, {
    cwd: garden.dir,
    extraEnv: { ATRIUM_GIF_PROVIDER_URL: provider.url },
  });

  const search = await callTool<GifSearchResponse>(session, "search_gifs", { query: "cats" });
  expect(search.isError).toBe(false);
  expect(search.result?.provider).toBe("giphy");
  expect(search.result?.query).toBe("cats");
  expect(search.result?.results).toEqual([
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

  const cat1 = await callTool<GifCacheResult>(session, "cache_gif", { source: "cat-1" });
  expect(cat1.isError).toBe(false);
  expect(cat1.result).toMatchObject({
    ok: true,
    assetId: sha256Hex(MOCK_GIF_A),
    deduped: false,
    asset: {
      id: sha256Hex(MOCK_GIF_A),
      mime: "image/gif",
      size: MOCK_GIF_A.length,
      filename: "cat-1.gif",
      source: {
        provider: "giphy",
        providerId: "cat-1",
        sourceUrl: `${provider.url}/media/cat-1.gif`,
      },
    },
  });
  expect(provider.downloadHits["cat-1.gif"]).toBe(1);

  const byUrl = await callTool<GifCacheResult>(session, "cache_gif", {
    source: `${provider.url}/media/cat-1.gif`,
  });
  expect(byUrl.isError).toBe(false);
  expect(byUrl.result).toMatchObject({
    ok: true,
    assetId: sha256Hex(MOCK_GIF_A),
    deduped: true,
  });
  expect(provider.downloadHits["cat-1.gif"]).toBe(1);

  const cachedSearch = await callTool<GifSearchResponse>(session, "search_gifs", {
    query: "cats",
  });
  expect(cachedSearch.isError).toBe(false);
  expect(cachedSearch.result?.results.map((result) => result.assetId)).toEqual([
    sha256Hex(MOCK_GIF_A),
    null,
  ]);
  expect(provider.searchHits).toBe(2);

  const cat2 = await callTool<GifCacheResult>(session, "cache_gif", {
    source: { providerId: "cat-2" },
  });
  expect(cat2.isError).toBe(false);
  expect(cat2.result).toMatchObject({
    ok: true,
    assetId: sha256Hex(MOCK_GIF_B),
    deduped: false,
  });
  expect(provider.downloadHits["cat-2.gif"]).toBe(1);

  const copy = await callTool<GifCacheResult>(session, "cache_gif", { source: "copy-1" });
  expect(copy.isError).toBe(false);
  expect(copy.result).toMatchObject({
    ok: true,
    assetId: sha256Hex(MOCK_GIF_A),
    deduped: true,
  });
  expect(provider.downloadHits["copy-1.gif"]).toBe(1);

  const copySearch = await callTool<GifSearchResponse>(session, "search_gifs", {
    query: "copy",
  });
  expect(copySearch.result?.results[0]).toMatchObject({
    id: "copy-1",
    title: "Copy Cat",
    assetId: sha256Hex(MOCK_GIF_A),
  });
});

test("search_gifs and cache_gif return structured invalid and not_found errors without leaking the key", async () => {
  const garden = ws.initGarden("alpha");
  const open = await ws.open("alpha", {
    extraEnv: { ATRIUM_GIF_PROVIDER_URL: provider.url },
  });
  const saved = await ws.api(open, "/api/settings/gif-provider/key", {
    method: "PUT",
    body: { apiKey: MOCK_PROVIDER_KEY },
  });
  expect(saved.status).toBe(200);
  session = await connectMcp(ws, {
    cwd: garden.dir,
    extraEnv: { ATRIUM_GIF_PROVIDER_URL: provider.url },
  });

  const emptyQuery = await callTool(session, "search_gifs", { query: "   " });
  expect(emptyQuery.isError).toBe(true);
  expect(emptyQuery.error?.code).toBe("invalid");

  const providerFailure = await callTool(session, "search_gifs", { query: "broken" });
  expect(providerFailure.isError).toBe(true);
  expect(providerFailure.error?.code).toBe("not_found");
  expect(providerFailure.error?.message).toContain("Giphy search failed with HTTP 500");
  expect(JSON.stringify(providerFailure.error)).not.toContain(MOCK_PROVIDER_KEY);

  const badLimit = await callTool(session, "search_gifs", { query: "cats", limit: 0 });
  expect(badLimit.isError).toBe(true);
  expect(badLimit.error?.code).toBe("invalid");

  const cases: Array<[string, unknown, string, string]> = [
    ["unknown provider id", "missing-id", "not_found", "HTTP 404"],
    ["broken provider lookup", "broken-id", "not_found", "HTTP 500"],
    ["non-GIF content", `${provider.url}/media/not-gif`, "invalid", "not a gif"],
    ["bad GIF bytes", `${provider.url}/media/lying.gif`, "invalid", "not a valid gif"],
    ["bad provider id", "bad id!", "invalid", "letters, digits"],
    ["bad URL scheme", "ftp://example.com/anim.gif", "invalid", "http"],
    ["empty source object", {}, "invalid", "provider id or"],
    ["javascript URL", { url: "javascript:alert(1)" }, "invalid", "http"],
  ];
  for (const [label, source, code, messagePart] of cases) {
    const result = await callTool(session, "cache_gif", { source });
    expect(result.isError, label).toBe(true);
    expect(result.error?.code, label).toBe(code);
    expect(result.error?.message.toLowerCase(), label).toContain(messagePart.toLowerCase());
    expect(JSON.stringify(result.error), label).not.toContain(MOCK_PROVIDER_KEY);
  }
});

test("search_gifs reports a clear invalid error when no provider key is configured", async () => {
  const garden = ws.initGarden("alpha");
  session = await connectMcp(ws, {
    cwd: garden.dir,
    extraEnv: { ATRIUM_GIF_PROVIDER_URL: provider.url },
  });

  const result = await callTool(session, "search_gifs", { query: "cats" });
  expect(result.isError).toBe(true);
  expect(result.error?.code).toBe("invalid");
  expect(result.error?.message).toContain("Giphy API key");
  expect(result.error?.message).toContain("Settings");
  expect(provider.searchHits).toBe(0);

  const cacheResult = await callTool(session, "cache_gif", { source: "cat-1" });
  expect(cacheResult.isError).toBe(true);
  expect(cacheResult.error?.code).toBe("invalid");
  expect(cacheResult.error?.message).toContain("API key");
  expect(provider.lookupHits).toEqual({});
});
