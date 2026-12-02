// The only HTTP entry point to the Desk API. Paths are relative to the
// document so the application mounts under any URL prefix. Every request the
// browser makes carries the session token explicitly; the API is stateless.
import type { ApiError as ApiErrorBody } from "@desk/contract";

export const API_BASE = "api/";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export type ApiFetchOptions = RequestInit & { token?: string | null };

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { error?: unknown }).error === "string" &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

// Sends one request with the bearer token and maps every failure to an
// `ApiError`. `apiFetch` reads the JSON body; `apiFetchText` and `apiFetchBlob`
// read project files (raw and preview responses), whose content the browser
// renders itself.
async function apiRequest(path: string, init: ApiFetchOptions = {}): Promise<Response> {
  const { token, ...rest } = init;
  const headers = new Headers(rest.headers);
  headers.set("Accept", init.body instanceof FormData ? "*/*" : "application/json");
  if (token !== undefined && token !== null && token !== "") {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (typeof rest.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(API_BASE + path.replace(/^\/+/, ""), { ...rest, headers });

  if (!response.ok) {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    if (isApiErrorBody(body)) {
      throw new ApiError(response.status, body.error, body.message);
    }
    throw new ApiError(
      response.status,
      "internal",
      response.statusText === "" ? "the request failed" : response.statusText,
    );
  }
  return response;
}

export async function apiFetch<T>(path: string, init: ApiFetchOptions = {}): Promise<T> {
  const response = await apiRequest(path, init);
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return (text === "" ? undefined : JSON.parse(text)) as T;
}

// The bytes of a project file (`files/raw`, `files/preview`) or an upload
// answer; the caller decides how to render or store them.
export async function apiFetchBlob(path: string, init: ApiFetchOptions = {}): Promise<Blob> {
  return apiRequest(path, init).then((response) => response.blob());
}

// The text of a project file (`files/raw` for text-like kinds). The content is
// data, never HTML to render.
export async function apiFetchText(path: string, init: ApiFetchOptions = {}): Promise<string> {
  return apiRequest(path, init).then((response) => response.text());
}
