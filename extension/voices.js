import { DEFAULT_SERVER } from "./config.js";
import { listVoices } from "./tts.js";

/** Voices from the last successful load, so menus work before the server answers. */
export async function cachedVoices() {
  return (await chrome.storage.local.get({ voices: [] })).voices;
}

/** Reads the voices from the server and stores them; background.js then updates the menu. */
export async function refreshVoices() {
  const { server } = await chrome.storage.local.get({ server: DEFAULT_SERVER });
  const voices = await listVoices(server);
  await chrome.storage.local.set({ voices });
  return voices;
}

/** Such as "Spanish (Claude)". */
export function voiceLabel({ name, language_name }) {
  return `${language_name} (${name[0].toUpperCase()}${name.slice(1)})`;
}
