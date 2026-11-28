import { afterEach, expect, it, vi } from 'vitest';
import { ReadAloudPlayer } from '@/services/readAloud/player';
import { speechText } from '@/services/readAloud/text';
import type { NativeNarration, NarrationSnapshot } from '@/services/readAloud/iosNarration';
import type { FoliateView } from '@/types/view';

const doc = (html: string) => { const result = document.implementation.createHTMLDocument(); result.body.innerHTML = html; return result; };
afterEach(() => vi.restoreAllMocks());
it('turns punctuation symbols into pauses without changing words, numbers or source text', () => {
  const source = '他说：“你好！”注意：这是真的？';
  expect(speechText(source)).toBe('他说, 你好. 注意, 这是真的.');
  expect(speechText("Wait! Note: don't change 3.14 or 1,000.")).toBe("Wait. Note, don't change 3.14 or 1,000.");
  expect(speechText('冒号和感叹号 are words, not symbols.')).toBe('冒号和感叹号 are words, not symbols.');
  expect(source).toBe('他说：“你好！”注意：这是真的？');
});
it('hands all remaining chapters to native playback and follows chapter progress after background playback', async () => {
  const first = doc('<p>上一段。</p><p>你好！</p>'), next = doc('<p>注意：下一章。</p><p>结束。</p>');
  let current = first, index = 0, progress!: (snapshot: NarrationSnapshot) => void;
  const native: NativeNarration = {
    append: vi.fn(),
    start: vi.fn(async (_passages, _voice, _speed, update) => { progress = update; update({ state: 'playing', index: 0 }); }),
    setSleepDeadline: vi.fn(), pause: vi.fn(), resume: vi.fn(async () => {}), skip: vi.fn(), stop: vi.fn(),
  };
  const skipped = vi.fn(), loadNext = vi.fn(async () => next), changed = vi.fn();
  const view = { renderer: {
    get primaryIndex() { return index; },
    getContents: () => [{ index, doc: current }], scrollToAnchor: vi.fn(),
    goTo: vi.fn(({ index: target }) => { index = target; current = next; }),
  }, book: { sections: [{ linear: 'yes' }, { linear: 'no', createDocument: skipped }, { linear: 'yes', createDocument: loadNext }] } } as unknown as FoliateView;
  const output = { play: vi.fn(), stop: vi.fn(), setSleepDeadline: vi.fn(), pause: vi.fn(), resume: vi.fn() };
  const player = new ReadAloudPlayer(view, changed, () => ({ voice: 'zf_xiaoxiao', rate: 1.25 }), output, native);
  const position = first.createRange(); position.selectNodeContents(first.querySelectorAll('p')[1]!); position.collapse(true);
  player.start(position, 15);
  const deadline = Date.now() + 30 * 60_000;
  player.setSleepTimer(30);
  await vi.waitFor(() => expect(native.start).toHaveBeenCalled());
  expect(vi.mocked(native.start).mock.calls[0]!.slice(0, 3)).toEqual([['你好.', '注意, 下一章。', '结束。'], 'zf_xiaoxiao', 1.25]);
  expect(vi.mocked(native.start).mock.calls[0]![4]).toBeCloseTo(deadline, -2);
  player.setSleepTimer(0);
  expect(native.setSleepDeadline).toHaveBeenLastCalledWith(undefined);
  expect(skipped).not.toHaveBeenCalled(); expect(output.play).not.toHaveBeenCalled();
  progress({ state: 'playing', index: 1 });
  expect(view.renderer.goTo).toHaveBeenCalledWith({ index: 2 });
  expect(changed.mock.calls.at(-1)![0].text).toBe('注意：下一章。');
  player.pause(); expect(native.pause).toHaveBeenCalled();
  progress({ state: 'paused', index: 1 }); player.resume(); expect(native.resume).toHaveBeenCalled();
  player.skip(1); expect(native.skip).toHaveBeenCalledWith(1);
  player.stop(); const count = changed.mock.calls.length;
  progress({ state: 'playing', index: 2 }); expect(changed).toHaveBeenCalledTimes(count);
});
it('does not start native playback if stopped while preparing chapter text', async () => {
  let finish!: (document: Document) => void;
  const first = doc('<p>Hello.</p>');
  const native = { append: vi.fn(), start: vi.fn(), setSleepDeadline: vi.fn(), pause: vi.fn(), resume: vi.fn(), skip: vi.fn(), stop: vi.fn() };
  const view = { renderer: { primaryIndex: 0, getContents: () => [{ index: 0, doc: first }] }, book: { sections: [{ linear: 'yes' }, { linear: 'yes', createDocument: () => new Promise(resolve => { finish = resolve; }) }] } } as unknown as FoliateView;
  const player = new ReadAloudPlayer(view, vi.fn(), () => ({ voice: 'af_heart', rate: 1 }), undefined, native);
  player.start(); player.stop(); finish(doc('<p>Later.</p>'));
  await Promise.resolve(); await Promise.resolve(); expect(native.start).not.toHaveBeenCalled();
});

it('handles English grouped numbers, decimals, ordinals and leading zeroes while preserving Mandarin input', () => {
  const text = 'The 21st item costs 1,002.05. Code 007.';
  expect(speechText(text, 'af_heart')).toBe('The twenty-first item costs one thousand two point zero five. Code zero zero seven.');
  expect(speechText('公元前134年，有30,000人。', 'zf_xiaoxiao')).toBe('公元前134年，有30,000人。');
});

it('starts a fixed-layout page before extracting later pages and appends them in order', async () => {
  const first = doc('<p>Current page.</p>');
  let finish!: (result: Document) => void;
  const native = { start: vi.fn(), append: vi.fn(), setSleepDeadline: vi.fn(), pause: vi.fn(), resume: vi.fn(), skip: vi.fn(), stop: vi.fn() };
  const view = { isFixedLayout: true, renderer: {
    primaryIndex: 1, getContents: () => [{ index: 0, doc: doc('<p>Other page.</p>') }, { index: 1, doc: first }],
    whenPageReady: vi.fn(async () => {}),
  }, book: { sections: [{}, {}, { createDocument: () => new Promise(resolve => { finish = resolve; }) }] } } as unknown as FoliateView;
  const player = new ReadAloudPlayer(view, vi.fn(), () => ({ voice: 'af_heart', rate: 1 }), undefined, native);
  player.start();
  await vi.waitFor(() => expect(native.start).toHaveBeenCalled());
  expect(native.start.mock.calls[0]![0]).toEqual(['Current page.']);
  expect(native.start.mock.calls[0]![5]).toBe(true);
  expect(native.append).not.toHaveBeenCalled();
  finish(doc('<p>Final page.</p>'));
  await vi.waitFor(() => expect(native.append).toHaveBeenCalledWith(['Final page.'], false));
  player.stop();
});
