import * as history from "./history.js";
import { Speaker } from "./speaker.js";

const $ = (id) => document.getElementById(id);

/**
 * The questions and their answers, in the side panel. Those that were answered
 * are in history.js. The one that waits, and those that failed, are only here.
 *
 * @typedef {object} Message
 * @property {string} id
 * @property {string} question
 * @property {string} [about] What was being read, to show it.
 * @property {string} [answer]
 * @property {boolean} [complete] Whether the answer is.
 * @property {string} [error] Why there is no answer.
 * @property {string} [problem] Why the answer cannot be read aloud.
 */
export class Chat {
  #settings;
  #retry;
  #speaker;
  #stored = []; // what history.js has
  #messages = new Map(); // all of them, by id, each with its element
  #limit = element("p", "limit", "The messages above are not sent to the model");
  #waiting = element("span", "", "");
  #atEnd = true; // else the person is reading the messages before
  #allowed = { play: true, retry: true };

  /**
   * `settings` has what Speaker needs, and how many answers are `remembered`.
   * `changed` is called when an answer begins or ceases to be read aloud, and
   * `retry` with a message that failed, to ask it again.
   */
  constructor(settings, changed, retry) {
    this.#settings = settings;
    this.#retry = retry;
    this.#limit.ariaLive = "off";
    this.#speaker = new Speaker($("answer-audio"), settings, () => {
      this.#updateButtons();
      changed();
    }, (message, problem) => {
      message.problem = problem;
      this.#render(message);
    });
    $("new-chat").onclick = () => this.#clear();
    const chat = $("chat");
    chat.onscroll = () => this.#checkEnd();
    // What is above and below the chat changes its height.
    new ResizeObserver(() => {
      if (this.#atEnd) chat.scrollTop = chat.scrollHeight;
    }).observe(chat);
    // It may have changed again since then, so it is read now.
    history.watch(async () => this.#sync(await history.load()));
  }

  /** Shows what was asked before the panel opened. */
  async load() {
    this.#sync(await history.load());
    $("chat").scrollTop = $("chat").scrollHeight;
  }

  get empty() {
    return this.#messages.size === 0;
  }

  /** The questions and answers to send with the next question. */
  get remembered() {
    return history.remembered(this.#stored, this.#settings.remembered).map(({ question, answer }) => ({ question, answer }));
  }

  /** Whether an answer is being read aloud. */
  get speaking() {
    return Boolean(this.#speaker.speaking);
  }

  pause() {
    this.#speaker.pause();
  }

  /** Stops reading, and leaves the TTS server free. */
  silence() {
    this.#speaker.close();
  }

  speak(message) {
    message = this.#messages.get(message.id);
    if (message.problem) {
      delete message.problem;
      this.#render(message);
    }
    this.#speaker.speak(message);
  }

  setSpeed() {
    this.#speaker.setSpeed();
  }

  /** Which buttons of the messages can be used: `play` and `retry`. */
  allow(allowed) {
    this.#allowed = allowed;
    this.#updateButtons();
  }

  /** Adds a message without an answer at the end, or takes it there. */
  ask(message) {
    delete message.error;
    this.#show(message);
    this.#reveal(message);
  }

  /** Shows how long the last message has waited. */
  wait(seconds) {
    this.#waiting.textContent = `Thinking… ${seconds} s`;
  }

  async answer({ id, question, about }, answer, complete) {
    const follows = this.#atEnd;
    this.#sync(await history.add({ id, question, about, answer, complete }));
    if (follows) this.#reveal(this.#messages.get(id));
  }

  fail(message, error) {
    message.error = error;
    this.#render(message);
    this.#reveal(message);
  }

  remove({ id }) {
    const message = this.#messages.get(id);
    this.#speaker.close(message);
    message.element.remove();
    this.#messages.delete(id);
    $("new-chat").hidden = this.empty;
  }

  /** Marks where the messages that are sent begin. */
  showLimit() {
    const { length } = this.remembered;
    const elements = this.#stored.map(({ id }) => this.#messages.get(id).element);
    if (length === elements.length) this.#limit.remove();
    else if (length) elements.at(-length).before(this.#limit);
    else elements.at(-1).after(this.#limit);
  }

  #clear() {
    for (const message of this.#messages.values()) if (!("answer" in message)) this.remove(message);
    history.clear();
  }

  #sync(stored) {
    this.#stored = stored;
    const ids = new Set(stored.map(({ id }) => id));
    for (const message of this.#messages.values()) if ("answer" in message && !ids.has(message.id)) this.remove(message);
    for (const message of stored) {
      const shown = this.#messages.get(message.id);
      if (!shown) this.#show({ ...message });
      else if (!("answer" in shown)) this.#render(Object.assign(shown, message));
    }
    this.showLimit();
  }

  #show(message) {
    message.element ??= element("article", "");
    this.#messages.set(message.id, message);
    this.#render(message);
    $("chat").append(message.element);
    $("new-chat").hidden = false;
  }

  #render(message) {
    const { about, question, answer, complete, error, problem } = message;
    const parts = [about && element("p", "about", about), element("p", "question", hidden("You: "), question)];
    if (answer) {
      const play = element("button", "play");
      play.onclick = () => (this.#speaker.speaking === message ? this.pause() : this.speak(message));
      parts.push(
        element("p", "answer", hidden("Answer: "), answer),
        !complete && element("p", "note", "The answer was too long, and it is cut."),
        element("div", "row", play, problem && element("span", "error", problem)),
      );
    } else if (error) {
      const retry = element("button", "retry", "Try again");
      retry.onclick = () => this.#retry(message);
      parts.push(element("div", "answer error", error, " ", retry));
    } else {
      this.wait(0);
      const waiting = element("p", "answer waiting", this.#waiting);
      waiting.ariaLive = "off"; // it changes every second
      parts.push(waiting);
    }
    message.element.replaceChildren(...parts.filter(Boolean));
    this.#updateButtons();
  }

  #updateButtons() {
    for (const message of this.#messages.values()) {
      const play = message.element.querySelector(".play");
      if (play) {
        play.textContent = this.#speaker.speaking === message ? "Pause" : "Play";
        play.ariaLabel = `${play.textContent} the answer`;
        play.disabled = !this.#allowed.play;
      }
      const retry = message.element.querySelector(".retry");
      if (retry) retry.disabled = !this.#allowed.retry;
    }
  }

  /** Scrolls to the end, or to the beginning of the message if it is longer than what can be seen. */
  #reveal(message) {
    $("chat").scrollTop = message.element.offsetTop - 8;
    this.#checkEnd(); // the event comes later, maybe after the answer
  }

  #checkEnd() {
    const { scrollHeight, scrollTop, clientHeight } = $("chat");
    this.#atEnd = scrollHeight - scrollTop - clientHeight < 40;
  }
}

function element(tag, className, ...children) {
  const result = document.createElement(tag);
  result.className = className;
  result.append(...children.filter(Boolean)); // as text, never as HTML
  return result;
}

/** For screen readers, which cannot see on which side a message is. */
function hidden(text) {
  return element("span", "sr-only", text);
}
