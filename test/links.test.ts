import { describe, expect, it } from "vitest";

import { linksTo, linkText, primaryText, settleRename } from "../src/app/links.js";
import type { Column, Row, Sheet } from "../src/types.js";

const makeSheet = (id: string, columns: readonly Column[], rows: readonly Row[]): Sheet => ({
  columns: [...columns],
  id,
  name: id,
  rows: [...rows],
});

const name: Column = { id: "name", name: "Name", type: "text" };
const linkTo = (target: string, id = target): Column => ({
  id,
  name: id,
  ref: target,
  type: "ref",
});

// Places are named by text, visits by a link to a place, and diary pages by a link to a visit.
const makeSheets = (): { diary: Sheet; places: Sheet; sheets: Sheet[]; visits: Sheet } => {
  const places = makeSheet(
    "places",
    [name, linkTo("places", "near")],
    [
      { id: "p1", name: "Harbour" },
      { id: "p2", name: "Mill", near: "Harbour" },
    ],
  );
  const visits = makeSheet(
    "visits",
    [linkTo("places"), { id: "note", name: "Note", type: "text" }],
    [
      { id: "v1", note: "Harbour", places: "Harbour" },
      { id: "v2", places: "Mill" },
    ],
  );
  const diary = makeSheet(
    "diary",
    [name, linkTo("visits")],
    [{ id: "d1", name: "Harbour", visits: "Harbour" }],
  );
  return { diary, places, sheets: [places, visits, diary], visits };
};

const rename = (sheets: readonly Sheet[], sheet: Sheet, to: Row[string]): number => {
  const [row = { id: "" }] = sheet.rows;
  const col = primaryText(sheet) ?? name;
  const from = row[col.id];
  row[col.id] = to;
  return settleRename(sheets, { col, from, row, sheet });
};

describe(settleRename, () => {
  it("follows the links, and the links to rows that are named by one", () => {
    expect.hasAssertions();

    const { diary, places, sheets, visits } = makeSheets();

    expect(rename(sheets, places, "Port")).toBe(0);
    expect(places.rows).toStrictEqual([
      { id: "p1", name: "Port" },
      { id: "p2", name: "Mill", near: "Port" },
    ]);
    // A text that merely reads the same is no link.
    expect(visits.rows).toStrictEqual([
      { id: "v1", note: "Harbour", places: "Port" },
      { id: "v2", places: "Mill" },
    ]);
    expect(diary.rows).toStrictEqual([{ id: "d1", name: "Harbour", visits: "Port" }]);
  });

  it("stops at a sheet whose rows are not named by the link", () => {
    expect.hasAssertions();

    const { diary, sheets, visits } = makeSheets();
    const pages = makeSheet("pages", [linkTo("diary")], [{ diary: "Harbour", id: "x1" }]);
    rename([...sheets, pages], visits, "Port");

    expect(diary.rows).toStrictEqual([{ id: "d1", name: "Harbour", visits: "Port" }]);
    expect(pages.rows).toStrictEqual([{ diary: "Harbour", id: "x1" }]);
  });

  it("comes to an end where two sheets are named by each other", () => {
    expect.hasAssertions();

    const left = makeSheet("left", [linkTo("right")], [{ id: "a", right: "One" }]);
    const right = makeSheet("right", [linkTo("left")], [{ id: "b", left: "One" }]);

    expect(rename([left, right], left, "Two")).toBe(0);
    expect(right.rows).toStrictEqual([{ id: "b", left: "Two" }]);
  });

  it.each([
    ["the same name", "Harbour"],
    ["no name", ""],
  ])("moves nothing for %s", (_, to) => {
    expect.hasAssertions();

    const { places, sheets, visits } = makeSheets();

    expect(rename(sheets, places, to)).toBe(0);
    expect(visits.rows[0]?.["places"]).toBe("Harbour");
  });

  it("does not adopt empty links for a row that had no name", () => {
    expect.hasAssertions();

    const { places, sheets, visits } = makeSheets();
    places.rows = [{ id: "p0" }, ...places.rows];
    visits.rows.push({ id: "v3", places: "" });

    expect(rename(sheets, places, "New")).toBe(0);
    expect(visits.rows.at(-1)).toStrictEqual({ id: "v3", places: "" });
  });

  it("counts the links it leaves while another row has the old name", () => {
    expect.hasAssertions();

    const { places, sheets, visits } = makeSheets();
    places.rows.push({ id: "p3", name: "Harbour" });

    expect(rename(sheets, places, "Port")).toBe(2);
    expect(visits.rows[0]?.["places"]).toBe("Harbour");
  });

  it("finds the links to a number, which are saved as text", () => {
    expect.hasAssertions();

    const days = makeSheet("days", [{ id: "n", name: "Day", type: "number" }], [{ id: "a", n: 1 }]);
    const events = makeSheet("events", [name, linkTo("days")], [{ days: "1", id: "e", name: "x" }]);
    rename([days, events], days, 2);

    expect(events.rows).toStrictEqual([{ days: "2", id: "e", name: "x" }]);
  });
});

describe(linksTo, () => {
  it("counts per link column and leaves out those with none", () => {
    expect.hasAssertions();

    const { places, sheets, visits } = makeSheets();

    expect(linksTo(sheets, places, "Harbour")).toStrictEqual([
      { count: 1, other: places },
      { count: 1, other: visits },
    ]);
    expect(linksTo(sheets, places, "Mill")).toStrictEqual([{ count: 1, other: visits }]);
    expect(linksTo(sheets, places, undefined)).toStrictEqual([]);
  });
});

describe(primaryText, () => {
  it.each([
    [["number", "text", "ref"], 1],
    [["check", "ref", "text"], 1],
    [["number", "check"], 0],
  ] as const)("of %j is number %i", (types, index) => {
    expect.hasAssertions();

    const columns = types.map((type) => ({ id: type, name: type, type }));

    expect(primaryText(makeSheet("s", columns, []))).toBe(columns[index]);
  });

  it("is missing from a sheet without columns", () => {
    expect.hasAssertions();
    expect(primaryText(makeSheet("s", [], []))).toBeUndefined();
    expect(linkText(undefined)).toBe("");
  });
});
