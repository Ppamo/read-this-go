import assert from "node:assert/strict";
import test from "node:test";
import { splitText } from "../extension/text.js";

test("splits Spanish and English sentences", () => {
  assert.deepEqual(splitText("Hola. ¿Cómo estás? ¡Muy bien!", "es"), ["Hola.", "¿Cómo estás?", "¡Muy bien!"]);
  assert.deepEqual(splitText("Pi is 3.14 today. Really.", "en"), ["Pi is 3.14 today.", "Really."]);
});

test("does not stop at common abbreviations", () => {
  assert.deepEqual(splitText("El Dr. Pérez llegó. Adiós.", "es"), ["El Dr. Pérez llegó.", "Adiós."]);
  assert.deepEqual(splitText("Mr. J. Smith left. Bye.", "en"), ["Mr. J. Smith left.", "Bye."]);
});

test("line breaks end a sentence unless the line was hard-wrapped", () => {
  assert.deepEqual(splitText("A title\nThe text was\nwrapped here.", "en"), ["A title", "The text was wrapped here."]);
  assert.deepEqual(splitText("one\n\ntwo\r\n\r\nthree", "en"), ["one", "two", "three"]);
});

test("cuts long sentences without losing words, the first one shorter", () => {
  const text = Array.from({ length: 120 }, (_, i) => `word${i}${i % 9 ? "" : ","}`).join(" ") + ".";
  const chunks = splitText(text, "en");
  assert.equal(chunks.join(" "), text);
  assert.ok(chunks[0].length <= 101);
  assert.ok(chunks.every((chunk) => chunk.length <= 221));
});

test("handles unbroken text, and drops pieces with nothing to say", () => {
  assert.equal(splitText("x".repeat(1000), "en").join(""), "x".repeat(1000));
  assert.deepEqual(splitText(" \n --- \n*** ", "en"), []);
  assert.deepEqual(splitText("", "es"), []);
});
