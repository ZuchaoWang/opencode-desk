import type { DeskEvent, OpencodeState } from "@desk/contract";
import { useEffect } from "react";
import { useStore } from "react-redux";
import { API_BASE } from "../api/client";
import { conversationListTags, deskApi } from "../api/deskApi";
import type { RootState } from "../store";
import { useAppDispatch, useAppSelector } from "../store";
import {
  decodeDeskEvent,
  handleEvent,
  type StreamState,
  streamStateChanged,
} from "../store/connection-slice";
import { isListChange, isTurnEnd } from "../store/conversation-slice";
import { clearStoredToken, sessionExpired } from "../store/session";
import {
  createIdleWatch,
  nextReconnectDelay,
  readEventStream,
  type SseEvent,
  STALL_CHECK_MS,
} from "../utils/sse";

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
// during a disconnect is recovered by refreshing the open chat and lists.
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

    let stopped = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    let idleTimer: ReturnType<typeof setInterval> | undefined;
    // The connection that is reading now, so unmount can abort it.
    let active: AbortController | null = null;
    let connectedBefore = false;

    // The browser knows about connectivity changes the stream cannot see: a
    // laptop whose wifi dies keeps its TCP socket half-open, and heartbeats
    // only prove life when they arrive. On offline, drop the socket so the
    // badge says reconnecting at once; on online, cut the backoff and retry.
    const dropOnOffline = () => {
      dispatch(streamStateChanged("disconnected"));
      active?.abort();
    };
    const retryOnOnline = () => {
      wake?.();
    };
    window.addEventListener("offline", dropOnOffline);
    window.addEventListener("online", retryOnOnline);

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

      if (event.type === "conversations.changed") {
        // Archiving changes list membership and automation links, not the open chat.
        dispatch(
          deskApi.util.invalidateTags([
            ...conversationListTags(event.project),
            { type: "Automations", id: event.project },
          ]),
        );
        return;
      }

      if (event.type === "conversation.updated") {
        const previous = store.getState().conversation.summaries[event.conversation.id];
        dispatch(handleEvent(event));
        // The turn ended: the stored snapshot is the source of truth and
        // replaces the text accumulated from deltas.
        if (isTurnEnd(previous, event.conversation)) {
          invalidateConversation(event.conversation.id);
        }
        // What the lists show changed — a conversation they have not seen, a
        // state or a title. Both tag types are invalidated without an id: a
        // tag without an id matches every tag of its type, so the listing,
        // each project's detail, and each overview's list refresh wherever
        // the user is when the frame arrives. The backend drops its own list
        // cache before this frame is sent, so the refetch answers fresh. The
        // conversation snapshots keep their own tags; invalidating the whole
        // type would refetch an open conversation that is still streaming and
        // let the snapshot replace its live text. A list with no subscriber
        // at this moment applies the invalidation when it is next subscribed.
        if (isListChange(previous, event.conversation)) {
          dispatch(
            deskApi.util.invalidateTags([{ type: "Project" }, { type: "ConversationList" }]),
          );
        }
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
        // While the browser reports no network, retries would only fail; hold
        // the badge on Reconnecting until the online event wakes us.
        if (!navigator.onLine) {
          dispatch(streamStateChanged("disconnected"));
          await sleep(250);
          continue;
        }
        dispatch(streamStateChanged("connecting"));
        const controller = new AbortController();
        active = controller;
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
          if (connectedBefore) {
            reloadOpen();
            dispatch(deskApi.util.invalidateTags(["Project", "ConversationList", "Automations"]));
          }
          connectedBefore = true;

          // A silently dead connection (a sleeping laptop, a dropped proxy
          // socket) produces no error; the missing heartbeat is the only sign.
          const watch = createIdleWatch(Date.now());
          idleTimer = setInterval(() => {
            if (watch.stalled(Date.now())) controller.abort();
          }, STALL_CHECK_MS);

          for await (const frame of readEventStream(response, () => watch.note(Date.now()))) {
            if (stopped) return;
            accept(frame);
          }
        } catch {
          // Network errors, a rejected status, a broken body, and an aborted
          // stalled connection all retry; only unmount stops the loop.
          if (stopped) return;
        } finally {
          if (idleTimer !== undefined) clearInterval(idleTimer);
          idleTimer = undefined;
          if (active === controller) active = null;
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
      active?.abort();
      window.removeEventListener("offline", dropOnOffline);
      window.removeEventListener("online", retryOnOnline);
      if (timer !== undefined) clearTimeout(timer);
      if (idleTimer !== undefined) clearInterval(idleTimer);
      wake?.();
    };
  }, [dispatch, store, token]);

  return { state, opencode };
}
