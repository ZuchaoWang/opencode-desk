import { Buffer } from "node:buffer";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OpenCodeClient } from "../../src/opencode/client.js";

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
          "/api/session?directory=%2Fhome%2Fuser-01%2Fworkspace%2Fdefault&parentID=null",
          { data: [session], cursor: { previous: null, next: null } },
        ],
        [
          "/api/session?directory=%2Fhome%2Fuser-01%2Fworkspace%2Fdefault&parentID=null&search=plan&limit=20&order=asc&cursor=c1",
          { data: [session], cursor: { previous: null, next: "c2" } },
        ],
        ["/api/session/ses_abcdefgh", { data: session }],
        [
          "/api/session/ses_abcdefgh/message?order=asc",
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
    expect((await c.getSession("ses_abcdefgh")).title).toBe("Research plan");
    expect((await c.listMessages("ses_abcdefgh", "asc")).data).toEqual([]);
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
      "/api/session?directory=%2Fhome%2Fuser-01%2Fworkspace%2Fdefault&parentID=null",
      "/api/session?directory=%2Fhome%2Fuser-01%2Fworkspace%2Fdefault&parentID=null&search=plan&limit=20&order=asc&cursor=c1",
      "/api/session/ses_abcdefgh",
      "/api/session/ses_abcdefgh/message?order=asc",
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
});
