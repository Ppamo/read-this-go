const RATE = 16_000; // samples per second that the STT server needs, 16-bit mono

/** The longest recording that the STT server accepts, in seconds. */
export const MAX_SECONDS = 30;

/** Records the microphone until `stop` or `discard`, which also turn it off. */
export class Recorder {
  #stream;
  #recorder;
  #parts = [];
  #stopped;

  /** Throws if there is no microphone, or no permission to use it. */
  static async start() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    return new Recorder(stream);
  }

  constructor(stream) {
    this.#stream = stream;
    this.#recorder = new MediaRecorder(stream);
    this.#recorder.ondataavailable = ({ data }) => this.#parts.push(data);
    this.#stopped = new Promise((resolve) => (this.#recorder.onstop = resolve));
    this.#recorder.start();
  }

  /** Resolves when the recording ends, even if it is because the microphone was unplugged. */
  get stopped() {
    return this.#stopped;
  }

  /** Returns the recording as a WAV file. */
  async stop() {
    if (this.#recorder.state !== "inactive") this.#recorder.stop();
    await this.#stopped;
    this.#release();
    return toWav(new Blob(this.#parts));
  }

  discard() {
    this.#release(); // without tracks, the recorder stops by itself
    this.#parts = [];
  }

  #release() {
    for (const track of this.#stream.getTracks()) track.stop();
  }
}

/** Converts any audio that the browser can play. */
async function toWav(blob) {
  // Decoding also changes the sample rate to that of the context.
  const context = new OfflineAudioContext(1, 1, RATE);
  const audio = await context.decodeAudioData(await blob.arrayBuffer());
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  const length = Math.min(audio.length, MAX_SECONDS * RATE);

  const view = new DataView(new ArrayBuffer(44 + length * 2));
  const write = (position, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(position + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + length * 2, true);
  write(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i++) {
    const sample = channels.reduce((sum, channel) => sum + channel[i], 0) / channels.length;
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sample)) * 0x7fff, true);
  }
  return new Blob([view], { type: "audio/wav" });
}
