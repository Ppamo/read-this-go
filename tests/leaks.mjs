// Looks for leaks of audio in the extension's side panel. Run it with Node 22 or later:
//
//   node tests/leaks.mjs [extension folder]
//
// It opens the extension in a temporary Chrome (set CHROME to use another one),
// with a fake TTS server and a page of many paragraphs. It repeats each action,
// and after each round forces a garbage collection and counts the audio that is
// still alive. The audio of the current paragraph is kept on purpose, for the
// Back button, and so is that of the next one if it is preloaded. So what matters
// is that repeating an action adds nothing, and that nothing is left after Stop.
// It checks with and without preloading, at the same time and each in its own
// Chrome. It exits with 1 if there is a leak.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

const ROUNDS = 12;
const WARM_UP = 3; // rounds before the first measurement, to fill caches
const SECONDS = 20; // of audio in each paragraph
const BYTES_PER_SECOND = 44_100;
const PAUSE = 0.1; // seconds between paragraphs, to not make the check longer
const PARAGRAPH_BYTES = SECONDS * BYTES_PER_SECOND;

const extension = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, "../extension"));
const chromePath = process.env.CHROME ?? (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  : "google-chrome");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(description, condition) {
  for (const start = Date.now(); Date.now() - start < 10_000; await sleep(20)) {
    if (await condition()) return;
  }
  throw new Error(`Timed out waiting until ${description}.`);
}

/** Sends silence in two parts, so the player has to extend what it is playing. */
function startServer() {
  const header = Buffer.alloc(44);
  header.write("RIFF\xff\xff\xff\xffWAVEfmt ", "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(BYTES_PER_SECOND / 2, 24);
  header.writeUInt32LE(BYTES_PER_SECOND, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data\xff\xff\xff\xff", 36, "latin1");
  const voices = [{ id: "test", name: "test", language_name: "Test" }];
  const paragraphs = Array.from({ length: 200 }, (_, i) => `<p>Paragraph ${i}.</p>`).join("");

  const server = http.createServer(async ({ url }, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    if (url === "/voices") return response.end(JSON.stringify(voices));
    if (!url.startsWith("/speech")) {
      return response.setHeader("Content-Type", "text/html").end(`<!doctype html><main>${paragraphs}</main>`);
    }
    server.speeches++;
    response.on("close", () => server.speeches--);
    response.write(header);
    response.write(Buffer.alloc(PARAGRAPH_BYTES / 4));
    await sleep(150);
    response.end(Buffer.alloc((PARAGRAPH_BYTES * 3) / 4));
  });
  server.speeches = 0; // being sent
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** Minimal client of the Chrome DevTools Protocol, over a pipe. */
function startChrome(profile) {
  const chrome = spawn(chromePath, [
    "--headless=new", "--mute-audio", "--no-first-run", `--user-data-dir=${profile}`,
    "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
    "--autoplay-policy=no-user-gesture-required",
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

/** Measures the audio that the panel keeps alive. */
async function measure({ call, run }) {
  await call("HeapProfiler.collectGarbage");
  const objectGroup = "leaks";
  const { result: prototype } = await call("Runtime.evaluate", { expression: "Blob.prototype", objectGroup });
  const { objects } = await call("Runtime.queryObjects", { prototypeObjectId: prototype.objectId, objectGroup });
  const { result: blobs } = await call("Runtime.callFunctionOn", {
    objectId: objects.objectId, functionDeclaration: "function () { return this.length; }",
  });
  await call("Runtime.releaseObjectGroup", { objectGroup }); // else they would stay alive
  return {
    // Blobs live outside the JavaScript heap, and an address that is not revoked keeps its blob.
    urls: await run("blobUrls.size"),
    blobs: blobs.value,
    // The size of all array buffers. Unlike that of the heap, it has no noise.
    bytes: (await call("Runtime.getHeapUsage")).backingStorageSize,
  };
}

/** Runs every action, and returns the report and how many of them leaked. */
async function check(preload) {
  const profile = mkdtempSync(path.join(tmpdir(), "read-this-leaks-"));
  const server = await startServer();
  const chrome = startChrome(profile);
  try {
    const address = `http://127.0.0.1:${server.address().port}`;
    const { id } = await chrome.send("Extensions.loadUnpacked", { path: extension });
    await chrome.open(address);
    const panel = await chrome.open(`chrome-extension://${id}/panel.html`);
    const { run } = panel;
    await waitFor("the panel loads", () => run("Boolean(document.getElementById('speed')?.textContent)"));
    await run(`chrome.storage.local.set(${JSON.stringify({ server: address, preload, pause: PAUSE })})`);
    await panel.call("Page.enable");
    await panel.call("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        const blobUrls = new Set();
        const { createObjectURL, revokeObjectURL } = URL;
        URL.createObjectURL = (blob) => {
          const url = createObjectURL.call(URL, blob);
          blobUrls.add(url);
          return url;
        };
        URL.revokeObjectURL = (url) => {
          blobUrls.delete(url);
          revokeObjectURL.call(URL, url);
        };
        const byId = (id) => document.getElementById(id);
        const paragraph = () => Number(byId("status").textContent.match(/^Reading · Paragraph (\\d+)/)?.[1] ?? 0);`,
    });
    await panel.call("Page.reload");
    await waitFor("the voices load", () => run("Boolean(document.querySelector('#voices button'))"));

    const click = (button) => run(`byId("${button}").click()`);
    const paragraph = async () => {
      let number; // 0 for a moment after each jump in the audio
      await waitFor("a paragraph is read", async () => (number = await run("paragraph()")));
      return number;
    };
    const isReading = (number) => waitFor(`paragraph ${number} is read`, () => run(`paragraph() === ${number}`));
    const start = async () => {
      // What the context menu does. The page is in the only other window that has the script.
      await run(`(async () => {
        const { id: windowId } = await chrome.windows.getCurrent();
        const tabs = (await chrome.tabs.query({})).filter((tab) => tab.windowId !== windowId);
        const tabId = Math.max(...tabs.map(({ id }) => id));
        const request = { id: crypto.randomUUID(), windowId, mode: "page", voice: "test", data: { tabId, frameId: 0 } };
        await chrome.storage.session.set({ request });
      })()`);
      await isReading(1);
    };
    const next = async () => {
      const current = await paragraph();
      await click("next");
      await isReading(current + 1);
    };
    /** Plays all the audio of the paragraph, jumping to the end of each part. */
    const finish = async () => {
      const current = await paragraph();
      await waitFor("the paragraph ends", async () => {
        await run(`{
          const audio = byId("audio");
          if (paragraph() === ${current} && audio.duration - audio.currentTime > 0.2) audio.currentTime = audio.duration - 0.1;
        }`);
        return run(`paragraph() === ${current + 1}`);
      });
    };
    const allPlayed = () => waitFor("the last part plays", () => run(`{
      const audio = byId("audio");
      if (audio.duration < ${SECONDS - 0.5} && audio.duration - audio.currentTime > 0.2) audio.currentTime = audio.duration - 0.1;
      audio.duration > ${SECONDS - 0.5};
    }`));

    const actions = {
      "Next, while it downloads": next,
      "Next, once all is loaded": async () => {
        await allPlayed();
        await next();
      },
      "Reaching the end": finish,
      "Back, three times": async () => {
        await allPlayed();
        for (let i = 0; i < 3; i++) await click("back");
        await next();
      },
      "Back to the previous one": async () => {
        await next();
        const current = await paragraph();
        await run(`byId("back").dispatchEvent(new MouseEvent("click", { detail: 2 }))`);
        await isReading(current - 1);
      },
      "Stop, and start again": async () => {
        await click("stop");
        await start();
      },
    };

    const lines = [`Preload ${preload ? "on" : "off"}`];
    let leaks = 0;
    const report = (name, before, after, limits) => {
      const cell = (key, format = String) => `${format(before[key])} → ${format(after[key])}`.padEnd(16);
      const leaked = Object.keys(limits).some((key) => after[key] > limits[key]);
      if (leaked) leaks++;
      const megabytes = (bytes) => (bytes / 1e6).toFixed(1);
      lines.push([name.padEnd(27), cell("urls"), cell("blobs"), cell("bytes", megabytes), leaked ? "LEAK" : "ok"].join(" "));
    };

    lines.push(["Action".padEnd(27), "Blob addresses".padEnd(16), "Blobs".padEnd(16), "Buffers (MB)"].join(" "));
    const idle = await measure(panel);
    await start();
    for (const [name, action] of Object.entries(actions)) {
      const settled = async () => {
        await allPlayed(); // so that both measurements are of complete paragraphs
        await sleep(100); // the preload starts now, if there is one
        await waitFor("the next paragraph is preloaded", () => server.speeches === 0);
        await sleep(100);
        return measure(panel);
      };
      for (let i = 0; i < WARM_UP; i++) await action();
      const before = await settled();
      const kept = (before.bytes - idle.bytes) / PARAGRAPH_BYTES;
      const expected = preload ? 2 : 1;
      if (before.urls < 1 || Math.abs(kept - expected) > 0.5) {
        throw new Error(`Expected the audio of ${expected} paragraphs in memory, but found ${kept.toFixed(1)}.`);
      }
      for (let i = 0; i < ROUNDS; i++) await action();
      const after = await settled();
      // A leak adds up over the rounds, so half a paragraph is a safe margin.
      report(name, before, after, {
        urls: before.urls, blobs: before.blobs, bytes: before.bytes + PARAGRAPH_BYTES / 2,
      });
    }
    await click("stop");
    await sleep(200);
    report("Everything, after Stop", idle, await measure(panel), {
      urls: idle.urls, blobs: idle.blobs, bytes: idle.bytes + PARAGRAPH_BYTES / 2,
    });
    return { lines, leaks };
  } finally {
    await chrome.close();
    server.closeAllConnections();
    server.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const results = await Promise.all([true, false].map(check));
const leaks = results.reduce((sum, result) => sum + result.leaks, 0);
console.log(results.map(({ lines }) => lines.join("\n")).join("\n\n"));
console.log(leaks ? `\n${leaks} checks found a leak.` : "\nNo leaks found.");
process.exitCode = leaks ? 1 : 0;
