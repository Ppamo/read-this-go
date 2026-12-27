import { Player } from "./player.js";
import { speechUrl } from "./tts.js";
import { cachedVoices } from "./voices.js";

const $ = (id) => document.getElementById(id);

/** The answer in the side panel, which can be read aloud. */
export class Answer {
  #settings;
  #changed;
  #audio = $("answer-audio");
  #player;
  #opened = null; // identifies what the player has, once it was asked for
  #speaking = false; // or about to, when its audio arrives
  #finished = false;

  /**
   * `settings` has the address of the TTS `server`, the `speed`, and the `language`
   * of the questions. `changed` is called when it begins or ceases to speak, and
   * `failed` with a message if it cannot.
   */
  constructor(settings, changed, failed) {
    this.#settings = settings;
    this.#changed = changed;
    const fail = (message) => {
      this.close();
      failed(message);
    };
    this.#player = new Player(this.#audio, {
      play: () => this.#start(),
      downloaded: () => {},
      finished: () => {
        this.#finished = true;
        this.#set(false);
      },
      noSpeech: () => fail("There is nothing to read in the answer."),
      failed: () => fail("The TTS server could not be reached, or it failed to read the answer."),
    });
    // The keyboard and the headphones can also start and pause it.
    this.#audio.onplay = () => this.#set(true);
    this.#audio.onpause = () => {
      if (this.#audio.paused && !this.#audio.ended) this.#set(false);
    };
    $("speak").onclick = () => (this.#speaking ? this.pause() : this.#speak(fail));
  }

  get speaking() {
    return this.#speaking;
  }

  /** Replaces the answer. Without a text, there is none. */
  show(text) {
    this.close();
    $("answer").textContent = text;
    $("answer-box").hidden = !text;
  }

  pause() {
    this.#set(false);
    this.#audio.pause();
  }

  /** Also leaves the TTS server free. */
  close() {
    this.#opened = null;
    this.#finished = false;
    this.#player.close();
    this.#set(false);
  }

  setSpeed() {
    this.#audio.defaultPlaybackRate = this.#audio.playbackRate = this.#settings.speed;
  }

  async #speak(fail) {
    this.#set(true);
    if (!this.#opened) {
      const opened = (this.#opened = Symbol());
      const text = $("answer").textContent;
      const voice = await voiceFor(text, this.#settings.language);
      if (this.#opened !== opened) return; // it was closed in the meantime
      if (voice) this.#player.open(speechUrl(this.#settings.server, voice.id, text));
      else fail("The TTS server has no voices.");
    } else if (this.#finished) {
      this.#finished = false;
      this.#player.rewind();
    } else if (this.#audio.hasAttribute("src") && !this.#audio.ended) {
      this.#start();
    } // else the player starts it when more audio arrives
  }

  #start() {
    if (!this.#speaking) return; // it was paused before its audio arrived
    this.setSpeed();
    this.#audio.play().catch((error) => {
      if (error.name === "NotAllowedError") this.#set(false);
    });
  }

  #set(speaking) {
    const label = speaking ? "Pause" : "Play";
    $("speak").textContent = label;
    $("speak").ariaLabel = `${label} the answer`;
    if (speaking === this.#speaking) return;
    this.#speaking = speaking;
    this.#changed();
  }
}

/** A voice for the language of the text or, if that is not clear, of the questions. */
async function voiceFor(text, language) {
  const voices = await cachedVoices();
  const { isReliable, languages } = await chrome.i18n.detectLanguage(text);
  const primary = (tag) => tag.split("-")[0];
  const speaks = (tag) => voices.find((voice) => primary(voice.language) === primary(tag));
  return (isReliable && languages.length && speaks(languages[0].language)) || speaks(language) || voices[0];
}
