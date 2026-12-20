// Integration tests for GET /api/projects/:projectId/automations. Every test
// runs against its own mock OpenCode server and its own app instance, so the
// conversation list cache never leaks between tests. Successful responses are
// parsed with the contract schema, the way the browser reads them.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AppConfig,
  appConfigSchema,
  automationsResponseSchema,
  loginResponseSchema,
  type UserConfig,
} from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import { type UserContext, userContext } from "../../src/common/config.js";
import { createConversationService } from "../../src/conversations/service.js";
import { type MockOpenCode, startMockOpenCode } from "../../src/mock/index.js";
import { createProjectService } from "../../src/projects/service.js";

const passwordHash = await hashPassword("correct horse");

const openedHomes: string[] = [];
const openedMocks: MockOpenCode[] = [];
const openedApps: FastifyInstance[] = [];

afterEach(async () => {
  for (const app of openedApps.splice(0)) await app.close();
  for (const mock of openedMocks.splice(0)) await mock.close();
  for (const home of openedHomes.splice(0)) {
    await rm(home, { recursive: true, force: true });
  }
});

type Fixture = {
  mock: MockOpenCode;
  app: FastifyInstance;
  aliceToken: string;
  bobToken: string;
  aliceCtx: UserContext;
  bobCtx: UserContext;
};

async function setup(options: { logLines?: string[] } = {}): Promise<Fixture> {
  const mock = await startMockOpenCode();
  openedMocks.push(mock);
  const homeRoot = await mkdtemp(join(tmpdir(), "desk-automations-"));
  openedHomes.push(homeRoot);
  const users = [
    { username: "alice", id: "01", passwordHash, uid: 1001, gid: 2001, opencodeUrl: mock.url },
    { username: "bob", id: "02", passwordHash, uid: 1002, gid: 2002, opencodeUrl: mock.url },
  ];
  const config: AppConfig = appConfigSchema.parse({ homeRoot, users });
  const projects = createProjectService();
  const conversations = createConversationService({
    projects,
    passwords: { "01": mock.password, "02": mock.password },
  });
  const app = await buildApp({
    config,
    tokenSecret: randomSecret(),
    passwords: { "01": mock.password, "02": mock.password },
    conversations,
    ...(options.logLines !== undefined
      ? { logStream: { write: (line: string) => options.logLines?.push(line) } }
      : {}),
  });
  openedApps.push(app);
  const aliceToken = await login(app, "alice");
  const bobToken = await login(app, "bob");
  const aliceCtx = userContext(config, requireUser(config, "01"));
  const bobCtx = userContext(config, requireUser(config, "02"));
  await projects.list(aliceCtx); // creates the permanent default project
  await projects.create(aliceCtx, "Lab");
  await projects.list(bobCtx);
  return { mock, app, aliceToken, bobToken, aliceCtx, bobCtx };
}

function requireUser(config: AppConfig, id: string): UserConfig {
  const user = config.users.find((candidate) => candidate.id === id);
  if (user === undefined) throw new Error(`missing user ${id}`);
  return user;
}

async function login(app: FastifyInstance, username: string): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password: "correct horse" },
  });
  expect(response.statusCode).toBe(200);
  return loginResponseSchema.parse(response.json()).token;
}

function list(f: Fixture, token: string, projectId: string) {
  return f.app.inject({
    method: "GET",
    url: `/api/projects/${encodeURIComponent(projectId)}/automations`,
    headers: { authorization: `Bearer ${token}` },
  });
}

type NativeRecord = Record<string, unknown>;

const promptMarker = "SECRET_PROMPT_VALUE_DO_NOT_SHOW";
const commandMarker = "SECRET_COMMAND_VALUE_DO_NOT_SHOW";
const codeMarker = "SECRET_CODE_VALUE_DO_NOT_SHOW";
const outputMarker = "SECRET_OUTPUT_VALUE_DO_NOT_SHOW";
const stateMarker = "SECRET_STATE_VALUE_DO_NOT_SHOW";

function nativeAutomation(overrides: NativeRecord = {}): NativeRecord {
  return {
    id: "aut_00000001",
    name: "Morning review",
    projectID: "prj_secret_project_id",
    directory: "/secret/native/directory",
    trigger: { type: "every", every: "2 hours" },
    tz: "Europe/Berlin",
    action: { type: "prompt", prompt: promptMarker, to: { session: "ses_root00001" } },
    status: "active",
    nextDueAt: 1_900_000_000_000,
    runCount: 2,
    lastRunAt: 1_800_000_000_000,
    lastOutcome: "fired",
    lastOutput: outputMarker,
    state: { token: stateMarker },
    sessionID: "ses_root00001",
    expires: 2_000_000_000_000,
    time: { created: 1_700_000_000_000, updated: 1_710_000_000_000 },
    ...overrides,
  };
}

describe("automation routes", () => {
  it("lists every status, trigger kind, action kind and outcome, with null optional fields", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.setAutomations(dir, [
      nativeAutomation({
        id: "aut_00000001",
        name: "At prompt fired",
        status: "active",
        trigger: { type: "at", at: "2026-12-21T09:00" },
        action: { type: "prompt", prompt: promptMarker, to: { session: "ses_root00001" } },
        lastOutcome: "fired",
        sessionID: null,
      }),
      nativeAutomation({
        id: "aut_00000002",
        name: "Every shell late",
        status: "paused",
        trigger: { type: "every", every: "90 seconds" },
        action: { type: "shell", command: commandMarker },
        lastOutcome: "late",
      }),
      nativeAutomation({
        id: "aut_00000003",
        name: "Cron code skipped",
        status: "done",
        trigger: { type: "cron", cron: "0 9 * * 1-5" },
        action: { type: "code", code: codeMarker, args: { secret: stateMarker } },
        lastOutcome: "skipped",
      }),
      nativeAutomation({
        id: "aut_00000004",
        name: "Event shell disabled",
        status: "active",
        trigger: { type: "event", server: "calendar", event: "meeting.started", args: {} },
        action: { type: "shell", command: commandMarker },
        lastOutcome: "disabled",
        nextDueAt: 1_800_000_000_000,
      }),
      nativeAutomation({
        id: "aut_00000005",
        name: "Every prompt failed",
        status: "paused",
        trigger: { type: "every", every: "1 hour" },
        action: { type: "prompt", prompt: promptMarker, to: { subagent: "researcher" } },
        lastOutcome: "failed",
        nextDueAt: null,
        lastRunAt: null,
        expires: null,
        sessionID: null,
      }),
      nativeAutomation({
        id: "aut_00000006",
        name: "At code expired",
        status: "done",
        trigger: { type: "at", at: "in 10 minutes" },
        action: { type: "code", code: codeMarker },
        lastOutcome: "expired",
      }),
      // Every optional field absent: the mapped record carries nulls.
      {
        id: "aut_00000007",
        name: "Bare record",
        status: "done",
        trigger: { type: "cron", cron: "0 0 * * *" },
        tz: "UTC",
        action: { type: "shell", command: commandMarker },
        runCount: 0,
        time: { created: 10, updated: 20 },
      },
    ]);

    const response = await list(f, f.aliceToken, "Lab");
    expect(response.statusCode).toBe(200);
    const body = automationsResponseSchema.parse(response.json());
    expect(body.supported).toBe(true);
    expect(new Set(body.automations.map((a) => a.status))).toEqual(
      new Set(["active", "paused", "done"]),
    );
    expect(new Set(body.automations.map((a) => a.trigger.type))).toEqual(
      new Set(["at", "every", "cron", "event"]),
    );
    expect(new Set(body.automations.map((a) => a.action))).toEqual(
      new Set(["prompt", "code", "shell"]),
    );
    expect(new Set(body.automations.map((a) => a.lastOutcome))).toEqual(
      new Set(["fired", "late", "skipped", "disabled", "failed", "expired", null]),
    );
    const byName = new Map(body.automations.map((a) => [a.name, a]));
    expect(byName.get("At prompt fired")).toEqual({
      id: "aut_00000001",
      name: "At prompt fired",
      status: "active",
      trigger: { type: "at", at: "2026-12-21T09:00" },
      timeZone: "Europe/Berlin",
      action: "prompt",
      nextDueAt: 1_900_000_000_000,
      lastRunAt: 1_800_000_000_000,
      lastOutcome: "fired",
      runCount: 2,
      expiresAt: 2_000_000_000_000,
      conversation: null,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_710_000_000_000,
    });
    expect(byName.get("Event shell disabled")?.trigger).toEqual({
      type: "event",
      server: "calendar",
      event: "meeting.started",
    });
    expect(byName.get("Every prompt failed")).toMatchObject({
      nextDueAt: null,
      lastRunAt: null,
      expiresAt: null,
      conversation: null,
    });
    expect(byName.get("Bare record")).toMatchObject({
      nextDueAt: null,
      lastRunAt: null,
      lastOutcome: null,
      expiresAt: null,
      conversation: null,
      createdAt: 10,
      updatedAt: 20,
    });
  });

  it("drops prompt, command, code, lastOutput, state, directory and projectID", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.setAutomations(dir, [
      nativeAutomation({
        id: "aut_00000001",
        name: "A prompt job",
        action: { type: "prompt", prompt: promptMarker, to: { session: "ses_root00001" } },
      }),
      nativeAutomation({
        id: "aut_00000002",
        name: "B shell job",
        action: { type: "shell", command: commandMarker },
      }),
      nativeAutomation({
        id: "aut_00000003",
        name: "C code job",
        action: { type: "code", code: codeMarker, args: { hidden: stateMarker } },
      }),
    ]);

    const response = await list(f, f.aliceToken, "Lab");
    expect(response.statusCode).toBe(200);
    const parsed = automationsResponseSchema.parse(response.json());
    expect(parsed.automations.map((a) => a.action)).toEqual(["prompt", "shell", "code"]);

    const raw = response.body;
    for (const secret of [promptMarker, commandMarker, codeMarker, outputMarker, stateMarker]) {
      expect(raw).not.toContain(secret);
    }
    // Native-only fields never appear as JSON keys. `prompt` and `code` are
    // action kinds in the contract, so only their native payload keys are
    // checked here.
    for (const key of [
      '"prompt":',
      '"command":',
      '"code":',
      '"lastOutput":',
      '"state":',
      '"directory":',
      '"projectID":',
      '"sessionID":',
      '"tz":',
      '"args":',
    ]) {
      expect(raw).not.toContain(key);
    }
  });

  it("links the creating conversation only when it is a root conversation of the project", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    const defaultDir = f.aliceCtx.projectDir("default");
    f.mock.control.seed({ id: "ses_root00001", directory: dir, title: "Root chat" });
    f.mock.control.seed({
      id: "ses_child001",
      directory: dir,
      title: "Child run",
      parentID: "ses_root00001",
    });
    f.mock.control.seed({ id: "ses_other001", directory: defaultDir, title: "Other project" });
    f.mock.control.setAutomations(dir, [
      nativeAutomation({ id: "aut_00000001", name: "Root", sessionID: "ses_root00001" }),
      nativeAutomation({ id: "aut_00000002", name: "Child", sessionID: "ses_child001" }),
      nativeAutomation({ id: "aut_00000003", name: "Other", sessionID: "ses_other001" }),
      nativeAutomation({ id: "aut_00000004", name: "Missing", sessionID: "ses_missing01" }),
      nativeAutomation({ id: "aut_00000005", name: "None", sessionID: undefined }),
    ]);

    const response = await list(f, f.aliceToken, "Lab");
    expect(response.statusCode).toBe(200);
    const body = automationsResponseSchema.parse(response.json());
    const byName = new Map(body.automations.map((a) => [a.name, a]));
    expect(byName.get("Root")?.conversation).toEqual({ id: "ses_root00001", title: "Root chat" });
    expect(byName.get("Child")?.conversation).toBeNull();
    expect(byName.get("Other")?.conversation).toBeNull();
    expect(byName.get("Missing")?.conversation).toBeNull();
    expect(byName.get("None")?.conversation).toBeNull();
  });

  it("lists only automations stored for the requested project directory", async () => {
    const f = await setup();
    const labDir = f.aliceCtx.projectDir("Lab");
    const defaultDir = f.aliceCtx.projectDir("default");
    const bobDefaultDir = f.bobCtx.projectDir("default");
    f.mock.control.setAutomations(labDir, [
      nativeAutomation({ id: "aut_00000001", name: "Lab only" }),
    ]);
    f.mock.control.setAutomations(defaultDir, [
      nativeAutomation({ id: "aut_00000002", name: "Alice default" }),
    ]);
    f.mock.control.setAutomations(bobDefaultDir, [
      nativeAutomation({ id: "aut_00000003", name: "Bob default" }),
    ]);

    const lab = automationsResponseSchema.parse((await list(f, f.aliceToken, "Lab")).json());
    expect(lab.automations.map((a) => a.name)).toEqual(["Lab only"]);
    const aliceDefault = automationsResponseSchema.parse(
      (await list(f, f.aliceToken, "default")).json(),
    );
    expect(aliceDefault.automations.map((a) => a.name)).toEqual(["Alice default"]);
    const bobDefault = automationsResponseSchema.parse(
      (await list(f, f.bobToken, "default")).json(),
    );
    expect(bobDefault.automations.map((a) => a.name)).toEqual(["Bob default"]);

    const automationRequest = f.mock.control
      .requests()
      .find((request) => request.path.startsWith("/api/experimental/automation?"));
    expect(automationRequest?.path).toContain(`directory=${encodeURIComponent(labDir)}`);
    expect(
      f.mock.control
        .requests()
        .some(
          (request) =>
            request.path.startsWith("/api/config") || request.path.startsWith("/api/mcp"),
        ),
    ).toBe(false);
  });

  it("sorts active by next due time (undated last), then paused, then done, ties by name and id", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.setAutomations(dir, [
      nativeAutomation({ id: "aut_0000000a", name: "Done", status: "done", nextDueAt: 1_000 }),
      nativeAutomation({ id: "aut_0000000b", name: "Paused B", status: "paused", nextDueAt: 500 }),
      nativeAutomation({
        id: "aut_0000000c",
        name: "Active undated",
        status: "active",
        nextDueAt: null,
      }),
      nativeAutomation({
        id: "aut_0000000d",
        name: "Active later",
        status: "active",
        nextDueAt: 2_000,
      }),
      nativeAutomation({ id: "aut_0000000f", name: "Zeta", status: "active", nextDueAt: 1_000 }),
      nativeAutomation({ id: "aut_0000000e", name: "Alpha", status: "active", nextDueAt: 1_000 }),
      nativeAutomation({ id: "aut_0000000g", name: "Alpha", status: "active", nextDueAt: 1_000 }),
      nativeAutomation({ id: "aut_00000009", name: "Paused A", status: "paused", nextDueAt: 100 }),
    ]);

    const body = automationsResponseSchema.parse((await list(f, f.aliceToken, "Lab")).json());
    expect(body.automations.map((a) => `${a.name}:${a.id}`)).toEqual([
      "Alpha:aut_0000000e",
      "Alpha:aut_0000000g",
      "Zeta:aut_0000000f",
      "Active later:aut_0000000d",
      "Active undated:aut_0000000c",
      "Paused A:aut_00000009",
      "Paused B:aut_0000000b",
      "Done:aut_0000000a",
    ]);
  });

  it("reads an unknown project location as an empty supported list", async () => {
    const f = await setup();
    f.mock.control.failNext(
      { method: "GET", pathPart: "/api/experimental/automation" },
      { status: 404, tag: "LocationNotFoundError" },
    );
    const response = await list(f, f.aliceToken, "Lab");
    expect(response.statusCode).toBe(200);
    expect(automationsResponseSchema.parse(response.json())).toEqual({
      automations: [],
      supported: true,
    });
    expect(
      f.mock.control.requests().some((request) => request.path.startsWith("/api/session")),
    ).toBe(false);
  });

  it("answers supported false when the server has no automation list", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    for (const status of [404, 405, 501]) {
      f.mock.control.failNext(
        { method: "GET", pathPart: "/api/experimental/automation" },
        { status },
      );
      const response = await list(f, f.aliceToken, "Lab");
      expect(response.statusCode).toBe(200);
      expect(automationsResponseSchema.parse(response.json())).toEqual({
        automations: [],
        supported: false,
      });
    }
    f.mock.control.setAutomationsSupported(false);
    f.mock.control.setAutomations(dir, [nativeAutomation()]);
    const off = await list(f, f.aliceToken, "Lab");
    expect(off.statusCode).toBe(200);
    expect(off.json()).toEqual({ automations: [], supported: false });
  });

  it("answers 503 opencode_unavailable when the native call fails", async () => {
    const f = await setup();
    for (const failure of [{ status: 500 }, { status: 401 }, { drop: true as const }]) {
      f.mock.control.failNext({ method: "GET", pathPart: "/api/experimental/automation" }, failure);
      const response = await list(f, f.aliceToken, "Lab");
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: "opencode_unavailable",
        message: "OpenCode cannot be reached right now",
      });
      expect(response.body).not.toContain("InjectedError");
    }
  });

  it("answers 404 for an unknown project and for another user's project", async () => {
    const f = await setup();
    const before = f.mock.control.requests().length;
    for (const [token, projectId] of [
      [f.aliceToken, "Nope"],
      [f.bobToken, "Lab"],
    ] as const) {
      const response = await list(f, token, projectId);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        error: "not_found",
        message: "this project does not exist",
      });
    }
    expect(f.mock.control.requests().length).toBe(before);
  });

  it("answers 500 internal and logs loudly when a native automation record is malformed", async () => {
    const logLines: string[] = [];
    const f = await setup({ logLines });
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.setAutomations(dir, [
      nativeAutomation({ id: "aut_00000001", name: "Valid" }),
      nativeAutomation({
        id: "aut_bad",
        name: "Broken",
        status: "unknown-status",
        action: { type: "prompt", prompt: promptMarker },
      }),
    ]);

    const response = await list(f, f.aliceToken, "Lab");
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: "internal",
      message: "an internal error occurred",
    });
    expect(response.body).not.toContain(promptMarker);
    const line = logLines.find((entry) => entry.includes("unhandled request error"));
    expect(line).toBeDefined();
    expect(line).not.toContain(promptMarker);
    expect(line).not.toContain("Broken");
  });
});
