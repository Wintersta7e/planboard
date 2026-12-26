import { required } from "./dom.js";
import { state } from "./state.js";

// ---- prompt ----
const PROMPT_FIELD = "#promptVal";
const PROMPT_DIALOG = "#promptDlg";

interface Question {
  readonly title: string;
  readonly value?: string;
  readonly hint?: string;
  readonly done: (answer: string) => void;
}
function ask({ done, hint = "", title, value = "" }: Question): void {
  state.promptDone = done;
  required("#promptTitle", HTMLElement).textContent = title;
  required(PROMPT_FIELD, HTMLInputElement).value = value;
  required("#promptHint", HTMLElement).textContent = hint;
  required(PROMPT_DIALOG, HTMLDialogElement).showModal();
  required(PROMPT_FIELD, HTMLInputElement).select();
}

const okPrompt = (): void => {
  const answer = required(PROMPT_FIELD, HTMLInputElement).value.trim();
  required(PROMPT_DIALOG, HTMLDialogElement).close();
  if (answer && state.promptDone) state.promptDone(answer);
  state.promptDone = undefined;
};
required("#promptOk", HTMLElement).addEventListener("click", okPrompt);
required("#promptCancel", HTMLElement).addEventListener("click", () => {
  required(PROMPT_DIALOG, HTMLDialogElement).close();
});
required(PROMPT_FIELD, HTMLInputElement).addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  okPrompt();
});

export { ask };
