import { describe, expect, it } from "vitest";
import { openPathAfterRemove, openPathAfterRename } from "../../src/utils/open-path";

describe("openPathAfterRemove", () => {
  it("clears the preview of the deleted file", () => {
    expect(openPathAfterRemove("notes.md", "notes.md")).toBeNull();
  });

  it("clears a preview under a deleted directory", () => {
    expect(openPathAfterRemove("references/clinical.csv", "references")).toBeNull();
    expect(openPathAfterRemove("references/deep/a.csv", "references")).toBeNull();
  });

  it("leaves a preview of an unrelated file open", () => {
    expect(openPathAfterRemove("references/clinical.csv", "data.csv")).toBe(
      "references/clinical.csv",
    );
    expect(openPathAfterRemove("notes.md", "output")).toBe("notes.md");
  });

  it("does not confuse a name that merely shares a prefix", () => {
    expect(openPathAfterRemove("data2/x.csv", "data")).toBe("data2/x.csv");
    expect(openPathAfterRemove("data.csv", "data")).toBe("data.csv");
  });

  it("keeps a closed preview closed", () => {
    expect(openPathAfterRemove(null, "notes.md")).toBeNull();
  });
});

describe("openPathAfterRename", () => {
  it("follows the rename of the open file", () => {
    expect(openPathAfterRename("notes.md", "notes.md", "journal.md")).toBe("journal.md");
    expect(openPathAfterRename("docs/readme.md", "docs/readme.md", "guide.md")).toBe(
      "docs/guide.md",
    );
  });

  it("follows the rename of an open parent directory", () => {
    expect(openPathAfterRename("references/clinical.csv", "references", "sources")).toBe(
      "sources/clinical.csv",
    );
    expect(openPathAfterRename("references/deep/a.csv", "references", "sources")).toBe(
      "sources/deep/a.csv",
    );
  });

  it("leaves a preview of an unrelated file alone", () => {
    expect(openPathAfterRename("data.csv", "notes.md", "journal.md")).toBe("data.csv");
    expect(openPathAfterRename("data2/x.csv", "data", "sources")).toBe("data2/x.csv");
  });

  it("keeps a closed preview closed", () => {
    expect(openPathAfterRename(null, "notes.md", "journal.md")).toBeNull();
  });
});
