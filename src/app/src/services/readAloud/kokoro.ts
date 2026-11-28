import { invoke } from '@tauri-apps/api/core';
import { speechText } from './text';
export const KOKORO_URL = 'http://127.0.0.1:8880';
export const isOnDeviceKokoro = () => typeof window !== 'undefined' && window.__TAURI_OS_PLUGIN_INTERNALS__?.os_type === 'ios';

async function deviceOperation<T>(command: string, payload: unknown, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  const result = await invoke<T>('ios_kokoro_operation', { command, payload });
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  return result;
}

export type KokoroVoice = { id: string; name: string; language: string; gender: string };

export async function getKokoroVoices(signal?: AbortSignal): Promise<KokoroVoice[]> {
  if (isOnDeviceKokoro()) {
    const result = await deviceOperation<{ voices: KokoroVoice[] }>('prepare', {}, signal);
    return result.voices;
  }
  const timeout = AbortSignal.timeout(4000);
  const options = { signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
  const health = await fetch(`${KOKORO_URL}/health`, options);
  if (!health.ok || (await health.json()).service !== 'marginalia-kokoro-v1') {
    throw new Error('Another service is using the Kokoro port.');
  }
  const response = await fetch(`${KOKORO_URL}/v1/audio/voices`, options);
  if (!response.ok) throw new Error('Could not load Kokoro voices.');
  const data = await response.json();
  if (!Array.isArray(data.voices)) throw new Error('The Kokoro voice list is invalid.');
  return data.voices.filter((voice: KokoroVoice) => typeof voice.id === 'string' && typeof voice.name === 'string'
    && /^en-|^zh-CN$/.test(voice.language) && ['female', 'male'].includes(voice.gender));
}

export async function kokoroSpeech(text: string, voice: string, speed: number, signal: AbortSignal): Promise<Blob> {
  if (isOnDeviceKokoro()) {
    const result = await deviceOperation<{ wav: string }>('speech', { text: speechText(text, voice), voice, speed }, signal);
    const bytes = Uint8Array.from(atob(result.wav), char => char.charCodeAt(0));
    return waveBlob(bytes.buffer);
  }
  const response = await fetch(`${KOKORO_URL}/v1/audio/speech`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'kokoro', input: speechText(text, voice), voice, speed, response_format: 'wav' }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(typeof data.error === 'string' ? data.error : `Kokoro returned ${response.status}.`);
  }
  const buffer = await response.arrayBuffer();
  return waveBlob(buffer);
}

function waveBlob(buffer: ArrayBuffer): Blob {
  const header = new TextDecoder().decode(buffer.slice(0, 12));
  if (buffer.byteLength < 44 || !header.startsWith('RIFF') || !header.endsWith('WAVE')) {
    throw new Error('Kokoro returned invalid audio.');
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export interface KokoroOutput {
  play(text: string, voice: string, speed: number, ready: () => void, ended: () => void, failed: (error: Error) => void): Promise<void>;
  prefetchMany?(passages: Array<{ text: string; voice: string; speed: number }>): void;
  prefetch?(text: string, voice: string, speed: number): void;
  pause(): void;
  resume(): Promise<void>;
  stop(): void;
}
type BrowserAudio = { element: HTMLAudioElement; url: string };
type PreparedAudio = BrowserAudio | { audioId: string };
export class KokoroAudio implements KokoroOutput {
  private request: AbortController | null = null;
  private inferenceTail: Promise<void> | null = null;
  private pending = new Map<string, { controller: AbortController; audio: Promise<PreparedAudio | null> }>();
  prefetch(text: string, voice: string, speed: number) { this.prefetchMany([{ text, voice, speed }]); }
  prefetchMany(passages: Array<{ text: string; voice: string; speed: number }>) {
    const desired = new Map(passages.slice(0, 2).map(passage => [JSON.stringify([passage.text, passage.voice, passage.speed]), passage]));
    for (const [key, prepared] of this.pending) {
      if (!desired.has(key)) { prepared.controller.abort(); this.discard(prepared.audio); this.pending.delete(key); }
    }
    for (const [key, passage] of desired) {
      if (this.pending.has(key)) continue;
      const controller = new AbortController();
      this.pending.set(key, { controller, audio: this.synthesize(passage.text, passage.voice, passage.speed, controller.signal).catch(() => null) });
    }
  }
  private clearPending() {
    for (const prepared of this.pending.values()) { prepared.controller.abort(); this.discard(prepared.audio); }
    this.pending.clear();
  }
  private nativeId: string | null = null;
  private async nativeControl(action: string, id: string, audioId?: string) {
    return deviceOperation<{ state: string }>('audio', { action, id, ...(audioId ? { audioId } : {}) });
  }
  private synthesize(text: string, voice: string, speed: number, signal: AbortSignal): Promise<PreparedAudio> {
    const generate = async (): Promise<PreparedAudio> => {
      signal.throwIfAborted();
      if (isOnDeviceKokoro()) {
        const audio = await deviceOperation<{ audioId: string }>('synthesize', { text: speechText(text, voice), voice, speed });
        if (signal.aborted) this.release(audio);
        signal.throwIfAborted();
        return audio;
      }
      const blob = await kokoroSpeech(text, voice, speed, signal);
      signal.throwIfAborted();
      const element = new Audio();
      const url = URL.createObjectURL(blob);
      element.preload = 'auto';
      element.src = url;
      element.load();
      return { element, url };
    };
    // Both engines run one inference at a time. Keep the nearer passage first.
    const result = this.inferenceTail ? this.inferenceTail.then(generate) : generate();
    const tail = result.then(() => {}, () => {});
    this.inferenceTail = tail;
    void tail.then(() => { if (this.inferenceTail === tail) this.inferenceTail = null; });
    return result;
  }
  private release(audio: PreparedAudio) {
    if ('audioId' in audio) {
      void this.nativeControl('release', '', audio.audioId).catch(() => {});
    } else {
      audio.element.onended = null;
      audio.element.onerror = null;
      audio.element.pause();
      audio.element.removeAttribute('src');
      audio.element.load();
      URL.revokeObjectURL(audio.url);
    }
  }
  private discard(prepared: Promise<PreparedAudio | null>) {
    void prepared.then(audio => { if (audio) this.release(audio); });
  }
  private audio: BrowserAudio | null = null;
  async play(text: string, voice: string, speed: number, ready: () => void, ended: () => void, failed: (error: Error) => void) {
    const key = JSON.stringify([text, voice, speed]);
    const prepared = this.pending.get(key);
    this.pending.delete(key);
    if (!prepared) this.clearPending();
    this.stopCurrent();
    const controller = prepared?.controller ?? new AbortController();
    this.request = controller;
    try {
      const cached = prepared ? await prepared.audio : null;
      const resultAudio = cached ?? await this.synthesize(text, voice, speed, controller.signal);
      if (controller.signal.aborted) {
        this.release(resultAudio);
        return;
      }
      if ('audioId' in resultAudio) {
        const id = crypto.randomUUID();
        this.nativeId = id;
        const result = await this.nativeControl('play', id, resultAudio.audioId);
        if (controller.signal.aborted) return;
        if (result.state !== 'playing') throw new Error('Could not start narration audio.');
        ready();
        // The native delegate resolves on completion; no polling gap or audio
        // bytes cross the WebView bridge between successive passages.
        void this.nativeControl('wait', id).then(result => {
          if (controller.signal.aborted || this.nativeId !== id) return;
          if (result.state === 'ended') ended();
          else failed(new Error('Narration audio stopped unexpectedly.'));
        }).catch(error => { if (!controller.signal.aborted) failed(error instanceof Error ? error : new Error(String(error))); });
        return;
      }
      this.audio = resultAudio;
      const audio = resultAudio.element;
      audio.onended = () => { if (!controller.signal.aborted) ended(); };
      audio.onerror = () => { if (!controller.signal.aborted) failed(new Error('Could not play Kokoro audio.')); };
      await audio.play();
      if (!controller.signal.aborted) ready();
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : 'Kokoro is unavailable.';
      failed(new Error(/fetch|network|load failed/i.test(message) ? 'Kokoro is not connected. Start the local server and try again.' : message));
    }
  }
  pause() {
    this.audio?.element.pause();
    if (this.nativeId) void this.nativeControl('pause', this.nativeId).catch(() => {});
  }
  async resume() {
    if (this.nativeId) {
      const result = await this.nativeControl('resume', this.nativeId);
      if (result.state !== 'playing') throw new Error('Could not resume narration audio.');
    } else await this.audio?.element.play();
  }
  stop() { this.clearPending(); this.stopCurrent(); }
  private stopCurrent() {
    if (this.nativeId) void this.nativeControl('stop', this.nativeId).catch(() => {});
    this.nativeId = null;
    this.request?.abort(); this.request = null;
    if (this.audio) this.release(this.audio);
    this.audio = null;
  }
}
