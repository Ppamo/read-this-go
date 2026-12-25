import { LANGUAGES } from "./config.js";

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  for (const { id, label } of LANGUAGES) {
    chrome.contextMenus.create({ id, title: label, contexts: ["selection"] });
  }
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  // Must run before any await: Chrome only allows it during the user's click.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);

  const text = (await readSelection(info, tab)) || info.selectionText;
  // The panel may still be loading, so hand the text over through storage.
  await chrome.storage.session.set({
    request: { id: crypto.randomUUID(), windowId: tab.windowId, lang: info.menuItemId, text },
  });
});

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
