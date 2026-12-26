import type { Cell } from "../links.js";
import { NEEDS_USER } from "../states.js";
import { isSet, textOr } from "./model.js";
import { present, state } from "./state.js";

interface Swatch {
  readonly bg: string;
  readonly fg: string;
  readonly bd: string;
  // For dots, stripes and edges: brighter than the text may be in the light theme.
  readonly mark: string;
}
// Read back from the stylesheet rather than re-deriving it, so the two cannot drift.
// Cached per render: swatch() is called once per cell.
const readTheme = (): void => {
  state.isDark =
    getComputedStyle(document.documentElement).getPropertyValue("--dark").trim() === "1";
};

/* ================= colour =================
   A select's value derives its own colour from its text, so the same word is the same
   colour in every sheet and the author never picks one. */
const FAINT = "var(--faint)";
const TEXT = "var(--text)";
const BLOCKED = "var(--block)";
const HUES: Readonly<Record<string, number>> = {
  blocked: 355,
  broken: 355,
  building: 40,
  crash: 355,
  dead: 355,
  doing: 40,
  done: 150,
  fixed: 150,
  fixing: 40,
  idea: 265,
  live: 150,
  nit: 220,
  none: 0,
  open: 355,
  partial: 40,
  planned: 265,
  playable: 150,
  "spec'd": 40,
  todo: 265,
  ugly: 45,
  weekday: 210,
  weekend: 300,
  wip: 40,
  wired: 150,
  wrong: 20,
};
// How a word without a hue of its own gets one, and how strong a colour made from one is.
const HUE_STEP = 31;
const FULL_CIRCLE = 360;
const SATURATION = 64;
const DARK_TEXT = { boost: 22, max: 85 };

const BAD = new Set(["open", "broken", "crash", "dead", "blocked", NEEDS_USER]);

const hueOf = (value: Cell): number => {
  const word = textOr(value, "").toLowerCase();
  // Own keys only: `in` also matches inherited names such as "constructor". Every own key
  // holds a number; the fallback only satisfies the index type.
  if (Object.hasOwn(HUES, word)) return HUES[word] ?? 0;
  let hue = 0;
  // Each character adds its first UTF-16 unit, so a character outside the BMP adds its high
  // surrogate: that is the colour such a value has always had.
  for (const ch of word)
    hue = (hue * HUE_STEP + present(ch.slice(0, 1).codePointAt(0))) % FULL_CIRCLE;
  return hue;
};
const swatch = (value: Cell): Swatch => {
  if (!isSet(value)) return { bd: "transparent", bg: "transparent", fg: FAINT, mark: FAINT };
  const hue = String(hueOf(value));
  const sat = HUES[String(value).toLowerCase()] === 0 ? 0 : SATURATION;
  const bright = `hsl(${hue} ${String(Math.min(DARK_TEXT.max, sat + DARK_TEXT.boost))}% 74%)`;
  return {
    bd: `hsl(${hue} ${String(sat)}% 50% / .38)`,
    bg: `hsl(${hue} ${String(sat)}% 50% / .16)`,
    // 25% keeps every hue at a contrast of 4.5 or more on its own tint; yellow needs it.
    fg: state.isDark ? bright : `hsl(${hue} ${String(sat)}% 25%)`,
    mark: state.isDark ? bright : `hsl(${hue} ${String(sat)}% 40%)`,
  };
};
const paint = (node: HTMLElement, value: Cell): Swatch => {
  const colours = swatch(value);
  node.style.background = colours.bg;
  node.style.color = colours.fg;
  node.style.borderColor = colours.bd;
  return colours;
};

export { BAD, BLOCKED, FAINT, TEXT, paint, readTheme, swatch };
