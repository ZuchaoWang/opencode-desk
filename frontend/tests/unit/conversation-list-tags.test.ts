import { describe, expect, it } from "vitest";
import { conversationListTags } from "../../src/api/deskApi";

describe("conversationListTags", () => {
  it("names the tag of every cached answer that lists a project's conversations", () => {
    expect(conversationListTags("Diabetes research")).toEqual([
      { type: "Project", id: "LIST" },
      { type: "Project", id: "Diabetes research" },
      { type: "ConversationList", id: "Diabetes research" },
    ]);
  });

  it("keeps the list tags beside the project's own tags per project", () => {
    expect(conversationListTags("statistics")).toEqual([
      { type: "Project", id: "LIST" },
      { type: "Project", id: "statistics" },
      { type: "ConversationList", id: "statistics" },
    ]);
  });
});
