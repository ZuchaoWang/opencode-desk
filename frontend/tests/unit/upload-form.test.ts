import { describe, expect, it } from "vitest";
import { buildUploadForm } from "../../src/api/deskApi";

describe("buildUploadForm", () => {
  it("sends every file under the field name the backend reads", () => {
    const form = buildUploadForm([
      new File(["one"], "a.txt", { type: "text/plain" }),
      new File(["two"], "b.csv", { type: "text/csv" }),
    ]);
    const files = form.getAll("files");
    expect(files).toHaveLength(2);
    expect(files.map((file) => (file as File).name)).toEqual(["a.txt", "b.csv"]);
  });

  it("carries the file content", () => {
    const form = buildUploadForm([new File(["hello"], "greeting.txt")]);
    const file = form.get("files") as File;
    expect(file.size).toBe(5);
  });

  it("leaves other field names unused", () => {
    const form = buildUploadForm([new File(["x"], "x.bin")]);
    expect(Array.from(form.keys())).toEqual(["files"]);
  });
});
