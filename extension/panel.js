import { DEFAULT_SERVER } from "./config.js";
import { Player } from "./player.js";
import { splitText } from "./text.js";
import { hostPattern, parseServer, synthesize } from "./tts.js";
import { cachedVoices, refreshVoices, voiceLabel } from "./voices.js";

const $ = (id) => document.getElementById(id);
const STATUS = { idle: "", loading: "Generating speech…", playing: "Reading", paused: "Paused" };

const settings = await chrome.storage.local.get({ server: DEFAULT_SERVER, speed: 1 });
const { id: windowId } = await chrome.windows.getCurrent();
let voices = await cachedVoices();
let voice; // id of the voice in use

const player = new Player({
  audio: new Audio(),
  synthesize: (text, options, signal) => synthesize(settings.server, { text, ...options }, signal),
  onChange: render,
});

function read(text, voiceId) {
  voice = voiceId;
  const chunks = splitText(text, voices.find(({ id }) => id === voiceId)?.language);
  $("chunks").replaceChildren(...chunks.map((chunk, index) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.textContent = chunk;
    button.onclick = () => player.playFrom(index);
    item.append(button);
    return item;
  }));
  player.load(chunks, { voice, speed: settings.speed });
  if (!chunks.length) $("status").textContent = "There is no text to read.";
}

function render() {
  const { status, index, chunks, error } = player;
  const active = status !== "idle";
  $("status").textContent = error?.message
    ?? (active ? `${STATUS[status]} (${index + 1} of ${chunks.length})` : "");
  $("status").classList.toggle("error", status === "error");
  $("toggle").textContent = status === "playing" || status === "loading" ? "Pause" : "Play";
  $("toggle").disabled = !chunks.length;
  $("stop").disabled = !active;
  $("previous").disabled = !active || index === 0;
  $("next").disabled = !active || index >= chunks.length - 1;
  [...$("chunks").children].forEach((item, i) => {
    const button = item.firstChild;
    const current = active && i === index;
    if (current === button.hasAttribute("aria-current")) return;
    button.toggleAttribute("aria-current", current);
    if (current) button.scrollIntoView({ block: "nearest" });
  });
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

$("toggle").onclick = () =>
  player.status === "playing" || player.status === "loading" ? player.pause() : player.resume();
$("stop").onclick = () => player.stop();
$("previous").onclick = () => player.playFrom(player.index - 1);
$("next").onclick = () => player.playFrom(player.index + 1);

$("speed").value = settings.speed;
$("speed").onchange = () => {
  settings.speed = Number($("speed").value);
  chrome.storage.local.set({ speed: settings.speed });
  player.setOptions({ voice, speed: settings.speed });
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
handleRequest((await chrome.storage.session.get("request")).request);
render();
renderVoices();
try {
  voices = await refreshVoices();
  renderVoices();
} catch (error) {
  if (player.status === "idle") {
    $("status").textContent = error.message;
    $("status").classList.add("error");
  }
}
