import { DEFAULT_SERVER } from "./config.js";
import { modes } from "./modes/index.js";
import { selection } from "./modes/selection.js";
import { Player } from "./player.js";
import { hostPattern, parseServer, speechUrl } from "./tts.js";
import { cachedVoices, refreshVoices, voiceLabel } from "./voices.js";

const SPEED_STEP = 0.05;
const MIN_SPEED = 0.5;
const MAX_SPEED = 4;

const $ = (id) => document.getElementById(id);

const settings = await chrome.storage.local.get({ server: DEFAULT_SERVER, speed: 1 });
const { id: windowId } = await chrome.windows.getCurrent();
let voices = await cachedVoices();

// What is being read: { segments, voice, segment, direction, heard }. Null when stopped.
let reading = null;

const audio = $("audio");
audio.onwaiting = () => showStatus("Generating speech…");
audio.onplaying = () => {
  reading.heard = true;
  showStatus("Reading");
};
audio.onpause = () => showStatus("Paused");
audio.onended = () => showStatus("Generating speech…");
const player = new Player(audio, {
  play,
  finished: () => move("next"),
  noSpeech: () => move(reading.segment.hasPrevious ? reading.direction : "next"),
  failed: () => stop("The TTS server could not be reached, or it failed to read the text."),
});

/** Reads what a mode finds, one segment after another. See modes/index.js. */
function read(mode, data, voice) {
  stop();
  reading = { segments: mode.read(data), voice, segment: null, heard: false };
  move("next");
}

/** Goes to the "next" or the "previous" segment, even if the current one has not ended. */
async function move(direction) {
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
  setSpeed();
  showStatus("Generating speech…");
  player.open(speechUrl(settings.server, current.voice, current.segment.text));
}

function play() {
  audio.play().catch((error) => {
    // Autoplay was blocked: wait for the user to press Play.
    if (error.name === "NotAllowedError") showStatus("Paused");
  });
}

function stop(error = "") {
  reading?.segments.return().catch(console.warn);
  reading = null;
  player.close();
  showStatus(error, Boolean(error));
}

function showStatus(message, isError = false) {
  const label = reading?.segment?.label;
  $("status").textContent = label ? `${message} · ${label}` : message;
  $("status").classList.toggle("error", isError);
  const loaded = audio.hasAttribute("src");
  $("toggle").textContent = loaded && !audio.paused ? "Pause" : "Play";
  $("toggle").disabled = !loaded;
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

$("server").value = settings.server;
$("settings").onsubmit = async (event) => {
  event.preventDefault();
  const status = $("settings-status");
  status.className = "error";
  try {
    const server = parseServer($("server").value);
    // Must be the first await: Chrome only shows the prompt during a user action.
    if (!(await chrome.permissions.request({ origins: [hostPattern(server)] }))) {
      status.textContent = "Permission to contact that server was not granted.";
      return;
    }
    settings.server = server;
    $("server").value = server;
    await chrome.storage.local.set({ server });
    status.textContent = "Testing…";
    voices = await refreshVoices();
    renderVoices();
    status.className = "";
    status.textContent = `Saved. Voices available: ${voices.length}.`;
  } catch (error) {
    status.textContent = error instanceof TypeError ? "That is not a valid address." : error.message;
  }
};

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
