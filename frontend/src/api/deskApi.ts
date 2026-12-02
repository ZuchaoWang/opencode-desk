// RTK Query endpoints for the Desk API. Every type comes from the shared
// contract; the browser never models native OpenCode data itself.

import type {
  Conversation,
  conversationsResponseSchema,
  LoginResponse,
  MeResponse,
  ProjectResponse,
  projectsResponseSchema,
} from "@desk/contract";
import { type BaseQueryFn, createApi } from "@reduxjs/toolkit/query/react";
import type { z } from "zod";
import { clearStoredToken, sessionExpired } from "../store/session";
import { ApiError, apiFetch } from "./client";

type ProjectsResponse = z.infer<typeof projectsResponseSchema>;
type ConversationsResponse = z.infer<typeof conversationsResponseSchema>;

interface DeskRequest {
  url: string;
  method?: "GET" | "POST" | "DELETE";
  body?: string;
}

export interface DeskQueryError {
  // HTTP status, or 0 when the request never reached the server.
  status: number;
  code: string;
  message: string;
}

type ApiSliceState = { auth: { token: string | null } };

const baseQuery: BaseQueryFn<string | DeskRequest, unknown, DeskQueryError> = async (
  request,
  api,
) => {
  const { url, method, body } = typeof request === "string" ? { url: request } : request;
  const { token } = (api.getState() as ApiSliceState).auth;
  try {
    const data = await apiFetch<unknown>(url, {
      token,
      ...(method === undefined ? {} : { method }),
      ...(body === undefined ? {} : { body }),
    });
    return { data };
  } catch (error) {
    if (error instanceof ApiError) {
      // A token that the server rejects is dead: end the session so the guard
      // sends the user back to Login. The token-less login request also answers
      // 401 for a wrong password, and that must keep its message.
      if (token !== null && error.status === 401) {
        clearStoredToken();
        api.dispatch(sessionExpired());
        // Reset after this request has settled; resetting inside the base query
        // aborts the in-flight query with an AbortError instead of the 401.
        setTimeout(() => api.dispatch(deskApi.util.resetApiState()), 0);
      }
      return { error: { status: error.status, code: error.code, message: error.message } };
    }
    return {
      error: {
        status: 0,
        code: "network",
        message: error instanceof Error ? error.message : "the request failed",
      },
    };
  }
};

export const deskApi = createApi({
  reducerPath: "deskApi",
  baseQuery,
  tagTypes: ["Project", "Conversation"],
  endpoints: (build) => ({
    login: build.mutation<LoginResponse, { username: string; password: string }>({
      query: (credentials) => ({
        url: "auth/login",
        method: "POST",
        body: JSON.stringify(credentials),
      }),
    }),
    session: build.query<MeResponse, void>({
      query: () => "auth/session",
    }),
    me: build.query<MeResponse, void>({
      query: () => "me",
    }),
    projects: build.query<ProjectsResponse, void>({
      query: () => "projects",
      providesTags: [{ type: "Project", id: "LIST" }],
    }),
    project: build.query<ProjectResponse, string>({
      query: (projectId) => `projects/${encodeURIComponent(projectId)}`,
      providesTags: (_result, _error, projectId) => [{ type: "Project", id: projectId }],
    }),
    createProject: build.mutation<ProjectResponse, { name: string }>({
      query: (body) => ({ url: "projects", method: "POST", body: JSON.stringify(body) }),
      invalidatesTags: [{ type: "Project", id: "LIST" }],
    }),
    conversations: build.query<ConversationsResponse, { projectId: string; q: string }>({
      query: ({ projectId, q }) => {
        const query = q === "" ? "" : `?q=${encodeURIComponent(q)}`;
        return `projects/${encodeURIComponent(projectId)}/conversations${query}`;
      },
      providesTags: (_result, _error, { projectId }) => [
        { type: "Conversation", id: `${projectId}:list` },
      ],
    }),
    conversation: build.query<Conversation, { projectId: string; chatId: string }>({
      query: ({ projectId, chatId }) =>
        `projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(chatId)}`,
      // A `conversation.updated` event for this id invalidation (Task 7).
      providesTags: (_result, _error, { chatId }) => [{ type: "Conversation", id: chatId }],
    }),
  }),
});

export const {
  useLoginMutation,
  useSessionQuery,
  useMeQuery,
  useProjectsQuery,
  useProjectQuery,
  useCreateProjectMutation,
  useConversationsQuery,
  useConversationQuery,
} = deskApi;
