// Plays chunks in order, fetching only one at a time: the next chunk is
// requested once the current one has arrived, never in parallel with it.
export class Player {
  chunks = [];
  index = 0;
  status = "idle"; // idle | loading | playing | paused | error
  error = null;

  #audio;
  #synthesize;
  #onChange;
  #options = {};
  #cache = new Map(); // index -> { promise, controller }
  #run = new AbortController();
  #paused = false;

  /** synthesize(text, options, signal) must resolve to an audio Blob. */
  constructor({ audio, synthesize, onChange }) {
    this.#audio = audio;
    this.#synthesize = synthesize;
    this.#onChange = onChange;
  }

  load(chunks, options) {
    this.stop();
    this.chunks = chunks;
    this.#options = options;
    return this.playFrom(0);
  }

  async playFrom(index) {
    if (!this.chunks[index]) return;
    this.#run.abort();
    const { signal } = (this.#run = new AbortController());
    this.#audio.pause();
    this.#paused = false;
    try {
      for (let i = index; i < this.chunks.length; i++) {
        this.index = i;
        this.#evict((key) => key !== i && key !== i + 1);
        this.#set(this.#paused ? "paused" : "loading");
        const blob = await this.#fetch(i);
        if (signal.aborted) return;
        if (i + 1 < this.chunks.length) this.#fetch(i + 1).catch(() => {});
        if (blob.size > 44) await this.#play(blob, signal); // 44 bytes = empty WAV
        if (signal.aborted) return;
      }
      this.stop();
    } catch (error) {
      if (signal.aborted) return;
      this.error = error;
      this.#set("error");
    }
  }

  pause() {
    if (this.status !== "playing" && this.status !== "loading") return;
    this.#paused = true;
    this.#audio.pause();
    this.#set("paused");
  }

  resume() {
    if (this.status === "error" || this.status === "idle") return this.playFrom(this.index);
    if (this.status !== "paused") return;
    this.#paused = false;
    if (!this.#audio.src) return this.#set("loading"); // still being fetched
    this.#start();
  }

  stop() {
    this.#run.abort();
    this.#audio.pause();
    this.#evict(() => true);
    this.#paused = false;
    this.index = 0;
    this.#set("idle");
  }

  /** Applies from the next chunk; the current one keeps playing. */
  setOptions(options) {
    this.#options = options;
    if (this.status === "idle") return;
    this.#evict((key) => key !== this.index);
    if (this.#audio.src && this.chunks[this.index + 1]) this.#fetch(this.index + 1).catch(() => {});
  }

  #set(status) {
    this.status = status;
    if (status !== "error") this.error = null;
    this.#onChange();
  }

  #fetch(index) {
    const cached = this.#cache.get(index);
    if (cached) return cached.promise;
    const controller = new AbortController();
    const entry = {
      controller,
      promise: this.#synthesize(this.chunks[index], this.#options, controller.signal),
    };
    this.#cache.set(index, entry);
    // Forget failures so that the chunk is requested again when it is needed.
    entry.promise.catch(() => {
      if (this.#cache.get(index) === entry) this.#cache.delete(index);
    });
    return entry.promise;
  }

  #evict(match) {
    for (const [index, { controller }] of this.#cache) {
      if (!match(index)) continue;
      controller.abort();
      this.#cache.delete(index);
    }
  }

  #play(blob, signal) {
    const url = URL.createObjectURL(blob);
    const audio = this.#audio;
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", resolve, { once: true });
      audio.onended = resolve;
      audio.onerror = () => reject(new Error("The audio could not be played."));
      audio.src = url;
      if (!this.#paused) this.#start();
    }).finally(() => {
      URL.revokeObjectURL(url);
      // After an abort, a newer run may already own the audio element.
      if (audio.src !== url) return;
      audio.onended = audio.onerror = null;
      audio.removeAttribute("src");
    });
  }

  #start() {
    this.#set("playing");
    this.#audio.play().catch((error) => {
      // Autoplay was blocked: wait for the user to press Play.
      if (error.name === "NotAllowedError") this.pause();
    });
  }
}
