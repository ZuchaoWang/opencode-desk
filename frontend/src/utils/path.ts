// URL builders for the hash router. Router paths are relative to `#/`, so the
// app mounts under any prefix without server rewrite rules.

const encode = (segment: string): string => encodeURIComponent(segment);

export function projectPath(projectId: string): string {
  return `/projects/${encode(projectId)}`;
}

export function projectFilesPath(projectId: string): string {
  return `${projectPath(projectId)}/files`;
}

export function projectStatusPath(projectId: string): string {
  return `${projectPath(projectId)}/status`;
}

// A project-relative path keeps its separators; every filename segment is
// percent-encoded, as on a conversation's preview route.
export function projectPreviewPath(projectId: string, relativePath: string): string {
  const encoded = relativePath.split("/").map(encode).join("/");
  return `${projectFilesPath(projectId)}/${encoded}`;
}

export function newChatPath(projectId: string): string {
  return `${projectPath(projectId)}/new-chat`;
}

export function chatPath(projectId: string, chatId: string): string {
  return `${projectPath(projectId)}/chats/${encode(chatId)}`;
}

export function filesPath(projectId: string, chatId: string): string {
  return `${chatPath(projectId, chatId)}/files`;
}

export function statusPath(projectId: string, chatId: string): string {
  return `${chatPath(projectId, chatId)}/status`;
}

// A project-relative path keeps its separators; every filename segment is
// percent-encoded. The backend decodes and authorizes the result again.
export function previewPath(projectId: string, chatId: string, relativePath: string): string {
  const encoded = relativePath.split("/").map(encode).join("/");
  return `${filesPath(projectId, chatId)}/${encoded}`;
}

// Decodes the segments of a preview route. A segment that is not valid percent
// encoding stays as the browser sent it.
export function parseRelativePath(segments: readonly string[]): string[] {
  return segments.map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  });
}

// --- route parsing ----------------------------------------------------------
//
// The layout and header need to know which page is open without re-matching
// React Router's tree. Routes stay in one place (app/routes.tsx); this parser
// mirrors the same table for layout decisions.

export type PanelView = "chat" | "files" | "status" | "preview";

export type AppRoute =
  | { kind: "home" }
  | { kind: "login" }
  | { kind: "new-project" }
  | { kind: "settings" }
  | {
      kind: "project";
      projectId: string;
      panel: "overview" | "files" | "status" | "preview";
      previewPath: string | null;
    }
  | { kind: "new-chat"; projectId: string }
  | {
      kind: "conversation";
      projectId: string;
      chatId: string;
      panel: PanelView;
      previewPath: string | null;
    }
  | { kind: "unknown" };

function decode(segment: string | undefined): string | null {
  if (segment === undefined || segment === "") return null;
  const [decoded] = parseRelativePath([segment]);
  return decoded ?? null;
}

export function parseAppRoute(pathname: string): AppRoute {
  const parts = pathname.split("/").filter((part) => part !== "");
  const [first, second, third, fourth, ...rest] = parts;

  if (first === undefined) return { kind: "home" };
  if (first === "login") return { kind: "login" };
  if (first === "settings") return { kind: "settings" };
  if (first === "new-project") return { kind: "new-project" };
  if (first !== "projects") return { kind: "unknown" };

  const projectId = decode(second);
  if (projectId === null) return { kind: "unknown" };
  if (third === undefined) {
    return { kind: "project", projectId, panel: "overview", previewPath: null };
  }

  if (third === "status") {
    if (parts.length !== 3) return { kind: "unknown" };
    return { kind: "project", projectId, panel: "status", previewPath: null };
  }

  if (third === "files") {
    const pathSegments = parts.slice(3);
    if (pathSegments.length === 0) {
      return { kind: "project", projectId, panel: "files", previewPath: null };
    }
    return {
      kind: "project",
      projectId,
      panel: "preview",
      previewPath: parseRelativePath(pathSegments).join("/"),
    };
  }

  if (third === "new-chat" && rest.length === 0) {
    return { kind: "new-chat", projectId };
  }

  if (third !== "chats") return { kind: "unknown" };
  const chatId = decode(fourth);
  if (chatId === null) return { kind: "unknown" };
  if (rest.length === 0) {
    return { kind: "conversation", projectId, chatId, panel: "chat", previewPath: null };
  }

  const [panelName, ...pathSegments] = rest;
  if (panelName === "status" && pathSegments.length === 0) {
    return { kind: "conversation", projectId, chatId, panel: "status", previewPath: null };
  }
  if (panelName === "files") {
    if (pathSegments.length === 0) {
      return { kind: "conversation", projectId, chatId, panel: "files", previewPath: null };
    }
    return {
      kind: "conversation",
      projectId,
      chatId,
      panel: "preview",
      previewPath: parseRelativePath(pathSegments).join("/"),
    };
  }
  return { kind: "unknown" };
}
