import { modes } from "./modes/index.js";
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
    for (const mode of modes) {
      for (const voice of voices) {
        chrome.contextMenus.create({
          id: `${mode.id}:${voice.id}`,
          title: `${mode.title} ${voiceLabel(voice)}`,
          contexts: mode.contexts,
        });
      }
    }
  });
  return menuUpdate;
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  // Must run before any await: Chrome only allows it during the user's click.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);

  const [, modeId, voice] = info.menuItemId.match(/^(.*?):(.*)$/);
  const data = await modes.find(({ id }) => id === modeId).request(info, tab);
  // The panel may still be loading, so hand the request over through storage.
  await chrome.storage.session.set({
    request: { id: crypto.randomUUID(), windowId: tab.windowId, mode: modeId, voice, data: { ...data, title: tab.title } },
  });
});
