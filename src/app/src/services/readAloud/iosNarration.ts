import { invoke } from '@tauri-apps/api/core';

export type NarrationSnapshot = { state: 'idle' | 'loading' | 'playing' | 'paused' | 'error'; index: number; error?: string };
export interface NativeNarration {
  start(passages: string[], voice: string, speed: number, update: (snapshot: NarrationSnapshot) => void, sleepDeadline?: number, morePages?: boolean): Promise<void>;
  append(passages: string[], morePages: boolean): Promise<void>;
  setSleepDeadline(deadline?: number): void;
  pause(): void;
  resume(): Promise<void>;
  skip(direction: number): void;
  stop(): void;
}
// Polls only mirror native progress to the UI. Playback and inference continue
// without this timer (including while WebKit is suspended with a locked screen).
export class IOSNarrationSession implements NativeNarration {
  private id: string | null = null;
  private pendingTimerChange: Promise<unknown> = Promise.resolve();
  private inFlightId: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private update?: (snapshot: NarrationSnapshot) => void;
  private async command(action: string, payload: Record<string, unknown> = {}) {
    return invoke<NarrationSnapshot>('ios_kokoro_operation', { command: 'narration', payload: { action, id: this.id, ...payload } });
  }
  private async status() {
    const id = this.id;
    if (!id || this.inFlightId === id) return;
    this.inFlightId = id;
    try {
      const snapshot = await this.command('status');
      if (this.id !== id) return;
      this.update?.(snapshot);
      if (this.id === id && !['idle', 'error'].includes(snapshot.state)) this.timer = setTimeout(() => void this.status(), 500);
    } catch (error) {
      if (this.id === id) this.update?.({ state: 'error', index: 0, error: String(error) });
    } finally { if (this.inFlightId === id) this.inFlightId = null; }
  }
  private visible = () => {
    if (document.visibilityState !== 'hidden' && this.id) {
      if (this.timer) clearTimeout(this.timer);
      void this.status();
    }
  };
  async start(passages: string[], voice: string, speed: number, update: (snapshot: NarrationSnapshot) => void, sleepDeadline?: number, morePages = false) {
    this.stop(); this.id = crypto.randomUUID(); this.update = update;
    const id = this.id;
    document.addEventListener('visibilitychange', this.visible);
    const starting = this.command('start', { passages, voice, speed, sleepDeadline, morePages });
    this.pendingTimerChange = starting;
    const snapshot = await starting;
    if (this.id !== id) return;
    update(snapshot); void this.status();
  }
  async append(passages: string[], morePages: boolean) {
    if (this.id) await this.command('append', { passages, morePages });
  }
  private control(action: string, payload: Record<string, unknown> = {}) {
    const id = this.id;
    if (!id) return Promise.resolve();
    return this.command(action, payload).then(snapshot => { if (id === this.id) this.update?.(snapshot); }).catch(error => {
      if (id === this.id) this.update?.({ state: 'error', index: 0, error: String(error) });
      throw error;
    });
  }
  setSleepDeadline(sleepDeadline?: number) {
    const id = this.id;
    if (!id) return; // Chapter preparation will pass the latest deadline at start.
    this.pendingTimerChange = this.pendingTimerChange.then(async () => {
      if (this.id === id) await this.command('sleepTimer', { sleepDeadline });
    }).catch(error => {
      if (this.id === id) this.update?.({ state: 'error', index: 0, error: String(error) });
    });
  }
  pause() { void this.control('pause').catch(() => {}); }
  resume() { return this.control('resume'); }
  skip(direction: number) { void this.control('skip', { direction }).catch(() => {}); }
  stop() {
    if (this.timer) clearTimeout(this.timer); this.timer = null;
    document.removeEventListener('visibilitychange', this.visible);
    if (this.id) void this.command('stop').catch(() => {});
    this.id = null; this.update = undefined;
  }
}
