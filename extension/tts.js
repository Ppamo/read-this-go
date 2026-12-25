const TIMEOUT_MS = 60_000;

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

export async function synthesize(server, { text, voice, speed }, signal) {
  const response = await request(server, "/synthesize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice, length_scale: 1 / speed }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
  return response.blob();
}

export async function listVoices(server) {
  const response = await request(server, "/voices", { signal: AbortSignal.timeout(5_000) });
  return Object.keys(await response.json());
}

async function request(server, path, options) {
  let response;
  try {
    response = await fetch(server + path, options);
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error(`Cannot reach the TTS server at ${server}.`);
  }
  if (!response.ok) throw new Error(`The TTS server returned an error (${response.status}).`);
  return response;
}
