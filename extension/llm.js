import { request } from "./request.js";

const NAME = "answer";
const TIMEOUT = 130_000; // a little more than the server's own limit

/**
 * Asks a `question`. The `context` is what it is about: `paragraph`, `previous`,
 * `next`, `url` and the `history` of history.js, all optional. Returns the text, and whether it is complete.
 */
export async function ask(server, question, context, signal) {
  const response = await request(NAME, server, "/v1/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...context, question }),
    signal,
    timeout: TIMEOUT,
  });
  const { answer, complete } = await response.json();
  return { answer, complete };
}

/** Fails if the server cannot use the model. */
export async function checkServer(server) {
  await request(NAME, server, "/ready", { timeout: 10_000 });
}
