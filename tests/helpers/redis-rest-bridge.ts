import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { isJsonContentType } from "@/lib/request-content-type";

export const MAX_BRIDGE_BODY_BYTES = 32 * 1024;
export const ALLOWED_BRIDGE_COMMANDS = new Set(["EVAL", "DEL", "PING"]);

export class Resp2CommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Resp2CommandError";
  }
}

export type Resp2Value =
  | string
  | number
  | null
  | Resp2Value[];

export interface Resp2DecodeResult {
  value: Resp2Value;
  bytesConsumed: number;
}

function findCrlf(buf: Buffer, start: number): number {
  for (let i = start; i + 1 < buf.length; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) {
      return i;
    }
  }
  return -1;
}

function parseStrictResp2Int(raw: string): number | null {
  if (!/^-?\d+$/.test(raw)) {
    return null;
  }
  const value = Number.parseInt(raw, 10);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Decodes a single complete RESP2 frame from `buf` starting at `offset`.
 * Returns `null` when more TCP bytes are required.
 * Throws `Resp2CommandError` on Redis `-ERR` frames or malformed RESP2 wire syntax.
 */
export function decodeResp2Frame(
  buf: Buffer,
  offset = 0
): Resp2DecodeResult | null {
  if (offset >= buf.length) {
    return null;
  }

  const prefix = String.fromCharCode(buf[offset]);
  const lineEnd = findCrlf(buf, offset + 1);
  if (lineEnd === -1) {
    return null;
  }

  const headerLine = buf.subarray(offset + 1, lineEnd).toString("utf8");
  let cursor = lineEnd + 2;

  switch (prefix) {
    case "+":
      return { value: headerLine, bytesConsumed: cursor - offset };

    case "-":
      throw new Resp2CommandError(headerLine);

    case ":": {
      const parsed = parseStrictResp2Int(headerLine);
      if (parsed === null) {
        throw new Error(`Invalid RESP2 integer: ${headerLine}`);
      }
      return { value: parsed, bytesConsumed: cursor - offset };
    }

    case "$": {
      const byteLen = parseStrictResp2Int(headerLine);
      if (byteLen === null || byteLen < -1) {
        throw new Error(`Invalid RESP2 bulk string length: ${headerLine}`);
      }
      if (byteLen === -1) {
        return { value: null, bytesConsumed: cursor - offset };
      }
      const endOfPayload = cursor + byteLen;
      if (endOfPayload + 2 > buf.length) {
        return null;
      }
      if (buf[endOfPayload] !== 0x0d || buf[endOfPayload + 1] !== 0x0a) {
        throw new Error("Missing CRLF after RESP2 bulk string payload");
      }
      const str = buf.subarray(cursor, endOfPayload).toString("utf8");
      return {
        value: str,
        bytesConsumed: endOfPayload + 2 - offset,
      };
    }

    case "*": {
      const count = parseStrictResp2Int(headerLine);
      if (count === null || count < -1) {
        throw new Error(`Invalid RESP2 array count: ${headerLine}`);
      }
      if (count === -1) {
        return { value: null, bytesConsumed: cursor - offset };
      }
      const items: Resp2Value[] = [];
      for (let i = 0; i < count; i++) {
        const child = decodeResp2Frame(buf, cursor);
        if (!child) {
          return null;
        }
        items.push(child.value);
        cursor += child.bytesConsumed;
      }
      return { value: items, bytesConsumed: cursor - offset };
    }

    default:
      throw new Error(`Unsupported RESP2 prefix "${prefix}"`);
  }
}

export function encodeResp2Command(args: (string | number)[]): Buffer {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`, "utf8")];
  for (const arg of args) {
    const strBuf = Buffer.from(String(arg), "utf8");
    parts.push(Buffer.from(`$${strBuf.length}\r\n`, "utf8"));
    parts.push(strBuf);
    parts.push(Buffer.from("\r\n", "utf8"));
  }
  return Buffer.concat(parts);
}

async function sendResp2ToLocalRedis(
  args: (string | number)[],
  redisHost: string,
  redisPort: number
): Promise<Resp2Value> {
  if (redisHost !== "127.0.0.1" && redisHost !== "localhost") {
    throw new Error(`Refusing non-loopback Redis host "${redisHost}"`);
  }

  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: redisHost, port: redisPort });
    let buffer: Buffer = Buffer.alloc(0);
    let settled = false;

    const cleanup = () => {
      socket.removeAllListeners();
      if (!socket.destroyed) {
        socket.destroy();
      }
    };

    socket.setTimeout(3000, () => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error("Local Redis socket timeout"));
      }
    });

    socket.on("error", (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });

    socket.on("connect", () => {
      socket.write(encodeResp2Command(args));
    });

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        const decoded = decodeResp2Frame(buffer, 0);
        if (decoded) {
          settled = true;
          cleanup();
          resolve(decoded.value);
        }
      } catch (err) {
        settled = true;
        cleanup();
        reject(err);
      }
    });
  });
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: Record<string, unknown>
): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(json);
}

function isAuthorizedBearer(
  headerValue: string | undefined,
  expectedToken: string
): boolean {
  if (!headerValue) return false;
  const match = headerValue.match(/^Bearer\s+(.+)$/);
  if (!match) return false;
  const supplied = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (supplied.length !== expected.length) return false;
  return timingSafeEqual(supplied, expected);
}

export interface LocalRedisRestBridgeHandle {
  url: string;
  token: string;
  close: () => Promise<void>;
}

/**
 * Test-only, loopback-only, command-allowlisted HTTP-to-RESP2 bridge mimicking
 * Upstash REST `POST /` for isolated integration testing against real local Redis.
 */
export async function startLocalRedisRestBridge(options?: {
  redisHost?: string;
  redisPort?: number;
  token?: string;
}): Promise<LocalRedisRestBridgeHandle> {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Local Redis REST bridge is strictly test-only");
  }

  const redisHost = options?.redisHost ?? "127.0.0.1";
  const redisPort = options?.redisPort ?? 6380;
  if (redisHost !== "127.0.0.1" && redisHost !== "localhost") {
    throw new Error(`Refusing non-loopback Redis target "${redisHost}"`);
  }

  const token = options?.token ?? `test-bridge-${randomBytes(16).toString("hex")}`;

  const server = http.createServer(async (req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path !== "/") {
      sendJson(res, 404, { error: "Not found" });
      return;
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }
    if (!isAuthorizedBearer(req.headers.authorization, token)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    const rawContentType = req.headers["content-type"];
    const singleContentType = Array.isArray(rawContentType)
      ? null
      : (rawContentType ?? null);
    const hasValidJsonContentType = isJsonContentType({
      headers: {
        get(name: string) {
          return name.toLowerCase() === "content-type"
            ? singleContentType
            : null;
        },
      } as Headers,
    });
    if (!hasValidJsonContentType) {
      sendJson(res, 415, { error: "Unsupported media type" });
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let payloadTooLarge = false;

    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BRIDGE_BODY_BYTES) {
        payloadTooLarge = true;
        sendJson(res, 413, { error: "Payload too large" });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("error", () => {
      if (!res.headersSent) {
        sendJson(res, 400, { error: "Request stream error" });
      }
    });

    req.on("end", async () => {
      if (payloadTooLarge || res.headersSent) return;

      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        sendJson(res, 400, { error: "Invalid JSON body" });
        return;
      }

      if (
        !Array.isArray(parsed) ||
        parsed.length === 0 ||
        !parsed.every(
          (item) => typeof item === "string" || typeof item === "number"
        )
      ) {
        sendJson(res, 400, {
          error: "Command body must be a non-empty array of strings/numbers",
        });
        return;
      }

      const cmdName = String(parsed[0]).toUpperCase();
      if (!ALLOWED_BRIDGE_COMMANDS.has(cmdName)) {
        sendJson(res, 403, { error: `Command "${cmdName}" is not allowlisted` });
        return;
      }

      try {
        const result = await sendResp2ToLocalRedis(
          [cmdName, ...parsed.slice(1)],
          redisHost,
          redisPort
        );
        sendJson(res, 200, { result });
      } catch (err) {
        if (err instanceof Resp2CommandError) {
          sendJson(res, 400, { error: err.message });
          return;
        }
        sendJson(res, 502, {
          error: err instanceof Error ? err.message : "Local Redis unavailable",
        });
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("Failed to resolve loopback bridge port");
  }

  return {
    url: `http://127.0.0.1:${addr.port}`,
    token,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

// ============================================================================
// Explicit test-only Lua setup & inspection helpers executed over `EVAL`
// ============================================================================

async function callTestBridgeEval<T>(
  bridgeUrl: string,
  token: string,
  command: (string | number)[]
): Promise<T> {
  const res = await fetch(bridgeUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  const json = (await res.json()) as { result?: T; error?: string };
  if (!res.ok || json.error) {
    throw new Error(json.error ?? `Bridge HTTP ${res.status}`);
  }
  return json.result as T;
}

export async function pingTestRedisViaBridge(
  bridgeUrl: string,
  token: string
): Promise<string> {
  return callTestBridgeEval<string>(bridgeUrl, token, ["PING"]);
}

export async function flushTestRedisViaBridge(
  bridgeUrl: string,
  token: string
): Promise<void> {
  await callTestBridgeEval(bridgeUrl, token, [
    "EVAL",
    'return redis.call("FLUSHDB")',
    0,
  ]);
}

export async function getTestRedisNowMsViaBridge(
  bridgeUrl: string,
  token: string
): Promise<number> {
  const result = await callTestBridgeEval<number>(bridgeUrl, token, [
    "EVAL",
    'local t = redis.call("TIME"); return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)',
    0,
  ]);
  return Number(result);
}

export interface TestRateLimitKeyInspection {
  count: number;
  pttl: number;
  entries: Array<{ member: string; score: number }>;
}

export async function inspectTestRateLimitKeyViaBridge(
  bridgeUrl: string,
  token: string,
  key: string
): Promise<TestRateLimitKeyInspection> {
  const lua = `
    local card = redis.call("ZCARD", KEYS[1])
    local pttl = redis.call("PTTL", KEYS[1])
    local raw = redis.call("ZRANGE", KEYS[1], 0, -1, "WITHSCORES")
    return {card, pttl, raw}
  `;
  const [card, pttl, raw] = await callTestBridgeEval<
    [number, number, string[]]
  >(bridgeUrl, token, ["EVAL", lua, 1, key]);

  const entries: Array<{ member: string; score: number }> = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    entries.push({ member: raw[i], score: Number(raw[i + 1]) });
  }
  return { count: Number(card), pttl: Number(pttl), entries };
}

export async function seedTestZsetScoresViaBridge(
  bridgeUrl: string,
  token: string,
  key: string,
  scoresMs: number[],
  ttlMs: number
): Promise<void> {
  const lua = `
    redis.call("DEL", KEYS[1])
    local ttl = tonumber(ARGV[1])
    for i = 2, #ARGV do
      local score = tonumber(ARGV[i])
      local scoreStr = string.format("%.0f", score)
      redis.call("ZADD", KEYS[1], scoreStr, scoreStr .. ":seed:" .. tostring(i))
    end
    if #ARGV >= 2 and ttl > 0 then
      redis.call("PEXPIRE", KEYS[1], ttl)
    end
    return redis.call("ZCARD", KEYS[1])
  `;
  await callTestBridgeEval(bridgeUrl, token, [
    "EVAL",
    lua,
    1,
    key,
    String(ttlMs),
    ...scoresMs.map((s) => String(Math.trunc(s))),
  ]);
}
