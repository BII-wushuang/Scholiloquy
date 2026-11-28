import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { getKokoroVoices } from '@/services/readAloud/kokoro';
import { ReadAloudPlayer } from '@/services/readAloud/player';
import ReadAloud from '@/app/reader/components/ReadAloud';

const platform = vi.hoisted(() => ({ onDevice: true }));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: { isMobileApp: true } }) }));
const reader = vi.hoisted(() => ({ viewStates: {} as Record<string, unknown>, getProgress: () => undefined }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign((selector: (state: unknown) => unknown) => selector(reader), { getState: () => reader }),
}));
vi.mock('@/services/readAloud/kokoro', async () => ({
  ...await vi.importActual('@/services/readAloud/kokoro'),
  isOnDeviceKokoro: () => platform.onDevice,
  getKokoroVoices: vi.fn().mockResolvedValue([
    { id: 'af_heart', name: 'Heart', language: 'en-US', gender: 'female' },
    { id: 'zf_xiaoxiao', name: 'Xiaoxiao', language: 'zh-CN', gender: 'female' },
  ]),
}));

it('migrates old device-voice preferences to Kokoro-only on-device controls', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const preferences = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => preferences.get(key) ?? null, setItem: (key: string, value: string) => preferences.set(key, value), removeItem: (key: string) => preferences.delete(key) });
  localStorage.setItem('marginalia-read-aloud', JSON.stringify({ engine: 'device', voiceId: 'Samantha', language: 'zh-CN', rate: 1.25 }));
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host), openChanged = vi.fn();
  try {
    await act(async () => root.render(<ReadAloud bookKey='test-book' onOpenChange={openChanged} />));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Read aloud"]')!.click());
    const panel = document.querySelector<HTMLElement>('[aria-label="Read aloud controls"]')!;
    expect(panel).toBeTruthy();
    expect(panel.textContent).not.toMatch(/Local AI voices|No API key needed|Kokoro is stopped|No Mac connection needed/);
    expect(panel.textContent).toContain('Ready · Runs on this device');
    expect(panel.textContent).not.toMatch(/Device voices|Samantha|Start Kokoro/);
    expect(panel.querySelector('[aria-label="Read aloud engine"]')).toBeNull();
    expect(panel.querySelector<HTMLSelectElement>('[aria-label="Read aloud voice"]')!.value).toBe('zf_xiaoxiao');
    expect(panel.querySelector<HTMLSelectElement>('[aria-label="Read aloud speed"]')!.value).toBe('1.25');
    const language = panel.querySelector<HTMLSelectElement>('[aria-label="Read aloud language"]')!;
    await act(async () => { language.value = 'en'; language.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(panel.querySelector<HTMLSelectElement>('[aria-label="Read aloud voice"]')!.value).toBe('af_heart');
    await act(async () => panel.querySelector<HTMLButtonElement>('[aria-label="Close read aloud"]')!.click());
    expect(openChanged).toHaveBeenLastCalledWith(false);
    expect(document.querySelector('[aria-label="Read aloud controls"]')).toBeNull();
  } finally {
    await act(async () => root.unmount()); host.remove(); localStorage.removeItem('marginalia-read-aloud'); vi.unstubAllGlobals();
  }
});

it('shows the model loading notification until native preparation completes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  let finish!: (voices: Awaited<ReturnType<typeof getKokoroVoices>>) => void;
  vi.mocked(getKokoroVoices).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ReadAloud bookKey='test-book' onOpenChange={vi.fn()} />));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Read aloud"]')!.click());
    expect(document.querySelector('[role="status"]')?.textContent).toContain('Loading Kokoro model…');
    expect(document.querySelector<HTMLButtonElement>('[aria-label="Play read aloud"]')?.disabled).toBe(true);
    await act(async () => finish([{ id: 'af_heart', name: 'Heart', language: 'en-US', gender: 'female' }]));
    expect(document.body.textContent).not.toContain('Loading Kokoro model…');
    expect(document.body.textContent).toContain('Ready · Runs on this device');
  } finally {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  }
});

it('restores an available v1.0 Mac voice after reverting a saved v1.1 voice', async () => {
  platform.onDevice = false;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ language: 'en', kokoroVoiceId: 'af_maple', rate: 1.25 }), setItem: vi.fn() });
  vi.mocked(getKokoroVoices).mockResolvedValueOnce([
    { id: 'af_heart', name: 'Heart', language: 'en-US', gender: 'female' },
    { id: 'bf_emma', name: 'Emma', language: 'en-GB', gender: 'female' },
    { id: 'zf_xiaoxiao', name: 'Xiaoxiao', language: 'zh-CN', gender: 'female' },
  ]);
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ReadAloud bookKey='test-book' onOpenChange={vi.fn()} />));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Read aloud"]')!.click());
    const panel = document.querySelector<HTMLElement>('[aria-label="Read aloud controls"]')!;
    expect(panel.querySelector<HTMLSelectElement>('[aria-label="Read aloud voice"]')!.value).toBe('af_heart');
    const language = panel.querySelector<HTMLSelectElement>('[aria-label="Read aloud language"]')!;
    await act(async () => { language.value = 'zh-CN'; language.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(panel.querySelector<HTMLSelectElement>('[aria-label="Read aloud voice"]')!.value).toBe('zf_xiaoxiao');
    expect(panel.textContent).not.toContain('Samantha');
  } finally {
    await act(async () => root.unmount()); host.remove(); platform.onDevice = true; vi.unstubAllGlobals();
  }
});

it('starts with the selected custom sleep duration and rejects invalid minutes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  reader.viewStates['timer-book'] = { view: { renderer: { getContents: () => [] }, language: {} } };
  const start = vi.spyOn(ReadAloudPlayer.prototype, 'start').mockImplementation(() => {});
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ReadAloud bookKey='timer-book' onOpenChange={vi.fn()} />));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Read aloud"]')!.click());
    const timer = document.querySelector<HTMLSelectElement>('[aria-label="Sleep timer"]')!;
    expect(Array.from(timer.options, option => option.value)).toEqual(['0', '15', '30', '45', '60', 'custom']);
    await act(async () => { timer.value = 'custom'; timer.dispatchEvent(new Event('change', { bubbles: true })); });
    const minutes = document.querySelector<HTMLInputElement>('input[type=number]')!;
    const play = document.querySelector<HTMLButtonElement>('[aria-label="Play read aloud"]')!;
    const enter = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(minutes, value);
      minutes.dispatchEvent(new Event('input', { bubbles: true }));
    });
    for (const invalid of ['', '0', '-1', '2.5', '1441']) {
      await enter(invalid);
      expect(play.disabled).toBe(true);
    }
    await enter('23');
    expect(play.disabled).toBe(false);
    await act(async () => play.click());
    expect(start).toHaveBeenCalledWith(undefined, 23);
  } finally {
    await act(async () => root.unmount());
    start.mockRestore(); delete reader.viewStates['timer-book']; host.remove(); vi.unstubAllGlobals();
  }
});
