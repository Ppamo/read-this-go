// Tests the voice questions of the extension's side panel. Run it with Node 22 or later:
//
//   node tests/voice.mjs [recording.wav]
//
// It opens the extension in a temporary Chrome (set CHROME to use another one),
// whose microphone hears a tone, with fake TTS and STT servers. With a recording,
// it also makes the microphone hear it, and shows what the STT server of
// extension/config.js understands. It exits with 1 if something fails.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { sleep, startChrome, waitFor } from "./chrome.mjs";

const extension = path.join(import.meta.dirname, "../extension");
const recording = process.argv[2];

function wav(rate, samples) {
  const file = Buffer.alloc(44 + samples.length * 2);
  file.write("RIFF", "latin1");
  file.writeUInt32LE(file.length - 8, 4);
  file.write("WAVEfmt ", 8, "latin1");
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36, "latin1");
  file.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, i) => file.writeInt16LE(sample, 44 + i * 2));
  return file;
}

const tone = (rate, seconds) => Array.from({ length: rate * seconds }, (_, i) => 8000 * Math.sin((i / rate) * 440 * 2 * Math.PI));

/** Both servers in one. `server.answer` is the next reply to a recording. */
function startServer() {
  const speech = wav(22_050, tone(22_050, 20));
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://server");
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "*");
    if (request.method === "OPTIONS") return response.end();
    const json = (status, value) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (url.pathname === "/voices") return json(200, [{ id: "test", name: "test", language_name: "Test" }]);
    if (url.pathname === "/health") return json(200, {});
    if (url.pathname === "/speech") {
      server.speeches.push(url.searchParams.get("text"));
      return response.end(speech);
    }
    if (url.pathname === "/v1/prepare") {
      server.prepared.push(url.searchParams.get("language"));
      return response.writeHead(202).end();
    }
    if (url.pathname === "/v1/transcribe") {
      const body = Buffer.concat(await request.toArray());
      server.recordings.push({ body, language: url.searchParams.get("language"), type: request.headers["content-type"] });
      response.on("close", () => (server.left ||= !response.writableEnded));
      if (server.answer) json(...server.answer);
      return; // else never
    }
    response.setHeader("Content-Type", "text/html").end("<main><p>One.</p><p>Two.</p><p>Three.</p></main>");
  });
  Object.assign(server, { speeches: [], prepared: [], recordings: [], left: false, answer: null });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** Opens the panel in a Chrome whose microphone hears a file. */
async function withPanel(microphone, settings, test) {
  const profile = mkdtempSync(path.join(tmpdir(), "read-this-voice-"));
  const chrome = startChrome(profile, "--use-fake-device-for-media-stream",
    "--disable-features=AudioServiceSandbox", // else it cannot read the file, and hears silence
    `--use-file-for-fake-audio-capture=${microphone}`);
  try {
    const { id } = await chrome.send("Extensions.loadUnpacked", { path: extension });
    const origin = `chrome-extension://${id}`;
    if (settings.page) await chrome.open(settings.page);
    const panel = await chrome.open(`${origin}/panel.html`);
    const { run } = panel;
    const loaded = () => waitFor("the panel loads", () => run("Boolean(document.getElementById('status')) && Boolean(document.getElementById('speed').textContent)"));
    await loaded();
    if (settings.storage) {
      await run(`chrome.storage.local.set(${JSON.stringify(settings.storage)})`);
      await panel.call("Page.reload");
      await sleep(300);
      await loaded();
    }
    const get = (element, property) => run(`document.getElementById("${element}").${property}`);
    await test({
      chrome, run, get,
      click: (element) => run(`document.getElementById("${element}").click()`),
      says: (element, text) => waitFor(`"${text}" is shown`, async () => (await get(element, "textContent")).includes(text))
        .catch(async (error) => { throw new Error(`${error.message} It says "${await get(element, "textContent")}".`); }),
      allowMicrophone: () => chrome.send("Browser.grantPermissions", { origin, permissions: ["audioCapture"] }),
    });
  } finally {
    await chrome.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function step(name, action) {
  await action();
  console.log(`ok  ${name}`);
}

async function testWithFakeServers() {
  const server = await startServer();
  const address = `http://127.0.0.1:${server.address().port}`;
  const directory = mkdtempSync(path.join(tmpdir(), "read-this-tone-"));
  const microphone = path.join(directory, "tone.wav");
  writeFileSync(microphone, wav(48_000, tone(48_000, 5)));
  const settings = { page: address, storage: { server: address, sttServer: address, pause: 0.1 } };
  try {
    await withPanel(microphone, settings, async ({ chrome, run, get, click, says, allowMicrophone }) => {
      const record = async (ms = 1200) => {
        await click("record");
        await says("question-status", "Recording…");
        await sleep(ms);
      };
      const readPage = () => run(`(async () => {
        const { id: windowId } = await chrome.windows.getCurrent();
        // The page is in the only other window that has the script.
        const tabs = (await chrome.tabs.query({})).filter((tab) => tab.windowId !== windowId);
        const tabId = Math.max(...tabs.map(({ id }) => id));
        await chrome.storage.session.set({ request: {
          id: crypto.randomUUID(), windowId, mode: "page", voice: "test", data: { tabId, frameId: 0 },
        } });
      })()`);

      await step("without permission, it opens the page that asks for it", async () => {
        await click("record");
        await says("question-status", "Allow the microphone");
        const { targetInfos } = await chrome.send("Target.getTargets");
        const page = targetInfos.find(({ url }) => url.endsWith("/microphone.html"));
        assert(page);
        // It hides the panel, which here is a tab, and Chrome does not play audio in hidden tabs.
        await chrome.send("Target.closeTarget", { targetId: page.targetId });
        assert.equal(server.prepared.length, 0);
      });

      await allowMicrophone();
      await step("it says when the microphone is allowed", () => says("question-status", "is allowed"));

      await step("it announces, records, and shows the text", async () => {
        server.answer = [200, { text: "hola" }];
        await record();
        assert.deepEqual(server.prepared, ["es-CL"]);
        assert.equal(server.recordings.length, 0);
        await click("record");
        await says("question-status", "Check the text");
        assert.equal(await get("question", "value"), "hola");
        const [{ body, language, type }] = server.recordings;
        assert.deepEqual([language, type], ["es-CL", "audio/wav"]);
        // 16-bit PCM, mono, 16,000 Hz, with sizes that match
        assert.deepEqual([20, 22, 34].map((at) => body.readUInt16LE(at)), [1, 1, 16]);
        assert.deepEqual([4, 24, 40].map((at) => body.readUInt32LE(at)), [body.length - 8, 16_000, body.length - 44]);
        const seconds = (body.length - 44) / 32_000;
        assert(seconds > 0.8 && seconds < 3, `${seconds} s`);
        const samples = new Int16Array(body.buffer.slice(body.byteOffset + 44, body.byteOffset + body.length));
        assert(samples.some((sample) => Math.abs(sample) > 1000), "the recording is silent");
      });

      await step("silence keeps the text there was", async () => {
        server.answer = [200, { text: "" }];
        await record();
        await click("record");
        await says("question-status", "No speech");
        assert.equal(await get("question", "value"), "hola");
      });

      await step("it shows the server's errors, and can record again", async () => {
        server.answer = [429, { error: "busy", message: "Other recordings are being transcribed" }];
        await record();
        await click("record");
        await says("question-status", "Other recordings");
        assert.equal(await get("record", "disabled"), false);
      });

      await step("discarding a recording sends nothing", async () => {
        const before = server.recordings.length;
        await record();
        await click("discard");
        await says("question-status", "Discarded");
        await sleep(300);
        assert.equal(server.recordings.length, before);
        assert.equal(await get("record", "textContent"), "Record");
      });

      await step("discarding a transcription closes the connection", async () => {
        const before = server.recordings.length;
        server.answer = null;
        server.left = false;
        await record();
        await click("record");
        await waitFor("the recording arrives", () => server.recordings.length > before);
        await click("discard");
        await waitFor("the client leaves", () => server.left);
        await says("question-status", "Discarded");
      });

      await step("the reading waits, and does not go on by itself", async () => {
        server.answer = [200, { text: "otra" }];
        await readPage();
        await says("status", "Reading · Paragraph 1");
        await record();
        assert.equal(await get("audio", "paused"), true);
        assert.equal(await get("toggle", "disabled"), true);
        await run(`document.getElementById("audio").play().catch(() => {})`); // the browser's controls
        await sleep(200);
        assert.equal(await get("audio", "paused"), true);
        await click("record");
        await says("question-status", "Check the text");
        assert.equal(await get("audio", "paused"), true);
        const position = await get("audio", "currentTime");
        await click("toggle");
        await says("status", "Reading · Paragraph 1");
        assert(await get("audio", "currentTime") >= position);
      });

      await step("a paragraph that begins while recording waits, and is not followed by a preload", async () => {
        await record(200);
        await run(`document.getElementById("next").click()`);
        await says("status", "Paused · Paragraph 2");
        await sleep(500);
        assert.equal(await get("audio", "paused"), true);
        const heard = server.speeches.filter((text) => text === "Three.").length;
        assert.equal(heard, 0, "it was preloaded");
        await click("discard");
        await waitFor("the next one is preloaded", () => server.speeches.includes("Three."));
        await click("stop");
      });

      await step("the longest recording ends by itself, within the limit", async () => {
        const before = server.recordings.length;
        await record(29_000);
        await waitFor("it is sent", () => server.recordings.length > before);
        const seconds = (server.recordings.at(-1).body.length - 44) / 32_000;
        assert(seconds > 28.5 && seconds <= 30, `${seconds} s`);
        await says("question-status", "Check the text");
      });

      await step("it saves and tests another address", async () => {
        await run(`{
          chrome.permissions.request = async () => true; // its prompt cannot be answered here
          const form = document.getElementById("stt-settings");
          form.querySelector("input").value = "127.0.0.1:${server.address().port}/";
          form.requestSubmit();
        }`);
        await says("stt-settings-status", "The server is ready.");
        assert.equal(await run(`chrome.storage.local.get("sttServer").then(({ sttServer }) => sttServer)`), address);
      });

      await step("it says that the server cannot be reached", async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await record();
        await click("record");
        await says("question-status", "Cannot reach the STT server");
      });
    });
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Uses the real server, and checks nothing but that it understands something. */
async function testWithRealServer() {
  const file = path.resolve(recording);
  await withPanel(`${file}%noloop`, {}, async ({ get, click, says, allowMicrophone }) => {
    await allowMicrophone();
    await click("record");
    await says("question-status", "Recording…");
    await sleep(8000);
    const start = performance.now();
    await click("record");
    await says("question-status", "Check the text");
    console.log(`ok  the real server understood, in ${Math.round(performance.now() - start)} ms: ${await get("question", "value")}`);
  });
}

await Promise.all([testWithFakeServers(), recording && testWithRealServer()]);
