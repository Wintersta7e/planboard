const ID_LENGTH = 7;
const ID_BASE = 36;

/**
A new row id: seven base36 characters, each drawn from one random 32-bit word. The remainder
bias of a word over 36 is 4 in 2^32, too small to matter for an id.
*/
export const uid = (): string =>
  Array.from(crypto.getRandomValues(new Uint32Array(ID_LENGTH)), (word) =>
    (word % ID_BASE).toString(ID_BASE),
  ).join("");
