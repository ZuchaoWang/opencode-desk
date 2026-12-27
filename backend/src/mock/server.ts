// The mock OpenCode HTTP server. Plain node:http so the mock has no
// dependency on the app: Basic auth, JSON bodies, hand-rolled path matching,
// SSE with chunked writes, and the loopback /__control surface for browser
// tests driving a mock that runs in another process.
import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isAbsolute, resolve, sep } from "node:path";
import type { NativeFormField, NativeMessage } from "../opencode/shapes.js";
import { SCENARIOS } from "./scenarios.js";
import { enqueuePrompt, interruptTurn, type ScriptStep } from "./script.js";
import { MOCK_VERSION, type MockSession, type MockState } from "./state.js";

type JsonObject = Record<string, unknown>;

export function createMockServer(state: MockState): Server {
  return createServer((req, res) => {
    void handleRequest(state, req, res);
  });
}

async function handleRequest(
  state: MockState,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const method = req.method ?? "GET";
  const path = req.url ?? "/";
  state.requestLog.push({ method, path });
  res.on("error", () => {});
  try {
    const failure = state.takeFailure(method, path);
    if (failure !== undefined) {
      if ("drop" in failure) {
        res.socket?.destroy();
        return;
      }
      respondJson(res, failure.status, { _tag: "InjectedError", message: "injected failure" });
      return;
    }
    const url = new URL(path, "http://localhost");
    if (url.pathname.startsWith("/__control/")) {
      await handleControl(state, method, url, req, res);
      return;
    }
    if (!authorized(state, req)) {
      respondJson(res, 401, {
        _tag: "UnauthorizedError",
        message: "invalid or missing control password",
      });
      return;
    }
    await route(state, method, url, req, res);
  } catch (error) {
    if (!res.writableEnded) {
      respondJson(res, 500, {
        _tag: "InternalError",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function authorized(state: MockState, req: IncomingMessage): boolean {
  const header = req.headers.authorization;
  if (header === undefined) return false;
  const expected = Buffer.from(
    `Basic ${Buffer.from(`opencode:${state.password}`).toString("base64")}`,
  );
  const received = Buffer.from(header);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

function respondJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function respondNoContent(res: ServerResponse): void {
  res.writeHead(204);
  res.end();
}

function respondError(res: ServerResponse, status: number, tag: string, message: string): void {
  respondJson(res, status, { _tag: tag, message });
}

async function readJsonObject(req: IncomingMessage): Promise<JsonObject | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buffer.length;
    if (total > 1_000_000) return null;
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim().length === 0) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    return value as JsonObject;
  } catch {
    return null;
  }
}

async function route(
  state: MockState,
  method: string,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  if (segments[0] !== "api") {
    respondError(res, 404, "NotFoundError", `no such endpoint: ${url.pathname}`);
    return;
  }
  switch (segments[1]) {
    case "info":
      respondJson(res, 200, {
        version: MOCK_VERSION,
        pid: process.pid,
        urls: [state.url],
        paths: { tmp: "/tmp/opencode" },
      });
      return;
    case "model":
      respondJson(res, 200, {
        location: { directory: state.serverDirectory() },
        data: state.modelList(),
      });
      return;
    case "location":
      handleLocation(state, url.searchParams, res);
      return;
    case "event":
      handleEventStream(state, url.searchParams, res);
      return;
    case "experimental":
      if (segments.length === 3 && segments[2] === "automation") {
        handleAutomationRoutes(state, method, url.searchParams, res);
        return;
      }
      respondError(res, 404, "NotFoundError", `no such endpoint: ${url.pathname}`);
      return;
    case "session":
      await handleSessionRoutes(state, method, segments.slice(2), url.searchParams, req, res);
      return;
    case "fs":
      if (segments[2] === "read" && method === "GET") {
        await handleFsRead(url, segments.slice(3), res);
        return;
      }
      respondError(res, 404, "NotFoundError", `no such endpoint: ${url.pathname}`);
      return;
    default:
      respondError(res, 404, "NotFoundError", `no such endpoint: ${url.pathname}`);
  }
}

async function handleFsRead(url: URL, rawSegments: string[], res: ServerResponse): Promise<void> {
  const directory = url.searchParams.get("location[directory]");
  if (directory === null || directory.length === 0) {
    respondError(res, 404, "LocationNotFoundError", "location directory is required");
    return;
  }
  let relativePath: string;
  try {
    relativePath = rawSegments.map((segment) => decodeURIComponent(segment)).join("/");
  } catch {
    respondError(res, 400, "InvalidRequestError", "the path is not valid");
    return;
  }
  if (relativePath.length === 0 || isAbsolute(relativePath) || relativePath.includes("\\")) {
    respondError(res, 404, "FileNotFoundError", "no such file");
    return;
  }
  const base = resolve(directory);
  const target = resolve(base, relativePath);
  if (target !== base && !target.startsWith(base.endsWith(sep) ? base : base + sep)) {
    respondError(res, 404, "FileNotFoundError", "no such file");
    return;
  }
  try {
    const info = await stat(target);
    if (!info.isFile()) {
      respondError(res, 404, "FileNotFoundError", "no such file");
      return;
    }
    const body = await readFile(target);
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
      "last-modified": new Date(info.mtimeMs).toUTCString(),
      etag: `"mock-${info.size}-${Math.floor(info.mtimeMs)}"`,
    });
    res.end(body);
  } catch {
    respondError(res, 404, "FileNotFoundError", "no such file");
  }
}

function handleAutomationRoutes(
  state: MockState,
  method: string,
  query: URLSearchParams,
  res: ServerResponse,
): void {
  if (method !== "GET") {
    respondError(res, 404, "NotFoundError", "no such endpoint: /api/experimental/automation");
    return;
  }
  if (!state.automationsSupported) {
    respondError(res, 404, "NotFoundError", "no such endpoint: /api/experimental/automation");
    return;
  }
  const directory = query.get("directory");
  if (directory === null || directory.length === 0) {
    respondError(res, 400, "InvalidRequestError", "directory is required");
    return;
  }
  respondJson(res, 200, { data: state.automationsFor(directory) });
}

function handleLocation(state: MockState, query: URLSearchParams, res: ServerResponse): void {
  const directory = query.get("location[directory]");
  if (directory === null || directory.length === 0) {
    respondError(res, 400, "InvalidRequestError", "location[directory] is required");
    return;
  }
  const projectId = state.locations.get(directory);
  if (projectId === undefined) {
    respondError(res, 404, "LocationNotFoundError", `unknown location: ${directory}`);
    return;
  }
  respondJson(res, 200, { directory, project: { id: projectId, directory, canonical: directory } });
}

function handleEventStream(state: MockState, query: URLSearchParams, res: ServerResponse): void {
  const types = query.getAll("types");
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  // The subscription marker frame, as on the real server.
  res.write(
    `data: ${JSON.stringify({ id: state.nextEventId(), type: "server.connected", data: { stream: randomUUID() } })}\n\n`,
  );
  const subscriber = {
    types: types.length > 0 ? types : null,
    respond: (chunk: string) => {
      res.write(chunk);
    },
    end: () => {
      res.end();
    },
  };
  state.subscribers.add(subscriber);
  res.on("close", () => {
    state.subscribers.delete(subscriber);
  });
}

async function handleSessionRoutes(
  state: MockState,
  method: string,
  rest: string[],
  query: URLSearchParams,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (rest.length === 0) {
    if (method === "GET") return listSessions(state, query, res);
    if (method === "POST") return createSession(state, req, res);
    respondError(res, 404, "NotFoundError", "unsupported method");
    return;
  }
  if (rest.length === 1 && rest[0] === "active") {
    const data: Record<string, { type: "running" }> = {};
    for (const session of state.sessions.values()) {
      if (session.run !== null) data[session.id] = { type: "running" };
    }
    respondJson(res, 200, { data });
    return;
  }
  const id = rest[0];
  if (id === undefined) {
    respondError(res, 404, "NotFoundError", "missing session id");
    return;
  }
  const session = state.sessions.get(id);
  if (session === undefined) {
    respondError(res, 404, "SessionNotFoundError", `no such session: ${id}`);
    return;
  }
  if (rest.length === 1) {
    respondJson(res, 200, { data: session.info() });
    return;
  }
  const sub = rest[1];
  switch (sub) {
    case "message": {
      if (rest.length === 3) {
        if (method !== "GET") break;
        const messageId = rest[2];
        if (messageId === undefined) break;
        const message = session.messages.find((candidate) => candidate.id === messageId);
        if (message === undefined) {
          respondError(res, 404, "MessageNotFoundError", `no such message: ${messageId}`);
          return;
        }
        respondJson(res, 200, { data: message });
        return;
      }
      respondMessagePage(session, query, res);
      return;
    }
    case "inbox":
      respondJson(res, 200, { data: [...session.inbox] });
      return;
    case "diff":
      respondJson(res, 200, { data: [] });
      return;
    case "prompt": {
      if (method !== "POST") break;
      await promptSession(state, session, req, res);
      return;
    }
    case "interrupt": {
      if (method !== "POST") break;
      respondJson(res, 200, { interrupted: interruptTurn(state, session) });
      return;
    }
    case "form":
      await handleFormRoutes(state, method, session, rest.slice(2), req, res);
      return;
    default:
      break;
  }
  respondError(res, 404, "NotFoundError", `no such endpoint: /api/session/${id}/${String(sub)}`);
}

// --- GET /api/session/:id/message ---------------------------------------------
//
// Paged the way the pinned 2.6.7 server answers: 50 stored messages per page
// by default, 200 at most, the next page asked for with the server's own
// opaque cursor, which cannot be combined with `order`. A page holds every
// stored kind, the kinds Desk drops included. The mock orders them by
// `time.created`; ties keep storage order, which is the transcript's order. A
// read ends on a page with fewer messages than the limit, and both cursors
// stay strings even past the last message.

const MESSAGE_PAGE_DEFAULT = 50;
const MESSAGE_PAGE_MAX = 200;

type Cursor = { id: string; dir: "asc" | "desc" };

// The opaque cursor is the base64 of a JSON object naming the last message's
// id ("" for the beginning) and the page's direction.
function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64");
}

function decodeCursor(value: string): Cursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as JsonObject;
    const { id, dir } = record;
    if (typeof id !== "string" || (dir !== "asc" && dir !== "desc")) return null;
    return { id, dir };
  } catch {
    return null;
  }
}

function respondMessagePage(
  session: MockSession,
  query: URLSearchParams,
  res: ServerResponse,
): void {
  const order = query.get("order");
  const cursorRaw = query.get("cursor");
  if (cursorRaw !== null && order !== null) {
    respondError(res, 400, "InvalidCursorError", "Cursor cannot be combined with order");
    return;
  }
  let dir: "asc" | "desc" | null = null;
  if (order !== null) {
    if (order !== "asc" && order !== "desc") {
      respondError(res, 400, "InvalidRequestError", "order must be asc or desc");
      return;
    }
    dir = order;
  }
  let limit = MESSAGE_PAGE_DEFAULT;
  const limitRaw = query.get("limit");
  if (limitRaw !== null) {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1) {
      respondError(res, 400, "InvalidRequestError", 'Expected an integer >= 1 at ["limit"]');
      return;
    }
    if (parsed > MESSAGE_PAGE_MAX) {
      respondError(
        res,
        400,
        "InvalidRequestError",
        'Expected a value less than or equal to 200\n  at ["limit"]',
      );
      return;
    }
    limit = parsed;
  }
  let start = 0;
  if (cursorRaw !== null) {
    const cursor = decodeCursor(cursorRaw);
    if (cursor === null) {
      respondError(res, 400, "InvalidCursorError", "Cursor is not valid");
      return;
    }
    dir = cursor.dir;
    if (cursor.id !== "") {
      const orderedForId = orderedMessages(session, cursor.dir);
      const at = orderedForId.findIndex((message) => message.id === cursor.id);
      if (at < 0) {
        respondError(res, 400, "InvalidCursorError", "Cursor is not valid");
        return;
      }
      start = at + 1;
    }
  }
  const ordered = orderedMessages(session, dir ?? "desc");
  const data = ordered.slice(start, start + limit);
  // `next` stays at the list's last message once the pages run past it, so it
  // keeps answering an empty page with a non-empty string, as the pinned
  // server does.
  const previousId = start > 0 ? (ordered[start - 1]?.id ?? "") : "";
  const nextAt = Math.min(start + limit, ordered.length) - 1;
  const nextId = nextAt >= 0 ? (ordered[nextAt]?.id ?? "") : "";
  const responseDir = dir ?? "desc";
  respondJson(res, 200, {
    data,
    cursor: {
      previous: encodeCursor({ id: previousId, dir: responseDir }),
      next: encodeCursor({ id: nextId, dir: responseDir }),
    },
  });
}

function orderedMessages(session: MockSession, dir: "asc" | "desc"): NativeMessage[] {
  // Ordered by `time.created`; equal times keep storage order (the sort is
  // stable), which is the transcript's order for a same-millisecond tie.
  const createdOf = (message: NativeMessage): number =>
    (message as { time?: { created?: number } }).time?.created ?? 0;
  const ascending = [...session.messages].sort((a, b) => createdOf(a) - createdOf(b));
  return dir === "asc" ? ascending : [...ascending].reverse();
}

function listSessions(state: MockState, query: URLSearchParams, res: ServerResponse): void {
  let list = [...state.sessions.values()];
  const directory = query.get("directory");
  if (directory !== null) list = list.filter((session) => session.directory === directory);
  const parentID = query.get("parentID");
  if (parentID !== null) {
    list = list.filter((session) =>
      parentID === "null" ? session.parentID === null : session.parentID === parentID,
    );
  }
  const archived = query.get("archived");
  if (archived !== null) {
    if (archived !== "true" && archived !== "false") {
      respondError(res, 400, "InvalidRequestError", 'archived must be "true" or "false"');
      return;
    }
    const wantArchived = archived === "true";
    list = list.filter((session) => (session.time.archived !== undefined) === wantArchived);
  }
  const search = query.get("search");
  if (search !== null) {
    const needle = search.toLowerCase();
    list = list.filter((session) => session.title?.toLowerCase().includes(needle) ?? false);
  }
  const ascending = query.get("order") === "asc";
  list.sort((a, b) => (ascending ? a.seq - b.seq : b.seq - a.seq));
  const limit = Number(query.get("limit"));
  if (Number.isInteger(limit) && limit > 0) list = list.slice(0, limit);
  respondJson(res, 200, {
    data: list.map((session) => session.info()),
    cursor: { previous: null, next: null },
  });
}

async function createSession(
  state: MockState,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJsonObject(req);
  if (body === null) {
    respondError(res, 400, "InvalidRequestError", "body must be a JSON object");
    return;
  }
  const location = body.location;
  const directory =
    typeof location === "object" && location !== null
      ? (location as JsonObject).directory
      : undefined;
  if (typeof directory !== "string" || directory.length === 0) {
    respondError(res, 400, "InvalidRequestError", "location.directory is required");
    return;
  }
  let id: string | undefined;
  if (body.id !== undefined) {
    if (typeof body.id !== "string" || !/^ses/.test(body.id)) {
      respondError(res, 400, "InvalidRequestError", "id must start with ses");
      return;
    }
    const existing = state.sessions.get(body.id);
    if (existing !== undefined) {
      // Client-supplied session ids are idempotent: return the original.
      respondJson(res, 200, { data: existing.info() });
      return;
    }
    id = body.id;
  }
  const parentID = typeof body.parentID === "string" ? body.parentID : null;
  const session = state.createSession({
    ...(id !== undefined ? { id } : {}),
    directory,
    parentID,
  });
  respondJson(res, 200, { data: session.info() });
}

async function promptSession(
  state: MockState,
  session: MockSession,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJsonObject(req);
  if (body === null) {
    respondError(res, 400, "InvalidRequestError", "body must be a JSON object");
    return;
  }
  const text = body.text;
  if (typeof text !== "string" || text.length === 0) {
    respondError(res, 400, "InvalidRequestError", "text is required");
    return;
  }
  let id: string | undefined;
  if (body.id !== undefined) {
    if (typeof body.id !== "string" || !/^msg_/.test(body.id)) {
      respondError(res, 400, "InvalidRequestError", "id must start with msg_");
      return;
    }
    const owner = state.promptOwners.get(body.id);
    if (owner !== undefined && owner !== session.id) {
      respondError(
        res,
        409,
        "ConflictError",
        `prompt id already used by another session: ${body.id}`,
      );
      return;
    }
    id = body.id;
  }
  const delivery =
    body.delivery === "steer" || body.delivery === "queue" ? body.delivery : undefined;
  const item = enqueuePrompt(state, session, {
    ...(id !== undefined ? { id } : {}),
    text,
    ...(delivery !== undefined ? { delivery } : {}),
  });
  respondJson(res, 200, { data: item });
}

async function handleFormRoutes(
  state: MockState,
  method: string,
  session: MockSession,
  rest: string[],
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (rest.length === 0) {
    if (method === "GET") {
      const data = session.forms.filter((form) => session.formState.get(form.id) === "pending");
      respondJson(res, 200, { data });
      return;
    }
    if (method === "POST") {
      await createForm(state, session, req, res);
      return;
    }
    respondError(res, 404, "NotFoundError", "unsupported method");
    return;
  }
  const formId = rest[0];
  if (formId === undefined) {
    respondError(res, 404, "NotFoundError", "missing form id");
    return;
  }
  const form = session.forms.find((candidate) => candidate.id === formId);
  if (form === undefined) {
    respondError(res, 404, "FormNotFoundError", `no such form: ${formId}`);
    return;
  }
  if (rest.length === 2 && rest[1] === "reply") {
    if (method !== "POST") {
      respondError(res, 404, "NotFoundError", "unsupported method");
      return;
    }
    await replyToForm(state, session, formId, req, res);
    return;
  }
  if (rest.length === 1) {
    if (method !== "DELETE") {
      respondError(res, 404, "NotFoundError", "unsupported method");
      return;
    }
    if (session.formState.get(formId) !== "pending") {
      respondError(res, 409, "FormAlreadySettledError", `form already settled: ${formId}`);
      return;
    }
    session.formState.set(formId, "cancelled");
    state.emit({
      type: "form.cancelled",
      data: { id: formId, sessionID: session.id },
      directory: session.directory,
    });
    respondNoContent(res);
    return;
  }
  respondError(
    res,
    404,
    "NotFoundError",
    `no such endpoint: /api/session/${session.id}/form/${formId}`,
  );
}

async function createForm(
  state: MockState,
  session: MockSession,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJsonObject(req);
  if (body === null) {
    respondError(res, 400, "InvalidRequestError", "body must be a JSON object");
    return;
  }
  const title = body.title;
  const fields = body.fields;
  if (
    typeof title !== "string" ||
    title.length === 0 ||
    !Array.isArray(fields) ||
    fields.length === 0
  ) {
    respondError(
      res,
      400,
      "InvalidRequestError",
      "title and a non-empty fields array are required",
    );
    return;
  }
  const form = {
    id: state.nextFormId(),
    sessionID: session.id,
    title,
    fields: structuredClone(fields) as NativeFormField[],
  };
  session.addForm(form);
  state.emit({ type: "form.created", data: { form }, directory: session.directory });
  respondJson(res, 200, { data: form });
}

async function replyToForm(
  state: MockState,
  session: MockSession,
  formId: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJsonObject(req);
  if (body === null) {
    respondError(res, 400, "InvalidRequestError", "body must be a JSON object");
    return;
  }
  const answer = body.answer;
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) {
    respondError(res, 400, "InvalidRequestError", "answer object is required");
    return;
  }
  if (session.formState.get(formId) !== "pending") {
    respondError(res, 409, "FormAlreadySettledError", `form already settled: ${formId}`);
    return;
  }
  session.formState.set(formId, "answered");
  state.emit({
    type: "form.replied",
    data: { id: formId, sessionID: session.id, answer },
    directory: session.directory,
  });
  // A reply resumes a runner paused on this form.
  session.run?.formWait?.resolve("reply");
  respondNoContent(res);
}

// --- /__control surface -------------------------------------------------------
//
// POST /__control/<method> with the arguments as a JSON object, loopback only,
// no auth. Functions cannot cross JSON, so `setBehavior` takes named
// behaviors ("hang", "default", durationMs) and `script` takes a scenario
// name or raw JSON steps; everything else maps to its MockControl method.

function requireString(args: JsonObject, key: string): string {
  const value = args[key];
  if (typeof value !== "string") throw new Error(`control argument ${key} must be a string`);
  return value;
}

function serializeSession(session: MockSession): JsonObject {
  return {
    id: session.id,
    directory: session.directory,
    title: session.title,
    parentID: session.parentID,
    outcome: session.outcome,
    children: [...session.children],
    messages: structuredClone(session.messages),
    inbox: structuredClone(session.inbox),
    forms: structuredClone(session.forms),
    time: { ...session.time },
  };
}

const CONTROL_HANDLERS: Record<string, (state: MockState, args: JsonObject) => unknown> = {
  seed: (state, args) => {
    const id = requireString(args, "id");
    const directory = requireString(args, "directory");
    const title = typeof args.title === "string" ? args.title : null;
    const parentID = typeof args.parentID === "string" ? args.parentID : null;
    return serializeSession(state.createSession({ id, directory, title, parentID }));
  },
  session: (state, args) => {
    const session = state.sessions.get(requireString(args, "id"));
    return session === undefined ? null : serializeSession(session);
  },
  renameSession: (state, args) => {
    state.renameSession(requireString(args, "id"), requireString(args, "title"));
  },
  archiveSession: (state, args) => {
    state.archiveSession(requireString(args, "id"));
  },
  unarchiveSession: (state, args) => {
    state.unarchiveSession(requireString(args, "id"));
  },
  deleteSession: (state, args) => {
    state.deleteSession(requireString(args, "id"));
  },
  setReady: (state, args) => {
    state.ready = args.ready === true;
  },
  closeStreams: (state) => {
    state.endSubscribers();
  },
  modelCount: (state) => (state.ready ? state.modelTotal : 0),
  failNext: (state, args) => {
    const match = args.match;
    const failure = args.failure;
    if (
      typeof match !== "object" ||
      match === null ||
      typeof failure !== "object" ||
      failure === null
    ) {
      throw new Error("control arguments match and failure must be objects");
    }
    const matchRecord = match as JsonObject;
    const failureRecord = failure as JsonObject;
    const injected: { status: number } | { drop: true } =
      "drop" in failureRecord ? { drop: true } : { status: Number(failureRecord.status) };
    if (!("drop" in injected) && !Number.isInteger(injected.status)) {
      throw new Error("control argument failure.status must be an integer");
    }
    state.failNext(
      {
        method: requireString(matchRecord, "method"),
        pathPart: requireString(matchRecord, "pathPart"),
      },
      injected,
    );
  },
  touchFile: (state, args) => {
    const event = requireString(args, "event");
    if (event !== "add" && event !== "change" && event !== "unlink") {
      throw new Error(`invalid file event: ${event}`);
    }
    state.touchFile(requireString(args, "directory"), requireString(args, "file"), event);
  },
  openStreams: (state) => state.subscribers.size,
  requests: (state) =>
    state.requestLog.map((entry) => ({ method: entry.method, path: entry.path })),
  // Functions cannot cross JSON, so the HTTP form takes named behaviors:
  // "hang" = a turn that never ends (until finish() or interrupt),
  // "default" = back to scripted execution, durationMs = hang for that long.
  setBehavior: (state, args) => {
    const sessionId = requireString(args, "sessionId");
    if (!state.sessions.has(sessionId)) throw new Error(`unknown session: ${sessionId}`);
    if (args.behavior !== undefined && args.durationMs !== undefined) {
      throw new Error("setBehavior takes behavior or durationMs, not both");
    }
    if (args.behavior === "hang") {
      state.setBehavior(sessionId, () => new Promise<void>(() => {}));
      return;
    }
    if (args.behavior === "default") {
      state.behaviors.delete(sessionId);
      return;
    }
    if (args.durationMs !== undefined) {
      const ms = Number(args.durationMs);
      if (!Number.isInteger(ms) || ms < 0)
        throw new Error("durationMs must be a non-negative integer");
      state.setBehavior(
        sessionId,
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, ms);
          }),
      );
      return;
    }
    throw new Error(`setBehavior requires behavior "hang"|"default" or durationMs`);
  },
  // Appends stored messages to a session over HTTP: browser tests cannot
  // reach the in-process control plane, and a history longer than one page
  // needs stored records, not a scripted turn. Returns the stored count.
  seedMessages: (state, args) => {
    const sessionId = requireString(args, "sessionId");
    const session = state.sessions.get(sessionId);
    if (session === undefined) throw new Error(`unknown session: ${sessionId}`);
    if (!Array.isArray(args.messages)) {
      throw new Error("control argument messages must be an array");
    }
    for (const message of args.messages) {
      if (typeof message !== "object" || message === null) {
        throw new Error("every seeded message must be an object");
      }
      session.addMessage(structuredClone(message) as NativeMessage);
    }
    return session.messages.length;
  },
  script: (state, args) => {
    const sessionId = requireString(args, "sessionId");
    const session = state.sessions.get(sessionId);
    if (session === undefined) throw new Error(`unknown session: ${sessionId}`);
    if (typeof args.scenario === "string") {
      const steps = SCENARIOS[args.scenario];
      if (steps === undefined) throw new Error(`unknown scenario: ${args.scenario}`);
      session.script(structuredClone(steps));
      return;
    }
    if (Array.isArray(args.steps)) {
      session.script(structuredClone(args.steps) as ScriptStep[]);
      return;
    }
    throw new Error("script requires scenario or steps");
  },
  setAutomations: (state, args) => {
    const directory = requireString(args, "directory");
    if (!Array.isArray(args.automations)) {
      throw new Error("control argument automations must be an array");
    }
    state.setAutomations(directory, args.automations);
  },
  setAutomationsSupported: (state, args) => {
    if (typeof args.supported !== "boolean") {
      throw new Error("control argument supported must be a boolean");
    }
    state.setAutomationsSupported(args.supported);
  },
};

async function handleControl(
  state: MockState,
  method: string,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const remote = req.socket.remoteAddress;
  const loopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
  if (!loopback) {
    respondJson(res, 403, { error: "control endpoint is loopback only" });
    return;
  }
  if (method !== "POST") {
    respondJson(res, 404, { error: "control methods are POST only" });
    return;
  }
  const name = decodeURIComponent(url.pathname.slice("/__control/".length));
  const handler = CONTROL_HANDLERS[name];
  if (handler === undefined) {
    respondJson(res, 404, { error: `unknown control method: ${name}` });
    return;
  }
  const body = await readJsonObject(req);
  if (body === null) {
    respondJson(res, 400, { error: "control body must be a JSON object" });
    return;
  }
  try {
    const result = handler(state, body);
    respondJson(res, 200, { result: result === undefined ? null : result });
  } catch (error) {
    respondJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}
