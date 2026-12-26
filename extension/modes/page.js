/** Reads a whole page, one paragraph at a time, and highlights the current one. */
export const page = {
  id: "page",
  title: "Read all in",
  contexts: ["page", "selection", "link", "image"],

  async request(info, tab) {
    return { tabId: tab.id };
  },

  async *read({ tabId }) {
    const port = await connect(tabId);
    const closed = new Promise((_, reject) => {
      port.onDisconnect.addListener(() => reject(new Error("The page was closed or changed.")));
    });
    closed.catch(() => {}); // it may close while nothing waits for an answer
    let answer;
    port.onMessage.addListener((segment) => answer(segment));

    try {
      while (true) {
        const segment = await Promise.race([closed, new Promise((resolve) => {
          answer = resolve;
          port.postMessage("next");
        })]);
        if (!segment) return;
        yield segment;
      }
    } finally {
      port.disconnect(); // the page then removes the highlight
    }
  },
};

/** Runs page-content.js in the tab and returns the port that it opens. */
async function connect(tabId) {
  let onConnect;
  const connected = new Promise((resolve) => {
    onConnect = (port) => {
      if (port.name === "read-this-page" && port.sender.tab?.id === tabId) resolve(port);
    };
  });
  chrome.runtime.onConnect.addListener(onConnect);
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["modes/page-content.css"] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ["modes/page-content.js"] });
    return await connected;
  } catch {
    throw new Error("The browser does not allow reading this page.");
  } finally {
    chrome.runtime.onConnect.removeListener(onConnect);
  }
}
