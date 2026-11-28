import { afterEach, describe, expect, it, vi } from 'vitest';
import { chunkAtPosition, collectSpeechChunks, splitSpeechText } from '@/services/readAloud/text';
import { ReadAloudPlayer, PlaybackUpdate } from '@/services/readAloud/player';
import type { FoliateView } from '@/types/view';

const voice = 'af_heart';
const makeDoc = (html: string) => { const doc = document.implementation.createHTMLDocument(); doc.body.innerHTML = html; return doc; };
afterEach(() => vi.restoreAllMocks());

describe('read aloud text', () => {
  it('keeps Chinese and English offsets through markup and excludes hidden text and ruby pronunciations', () => {
    const doc = makeDoc('<p>Hello <em>world</em>. 中文<ruby>阅读<rt>yue du</rt></ruby>测试。</p><p hidden>private</p><script>bad()</script><p>Next paragraph.</p>');
    const chunks = collectSpeechChunks(doc);
    expect(chunks.map(chunk => chunk.text)).toEqual(['Hello world. 中文阅读测试。', 'Next paragraph.']);
    for (const chunk of chunks) expect(chunk.range.toString().replace('yue du', '')).toBe(chunk.text);
    const range = doc.createRange(); range.setStart(doc.querySelector('em')!.firstChild!, 2); range.collapse(true);
    expect(chunkAtPosition(chunks, range)).toBe(0);
    range.selectNodeContents(doc.querySelectorAll('p')[2]!); range.collapse(true);
    expect(chunkAtPosition(chunks, range)).toBe(1);
  });
  it('preserves PDF word and line breaks, excludes annotations and keeps selectable ranges', () => {
    const doc = makeDoc('<div id="canvas"></div><div class="textLayer"><span>Classical</span><span> </span><span>fields</span><br><span>Next line.</span></div><div class="annotationLayer">Link tooltip</div>');
    const [chunk] = collectSpeechChunks(doc);
    expect(chunk!.text).toBe('Classical fields\nNext line.');
    expect(chunk!.range.startContainer).toBe(doc.querySelector('span')!.firstChild);
    expect(chunk!.range.endContainer).toBe(doc.querySelector('span:last-child')!.firstChild);
  });
  it('bounds Mandarin passages for on-device phoneme and memory limits', () => {
    const text = '这是一段没有标点符号的中文电子书正文'.repeat(30);
    const chunks = collectSpeechChunks(makeDoc('<p>' + text + '</p>'));
    expect(chunks.every(chunk => chunk.text.length <= 80)).toBe(true);
    expect(chunks.map(chunk => chunk.text).join('')).toBe(text);
  });
  it('bounds long passages without losing Chinese characters, punctuation or emoji', () => {
    const text = '这是一段中文。Hello world! 📖'.repeat(90);
    const pieces = splitSpeechText(text).map(({ start, end }) => text.slice(start, end));
    expect(pieces.every(piece => piece.length <= 240)).toBe(true);
    expect(pieces.join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
    expect(pieces.every(piece => !/[\uD800-\uDBFF]$/.test(piece))).toBe(true);
  });

});

function fixture() {
  const docs = [makeDoc('<p>First passage.</p><p>Second passage.</p>'), makeDoc('<p>下一章。</p>')];
  const renderer = {
    primaryIndex: 0,
    getContents: () => [{ doc: docs[renderer.primaryIndex], index: renderer.primaryIndex }],
    scrollToAnchor: vi.fn(),
    nextSection: vi.fn(async () => { renderer.primaryIndex++; }),
  };
  const view = { renderer, book: { sections: [{ linear: 'yes' }, { linear: 'yes' }] } } as unknown as FoliateView;
  const spoken: { text: string; voice: string; rate: number; onend: () => void; onerror: (error: Error) => void }[] = [];
  const synth = { play: vi.fn(async (text: string, voice: string, rate: number, ready: () => void, onend: () => void, onerror: (error: Error) => void) => {
    spoken.push({ text, voice, rate, onend, onerror }); ready();
  }), stop: vi.fn(), pause: vi.fn(), resume: vi.fn().mockResolvedValue(undefined) };
  const updates: PlaybackUpdate[] = [];
  const player = new ReadAloudPlayer(view, state => updates.push(state), () => ({ voice, rate: 1.25 }), synth);
  const end = async () => { spoken.at(-1)!.onend(); await Promise.resolve(); await Promise.resolve(); };
  return { docs, renderer, synth, spoken, updates, player, end };
}
describe('read aloud playback lifecycle', () => {
  it('starts at the current passage, pauses/resumes, follows text and continues to the next chapter', async () => {
    const f = fixture();
    const range = f.docs[0]!.createRange(); range.selectNodeContents(f.docs[0]!.querySelectorAll('p')[1]!); range.collapse(true);
    f.player.start(range);
    expect(f.spoken[0]!.text).toBe('Second passage.');
    expect(f.spoken[0]!.voice).toBe(voice);
    expect(f.spoken[0]!.rate).toBe(1.25);
    expect(f.renderer.scrollToAnchor).toHaveBeenCalled();
    expect(f.docs[0]!.querySelector('[data-marginalia-speaking]')).toBeTruthy();
    f.player.pause(); expect(f.synth.pause).toHaveBeenCalled(); expect(f.updates.at(-1)!.status).toBe('paused');
    f.player.resume(); expect(f.synth.resume).toHaveBeenCalled();
    await f.end();
    expect(f.renderer.nextSection).toHaveBeenCalledTimes(1);
    expect(f.spoken.at(-1)!.text).toBe('下一章。');
    await f.end();
    expect(f.updates.at(-1)!.status).toBe('idle');
    expect(f.docs[1]!.querySelector('[data-marginalia-speaking]')).toBeNull();
  });
  it('stops mid-passage at the sleep deadline even after skipping or pausing', () => {
    vi.useFakeTimers();
    const f = fixture();
    try {
      f.player.start(undefined, 15);
      vi.advanceTimersByTime(10 * 60_000);
      f.player.skip(1);
      f.player.pause();
      vi.advanceTimersByTime(5 * 60_000 - 1);
      expect(f.updates.at(-1)?.status).toBe('paused');
      vi.advanceTimersByTime(1);
      expect(f.updates.at(-1)?.status).toBe('idle');
      expect(f.synth.stop).toHaveBeenCalled();
      const count = f.spoken.length;
      f.spoken.at(-1)!.onend();
      expect(f.spoken).toHaveLength(count);
    } finally { f.player.stop(); vi.useRealTimers(); }
  });
  it('can replace or cancel an active sleep timer', () => {
    vi.useFakeTimers();
    const f = fixture();
    try {
      f.player.start(undefined, 15);
      f.player.setSleepTimer(30);
      vi.advanceTimersByTime(15 * 60_000);
      expect(f.updates.at(-1)?.status).toBe('playing');
      f.player.setSleepTimer(0);
      vi.advanceTimersByTime(30 * 60_000);
      expect(f.updates.at(-1)?.status).toBe('playing');
      f.player.setSleepTimer(7);
      vi.advanceTimersByTime(7 * 60_000);
      expect(f.updates.at(-1)?.status).toBe('idle');
    } finally { f.player.stop(); vi.useRealTimers(); }
  });
  it('ignores delayed completion after stop and after switching to another book pane', async () => {
    const first = fixture(); first.player.start();
    const stale = first.spoken[0]!;
    const second = fixture(); second.player.start();
    expect(first.updates.at(-1)!.status).toBe('idle');
    stale.onend();
    expect(first.spoken).toHaveLength(1);
    second.player.stop(); await second.end();
    expect(second.spoken).toHaveLength(1);
    expect(second.docs[0]!.querySelector('[data-marginalia-speaking]')).toBeNull();
  });
  it('does not jump back to an old chapter after the user navigates away', async () => {
    const f = fixture(); f.player.start(); f.renderer.primaryIndex = 1;
    await f.end();
    expect(f.updates.at(-1)!.status).toBe('idle');
    expect(f.renderer.scrollToAnchor).toHaveBeenCalledTimes(1);
  });
  it('skips passages and reports unavailable text and speech failures', () => {
    const f = fixture(); f.player.start(); f.player.skip(1);
    expect(f.spoken.at(-1)!.text).toBe('Second passage.');
    f.spoken.at(-1)!.onerror(new Error('synthesis-failed'));
    expect(f.updates.at(-1)!.error).toContain('synthesis-failed');
    f.docs[0]!.body.replaceChildren(); f.player.start();
    expect(f.updates.at(-1)!.error).toContain('No readable text');
  });
});

it('prepares the next readable chapter while the last passage is still playing', async () => {
  const first = makeDoc('<p>Chapter ending.</p>');
  const next = makeDoc('<p>Next chapter.</p><p>More.</p>');
  const skip = vi.fn();
  const readNext = vi.fn(async () => next);
  const navigate = vi.fn();
  const view = { renderer: { primaryIndex: 0, getContents: () => [{ index: 0, doc: first }], nextSection: navigate },
    book: { sections: [{}, { linear: 'no', createDocument: skip }, { createDocument: readNext }] } } as unknown as FoliateView;
  const output = { play: vi.fn(async (_text, _voice, _speed, ready) => ready()), prefetchMany: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn() };
  const player = new ReadAloudPlayer(view, vi.fn(), () => ({ voice, rate: 1 }), output);
  player.start();
  await vi.waitFor(() => expect(output.prefetchMany).toHaveBeenCalledWith([
    { text: 'Next chapter.', voice, speed: 1 }, { text: 'More.', voice, speed: 1 },
  ]));
  expect(skip).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
  player.stop();
});

it('exposes the active PDF page to Read Aloud after page navigation', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  try {
    const { FixedLayout } = await import('foliate-js/fixed-layout.js');
    const renderer = new FixedLayout();
    renderer.open({ rendition: { spread: 'none' }, sections: [{}, {}, {}] });
    await renderer.goTo({ index: 1 });
    expect(renderer.primaryIndex).toBe(1);
    await renderer.goTo({ index: 2 });
    expect(renderer.primaryIndex).toBe(2);
  } finally { vi.unstubAllGlobals(); }
});
