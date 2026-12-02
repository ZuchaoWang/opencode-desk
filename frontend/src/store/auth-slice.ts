import type { LoginResponse, MeResponse, PublicUser } from "@desk/contract";
import { createAsyncThunk, createSlice } from "@reduxjs/toolkit";
import { ApiError, apiFetch } from "../api/client";
import { deskApi } from "../api/deskApi";

export const SESSION_STORAGE_KEY = "desk.session";

export type AuthStatus = "idle" | "authenticating" | "authenticated" | "anonymous";

// Plain serializable shape for a failed sign-in, so it can travel through a
// rejected action without tripping the store's serializability check.
export interface AuthError {
  status: number;
  code: string;
  message: string;
}

export interface AuthState {
  token: string | null;
  user: PublicUser | null;
  status: AuthStatus;
}

const initialState: AuthState = { token: null, user: null, status: "idle" };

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

function writeStoredToken(token: string): void {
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

// Restores the persisted token and validates it against the API. A 401 clears
// the token; a network failure keeps it so a reload can retry, but the user
// starts from the login page either way.
export const initAuth = createAsyncThunk<{ token: string; user: PublicUser } | null>(
  "auth/init",
  async () => {
    const token = readStoredToken();
    if (token === null) return null;
    try {
      const session = await apiFetch<MeResponse>("auth/session", { token });
      return { token, user: session.user };
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) clearStoredToken();
      return null;
    }
  },
);

export const signIn = createAsyncThunk<
  LoginResponse,
  { username: string; password: string },
  { rejectValue: AuthError }
>("auth/signIn", async (credentials, { rejectWithValue }) => {
  try {
    const response = await apiFetch<LoginResponse>("auth/login", {
      method: "POST",
      body: JSON.stringify(credentials),
    });
    writeStoredToken(response.token);
    return response;
  } catch (error) {
    if (error instanceof ApiError) {
      return rejectWithValue({ status: error.status, code: error.code, message: error.message });
    }
    throw error;
  }
});

export const signOut = createAsyncThunk("auth/signOut", async (_arg, { dispatch }) => {
  clearStoredToken();
  // Another account must never see the previous user's cached API responses.
  dispatch(deskApi.util.resetApiState());
});

const authSlice = createSlice({
  name: "auth",
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(initAuth.pending, (state) => {
        state.status = "authenticating";
      })
      .addCase(initAuth.fulfilled, (state, action) => {
        if (action.payload === null) {
          state.token = null;
          state.user = null;
          state.status = "anonymous";
          return;
        }
        state.token = action.payload.token;
        state.user = action.payload.user;
        state.status = "authenticated";
      })
      .addCase(initAuth.rejected, (state) => {
        state.token = null;
        state.user = null;
        state.status = "anonymous";
      })
      .addCase(signIn.fulfilled, (state, action) => {
        state.token = action.payload.token;
        state.user = action.payload.user;
        state.status = "authenticated";
      })
      .addCase(signIn.rejected, (state) => {
        state.token = null;
        state.user = null;
        state.status = "anonymous";
      })
      .addCase(signOut.fulfilled, (state) => {
        state.token = null;
        state.user = null;
        state.status = "anonymous";
      });
  },
});

export const authReducer = authSlice.reducer;
