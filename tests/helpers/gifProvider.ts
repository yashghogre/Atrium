import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const MOCK_PROVIDER_KEY = "test-gif-provider-key";
export const MOCK_GIF_A = new Uint8Array(
  readFileSync(path.join(REPO_ROOT, "packages/core/assets/gif-pack/heart.gif")),
);
export const MOCK_GIF_B = new Uint8Array(
  readFileSync(path.join(REPO_ROOT, "packages/core/assets/gif-pack/sparkle.gif")),
);

const TITLES: Record<string, string> = {
  "cat-1": "Cat One",
  "cat-2": "Cat Two",
  "copy-1": "Copy Cat",
};

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface MockGifProvider {
  url: string;
  key: string;
  searchHits: number;
  lookupHits: Record<string, number>;
  downloadHits: Record<string, number>;
  close: () => Promise<void>;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function sendGif(response: ServerResponse, bytes: Uint8Array): void {
  response.writeHead(200, {
    "content-type": "image/gif",
    "content-length": String(bytes.length),
    "cache-control": "no-store",
  });
  response.end(Buffer.from(bytes));
}

/** Start a local mock Giphy-compatible provider on an OS-assigned loopback port. */
export async function startMockGifProvider(
  options: { key?: string } = {},
): Promise<MockGifProvider & { requestLog: string[] }> {
  const state = {
    url: "",
    key: options.key ?? MOCK_PROVIDER_KEY,
    searchHits: 0,
    lookupHits: {} as Record<string, number>,
    downloadHits: {} as Record<string, number>,
    requestLog: [] as string[],
  };

  function gifItem(id: string) {
    const title = TITLES[id] ?? id;
    return {
      id,
      title,
      images: {
        original: {
          url: `${state.url}/media/${id}.gif`,
          width: "40",
          height: "40",
        },
        fixed_width: {
          url: `${state.url}/preview/${id}.gif`,
          width: "40",
          height: "40",
        },
      },
    };
  }

  async function handleRequest(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", state.url || "http://127.0.0.1");
    const pathname = url.pathname;
    state.requestLog.push(pathname);

    if (pathname === "/v1/gifs/search") {
      if (url.searchParams.get("api_key") !== state.key) {
        sendJson(response, 403, { meta: { status: 403, msg: "Invalid API key" } });
        return;
      }
      state.searchHits += 1;
      const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const limit = Number(url.searchParams.get("limit") ?? "12");
      if (query === "broken") {
        sendJson(response, 500, { meta: { status: 500, msg: "Provider exploded" } });
        return;
      }
      if (query === "slow") {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2_000);
          response.on("close", () => {
            clearTimeout(timer);
            resolve();
          });
        });
        if (!response.writableEnded) {
          sendJson(response, 200, { data: [], meta: { status: 200, msg: "OK" } });
        }
        return;
      }
      const ids = query === "copy" ? ["copy-1"] : ["cat-1", "cat-2"];
      const data = ids.slice(0, Number.isFinite(limit) ? limit : 12).map((id) => gifItem(id));
      sendJson(response, 200, { data, meta: { status: 200, msg: "OK" } });
      return;
    }

    const gifMatch = /^\/v1\/gifs\/([^/]+)$/.exec(pathname);
    if (gifMatch) {
      if (url.searchParams.get("api_key") !== state.key) {
        sendJson(response, 403, { meta: { status: 403, msg: "Invalid API key" } });
        return;
      }
      const id = decodeURIComponent(gifMatch[1] as string);
      state.lookupHits[id] = (state.lookupHits[id] ?? 0) + 1;
      if (id === "broken-id") {
        sendJson(response, 500, { meta: { status: 500, msg: "Provider exploded" } });
        return;
      }
      if (!(id in TITLES)) {
        sendJson(response, 404, { meta: { status: 404, msg: "Not Found" } });
        return;
      }
      sendJson(response, 200, { data: gifItem(id), meta: { status: 200, msg: "OK" } });
      return;
    }

    if (pathname === "/redirect") {
      const target = url.searchParams.get("to");
      if (!target) {
        sendJson(response, 400, { error: "missing to" });
        return;
      }
      response.writeHead(302, { location: target });
      response.end();
      return;
    }

    const previewMatch = /^\/preview\/([^/]+)$/.exec(pathname);
    if (previewMatch) {
      const name = decodeURIComponent(previewMatch[1] as string);
      if (name === "cat-1.gif" || name === "copy-1.gif") return sendGif(response, MOCK_GIF_A);
      if (name === "cat-2.gif") return sendGif(response, MOCK_GIF_B);
      sendJson(response, 404, { meta: { status: 404 } });
      return;
    }

    const mediaMatch = /^\/media\/([^/]+)$/.exec(pathname);
    if (mediaMatch) {
      const name = decodeURIComponent(mediaMatch[1] as string);
      state.downloadHits[name] = (state.downloadHits[name] ?? 0) + 1;
      if (name === "cat-1.gif" || name === "copy-1.gif" || name === "plain.gif") {
        if (name === "plain.gif") {
          response.writeHead(200, { "content-type": "application/octet-stream" });
          response.end(Buffer.from(MOCK_GIF_A));
          return;
        }
        return sendGif(response, MOCK_GIF_A);
      }
      if (name === "cat-2.gif") return sendGif(response, MOCK_GIF_B);
      if (name === "not-gif") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end("<html><body>not a gif</body></html>");
        return;
      }
      if (name === "lying.gif") {
        response.writeHead(200, { "content-type": "image/gif" });
        response.end("not really a gif");
        return;
      }
      if (name === "empty.gif") {
        response.writeHead(200, { "content-type": "image/gif" });
        response.end();
        return;
      }
      if (name === "hang.gif") {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2_000);
          response.on("close", () => {
            clearTimeout(timer);
            resolve();
          });
        });
        if (!response.writableEnded) sendGif(response, MOCK_GIF_A);
        return;
      }
      sendJson(response, 404, { meta: { status: 404 } });
      return;
    }

    sendJson(response, 404, { meta: { status: 404 } });
  }

  const server: Server = createServer((request, response) => {
    void handleRequest(request, response).catch(() => {
      if (!response.headersSent) sendJson(response, 500, { error: { code: "mock_failed" } });
      else response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Mock provider did not bind a port");
  state.url = `http://127.0.0.1:${address.port}`;

  return {
    get url() {
      return state.url;
    },
    get key() {
      return state.key;
    },
    get searchHits() {
      return state.searchHits;
    },
    get lookupHits() {
      return state.lookupHits;
    },
    get downloadHits() {
      return state.downloadHits;
    },
    requestLog: state.requestLog,
    close: async () => {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500);
        server.close(() => {
          clearTimeout(timer);
          resolve();
        });
        try {
          server.closeAllConnections?.();
        } catch {
          // Older runtimes close idle keep-alive sockets on their own.
        }
      });
    },
  };
}
