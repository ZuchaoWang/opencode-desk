// The state of the browser's live connection and of the user's OpenCode
// server. `events/handle` is the single action the event stream dispatches for
// every valid DeskEvent; each slice subscribes to what it owns, so one stream
// updates the transcript, the status panel, and later the file browser.

import type { DeskEvent, OpencodeState } from "@desk/contract";
import { deskEventSchema } from "@desk/contract";
import { createAction, createSlice, type PayloadAction } from "@reduxjs/toolkit";

export type StreamState = "connected" | "connecting" | "disconnected";

export interface ConnectionState {
  state: StreamState;
  // `starting` until the first `opencode.status` event says otherwise; an
  // unknown server can never accept a message, so Send stays disabled.
  opencode: OpencodeState;
}

export const initialConnectionState: ConnectionState = {
  state: "disconnected",
  opencode: "starting",
};

export const handleEvent = createAction<DeskEvent>("events/handle");

export type DecodedEvent =
  | { ok: true; event: DeskEvent }
  | { ok: false; reason: "invalid JSON" | "invalid event" };

// Validates one `data:` payload against the contract. Nothing else in the
// browser trusts the shape of an event.
export function decodeDeskEvent(data: string): DecodedEvent {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return { ok: false, reason: "invalid JSON" };
  }
  const parsed = deskEventSchema.safeParse(value);
  if (!parsed.success) return { ok: false, reason: "invalid event" };
  return { ok: true, event: parsed.data };
}

const connectionSlice = createSlice({
  name: "connection",
  initialState: initialConnectionState,
  reducers: {
    streamStateChanged(state, action: PayloadAction<StreamState>) {
      state.state = action.payload;
    },
    opencodeStateChanged(state, action: PayloadAction<OpencodeState>) {
      state.opencode = action.payload;
    },
  },
  extraReducers: (builder) => {
    builder.addCase(handleEvent, (state, action) => {
      if (action.payload.type === "opencode.status") state.opencode = action.payload.state;
    });
  },
});

export const { streamStateChanged, opencodeStateChanged } = connectionSlice.actions;

export const connectionReducer = connectionSlice.reducer;
