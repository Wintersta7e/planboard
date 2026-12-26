import { palItems } from "./commands.js";
import { clear, element, required } from "./dom.js";
import { state } from "./state.js";

function drawPalette(): void {
  const items = palItems();
  if (state.palIndex >= items.length) state.palIndex = 0;
  const box = clear(required("#palList", HTMLElement));
  if (items.length === 0) {
    box.append(element("div", "none", "no matches"));
    return;
  }
  for (const [index, it] of items.entries()) {
    const button = element("button", index === state.palIndex ? "on" : "");
    button.append(element("span", "icon", it.icon));
    button.append(element("span", "lbl", it.label));
    button.append(element("span", "hint", it.hint));
    button.addEventListener("click", () => {
      required("#palDlg", HTMLDialogElement).close();
      it.run();
    });
    box.append(button);
  }
  box.querySelector(".on")?.scrollIntoView({ block: "nearest" });
}

function openPalette(): void {
  // It lists the board's commands and rows, so it waits until the board loads
  if (!state.board) return;
  state.palIndex = 0;
  required("#palQ", HTMLInputElement).value = "";
  drawPalette();
  required("#palDlg", HTMLDialogElement).showModal();
  required("#palQ", HTMLInputElement).focus();
}
required("#palQ", HTMLInputElement).addEventListener("input", () => {
  state.palIndex = 0;
  drawPalette();
});
required("#palQ", HTMLInputElement).addEventListener("keydown", (event) => {
  // The key belongs to the input method
  if (event.isComposing) return;
  const items = palItems();
  switch (event.key) {
    case "ArrowDown": {
      event.preventDefault();
      state.palIndex = Math.min(state.palIndex + 1, items.length - 1);
      drawPalette();
      break;
    }
    case "ArrowUp": {
      event.preventDefault();
      state.palIndex = Math.max(state.palIndex - 1, 0);
      drawPalette();
      break;
    }
    case "Enter": {
      event.preventDefault();
      const it = items[state.palIndex];
      if (!it) return;
      required("#palDlg", HTMLDialogElement).close();
      it.run();
      break;
    }
    // No default
  }
});

export { openPalette };
