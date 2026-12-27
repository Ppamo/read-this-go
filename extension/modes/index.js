import { page } from "./page.js";
import { selection } from "./selection.js";

/**
 * The ways of getting text to read. To add one, write its module in this
 * folder and list it here: the menu and the side panel need no changes.
 *
 * @typedef {object} Mode
 * @property {string} id Unique, without colons.
 * @property {string} title Menu text, which the language and the voice follow.
 * @property {string[]} contexts Where the menu shows it: chrome.contextMenus.ContextType.
 * @property {(info, tab) => Promise<object>} request Runs in background.js when the
 *   user picks the mode. Returns the data for `read`, which must be JSON. If it has
 *   a `text`, the side panel also shows it in its text box. If it has a `tabId`, the
 *   side panel closes when that tab is closed during the reading. Its `url`, the address
 *   of the page, goes with the questions about it.
 * @property {(data: object) => AsyncGenerator<Segment>} read Runs in the side panel.
 *   It is asked for a segment when the one before it ends or the user skips it, so
 *   it can mark on the page what is being read. `yield` returns "next", or "previous"
 *   if the user goes back, which needs `hasPrevious`. Clean up in a `finally` block: it
 *   runs at the end and when the user stops. Errors stop the reading and are shown.
 *
 * @typedef {object} Segment
 * @property {string} text What to read.
 * @property {string} [nextText] The text of the segment that probably follows, to get its
 *   audio ready. If another one follows in the end, nothing breaks.
 * @property {string} [previousText] The text of the segment before it. Like `nextText`, it can
 *   go with a question about this one.
 * @property {string} [label] Shown while it is read, such as "Paragraph 2 of 9".
 * @property {boolean} [hasNext] Whether the user can skip to another segment.
 * @property {boolean} [hasPrevious] Whether the user can go back to another segment.
 */

/** @type {Mode[]} */
export const modes = [selection, page];
