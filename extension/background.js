import { cachedVoices, refreshVoices, voiceLabel } from "./voices.js";

chrome.runtime.onInstalled.addListener(async () => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  await updateMenu();
  refreshVoices().catch(console.warn);
});

chrome.runtime.onStartup.addListener(() => refreshVoices().catch(console.warn));

chrome.storage.local.onChanged.addListener(({ voices }) => {
  if (voices) updateMenu();
});

// Updates run one after another: overlapping ones would create duplicate items.
let menuUpdate = Promise.resolve();
function updateMenu() {
  menuUpdate = menuUpdate.then(async () => {
    const voices = await cachedVoices();
    await chrome.contextMenus.removeAll();
    for (const voice of voices) {
      chrome.contextMenus.create({ id: voice.id, title: voiceLabel(voice), contexts: ["selection"] });
    }
  });
  return menuUpdate;
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  // Must run before any await: Chrome only allows it during the user's click.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);

  const text = (await readSelection(info, tab)) || info.selectionText;
  // The panel may still be loading, so hand the text over through storage.
  await chrome.storage.session.set({
    request: { id: crypto.randomUUID(), windowId: tab.windowId, voice: info.menuItemId, text },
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
