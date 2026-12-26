import { actionButton, clear, required } from "./dom.js";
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

// ---- yes or no ----
interface Choice {
  readonly title: string;
  readonly text: string;
  // What the button that goes ahead says
  readonly yes: string;
}

// Escape and cancel both mean no. The answer is there the moment the dialog closes, so a refresh
// cannot swap the board between the two.
async function isChosen({ text, title, yes }: Choice, no?: string): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const dialog = required("#sureDlg", HTMLDialogElement);
  const answerWith = (cls: string, answer: string, isYes: boolean): HTMLButtonElement =>
    actionButton({
      cls,
      run: () => {
        resolve(isYes);
        dialog.close();
      },
      text: answer,
    });
  required("#sureTitle", HTMLElement).textContent = title;
  required("#sureText", HTMLElement).textContent = text;
  const go = answerWith("ok", yes, true);
  const actions = clear(required("#sureActions", HTMLElement));
  if (no !== undefined) actions.append(answerWith("cancel", no, false));
  actions.append(go);
  dialog.addEventListener(
    "close",
    () => {
      resolve(false);
    },
    { once: true },
  );
  dialog.showModal();
  go.focus();
  return promise;
}

// One question at a time: a project switch asks once its save has failed, by when another question
// can be open, and an answer must not go to a question that took its place.
async function inTurn<T>(question: () => Promise<T>): Promise<T> {
  const before = state.asking;
  const answer = (async () => {
    await before;
    return question();
  })();
  state.asking = answer;
  return answer;
}

const isSure = async (choice: Choice): Promise<boolean> =>
  inTurn(async () => isChosen(choice, "cancel"));

const tell = async (title: string, text: string): Promise<void> => {
  await inTurn(async () => isChosen({ text, title, yes: "ok" }));
};

export { ask, isSure, tell };
