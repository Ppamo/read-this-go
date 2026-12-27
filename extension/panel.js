import { DEFAULT_ANSWER_SERVER, DEFAULT_SERVER, DEFAULT_STT_SERVER } from "./config.js";
import { checkServer as checkAnswerServer } from "./llm.js";
import { modes } from "./modes/index.js";
import { selection } from "./modes/selection.js";
import { Player } from "./player.js";
import { Question } from "./question.js";
import { checkServer as checkSttServer, languages } from "./stt.js";
import { hostPattern, parseServer, speechUrl } from "./tts.js";
import { cachedVoices, refreshVoices, voiceLabel } from "./voices.js";

const SPEED_STEP = 0.05;
const MIN_SPEED = 0.5;
const MAX_SPEED = 4;
const DEFAULT_SETTINGS = {
  server: DEFAULT_SERVER,
  sttServer: DEFAULT_STT_SERVER,
  answerServer: DEFAULT_ANSWER_SERVER,
  language: languages[0].id, // of the questions
  neighbours: true, // send them with the questions
  speed: 1,
  preload: true,
  pause: 0.6, // seconds between paragraphs, at any speed
};

const $ = (id) => document.getElementById(id);

const settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
const { id: windowId } = await chrome.windows.getCurrent();
let voices = await cachedVoices();

// What is being read: { segments, voice, tabId, url, segment, direction, heard }. Null when stopped.
let reading = null;

// What was read last, also after it stops, for the questions: { label, paragraph, previous, next, url }.
let context = null;

const audio = $("audio");
// The browser's own controls can also start it.
audio.onplay = () => {
  if (question.listening) audio.pause();
};
audio.onwaiting = () => showStatus("Generating speech…");
audio.onplaying = () => {
  reading.heard = true;
  showStatus("Reading");
};
audio.onpause = () => showStatus("Paused");
audio.onended = () => showStatus("Generating speech…");
const player = new Player(audio, {
  play,
  downloaded: preloadNext,
  finished: () => move("next", performance.now() + settings.pause * 1000),
  noSpeech: () => move(reading.segment.hasPrevious ? reading.direction : "next"),
  failed: () => stop("The TTS server could not be reached, or it failed to read the text."),
});

// The reading waits while the person speaks, and goes on only when they press
// Play. The next paragraph is not preloaded until the question is ready.
const question = new Question(settings, () => context, () => {
  if (question.listening) audio.pause();
  if (question.busy) player.stopPreloading();
  else preloadNext();
  updateButtons();
});

/** Reads what a mode finds, one segment after another. See modes/index.js. */
function read(mode, data, voice) {
  stop();
  reading = { segments: mode.read(data), voice, tabId: data.tabId, url: data.url, segment: null, heard: false };
  move("next");
}

/**
 * Goes to the "next" or the "previous" segment, even if the current one has not
 * ended. It is not heard before `startAt`, a time of performance.now().
 */
async function move(direction, startAt = 0) {
  const current = reading;
  current.direction = direction;
  const turn = (current.turn = Symbol());
  player.close();
  showStatus("Generating speech…");
  let result;
  try {
    result = await current.segments.next(direction);
  } catch (error) {
    if (reading === current) stop(error.message);
    return;
  }
  // The user may have stopped, or skipped again, in the meantime.
  if (reading !== current || current.turn !== turn) return;
  if (result.done) return stop(current.heard ? "" : "There is no text to read.");

  current.segment = result.value;
  const { label, text, previousText, nextText } = current.segment;
  context = { label, paragraph: text, previous: previousText, next: nextText, url: current.url };
  question.contextChanged();
  setSpeed();
  showStatus(startAt > performance.now() ? "Waiting…" : "Generating speech…");
  player.open(speechUrl(settings.server, current.voice, current.segment.text), startAt);
  preloadNext(); // if this one was preloaded, all of it may be here
}

/**
 * Gets the next segment ready while the current one is read. Not before all of
 * the current one has arrived: the server generates one text at a time.
 */
function preloadNext() {
  const text = reading?.segment?.nextText;
  if (settings.preload && text && player.downloaded && !question.busy) {
    player.preload(speechUrl(settings.server, reading.voice, text));
  }
}

function play() {
  if (question.listening) return showStatus("Paused");
  audio.play().catch((error) => {
    // Autoplay was blocked: wait for the user to press Play.
    if (error.name === "NotAllowedError") showStatus("Paused");
  });
}

function stop(error = "") {
  reading?.segments.return().catch(console.warn);
  reading = null;
  player.close();
  player.cancelPreload();
  showStatus(error, Boolean(error));
}

function showStatus(message, isError = false) {
  const label = reading?.segment?.label;
  $("status").textContent = label ? `${message} · ${label}` : message;
  $("status").classList.toggle("error", isError);
  updateButtons();
}

function updateButtons() {
  const loaded = audio.hasAttribute("src");
  $("toggle").textContent = loaded && !audio.paused ? "Pause" : "Play";
  $("toggle").disabled = !loaded || question.listening;
  $("back").disabled = !reading?.segment;
  $("next").disabled = !reading?.segment?.hasNext;
  $("stop").disabled = !reading;
}

// The default rate is the one used after a new text is loaded.
function setSpeed() {
  audio.defaultPlaybackRate = audio.playbackRate = settings.speed;
}

// Text sent from the context menu. It can arrive before or after this page loads.
let lastRequest;
function handleRequest(request) {
  if (!request || request.windowId !== windowId || request.id === lastRequest) return;
  lastRequest = request.id;
  chrome.storage.session.remove("request");
  const { mode, data, voice } = request;
  if (data.text) $("text").value = data.text;
  read(modes.find(({ id }) => id === mode), data, voice);
}

// Closing the window closes its tabs too. Pasted text has no tab.
chrome.tabs.onRemoved.addListener((tabId) => {
  if (reading?.tabId === tabId) window.close();
});

function renderVoices() {
  $("voices").replaceChildren(...voices.map((item) => {
    const button = document.createElement("button");
    button.textContent = `Read in ${voiceLabel(item)}`;
    button.onclick = () => read(selection, { text: $("text").value }, item.id);
    return button;
  }));
}

$("toggle").onclick = () => (audio.paused ? play() : audio.pause());
$("next").onclick = () => move("next");
// `detail` counts the clicks made in a row, and is 0 for the keyboard.
$("back").onclick = ({ detail }) => {
  const isDouble = detail > 0 && detail % 2 === 0;
  if (isDouble && reading.segment.hasPrevious) move("previous");
  else player.rewind();
};
$("stop").onclick = () => stop();

function changeSpeed(change) {
  // Rounded because adding decimals is not exact: 1.1 + 0.05 is 1.1500000000000001.
  settings.speed = Math.round((settings.speed + change) * 100) / 100;
  chrome.storage.local.set({ speed: settings.speed });
  setSpeed();
  showSpeed();
}

function showSpeed() {
  $("speed").textContent = `${settings.speed}×`;
  $("slower").disabled = settings.speed <= MIN_SPEED;
  $("faster").disabled = settings.speed >= MAX_SPEED;
}

$("slower").onclick = () => changeSpeed(-SPEED_STEP);
$("faster").onclick = () => changeSpeed(SPEED_STEP);
showSpeed();

$("preload").checked = settings.preload;
$("preload").onchange = ({ target }) => {
  settings.preload = target.checked;
  chrome.storage.local.set({ preload: settings.preload });
  if (settings.preload) preloadNext();
  else player.cancelPreload();
};

$("pause").value = settings.pause;
$("pause").onchange = ({ target }) => {
  // An empty box counts as valid, but is not a number.
  if (target.validity.valid && target.value) {
    settings.pause = target.valueAsNumber;
    chrome.storage.local.set({ pause: settings.pause });
  }
  target.value = settings.pause;
};

/** Saves the address in a form as the setting `key`. `test` returns what to say if it works. */
function serverForm(form, key, test) {
  const input = form.querySelector("input");
  const status = form.querySelector("[role=status]");
  input.value = settings[key];
  form.onsubmit = async (event) => {
    event.preventDefault();
    status.className = "error";
    try {
      const server = parseServer(input.value);
      // Must be the first await: Chrome only shows the prompt during a user action.
      if (!(await chrome.permissions.request({ origins: [hostPattern(server)] }))) {
        status.textContent = "Permission to contact that server was not granted.";
        return;
      }
      settings[key] = server;
      input.value = server;
      await chrome.storage.local.set({ [key]: server });
      status.textContent = "Testing…";
      const result = await test(server);
      status.className = "";
      status.textContent = `Saved. ${result}`;
    } catch (error) {
      status.textContent = error instanceof TypeError ? "That is not a valid address." : error.message;
    }
  };
}

serverForm($("settings"), "server", async () => {
  voices = await refreshVoices();
  renderVoices();
  return `Voices available: ${voices.length}.`;
});
serverForm($("stt-settings"), "sttServer", async (server) => {
  await checkSttServer(server);
  return "The server is ready.";
});
serverForm($("answer-settings"), "answerServer", async (server) => {
  await checkAnswerServer(server);
  return "The model can be used.";
});

chrome.storage.session.onChanged.addListener(({ request }) => handleRequest(request?.newValue));
showStatus("");
handleRequest((await chrome.storage.session.get("request")).request);
renderVoices();
try {
  voices = await refreshVoices();
  renderVoices();
} catch (error) {
  if (!reading) showStatus(error.message, true);
}
