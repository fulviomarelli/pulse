import { describe, expect, it } from "vitest";
import { deleteMemory, listActiveMemories, putMemory } from "./memory";
import { freshDb, USER } from "../testing";

describe("coach memory", () => {
  it("stores, filters expired, supersedes and restores on delete", async () => {
    const db = await freshDb();
    const m1 = await putMemory(db, USER, { text: "Left knee soreness", category: "injury", sourceDay: "2026-12-01" }, 1000);
    await putMemory(db, USER, { text: "Cold this week", category: "condition", sourceDay: "2026-12-01", expiresDay: "2026-12-05" }, 1010);
    expect((await listActiveMemories(db, USER, "2026-12-04"))).toHaveLength(2);
    expect((await listActiveMemories(db, USER, "2026-12-10"))).toHaveLength(1);

    const m3 = await putMemory(db, USER, { text: "Left knee recovered", category: "injury", sourceDay: "2026-12-15", supersedesId: m1.id }, 1020);
    expect((await listActiveMemories(db, USER, "2026-12-16")).map((m) => m.id)).toEqual([m3.id]);

    // Deleting m3 restores m1 (undo).
    expect(await deleteMemory(db, USER, m3.id, 1030)).toBe(true);
    expect((await listActiveMemories(db, USER, "2026-12-16")).map((m) => m.id)).toEqual([m1.id]);
  });
});
