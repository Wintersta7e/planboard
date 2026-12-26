import { describe, expect, it } from "vitest";

import { canBeDone, isDone, openWork, stateCol } from "../src/app/states.js";
import type { Column, Row, Sheet } from "../src/types.js";

const select = (name: string, ...options: readonly string[]): Column => ({
  id: name.toLowerCase(),
  name,
  options: [...options],
  type: "select",
});

const sheet = (columns: readonly Column[], ...states: readonly Row[string][]): Sheet => ({
  columns: [...columns],
  id: "s",
  name: "Tasks",
  rows: states.map((state, index) => ({ id: `r${String(index)}`, state })),
});

const STATE = select("State", "backlog", "doing", "needs you", "done");

describe(isDone, () => {
  it.each(["done", "Done", "LIVE", "fixed", "playable", "wired"])("takes %s for done", (word) => {
    expect.hasAssertions();
    expect(isDone(word)).toBe(true);
  });

  it.each(["doing", "", undefined, true, 7])("takes %s for open", (value) => {
    expect.hasAssertions();
    expect(isDone(value)).toBe(false);
  });
});

describe(canBeDone, () => {
  it("needs a choice that means done", () => {
    expect.hasAssertions();
    expect(canBeDone(STATE)).toBe(true);
    expect(canBeDone(select("Severity", "low", "high"))).toBe(false);
    expect(canBeDone({ id: "x", name: "State", type: "select" })).toBe(false);
    expect(canBeDone(undefined)).toBe(false);
  });
});

describe(stateCol, () => {
  it.each<[string, string[], string | undefined]>([
    ["state before status", ["Type", "Status", "Build state"], "Build state"],
    ["status before severity", ["Severity", "Status"], "Status"],
    ["severity before any other", ["Type", "Severity"], "Severity"],
    ["art before any other", ["Type", "Art"], "Art"],
    ["day before any other", ["Type", "Day"], "Day"],
    ["else the first", ["Type", "Owner"], "Type"],
    ["none without a choice column", [], undefined],
  ])("prefers %s", (_label, names, expected) => {
    expect.hasAssertions();

    const columns = names.map((name) => select(name));

    expect(stateCol(sheet(columns))?.name).toBe(expected);
  });

  it("passes over a column of another type that is named state", () => {
    expect.hasAssertions();

    const status = select("Status");
    const text: Column = { id: "t", name: "State", type: "text" };

    expect(stateCol(sheet([text, status]))?.name).toBe("Status");
  });
});

describe(openWork, () => {
  it("counts what is not done, and what waits for the user", () => {
    expect.hasAssertions();

    const tasks = sheet([STATE], "backlog", "Needs You", "done", undefined);

    expect(openWork([tasks])).toStrictEqual({ needsYou: 1, open: 3 });
  });

  it("adds up the sheets, and counts nothing open where nothing can be done", () => {
    expect.hasAssertions();

    const levels = sheet([select("State", "easy", "needs you")], "easy", "needs you");
    const notes = sheet([], "backlog");

    const tasks = sheet([STATE], "doing");

    expect(openWork([tasks, levels, notes])).toStrictEqual({
      needsYou: 1,
      open: 1,
    });
  });
});
