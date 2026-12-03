// The acceptance mirror. A provider failure whose text carries synthetic
// credentials is scripted through the mock, and every response and live frame
// the browser can receive for that conversation is captured and searched. No
// synthetic value may appear anywhere; the only failure text the browser sees
// is the contract's closed vocabulary of reasons.
//
// The stream needs a real listener (Fastify's inject buffers until the
// response ends), so the app listens on a loopback port for this test.
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AppConfig,
  appConfigSchema,
  conversationSchema,
  conversationsResponseSchema,
  deskEventSchema,
  loginResponseSchema,
  projectResponseSchema,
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

// Synthetic values only. They are shaped like the things a provider error body
// carries, and each is distinctive enough that a leak is unambiguous.
const SYNTHETIC = {
  bearer: "sk-ant-api03-A1b2C3d4E5f6G7h8I9j0",
  pair: "key=Z9y8X7w6V5u4T3s2R1q0",
  hex: "0123456789abcdef0123456789abcdef",
  urlKey: "https://provider.test/v1/chat?key=Q1w2E3r4T5y6U7i8",
  word: "zq-synthetic-credential-marker",
} as const;

const TURN_TEXT = `provider failure: rate limit reached (429 too many requests); Authorization: Bearer ${SYNTHETIC.bearer}; ${SYNTHETIC.pair}; ${SYNTHETIC.urlKey}; ${SYNTHETIC.word}`;
const ASSISTANT_TEXT = `provider failure: invalid api key ${SYNTHETIC.bearer} for ${SYNTHETIC.urlKey}`;
const BARE_TEXT = `provider failure: ${SYNTHETIC.hex} rejected`;

async function eventually(check: () => Promise<void> | void, timeoutMs = 5000): Promise<void> {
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

type Fixture = {
  app: FastifyInstance;
  mock: MockOpenCode;
  base: string;
  token: string;
  alice: UserContext;
};

async function setup(): Promise<Fixture> {
  const mock = await startMockOpenCode();
  openedMocks.push(mock);
  const homeRoot = await mkdtemp(join(tmpdir(), "desk-provider-text-"));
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
      },
    ],
  });
  const projects = createProjectService();
  const conversations = createConversationService({
    projects,
    passwords: { "01": mock.password },
  });
  const app = await buildApp({
    config,
    tokenSecret: randomSecret(),
    passwords: { "01": mock.password },
    conversations,
  });
  openedApps.push(app);
  const alice = userContext(config, config.users[0] as AppConfig["users"][number]);
  await projects.create(alice, "Lab");
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address() as AddressInfo;
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "alice", password: "correct horse" },
  });
  expect(login.statusCode).toBe(200);
  await eventually(() => expect(conversations.readiness(alice)).toBe("ready"));
  return {
    app,
    mock,
    base: `http://127.0.0.1:${address.port}`,
    token: loginResponseSchema.parse(login.json()).token,
    alice,
  };
}

type OpenedStream = {
  text: () => string;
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
  const body = response.body;
  const pump = (async () => {
    if (body === null) return;
    const decoder = new TextDecoder();
    try {
      for await (const chunk of body) text += decoder.decode(chunk, { stream: true });
    } catch {
      // Aborted by this test.
    }
  })();
  const stream: OpenedStream = {
    text: () => text,
    async waitFor(check, timeoutMs = 5000) {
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
        // A partially received frame at the tail.
      }
    }
  }
  return frames;
}

const auth = (token: string): { authorization: string } => ({ authorization: `Bearer ${token}` });

describe("provider error text never reaches the browser", () => {
  it("captures every response and frame for a scripted failure and finds no synthetic value", async () => {
    const f = await setup();
    const dir = f.alice.projectDir("Lab");
    const session = f.mock.control.seed({
      id: "ses_leak0001",
      directory: dir,
      title: "Leak check",
    });

    // Two assistant messages carry error text of their own: a recognizable
    // credential refusal and a bare hex string with no known prefix. A tool
    // row and a question form carry more native text that must not cross:
    // tool arguments, output and error, and hidden or external form fields.
    session.addMessage({
      id: "msg_leak0001",
      type: "assistant",
      time: { created: 1_000, completed: 1_100 },
      content: [
        { type: "text", text: "Trying." },
        {
          type: "tool",
          id: "toolu_leak01",
          name: "bash",
          executed: true,
          state: {
            status: "error",
            input: { command: SYNTHETIC.word },
            error: { type: "mock_error", message: SYNTHETIC.hex },
            content: [{ type: "text", text: `failed with ${SYNTHETIC.bearer}` }],
          },
          time: { created: 1_050, completed: 1_080 },
        },
      ],
      finish: "error",
      error: { type: "provider_error", message: ASSISTANT_TEXT },
    });
    session.addMessage({
      id: "msg_leak0002",
      type: "assistant",
      time: { created: 1_200, completed: 1_300 },
      content: [],
      finish: "error",
      error: { type: "provider_error", message: BARE_TEXT },
    });
    session.addForm({
      id: "frm_leak0001",
      sessionID: "ses_leak0001",
      title: "Pick one",
      fields: [
        { key: "mode", type: "string", title: "Mode" },
        { key: "secret", type: "string", hidden: true, title: SYNTHETIC.bearer },
        {
          key: "link",
          type: "external",
          url: `https://provider.test/v1?key=${SYNTHETIC.pair}`,
          title: "External",
        },
      ],
    });

    const stream = await openEvents(f.base, f.token);
    await stream.waitFor((text) => dataFrames(text).length > 0, 5000);

    // The turn itself fails with a text that carries every shape at once.
    session.script([{ type: "end", outcome: "failed", error: TURN_TEXT }]);
    const send = await f.app.inject({
      method: "POST",
      url: "/api/projects/Lab/conversations/ses_leak0001/messages",
      headers: auth(f.token),
      payload: { text: "Please try.", clientMessageId: "msg_leak0003" },
    });
    expect(send.statusCode).toBe(202);
    await eventually(() => expect(session.outcome).toBe("failed"));
    await stream.waitFor(
      (text) => text.includes('"outcome":"failed"') && text.includes("conversation.updated"),
      5000,
    );

    // A provider failure during a later send maps to Desk's own sentence.
    f.mock.control.failNext({ method: "POST", pathPart: "/prompt" }, { status: 500 });
    const sendFailure = await f.app.inject({
      method: "POST",
      url: "/api/projects/Lab/conversations/ses_leak0001/messages",
      headers: auth(f.token),
      payload: { text: "Again.", clientMessageId: "msg_leak0004" },
    });
    expect(sendFailure.statusCode).toBe(502);

    // Every response the browser can read for this conversation.
    const conversation = await f.app.inject({
      method: "GET",
      url: "/api/projects/Lab/conversations/ses_leak0001",
      headers: auth(f.token),
    });
    expect(conversation.statusCode).toBe(200);
    const list = await f.app.inject({
      method: "GET",
      url: "/api/projects/Lab/conversations",
      headers: auth(f.token),
    });
    expect(list.statusCode).toBe(200);
    const project = await f.app.inject({
      method: "GET",
      url: "/api/projects/Lab",
      headers: auth(f.token),
    });
    expect(project.statusCode).toBe(200);
    const missing = await f.app.inject({
      method: "GET",
      url: "/api/projects/Lab/conversations/ses_missing9",
      headers: auth(f.token),
    });
    expect(missing.statusCode).toBe(404);
    const frames = dataFrames(stream.text());
    expect(frames.length).toBeGreaterThan(0);
    // Parsing a frame and getting the same object back proves the frame has
    // no field the contract does not define: no native extra can ride along.
    for (const frame of frames) expect(deskEventSchema.parse(frame)).toEqual(frame);

    // No synthetic value in any of them, nor in the stream as a whole.
    const captures: Array<[string, string]> = [
      ["conversation", conversation.body],
      ["list", list.body],
      ["project", project.body],
      ["send failure", sendFailure.body],
      ["not found", missing.body],
      ["event stream", stream.text()],
      ...frames.map((frame): [string, string] => [
        `${String(frame.type)} frame`,
        JSON.stringify(frame),
      ]),
    ];
    const found: string[] = [];
    for (const [where, text] of captures) {
      for (const name of Object.keys(SYNTHETIC)) {
        if (text.includes(SYNTHETIC[name as keyof typeof SYNTHETIC])) {
          found.push(`${where} carries ${name}`);
        }
      }
    }
    expect(found).toEqual([]);

    // The browser sees the predicted reason, never the provider's text.
    const raw = JSON.parse(conversation.body) as unknown;
    const body = conversationSchema.parse(raw);
    // No extra field beyond the contract, in the conversation or the list.
    expect(body).toEqual(raw);
    expect(conversationsResponseSchema.parse(JSON.parse(list.body))).toEqual(JSON.parse(list.body));
    expect(projectResponseSchema.parse(JSON.parse(project.body))).toEqual(JSON.parse(project.body));
    // The question form keeps only its visible field: the hidden and
    // external fields, with their native text, are dropped.
    expect(body.forms).toEqual([
      {
        id: "frm_leak0001",
        title: "Pick one",
        fields: [
          {
            key: "mode",
            type: "string",
            title: "Mode",
            description: null,
            required: false,
            options: null,
            placeholder: null,
            default: null,
            minimum: null,
            maximum: null,
          },
        ],
      },
    ]);
    const assistantErrors = body.messages.flatMap((message) =>
      message.role === "assistant" ? [message.error] : [],
    );
    expect(assistantErrors).toEqual(["credential_rejected", "other", null]);
    // The tool row keeps name, status and times; its error text and output
    // never crossed (the leak check above would have found them).
    const toolPart = body.messages
      .flatMap((message) => (message.role === "assistant" ? message.parts : []))
      .find((part) => part.type === "tool");
    expect(toolPart).toEqual({
      type: "tool",
      id: "toolu_leak01",
      name: "bash",
      status: "error",
      startedAt: 1_050,
      completedAt: 1_080,
    });
    const notice = body.messages.find((message) => message.role === "notice");
    expect(notice).toMatchObject({ outcome: "failed", error: "rate_limited" });
    expect(JSON.parse(sendFailure.body)).toMatchObject({
      error: "uncertain",
      message: "OpenCode did not confirm the message",
    });
  });
});
