// Runs inside every page, where it only remembers the last right click until the
// side panel connects. Each message from the panel, "next" or "previous", then
// highlights that paragraph and answers with its text, or with null after the last.
(() => {
  const SKIP = `nav, footer, aside, dialog, button, select, textarea, script, style, noscript, svg,
    [aria-hidden=true], [role=navigation], [role=banner], [role=contentinfo],
    [role=complementary], [role=search], [role=dialog]`;
  // Unlike a site's header, the header of an article has its title.
  const SITE_HEADER = "header:not(main *, article *, [role=main] *)";

  // Where the last right click was: the menu does not tell. A range
  // follows the changes that the page makes afterwards.
  let clicked = null;
  // Capturing on the window comes before any listener of the page.
  addEventListener("contextmenu", ({ target, clientX, clientY }) => {
    const caret = document.caretRangeFromPoint(clientX, clientY);
    if (target.contains(caret?.startContainer ?? null)) {
      clicked = caret;
    } else {
      clicked = document.createRange();
      clicked.setStart(target, 0);
    }
  }, true);

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== "read-this-page") return;
    const { paragraphs, start } = findStart();
    // Highlights ranges instead of elements, so the page itself is not changed.
    const highlight = new Highlight();
    CSS.highlights.set("read-this", highlight);
    let index = start - 1; // the first message moves to the start

    port.onMessage.addListener((direction) => port.postMessage(move(direction)));
    // Also happens when the side panel is closed.
    port.onDisconnect.addListener(() => {
      // Another reading of this page may have replaced the highlight.
      if (CSS.highlights.get("read-this") === highlight) CSS.highlights.delete("read-this");
    });

    function move(direction) {
      const step = direction === "previous" ? -1 : 1;
      let target = index + step;
      while (paragraphs[target] && isGone(paragraphs[target].range)) target += step;
      // With nothing before it, the current paragraph is read again.
      if (paragraphs[target]) index = target;
      else if (step > 0) index = paragraphs.length;

      highlight.clear();
      if (!paragraphs[index]) return null;
      const { range, text } = paragraphs[index];
      highlight.add(range);
      scrollTo(range);
      return {
        text,
        previousText: paragraphs.slice(0, index).findLast(({ range }) => !isGone(range))?.text,
        nextText: paragraphs.slice(index + 1).find(({ range }) => !isGone(range))?.text,
        label: `Paragraph ${index + 1} of ${paragraphs.length}`,
        hasNext: index < paragraphs.length - 1,
        hasPrevious: index > 0,
      };
    }
  });

  /** Whether the page removed the text of a range. */
  function isGone(range) {
    return range.collapsed || !range.startContainer.isConnected;
  }

  /** The paragraphs of the page, and the index of the one that was clicked. */
  function findStart() {
    if (!clicked?.startContainer.isConnected) return { paragraphs: findParagraphs(contentRoot()), start: 0 };
    const { startContainer: node, startOffset: offset } = clicked;
    const paragraphs = findParagraphs(contentRoot(node), node);
    // The one that has the click, or else the first after it.
    const start = paragraphs.findIndex(({ range }) => range.comparePoint(node, offset) <= 0);
    return { paragraphs, start: start < 0 ? paragraphs.length : start };
  }

  /** The main content if the page marks it and it has the clicked node, else the whole page. */
  function contentRoot(clickedNode) {
    for (const selector of ["main, [role=main]", "article"]) {
      const found = [...document.querySelectorAll(selector)].filter((el) => findParagraphs(el).length > 0);
      if (found.length === 1 && (!clickedNode || found[0].contains(clickedNode))) return found[0];
    }
    return document.body;
  }

  /**
   * Groups the visible text by the block that contains it, whatever its tag.
   * Leaves out menus and the like, unless they have the clicked node.
   */
  function findParagraphs(root, clickedNode = null) {
    const result = [];
    let block;
    let nodes = [];
    let text = "";

    const finish = () => {
      if (/[\p{L}\p{N}]/u.test(text)) {
        const first = nodes.find((node) => node.data.trim());
        const last = nodes.findLast((node) => node.data.trim());
        const range = document.createRange();
        range.setStart(first, first.data.search(/\S/));
        range.setEnd(last, last.data.trimEnd().length);
        result.push({ range, text: text.trim() });
      }
      nodes = [];
      text = "";
    };

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      const skipped = (node.matches(SKIP) || node.matches(SITE_HEADER)) && !node.contains(clickedNode);
      return skipped || getComputedStyle(node).display === "none" ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    });
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === Node.TEXT_NODE) {
        if (!isVisible(node.parentElement)) continue;
        const parent = blockOf(node.parentElement);
        if (parent !== block) {
          finish();
          block = parent;
        }
        nodes.push(node);
        // Line breaks in the source mean nothing, except in preformatted text.
        const keepsLines = /^(pre|break-spaces)/.test(getComputedStyle(node.parentElement).whiteSpace);
        text += keepsLines ? node.data : node.data.replace(/\s+/g, " ");
      } else if (node.tagName === "BR") {
        // Two in a row separate paragraphs.
        if (/\n\s*$/.test(text)) finish();
        else text += "\n";
      }
    }
    finish();
    return result;
  }

  function isVisible(element) {
    const { display, visibility } = getComputedStyle(element);
    if (visibility !== "visible") return false;
    if (display === "contents") return true;
    if (!element.checkVisibility()) return false; // inside a closed <details>, for example
    // Text only for screen readers is usually cut to one pixel.
    const { width, height } = blockOf(element).getBoundingClientRect();
    return width > 1 && height > 1;
  }

  function blockOf(element) {
    while (element.parentElement && /^(inline|contents|ruby)/.test(getComputedStyle(element).display)) {
      element = element.parentElement;
    }
    return element;
  }

  function scrollTo(range) {
    const { top, bottom, height } = range.getBoundingClientRect();
    if (top >= 0 && bottom <= innerHeight) return;
    // Ranges cannot be scrolled to, so use the element where the text starts.
    const start = range.startContainer;
    (start.previousElementSibling ?? start.parentElement).scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      block: height > innerHeight / 2 ? "start" : "center",
    });
  }
})();
