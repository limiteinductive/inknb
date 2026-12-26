export function passageOccurrences(text: string, quote: string): number[] {
  const occurrences: number[] = [];
  if (!quote) return occurrences;
  let start = text.indexOf(quote);
  while (start >= 0) {
    occurrences.push(start);
    start = text.indexOf(quote, start + 1);
  }
  return occurrences;
}

export function nearestPassage<Passage>(
  passages: Passage[],
  position: (passage: Passage) => { left: number; top: number },
  target: { left: number; top: number },
): Passage | null {
  if (passages.length < 2) return passages[0] ?? null;
  let nearest: Passage | null = null;
  let shortest = Infinity;
  for (const passage of passages) {
    const { left, top } = position(passage);
    const distance = Math.hypot(left - target.left, top - target.top);
    if (distance >= shortest) continue;
    shortest = distance;
    nearest = passage;
  }
  return nearest;
}

export function locatePassage(
  pages: HTMLElement[],
  quote: string,
  target: { left: number; top: number },
): Range | null {
  const characters: { node: Node; offset: number }[] = [];
  let text = "";
  for (const page of pages) {
    const walker = document.createTreeWalker(
      page.querySelector(".textLayer") ?? page,
      NodeFilter.SHOW_TEXT,
    );
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const content = node.textContent ?? "";
      for (let offset = 0; offset < content.length; offset++) {
        if (/\s/.test(content[offset])) continue;
        characters.push({ node, offset });
        text += content[offset];
      }
    }
  }
  const passage = quote.replace(/\s/g, "");
  const ranges = passageOccurrences(text, passage).map((start) => {
    const first = characters[start];
    const last = characters[start + passage.length - 1];
    const range = document.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset + 1);
    return range;
  });
  return nearestPassage(
    ranges,
    (range) => range.getBoundingClientRect(),
    target,
  );
}
