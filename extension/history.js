// The questions that were answered, the oldest first, as { id, question, answer,
// complete, about }. They are only in memory: they outlive the side panel, but
// not the browser. The panels of all the windows share them.
export const MAX_REMEMBERED = 20;
const MAX_KEPT = 50;
const MAX_CHARACTERS = 20_000; // in what is sent, the limit of the server that answers

export async function load() {
  return (await chrome.storage.session.get({ history: [] })).history;
}

/** Adds a message, and returns all of them. */
export async function add(message) {
  const history = [...(await load()), message].slice(-MAX_KEPT);
  await chrome.storage.session.set({ history });
  return history;
}

export async function clear() {
  await chrome.storage.session.remove("history");
}

/** Calls `changed` when they change, in any window. */
export function watch(changed) {
  chrome.storage.session.onChanged.addListener(({ history }) => {
    if (history) changed();
  });
}

/** The messages to send with a question, so that it can follow from them: the last `count`, if they fit. */
export function remembered(history, count) {
  let first = Math.max(0, history.length - count);
  const size = () => history.slice(first).reduce((sum, { question, answer }) => sum + question.length + answer.length, 0);
  while (size() > MAX_CHARACTERS) first++;
  return history.slice(first);
}
