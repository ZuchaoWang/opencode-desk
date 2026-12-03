import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type AppConfig, appConfigSchema, loginResponseSchema } from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import { HTML_CSP } from "../../src/common/http.js";

// buildApp's static serving: the frontend build directory is served, non-API
// HTML navigations get the SPA shell, and everything else stays a JSON 404.
// The frontend task builds on this behavior, so it is pinned here even though
// no frontend build output exists yet.

let app: FastifyInstance;
let staticDir: string;
let homeRoot: string;
let aliceToken: string;
const config = {} as AppConfig;

beforeAll(async () => {
  staticDir = await mkdtemp(join(tmpdir(), "desk-static-"));
  await mkdir(join(staticDir, "assets"), { recursive: true });
  await writeFile(
    join(staticDir, "index.html"),
    "<!doctype html><html><body>desk shell</body></html>",
  );
  await writeFile(join(staticDir, "assets", "app.js"), "console.log('desk');");
  homeRoot = await mkdtemp(join(tmpdir(), "desk-static-homes-"));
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
      ],
    }),
  );
  app = await buildApp({
    config,
    tokenSecret: randomSecret(),
    passwords: {},
    staticDir,
  });
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "alice", password: "correct horse" },
  });
  aliceToken = loginResponseSchema.parse(login.json()).token;
});

afterAll(async () => {
  await app?.close();
  await rm(staticDir, { recursive: true, force: true });
  await rm(homeRoot, { recursive: true, force: true });
});

describe("static serving", () => {
  it("serves build assets directly", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/assets/app.js",
      headers: { accept: "text/html" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("console.log('desk');");
    expect(response.headers["content-security-policy"]).toBe(HTML_CSP);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("answers HTML navigations with the SPA shell", async () => {
    for (const url of ["/", "/projects"]) {
      const response = await app.inject({ method: "GET", url, headers: { accept: "text/html" } });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("desk shell");
      expect(response.headers["content-type"]).toContain("text/html");
      expect(response.headers["content-security-policy"]).toBe(HTML_CSP);
    }
  });

  it("keeps non-API, non-HTML requests a JSON 404, carrying the headers", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/missing.png",
      headers: { accept: "image/png" },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: "not_found" });
    expect(response.headers["content-security-policy"]).toBe(HTML_CSP);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("answers a workspace entry that is not a directory with no projects, carrying the headers", async () => {
    // The workspace entry belongs to the account, so it can hold anything. A
    // regular file there is not a workspace: the listing answers Desk's words
    // — no projects — never a raw file-system error. (A truly unexpected
    // failure still answers a generic 500; error-handler.test.ts covers it.)
    const workspace = join(homeRoot, "user-01", "workspace");
    await mkdir(dirname(workspace), { recursive: true });
    await rm(workspace, { recursive: true, force: true });
    await writeFile(workspace, "not a directory");
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/projects",
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ projects: [] });
      expect(response.headers["content-security-policy"]).toBe(HTML_CSP);
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
    } finally {
      await rm(workspace, { force: true });
    }
  });

  it("guards unknown API routes before existence leaks (401, not 404)", async () => {
    // The auth hook runs ahead of the not-found handler, so an unknown /api
    // path asks for a token instead of revealing what exists behind auth.
    const response = await app.inject({
      method: "GET",
      url: "/api/unknown",
      headers: { accept: "text/html" },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "unauthorized" });
    expect(response.headers["content-security-policy"]).toBe(HTML_CSP);
  });
});
