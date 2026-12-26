/** Returns the origin of a server address, or throws if it is not valid. */
export function parseServer(input) {
  const value = input.trim();
  const url = new URL(/^https?:\/\//i.test(value) ? value : `http://${value}`);
  return url.origin;
}

/** Match pattern for host permissions; patterns without a port cover all ports. */
export function hostPattern(server) {
  const { protocol, hostname } = new URL(server);
  return `${protocol}//${hostname}/*`;
}

/** Address of the audio of a text, which the server sends as it generates it. */
export function speechUrl(server, voice, text) {
  return `${server}/speech?${new URLSearchParams({ voice, text })}`;
}

export async function listVoices(server) {
  let response;
  try {
    response = await fetch(`${server}/voices`, { signal: AbortSignal.timeout(5_000) });
  } catch {
    throw new Error(`Cannot reach the TTS server at ${server}.`);
  }
  if (!response.ok) throw new Error(`The TTS server returned an error (${response.status}).`);
  return response.json();
}
