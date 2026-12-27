import { Player } from "./player.js";
import { speechUrl } from "./tts.js";
import { cachedVoices } from "./voices.js";

/** Reads the answers of the chat aloud, one at a time. */
export class Speaker {
  #audio;
  #settings;
  #changed;
  #failed;
  #player;
  #answer = null; // the one that the player has, or will have
  #speaking = false; // or about to, when its audio arrives
  #finished = false;

  /**
   * `settings` has the address of the TTS `server`, the `speed`, and the `language`
   * of the questions. `changed` is called when it begins or ceases to speak, and
   * `failed` with the answer and a message if it cannot.
   */
  constructor(audio, settings, changed, failed) {
    this.#audio = audio;
    this.#settings = settings;
    this.#changed = changed;
    this.#failed = failed;
    this.#player = new Player(audio, {
      play: () => this.#start(),
      downloaded: () => {},
      finished: () => {
        this.#finished = true;
        this.#set(false);
      },
      noSpeech: () => this.#fail("There is nothing to read in the answer."),
      failed: () => this.#fail("The TTS server could not be reached, or it failed to read the answer."),
    });
    // The keyboard and the headphones can also start and pause it.
    audio.onplay = () => this.#set(true);
    audio.onpause = () => {
      if (audio.paused && !audio.ended) this.#set(false);
    };
  }

  /** The answer that is being read, or null. */
  get speaking() {
    return this.#speaking ? this.#answer : null;
  }

  /** Reads an `answer`, an object with its text in `answer`, or goes on with it if it was paused. */
  async speak(answer) {
    if (answer === this.#answer) {
      this.#set(true);
      if (this.#finished) {
        this.#finished = false;
        this.#player.rewind();
      } else if (this.#audio.hasAttribute("src") && !this.#audio.ended) {
        this.#start();
      } // else the player starts it when more audio arrives
      return;
    }
    this.close();
    this.#answer = answer;
    this.#set(true);
    const voice = await voiceFor(answer.answer, this.#settings.language);
    if (this.#answer !== answer) return; // it was closed in the meantime
    if (voice) this.#player.open(speechUrl(this.#settings.server, voice.id, answer.answer));
    else this.#fail("The TTS server has no voices.");
  }

  pause() {
    this.#set(false);
    this.#audio.pause();
  }

  /** Also leaves the TTS server free. With an `answer`, only if it is the one that it has. */
  close(answer = this.#answer) {
    if (answer !== this.#answer) return;
    this.#player.close();
    this.#set(false);
    this.#answer = null;
    this.#finished = false;
  }

  setSpeed() {
    this.#audio.defaultPlaybackRate = this.#audio.playbackRate = this.#settings.speed;
  }

  #start() {
    if (!this.#speaking) return; // it was paused before its audio arrived
    this.setSpeed();
    this.#audio.play().catch((error) => {
      if (error.name === "NotAllowedError") this.#set(false);
    });
  }

  #fail(message) {
    const answer = this.#answer;
    this.close();
    this.#failed(answer, message);
  }

  #set(speaking) {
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
