// Tests the questions, spoken and written, in the extension's side panel. Run it with Node 22 or later:
//
//   node tests/voice.mjs [recording.wav]
//
// It opens the extension in a temporary Chrome (set CHROME to use another one),
// whose microphone hears a tone, with fake servers. With a recording,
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

/** The three servers in one. `answer` is the next reply to a recording, and `reply` to a question. */
function startServer() {
  const speech = wav(22_050, tone(22_050, 20));
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://server");
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "*");
    if (request.method === "OPTIONS") return response.end();
    const json = (status, value) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (url.pathname === "/voices") return json(200, [
      { id: "test", name: "test", language: "en-US", language_name: "English" },
      { id: "prueba", name: "prueba", language: "es-MX", language_name: "Spanish" },
    ]);
    if (url.pathname === "/health") return json(200, {});
    if (url.pathname === "/speech") {
      server.speeches.push(url.searchParams.get("text"));
      server.voice = url.searchParams.get("voice");
      if (server.mute) return response.writeHead(500).end();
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
    if (url.pathname === "/ready") return json(...server.ready);
    if (url.pathname === "/v1/ask") {
      server.questions.push(JSON.parse(Buffer.concat(await request.toArray())));
      response.on("close", () => (server.left ||= !response.writableEnded));
      if (server.reply) json(...server.reply);
      return; // else never
    }
    response.setHeader("Content-Type", "text/html").end("<main><p>One.</p><p>Two.</p><p>Three.</p></main>");
  });
  Object.assign(server, { speeches: [], prepared: [], recordings: [], questions: [], left: false, answer: null, reply: null, ready: [200, {}] });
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
  const settings = { page: address, storage: { server: address, sttServer: address, answerServer: address, pause: 0.1 } };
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
          id: crypto.randomUUID(), windowId, mode: "page", voice: "test", data: { tabId, frameId: 0, url: "https://example.com/story?id=1" },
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

      const write = (text) => run(`{
        const box = document.getElementById("question");
        box.value = ${JSON.stringify(text)};
        box.dispatchEvent(new Event("input"));
      }`);
      const url = "https://example.com/story?id=1";
      const first = { question: "¿Qué es dos?", answer: "Es <b>dos</b>.\nY punto." };
      const second = { question: "¿Y tres?", answer: "Tres" };
      const third = { question: "¿Qué?", answer: "Tres" };

      await step("without a question, it cannot ask", async () => {
        await write("  ");
        assert.equal(await get("ask", "disabled"), true);
        await write("a");
        assert.equal(await get("ask", "disabled"), false);
        await write("");
      });

      await step("a spoken question goes with the paragraph where it began, and those around it", async () => {
        server.answer = [200, { text: "¿Qué es dos?" }];
        server.reply = null;
        await readPage();
        await says("status", "Reading · Paragraph 1");
        await click("next");
        await says("status", "Reading · Paragraph 2");
        await says("about", "About: Paragraph 2 of 3 · example.com");
        await record();
        await click("record");
        await says("question-status", "press Ask");
        await click("next"); // the reading goes on before asking
        await says("status", "Paragraph 3");
        await says("about", "Paragraph 2 of 3");
        await click("ask");
        await says("question-status", "Waiting for the answer");
        assert.equal(await get("ask", "disabled"), true);
        assert.equal(await get("record", "disabled"), true);
        await waitFor("the question arrives", () => server.questions.length === 1);
        assert.deepEqual(server.questions[0], { question: "¿Qué es dos?", paragraph: "Two.", previous: "One.", next: "Three.", url, history: [] });
      });

      await step("discarding a question closes the connection, and keeps its text", async () => {
        server.left = false;
        await click("discard");
        await waitFor("the client leaves", () => server.left);
        await says("question-status", "Discarded");
        assert.equal(await get("question", "value"), "¿Qué es dos?");
      });

      await step("it shows the server's error, and can ask the same again", async () => {
        server.reply = [502, { error: "llm_unauthorized", message: "LiteLLM did not accept the key of this server" }];
        await click("ask");
        await says("question-status", "did not accept the key");
        assert.equal(await get("answer-box", "hidden"), true);
        server.reply = [200, { answer: "Es <b>dos</b>.\nY punto.", complete: true }];
        await click("ask");
        await says("answer", "Es <b>dos</b>.\nY punto."); // as text, not as HTML
        assert.equal(await get("answer-box", "hidden"), false);
        assert.equal(await get("question-status", "textContent"), "");
        assert.equal(server.questions.at(-1).paragraph, "Two.");
        await says("about", "Paragraph 3 of 3"); // for the next question
        // What was discarded or failed is not remembered.
        assert(server.questions.every(({ history }) => history.length === 0));
        await says("history-status", "With the last answer");
      });

      await step("a written question, after the reading stops, goes without neighbours if they are not wanted", async () => {
        await click("stop");
        await click("neighbours");
        await write("¿Y tres?");
        server.reply = [200, { answer: "Tres", complete: false }];
        await click("ask");
        await says("question-status", "it is cut");
        assert.deepEqual(server.questions.at(-1), { question: "¿Y tres?", paragraph: "Three.", url, history: [first] });
        assert.equal(await run(`chrome.storage.local.get("neighbours").then(({ neighbours }) => neighbours)`), false);
        await click("neighbours");
      });

      await step("pasted text goes without address or neighbours", async () => {
        await run(`document.getElementById("text").value = "Texto pegado."; document.querySelector("#voices button").click()`);
        await says("about", "About: “Texto pegado.”");
        assert.equal(await get("neighbours", "disabled"), true);
        await write("¿Qué?");
        await click("ask");
        await says("question-status", "it is cut");
        assert.deepEqual(server.questions.at(-1), { question: "¿Qué?", paragraph: "Texto pegado.", history: [first, second] });
        await click("stop");
      });

      const setRemembered = (count) => run(`{
        const box = document.getElementById("remembered");
        box.value = "${count}";
        box.dispatchEvent(new Event("change"));
      }`);
      const askAgain = async (answer) => {
        const before = server.questions.length;
        server.reply = [200, { answer, complete: true }];
        await write("¿Más?");
        await click("ask");
        await waitFor("the answer is shown", async () => server.questions.length > before && (await get("ask", "disabled")) === false);
        return server.questions.at(-1).history;
      };

      await step("it remembers as many answers as the settings say, also after the panel closes", async () => {
        await says("history-status", "With the last 3 answers");
        await setRemembered(2);
        await says("history-status", "With the last 2 answers");
        await setRemembered(21); // over the limit
        assert.equal(await get("remembered", "value"), "2");
        await run("location.reload()");
        await sleep(300);
        await says("history-status", "With the last 2 answers");
        assert.equal(await get("remembered", "value"), "2");
        assert.deepEqual(await askAgain("Cuatro"), [second, third]);
        assert.deepEqual(await askAgain("Cinco"), [third, { question: "¿Más?", answer: "Cuatro" }]);
      });

      await step("it leaves out the oldest answers if they are too long for the server", async () => {
        await askAgain("a".repeat(15_000));
        await askAgain("b".repeat(15_000));
        assert.deepEqual((await askAgain("Seis")).map(({ answer }) => answer[0]), ["b"]);
      });

      await step("it can forget the answers, or not remember any", async () => {
        await click("forget");
        await waitFor("the history is hidden", () => get("history", "hidden"));
        assert.deepEqual(await askAgain("Siete"), []);
        await says("history-status", "With the last answer");
        await setRemembered(0);
        await waitFor("the history is hidden", () => get("history", "hidden"));
        await askAgain("Ocho");
        assert.deepEqual(await askAgain("Nueve"), []);
      });

      await step("it reads the answer aloud, in its language, while the reading waits", async () => {
        const spanish = "El volcán está junto al lago, y desde allí se puede ver la nieve de la cumbre.";
        await askAgain(spanish);
        await readPage();
        await says("status", "Reading · Paragraph 1");
        assert.equal(await get("speak", "textContent"), "Play");
        await click("speak");
        await says("status", "Paused · Paragraph 1");
        await waitFor("the answer sounds", async () => (await get("answer-audio", "currentTime")) > 0);
        assert.deepEqual([server.speeches.at(-1), server.voice], [spanish, "prueba"]);
        assert.equal(await get("audio", "paused"), true);
        await click("faster");
        assert.equal(await get("answer-audio", "playbackRate"), 1.05);
        await click("slower");
      });

      await step("the answer can be paused and resumed, and gives way to the reading", async () => {
        await click("speak");
        assert.equal(await get("answer-audio", "paused"), true);
        const position = await get("answer-audio", "currentTime");
        await click("speak");
        await waitFor("it goes on", async () => (await get("answer-audio", "currentTime")) > position);
        await click("toggle");
        await says("status", "Reading · Paragraph 1");
        assert.equal(await get("answer-audio", "paused"), true);
        await says("speak", "Play");
        const before = server.speeches.length;
        await click("speak");
        await says("speak", "Pause");
        await run(`{ const audio = document.getElementById("answer-audio"); audio.currentTime = audio.duration - 0.2; }`);
        await says("speak", "Play"); // it ended
        assert.equal(await get("audio", "paused"), true);
        await click("speak"); // from the beginning, without generating it again
        await waitFor("it starts again", async () => (await get("answer-audio", "paused")) === false && (await get("answer-audio", "currentTime")) < 5);
        assert(server.speeches.slice(before).every((text) => /^(One|Two|Three)\.$/.test(text)));
      });

      await step("recording silences the answer", async () => {
        await record(200);
        assert.equal(await run(`document.getElementById("answer-audio").hasAttribute("src")`), false);
        assert.equal(await get("speak", "disabled"), true);
        await click("discard");
        await waitFor("it can be read again", async () => (await get("speak", "disabled")) === false);
      });

      await step("a new answer is read in English, and errors are shown", async () => {
        const english = "The volcano is next to the lake, and the snow of the summit can be seen from there.";
        await askAgain(english);
        await click("speak");
        await waitFor("it is read", () => server.speeches.at(-1) === english);
        assert.equal(server.voice, "test");
        await click("stop");
        await askAgain("Otra respuesta");
        assert.equal(await get("answer-audio", "paused"), true);
        server.mute = true;
        await click("speak");
        await says("question-status", "failed to read the answer");
        await says("speak", "Play");
        server.mute = false;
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

      await step("it saves and tests the address of the server that answers", async () => {
        const save = () => run(`{
          const form = document.getElementById("answer-settings");
          form.querySelector("input").value = "${address}";
          form.requestSubmit();
        }`);
        await save();
        await says("answer-settings-status", "The model can be used.");
        server.ready = [502, { error: "model_missing", message: "LiteLLM does not offer the model" }];
        await save();
        await says("answer-settings-status", "LiteLLM does not offer the model");
      });

      await step("it says that the servers cannot be reached", async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await record();
        await click("record");
        await says("question-status", "Cannot reach the STT server");
        await click("ask");
        await says("question-status", "Cannot reach the answer server");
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
