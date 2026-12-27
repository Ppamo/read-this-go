import { MAX_SECONDS, Recorder } from "./recorder.js";
import { announce, languages, transcribe } from "./stt.js";

const $ = (id) => document.getElementById(id);

/** The part of the side panel that turns speech into text. */
export class Question {
  #settings;
  #changed;
  #state = "idle"; // or "opening" the microphone, "recording", "transcribing"
  #recorder = null;
  #controller = null; // of what is in progress, to discard it
  #clock;

  /**
   * `settings` has the address `sttServer` and the `language`. `changed` is
   * called when the state changes, to pause and resume the reading.
   */
  constructor(settings, changed) {
    this.#settings = settings;
    this.#changed = changed;
    $("language").replaceChildren(...languages.map(({ id, name }) => new Option(name, id)));
    $("language").value = settings.language;
    $("language").onchange = ({ target }) => {
      settings.language = target.value;
      chrome.storage.local.set({ language: target.value });
    };
    $("record").onclick = () => (this.#state === "idle" ? this.#record() : this.#finish());
    $("discard").onclick = () => this.#discard();
    $("copy").onclick = () => this.#copy();
    $("question").oninput = () => this.#render();
    this.#render();
    this.#watchPermission();
  }

  /** Whether the microphone is in use, so nothing should sound. */
  get listening() {
    return this.#state === "opening" || this.#state === "recording";
  }

  /** Whether the servers should be left free for the question. */
  get busy() {
    return this.#state !== "idle";
  }

  async #record() {
    const controller = (this.#controller = new AbortController());
    this.#set("opening", "Opening the microphone…");
    try {
      if ((await microphonePermission()).state !== "granted") {
        // Chrome does not show its prompt in a side panel, but it does in a tab.
        await chrome.tabs.create({ url: "microphone.html" });
        this.#end("Allow the microphone in the tab that was opened, and then press Record.");
        return;
      }
      const recorder = await Recorder.start();
      if (controller.signal.aborted) return recorder.discard();
      this.#recorder = recorder;
      announce(this.#settings.sttServer, $("language").value);
      this.#startClock();
      recorder.stopped.then(() => {
        if (this.#recorder === recorder) this.#finish(); // the microphone was unplugged
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      this.#end(error.name === "NotFoundError" ? "No microphone was found." : `The microphone cannot be used: ${error.message}`, true);
    }
  }

  #startClock() {
    const start = performance.now();
    const tick = () => {
      const seconds = Math.floor((performance.now() - start) / 1000);
      if (seconds >= MAX_SECONDS) this.#finish();
      else this.#set("recording", `Recording… ${seconds} s of ${MAX_SECONDS}`);
    };
    this.#clock = setInterval(tick, 250);
    tick();
  }

  async #finish() {
    if (this.#state !== "recording") return;
    const { signal } = this.#controller;
    const recorder = this.#recorder;
    this.#recorder = null;
    clearInterval(this.#clock);
    this.#set("transcribing", "Transcribing…");
    try {
      const wav = await recorder.stop();
      if (signal.aborted) return;
      const text = await transcribe(this.#settings.sttServer, $("language").value, wav, signal);
      if (signal.aborted) return;
      if (text) $("question").value = text;
      this.#end(text ? "Check the text, and correct it if needed." : "No speech was heard.");
    } catch (error) {
      if (!signal.aborted) this.#end(error.name === "EncodingError" ? "Nothing was recorded." : error.message, true);
    }
  }

  #discard() {
    this.#controller.abort();
    this.#recorder?.discard();
    this.#end("Discarded.");
  }

  #end(message, isError = false) {
    clearInterval(this.#clock);
    this.#recorder = null;
    this.#set("idle", message, isError);
  }

  #set(state, message, isError = false) {
    const changed = state !== this.#state;
    this.#state = state;
    this.#show(message, isError);
    this.#render();
    if (changed) this.#changed();
  }

  #show(message, isError = false) {
    const status = $("question-status");
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle("error", isError);
  }

  #render() {
    $("record").textContent = this.#state === "recording" ? "Finish" : "Record";
    $("record").disabled = this.#state === "opening" || this.#state === "transcribing";
    $("record").classList.toggle("recording", this.#state === "recording");
    $("discard").disabled = !this.busy;
    $("language").disabled = this.busy;
    $("copy").disabled = !$("question").value;
  }

  async #copy() {
    await navigator.clipboard.writeText($("question").value);
    this.#show("Copied.");
  }

  async #watchPermission() {
    const permission = await microphonePermission();
    permission.onchange = () => {
      if (permission.state === "granted" && !this.busy) this.#show("The microphone is allowed. Press Record.");
    };
  }
}

function microphonePermission() {
  return navigator.permissions.query({ name: "microphone" });
}
