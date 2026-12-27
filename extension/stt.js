import { request } from "./request.js";

/** Languages that the server recognizes. */
export const languages = [
  { id: "es-CL", name: "Spanish" },
  { id: "en-US", name: "English" },
];

const NAME = "STT";
const TIMEOUT = 20_000; // a little more than the server's own limit

/** Tells the server that a recording has started. Only a hint, so failures do not matter. */
export function announce(server, language) {
  request(NAME, server, `/v1/prepare?${new URLSearchParams({ language })}`, { method: "POST", timeout: TIMEOUT }).catch(() => {});
}

/** Returns the text of a WAV file, which is empty if nobody spoke. */
export async function transcribe(server, language, wav, signal) {
  const response = await request(NAME, server, `/v1/transcribe?${new URLSearchParams({ language })}`, {
    method: "POST",
    headers: { "Content-Type": "audio/wav" },
    body: wav,
    signal,
    timeout: TIMEOUT,
  });
  return (await response.json()).text;
}

export async function checkServer(server) {
  await request(NAME, server, "/health", { timeout: TIMEOUT, failure: "The STT server is not ready yet." });
}
