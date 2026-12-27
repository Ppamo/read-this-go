import { Chat } from "./chat.js";
import { ask } from "./llm.js";
import { MAX_SECONDS, Recorder } from "./recorder.js";
import { announce, languages, transcribe } from "./stt.js";

const $ = (id) => document.getElementById(id);

/** The part of the side panel for questions, which can be spoken or written. */
export class Question {
  #settings;
  #current;
  #changed;
  #chat;
  #blank = true; // the box
  #state = "idle"; // or "opening" the microphone, "recording", "transcribing", "asking"
  #recorder = null;
  #asked = null; // the message that waits for its answer
  #controller = null; // of what is in progress, to discard it
  #clock;
  // What the question is about is fixed when the person begins to speak or to
  // write it, because the reading can go on before they press Ask.
  #context = null; // of the question in the box
  #spokenContext = null; // of the one being recorded or transcribed

  /**
   * `settings` has what Chat needs, the addresses `sttServer` and `answerServer`,
   * whether to send the `neighbours`, and whether to read the answers aloud when
   * they arrive, `readAnswers`. `current` returns what was read last, or null:
   * call contextChanged() when it changes. `writing` is called when the person
   * begins to write, to pause the reading. `changed` is called when the state
   * changes, or an answer begins or ceases to be read aloud, for the same.
   */
  constructor(settings, current, writing, changed) {
    this.#settings = settings;
    this.#current = current;
    this.#changed = changed;
    this.#chat = new Chat(settings, changed, (message) => this.#ask(message));
    $("language").replaceChildren(...languages.map(({ id, name }) => (
      Object.assign(new Option(id.slice(0, 2).toUpperCase(), id), { title: name, ariaLabel: name })
    )));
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
    $("ask").onclick = () => {
      this.#send();
      $("question").focus(); // the button is hidden now
    };
    $("question").onkeydown = (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      this.#send();
    };
    $("question").oninput = ({ target }) => {
      const begins = this.#blank && target.value.trim();
      this.#context = target.value.trim() ? this.#context ?? this.#current() : null;
      this.#render();
      if (begins) writing();
    };
    this.#render();
    this.#watchPermission();
  }

  /** Whether the microphone is in use, so nothing should sound. */
  get listening() {
    return this.#state === "opening" || this.#state === "recording";
  }

  /** Whether an answer is being read aloud, so nothing else should sound. */
  get speaking() {
    return this.#chat.speaking;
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

  /** Pauses the answer that is being read, if any. */
  quiet() {
    if (this.speaking) this.#chat.pause();
  }

  /** Shows what was asked before the panel opened. Returns whether there was something. */
  async load() {
    await this.#chat.load();
    return !this.#chat.empty;
  }

  /** Call it when the `speed` or `remembered` change in the settings. */
  settingsChanged() {
    this.#chat.setSpeed();
    this.#chat.showLimit();
  }

  contextChanged() {
    this.#render();
  }

  async #record() {
    const controller = (this.#controller = new AbortController());
    this.#spokenContext = this.#current();
    this.#chat.silence();
    this.#set("opening", "Opening the microphone…");
    try {
      if ((await microphonePermission()).state !== "granted") {
        // Chrome does not show its prompt in a side panel, but it does in a tab.
        await chrome.tabs.create({ url: "microphone.html" });
        this.#end("Allow the microphone in the tab that was opened, and then press the microphone here.");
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
      this.#end(text ? "Check the text, and send it." : "No speech was heard.");
      if (text) $("question").focus();
    } catch (error) {
      if (!signal.aborted) this.#end(error.name === "EncodingError" ? "Nothing was recorded." : error.message, true);
    }
  }

  /** Sends what is in the box. */
  #send() {
    const question = $("question").value.trim();
    if (!question || this.#state !== "idle") return;
    const context = this.#context ?? this.#current();
    $("question").value = "";
    this.#context = null; // the next question can be about something else
    this.#ask({ id: crypto.randomUUID(), question, context, about: context && describe(context) });
  }

  /** Asks a message of the chat, which can be one that failed. */
  async #ask(message) {
    const { signal } = (this.#controller = new AbortController());
    const { paragraph, previous, next, url } = message.context ?? {};
    const context = { paragraph, url, ...(this.#settings.neighbours && { previous, next }), history: this.#chat.remembered };
    this.#asked = message;
    this.#chat.ask(message);
    this.#startClock("asking", (seconds) => {
      this.#chat.wait(seconds);
      return "";
    });
    try {
      const { answer, complete } = await ask(this.#settings.answerServer, message.question, context, signal);
      if (signal.aborted) return;
      await this.#chat.answer(message, answer, complete);
      if (signal.aborted) return;
      this.#end("");
      if (this.#settings.readAnswers) this.#chat.speak(message);
    } catch (error) {
      if (signal.aborted) return;
      this.#chat.fail(message, error.message);
      this.#end("");
    }
  }

  /** Discards what is in progress. A question goes back to its box, unless there is another one. */
  #discard() {
    this.#controller.abort();
    this.#recorder?.discard();
    const asked = this.#asked;
    if (asked && $("question").value.trim()) {
      this.#chat.fail(asked, "Cancelled.");
    } else if (asked) {
      this.#chat.remove(asked);
      $("question").value = asked.question;
      this.#context = asked.context;
    }
    this.#end(asked ? "" : "Discarded.");
    $("question").focus();
  }

  #end(message, isError = false) {
    clearInterval(this.#clock);
    this.#recorder = null;
    this.#spokenContext = null;
    this.#asked = null;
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
    const idle = this.#state === "idle";
    const recording = this.#state === "recording";
    const asking = this.#state === "asking";
    const record = $("record");
    record.classList.toggle("recording", recording);
    record.title = record.ariaLabel = recording ? "Finish" : "Record a question";
    record.disabled = !idle && !recording;
    $("discard").hidden = idle;
    $("discard").textContent = asking ? "Cancel" : "Discard";
    $("ask").hidden = !idle;
    this.#blank = !$("question").value.trim();
    $("ask").disabled = this.#blank;
    $("question-options").hidden = this.#transcribes; // there is no room, and they cannot change
    $("new-chat").disabled = asking;
    this.#chat.allow({ play: !this.#transcribes, retry: idle });
    const context = this.#spokenContext ?? this.#context ?? this.#current();
    $("about").textContent = `About: ${context ? describe(context) : "only the question, as nothing was read"}`;
    $("neighbours").disabled = !context?.previous && !context?.next;
  }

  async #watchPermission() {
    const permission = await microphonePermission();
    permission.onchange = () => {
      if (permission.state === "granted" && this.#state === "idle") this.#show("The microphone is allowed. Press it to record.");
    };
  }
}

/** Such as "Paragraph 2 of 9 · example.com". Selected and pasted text has no label. */
function describe({ label, paragraph, url }) {
  const words = paragraph.trim().replace(/\s+/g, " ");
  const host = url && new URL(url).host;
  return [label ?? `“${words.length > 40 ? `${words.slice(0, 40)}…` : words}”`, host].filter(Boolean).join(" · ");
}

function microphonePermission() {
  return navigator.permissions.query({ name: "microphone" });
}
