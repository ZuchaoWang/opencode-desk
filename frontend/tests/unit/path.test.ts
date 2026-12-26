import { describe, expect, it } from "vitest";
import { newClientId } from "../../src/utils/ids";
import {
  type AppRoute,
  chatPath,
  filesPath,
  parseAppRoute,
  parseRelativePath,
  previewPath,
  projectFilesPath,
  projectPath,
  projectPreviewPath,
  projectStatusPath,
  statusPath,
} from "../../src/utils/path";

describe("project and conversation paths", () => {
  it("builds the project path with the id encoded", () => {
    expect(projectPath("default")).toBe("/projects/default");
    expect(projectPath("Diabetes research")).toBe("/projects/Diabetes%20research");
  });

  it("builds conversation paths from encoded segments", () => {
    expect(chatPath("Diabetes research", "ses_abc12345")).toBe(
      "/projects/Diabetes%20research/chats/ses_abc12345",
    );
    expect(filesPath("p", "c")).toBe("/projects/p/chats/c/files");
    expect(statusPath("p", "c")).toBe("/projects/p/chats/c/status");
  });

  it("builds project panel paths from encoded segments", () => {
    expect(projectFilesPath("Diabetes research")).toBe("/projects/Diabetes%20research/files");
    expect(projectStatusPath("p")).toBe("/projects/p/status");
    expect(projectPreviewPath("p", "a b/中.pdf")).toBe("/projects/p/files/a%20b/%E4%B8%AD.pdf");
    expect(projectPreviewPath("p", "notes/today.md")).toBe("/projects/p/files/notes/today.md");
  });
});

describe("previewPath", () => {
  it("encodes every relative path segment", () => {
    expect(previewPath("p", "c", "a b/中.pdf")).toBe(
      "/projects/p/chats/c/files/a%20b/%E4%B8%AD.pdf",
    );
  });

  it("keeps path separators as separators", () => {
    expect(previewPath("p", "c", "notes/today.md")).toBe(
      "/projects/p/chats/c/files/notes/today.md",
    );
  });
});

describe("parseRelativePath", () => {
  it("decodes percent-encoded segments", () => {
    expect(parseRelativePath(["a%20b", "%E4%B8%AD.pdf"])).toEqual(["a b", "中.pdf"]);
  });

  it("keeps a segment that is not valid percent encoding", () => {
    expect(parseRelativePath(["100%", "ok"])).toEqual(["100%", "ok"]);
  });
});

describe("newClientId", () => {
  it("uses the ses_ prefix for sessions and 22 id characters", () => {
    const id = newClientId("ses");
    expect(id).toMatch(/^ses_[A-Za-z0-9]{22}$/);
  });

  it("uses the msg_ prefix for messages", () => {
    expect(newClientId("msg")).toMatch(/^msg_[A-Za-z0-9]{22}$/);
  });

  it("does not repeat ids", () => {
    const ids = new Set(Array.from({ length: 200 }, () => newClientId("ses")));
    expect(ids.size).toBe(200);
  });
});

describe("parseAppRoute", () => {
  const cases: { path: string; expected: AppRoute }[] = [
    { path: "/login", expected: { kind: "login" } },
    { path: "/", expected: { kind: "home" } },
    { path: "/new-project", expected: { kind: "new-project" } },
    { path: "/settings", expected: { kind: "settings" } },
    {
      path: "/projects/Diabetes%20research",
      expected: {
        kind: "project",
        projectId: "Diabetes research",
        panel: "overview",
        previewPath: null,
      },
    },
    {
      path: "/projects/p/files",
      expected: { kind: "project", projectId: "p", panel: "files", previewPath: null },
    },
    {
      path: "/projects/p/status",
      expected: { kind: "project", projectId: "p", panel: "status", previewPath: null },
    },
    {
      path: "/projects/p/files/a%20b/report.pdf",
      expected: {
        kind: "project",
        projectId: "p",
        panel: "preview",
        previewPath: "a b/report.pdf",
      },
    },
    { path: "/projects/p/elsewhere", expected: { kind: "unknown" } },
    { path: "/projects/p/status/extra", expected: { kind: "unknown" } },
    {
      path: "/projects/p/new-chat",
      expected: { kind: "new-chat", projectId: "p" },
    },
    {
      path: "/projects/p/chats/ses_abc12345",
      expected: {
        kind: "conversation",
        projectId: "p",
        chatId: "ses_abc12345",
        panel: "chat",
        previewPath: null,
      },
    },
    {
      path: "/projects/p/chats/ses_abc12345/files",
      expected: {
        kind: "conversation",
        projectId: "p",
        chatId: "ses_abc12345",
        panel: "files",
        previewPath: null,
      },
    },
    {
      path: "/projects/p/chats/ses_abc12345/status",
      expected: {
        kind: "conversation",
        projectId: "p",
        chatId: "ses_abc12345",
        panel: "status",
        previewPath: null,
      },
    },
    {
      path: "/projects/p/chats/ses_abc12345/files/a%20b/report.pdf",
      expected: {
        kind: "conversation",
        projectId: "p",
        chatId: "ses_abc12345",
        panel: "preview",
        previewPath: "a b/report.pdf",
      },
    },
    { path: "/projects", expected: { kind: "unknown" } },
    { path: "/nonsense/deep", expected: { kind: "unknown" } },
  ];

  for (const { path, expected } of cases) {
    it(`parses ${path}`, () => {
      expect(parseAppRoute(path)).toEqual(expected);
    });
  }
});
