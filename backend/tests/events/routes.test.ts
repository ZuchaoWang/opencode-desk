// Integration tests for GET /api/events. The stream needs a real listener:
// Fastify's inject() buffers a response until it ends, and a live event stream
// does not end on its own.
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppConfig, appConfigSchema, deskEventSchema, type UserConfig } from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { createTokenSigner, randomSecret, TOKEN_TTL_SECONDS } from "../../src/auth/tokens.js";
import { type UserContext, userContext } from "../../src/common/config.js";
import {
  type ConversationService,
  createConversationService,
} from "../../src/conversations/service.js";
import { type MockOpenCode, startMockOpenCode } from "../../src/mock/index.js";
import { createProjectService } from "../../src/projects/service.js";

const passwordHash = await hashPassword("correct horse");

const openedStreams: { close(): Promise<void> }[] = [];
const openedApps: FastifyInstance[] = [];
const openedMocks: MockOpenCode[] = [];
const openedHomes: string[] = [];

afterEach(async () => {
  for (const stream of openedStreams.splice(0)) await stream.close();
  for (const app of openedApps.splice(0)) await app.close();
  for (const mock of openedMocks.splice(0)) await mock.close();
  for (const home of openedHomes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function eventually(check: () => Promise<void> | void, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}

type RoutesFixture = {
  app: FastifyInstance;
  mock: MockOpenCode;
  base: string;
  signer: ReturnType<typeof createTokenSigner>;
  alice: UserContext;
  conversations: ConversationService;
};

async function setup(options: { withoutControlPassword?: boolean } = {}): Promise<RoutesFixture> {
  const mock = await startMockOpenCode();
  openedMocks.push(mock);
  const homeRoot = await mkdtemp(join(tmpdir(), "desk-events-routes-"));
  openedHomes.push(homeRoot);
  const config: AppConfig = appConfigSchema.parse({
    homeRoot,
    users: [
      {
        username: "alice",
        id: "01",
        passwordHash,
        uid: 1001,
        gid: 2001,
        opencodeUrl: mock.url,
      } satisfies UserConfig,
    ],
  });
  const projects = createProjectService();
  const passwords = options.withoutControlPassword === true ? {} : { "01": mock.password };
  const conversations = createConversationService({ projects, passwords });
  const tokenSecret = randomSecret();
  const app = await buildApp({
    config,
    tokenSecret,
    passwords,
    conversations,
    events: { heartbeatMs: 100 },
  });
  openedApps.push(app);
  const alice = userContext(config, config.users[0] as UserConfig);
  await projects.create(alice, "Lab");
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address() as AddressInfo;
  if (options.withoutControlPassword !== true) {
    // The hub registers at build time; wait for the readiness probe before
    // asserting the first status frame.
    await eventually(() => expect(conversations.readiness(alice)).toBe("ready"));
  }
  return {
    app,
    mock,
    base: `http://127.0.0.1:${address.port}`,
    signer: createTokenSigner(tokenSecret),
    alice,
    conversations,
  };
}

type OpenedStream = {
  response: Response;
  text: () => string;
  ended: () => boolean;
  waitFor: (check: (text: string) => boolean, timeoutMs?: number) => Promise<void>;
  close: () => Promise<void>;
};

async function openEvents(base: string, token: string): Promise<OpenedStream> {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, {
    headers: { authorization: `Bearer ${token}` },
    signal: controller.signal,
  });
  let text = "";
  let ended = false;
  const body = response.body;
  const pump = (async () => {
    if (body === null) {
      ended = true;
      return;
    }
    const decoder = new TextDecoder();
    try {
      for await (const chunk of body) text += decoder.decode(chunk, { stream: true });
    } catch {
      // Abort by this test, or the server ended the stream.
    } finally {
      ended = true;
    }
  })();
  const stream: OpenedStream = {
    response,
    text: () => text,
    ended: () => ended,
    async waitFor(check, timeoutMs = 3000) {
      await eventually(() => expect(check(text)).toBe(true), timeoutMs);
    },
    async close() {
      controller.abort();
      await pump;
    },
  };
  openedStreams.push(stream);
  return stream;
}

// Every `data:` line this API writes is one JSON object.
function dataFrames(text: string): Record<string, unknown>[] {
  const frames: Record<string, unknown>[] = [];
  for (const block of text.split("\n\n")) {
    for (const line of block.split("\n")) {
      if (!line.startsWith("data:")) continue;
      try {
        const parsed: unknown = JSON.parse(line.slice(5).trim());
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          frames.push(parsed as Record<string, unknown>);
        }
      } catch {
        // A partially received frame at the tail; the next read completes it.
      }
    }
  }
  return frames;
}

describe("GET /api/events", () => {
  it("opens a text/event-stream with the status first, heartbeats, and forwarded events", async () => {
    const f = await setup();
    const stream = await openEvents(f.base, f.signer.sign("01"));
    expect(stream.response.status).toBe(200);
    const headers = stream.response.headers;
    expect(headers.get("content-type")).toContain("text/event-stream");
    expect(headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(headers.get("x-accel-buffering")).toBe("no");
    // The security headers survive the hijacked response.
    expect(headers.get("content-security-policy")).toContain("default-src 'self'");

    await stream.waitFor((text) => dataFrames(text).length > 0, 2000);
    const first = dataFrames(stream.text())[0];
    expect(first).toMatchObject({ type: "opencode.status", state: "ready" });

    // A heartbeat comment arrives within the configured interval.
    await stream.waitFor((text) => text.includes(": heartbeat"), 1500);

    f.mock.control.touchFile(f.alice.projectDir("Lab"), "docs/report.md", "change");
    await stream.waitFor((text) => text.includes('"files.changed"'), 3000);
    const frames = dataFrames(stream.text());
    for (const frame of frames) {
      expect(deskEventSchema.safeParse(frame).success).toBe(true);
    }
    expect(frames.find((frame) => frame.type === "files.changed")).toEqual({
      type: "files.changed",
      project: "Lab",
      path: "docs/report.md",
    });
  });

  it("answers 401 with a JSON error when no token is sent", async () => {
    const f = await setup();
    const response = await f.app.inject({ method: "GET", url: "/api/events" });
    expect(response.statusCode).toBe(401);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.json()).toMatchObject({ error: "unauthorized" });
  });

  it("ends the stream at the next heartbeat once the token has expired, and then answers 401", async () => {
    const f = await setup();
    const nowSeconds = Math.floor(Date.now() / 1000);
    // Valid at connect time, expiring about two seconds later.
    const token = f.signer.sign("01", nowSeconds - TOKEN_TTL_SECONDS + 2);
    const controller = new AbortController();
    const started = Date.now();
    const response = await fetch(`${f.base}/api/events`, {
      headers: { authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    const body = await Promise.race([
      response.text(),
      new Promise<string>((resolve) => {
        setTimeout(() => {
          controller.abort();
          resolve("TIMEOUT");
        }, 6000);
      }),
    ]);
    expect(body).not.toBe("TIMEOUT");
    expect(Date.now() - started).toBeLessThan(5000);
    expect(body).toContain("opencode.status");

    const again = await fetch(`${f.base}/api/events`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(again.status).toBe(401);
    expect(again.headers.get("content-type")).toContain("application/json");
    expect(await again.json()).toMatchObject({ error: "unauthorized" });
  });

  it("reports unavailable without probing when the user has no control password", async () => {
    const f = await setup({ withoutControlPassword: true });
    expect(f.conversations.readiness(f.alice)).toBe("unavailable");
    // The user is registered, but no event stream is opened for a server that
    // cannot be reached.
    expect(f.mock.control.openStreams()).toBe(0);

    const stream = await openEvents(f.base, f.signer.sign("01"));
    expect(stream.response.status).toBe(200);
    await stream.waitFor((text) => dataFrames(text).length > 0, 2000);
    const statuses = dataFrames(stream.text()).filter((frame) => frame.type === "opencode.status");
    expect(statuses[0]).toEqual({ type: "opencode.status", state: "unavailable" });
    expect(f.mock.control.openStreams()).toBe(0);

    // No readiness tracker exists for this user: even after a browser has
    // connected, no model-catalog probe reaches the server.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(
      f.mock.control.requests().filter((request) => request.path.startsWith("/api/model")),
    ).toEqual([]);
    const later = dataFrames(stream.text()).filter((frame) => frame.type === "opencode.status");
    expect(later.every((frame) => frame.state === "unavailable")).toBe(true);
    stream.close();
  });
});
