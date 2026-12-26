import type { Cell } from "../links.js";

const required = <T extends Element>(selector: string, type: new () => T): T => {
  const node = document.querySelector(selector);
  if (!(node instanceof type)) throw new TypeError(`no ${selector} element`);
  return node;
};
const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  txt?: Cell,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (cls !== "") node.setAttribute("class", cls);
  if (txt !== undefined && txt !== null) node.textContent = String(txt);
  return node;
};
// What a screen reader calls a control that has no text of its own.
const setLabel = (node: Element, label: string): void => {
  node.setAttribute("aria-label", label);
};
interface ButtonParts {
  readonly cls?: string;
  readonly text?: string;
  readonly title?: string;
  readonly run: (event: MouseEvent) => void;
}
const actionButton = ({ cls, run, text, title }: ButtonParts): HTMLButtonElement => {
  const button = element("button", cls, text);
  if (title !== undefined) button.title = title;
  button.addEventListener("click", run);
  return button;
};

const clear = <T extends Node>(node: T): T => {
  while (node.firstChild) node.firstChild.remove();
  return node;
};

// A view's reason for showing nothing, one word of it in bold, and what to do about it.
function blankView(parts: readonly (Node | string)[], hint?: string): HTMLDivElement {
  const blank = element("div", "blank");
  blank.append(...parts);
  if (hint !== undefined) blank.append(element("small", "", hint));
  return blank;
}

// A ring filled to a percentage, with the figure in its hole.
function progressRing(pct: number, ringStyle: string, holeStyle: string): HTMLDivElement {
  const ring = element("div", "ring");
  ring.style.cssText = ringStyle;
  const hole = element("i", "", `${String(pct)}%`);
  hole.style.cssText = holeStyle;
  ring.append(hole);
  return ring;
}

export { actionButton, blankView, clear, element, progressRing, required, setLabel };
