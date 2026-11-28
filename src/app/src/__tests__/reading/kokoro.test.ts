import { invoke } from '@tauri-apps/api/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getKokoroVoices, KokoroAudio, kokoroSpeech } from '@/services/readAloud/kokoro';
import { ReadAloudPlayer, ReadAloudOptions } from '@/services/readAloud/player';
import type { FoliateView } from '@/types/view';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.mocked(invoke).mockReset(); });
const wav = () => {
  const bytes = new Uint8Array(48);
  bytes.set(new TextEncoder().encode('RIFF'), 0); bytes.set(new TextEncoder().encode('WAVE'), 8);
  return bytes.buffer;
};
describe('local Kokoro connection', () => {
  it('runs iOS synthesis through the native bridge without any HTTP request', async () => {
    vi.stubGlobal('window', { __TAURI_OS_PLUGIN_INTERNALS__: { os_type: 'ios' } });
    const network = vi.fn(); vi.stubGlobal('fetch', network);
    const voices = [{ id: 'zf_xiaoxiao', name: 'Xiaoxiao', language: 'zh-CN', gender: 'female' }];
    vi.mocked(invoke).mockResolvedValueOnce({ voices });
    expect(await getKokoroVoices()).toEqual(voices);
    vi.mocked(invoke).mockResolvedValueOnce({ wav: btoa(String.fromCharCode(...new Uint8Array(wav()))) });
    expect((await kokoroSpeech('你好。', 'zf_xiaoxiao', 1, new AbortController().signal)).type).toBe('audio/wav');
    expect(invoke).toHaveBeenLastCalledWith('ios_kokoro_operation', { command: 'speech', payload: { text: '你好。', voice: 'zf_xiaoxiao', speed: 1 } });
    expect(network).not.toHaveBeenCalled();
  });
  it('starts native iOS playback once, reports readiness only after start, and follows native completion', async () => {
    vi.stubGlobal('window', { __TAURI_OS_PLUGIN_INTERNALS__: { os_type: 'ios' } });
    const htmlAudio = vi.fn(), fileReader = vi.fn();
    vi.stubGlobal('Audio', htmlAudio); vi.stubGlobal('FileReader', fileReader);
    let started!: (value: unknown) => void, finished!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementation(async (_command, args) => {
      const operation = args as { command: string; payload: { action?: string } };
      if (operation.command === 'synthesize') return { audioId: 'native-buffer' };
      if (operation.payload.action === 'play') return new Promise(resolve => { started = resolve; });
      if (operation.payload.action === 'wait') return new Promise(resolve => { finished = resolve; });
      return { state: operation.payload.action === 'resume' ? 'playing' : 'paused' };
    });
    const output = new KokoroAudio(), ready = vi.fn(), ended = vi.fn(), failed = vi.fn();
    output.prefetch('你好。', 'zf_xiaoxiao', 1.25);
    const playback = output.play('你好。', 'zf_xiaoxiao', 1.25, ready, ended, failed);
    await vi.waitFor(() => expect(started).toBeDefined());
    expect(ready).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith('ios_kokoro_operation', { command: 'audio', payload: { action: 'play', id: expect.any(String), audioId: 'native-buffer' } });
    started({ state: 'playing' }); await playback;
    expect(ready).toHaveBeenCalledOnce(); expect(htmlAudio).not.toHaveBeenCalled(); expect(fileReader).not.toHaveBeenCalled();
    output.pause(); await output.resume();
    finished({ state: 'ended' });
    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
    expect(failed).not.toHaveBeenCalled();
    output.stop();
    const calls = vi.mocked(invoke).mock.calls;
    expect(calls.filter(([, args]) => (args as { command: string }).command === 'synthesize')).toHaveLength(1);
    expect(calls.filter(([, args]) => (args as { payload?: { action?: string } }).payload?.action === 'status')).toHaveLength(0);
  });
  it('releases native audio generated after cancellation without playing it', async () => {
    vi.stubGlobal('window', { __TAURI_OS_PLUGIN_INTERNALS__: { os_type: 'ios' } });
    let complete!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementation(async (_command, args) => {
      if ((args as { command: string }).command === 'synthesize') return new Promise(resolve => { complete = resolve; });
      return { state: 'stopped' };
    });
    const output = new KokoroAudio(), ready = vi.fn();
    const pending = output.play('取消。', 'zf_xiaoxiao', 1.25, ready, vi.fn(), vi.fn());
    await vi.waitFor(() => expect(complete).toBeDefined());
    output.stop(); complete({ audioId: 'cancelled-buffer' }); await pending;
    expect(ready).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith('ios_kokoro_operation', { command: 'audio', payload: { action: 'release', id: '', audioId: 'cancelled-buffer' } });
  });
  it('keeps two prepared native passages across transitions and releases unused buffers on stop', async () => {
    vi.stubGlobal('window', { __TAURI_OS_PLUGIN_INTERNALS__: { os_type: 'ios' } });
    vi.mocked(invoke).mockImplementation(async (_command, args) => {
      const operation = args as { command: string; payload: { text?: string; action?: string } };
      if (operation.command === 'synthesize') return { audioId: operation.payload.text };
      if (operation.payload.action === 'wait') return new Promise(() => {});
      return { state: 'playing' };
    });
    const output = new KokoroAudio();
    const passage = (text: string) => ({ text, voice: 'zf_xiaoxiao', speed: 1.25 });
    output.prefetchMany([passage('第二段。'), passage('第三段。')]);
    await output.play('第二段。', 'zf_xiaoxiao', 1.25, vi.fn(), vi.fn(), vi.fn());
    output.prefetchMany([passage('第三段。'), passage('第四段。')]);
    await output.play('第三段。', 'zf_xiaoxiao', 1.25, vi.fn(), vi.fn(), vi.fn());
    const texts = vi.mocked(invoke).mock.calls.filter(([, args]) => (args as { command: string }).command === 'synthesize')
      .map(([, args]) => (args as { payload: { text: string } }).payload.text);
    expect(texts).toEqual(['第二段。', '第三段。', '第四段。']);
    output.stop();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('ios_kokoro_operation', { command: 'audio', payload: { action: 'release', id: '', audioId: '第四段。' } }));
  });
  it('checks service identity and only exposes supported voices', async () => {
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ service: 'marginalia-kokoro-v1' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ voices: [
        { id: 'af_heart', name: 'Heart', language: 'en-US', gender: 'female' },
        { id: 'zf_xiaoxiao', name: 'Xiaoxiao', language: 'zh-CN', gender: 'female' },
        { id: 'wrong', name: 'Other', language: 'ja-JP', gender: 'female' },
      ] }) });
    vi.stubGlobal('fetch', fetch);
    expect((await getKokoroVoices()).map(voice => voice.id)).toEqual(['af_heart', 'zf_xiaoxiao']);
    expect(fetch.mock.calls.every(([url]) => url.startsWith('http://127.0.0.1:8880/'))).toBe(true);
    fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ service: 'another-server' }) });
    await expect(getKokoroVoices()).rejects.toThrow('Another service');
  });
  it('requests WAV audio with no credentials and rejects invalid responses', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => wav() });
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    const audio = await kokoroSpeech('你好，世界。', 'zf_xiaoxiao', 1.25, signal);
    expect(audio.type).toBe('audio/wav');
    const request = fetch.mock.calls[0]![1];
    expect(JSON.parse(request.body)).toEqual({ model: 'kokoro', input: '你好，世界。', voice: 'zf_xiaoxiao', speed: 1.25, response_format: 'wav' });
    expect(request.headers).toEqual({ 'Content-Type': 'application/json' });
    fetch.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({ error: 'Kokoro is busy.' }) });
    await expect(kokoroSpeech('text', 'af_heart', 1, signal)).rejects.toThrow('busy');
    fetch.mockResolvedValueOnce({ ok: true, arrayBuffer: async () => new ArrayBuffer(48) });
    await expect(kokoroSpeech('text', 'af_heart', 1, signal)).rejects.toThrow('invalid audio');
  });
  it('aborts a pending request when stopped, without starting delayed audio', async () => {
    let resolve!: (response: unknown) => void;
    const fetch = vi.fn(() => new Promise(done => { resolve = done; }));
    vi.stubGlobal('fetch', fetch);
    const audioFactory = vi.fn(); vi.stubGlobal('Audio', audioFactory);
    const output = new KokoroAudio();
    const ready = vi.fn(), ended = vi.fn(), failed = vi.fn();
    const playing = output.play('A passage.', 'af_heart', 1, ready, ended, failed);
    output.stop();
    expect((fetch.mock.calls[0] as unknown as [string, { signal: AbortSignal }])[1].signal.aborted).toBe(true);
    resolve({ ok: true, arrayBuffer: async () => wav() }); await playing;
    expect(audioFactory).not.toHaveBeenCalled(); expect(ready).not.toHaveBeenCalled(); expect(failed).not.toHaveBeenCalled();
  });
  it('reuses only the matching prefetched passage without a second synthesis request', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => wav() });
    vi.stubGlobal('fetch', fetch);
    const audio = { play: vi.fn().mockResolvedValue(undefined), pause: vi.fn(), load: vi.fn(), removeAttribute: vi.fn() };
    vi.stubGlobal('Audio', vi.fn(function () { return audio; }));
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:prepared'), revokeObjectURL: vi.fn() });
    const output = new KokoroAudio();
    output.prefetch('下一段。', 'zf_xiaoxiao', 1);
    await output.play('下一段。', 'zf_xiaoxiao', 1, vi.fn(), vi.fn(), vi.fn());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(audio.play).toHaveBeenCalledOnce();
    output.stop();
  });
  it('pauses/resumes audio and releases its object URL on stop', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => wav() }));
    const audio = { play: vi.fn().mockResolvedValue(undefined), pause: vi.fn(), load: vi.fn(), removeAttribute: vi.fn(), onended: null, onerror: null };
    vi.stubGlobal('Audio', vi.fn(function () { return audio; }));
    const create = vi.fn(() => 'blob:local-audio'), revoke = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke });
    const output = new KokoroAudio(), ready = vi.fn(), ended = vi.fn();
    await output.play('Hello.', 'af_heart', 1, ready, ended, vi.fn());
    expect(ready).toHaveBeenCalledOnce();
    output.pause(); await output.resume();
    expect(audio.pause).toHaveBeenCalledOnce(); expect(audio.play).toHaveBeenCalledTimes(2);
    output.stop(); expect(revoke).toHaveBeenCalledWith('blob:local-audio');
    expect(audio.onended).toBeNull(); expect(audio.removeAttribute).toHaveBeenCalledWith('src');
  });
});

it('uses Kokoro with the existing book position/chapter lifecycle and ignores callbacks after stop', async () => {
  const doc = document.implementation.createHTMLDocument(); doc.body.innerHTML = '<p>第一段。</p><p>第二段。</p>';
  const view = { renderer: { primaryIndex: 0, getContents: () => [{ index: 0, doc }], scrollToAnchor: vi.fn() }, book: { sections: [{ linear: 'yes' }] } } as unknown as FoliateView;
  const output = { play: vi.fn().mockResolvedValue(undefined), pause: vi.fn(), resume: vi.fn().mockResolvedValue(undefined), stop: vi.fn() };
  const update = vi.fn();
  const options: ReadAloudOptions = { voice: 'zf_xiaoxiao', rate: 1.25 };
  const player = new ReadAloudPlayer(view, update, () => options, output);
  player.start();
  expect(output.play.mock.calls[0]!.slice(0, 3)).toEqual(['第一段。', 'zf_xiaoxiao', 1.25]);
  expect(update.mock.calls.at(-1)![0].status).toBe('loading');
  const [, , , ready, ended] = output.play.mock.calls[0]!;
  ready(); expect(update.mock.calls.at(-1)![0].status).toBe('playing');
  player.pause(); expect(output.pause).toHaveBeenCalled(); player.resume(); expect(output.resume).toHaveBeenCalled();
  ended(); expect(output.play.mock.calls[1]![0]).toBe('第二段。');
  const staleEnd = output.play.mock.calls[1]![4];
  player.stop(); staleEnd();
  expect(update.mock.calls.at(-1)![0].status).toBe('idle');
  expect(output.play).toHaveBeenCalledTimes(2);
});

const archivePassage = 'In 134 BC, a clerk marked the winter tide on a clay tablet. The next morning she carried her notes up the spiral staircase to the map room, where an apprentice was drawing the coast by lamplight. Their archive held more than 30,000 sketches of the changing shoreline.';

it.each(['af_heart', 'bm_george'])('sends English numbers to both narration paths for %s', async voice => {
  const doc = document.implementation.createHTMLDocument();
  doc.body.textContent = archivePassage;
  const view = { renderer: { primaryIndex: 0, getContents: () => [{ index: 0, doc }] }, book: { sections: [{}] } } as unknown as FoliateView;
  const native = { append: vi.fn(), start: vi.fn(), stop: vi.fn(), skip: vi.fn(), pause: vi.fn(), resume: vi.fn(), setSleepDeadline: vi.fn() };
  const player = new ReadAloudPlayer(view, vi.fn(), () => ({ voice, rate: 1 }), undefined, native);
  player.start();
  const passages: string[] = native.start.mock.calls[0]![0];
  const spoken = archivePassage.replace('134', 'one hundred thirty-four').replace('30,000', 'thirty thousand');
  expect(passages.join(' ')).toBe(spoken);
  expect(passages[1]).toMatch(/^Their archive/);
  expect(doc.body.textContent).toBe(archivePassage);
  player.stop();
  const fetch = vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => wav() });
  vi.stubGlobal('fetch', fetch);
  await kokoroSpeech(archivePassage, voice, 1, new AbortController().signal);
  expect(JSON.parse(fetch.mock.calls[0]![1].body).input).toBe(spoken);
});

it('preloads the nearer audio first, plays it from memory, and releases unused audio', async () => {
  let respond!: (value: unknown) => void;
  const fetch = vi.fn(() => new Promise(resolve => { respond = resolve; }));
  vi.stubGlobal('fetch', fetch);
  const audio = () => ({ play: vi.fn(), pause: vi.fn(), load: vi.fn(), removeAttribute: vi.fn() });
  const media = [audio(), audio()];
  let created = 0;
  vi.stubGlobal('Audio', vi.fn(function () { return media[created++]; }));
  const revoke = vi.fn();
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:' + created), revokeObjectURL: revoke });
  const output = new KokoroAudio();
  output.prefetchMany(['First.', 'Second.'].map(text => ({ text, voice: 'af_heart', speed: 1 })));
  expect(fetch).toHaveBeenCalledTimes(1);
  respond({ ok: true, arrayBuffer: async () => wav() });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(media[0]!.load).toHaveBeenCalledOnce();
  respond({ ok: true, arrayBuffer: async () => wav() });
  await vi.waitFor(() => expect(media[1]!.load).toHaveBeenCalledOnce());
  expect(media[0]!.play).not.toHaveBeenCalled();
  await output.play('First.', 'af_heart', 1, vi.fn(), vi.fn(), vi.fn());
  expect(media[0]!.play).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledTimes(2);
  output.stop();
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledTimes(2));
  expect(media[1]!.play).not.toHaveBeenCalled();
});
