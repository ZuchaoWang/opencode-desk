import { Readable } from "node:stream";
import { type ZodType, z } from "zod";
import { formatZodError } from "../common/errors.js";
import { OpenCodeError } from "./errors.js";
import {
  activeSessionsSchema,
  type FileDiff,
  type FormValue,
  fileDiffSchema,
  type InboxItem,
  type InboxUser,
  inboxItemSchema,
  inboxUserSchema,
  messagesPageSchema,
  modelListSchema,
  type NativeEvent,
  type NativeForm,
  type NativeMessage,
  nativeEventSchema,
  nativeFormSchema,
  nativeMessageSchema,
  type ServerInfo,
  type SessionInfo,
  type SessionsPage,
  serverInfoSchema,
  sessionInfoSchema,
  sessionsPageSchema,
} from "./shapes.js";
import { parseSseStream } from "./sse.js";

const DEFAULT_TIMEOUT_MS = 30_000;
// Messages per page the client asks for: the pinned server's page maximum.
const MESSAGES_PER_PAGE = 200;
// A conversation longer than 500 full pages fails the read instead of
// opening incomplete: a partial history is the fault this cap removes.
export const MAX_MESSAGE_PAGES = 500;

const interruptedSchema = z.looseObject({ interrupted: z.boolean() });
const envelope = <T>(schema: ZodType<T>) => z.looseObject({ data: schema });

// Typed HTTP client for the native OpenCode V2 API (pin 2.6.7). Every response
// is parsed with a schema from ./shapes before it reaches Desk code, so native
// secret fields can never travel further. The per-server control password is
// sent as HTTP Basic auth and never logged.
export class OpenCodeClient {
  private readonly baseUrl: string;
  private readonly authorization: string;
  private readonly timeoutMs: number;

  constructor(options: { baseUrl: string; password: string; timeoutMs?: number }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.authorization = `Basic ${Buffer.from(`opencode:${options.password}`).toString("base64")}`;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async getInfo(): Promise<ServerInfo> {
    return this.parsed(serverInfoSchema, await this.readJson(await this.request("/api/info")));
  }

  // Readiness signal per the constraints: the count of loaded models. > 0 means ready.
  async listModels(): Promise<number> {
    const page = await this.parsed(
      modelListSchema,
      await this.readJson(await this.request("/api/model")),
    );
    return page.data.length;
  }

  // Conversation lists never include archived sessions: OpenCode 2.6.7 filters
  // them with `archived=false` (omitting it includes both states). Child
  // lookups below keep the native default so a run under an archived parent is
  // still readable through a direct link.
  async listSessions(query: {
    directory: string;
    search?: string;
    limit?: number;
    order?: "asc" | "desc";
    cursor?: string;
  }): Promise<SessionsPage> {
    const params = new URLSearchParams({
      directory: query.directory,
      parentID: "null",
      archived: "false",
    });
    if (query.search !== undefined) params.set("search", query.search);
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    if (query.order !== undefined) params.set("order", query.order);
    if (query.cursor !== undefined) params.set("cursor", query.cursor);
    return this.parsed(
      sessionsPageSchema,
      await this.readJson(await this.request(`/api/session?${params.toString()}`)),
    );
  }

  async createSession(body: { id: string; directory: string }): Promise<SessionInfo> {
    const response = await this.request("/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: body.id, location: { directory: body.directory } }),
    });
    return (await this.parsed(envelope(sessionInfoSchema), await this.readJson(response))).data;
  }

  async getSession(id: string): Promise<SessionInfo> {
    const response = await this.request(`/api/session/${encodeURIComponent(id)}`);
    return (await this.parsed(envelope(sessionInfoSchema), await this.readJson(response))).data;
  }

  // Every stored message of the session, in `order`. The pinned server
  // answers in pages: the first is asked with `order` and the limit, the rest
  // with the server's own opaque cursor, which cannot carry `order` too. A
  // page with fewer messages than the limit, or without a next cursor, ends
  // the read — the pinned server keeps `cursor.next` a non-empty string even
  // past the last message, so only the page size can end it there.
  async listMessages(id: string, order: "asc" | "desc" = "asc"): Promise<NativeMessage[]> {
    const messages: NativeMessage[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_MESSAGE_PAGES; page += 1) {
      const params = new URLSearchParams();
      if (cursor === undefined) params.set("order", order);
      else params.set("cursor", cursor);
      params.set("limit", String(MESSAGES_PER_PAGE));
      const answer = await this.parsed(
        messagesPageSchema,
        await this.readJson(
          await this.request(`/api/session/${encodeURIComponent(id)}/message?${params.toString()}`),
        ),
      );
      messages.push(...answer.data);
      if (answer.data.length < MESSAGES_PER_PAGE) return messages;
      const next = answer.cursor.next;
      if (next === null || next.length === 0) return messages;
      cursor = next;
    }
    throw new Error("a conversation holds more messages than Desk reads");
  }

  // Child sessions of one parent (`parentID = chatId`); root listings always
  // query `parentID=null`. Companion read for the subagent list.
  async listChildren(parentId: string): Promise<SessionInfo[]> {
    const params = new URLSearchParams({ parentID: parentId });
    return (
      await this.parsed(
        sessionsPageSchema,
        await this.readJson(await this.request(`/api/session?${params.toString()}`)),
      )
    ).data;
  }

  async getMessage(sessionId: string, messageId: string): Promise<NativeMessage> {
    const response = await this.request(
      `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(messageId)}`,
    );
    return (await this.parsed(envelope(nativeMessageSchema), await this.readJson(response))).data;
  }

  async prompt(
    sessionId: string,
    body: { id: string; text: string; delivery: "steer" },
  ): Promise<InboxUser> {
    const response = await this.request(`/api/session/${encodeURIComponent(sessionId)}/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await this.parsed(envelope(inboxUserSchema), await this.readJson(response))).data;
  }

  async interrupt(sessionId: string): Promise<boolean> {
    const response = await this.request(`/api/session/${encodeURIComponent(sessionId)}/interrupt`, {
      method: "POST",
    });
    return (await this.parsed(interruptedSchema, await this.readJson(response))).interrupted;
  }

  async listForms(sessionId: string): Promise<NativeForm[]> {
    const response = await this.request(`/api/session/${encodeURIComponent(sessionId)}/form`);
    return (await this.parsed(envelope(z.array(nativeFormSchema)), await this.readJson(response)))
      .data;
  }

  async replyForm(
    sessionId: string,
    formId: string,
    answer: Record<string, FormValue>,
  ): Promise<void> {
    await this.request(
      `/api/session/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(formId)}/reply`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ answer }),
      },
    );
  }

  async listInbox(sessionId: string): Promise<InboxItem[]> {
    const response = await this.request(`/api/session/${encodeURIComponent(sessionId)}/inbox`);
    return (await this.parsed(envelope(z.array(inboxItemSchema)), await this.readJson(response)))
      .data;
  }

  // One project file as its owning OpenCode server reads it. The response is
  // raw bytes with the headers the pinned server sends; only the response
  // headers are under the request timeout, the body streams as it arrives.
  async readFile(
    directory: string,
    relativePath: string,
  ): Promise<{ stream: Readable; size: number; mtime: Date }> {
    const encoded = relativePath.split("/").map(encodeURIComponent).join("/");
    const params = new URLSearchParams({ "location[directory]": directory });
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/fs/read/${encoded}?${params.toString()}`, {
        headers: { authorization: this.authorization },
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut) throw new OpenCodeError("timeout", {});
      throw new OpenCodeError("network", {
        message: `the OpenCode server could not be reached: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok || response.body === null) {
      let tag: string | undefined;
      let message: string | undefined;
      try {
        const body = (await response.json()) as Record<string, unknown>;
        if (typeof body._tag === "string") tag = body._tag;
        if (typeof body.message === "string") message = body.message;
      } catch {
        // A non-JSON error body is fine; the status still identifies the failure.
      }
      throw new OpenCodeError("http", {
        status: response.status,
        tag,
        message:
          message ??
          `the OpenCode server answered with status ${response.status}${tag === undefined ? "" : ` (${tag})`}`,
      });
    }
    const length = response.headers.get("content-length");
    if (length === null || !/^\d+$/.test(length)) {
      await response.body.cancel().catch(() => {});
      throw new OpenCodeError("http", {
        status: response.status,
        message: "the OpenCode file response had no content length",
      });
    }
    const lastModified = Date.parse(response.headers.get("last-modified") ?? "");
    return {
      stream: Readable.from(response.body as unknown as AsyncIterable<Uint8Array>),
      size: Number(length),
      mtime: new Date(Number.isNaN(lastModified) ? 0 : lastModified),
    };
  }

  async listActive(): Promise<Set<string>> {
    const response = await this.request("/api/session/active");
    const page = await this.parsed(activeSessionsSchema, await this.readJson(response));
    return new Set(Object.keys(page.data));
  }

  async diff(sessionId: string): Promise<FileDiff[]> {
    const response = await this.request(`/api/session/${encodeURIComponent(sessionId)}/diff`);
    return (await this.parsed(envelope(z.array(fileDiffSchema)), await this.readJson(response)))
      .data;
  }

  // OpenCode 2.6.7's experimental automation list. The records are validated
  // and mapped by the automation service; the client only unwraps the page.
  async listAutomations(query: { directory: string }): Promise<unknown[]> {
    const params = new URLSearchParams({ directory: query.directory });
    const response = await this.request(`/api/experimental/automation?${params.toString()}`);
    return (await this.parsed(envelope(z.array(z.unknown())), await this.readJson(response))).data;
  }

  // One long-lived GET /api/event connection, yielding parsed native events.
  // The request timeout does not apply: the stream stays open until the server
  // closes it. Throws before iterating when the response is not 200. A caller
  // that must stop an idle stream passes an AbortSignal; without one the
  // behavior is unchanged.
  async *events(
    types: readonly string[],
    options: { signal?: AbortSignal } = {},
  ): AsyncGenerator<NativeEvent> {
    const params = new URLSearchParams();
    for (const type of types) params.append("types", type);
    const suffix = types.length === 0 ? "" : `?${params.toString()}`;
    const response = await fetch(`${this.baseUrl}/api/event${suffix}`, {
      headers: { authorization: this.authorization },
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    if (!response.ok || response.body === null) {
      // Same error envelope as the JSON endpoints, so callers see the native tag.
      let tag: string | undefined;
      let message: string | undefined;
      try {
        const body = (await response.json()) as Record<string, unknown>;
        if (typeof body._tag === "string") tag = body._tag;
        if (typeof body.message === "string") message = body.message;
      } catch {
        // A non-JSON error body is fine; the status identifies the failure.
      }
      throw new OpenCodeError("http", {
        status: response.status,
        tag,
        message: message ?? `the OpenCode event stream answered with status ${response.status}`,
      });
    }
    for await (const frame of parseSseStream(response.body)) {
      let value: unknown;
      try {
        value = JSON.parse(frame.data);
      } catch (error) {
        throw new OpenCodeError("http", {
          message: `the OpenCode event stream sent a frame that is not JSON: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
      const parsed = nativeEventSchema.safeParse(value);
      if (!parsed.success) {
        throw new OpenCodeError("http", {
          message: `unexpected OpenCode event frame: ${formatZodError(parsed.error)}`,
        });
      }
      yield parsed.data;
    }
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: { ...init.headers, authorization: this.authorization },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new OpenCodeError("timeout", {});
      }
      throw new OpenCodeError("network", {
        message: `the OpenCode server could not be reached: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  private async readJson(response: Response): Promise<unknown> {
    if (!response.ok) {
      let tag: string | undefined;
      let message: string | undefined;
      try {
        const body = (await response.json()) as Record<string, unknown>;
        if (typeof body._tag === "string") tag = body._tag;
        if (typeof body.message === "string") message = body.message;
      } catch {
        // A non-JSON error body is fine; the status still identifies the failure.
      }
      throw new OpenCodeError("http", {
        status: response.status,
        tag,
        message:
          message ??
          `the OpenCode server answered with status ${response.status}${tag === undefined ? "" : ` (${tag})`}`,
      });
    }
    if (response.status === 204) return undefined;
    try {
      return await response.json();
    } catch {
      throw new OpenCodeError("http", {
        status: response.status,
        message: "the OpenCode server returned a body that is not JSON",
      });
    }
  }

  private async parsed<T>(schema: ZodType<T>, value: unknown): Promise<T> {
    const result = schema.safeParse(value);
    if (!result.success) {
      throw new OpenCodeError("http", {
        message: `unexpected OpenCode response: ${formatZodError(result.error)}`,
      });
    }
    return result.data;
  }
}
