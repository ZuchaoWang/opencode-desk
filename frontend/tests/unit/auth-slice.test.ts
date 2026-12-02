import { configureStore } from "@reduxjs/toolkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deskApi } from "../../src/api/deskApi";
import { type AuthState, authReducer, initAuth, signIn, signOut } from "../../src/store/auth-slice";

const user = { id: "01", username: "demo" };

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => {
      values.clear();
    },
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  } as Storage;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeStore() {
  return configureStore({ reducer: { auth: authReducer } });
}

const signedIn: AuthState = { token: "tok_live", user, status: "authenticated" };
const anonymous: AuthState = { token: null, user: null, status: "anonymous" };

function makeApiStore(auth: AuthState = anonymous) {
  return configureStore({
    reducer: { auth: authReducer, [deskApi.reducerPath]: deskApi.reducer },
    middleware: (getDefault) => getDefault().concat(deskApi.middleware),
    preloadedState: { auth },
  });
}

function stubSessionMe() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => jsonResponse(200, { user, opencode: { state: "unavailable" } })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("auth slice", () => {
  it("starts idle", () => {
    const store = makeStore();
    expect(store.getState().auth).toEqual({ token: null, user: null, status: "idle" });
  });

  it("restores a stored token and validates it against the session endpoint", async () => {
    const storage = memoryStorage();
    storage.setItem("desk.session", "tok_restore");
    vi.stubGlobal("localStorage", storage);
    stubSessionMe();
    const store = makeStore();

    await store.dispatch(initAuth()).unwrap();

    expect(store.getState().auth).toEqual({
      token: "tok_restore",
      user,
      status: "authenticated",
    });
    const fetchMock = vi.mocked(globalThis.fetch);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("api/auth/session");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok_restore");
  });

  it("stays anonymous when no token is stored", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const store = makeStore();

    await store.dispatch(initAuth()).unwrap();

    expect(store.getState().auth.status).toBe("anonymous");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("clears the token and turns anonymous when the session endpoint answers 401", async () => {
    const storage = memoryStorage();
    storage.setItem("desk.session", "tok_expired");
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(401, { error: "unauthorized", message: "expired" })),
    );
    const store = makeStore();

    await store.dispatch(initAuth()).unwrap();

    expect(store.getState().auth).toMatchObject({ token: null, status: "anonymous" });
    expect(storage.getItem("desk.session")).toBeNull();
  });

  it("keeps the stored token when the session check fails without an answer", async () => {
    const storage = memoryStorage();
    storage.setItem("desk.session", "tok_offline");
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network offline");
      }),
    );
    const store = makeStore();

    await store.dispatch(initAuth()).unwrap();

    expect(store.getState().auth.status).toBe("anonymous");
    expect(storage.getItem("desk.session")).toBe("tok_offline");
  });

  it("stores the token and user on login", async () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { token: "tok_new", user })),
    );
    const store = makeStore();

    await store.dispatch(signIn({ username: "demo", password: "demo-pass" })).unwrap();

    expect(store.getState().auth).toEqual({
      token: "tok_new",
      user,
      status: "authenticated",
    });
    expect(storage.getItem("desk.session")).toBe("tok_new");
  });

  it("reports the API error on a failed login and stays anonymous", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(401, {
          error: "unauthorized",
          message: "the username or password is incorrect",
        }),
      ),
    );
    const store = makeStore();

    const result = await store
      .dispatch(signIn({ username: "demo", password: "wrong" }))
      .unwrap()
      .catch((error: unknown) => error);

    expect(result).toMatchObject({ status: 401, code: "unauthorized" });
    expect(store.getState().auth.status).toBe("anonymous");
  });

  it("clears the stored token on logout", async () => {
    const storage = memoryStorage();
    storage.setItem("desk.session", "tok_logout");
    vi.stubGlobal("localStorage", storage);
    stubSessionMe();
    const store = makeStore();
    await store.dispatch(initAuth()).unwrap();

    await store.dispatch(signOut()).unwrap();

    expect(store.getState().auth).toMatchObject({ token: null, user: null, status: "anonymous" });
    expect(storage.getItem("desk.session")).toBeNull();
  });
});

describe("session expiry on API requests", () => {
  it("signs out when a request that carried a token answers 401", async () => {
    const storage = memoryStorage();
    storage.setItem("desk.session", "tok_live");
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(401, { error: "unauthorized", message: "expired" })),
    );
    const store = makeApiStore(signedIn);
    await store
      .dispatch(deskApi.util.upsertQueryData("projects", undefined, { projects: [] }))
      .unwrap();
    const seeded = Object.keys(store.getState().deskApi.queries);
    expect(seeded).toHaveLength(1);

    const result = await store.dispatch(deskApi.endpoints.me.initiate());

    expect(result.error).toMatchObject({ status: 401, code: "unauthorized" });
    expect(store.getState().auth).toMatchObject({
      token: null,
      user: null,
      status: "anonymous",
    });
    expect(storage.getItem("desk.session")).toBeNull();
    // The cache reset is deferred until the rejected query has settled.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(Object.keys(store.getState().deskApi.queries)).toHaveLength(0);
  });

  it("does not sign out when the token-less login request answers 401", async () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(401, {
          error: "unauthorized",
          message: "the username or password is incorrect",
        }),
      ),
    );
    const store = makeApiStore(anonymous);
    await store
      .dispatch(deskApi.util.upsertQueryData("projects", undefined, { projects: [] }))
      .unwrap();
    const seeded = Object.keys(store.getState().deskApi.queries);
    expect(seeded).toHaveLength(1);

    const result = await store.dispatch(
      deskApi.endpoints.login.initiate({ username: "demo", password: "wrong" }),
    );

    expect(result.error).toMatchObject({ status: 401 });
    expect(store.getState().auth.status).toBe("anonymous");
    expect(store.getState().deskApi.queries[seeded[0] ?? ""]).toBeDefined();
    expect(storage.getItem("desk.session")).toBeNull();
  });

  it("clears the cached API data on logout", async () => {
    const storage = memoryStorage();
    storage.setItem("desk.session", "tok_logout");
    vi.stubGlobal("localStorage", storage);
    const store = makeApiStore(signedIn);
    await store
      .dispatch(deskApi.util.upsertQueryData("projects", undefined, { projects: [] }))
      .unwrap();
    expect(Object.keys(store.getState().deskApi.queries)).toHaveLength(1);

    await store.dispatch(signOut()).unwrap();

    expect(storage.getItem("desk.session")).toBeNull();
    expect(Object.keys(store.getState().deskApi.queries)).toHaveLength(0);
  });
});
