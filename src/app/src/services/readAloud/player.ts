import { isOnDeviceKokoro, KokoroAudio, KokoroOutput } from './kokoro';
import type { FoliateView } from '@/types/view';
import { chunkAtPosition, collectSpeechChunks, ReadAloudChunk, speechText } from './text';

import { IOSNarrationSession, NativeNarration, NarrationSnapshot } from './iosNarration';

export type ReadAloudOptions = { voice: string; rate: number };

export type PlaybackStatus = 'idle' | 'playing' | 'paused' | 'loading';
export type PlaybackUpdate = { status: PlaybackStatus; text: string; error?: string; sleepDeadline?: number };

// One owner per window prevents multiple open book panes from speaking together.
let owner: ReadAloudPlayer | null = null;
export class ReadAloudPlayer {
  private generation = 0;
  private chunks: ReadAloudChunk[] = [];
  private cursor = 0;
  private nextSectionPreview?: { section: number; text: Promise<string[]> };
  private section = -1;
  private doc: Document | null = null;
  private clearHighlight = () => {};
  private nativeHighlightKey = '';
  private nativeNavigationTarget: number | null = null;
  private nativePlaylist: Array<{ text: string; section: number; chunk: number }> = [];
  private sleepDeadline?: number;
  private sleepTimer?: ReturnType<typeof setTimeout>;
  private status: PlaybackStatus = 'idle';
  constructor(private view: FoliateView,
    private update: (state: PlaybackUpdate) => void,
    private options: () => ReadAloudOptions,
    private kokoro: KokoroOutput = new KokoroAudio(),
    private native: NativeNarration | null = isOnDeviceKokoro() ? new IOSNarrationSession() : null) {}

  private emit(status: PlaybackStatus, error?: string) {
    this.status = status;
    this.update({ status, text: this.chunks[this.cursor]?.text ?? '', error, sleepDeadline: this.sleepDeadline });
  }
  private load(position?: Range | null) {
    const contents = this.view.renderer.getContents();
    const primary = contents.find(item => item.index === this.view.renderer.primaryIndex) ?? (this.view.isFixedLayout ? undefined : contents[0]);
    this.doc = primary?.doc ?? null;
    this.section = primary?.index ?? this.view.renderer.primaryIndex;
    this.chunks = this.doc ? collectSpeechChunks(this.doc) : [];
    this.cursor = chunkAtPosition(this.chunks, position?.startContainer.ownerDocument === this.doc ? position : null);
  }
  private scheduleSleep(minutes: number) {
    clearTimeout(this.sleepTimer);
    this.sleepDeadline = minutes > 0 ? Date.now() + minutes * 60_000 : undefined;
    if (this.sleepDeadline) this.sleepTimer = setTimeout(() => this.stop(), minutes * 60_000);
  }
  setSleepTimer(minutes: number) {
    if (owner !== this) return;
    this.scheduleSleep(minutes);
    this.native?.setSleepDeadline(this.sleepDeadline);
    this.emit(this.status);
  }
  start(position?: Range | null, sleepMinutes = 0) {
    owner?.stop();
    // The shared owner tracks playback across split reader panes.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    owner = this;
    this.generation++;
    this.scheduleSleep(sleepMinutes);
    const { renderer } = this.view;
    if (renderer.whenPageReady) {
      const generation = this.generation, index = renderer.primaryIndex;
      this.emit('loading');
      void renderer.whenPageReady(index).then(() => {
        if (generation !== this.generation) return;
        if (index !== renderer.primaryIndex) { this.stop(); return; }
        this.startPage(position);
      }).catch(error => {
        if (generation === this.generation) { this.stop(); this.emit('idle', String(error)); }
      });
    } else this.startPage(position);
  }
  private startPage(position?: Range | null) {
    this.load(position);
    if (!this.chunks.length) { this.stop(); this.emit('idle', 'No readable text on this page. Scanned pages need selectable text.'); return; }
    if (this.native) { this.emit('loading'); void this.startNative(this.generation); return; }
    this.emit('playing');
    void this.speak(this.generation);
  }
  pause() {
    if (this.status !== 'playing') return;
    if (this.native) { this.native.pause(); return; }
    this.kokoro.pause();
    this.emit('paused');
  }
  resume() {
    if (this.status !== 'paused') return;
    if (this.native) {
      const generation = this.generation;
      void this.native.resume().catch(error => { if (generation === this.generation) { this.stop(); this.emit('idle', String(error)); } });
      return;
    }
    {
      const generation = this.generation;
      this.emit('loading');
      void this.kokoro.resume().then(() => {
        if (generation === this.generation) this.emit('playing');
      }).catch(error => {
        if (generation !== this.generation) return;
        this.stop(); this.emit('idle', error instanceof Error ? error.message : 'Could not resume speech.');
      });
    }
  }
  stop() {
    this.generation++;
    this.nextSectionPreview = undefined;
    if (owner === this) owner = null;
    this.scheduleSleep(0);
    this.native?.stop();
    this.nativeNavigationTarget = null; this.nativeHighlightKey = '';
    this.kokoro.stop();
    this.clearHighlight();
    this.emit('idle');
  }
  skip(direction: number) {
    if (owner !== this || this.status === 'loading') return;
    if (this.native) { this.native.skip(direction); return; }
    this.generation++;
    this.kokoro.stop();
    this.cursor = Math.max(0, this.cursor + direction);
    this.emit('playing');
    void this.speak(this.generation);
  }
  private async startNative(generation: number) {
    try {
      const settings = this.options();
      const playlist: Array<{ text: string; section: number; chunk: number }> = [];
      const append = (chunks: ReadAloudChunk[], section: number, start = 0) => {
        chunks.forEach((chunk, index) => {
          if (index < start) return;
          const text = speechText(chunk.text, settings.voice);
          if (/[\p{L}\p{N}]/u.test(text)) playlist.push({ text, section, chunk: index });
        });
      };
      let sent = 0;
      this.nativePlaylist = playlist;
      const send = async (morePages: boolean) => {
        const passages = playlist.slice(sent).map(entry => entry.text);
        if (!passages.length && morePages) return;
        if (sent) await this.native!.append(passages, morePages);
        else {
          if (!passages.length) throw new Error('No readable text on this page.');
          await this.native!.start(passages, settings.voice, settings.rate,
            snapshot => { if (generation === this.generation) this.nativeProgress(snapshot); },
            this.sleepDeadline, morePages);
        }
        sent = playlist.length;
      };
      const firstSection = this.section;
      append(this.chunks, firstSection, this.cursor);
      // A PDF section is one page. Send it before extracting the rest of a long book.
      const incremental = this.view.isFixedLayout;
      if (incremental && firstSection + 1 < this.view.book.sections.length) await send(true);
      for (let section = firstSection + 1; section < this.view.book.sections.length; section++) {
        if (generation !== this.generation) return;
        const item = this.view.book.sections[section]!;
        if (item.linear === 'no' || !item.createDocument) continue;
        const doc = await item.createDocument();
        if (generation !== this.generation) return;
        append(collectSpeechChunks(doc), section);
        if (incremental && section + 1 < this.view.book.sections.length) await send(true);
      }
      if (generation !== this.generation) return;
      await send(false);
    } catch (error) {
      if (generation !== this.generation) return;
      this.stop(); this.emit('idle', error instanceof Error ? error.message : String(error));
    }
  }
  private nativeProgress(snapshot: NarrationSnapshot) {
    if (snapshot.state === 'error') { this.stop(); this.emit('idle', snapshot.error || 'Narration stopped.'); return; }
    if (snapshot.state === 'idle') { this.stop(); return; }
    const entry = this.nativePlaylist[snapshot.index];
    if (entry) {
      if (entry.section !== this.section) {
        this.clearHighlight(); this.section = entry.section; this.nativeNavigationTarget = entry.section;
        this.view.renderer.goTo?.({ index: entry.section });
      }
      const primary = this.view.renderer.getContents().find(item => item.index === entry.section);
      if (primary?.doc && this.view.renderer.primaryIndex === entry.section) {
        if (this.nativeNavigationTarget === null && this.doc && primary.doc !== this.doc) { this.stop(); return; }
        this.nativeNavigationTarget = null;
        if (this.doc !== primary.doc || !this.chunks.length) {
          this.doc = primary.doc;
          this.chunks = collectSpeechChunks(primary.doc);
        }
        this.cursor = entry.chunk;
        const chunk = this.chunks[entry.chunk];
        const key = `${entry.section}:${entry.chunk}`;
        if (chunk && key !== this.nativeHighlightKey && snapshot.state === 'playing' && document.visibilityState !== 'hidden') { this.highlight(chunk); this.nativeHighlightKey = key; }
      } else if (this.nativeNavigationTarget === null && this.view.renderer.primaryIndex !== entry.section) { this.stop(); return; }
      this.cursor = entry.chunk;
    }
    this.emit(snapshot.state);
  }
  private highlight(chunk: ReadAloudChunk) {
    this.clearHighlight();
    const doc = chunk.range.startContainer.ownerDocument!;
    // A transient mark never becomes a saved annotation or changes book text.
    const parent = chunk.range.startContainer.parentElement;
    const element = parent?.closest('p,li,h1,h2,h3,h4,h5,h6,blockquote,div') ?? parent;
    if (element) {
      const style = doc.createElement('style');
      style.textContent = '[data-marginalia-speaking]{background:rgba(245,185,55,.25)!important;outline:2px solid rgba(245,185,55,.5)}';
      doc.head.append(style);
      element.setAttribute('data-marginalia-speaking', '');
      this.clearHighlight = () => { element.removeAttribute('data-marginalia-speaking'); style.remove(); };
    }
    this.view.renderer.scrollToAnchor?.(chunk.range, 'read-aloud', false);
  }
  private prefetchUpcoming(generation: number, settings: ReadAloudOptions) {
    const section = this.section, cursor = this.cursor;
    const upcoming = this.chunks.slice(cursor + 1, cursor + 3).map(chunk => chunk.text);
    const prepare = (texts: string[]) => {
      if (generation !== this.generation || section !== this.section || cursor !== this.cursor) return;
      const passages = texts.map(text => ({ text, voice: settings.voice, speed: settings.rate }));
      if (this.kokoro.prefetchMany) this.kokoro.prefetchMany(passages);
      else if (texts[0]) this.kokoro.prefetch?.(texts[0], settings.voice, settings.rate);
    };
    if (upcoming.length === 2) { prepare(upcoming); return; }
    const next = this.view.book.sections.findIndex((item, index) => index > section && item.linear !== 'no');
    const item = this.view.book.sections[next];
    if (!item?.createDocument) { prepare(upcoming); return; }
    if (this.nextSectionPreview?.section !== next) {
      prepare(upcoming);
      // Preview without navigating. A section that cannot be previewed still opens normally.
      const text = Promise.resolve().then(() => item.createDocument!())
        .then(doc => collectSpeechChunks(doc).slice(0, 2).map(chunk => chunk.text)).catch(() => []);
      this.nextSectionPreview = { section: next, text };
    }
    void this.nextSectionPreview.text.then(text => prepare([...upcoming, ...text].slice(0, 2)));
  }
  private async speak(generation: number): Promise<void> {
    if (generation !== this.generation) return;
    // Stop rather than returning to an old document if the user changed chapters.
    const current = this.view.renderer.getContents().find(item => item.index === this.section);
    if (this.view.renderer.primaryIndex !== this.section || !current || current.doc !== this.doc) { this.stop(); return; }
    const chunk = this.chunks[this.cursor];
    if (!chunk) {
      const next = this.view.book.sections.findIndex((section, index) => index > this.section && section.linear !== 'no');
      if (next < 0) { this.stop(); return; }
      this.clearHighlight();
      this.emit('loading');
      try {
        const { renderer } = this.view;
        if (this.view.isFixedLayout && renderer.goTo) {
          await renderer.goTo({ index: next });
          await renderer.whenPageReady?.(next);
        } else await renderer.nextSection?.();
        if (generation !== this.generation) return;
        const previous = this.section;
        this.load();
        if (this.section <= previous) throw new Error('Could not open the next chapter.');
        // Empty sections (for example an image-only divider) are skipped.
        this.emit('playing');
        return await this.speak(generation);
      } catch (error) {
        if (generation !== this.generation) return;
        this.stop(); this.emit('idle', error instanceof Error ? error.message : 'Could not read the next chapter.');
        return;
      }
    }
    try {
      const settings = this.options();
      const { rate } = settings;
      this.highlight(chunk);
        this.emit('loading');
        void this.kokoro.play(chunk.text, settings.voice, rate,
          () => {
            if (generation !== this.generation) return;
            this.emit('playing');
            this.prefetchUpcoming(generation, settings);
          },
          () => {
            if (generation !== this.generation) return;
            this.cursor++; void this.speak(generation);
          },
          error => {
            if (generation !== this.generation) return;
            this.stop(); this.emit('idle', error.message);
          });
        return;
    } catch (error) {
      this.stop(); this.emit('idle', error instanceof Error ? error.message : 'Could not start read aloud.');
    }
  }
}
