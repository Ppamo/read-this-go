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

  /** Handlers: play() starts the element; finished(), noSpeech() and failed() tell how it went. */
  constructor(audio, handlers) {
    this.#audio = audio;
    this.#handlers = handlers;
    audio.addEventListener("ended", () => this.#extend(this.#download));
  }

  async open(url) {
    this.close();
    const download = {
      controller: new AbortController(),
      data: new Uint8Array(),
      parts: [], // received, but not in data yet
      loaded: HEADER, // bytes that the element has
      waiting: true, // the element needs more
      done: false,
    };
    this.#download = download;
    try {
      const response = await fetch(url, { signal: download.controller.signal });
      if (!response.ok) {
        // The server found nothing that can be read, such as in "[1]".
        const noSpeech = response.status === 400 && (await response.text()).trim() === "text is required";
        if (this.#download === download) this.#handlers[noSpeech ? "noSpeech" : "failed"]();
        return;
      }
      const reader = response.body.getReader();
      let size = 0;
      while (!download.done) {
        const { done, value } = await reader.read();
        if (this.#download !== download) return;
        download.done = done;
        if (value) download.parts.push(value);
        if (download.waiting) this.#extend(download);
        // The server stops generating while nothing is read.
        size += value?.length ?? 0;
        while (this.#download === download && !done && size / bytesPerSecond(download) - this.#audio.currentTime > AHEAD) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    } catch {
      if (this.#download === download) this.#handlers.failed();
    }
  }

  /** Also closes the connection, so the server stops generating. */
  close() {
    this.#download?.controller.abort();
    this.#download = null;
    URL.revokeObjectURL(this.#audio.src);
    this.#audio.removeAttribute("src");
    this.#audio.load();
  }

  rewind() {
    if (!this.#audio.hasAttribute("src")) return; // nothing has been played yet
    this.#download.waiting = false;
    this.#audio.currentTime = 0;
    this.#handlers.play();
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
