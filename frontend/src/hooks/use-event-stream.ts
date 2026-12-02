import type { DeskEvent, OpencodeState } from "@desk/contract";
import { useEffect } from "react";
import { useStore } from "react-redux";
import { API_BASE } from "../api/client";
import { deskApi } from "../api/deskApi";
import type { RootState } from "../store";
import { useAppDispatch, useAppSelector } from "../store";
import {
  decodeDeskEvent,
  handleEvent,
  type StreamState,
  streamStateChanged,
} from "../store/connection-slice";
import { isTurnEnd } from "../store/conversation-slice";
import { clearStoredToken, sessionExpired } from "../store/session";
import { nextReconnectDelay, readEventStream, type SseEvent } from "../utils/sse";

// A minute of stable connection resets the backoff, so a long-running tab does
// not sleep through 30 second retries after one brief drop.
const STABLE_CONNECTION_MS = 60_000;

// The connection badge and the status of the user's OpenCode server.
export interface EventStreamState {
  state: StreamState;
  opencode: OpencodeState;
}

// Connects once per authenticated session, reconnects with exponential backoff,
// and dispatches every valid DeskEvent. The stream is volatile: anything missed
// during a disconnect is recovered by reloading the open conversation.
export function useEventStream(): EventStreamState {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const token = useAppSelector((state) => state.auth.token);
  const state = useAppSelector((root) => root.connection.state);
  const opencode = useAppSelector((root) => root.connection.opencode);

  useEffect(() => {
    if (token === null) {
      dispatch(streamStateChanged("disconnected"));
      return;
    }

    const controller = new AbortController();
    let stopped = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    let connectedBefore = false;

    const invalidateConversation = (chatId: string) => {
      dispatch(deskApi.util.invalidateTags([{ type: "Conversation", id: chatId }]));
    };

    const reloadOpen = () => {
      const openId = store.getState().conversation.openId;
      if (openId !== null) invalidateConversation(openId);
    };

    const accept = (frame: SseEvent) => {
      const decoded = decodeDeskEvent(frame.data);
      if (!decoded.ok) {
        // The reason only: the payload may carry conversation content.
        console.warn(`desk: ignored event stream frame (${decoded.reason})`);
        return;
      }
      const event: DeskEvent = decoded.event;
      if (frame.event !== "message" && frame.event !== event.type) {
        console.warn("desk: ignored event stream frame (unknown event name)");
        return;
      }

      if (event.type === "conversation.updated") {
        const previous = store.getState().conversation.summaries[event.conversation.id];
        dispatch(handleEvent(event));
        // The turn ended: the stored snapshot is the source of truth and
        // replaces the text accumulated from deltas.
        if (isTurnEnd(previous, event.conversation)) invalidateConversation(event.conversation.id);
        return;
      }

      if (event.type === "opencode.status") {
        const previous = store.getState().connection.opencode;
        dispatch(handleEvent(event));
        if (event.state === "ready" && previous !== "ready") reloadOpen();
        return;
      }

      dispatch(handleEvent(event));
    };

    const sleep = (milliseconds: number) =>
      new Promise<void>((resolve) => {
        wake = resolve;
        timer = setTimeout(() => {
          wake = undefined;
          resolve();
        }, milliseconds);
      });

    const run = async () => {
      while (!stopped) {
        dispatch(streamStateChanged("connecting"));
        let connectedAt = 0;
        try {
          const response = await fetch(`${API_BASE}events`, {
            headers: {
              Accept: "text/event-stream",
              Authorization: `Bearer ${token}`,
            },
            signal: controller.signal,
            cache: "no-store",
          });
          // The same ending as the API base query: the session is over.
          if (response.status === 401) {
            clearStoredToken();
            dispatch(sessionExpired());
            return;
          }
          if (!response.ok || response.body === null) {
            throw new Error(`event stream refused (${response.status})`);
          }

          connectedAt = Date.now();
          dispatch(streamStateChanged("connected"));
          // A browser reconnect does not mean the turn stopped; refresh what is
          // on screen because the stream does not replay missed events.
          if (connectedBefore) reloadOpen();
          connectedBefore = true;

          for await (const frame of readEventStream(response)) {
            if (stopped) return;
            accept(frame);
          }
        } catch {
          if (stopped || controller.signal.aborted) return;
          // Network errors, a rejected status, and a broken body all retry.
        }

        if (stopped) return;
        dispatch(streamStateChanged("disconnected"));
        if (connectedAt !== 0 && Date.now() - connectedAt >= STABLE_CONNECTION_MS) attempt = 0;
        await sleep(nextReconnectDelay(attempt));
        attempt += 1;
      }
    };

    void run();

    return () => {
      stopped = true;
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
      wake?.();
    };
  }, [dispatch, store, token]);

  return { state, opencode };
}
