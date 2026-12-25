import assert from "node:assert/strict";
import test from "node:test";
import { Player } from "../extension/player.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function setup({ fail } = {}) {
  const calls = [];
  let active = 0, peak = 0;
  const audio = {
    src: "", playing: false,
    async play() { this.playing = true; },
    pause() { this.playing = false; },
    removeAttribute() { this.src = ""; },
  };
  const control = { fail };
  const player = new Player({
    audio,
    onChange() {},
    async synthesize(text, options) {
      calls.push([text, options.speed]);
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      if (control.fail === text) throw new Error("down");
      return new Blob(["x".repeat(100)]);
    },
  });
  return { player, audio, calls, control, peak: () => peak };
}

test("plays in order, one request at a time, prefetching one chunk", async () => {
  const { player, audio, calls, peak } = setup();
  player.load(["a", "b", "c"], { speed: 1 });
  await tick();
  assert.equal(player.status, "playing");
  assert.deepEqual(calls.map(([text]) => text), ["a", "b"]);
  audio.onended(); await tick();
  assert.equal(player.index, 1);
  audio.onended(); await tick();
  audio.onended(); await tick();
  assert.equal(player.status, "idle");
  assert.equal(calls.length, 3);
  assert.equal(peak(), 1);
});

test("pausing while loading does not start audio until resumed", async () => {
  const { player, audio } = setup();
  player.load(["a"], { speed: 1 });
  player.pause();
  await tick();
  assert.equal(audio.playing, false);
  assert.equal(player.status, "paused");
  player.resume();
  assert.equal(audio.playing, true);
});

test("jumping and stopping cancel the previous playback", async () => {
  const { player, audio } = setup();
  player.load(["a", "b", "c", "d"], { speed: 1 });
  await tick();
  player.playFrom(2); await tick();
  assert.equal(player.index, 2);
  assert.equal(audio.playing, true);
  audio.onended(); await tick();
  assert.equal(player.index, 3);
  player.stop(); await tick();
  assert.equal(player.status, "idle");
  assert.equal(audio.playing, false);
});

test("a speed change refetches only the next chunk", async () => {
  const { player, calls } = setup();
  player.load(["a", "b"], { speed: 1 });
  await tick();
  player.setOptions({ speed: 2 }); await tick();
  assert.deepEqual(calls, [["a", 1], ["b", 1], ["b", 2]]);
  assert.equal(player.index, 0);
});

test("an error stops at the failed chunk, and Play retries it", async () => {
  const { player, audio, control } = setup({ fail: "b" });
  player.load(["a", "b"], { speed: 1 });
  await tick();
  assert.equal(player.status, "playing");
  audio.onended(); await tick();
  assert.equal(player.status, "error");
  assert.equal(player.index, 1);
  control.fail = null;
  player.resume(); await tick();
  assert.equal(player.status, "playing");
});
