import { Buffer } from "node:buffer";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MAX_MESSAGE_PAGES, OpenCodeClient } from "../../src/opencode/client.js";

interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string | undefined;
}

const session = {
  id: "ses_abcdefgh",
  title: "Research plan",
  time: { created: 1000, updated: 2000 },
  location: { directory: "/home/user-01/workspace/default" },
};

const form = {
  id: "form_1",
  sessionID: "ses_abcdefgh",
  title: "A question",
  fields: [{ key: "choice", type: "string", title: "Pick one" }],
};

let server: Server;
let baseUrl: string;
let requests: RecordedRequest[] = [];
let respond: (req: RecordedRequest, res: import("node:http").ServerResponse) => void;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
    });
    req.on("end", () => {
      const recorded: RecordedRequest = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: raw === "" ? undefined : raw,
      };
      requests.push(recorded);
      respond(recorded, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

const client = (): OpenCodeClient => new OpenCodeClient({ baseUrl, password: "secret-pw" });

const json = (res: import("node:http").ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

// --- message paging -------------------------------------------------------------

// A stored user message, the way the native list carries one.
const storedMessage = (n: number): unknown => ({
  id: `msg_${String(n).padStart(8, "0")}`,
  type: "user",
  time: { created: n },
  text: `stored ${n}`,
});

const storedRange = (from: number, to: number): unknown[] =>
  Array.from({ length: to - from + 1 }, (_, index) => storedMessage(from + index));

type StubPage = { data?: unknown[]; next?: string | null; status?: number };

// A responder that answers one canned page per request in order; the last
// entry repeats, so a conversation that never ends can outlast the page cap.
function pageResponder(pages: StubPage[]): void {
  let at = 0;
  respond = (_req, res) => {
    const page = pages[Math.min(at, pages.length - 1)];
    at += 1;
    if (page === undefined) throw new Error("no canned page");
    if (page.status !== undefined) {
      return json(res, page.status, { _tag: "InjectedError", message: "page failed" });
    }
    json(res, 200, { data: page.data ?? [], cursor: { previous: null, next: page.next ?? null } });
  };
}

const queryOf = (recorded: RecordedRequest): URLSearchParams =>
  new URLSearchParams(recorded.url.split("?")[1] ?? "");

beforeEach(() => {
  requests = [];
  respond = (_req, res) => json(res, 404, { _tag: "NotFoundError", message: "unmatched" });
});

describe("OpenCodeClient", () => {
  it("sends basic auth with the expected paths and queries for reads", async () => {
    respond = (_req, res) => {
      // One responder entry per recorded request, in order.
      const expected = [
        ["/api/info", { version: "2.4.3" }],
        ["/api/model", { data: [{ id: "m1" }, { id: "m2" }] }],
        [
          "/api/session?directory=%2Fhome%2Fuser-01%2Fworkspace%2Fdefault&parentID=null&archived=false",
          { data: [session], cursor: { previous: null, next: null } },
        ],
        [
          "/api/session?directory=%2Fhome%2Fuser-01%2Fworkspace%2Fdefault&parentID=null&archived=false&search=plan&limit=20&order=asc&cursor=c1",
          { data: [session], cursor: { previous: null, next: "c2" } },
        ],
        [
          "/api/session?parentID=ses_abcdefgh",
          { data: [session], cursor: { previous: null, next: null } },
        ],
        ["/api/session/ses_abcdefgh", { data: session }],
        [
          "/api/session/ses_abcdefgh/message?order=asc&limit=200",
          { data: [], cursor: { previous: null, next: null } },
        ],
        [
          "/api/session/ses_abcdefgh/message/msg_abcdefgh",
          { data: { id: "msg_abcdefgh", type: "user" } },
        ],
        ["/api/session/ses_abcdefgh/form", { data: [form] }],
        ["/api/session/ses_abcdefgh/inbox", { data: [] }],
        ["/api/session/active", { data: { ses_abcdefgh: { type: "running" } } }],
        [
          "/api/session/ses_abcdefgh/diff",
          { data: [{ file: "a.txt", status: "modified", additions: 1, deletions: 0 }] },
        ],
      ] as Array<[string, unknown]>;
      const at = requests.length - 1;
      const entry = expected[at];
      json(res, entry ? 200 : 500, entry ? entry[1] : { _tag: "NotFoundError" });
    };

    const c = client();
    expect((await c.getInfo()).version).toBe("2.4.3");
    expect(await c.listModels()).toBe(2);
    const page = await c.listSessions({ directory: "/home/user-01/workspace/default" });
    expect(page.data[0]?.id).toBe("ses_abcdefgh");
    const filtered = await c.listSessions({
      directory: "/home/user-01/workspace/default",
      search: "plan",
      limit: 20,
      order: "asc",
      cursor: "c1",
    });
    expect(filtered.cursor.next).toBe("c2");
    expect((await c.listChildren("ses_abcdefgh")).map((child) => child.id)).toEqual([
      "ses_abcdefgh",
    ]);
    expect((await c.getSession("ses_abcdefgh")).title).toBe("Research plan");
    expect(await c.listMessages("ses_abcdefgh", "asc")).toEqual([]);
    expect(await c.getMessage("ses_abcdefgh", "msg_abcdefgh")).toMatchObject({
      id: "msg_abcdefgh",
    });
    expect((await c.listForms("ses_abcdefgh"))[0]?.id).toBe("form_1");
    expect(await c.listInbox("ses_abcdefgh")).toEqual([]);
    expect(await c.listActive()).toEqual(new Set(["ses_abcdefgh"]));
    expect(await c.diff("ses_abcdefgh")).toHaveLength(1);

    const expectedUrls = [
      "/api/info",
      "/api/model",
      "/api/session?directory=%2Fhome%2Fuser-01%2Fworkspace%2Fdefault&parentID=null&archived=false",
      "/api/session?directory=%2Fhome%2Fuser-01%2Fworkspace%2Fdefault&parentID=null&archived=false&search=plan&limit=20&order=asc&cursor=c1",
      "/api/session?parentID=ses_abcdefgh",
      "/api/session/ses_abcdefgh",
      "/api/session/ses_abcdefgh/message?order=asc&limit=200",
      "/api/session/ses_abcdefgh/message/msg_abcdefgh",
      "/api/session/ses_abcdefgh/form",
      "/api/session/ses_abcdefgh/inbox",
      "/api/session/active",
      "/api/session/ses_abcdefgh/diff",
    ];
    expect(requests.map((request) => request.url)).toEqual(expectedUrls);
    const basicAuth = `Basic ${Buffer.from("opencode:secret-pw").toString("base64")}`;
    for (const request of requests) {
      expect(request.method).toBe("GET");
      expect(request.headers.authorization).toBe(basicAuth);
    }
  });

  it("sends the documented bodies for writes", async () => {
    respond = (req, res) => {
      const body = req.body === undefined ? {} : JSON.parse(req.body);
      if (req.url === "/api/session" && req.method === "POST") {
        return json(res, 200, { data: { ...session, id: body.id } });
      }
      if (req.url === "/api/session/ses_abcdefgh/prompt" && req.method === "POST") {
        return json(res, 200, {
          data: {
            id: "msg_abcdefgh",
            sessionID: "ses_abcdefgh",
            type: "user",
            time: { created: 1 },
            payload: { text: body.text },
          },
        });
      }
      if (req.url === "/api/session/ses_abcdefgh/interrupt" && req.method === "POST") {
        return json(res, 200, { interrupted: true });
      }
      if (req.url === "/api/session/ses_abcdefgh/form/form_1/reply" && req.method === "POST") {
        res.writeHead(204);
        return res.end();
      }
      json(res, 500, { _tag: "InvalidRequestError", message: "unexpected" });
    };

    const c = client();
    const created = await c.createSession({
      id: "ses_abcdefgh",
      directory: "/home/user-01/workspace/default",
    });
    expect(created.id).toBe("ses_abcdefgh");
    const prompted = await c.prompt("ses_abcdefgh", {
      id: "msg_abcdefgh",
      text: "Summarize",
      delivery: "steer",
    });
    expect(prompted.payload.text).toBe("Summarize");
    await expect(c.interrupt("ses_abcdefgh")).resolves.toBe(true);
    await expect(c.replyForm("ses_abcdefgh", "form_1", { choice: "a" })).resolves.toBeUndefined();

    expect(requests[0]).toMatchObject({ method: "POST", url: "/api/session" });
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      id: "ses_abcdefgh",
      location: { directory: "/home/user-01/workspace/default" },
    });
    expect(requests[1]).toMatchObject({ method: "POST", url: "/api/session/ses_abcdefgh/prompt" });
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
      id: "msg_abcdefgh",
      text: "Summarize",
      delivery: "steer",
    });
    expect(requests[2]).toMatchObject({
      method: "POST",
      url: "/api/session/ses_abcdefgh/interrupt",
    });
    expect(requests[3]).toMatchObject({
      method: "POST",
      url: "/api/session/ses_abcdefgh/form/form_1/reply",
    });
    expect(JSON.parse(requests[3]?.body ?? "{}")).toEqual({ answer: { choice: "a" } });
    const basicAuth = `Basic ${Buffer.from("opencode:secret-pw").toString("base64")}`;
    for (const request of requests) {
      expect(request.headers.authorization).toBe(basicAuth);
    }
  });

  it("readFile streams raw bytes with encoded path and location", async () => {
    const body = Buffer.from("secret value\n");
    respond = (req, res) => {
      if (req.url !== null && req.url.startsWith("/api/fs/read/")) {
        res.writeHead(200, {
          "content-length": String(body.length),
          "last-modified": new Date(1_700_000_000_000).toUTCString(),
          "content-type": "application/octet-stream",
        });
        res.end(body);
        return;
      }
      json(res, 500, { _tag: "InjectedError", message: "unexpected request" });
    };
    const opened = await client().readFile("/home/user-01/workspace/My Project", "secrets/a b.txt");
    const chunks: Buffer[] = [];
    for await (const chunk of opened.stream) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString("utf8")).toBe("secret value\n");
    expect(opened.size).toBe(body.length);
    expect(opened.mtime.getTime()).toBe(1_700_000_000_000);
    expect(requests[0]?.url).toBe(
      "/api/fs/read/secrets/a%20b.txt?location%5Bdirectory%5D=%2Fhome%2Fuser-01%2Fworkspace%2FMy+Project",
    );
  });

  it("readFile maps HTTP errors and missing lengths to OpenCodeError", async () => {
    respond = (_req, res) => json(res, 404, { _tag: "FileNotFoundError", message: "no such file" });
    await expect(client().readFile("/tmp/project", "missing.txt")).rejects.toMatchObject({
      name: "OpenCodeError",
      kind: "http",
      status: 404,
      tag: "FileNotFoundError",
    });

    respond = (_req, res) => {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end("bytes without a declared length");
    };
    await expect(client().readFile("/tmp/project", "file.txt")).rejects.toMatchObject({
      name: "OpenCodeError",
      kind: "http",
    });
  });

  it("throws OpenCodeError with the native status and tag", async () => {
    respond = (_req, res) =>
      json(res, 404, { _tag: "SessionNotFoundError", message: "no such session" });
    const error = await client()
      .getSession("ses_missing")
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: "OpenCodeError",
      kind: "http",
      status: 404,
      tag: "SessionNotFoundError",
    });
  });

  it("throws OpenCodeError when the event stream answers non-200", async () => {
    respond = (_req, res) =>
      json(res, 503, { _tag: "ServiceUnavailableError", message: "activating" });
    const outcome = await client()
      .events([])
      .next()
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect(outcome).toMatchObject({
      name: "OpenCodeError",
      kind: "http",
      status: 503,
      tag: "ServiceUnavailableError",
    });
  });

  it("yields parsed event frames then ends", async () => {
    respond = (_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": heartbeat\r\n\r\n");
      res.write('data: {"id":"e1","type":"server.connected"}\r\n\r\n');
      res.write(
        'data: {"id":"e2","type":"session.renamed","data":{"sessionID":"ses_abcdefgh"}}\r\n\r\n',
      );
      res.end();
    };

    const collected: string[] = [];
    for await (const event of client().events([])) {
      collected.push(event.type);
      expect(event).toMatchObject({ id: expect.any(String), type: expect.any(String) });
    }
    expect(collected).toEqual(["server.connected", "session.renamed"]);

    requests = [];
    const stream = client().events(["session.updated", "session.idle"]);
    const first = await stream.next();
    expect(first.done).toBe(false);
    await stream.return(undefined);
    expect(requests[0]?.url).toBe("/api/event?types=session.updated&types=session.idle");
  });

  it("listMessages reads every page of a conversation, oldest first", async () => {
    pageResponder([
      { data: storedRange(1, 200), next: "c2+/==" },
      { data: storedRange(201, 400), next: "c3End=" },
      { data: storedRange(401, 450), next: "tail" },
    ]);
    const messages = await client().listMessages("ses_1", "asc");
    expect(messages).toHaveLength(450);
    expect(messages[0]?.id).toBe("msg_00000001");
    expect(messages.at(-1)?.id).toBe("msg_00000450");
    // The first page carries order and limit; the rest carry the server's own
    // cursor (base64 can hold `=`, `+`, `/`) and the limit, never order.
    const queries = requests.map(queryOf);
    expect(queries.map((query) => query.get("order"))).toEqual(["asc", null, null]);
    expect(queries.map((query) => query.get("limit"))).toEqual(["200", "200", "200"]);
    expect(queries[1]?.get("cursor")).toBe("c2+/==");
    expect(queries[2]?.get("cursor")).toBe("c3End=");
  });

  it("listMessages ends on a page that is not full and on a missing cursor", async () => {
    // One full page whose next page is empty: the read asks once more, sees
    // the empty page, and returns the 200 messages.
    pageResponder([
      { data: storedRange(1, 200), next: "p2" },
      { data: [], next: null },
    ]);
    expect(await client().listMessages("ses_1", "asc")).toHaveLength(200);
    expect(requests).toHaveLength(2);

    // A first page without a next cursor ends the read at once.
    requests = [];
    pageResponder([{ data: storedRange(1, 200), next: null }]);
    expect(await client().listMessages("ses_1", "desc")).toHaveLength(200);
    expect(requests).toHaveLength(1);
  });

  it("listMessages fails when a conversation is longer than the page cap", async () => {
    pageResponder([{ data: storedRange(1, 200), next: "more" }]);
    await expect(client().listMessages("ses_1", "asc")).rejects.toThrow(
      /more messages than Desk reads/,
    );
    expect(requests).toHaveLength(MAX_MESSAGE_PAGES);
  });

  it("listMessages fails as a whole when a later page fails", async () => {
    pageResponder([{ data: storedRange(1, 200), next: "p2" }, { status: 500 }]);
    await expect(client().listMessages("ses_1", "asc")).rejects.toMatchObject({
      name: "OpenCodeError",
      status: 500,
    });
    // The caller receives no list: the failure propagates.
    expect(requests).toHaveLength(2);
  });
});
