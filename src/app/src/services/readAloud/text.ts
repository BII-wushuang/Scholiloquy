import { englishNumbers } from './englishNumbers';

export type ReadAloudChunk = { text: string; range: Range };

// Keep utterances short enough for reliable pause/resume and long-book playback.
// Offsets always refer to the original DOM text (including Chinese punctuation).
export function splitSpeechText(text: string, maxLength = 240): Array<{ start: number; end: number }> {
  const result = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxLength, text.length);
    if (end < text.length) {
      const part = text.slice(start, end);
      const sentences = Array.from(part.matchAll(/[。！？!?\n]|\.\s/g), match => match.index! + match[0].length);
      const sentence = sentences.at(-1) ?? 0;
      const boundary = sentence > maxLength / 3 ? sentence : Math.max(...Array.from(part.matchAll(/[。！？!?；;\n]|[.,:]\s|\s/g), m => m.index! + m[0].length), 0);
      if (boundary > maxLength / 3) end = start + boundary;
      // Do not split a surrogate pair.
      if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end--;
    }
    const raw = text.slice(start, end);
    const leading = raw.length - raw.trimStart().length;
    const trailing = raw.trimEnd().length;
    if (trailing > leading) result.push({ start: start + leading, end: start + trailing });
    start = end;
  }
  return result;
}

export function collectSpeechChunks(doc: Document): ReadAloudChunk[] {
  const chunks: ReadAloudChunk[] = [];
  if (!doc.body) return chunks;
  const hidden = new WeakMap<Element, boolean>();
  const isHidden = (el: Element): boolean => {
    if (hidden.has(el)) return hidden.get(el)!;
    const style = doc.defaultView?.getComputedStyle(el);
    const value = style?.display === 'none' || style?.visibility === 'hidden'
      || !!el.parentElement && isHidden(el.parentElement);
    hidden.set(el, value);
    return value;
  };
  const pdfLayer = doc.querySelector('#canvas + .textLayer');
  const walker = doc.createTreeWalker(pdfLayer ?? doc.body,
    NodeFilter.SHOW_TEXT | (pdfLayer ? NodeFilter.SHOW_ELEMENT : 0), {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        return node.nodeName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
      const el = node.parentElement;
      if (!(pdfLayer ? node.textContent : node.textContent?.trim()) || !el || el.closest('script,style,noscript,rt,rp,[hidden],[aria-hidden="true"]')) return NodeFilter.FILTER_REJECT;
      if (isHidden(el)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let block: Element | null = null;
  let nodes: (Text | null)[] = [];
  const flush = () => {
    const text = nodes.map(node => node?.data ?? '\n').join('');
    for (const { start, end } of splitSpeechText(text, /[\u3400-\u9fff]/.test(text) ? 80 : 240)) {
      const range = doc.createRange();
      let offset = 0;
      for (const node of nodes) {
        if (!node) { offset++; continue; }
        if (start >= offset && start < offset + node.length) range.setStart(node, start - offset);
        if (end > offset && end <= offset + node.length) { range.setEnd(node, end - offset); break; }
        offset += node.length;
      }
      chunks.push({ text: text.slice(start, end), range });
    }
    nodes = [];
  };
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement!;
    const current = parent.closest('p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,td,div,section') ?? doc.body;
    if (current !== block) { flush(); block = current; }
    nodes.push(node.nodeName === 'BR' ? null : node as Text);
  }
  flush();
  return chunks;
}

export function chunkAtPosition(chunks: ReadAloudChunk[], position?: Range | null): number {
  if (!position) return 0;
  const index = chunks.findIndex(({ range }) => range.startContainer.ownerDocument === position.startContainer.ownerDocument
    && range.compareBoundaryPoints(Range.START_TO_END, position) > 0);
  return index < 0 ? chunks.length : index;
}

export type SpeechLanguage = 'en' | 'zh-CN';

// Speech-only changes: DOM text and ranges remain untouched. A pause replaces
// punctuation whose symbol name the bilingual pronunciation engine can say aloud.
export function speechText(text: string, voice?: string): string {
  const spoken = voice && /^[ab][fm]_/.test(voice) ? englishNumbers(text) : text;
  return spoken
    .replace(/[：:；;]/g, ', ')
    .replace(/[！!？?…]+/g, '. ')
    .replace(/[“”「」『』《》〈〉【】]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
