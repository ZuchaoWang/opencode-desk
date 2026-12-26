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
import {
  automationsResponseSchema,
  fileEntryResponseSchema,
  filesResponseSchema,
  filesUploadResponseSchema,
  projectGitResponseSchema,
  projectTimesResponseSchema,
} from "@desk/contract";
import { type BaseQueryFn, createApi, type TagDescription } from "@reduxjs/toolkit/query/react";
import type { z } from "zod";
import { clearStoredToken, sessionExpired } from "../store/session";
import { ApiError, apiFetch } from "./client";

type ProjectGitResponse = z.infer<typeof projectGitResponseSchema>;
type ProjectTimesResponse = z.infer<typeof projectTimesResponseSchema>;
type AutomationsResponse = z.infer<typeof automationsResponseSchema>;
type ProjectsResponse = z.infer<typeof projectsResponseSchema>;
type ConversationsResponse = z.infer<typeof conversationsResponseSchema>;
type FilesResponse = z.infer<typeof filesResponseSchema>;
type FileEntryResponse = z.infer<typeof fileEntryResponseSchema>;
type FilesUploadResponse = z.infer<typeof filesUploadResponseSchema>;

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

const encodeProject = (projectId: string): string => encodeURIComponent(projectId);

// Relative URLs for file bytes. The bearer header cannot travel on `<img>` or
// a download navigation, so the browser fetches these through `apiFetchBlob`
// and hands the blob to the DOM as an object URL.
export function rawUrl(
  projectId: string,
  path: string,
  options: { download?: boolean } = {},
): string {
  const download = options.download === true ? "&download=1" : "";
  return `projects/${encodeProject(projectId)}/files/raw?path=${encodeURIComponent(path)}${download}`;
}

export function previewUrl(projectId: string, path: string): string {
  return `projects/${encodeProject(projectId)}/files/preview?path=${encodeURIComponent(path)}`;
}

// The multipart body for an upload: one `files` field per chosen file, the
// field name the backend reads.
export function buildUploadForm(files: readonly File[]): FormData {
  const form = new FormData();
  for (const file of files) form.append("files", file, file.name);
  return form;
}

// Uploads go through `apiFetch` directly: RTK Query does not stream uploads.
// On 413 or 403 the thrown `ApiError` carries the catalog message.
export async function uploadFiles(
  projectId: string,
  path: string,
  files: readonly File[],
  token: string | null,
): Promise<FilesUploadResponse> {
  const data = await apiFetch<unknown>(
    `projects/${encodeProject(projectId)}/files/upload?path=${encodeURIComponent(path)}`,
    { method: "POST", token, body: buildUploadForm(files) },
  );
  return filesUploadResponseSchema.parse(data);
}

export const deskApi = createApi({
  reducerPath: "deskApi",
  baseQuery,
  tagTypes: ["Project", "Conversation", "ConversationList", "File", "Git", "Automations", "Times"],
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
      query: (projectId) => `projects/${encodeProject(projectId)}`,
      providesTags: (_result, _error, projectId) => [{ type: "Project", id: projectId }],
    }),
    projectGit: build.query<ProjectGitResponse, string>({
      query: (projectId) => `projects/${encodeProject(projectId)}/git`,
      providesTags: (_result, _error, id) => [{ type: "Git", id }],
      transformResponse: (response) => projectGitResponseSchema.parse(response),
    }),
    projectTimes: build.query<ProjectTimesResponse, string>({
      query: (projectId) => `projects/${encodeProject(projectId)}/times`,
      providesTags: (_result, _error, id) => [{ type: "Times", id }],
      transformResponse: (response) => projectTimesResponseSchema.parse(response),
    }),
    projectAutomations: build.query<AutomationsResponse, string>({
      query: (projectId) => `projects/${encodeProject(projectId)}/automations`,
      providesTags: (_result, _error, id) => [{ type: "Automations", id }],
      transformResponse: (response) => automationsResponseSchema.parse(response),
    }),
    createProject: build.mutation<ProjectResponse, { name: string }>({
      query: (body) => ({ url: "projects", method: "POST", body: JSON.stringify(body) }),
      invalidatesTags: [{ type: "Project", id: "LIST" }],
    }),
    conversations: build.query<ConversationsResponse, { projectId: string; q: string }>({
      query: ({ projectId, q }) => {
        const query = q === "" ? "" : `?q=${encodeURIComponent(q)}`;
        return `projects/${encodeProject(projectId)}/conversations${query}`;
      },
      // The overview's list, tagged apart from the conversation snapshots so
      // an invalidation of every list never refetches a conversation that is
      // open and streaming.
      providesTags: (_result, _error, { projectId }) => [
        { type: "ConversationList", id: projectId },
      ],
    }),
    conversation: build.query<Conversation, { projectId: string; chatId: string }>({
      query: ({ projectId, chatId }) =>
        `projects/${encodeProject(projectId)}/conversations/${encodeURIComponent(chatId)}`,
      // A `conversation.updated` event for this id invalidation (Task 7).
      providesTags: (_result, _error, { chatId }) => [{ type: "Conversation", id: chatId }],
    }),
    // One directory listing. Every listing of a project shares the `File` tag,
    // so one invalidation refetches all mounted directories.
    files: build.query<FilesResponse, { projectId: string; path: string }>({
      query: ({ projectId, path }) =>
        `projects/${encodeProject(projectId)}/files?path=${encodeURIComponent(path)}`,
      providesTags: (_result, _error, { projectId }) => [{ type: "File", id: projectId }],
      transformResponse: (response) => filesResponseSchema.parse(response),
    }),
    createDirectory: build.mutation<
      FileEntryResponse,
      { projectId: string; path: string; name: string }
    >({
      query: ({ projectId, path, name }) => ({
        url: `projects/${encodeProject(projectId)}/files/mkdir`,
        method: "POST",
        body: JSON.stringify({ path, name }),
      }),
      invalidatesTags: (_result, _error, { projectId }) => [{ type: "File", id: projectId }],
      transformResponse: (response) => fileEntryResponseSchema.parse(response),
    }),
    renameEntry: build.mutation<
      FileEntryResponse,
      { projectId: string; path: string; name: string }
    >({
      query: ({ projectId, path, name }) => ({
        url: `projects/${encodeProject(projectId)}/files/rename`,
        method: "POST",
        body: JSON.stringify({ path, name }),
      }),
      invalidatesTags: (_result, _error, { projectId }) => [{ type: "File", id: projectId }],
      transformResponse: (response) => fileEntryResponseSchema.parse(response),
    }),
    deleteEntry: build.mutation<void, { projectId: string; path: string }>({
      query: ({ projectId, path }) => ({
        url: `projects/${encodeProject(projectId)}/files?path=${encodeURIComponent(path)}`,
        method: "DELETE",
      }),
      invalidatesTags: (_result, _error, { projectId }) => [{ type: "File", id: projectId }],
    }),
  }),
});

// Every cached answer that lists a project's conversations, with the tag each
// is held under: the sidebar's count beside each project (`projects`, tagged
// Project/LIST), the sidebar's expanded list and the overview's count
// (`project`, tagged Project/<id>), and the overview's list (`conversations`,
// tagged ConversationList/<id>). A send that starts a conversation and a
// turn's end invalidate these, so the lists hold the conversation without a
// reload; a list with no subscriber at that moment applies the invalidation
// when it is next subscribed.
export function conversationListTags(
  projectId: string,
): TagDescription<"Project" | "ConversationList">[] {
  return [
    { type: "Project", id: "LIST" },
    { type: "Project", id: projectId },
    { type: "ConversationList", id: projectId },
  ];
}

export const {
  useLoginMutation,
  useSessionQuery,
  useMeQuery,
  useProjectsQuery,
  useProjectQuery,
  useProjectGitQuery,
  useProjectTimesQuery,
  useProjectAutomationsQuery,
  useCreateProjectMutation,
  useConversationsQuery,
  useConversationQuery,
  useFilesQuery,
  useCreateDirectoryMutation,
  useRenameEntryMutation,
  useDeleteEntryMutation,
} = deskApi;
