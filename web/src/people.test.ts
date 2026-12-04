import { describe, expect, it } from "vitest";
import { pickedPerson } from "./people";

const people = [
  { username: "mmuster", name: "Mara Muster", first: "Mara", last: "Muster", source: "ldap" },
  { username: "ohne", name: "", first: "", last: "", source: "app" },
];

describe("pickedPerson", () => {
  it("findet nur den vollständigen Vorschlag", () => {
    expect(pickedPerson(people, " mara muster ", "name")?.username).toBe("mmuster");
    expect(pickedPerson(people, "Mara", "name")).toBeUndefined();
    expect(pickedPerson(people, "MMuster", "username")?.last).toBe("Muster");
    expect(pickedPerson(people, "ohne", "name")?.username).toBe("ohne");
    expect(pickedPerson(people, "", "username")).toBeUndefined();
  });
});
