// Runs a temporary Chrome for the tests. Set CHROME to use another one.
import { spawn } from "node:child_process";

const chromePath = process.env.CHROME ?? (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  : "google-chrome");

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(description, condition) {
  for (const start = Date.now(); Date.now() - start < 10_000; await sleep(20)) {
    if (await condition()) return;
  }
  throw new Error(`Timed out waiting until ${description}.`);
}

/** Minimal client of the Chrome DevTools Protocol, over a pipe. */
export function startChrome(profile, ...options) {
  const chrome = spawn(chromePath, [
    "--headless=new", "--mute-audio", "--no-first-run", `--user-data-dir=${profile}`,
    "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
    "--autoplay-policy=no-user-gesture-required", ...options,
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const pending = new Map();
  const fail = (error) => {
    for (const { reject } of pending.values()) reject(error);
  };
  chrome.on("error", fail);
  chrome.on("exit", () => fail(new Error("Chrome closed.")));
  chrome.stdio[3].on("error", () => {}); // reported by the events above

  let input = "";
  chrome.stdio[4].setEncoding("utf8").on("data", (data) => {
    const messages = (input + data).split("\0");
    input = messages.pop();
    for (const { id, result, error } of messages.map((message) => JSON.parse(message))) {
      if (!pending.has(id)) continue; // an event
      const { resolve, reject } = pending.get(id);
      pending.delete(id);
      if (error) reject(new Error(error.message));
      else resolve(result);
    }
  });

  let lastId = 0;
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    pending.set(++lastId, { resolve, reject });
    chrome.stdio[3].write(`${JSON.stringify({ id: lastId, method, params, sessionId })}\0`);
  });
  const open = async (url) => {
    const { targetId } = await send("Target.createTarget", { url, newWindow: true });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const call = (method, params) => send(method, params, sessionId);
    const run = async (expression) => {
      const { result, exceptionDetails } = await call("Runtime.evaluate", {
        expression, awaitPromise: true, returnByValue: true,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    await call("Runtime.enable"); // without it, queryObjects finds nothing
    return { call, run };
  };
  const close = async () => {
    const closed = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await closed;
  };
  return { send, open, close };
}
