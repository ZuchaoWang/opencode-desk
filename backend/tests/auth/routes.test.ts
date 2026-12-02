import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AppConfig,
  appConfigSchema,
  loginResponseSchema,
  meResponseSchema,
} from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import { HTML_CSP } from "../../src/common/http.js";

let app: FastifyInstance;
let homeRoot: string;
let aliceToken: string;
const config = {} as AppConfig;

beforeAll(async () => {
  homeRoot = await mkdtemp(join(tmpdir(), "desk-auth-routes-"));
  const passwordHash = await hashPassword("correct horse");
  Object.assign(
    config,
    appConfigSchema.parse({
      homeRoot,
      users: [
        {
          username: "alice",
          id: "01",
          passwordHash,
          uid: 1001,
          gid: 2001,
          opencodeUrl: "http://127.0.0.1:4096",
        },
        {
          username: "bob",
          id: "02",
          passwordHash,
          uid: 1002,
          gid: 2002,
          opencodeUrl: "http://127.0.0.1:4097",
        },
      ],
    }),
  );
  app = await buildApp({ config, tokenSecret: randomSecret(), passwords: {} });
  // alice's session exists before any test so each `it` passes on its own.
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "alice", password: "correct horse" },
  });
  aliceToken = loginResponseSchema.parse(login.json()).token;
});

afterAll(async () => {
  await app?.close();
  await rm(homeRoot, { recursive: true, force: true });
});

const secureHeaders = (headers: Record<string, unknown>): void => {
  expect(headers["content-security-policy"]).toBe(HTML_CSP);
  expect(headers["x-content-type-options"]).toBe("nosniff");
};

describe("auth routes", () => {
  it("answers GET /api/health without a token", async () => {
    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    secureHeaders(response.headers);
  });

  it("rejects GET /api/me without a token", async () => {
    const response = await app.inject({ method: "GET", url: "/api/me" });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "unauthorized" });
    secureHeaders(response.headers);
  });

  it("logs alice in and returns the user id", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "correct horse" },
    });
    expect(response.statusCode).toBe(200);
    const body = loginResponseSchema.parse(response.json());
    expect(body.user.id).toBe("01");
    expect(body.user.username).toBe("alice");
    secureHeaders(response.headers);
  });

  it("reports the current user, with OpenCode unavailable in this task", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(response.statusCode).toBe(200);
    const body = meResponseSchema.parse(response.json());
    expect(body.user).toEqual({ id: "01", username: "alice" });
    expect(body.opencode.state).toBe("unavailable");
    secureHeaders(response.headers);
  });

  it("rejects a wrong password with 401, then rate limits", async () => {
    const login = (): Promise<unknown> =>
      app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "bob", password: "wrong" },
      });
    const first = (await login()) as { statusCode: number };
    expect(first.statusCode).toBe(401);
    for (let attempt = 0; attempt < 9; attempt += 1) {
      const response = (await login()) as { statusCode: number };
      expect(response.statusCode).toBe(401);
    }
    // The 11th attempt inside the 60-second window is rate limited.
    const limited = (await login()) as {
      statusCode: number;
      json: () => { error: string };
    };
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: "too_many_requests" });
    secureHeaders(limited.headers);
  });

  it("lets the user in again once the failure window has passed", async () => {
    const wrongLogin = (): Promise<unknown> =>
      app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "bob", password: "wrong" },
      });
    // Ten fresh failures (plus any carried over from the previous test) put
    // bob over the limit again; the next attempt is 429 either way.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await wrongLogin();
    }
    const blocked = (await wrongLogin()) as { statusCode: number };
    expect(blocked.statusCode).toBe(429);

    // Advance past the 60-second window: the block lifts. Only `Date` is
    // faked — faking timers wholesale would stall inject's internals.
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(now + 61_000);
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "bob", password: "correct horse" },
      });
      expect(response.statusCode).toBe(200);
      expect(loginResponseSchema.parse(response.json()).user.id).toBe("02");
    } finally {
      vi.useRealTimers();
    }
  });
});
