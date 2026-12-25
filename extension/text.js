// Piper returns audio only once a whole request is synthesized, so text is
// sent in small pieces. The first is shorter, to get sound started sooner.
const FIRST_MAX = 100;
const MAX = 220;

const ABBREVIATION =
  /(?:^|[\s(¿¡"“])(?:Sr|Sra|Srta|Dr|Dra|Ud|Uds|Lic|Ing|Prof|EE|pág|art|núm|Mr|Mrs|Ms|Jr|St|vs|e\.g|i\.e|\p{Lu})\.\s*$/u;

export function splitText(text, lang) {
  const chunks = [];
  for (const paragraph of paragraphs(text)) {
    for (const sentence of sentences(paragraph, lang)) {
      let rest = sentence;
      while (rest) {
        const [head, tail] = cut(rest, chunks.length ? MAX : FIRST_MAX);
        if (/[\p{L}\p{N}]/u.test(head)) chunks.push(head);
        rest = tail;
      }
    }
  }
  return chunks;
}

function paragraphs(text) {
  return text
    .replace(/[\u00AD\u200B\u2060\uFEFF]/g, "")
    .replace(/\r\n?/g, "\n")
    // Rejoin hard-wrapped lines: one break followed by a lowercase letter.
    .replace(/[^\S\n]*\n[^\S\n]*(?=\p{Ll})/gu, (match, offset, all) =>
      all[offset - 1] === "\n" ? match : " ")
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function sentences(paragraph, lang) {
  const result = [];
  let current = "";
  for (const { segment } of new Intl.Segmenter(lang, { granularity: "sentence" }).segment(paragraph)) {
    current += segment;
    if (ABBREVIATION.test(current)) continue;
    result.push(current.trim());
    current = "";
  }
  if (current.trim()) result.push(current.trim());
  return result;
}

// Cuts at the last clause break that fits, else the last space, else anywhere.
function cut(text, max) {
  if (text.length <= max) return [text, ""];
  const window = text.slice(0, max + 1);
  const clause = [...window.matchAll(/[,;:—)](?=\s)/g)].at(-1);
  let end = clause && clause.index >= max / 4 ? clause.index + 1 : window.lastIndexOf(" ");
  if (end <= 0) end = max;
  return [text.slice(0, end).trim(), text.slice(end).trim()];
}
