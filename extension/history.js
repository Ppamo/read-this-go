// The last questions and their answers, the oldest first, so that the next
// question can follow from them. They are only in memory: they outlive the side
// panel, but not the browser. The panels of all the windows share them.
export const MAX_REMEMBERED = 20;
const MAX_CHARACTERS = 20_000; // in total, the limit of the server that answers

/** Returns a list of { question, answer }. */
export async function load() {
  return (await chrome.storage.session.get({ history: [] })).history;
}

/** Adds a question and its answer, and keeps the last `count`. */
export async function remember(question, answer, count) {
  await save([...(await load()), { question, answer }], count);
}

/** Forgets all but the last `count`. */
export async function keep(count) {
  await save(await load(), count);
}

/** Calls `changed` with the list each time it changes, in any window. */
export function watch(changed) {
  chrome.storage.session.onChanged.addListener(({ history }) => {
    if (history) changed(history.newValue ?? []);
  });
}

async function save(history, count) {
  let first = Math.max(0, history.length - count);
  const size = () => history.slice(first).reduce((sum, { question, answer }) => sum + question.length + answer.length, 0);
  while (size() > MAX_CHARACTERS) first++;
  await chrome.storage.session.set({ history: history.slice(first) });
}
