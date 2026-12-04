// Everything one open conversation needs on the client: the snapshot, the
// summaries the header reads, and the three controls Send, Stop, and answering
// a question form. The send path follows the contract's uncertain rule: a 502
// is resolved by reading the conversation before the draft is kept or the page
// moves on.

import { type Conversation, type ConversationSummary, conversationSchema } from "@desk/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError, apiFetch } from "../api/client";
import { conversationListTags, deskApi, useConversationQuery } from "../api/deskApi";
import { useTranslation } from "../hooks/use-language";
import type { MessageKey } from "../i18n";
import { useAppDispatch, useAppSelector } from "../store";
import {
  conversationSyncPath,
  draftChanged,
  draftKey,
  draftSent,
  loaded,
  opened,
  readNeedsSync,
} from "../store/conversation-slice";
import { clearStoredToken, sessionExpired } from "../store/session";
import { newClientId } from "../utils/ids";
import { chatPath } from "../utils/path";
import { classifyPost, classifyProbe, type SendOutcome, type SendState } from "../utils/send";

export type FormAnswer = Record<string, string | number | boolean | string[]>;

export interface SendNotice {
  kind: "error" | "uncertain" | "info";
  message: string;
}

export interface UseConversationResult {
  conversation: Conversation | null;
  summary: ConversationSummary | null;
  // The page's unsent text, held in the store so it survives a switch away
  // and back; the composer edits it through `setDraft`.
  draft: string;
  setDraft: (text: string) => void;
  send: (text: string) => Promise<SendOutcome>;
  stop: () => Promise<void>;
  replyForm: (formId: string, answer: FormAnswer) => Promise<{ ok: boolean; message: string }>;
  canSend: boolean;
  sendState: SendState;
  notice: SendNotice | null;
  // A load that failed for a reason other than a 404; the page offers a retry.
  loadFailed: boolean;
  retryLoad: () => void;
}

interface RequestError {
  status: number;
  code: string;
  message: string;
}

type RequestResult = { ok: true; data: unknown } | { ok: false; error: RequestError };

interface Attempt {
  sessionId: string;
  messageId: string;
}

function conversationPath(projectId: string): string {
  return `projects/${encodeURIComponent(projectId)}/conversations`;
}

// The interface shows a catalog sentence, never the browser's own error text
// (untranslated, and it can describe internals). The raw text, with the stable
// code, goes to the console for a developer.
function failureMessage(error: RequestError, t: (key: MessageKey) => string): string {
  console.error(`desk: conversation request failed (${error.code} ${error.status})`, error.message);
  if (error.code === "uncertain") {
    return t("The result is uncertain. Check the conversation before sending again.");
  }
  return t("Something went wrong. Try again.");
}

export function useConversation(projectId: string, chatId: string | null): UseConversationResult {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const token = useAppSelector((state) => state.auth.token);
  const opencode = useAppSelector((state) => state.connection.opencode);
  const conversation = useAppSelector((state) =>
    chatId === null ? undefined : state.conversation.byId[chatId],
  );
  const summary = useAppSelector((state) =>
    chatId === null ? null : (state.conversation.summaries[chatId] ?? null),
  );
  const key = draftKey(projectId, chatId);
  const draft = useAppSelector((state) => state.conversation.drafts[key] ?? "");
  const setDraft = useCallback(
    (text: string) => dispatch(draftChanged({ key, text })),
    [dispatch, key],
  );

  // A mount always reads the conversation's stored record again, even when
  // the cache already holds an answer from an earlier visit.
  const query = useConversationQuery(
    { projectId, chatId: chatId ?? "" },
    { skip: chatId === null, refetchOnMountOrArgChange: true },
  );

  const [sendState, setSendState] = useState<SendState>("idle");
  const [notice, setNotice] = useState<SendNotice | null>(null);
  // Client ids of a send that is not accepted yet; a retry reuses them so
  // OpenCode cannot create a second session or message.
  const attempt = useRef<Attempt | null>(null);
  // The "sent while running" notice clears itself, like the design prototype's
  // toast; the timer must not outlive the hook.
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Whether this view is still the one on screen. A first send's promise
  // outlives the view, so the navigation on acceptance reads this: when the
  // user has opened another page since, their page stays.
  const viewLive = useRef(true);
  useEffect(() => {
    viewLive.current = true;
    return () => {
      viewLive.current = false;
    };
  }, []);
  const clearNoticeTimer = useCallback(() => {
    if (noticeTimer.current !== null) {
      clearTimeout(noticeTimer.current);
      noticeTimer.current = null;
    }
  }, []);
  useEffect(() => clearNoticeTimer, [clearNoticeTimer]);

  // The answer the query held when this view mounted, captured once: a read
  // from an earlier visit that the stream may have outrun since. It is never
  // applied — the record the stream built stays until this mount's own read
  // replaces it. The capture sits in the render so it holds for StrictMode's
  // double effect run too.
  const mountedAnswer = useRef<{ taken: boolean; answer: Conversation | null }>({
    taken: false,
    answer: null,
  });
  if (!mountedAnswer.current.taken) {
    mountedAnswer.current = { taken: true, answer: query.data ?? null };
  }

  // The snapshot from the query seeds the slice; a refetch after a turn ends
  // replaces whatever the stream accumulated, so the stored record wins. The
  // answer cached at mount is skipped: it is older than what the stream built.
  // A read that found the turn still running is followed, once, by the copy
  // request: what the stream delivered while this page held no record of the
  // conversation comes back as events, and silence on the request is fine —
  // the turn's end re-read heals the text anyway.
  const requestStreamSync = useCallback(
    (answer: Conversation) => {
      if (chatId === null || !readNeedsSync(answer)) return;
      void apiFetch(conversationSyncPath(projectId, chatId), { token, method: "POST" }).catch(
        () => {},
      );
    },
    [chatId, projectId, token],
  );

  useEffect(() => {
    if (query.data !== undefined && query.data !== mountedAnswer.current.answer) {
      dispatch(loaded(query.data));
      requestStreamSync(query.data);
    }
  }, [dispatch, query.data, requestStreamSync]);

  useEffect(() => {
    dispatch(opened(chatId));
    return () => {
      dispatch(opened(null));
    };
  }, [dispatch, chatId]);

  // Another conversation (or none) starts with a clean send state.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the route names another conversation
  useEffect(() => {
    attempt.current = null;
    setSendState("idle");
    setNotice(null);
    clearNoticeTimer();
  }, [chatId]);

  // An unknown or inaccessible conversation goes home, like an unknown project.
  const notFound =
    query.error !== undefined && "status" in query.error && query.error.status === 404;
  useEffect(() => {
    if (notFound) navigate("/", { replace: true });
  }, [navigate, notFound]);
  // Any other load failure ends the spinner with a retry.
  const loadFailed = query.error !== undefined && !notFound;
  const retryLoad = useCallback(() => {
    void query.refetch();
  }, [query.refetch]);

  const request = useCallback(
    async (
      path: string,
      init: { method?: "GET" | "POST"; body?: string } = {},
    ): Promise<RequestResult> => {
      try {
        const data = await apiFetch<unknown>(path, { token, ...init });
        return { ok: true, data };
      } catch (error) {
        if (error instanceof ApiError) {
          // The same ending as the API base query: a rejected token ends it.
          if (token !== null && error.status === 401) {
            clearStoredToken();
            dispatch(sessionExpired());
          }
          return {
            ok: false,
            error: { status: error.status, code: error.code, message: error.message },
          };
        }
        return {
          ok: false,
          error: {
            status: 0,
            code: "network",
            message: error instanceof Error ? error.message : "",
          },
        };
      }
    },
    [dispatch, token],
  );

  const send = useCallback(
    async (text: string): Promise<SendOutcome> => {
      // The composer never sends a blank draft; a stray call leaves it alone.
      if (text.trim() === "") return { kind: "retry" };

      // Whether a turn was running when the message was sent: the notice says
      // the message applies at the agent's next step, not immediately.
      const runningAtSend = summary?.state === "running";
      const ids = attempt.current ?? {
        sessionId: chatId ?? newClientId("ses"),
        messageId: newClientId("msg"),
      };
      attempt.current = ids;
      setNotice(null);
      clearNoticeTimer();
      setSendState("sending");

      const base = conversationPath(projectId);
      const result =
        chatId === null
          ? await request(base, {
              method: "POST",
              body: JSON.stringify({
                text,
                clientSessionId: ids.sessionId,
                clientMessageId: ids.messageId,
              }),
            })
          : await request(`${base}/${encodeURIComponent(chatId)}/messages`, {
              method: "POST",
              body: JSON.stringify({ text, clientMessageId: ids.messageId }),
            });

      if (result.ok) {
        attempt.current = null;
        setSendState("idle");
        // The message was accepted: the draft it carried goes, unless the
        // user typed since (the reducer clears only the exact sent text).
        dispatch(draftSent({ key, sent: text }));
        if (chatId === null) {
          // The conversation now exists: the sidebar's count and expanded
          // list and the overview's list hold stale answers until their tags
          // say otherwise.
          dispatch(deskApi.util.invalidateTags(conversationListTags(projectId)));
          // Follow the user to the new conversation only while they stayed on
          // the page that sent; a page they opened since stays.
          if (viewLive.current) navigate(chatPath(projectId, ids.sessionId));
        } else {
          // The snapshot picks up the new queued message and the turn start
          // time, so the status panel ticks from the real start.
          dispatch(deskApi.util.invalidateTags([{ type: "Conversation", id: chatId }]));
          if (runningAtSend) {
            setNotice({ kind: "info", message: t("Sent — applied at the next step") });
            clearNoticeTimer();
            noticeTimer.current = setTimeout(() => setNotice(null), 2300);
          }
        }
        return { kind: "accepted" };
      }

      if (classifyPost(result.error.status, result.error.code) === "failed") {
        const message = failureMessage(result.error, t);
        setSendState("failed");
        setNotice({ kind: "error", message });
        return { kind: "failed", message };
      }

      // Uncertain: read the conversation back and decide from its snapshot.
      const probe = await request(`${base}/${encodeURIComponent(ids.sessionId)}`);
      let probed: Conversation | null = null;
      let decision: "accepted" | "retry" | "unknown";
      if (probe.ok) {
        const parsed = conversationSchema.safeParse(probe.data);
        probed = parsed.success ? parsed.data : null;
        if (parsed.success) {
          const { messages, pending } = parsed.data;
          decision = classifyProbe(
            200,
            messages.some((message) => message.id === ids.messageId) ||
              pending.includes(ids.messageId),
          );
        } else {
          decision = "unknown";
        }
      } else {
        decision = classifyProbe(probe.error.status, false);
      }

      if (decision === "accepted") {
        attempt.current = null;
        setSendState("idle");
        if (probed !== null) {
          dispatch(loaded(probed));
          requestStreamSync(probed);
        }
        dispatch(draftSent({ key, sent: text }));
        if (chatId === null) {
          // The conversation came to exist even though the send itself gave
          // no answer; the lists that would show it are stale all the same.
          dispatch(deskApi.util.invalidateTags(conversationListTags(projectId)));
          // The same rule as the accepted branch: only a user who stayed is
          // taken along.
          if (viewLive.current) navigate(chatPath(projectId, ids.sessionId));
        }
        return { kind: "delivered" };
      }

      const message = t("The result is uncertain. Check the conversation before sending again.");
      if (decision === "retry") {
        setSendState("idle");
        // The probe found no message, but a dropped prompt can still land
        // after the probe; the draft stays and the same guidance applies.
        setNotice({ kind: "uncertain", message });
        return { kind: "retry" };
      }

      setSendState("uncertain");
      setNotice({ kind: "uncertain", message });
      return { kind: "unknown", message };
    },
    [
      chatId,
      clearNoticeTimer,
      dispatch,
      key,
      navigate,
      projectId,
      request,
      requestStreamSync,
      summary,
      t,
    ],
  );

  const stop = useCallback(async () => {
    if (chatId === null) return;
    const result = await request(
      `${conversationPath(projectId)}/${encodeURIComponent(chatId)}/stop`,
      { method: "POST" },
    );
    if (!result.ok) {
      setNotice({ kind: "error", message: failureMessage(result.error, t) });
    }
  }, [chatId, projectId, request, t]);

  const replyForm = useCallback(
    async (formId: string, answer: FormAnswer) => {
      if (chatId === null) return { ok: false, message: t("Something went wrong. Try again.") };
      const result = await request(
        `${conversationPath(projectId)}/${encodeURIComponent(chatId)}/forms/${encodeURIComponent(formId)}/reply`,
        { method: "POST", body: JSON.stringify({ answer }) },
      );
      if (result.ok) return { ok: true, message: "" };
      return { ok: false, message: failureMessage(result.error, t) };
    },
    [chatId, projectId, request, t],
  );

  return {
    conversation: conversation ?? (chatId === null ? null : (query.data ?? null)),
    summary,
    draft,
    setDraft,
    send,
    stop,
    replyForm,
    canSend: opencode === "ready" && sendState !== "sending",
    sendState,
    notice,
    loadFailed,
    retryLoad,
  };
}
