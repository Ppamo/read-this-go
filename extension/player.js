const HEADER = 44; // bytes before the samples, which are 16-bit mono
const QUIET = 300; // samples below this are silence
const AHEAD = 120; // seconds of audio to download before it is needed

/**
 * Plays the audio of a speechUrl and keeps all of it in memory, so going back
 * never generates it again. Given the address, Chrome would drop what it played
 * more than about a minute ago, and ask the server for it again.
 *
 * An audio element cannot play data that is still arriving, so it gets what
 * there is up to a silence, and at the end of that, a longer version.
 */
export class Player {
  #audio;
  #handlers;
  #download = null;
  #preloaded = null;
  #timer;

  /**
   * Handlers: play() starts the element; downloaded() tells that all the audio
   * has arrived; finished(), noSpeech() and failed() tell how it went.
   */
  constructor(audio, handlers) {
    this.#audio = audio;
    this.#handlers = handlers;
    audio.addEventListener("ended", () => this.#extend(this.#download));
  }

  /** Whether all the audio of what is open has arrived. */
  get downloaded() {
    return Boolean(this.#download?.done);
  }

  /** Plays the audio, but not before `startAt`, a time of performance.now(). */
  open(url, startAt = 0) {
    this.close();
    // A preload that failed gets a second chance.
    if (this.#preloaded?.url === url && this.#preloaded.failure !== "failed") {
      this.#download = this.#preloaded;
      this.#preloaded = null;
    } else {
      this.cancelPreload();
      this.#download = newDownload(url);
      this.#fetch(this.#download);
    }
    const download = this.#download;
    const delay = startAt - performance.now();
    if (delay > 0) this.#timer = setTimeout(() => this.#start(download), delay);
    else this.#start(download);
  }

  /** Downloads the audio that will be opened next. Its errors wait until then. */
  preload(url) {
    if (this.#preloaded?.url === url) return;
    this.cancelPreload();
    this.#preloaded = newDownload(url);
    this.#fetch(this.#preloaded);
  }

  cancelPreload() {
    this.#preloaded?.controller.abort();
    this.#preloaded = null;
  }

  /** Frees the server, but keeps a preload that has all its audio. */
  stopPreloading() {
    if (!this.#preloaded?.done) this.cancelPreload();
  }

  /** Also closes the connection, so the server stops generating. Keeps what was preloaded. */
  close() {
    clearTimeout(this.#timer);
    this.#download?.controller.abort();
    this.#download = null;
    URL.revokeObjectURL(this.#audio.src);
    this.#audio.removeAttribute("src");
    this.#audio.load();
  }

  rewind() {
    if (!this.#audio.hasAttribute("src")) {
      this.#start(this.#download); // nothing has been played yet: do not wait more
      return;
    }
    this.#download.waiting = false;
    this.#audio.currentTime = 0;
    this.#handlers.play();
  }

  #start(download) {
    if (!download || download.started) return;
    clearTimeout(this.#timer);
    download.started = true;
    if (download.failure) this.#handlers[download.failure]();
    else this.#extend(download);
  }

  async #fetch(download) {
    const isWanted = () => download === this.#download || download === this.#preloaded;
    const fail = (failure) => {
      if (!isWanted()) return;
      download.failure = failure;
      if (download.started) this.#handlers[failure]();
    };
    try {
      const response = await fetch(download.url, { signal: download.controller.signal });
      if (!response.ok) {
        // The server found nothing that can be read, such as in "[1]".
        const noSpeech = response.status === 400 && (await response.text()).trim() === "text is required";
        fail(noSpeech ? "noSpeech" : "failed");
        return;
      }
      const reader = response.body.getReader();
      let size = 0;
      while (!download.done) {
        const { done, value } = await reader.read();
        if (!isWanted()) return;
        download.done = done;
        if (value) download.parts.push(value);
        if (download.waiting) this.#extend(download);
        // The server stops generating while nothing is read.
        size += value?.length ?? 0;
        const played = () => (download === this.#download ? this.#audio.currentTime : 0);
        while (isWanted() && !done && size / bytesPerSecond(download) - played() > AHEAD) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      if (download === this.#download) this.#handlers.downloaded();
    } catch {
      fail("failed");
    }
  }

  /** Continues with the audio that arrived since the last time, once there is some. */
  #extend(download) {
    if (!download) return;
    download.waiting = true;
    download.data = join([download.data, ...download.parts]);
    download.parts = [];
    const { data, loaded, done } = download;
    const end = done ? data.length : lastSilence(data, loaded);
    if (end <= loaded) {
      if (done) this.#handlers.finished();
      return;
    }
    download.waiting = false;
    download.loaded = end;
    const audio = this.#audio;
    URL.revokeObjectURL(audio.src);
    audio.src = URL.createObjectURL(wavFile(data, end));
    audio.currentTime = (loaded - HEADER) / bytesPerSecond(download);
    this.#handlers.play();
  }
}

function newDownload(url) {
  return {
    url,
    controller: new AbortController(),
    data: new Uint8Array(),
    parts: [], // received, but not in data yet
    loaded: HEADER, // bytes that the element has
    started: false, // may be played
    waiting: false, // the element needs more
    done: false,
    failure: null, // or the name of the handler that tells it
  };
}

function bytesPerSecond({ data, parts }) {
  const start = data.length ? data : parts[0];
  return new DataView(start.buffer, start.byteOffset).getUint32(28, true);
}

function join(parts) {
  const result = new Uint8Array(parts.reduce((size, { length }) => size + length, 0));
  let position = 0;
  for (const part of parts) {
    result.set(part, position);
    position += part.length;
  }
  return result;
}

/** Where to cut without being heard: in the last silence at least one second after `from`, else 0. */
function lastSilence(data, from) {
  if (data.length <= HEADER) return 0;
  const samples = new Int16Array(data.buffer, 0, data.length >> 1);
  const rate = bytesPerSecond({ data }) / 2;
  let quiet = 0;
  for (let i = samples.length - 1; i > from / 2 + rate; i--) {
    quiet = Math.abs(samples[i]) < QUIET ? quiet + 1 : 0;
    if (quiet >= rate / 10) return (i + (quiet >> 1)) * 2;
  }
  return 0;
}

/** The first `end` bytes, with a header that states the real size, unlike the server's. */
function wavFile(data, end) {
  const header = data.slice(0, HEADER);
  const view = new DataView(header.buffer);
  view.setUint32(4, end - 8, true);
  view.setUint32(40, end - HEADER, true);
  return new Blob([header, data.subarray(HEADER, end)], { type: "audio/wav" });
}
