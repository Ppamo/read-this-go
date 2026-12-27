/** Reads the selected text at once. */
export const selection = {
  id: "selection",
  title: "Read in",
  contexts: ["selection"],

  async request(info, tab) {
    return { text: (await readSelection(info, tab)) || info.selectionText, tabId: tab.id, url: tab.url };
  },

  async *read({ text }) {
    if (text.trim()) yield { text };
  },
};

// info.selectionText loses line breaks, so ask the page for the selection.
// This fails on pages Chrome protects (PDF viewer, web store).
async function readSelection(info, tab) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [info.frameId ?? 0] },
      func: () => getSelection().toString(),
    });
    return result.result?.trim();
  } catch {
    return "";
  }
}
