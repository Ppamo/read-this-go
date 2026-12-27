/** Languages that the server recognizes. */
export const languages = [
  { id: "es-CL", name: "Spanish" },
  { id: "en-US", name: "English" },
];

const TIMEOUT = 20_000; // a little more than the server's own limit

/** Tells the server that a recording has started. Only a hint, so failures do not matter. */
export function announce(server, language) {
  request(server, `/v1/prepare?${new URLSearchParams({ language })}`, { method: "POST" }).catch(() => {});
}

/** Returns the text of a WAV file, which is empty if nobody spoke. */
export async function transcribe(server, language, wav, signal) {
  const response = await request(server, `/v1/transcribe?${new URLSearchParams({ language })}`, {
    method: "POST",
    headers: { "Content-Type": "audio/wav" },
    body: wav,
    signal,
  });
  return (await response.json()).text;
}

export async function checkServer(server) {
  await request(server, "/health", {}, "The STT server is not ready yet.");
}

async function request(server, path, { signal, ...options }, failure) {
  const signals = [AbortSignal.timeout(TIMEOUT)];
  if (signal) signals.push(signal);
  let response;
  try {
    response = await fetch(server + path, { ...options, signal: AbortSignal.any(signals) });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(`Cannot reach the STT server at ${server}.`);
  }
  if (response.ok) return response;
  const { message } = await response.json().catch(() => ({}));
  throw new Error(failure ?? message ?? `The STT server returned an error (${response.status}).`);
}
