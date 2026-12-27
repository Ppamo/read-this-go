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
  const settings = { page: address, storage: { server: address, sttServer: address, answerServer: address, pause: 0.1, readAnswers: false } };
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
          id: crypto.randomUUID(), windowId, mode: "page", voice: "test", data: { tabId, frameId: 0, url: "https://example.com/story?id=1", title: "A story" },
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
        assert.equal(await get("record", "title"), "Record a question");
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

      await step("beginning to write pauses the reading, until its play button is pressed", async () => {
        await readPage();
        await says("status", "Reading · Paragraph 1");
        await write(" ");
        assert.equal(await get("audio", "paused"), false);
        await write("a");
        assert.equal(await get("audio", "paused"), true);
        await says("status", "Paused · Paragraph 1");
        await click("toggle");
        await says("status", "Reading · Paragraph 1");
        await write("ab"); // the same question
        assert.equal(await get("audio", "paused"), false);
        await write("");
        // Nothing sounds yet when it begins, but the paragraph waits when it arrives.
        await run(`{
          document.getElementById("next").click();
          const box = document.getElementById("question");
          box.value = "b";
          box.dispatchEvent(new Event("input"));
        }`);
        await says("status", "Paused · Paragraph 2");
        await sleep(300);
        assert.equal(await get("audio", "paused"), true);
        await click("next");
        await says("status", "Reading · Paragraph 3");
        await write("");
        await click("stop");
      });

      await step("a link goes back to the tab that is being read, if another one is in front", async () => {
        const link = async () => (await get("return", "hidden") ? null : (await get("return", "textContent")).trim());
        assert.equal(await link(), null);
        await readPage(); // from another window
        await says("status", "Reading · Paragraph 1");
        assert.equal(await link(), "Back to A story");
        // Now from another tab of this window, where the panel is a tab too.
        const [panelTab, pageTab] = await run(`(async () => {
          const panel = await chrome.tabs.getCurrent();
          const [page] = (await chrome.tabs.query({ active: true })).filter(({ windowId }) => windowId !== panel.windowId).sort((a, b) => b.id - a.id);
          await chrome.tabs.move(page.id, { windowId: panel.windowId, index: -1 });
          return [panel.id, page.id];
        })()`);
        const activate = (tab) => run(`chrome.tabs.update(${tab}, { active: true }).then(() => {})`);
        const isActive = (tab) => run(`chrome.tabs.get(${tab}).then(({ active }) => active)`);
        await activate(pageTab);
        await waitFor("there is no link", async () => (await link()) === null);
        await activate(panelTab);
        await waitFor("there is a link", async () => (await link()) === "Back to A story");
        await click("return");
        await waitFor("the page is in front", () => isActive(pageTab));
        await waitFor("there is no link", async () => (await link()) === null);
        await activate(panelTab);
        await waitFor("there is a link", async () => (await link()) !== null);
        await click("stop");
        assert.equal(await link(), null);
        await run(`chrome.windows.create({ tabId: ${pageTab} }).then(() => {})`);
      });

      // What the chat shows. The label for screen readers is part of the text.
      const messages = () => run(`[...document.querySelectorAll("#chat > *")].map((message) => (
        message.matches(".limit") ? "---" : [...message.children].map((part) => part.textContent).join(" | ")
      ))`);
      const last = (selector, action) => run(`{ [...document.querySelectorAll("#chat ${selector}")].at(-1).${action} }`);
      const shows = (text) => waitFor(`the last message has "${text}"`, async () => (await messages()).at(-1)?.includes(text))
        .catch(async (error) => { throw new Error(`${error.message} There is ${JSON.stringify(await messages())}.`); });

      await step("a spoken question goes with the paragraph where it began, and those around it", async () => {
        server.answer = [200, { text: "¿Qué es dos?" }];
        server.reply = null;
        await readPage();
        await says("status", "Reading · Paragraph 1");
        await click("next");
        await says("status", "Reading · Paragraph 2");
        await says("about", "About: Paragraph 2 of 3 · example.com");
        await record();
        assert.equal(await get("question-options", "hidden"), true);
        await click("record");
        await says("question-status", "send it");
        await click("next"); // the reading goes on before asking
        await says("status", "Paragraph 3");
        await says("about", "Paragraph 2 of 3");
        await click("ask");
        await shows("Paragraph 2 of 3 · example.com | You: ¿Qué es dos? | Thinking…");
        await says("about", "Paragraph 3 of 3"); // for the next question
        assert.equal(await get("question", "value"), "");
        assert.equal(await get("ask", "hidden"), true);
        assert.equal(await get("record", "disabled"), true);
        await waitFor("the question arrives", () => server.questions.length === 1);
        assert.deepEqual(server.questions[0], { question: "¿Qué es dos?", paragraph: "Two.", previous: "One.", next: "Three.", url, history: [] });
      });

      await step("cancelling a question closes the connection, and takes it back to its box", async () => {
        server.left = false;
        assert.equal(await get("discard", "textContent"), "Cancel");
        await click("discard");
        await waitFor("the client leaves", () => server.left);
        assert.equal(await get("question", "value"), "¿Qué es dos?");
        assert.deepEqual(await messages(), []);
        await says("about", "Paragraph 2 of 3");
      });

      await step("a cancelled question stays in the chat if another one is being written", async () => {
        await click("ask");
        await write("Otra");
        await click("discard");
        await shows("¿Qué es dos? | Cancelled. Try again");
        assert.equal(await get("question", "value"), "Otra");
        await write("");
      });

      await step("it shows the server's error, and can ask the same again", async () => {
        server.reply = [502, { error: "llm_unauthorized", message: "LiteLLM did not accept the key of this server" }];
        await last(".retry", "click()");
        await shows("did not accept the key");
        server.reply = [200, { answer: first.answer, complete: true }];
        await last(".retry", "click()");
        await shows(`Paragraph 2 of 3 · example.com | You: ¿Qué es dos? | Answer: ${first.answer} | Play`); // as text, not as HTML
        assert.equal((await messages()).length, 1);
        assert.equal(server.questions.at(-1).paragraph, "Two.");
        // What was cancelled or failed is not remembered.
        assert(server.questions.every(({ history }) => history.length === 0));
      });

      await step("a written question, after the reading stops, goes without neighbours if they are not wanted", async () => {
        await click("stop");
        await click("neighbours");
        await write(second.question);
        server.reply = [200, { answer: second.answer, complete: false }];
        // With Shift, Enter is a new line.
        const enter = (shiftKey) => run(`document.getElementById("question").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: ${shiftKey}, cancelable: true }))`);
        assert.equal(await enter(true), true);
        assert.equal(await get("question", "value"), second.question);
        assert.equal(await enter(false), false);
        await shows("it is cut");
        assert.deepEqual(server.questions.at(-1), { question: second.question, paragraph: "Three.", url, history: [first] });
        assert.equal(await run(`chrome.storage.local.get("neighbours").then(({ neighbours }) => neighbours)`), false);
        await click("neighbours");
      });

      await step("pasted text goes without address or neighbours", async () => {
        await click("show-text");
        assert.equal(await get("text-box", "hidden"), false);
        await run(`document.getElementById("text").value = "Texto pegado."; document.querySelector("#voices button").click()`);
        await says("about", "About: “Texto pegado.”");
        assert.equal(await get("return", "hidden"), true);
        assert.equal(await get("text-box", "hidden"), true);
        assert.equal(await get("neighbours", "disabled"), true);
        await write(third.question);
        await click("ask");
        await shows("“Texto pegado.” | You: ¿Qué? | Answer: Tres");
        assert.deepEqual(server.questions.at(-1), { question: third.question, paragraph: "Texto pegado.", history: [first, second] });
        await click("stop");
      });

      const set = (box, value) => run(`{
        const box = document.getElementById("${box}");
        box.value = "${value}";
        box.dispatchEvent(new Event("change"));
      }`);
      const askAgain = async (answer) => {
        const before = server.questions.length;
        server.reply = [200, { answer, complete: true }];
        await write("¿Más?");
        await click("ask");
        await waitFor("the answer is shown", async () => server.questions.length > before && (await get("ask", "hidden")) === false);
        return server.questions.at(-1).history;
      };
      /** How many messages there are above the limit of what is sent, or -1 if there is no limit. */
      const above = async () => (await messages()).indexOf("---");

      await step("it sends as many answers as the settings say, and shows the others, also after the panel closes", async () => {
        assert.equal(await above(), -1);
        await set("remembered", 2);
        assert.equal(await above(), 1);
        await set("remembered", 21); // over the limit
        assert.equal(await get("remembered", "value"), "2");
        await run("location.reload()");
        await sleep(300);
        await shows("¿Qué? | Answer: Tres");
        assert.equal((await messages()).length, 4);
        assert.equal(await above(), 1);
        assert.equal(await get("text-box", "hidden"), true); // because there is a chat
        assert.deepEqual(await askAgain("Cuatro"), [second, third]);
        assert.deepEqual(await askAgain("Cinco"), [third, { question: "¿Más?", answer: "Cuatro" }]);
        assert.equal(await above(), 3);
      });

      await step("it does not send the oldest answers if they are too long for the server", async () => {
        await askAgain("a".repeat(15_000));
        await askAgain("b".repeat(15_000));
        assert.deepEqual((await askAgain("Seis")).map(({ answer }) => answer[0]), ["b"]);
      });

      await step("a long answer is shown from its beginning, and a short one at the end", async () => {
        await askAgain("Un párrafo.\n\n".repeat(80));
        const place = () => run(`(() => {
          const chat = document.getElementById("chat");
          const top = chat.lastElementChild.getBoundingClientRect().top - chat.getBoundingClientRect().top;
          return { top, left: chat.scrollHeight - chat.scrollTop - chat.clientHeight };
        })()`);
        const long = await place();
        assert(long.top >= 0 && long.top < 20 && long.left > 100, JSON.stringify(long));
        await askAgain("Corta");
        assert((await place()).left < 2);
        await click("show-settings"); // it leaves less room for the chat
        await waitFor("the end is still shown", async () => (await place()).left < 2);
        await click("show-settings");
      });

      await step("a new chat begins from nothing, and it can send no answers", async () => {
        await click("new-chat");
        await waitFor("the chat is empty", async () => (await messages()).length === 0);
        assert.equal(await get("new-chat", "hidden"), true);
        assert.deepEqual(await askAgain("Siete"), []);
        await set("remembered", 0);
        assert.equal(await above(), 1);
        assert.deepEqual(await askAgain("Ocho"), []);
        assert.equal(await above(), 2);
        await set("remembered", 3);
        assert.equal(await above(), -1);
        await click("new-chat");
        await waitFor("the chat is empty", async () => (await messages()).length === 0);
      });

      const playing = () => run(`[...document.querySelectorAll("#chat .play")].map(({ textContent }) => textContent).join()`);
      const plays = (expected) => waitFor(`the buttons are ${expected}`, async () => (await playing()) === expected);
      const spanish = "El volcán está junto al lago, y desde allí se puede ver la nieve de la cumbre.";
      const english = "The volcano is next to the lake, and the snow of the summit can be seen from there.";

      await step("it reads an answer aloud, in its language, while the reading waits", async () => {
        await askAgain(spanish);
        await readPage();
        await says("status", "Reading · Paragraph 1");
        await plays("Play");
        await last(".play", "click()");
        await says("status", "Paused · Paragraph 1");
        await waitFor("the answer sounds", async () => (await get("answer-audio", "currentTime")) > 0);
        assert.deepEqual([server.speeches.at(-1), server.voice], [spanish, "prueba"]);
        assert.equal(await get("audio", "paused"), true);
        await click("faster");
        assert.equal(await get("answer-audio", "playbackRate"), 1.05);
        await click("slower");
      });

      await step("an answer can be paused and resumed, and gives way to the reading", async () => {
        await last(".play", "click()");
        assert.equal(await get("answer-audio", "paused"), true);
        const position = await get("answer-audio", "currentTime");
        await last(".play", "click()");
        await waitFor("it goes on", async () => (await get("answer-audio", "currentTime")) > position);
        assert.equal(await get("toggle", "title"), "Play");
        await click("toggle");
        await says("status", "Reading · Paragraph 1");
        assert.equal(await get("toggle", "title"), "Pause");
        assert.equal(await get("answer-audio", "paused"), true);
        await plays("Play");
        const before = server.speeches.length;
        await last(".play", "click()");
        await plays("Pause");
        await run(`{ const audio = document.getElementById("answer-audio"); audio.currentTime = audio.duration - 0.2; }`);
        await plays("Play"); // it ended
        assert.equal(await get("audio", "paused"), true);
        await last(".play", "click()"); // from the beginning, without generating it again
        await waitFor("it starts again", async () => (await get("answer-audio", "paused")) === false && (await get("answer-audio", "currentTime")) < 5);
        assert(server.speeches.slice(before).every((text) => /^(One|Two|Three)\.$/.test(text)));
      });

      await step("recording silences the answer", async () => {
        await record(200);
        assert.equal(await run(`document.getElementById("answer-audio").hasAttribute("src")`), false);
        assert.equal(await run(`document.querySelector("#chat .play").disabled`), true);
        await click("discard");
        await waitFor("it can be read again", () => run(`!document.querySelector("#chat .play").disabled`));
        await click("stop");
      });

      await step("one answer is read at a time, and errors are shown", async () => {
        await askAgain(english);
        await last(".play", "click()");
        await waitFor("it is read", () => server.speeches.at(-1) === english);
        assert.equal(server.voice, "test");
        await plays("Play,Pause");
        await run(`document.querySelector("#chat .play").click()`);
        await plays("Pause,Play");
        await waitFor("the other one is read", () => server.speeches.at(-1) === spanish);
        server.mute = true;
        await last(".play", "click()");
        await shows("failed to read the answer");
        await plays("Play,Play");
        server.mute = false;
        await last(".play", "click()");
        await plays("Play,Pause");
        assert(!(await messages()).at(-1).includes("failed"));
      });

      await step("answers are read when they arrive, unless the settings say otherwise", async () => {
        await run(`chrome.storage.local.remove("readAnswers")`); // as in a new install
        await run("location.reload()");
        await sleep(300);
        await shows("Answer: ");
        assert.equal(await get("read-answers", "checked"), true);
        await askAgain("Llega y se lee.");
        await plays("Play,Play,Pause");
        await waitFor("it is read", () => server.speeches.at(-1) === "Llega y se lee.");
        await click("read-answers");
        await askAgain("Llega y no se lee.");
        await sleep(300);
        assert(!server.speeches.includes("Llega y no se lee."));
        await click("new-chat");
        await waitFor("it is silent", () => run(`!document.getElementById("answer-audio").hasAttribute("src")`));
      });

      await step("only one box is open at the top", async () => {
        const open = async () => [await get("text-box", "hidden"), await get("settings-box", "hidden")].map((hidden) => !hidden);
        await click("show-settings");
        assert.deepEqual(await open(), [false, true]);
        await click("show-text");
        assert.deepEqual(await open(), [true, false]);
        await click("show-text");
        assert.deepEqual(await open(), [false, false]);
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
        await shows("Cannot reach the answer server");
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
