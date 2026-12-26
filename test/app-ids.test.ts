import { afterEach, describe, expect, it, vi } from "vitest";

import { uid } from "../src/app/ids.js";

describe(uid, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("maps the random words it is given to one id", () => {
    expect.hasAssertions();

    const words = [0, 1, 10, 35, 36, 71, 1000];
    vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => {
      if (array instanceof Uint32Array) array.set(words);
      return array;
    });

    expect(uid()).toBe("01az0zs");
  });

  it("gives 1,000 distinct seven-character base36 ids", () => {
    expect.hasAssertions();

    const ids = Array.from({ length: 1000 }, () => uid());

    for (const id of ids) expect(id).toMatch(/^[\da-z]{7}$/v);

    const distinct = new Set(ids);

    expect(distinct.size).toBe(1000);
  });
});
