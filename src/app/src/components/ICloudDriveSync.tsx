'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { getAllWindows } from '@tauri-apps/api/window';
import { useEnv } from '@/context/EnvContext';
import { useLibraryStore } from '@/store/libraryStore';
import Dialog from './Dialog';

const lastSyncKey = 'marginalia-last-drive-sync';
const actionLock = 'marginalia-library-files';

export default function ICloudDriveSync() {
  const { appService } = useEnv();
  const route = usePathname();
  const apple = appService?.isMacOSApp || appService?.isIOSApp;
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState('');
  const [last, setLast] = useState('');
  const active = useRef(false);
  const run = useCallback(async (manual = false) => {
    if (!appService || !apple || active.current || (!manual && (document.hidden || !document.hasFocus()))) return;
    active.current = true;
    setWorking(true);
    try {
      await navigator.locks.request(actionLock, async () => {
        const connected = await invoke<boolean>('icloud_enabled');
        setEnabled(connected);
        if (!connected) return;
        const readerOpen = route?.startsWith('/reader') || (appService.isMacOSApp &&
          (await getAllWindows()).some(w => w.label.startsWith('reader-')));
        const { syncDrive } = await import('@/services/iCloudSync');
        const changed = await syncDrive(appService, !readerOpen);
        if (changed) useLibraryStore.getState().setLibrary(await appService.loadLibraryBooks());
        const date = new Date().toISOString();
        localStorage.setItem(lastSyncKey, date);
        setLast(date);
        setStatus(readerOpen ? 'Reading changes saved to the sync folder. Return to the library to receive changes.' : '');
      });
    } catch (e) { setStatus(String(e instanceof Error ? e.message : e)); }
    finally { active.current = false; setWorking(false); }
  }, [appService, apple, route]);
  useEffect(() => {
    if (!apple) return;
    setLast(localStorage.getItem(lastSyncKey) || '');
    const tick = () => { void run(); };
    const show = () => { setOpen(true); void invoke<boolean>('icloud_enabled').then(setEnabled); };
    window.addEventListener('marginalia-drive-settings', show);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    const timer = window.setInterval(tick, 60_000);
    tick();
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', tick);
      window.removeEventListener('marginalia-drive-settings', show);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [apple, run]);

  const connect = async () => {
    if (active.current) return;
    active.current = true;
    setWorking(true);
    let picked = false;
    try {
      await navigator.locks.request(actionLock, async () => {
        picked = await invoke<boolean>('icloud_choose');
        if (picked) {
          const { resetDriveCheckpoint } = await import('@/services/iCloudSync');
          await resetDriveCheckpoint();
          setEnabled(true);
          setStatus('');
        }
      });
    } catch (e) { setStatus(String(e)); }
    finally { active.current = false; setWorking(false); }
    if (picked) await run(true);
  };
  const disconnect = async () => {
    try {
      await navigator.locks.request(actionLock, () => invoke('icloud_disable'));
      setEnabled(false);
      setStatus('');
    } catch (e) { setStatus(String(e)); }
  };
  if (!apple || !open) return null;
  return <Dialog title='iCloud Drive sync' isOpen onClose={() => setOpen(false)} snapHeight={0.52}>
    <div className='space-y-4 px-6 pb-6 text-sm'>
      <p>Choose the same folder in iCloud Drive on each device to sync your imported books, reading positions, notes, highlights, bookmarks, and chats.</p>
      {enabled && <p>Changes are exchanged while Scholiloquy is open. Return to the library and close any reader windows to receive updates.</p>}
      <p role='status' aria-live='polite'>{working ? 'Working…' : status || (enabled ? last ? 'Last checked ' + new Date(last).toLocaleString() : 'Ready to sync' : 'Sync is off on this device.')}</p>
      <div className='flex flex-wrap gap-2'>
        {enabled && <button className='btn btn-primary btn-sm' disabled={working} onClick={() => void run(true)}>Sync now</button>}
        <button className='btn btn-sm' disabled={working} onClick={() => void connect()}>{enabled ? 'Choose another folder' : 'Choose iCloud Drive folder'}</button>
        {enabled && <button className='btn btn-ghost btn-sm' disabled={working} onClick={() => void disconnect()}>Turn off on this device</button>}
      </div>
    </div>
  </Dialog>;
}
