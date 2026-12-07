import { describe, expect, it } from "vitest";
import { downloadErrorText, downloadFeedback, previewFeedback } from "../../src/utils/file-errors";

describe("downloadFeedback", () => {
  it("treats a rejected token as the end of the session", () => {
    expect(downloadFeedback(401)).toBe("session");
  });

  it("answers not_found for a missing file", () => {
    expect(downloadFeedback(404)).toBe("not_found");
  });

  it("answers retry for every other failure", () => {
    expect(downloadFeedback(403)).toBe("retry");
    expect(downloadFeedback(500)).toBe("retry");
    expect(downloadFeedback(0)).toBe("retry");
  });
});

describe("downloadErrorText", () => {
  it("keeps the server's sentence for a file that is gone", () => {
    expect(downloadErrorText(404, "No such file: report.pdf", "retry")).toBe(
      "No such file: report.pdf",
    );
  });

  it("falls back when the server sent no sentence", () => {
    expect(downloadErrorText(404, null, "retry")).toBe("retry");
  });

  it("falls back for every other failure, whatever the server said", () => {
    expect(downloadErrorText(500, "the disk is offline", "retry")).toBe("retry");
    expect(downloadErrorText(0, null, "retry")).toBe("retry");
  });
});

describe("previewFeedback", () => {
  it("marks a missing file as not found with its own sentence", () => {
    expect(previewFeedback(404)).toEqual({ notFound: true, useServerMessage: true });
  });

  it("keeps the generic sentence for the preview route's own failures", () => {
    expect(previewFeedback(415)).toEqual({ notFound: false, useServerMessage: false });
    expect(previewFeedback(422)).toEqual({ notFound: false, useServerMessage: false });
    expect(previewFeedback(500)).toEqual({ notFound: false, useServerMessage: false });
    expect(previewFeedback(503)).toEqual({ notFound: false, useServerMessage: false });
  });

  it("keeps the server's sentence for other errors", () => {
    expect(previewFeedback(403)).toEqual({ notFound: false, useServerMessage: true });
    expect(previewFeedback(0)).toEqual({ notFound: false, useServerMessage: true });
  });
});
