import { describe, expect, it } from "vitest";
import { insertMention, suggestMembers } from "./components/Mentions";

const members = [{ user_id: 1, username: "m.muster", display_name: "Max Muster" }, { user_id: 2, username: "eva", display_name: "Eva Beispiel" }];

describe("Erwähnungen", () => {
  it("schlägt nur beim angefangenen @ am Ende vor und setzt den Namen ein", () => {
    expect(suggestMembers("Bitte @m", members).map((m) => m.username)).toEqual(["m.muster"]);
    expect(suggestMembers("mail@e", members)).toEqual([]);
    expect(suggestMembers("@eva ", members)).toEqual([]);
    expect(insertMention("Bitte @ev", "eva")).toBe("Bitte @eva ");
  });
});