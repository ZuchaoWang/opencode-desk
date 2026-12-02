import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppConfig, appConfigSchema, loginResponseSchema } from "@desk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import type { ConversationService } from "../../src/conversations/service.js";
import { OpenCodeError } from "../../src/opencode/errors.js";

// The catch-all error handler may log an unhandled error's name, its status,
// and the problem code Desk answers with, and nothing of its message: an
// OpenCodeError's message embeds the native error body verbatim, and that
// body can carry an account URL or a request id. The rule the browser side
// follows (common/redact.ts) holds for the container log too.

const SECRET_FRAGMENT = "https://provider.example/accounts/acct_7 quota exceeded req_42";

const homes: string[] = [];

afterEach(async () => {
  for (const home of homes.splice(0)) {
    await rm(home, { recursive: true, force: true });
  }
});

describe("the catch-all error handler", () => {
  it("logs an unhandled error's name, status, and code, and none of its message", async () => {
    const homeRoot = await mkdtemp(join(tmpdir(), "desk-error-handler-"));
    homes.push(homeRoot);
    const config: AppConfig = appConfigSchema.parse({
      homeRoot,
      users: [
        {
          username: "alice",
          id: "01",
          passwordHash: await hashPassword("correct horse"),
          uid: 1001,
          gid: 2001,
          opencodeUrl: "http://127.0.0.1:4096",
        },
      ],
    });
    // A conversation read that fails the way an unmapped native fault does:
    // the OpenCodeError carries the provider's own body as its message.
    const lines: string[] = [];
    const conversations = {
      get: () => {
        throw new OpenCodeError("http", {
          status: 418,
          message: `provider exploded: ${SECRET_FRAGMENT}`,
        });
      },
      readiness: () => "unavailable",
      trackerFor: () => null,
      clientFor: () => null,
    } as unknown as ConversationService;
    const app = await buildApp({
      config,
      tokenSecret: randomSecret(),
      passwords: {},
      conversations,
      logStream: { write: (line: string) => lines.push(line) },
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "alice", password: "correct horse" },
    });
    const { token } = loginResponseSchema.parse(login.json());

    const response = await app.inject({
      method: "GET",
      url: "/api/projects/p/conversations/chat-1",
      headers: { authorization: `Bearer ${token}` },
    });
    await app.close();

    // The answer is unchanged: a generic 500 with no internals.
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ error: "internal" });

    const record = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((candidate) => candidate.msg === "unhandled request error");
    expect(record).toBeDefined();
    expect(record).toMatchObject({ name: "OpenCodeError", status: 418, code: "internal" });
    const logged = JSON.stringify(record);
    expect(logged).not.toContain("provider exploded");
    expect(logged).not.toContain("acct_7");
    expect(logged).not.toContain("req_42");
    expect(record).not.toHaveProperty("err");
  });
});
