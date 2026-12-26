import { DEFAULT_SERVER } from "./config.js";
import { hostPattern, parseServer, speechUrl } from "./tts.js";
import { cachedVoices, refreshVoices, voiceLabel } from "./voices.js";

const $ = (id) => document.getElementById(id);

const settings = await chrome.storage.local.get({ server: DEFAULT_SERVER, speed: 1 });
const { id: windowId } = await chrome.windows.getCurrent();
let voices = await cachedVoices();

// The server splits the text and streams the audio; the browser plays it.
const audio = new Audio();
audio.onwaiting = () => showStatus("Generating speech…");
audio.onplaying = () => showStatus("Reading");
audio.onpause = () => showStatus("Paused");
audio.onended = () => stop();
audio.onerror = () => {
  if (audio.hasAttribute("src")) stop("The TTS server could not be reached, or it failed to read the text.");
};

function read(text, voice) {
  if (!text.trim()) return stop("There is no text to read.");
  audio.src = speechUrl(settings.server, voice, text);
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

/** Also closes the connection, so the server stops generating. */
function stop(error = "") {
  audio.removeAttribute("src");
  audio.load();
  showStatus(error, Boolean(error));
}

function showStatus(message, isError = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", isError);
  const active = audio.hasAttribute("src");
  $("toggle").textContent = active && !audio.paused ? "Pause" : "Play";
  $("toggle").disabled = $("stop").disabled = !active;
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
  $("text").value = request.text;
  read(request.text, request.voice);
}

function renderVoices() {
  $("voices").replaceChildren(...voices.map((item) => {
    const button = document.createElement("button");
    button.textContent = voiceLabel(item);
    button.onclick = () => read($("text").value, item.id);
    return button;
  }));
}

$("toggle").onclick = () => (audio.paused ? play() : audio.pause());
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
  if (!audio.hasAttribute("src")) showStatus(error.message, true);
}
