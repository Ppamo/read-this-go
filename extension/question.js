import { Answer } from "./answer.js";
import * as history from "./history.js";
import { ask } from "./llm.js";
import { MAX_SECONDS, Recorder } from "./recorder.js";
import { announce, languages, transcribe } from "./stt.js";

const $ = (id) => document.getElementById(id);

/** The part of the side panel for questions, which can be spoken or written. */
export class Question {
  #settings;
  #current;
  #changed;
  #answer;
  #state = "idle"; // or "opening" the microphone, "recording", "transcribing", "asking"
  #recorder = null;
  #controller = null; // of what is in progress, to discard it
  #clock;
  // What the question is about is fixed when the person begins to speak or to
  // write it, because the reading can go on before they press Ask.
  #context = null; // of the question in the box
  #spokenContext = null; // of the one being recorded or transcribed

  /**
   * `settings` has what Answer needs, the addresses `sttServer` and `answerServer`,
   * whether to send the `neighbours`, and how many answers are `remembered`. `current` returns what was read last, or
   * null: call contextChanged() when it changes. `changed` is called when the
   * state changes, or the answer begins or ceases to be read aloud, to pause and
   * resume the reading.
   */
  constructor(settings, current, changed) {
    this.#settings = settings;
    this.#current = current;
    this.#changed = changed;
    this.#answer = new Answer(settings, changed, (message) => this.#show(message, true));
    $("language").replaceChildren(...languages.map(({ id, name }) => new Option(name, id)));
    $("language").value = settings.language;
    $("language").onchange = ({ target }) => {
      settings.language = target.value;
      chrome.storage.local.set({ language: target.value });
    };
    $("record").onclick = () => (this.#state === "idle" ? this.#record() : this.#finish());
    $("discard").onclick = () => this.#discard();
    $("neighbours").checked = settings.neighbours;
    $("neighbours").onchange = ({ target }) => {
      settings.neighbours = target.checked;
      chrome.storage.local.set({ neighbours: target.checked });
    };
    $("ask").onclick = () => this.#ask();
    $("forget").onclick = () => history.keep(0);
    history.watch(showHistory);
    history.load().then(showHistory);
    $("question").oninput = ({ target }) => {
      this.#context = target.value.trim() ? this.#context ?? this.#current() : null;
      this.#render();
    };
    this.#render();
    this.#watchPermission();
  }

  /** Whether the microphone is in use, so nothing should sound. */
  get listening() {
    return this.#state === "opening" || this.#state === "recording";
  }

  /** Whether the answer is being read aloud, so nothing else should sound. */
  get speaking() {
    return this.#answer.speaking;
  }

  /**
   * Whether the TTS server should not get ready what comes next: the STT server
   * runs on the same machine, and the answer goes first.
   */
  get busy() {
    return this.#transcribes || this.speaking;
  }

  get #transcribes() {
    return this.listening || this.#state === "transcribing";
  }

  /** Pauses the answer, if it is being read. */
  quiet() {
    if (this.speaking) this.#answer.pause();
  }

  /** Call it when the `speed` in the settings changes. */
  setSpeed() {
    this.#answer.setSpeed();
  }

  contextChanged() {
    this.#render();
  }

  async #record() {
    const controller = (this.#controller = new AbortController());
    this.#spokenContext = this.#current();
    this.#answer.close();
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
      this.#startClock("recording", (seconds) => `Recording… ${seconds} s of ${MAX_SECONDS}`);
      recorder.stopped.then(() => {
        if (this.#recorder === recorder) this.#finish(); // the microphone was unplugged
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      this.#end(error.name === "NotFoundError" ? "No microphone was found." : `The microphone cannot be used: ${error.message}`, true);
    }
  }

  #startClock(state, message) {
    const start = performance.now();
    const tick = () => {
      const seconds = Math.floor((performance.now() - start) / 1000);
      if (state === "recording" && seconds >= MAX_SECONDS) this.#finish();
      else this.#set(state, message(seconds));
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
      if (text) {
        $("question").value = text;
        this.#context = this.#spokenContext;
      }
      this.#end(text ? "Check the text, and press Ask." : "No speech was heard.");
    } catch (error) {
      if (!signal.aborted) this.#end(error.name === "EncodingError" ? "Nothing was recorded." : error.message, true);
    }
  }

  async #ask() {
    const { signal } = (this.#controller = new AbortController());
    this.#answer.show("");
    this.#startClock("asking", (seconds) => `Waiting for the answer… ${seconds} s`);
    const { paragraph, previous, next, url } = this.#context ?? this.#current() ?? {};
    const context = { paragraph, url, ...(this.#settings.neighbours && { previous, next }) };
    const question = $("question").value.trim();
    try {
      const before = await history.load();
      if (signal.aborted) return;
      const { answer, complete } = await ask(this.#settings.answerServer, question, { ...context, history: before }, signal);
      if (signal.aborted) return;
      await history.remember(question, answer, this.#settings.remembered);
      this.#answer.show(answer);
      this.#context = null; // the next question can be about something else
      this.#end(complete ? "" : "The answer was too long, and it is cut.");
    } catch (error) {
      if (!signal.aborted) this.#end(error.message, true);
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
    this.#spokenContext = null;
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
    const idle = this.#state === "idle";
    $("record").disabled = !idle && this.#state !== "recording";
    $("record").classList.toggle("recording", this.#state === "recording");
    $("discard").disabled = idle;
    $("language").disabled = !idle;
    $("speak").disabled = this.#transcribes;
    $("ask").disabled = !idle || !$("question").value.trim();
    const context = this.#spokenContext ?? this.#context ?? this.#current();
    $("about").textContent = `About: ${describe(context)}`;
    $("neighbours").disabled = !context?.previous && !context?.next;
  }

  async #watchPermission() {
    const permission = await microphonePermission();
    permission.onchange = () => {
      if (permission.state === "granted" && this.#state === "idle") this.#show("The microphone is allowed. Press Record.");
    };
  }
}

function showHistory({ length }) {
  $("history").hidden = !length;
  $("history-status").textContent = length === 1 ? "With the last answer" : `With the last ${length} answers`;
}

/** Such as "Paragraph 2 of 9 · example.com". Selected and pasted text has no label. */
function describe(context) {
  if (!context) return "only the question, as nothing was read";
  const { label, paragraph, url } = context;
  const words = paragraph.trim().replace(/\s+/g, " ");
  const host = url && new URL(url).host;
  return [label ?? `“${words.length > 40 ? `${words.slice(0, 40)}…` : words}”`, host].filter(Boolean).join(" · ");
}

function microphonePermission() {
  return navigator.permissions.query({ name: "microphone" });
}
