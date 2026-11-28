'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FiVolume2, FiPlay, FiPause, FiSquare, FiSkipBack, FiSkipForward, FiX } from 'react-icons/fi';
import { invoke } from '@tauri-apps/api/core';
import { useReaderStore } from '@/store/readerStore';
import { ReadAloudPlayer, PlaybackUpdate, ReadAloudOptions } from '@/services/readAloud/player';
import { getKokoroVoices, isOnDeviceKokoro, KokoroVoice } from '@/services/readAloud/kokoro';
import { SpeechLanguage } from '@/services/readAloud/text';
import Button from '@/components/Button';

const STORAGE_KEY = 'marginalia-read-aloud';
const ReadAloud: React.FC<{ bookKey: string; onOpenChange: (open: boolean) => void }> = ({ bookKey, onOpenChange }) => {
  const view = useReaderStore(state => state.viewStates[bookKey]?.view);
  const [open, setOpen] = useState(false);
  const [language, setLanguage] = useState<SpeechLanguage>('en');
  const [voiceId, setVoiceId] = useState('');
  const [rate, setRate] = useState(1);
  const [timerChoice, setTimerChoice] = useState('0');
  const [customMinutes, setCustomMinutes] = useState('');
  const minutes = Number(timerChoice === 'custom' ? customMinutes : timerChoice);
  const validTimer = timerChoice === '0' || (Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440);
  const [voices, setVoices] = useState<KokoroVoice[]>([]);
  const [connection, setConnection] = useState('');
  const [starting, setStarting] = useState(false);
  const [playback, setPlayback] = useState<PlaybackUpdate>({ status: 'idle', text: '' });
  const player = useRef<ReadAloudPlayer | null>(null);
  const connectionRequest = useRef<AbortController | null>(null);
  const onDevice = isOnDeviceKokoro();
  const available = voices.filter(voice => language === 'en' ? voice.language.startsWith('en-') : voice.language === 'zh-CN');
  const selected = available.find(voice => voice.id === voiceId)
    ?? available.find(voice => voice.id === (language === 'en' ? 'af_heart' : 'zf_xiaoxiao')) ?? available[0];
  const options = useRef<ReadAloudOptions | null>(null);
  options.current = selected ? { voice: selected.id, rate } : null;
  const settingsReady = useRef(false);
  const close = () => { player.current?.stop(); setOpen(false); onOpenChange(false); };

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
      if (saved) {
        setLanguage(saved.language === 'zh-CN' ? 'zh-CN' : 'en');
        setVoiceId(typeof saved.kokoroVoiceId === 'string' ? saved.kokoroVoiceId : '');
        setRate([0.75, 1, 1.25, 1.5, 2].includes(saved.rate) ? saved.rate : 1);
      } else if (/^(zh|cmn)/i.test(view?.language.canonical ?? '')) setLanguage('zh-CN');
    } catch { /* Invalid preferences must not prevent playback. */ }
    settingsReady.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!settingsReady.current) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ language, kokoroVoiceId: voiceId, rate })); } catch { /* Storage may be unavailable. */ }
  }, [language, voiceId, rate]);
  useEffect(() => {
    if (!view) return;
    const instance = new ReadAloudPlayer(view, setPlayback, () => {
      if (!options.current) throw new Error('Choose an available voice first.');
      return options.current;
    });
    player.current = instance;
    return () => { instance.stop(); player.current = null; };
  }, [view]);
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      player.current?.stop(); setOpen(false); onOpenChange(false);
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [open, onOpenChange]);
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    connectionRequest.current = request;
    setStarting(true);
    setConnection(onDevice ? 'Loading Kokoro model…' : 'Checking local Kokoro…');
    void getKokoroVoices(request.signal).then(loaded => {
      if (request.signal.aborted) return;
      setVoices(loaded); setConnection(onDevice ? 'Ready · Runs on this device' : 'Connected · Runs on this Mac');
    }).catch(error => {
      if (request.signal.aborted) return;
      setVoices([]); setConnection(onDevice ? String(error) : '');
    }).finally(() => { if (!request.signal.aborted) setStarting(false); });
    return () => { request.abort(); connectionRequest.current?.abort(); };
  }, [open, onDevice]);
  useEffect(() => {
    if (playback.error) {
      setVoices([]); setConnection(onDevice ? 'Kokoro needs to reload. Press Retry.' : 'Kokoro needs to reconnect. Press Start Kokoro.');
    }
  }, [onDevice, playback.error]);
  const startKokoro = async () => {
    connectionRequest.current?.abort();
    const request = new AbortController();
    connectionRequest.current = request;
    setStarting(true); setConnection(onDevice ? 'Loading Kokoro model…' : 'Starting Kokoro…');
    try {
      if (!onDevice) await invoke('start_kokoro');
      const deadline = Date.now() + 35000;
      do {
        if (request.signal.aborted) return;
        try {
          const loaded = await getKokoroVoices(request.signal);
          if (request.signal.aborted) return;
          setVoices(loaded); setConnection(onDevice ? 'Ready · Runs on this device' : 'Connected · Runs on this Mac');
          return;
        } catch (error) {
          if (request.signal.aborted) return;
          if (onDevice) throw error;
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      } while (Date.now() < deadline);
      throw new Error('Kokoro could not start. Check that the voice pack is installed and try again.');
    } catch (error) {
      if (!request.signal.aborted) { setVoices([]); setConnection(error instanceof Error ? error.message : String(error)); }
    } finally { if (!request.signal.aborted) setStarting(false); }
  };
  const play = () => {
    if (!selected) return;
    if (playback.status === 'playing') { player.current?.pause(); return; }
    if (playback.status === 'paused') { player.current?.resume(); return; }
    const progress = useReaderStore.getState().getProgress(bookKey);
    const contents = view?.renderer.getContents() ?? [];
    const doc = contents.find(item => item.index === view?.renderer.primaryIndex)?.doc ?? contents[0]?.doc;
    const selection = doc?.getSelection();
    player.current?.start(selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : progress?.range, minutes);
  };
  const busy = playback.status !== 'idle';
  return <>
    <Button label='Read aloud' icon={<FiVolume2 size={18} className={open ? 'text-primary' : ''} />}
      onClick={() => { if (open) close(); else { setOpen(true); onOpenChange(true); } }} />
    {open && createPortal(
      <section aria-label='Read aloud controls' className='fixed bottom-5 right-5 z-50 max-h-[85dvh] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-base-300 bg-base-100 p-4 text-base-content shadow-xl'>
        <div className='mb-2 flex items-center justify-between'>
          <h2 className='font-semibold'>Kokoro read aloud</h2>
          <button type='button' className='btn btn-ghost btn-sm btn-square min-h-11 min-w-11' title='Close read aloud' aria-label='Close read aloud' onClick={close}><FiX /></button>
        </div>
        <div className='mb-3 space-y-2'>
          {connection && <p role='status' aria-live='polite' className={starting ? 'rounded-lg bg-base-200 p-3 text-sm' : 'text-xs opacity-70'}>{starting && <span className='loading loading-spinner loading-xs mr-2' aria-hidden='true' />}{connection}</p>}
          {!voices.length && <button type='button' className='btn btn-outline btn-sm min-h-11' disabled={starting} onClick={() => void startKokoro()}>{starting ? 'Preparing…' : onDevice ? 'Retry' : 'Start Kokoro'}</button>}
        </div>
        <label className='mb-2 block text-xs'>Language
          <select aria-label='Read aloud language' className='select select-bordered mt-1 w-full' value={language} disabled={busy}
            onChange={event => setLanguage(event.target.value as SpeechLanguage)}>
            <option value='en'>English</option><option value='zh-CN'>普通话（中国大陆）</option>
          </select>
        </label>
        <label className='mb-2 block text-xs'>Voice
          <select aria-label='Read aloud voice' className='select select-bordered mt-1 w-full' value={selected?.id ?? ''} disabled={busy || !available.length}
            onChange={event => setVoiceId(event.target.value)}>
            {!available.length && <option value=''>No available voice</option>}
            {available.map(voice => <option key={voice.id} value={voice.id}>{voice.name} ({voice.language}, {voice.gender})</option>)}
          </select>
        </label>
        <label className='flex items-center justify-between text-xs'>Speed
          <select aria-label='Read aloud speed' className='select select-bordered' value={rate} disabled={busy} onChange={event => setRate(Number(event.target.value))}>
            {[0.75, 1, 1.25, 1.5, 2].map(speed => <option key={speed} value={speed}>{speed}×</option>)}
          </select>
        </label>
        <div className='mt-2 space-y-2'>
          <label className='flex items-center justify-between text-xs'>Sleep timer
            <select aria-label='Sleep timer' className='select select-bordered' value={timerChoice} onChange={event => {
              const choice = event.target.value;
              setTimerChoice(choice);
              if (busy && choice !== 'custom') player.current?.setSleepTimer(Number(choice));
            }}>
              <option value='0'>Off</option>
              {[15, 30, 45, 60].map(value => <option key={value} value={value}>{value} minutes</option>)}
              <option value='custom'>Custom…</option>
            </select>
          </label>
          {timerChoice === 'custom' && <div className='flex items-end gap-2'>
            <label className='flex-1 text-xs'>Minutes (1–1,440)
              <input type='number' inputMode='numeric' min={1} max={1440} step={1} className='input input-bordered mt-1 w-full'
                value={customMinutes} onChange={event => setCustomMinutes(event.target.value)} />
            </label>
            {busy && <button type='button' className='btn btn-outline' disabled={!validTimer}
              onClick={() => player.current?.setSleepTimer(minutes)}>Set timer</button>}
          </div>}
          {busy && playback.sleepDeadline && <p className='text-xs' role='status'>
            Stops at {new Date(playback.sleepDeadline).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
          </p>}
        </div>
        <div className='my-3 flex items-center justify-center gap-2'>
          <button type='button' className='btn btn-ghost btn-square' title='Previous passage' aria-label='Previous passage' disabled={!busy || playback.status === 'loading'} onClick={() => player.current?.skip(-1)}><FiSkipBack /></button>
          <button type='button' className='btn btn-primary btn-square' title={playback.status === 'playing' ? 'Pause read aloud' : 'Play read aloud'} aria-label={playback.status === 'playing' ? 'Pause read aloud' : 'Play read aloud'} disabled={!selected || !view || (!busy && !validTimer) || playback.status === 'loading'} onClick={play}>{playback.status === 'playing' ? <FiPause /> : <FiPlay />}</button>
          <button type='button' className='btn btn-ghost btn-square' title='Stop read aloud' aria-label='Stop read aloud' disabled={!busy} onClick={() => player.current?.stop()}><FiSquare /></button>
          <button type='button' className='btn btn-ghost btn-square' title='Next passage' aria-label='Next passage' disabled={!busy || playback.status === 'loading'} onClick={() => player.current?.skip(1)}><FiSkipForward /></button>
        </div>
        <p role='status' className='text-xs opacity-70'>{playback.status === 'idle' ? 'Starts at your reading position or selected passage.' : playback.status === 'loading' ? 'Preparing narration…' : playback.status === 'paused' ? 'Paused' : 'Reading aloud'}</p>
        {busy && <p className='mt-2 max-h-24 overflow-y-auto text-sm' aria-label='Current spoken passage'>{playback.text}</p>}
        {playback.error && <p role='alert' className='mt-2 text-sm text-error'>{playback.error}</p>}
      </section>, document.body)}
  </>;
};
export default ReadAloud;
