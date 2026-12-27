/**
 * Asks something to one of the servers, whose `name` is for the messages. Fails
 * with what to show the user: `failure`, or what the server says. If `signal` is
 * aborted, it fails with that error instead.
 */
export async function request(name, server, path, { signal, timeout, failure, ...options }) {
  const signals = [AbortSignal.timeout(timeout)];
  if (signal) signals.push(signal);
  let response;
  try {
    response = await fetch(server + path, { ...options, signal: AbortSignal.any(signals) });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(error.name === "TimeoutError"
      ? `The ${name} server at ${server} did not answer in time.`
      : `Cannot reach the ${name} server at ${server}.`);
  }
  if (response.ok) return response;
  const { message } = await response.json().catch(() => ({}));
  throw new Error(failure ?? message ?? `The ${name} server returned an error (${response.status}).`);
}
