import { createAction } from "@reduxjs/toolkit";

export const SESSION_STORAGE_KEY = "desk.session";

// Dispatched by the API base query when a request that carried a token answers
// 401: the session is over. It lives outside the auth slice so the API module
// can dispatch it without importing the slice that imports the API.
export const sessionExpired = createAction("auth/sessionExpired");

// localStorage can be absent (unit tests, privacy modes) and can throw when it
// is full or blocked; a missing token simply means "not signed in".
function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readStoredToken(): string | null {
  try {
    const token = storage()?.getItem(SESSION_STORAGE_KEY) ?? null;
    return token === "" ? null : token;
  } catch {
    return null;
  }
}

export function writeStoredToken(token: string): void {
  try {
    storage()?.setItem(SESSION_STORAGE_KEY, token);
  } catch {
    // The in-memory session still works for this page load.
  }
}

export function clearStoredToken(): void {
  try {
    storage()?.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Nothing to do: there is no readable token store.
  }
}
