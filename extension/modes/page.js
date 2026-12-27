/**
 * Reads a page from the paragraph that was right-clicked, one paragraph at a
 * time, and highlights the current one. page-content.js does the work in the page.
 */
export const page = {
  id: "page",
  title: "Read from here in",
  contexts: ["page", "selection", "link", "image"],

  async request(info, tab) {
    return { tabId: tab.id, frameId: info.frameId ?? 0, url: tab.url };
  },

  async *read({ tabId, frameId }) {
    const port = chrome.tabs.connect(tabId, { frameId, name: "read-this-page" });
    let answered = false;
    const closed = new Promise((_, reject) => {
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError; // reading it keeps Chrome from logging it
        reject(new Error(answered
          ? "The page was closed or changed."
          : "This page cannot be read. If it was open before the extension was installed or updated, reload it."));
      });
    });
    closed.catch(() => {}); // it may close while nothing waits for an answer
    let answer;
    let direction = "next";
    port.onMessage.addListener((segment) => {
      answered = true;
      answer(segment);
    });

    try {
      while (true) {
        const segment = await Promise.race([closed, new Promise((resolve) => {
          answer = resolve;
          port.postMessage(direction);
        })]);
        if (!segment) return;
        direction = yield segment;
      }
    } finally {
      port.disconnect(); // the page then removes the highlight
    }
  },
};
