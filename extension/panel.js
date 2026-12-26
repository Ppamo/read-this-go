import { DEFAULT_SERVER } from "./config.js";
import { modes } from "./modes/index.js";
import { selection } from "./modes/selection.js";
import { hasNoSpeech, hostPattern, parseServer, speechUrl } from "./tts.js";
import { cachedVoices, refreshVoices, voiceLabel } from "./voices.js";

const $ = (id) => document.getElementById(id);

const settings = await chrome.storage.local.get({ server: DEFAULT_SERVER, speed: 1 });
const { id: windowId } = await chrome.windows.getCurrent();
let voices = await cachedVoices();

// What is being read: { segments, voice, segment, heard }. Null when stopped.
let reading = null;

// The server splits the text and streams the audio; the browser plays it.
const audio = new Audio();
audio.onwaiting = () => showStatus("Generating speech…");
audio.onplaying = () => {
  reading.heard = true;
  showStatus("Reading");
};
audio.onpause = () => showStatus("Paused");
audio.onended = () => next();
audio.onerror = async () => {
  if (!audio.hasAttribute("src")) return;
  const { src } = audio;
  const skip = await hasNoSpeech(src);
  if (audio.src !== src) return; // stopped or skipped in the meantime
  if (skip) next();
  else stop("The TTS server could not be reached, or it failed to read the text.");
};

/** Reads what a mode finds, one segment after another. See modes/index.js. */
function read(mode, data, voice) {
  stop();
  reading = { segments: mode.read(data), voice, segment: null, heard: false };
  next();
}

/** Moves on to the next segment, even if the current one has not ended. */
async function next() {
  const current = reading;
  const turn = (current.turn = Symbol());
  unload();
  showStatus("Generating speech…");
  let result;
  try {
    result = await current.segments.next();
  } catch (error) {
    if (reading === current) stop(error.message);
    return;
  }
  // The user may have stopped, or skipped again, in the meantime.
  if (reading !== current || current.turn !== turn) return;
  if (result.done) return stop(current.heard ? "" : "There is no text to read.");

  current.segment = result.value;
  audio.src = speechUrl(settings.server, current.voice, current.segment.text);
  setSpeed();
  showStatus("Generating speech…");
  play();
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
  unload();
  showStatus(error, Boolean(error));
}

/** Also closes the connection, so the server stops generating. */
function unload() {
  audio.removeAttribute("src");
  audio.load();
}

function showStatus(message, isError = false) {
  const label = reading?.segment?.label;
  $("status").textContent = label ? `${message} · ${label}` : message;
  $("status").classList.toggle("error", isError);
  const loaded = audio.hasAttribute("src");
  $("toggle").textContent = loaded && !audio.paused ? "Pause" : "Play";
  $("toggle").disabled = !loaded;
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
$("next").onclick = () => next();
$("stop").onclick = () => stop();

$("speed").value = settings.speed;
$("speed").onchange = () => {
  settings.speed = Number($("speed").value);
  chrome.storage.local.set({ speed: settings.speed });
  setSpeed();
};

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
