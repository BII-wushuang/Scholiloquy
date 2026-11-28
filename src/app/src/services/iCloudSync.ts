import { saveLibraryBooks } from './libraryService';
import { invoke } from '@tauri-apps/api/core';
import { BaseDirectory, exists, readTextFile, rename, writeTextFile } from '@tauri-apps/plugin-fs';
import type { AppService } from '@/types/system';
import type { Book, BookConfig, BookNote } from '@/types/book';
import { EXTS } from '@/libs/document';
import { getLocalBookFilename, getCoverFilename, getConfigFilename } from '@/utils/book';
import { md5 } from '@/utils/md5';
import { loadConversationIndex, loadMessages, saveConversationIndex, saveMessages, type ChatMessage, type ConversationMeta } from './pi/chatPersistence';
import { mergeDriveRecords, type Rows, type Versions, type DriveCheckpoint } from './iCloudMerge';

const fsOptions = { baseDir: BaseDirectory.AppData };
const checkpointFile = 'icloud-sync-v1.json';
const deviceKey = 'marginalia-drive-device-v1';
const hashPattern = /^[a-f0-9]{32}$/;
const chatIdPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const devicePattern = /^[0-9a-f-]{36}$/;
const bookFields = ['hash','format','title','sourceTitle','author','metaHash','group','groupId','groupName','tags','createdAt','updatedAt','progress','readingStatus','primaryLanguage','metadata'] as const;
const positionFields = ['location','progress','xpointer'] as const;
function pick<T extends object>(obj: T, fields: readonly (keyof T)[]) {
  return Object.fromEntries(fields.filter(k => obj[k] !== undefined).map(k => [k, obj[k]]));
}
function record(rows: Rows, key: string, value: unknown, time: number) {
  rows[key] = { value, time: Number.isFinite(time) ? time : 0 };
}
const readCloud = (name?: string) => invoke<string>('icloud_records', { name: name ?? null, content: null });
const asset = (books: string, hash: string, relative: string, upload: boolean) =>
  invoke('icloud_asset', { books, hash, filename: relative.slice(hash.length + 1), upload });

async function readConfig(app: AppService, book: Book): Promise<BookConfig> {
  const path = getConfigFilename(book);
  if (!(await app.exists(path, 'Books'))) return { updatedAt: 0 };
  return JSON.parse(await app.readFile(path, 'Books', 'text') as string);
}

async function collect(app: AppService, books: Book[], directory: string, prior: Versions) {
  const rows: Rows = {};
  for (const book of books) {
    if (!hashPattern.test(book.hash) || !Object.hasOwn(EXTS, book.format)) continue;
    const id = book.hash;
    const bookPath = getLocalBookFilename(book);
    const hasFile = await app.exists(bookPath, 'Books');
    if (!hasFile && !prior['book/' + id] && book.deletedAt) continue; // transient reader entry
    if (!hasFile && !book.deletedAt && !prior['book/' + id]) {
      // Linked files have to be imported into the library before they can travel.
      continue;
    }
    if (hasFile) {
      if (!prior['book/' + id]?.value) await asset(directory, id, bookPath, true);
      const cover = getCoverFilename(book);
      if (await app.exists(cover, 'Books')) {
        if (!prior['cover/' + id]?.value) await asset(directory, id, cover, true);
        record(rows, 'cover/' + id, true, book.createdAt);
      }
    }
    record(rows, 'book/' + id, pick(book, bookFields), book.updatedAt);
    if (book.deletedAt) record(rows, 'removed/' + id, book.deletedAt, book.deletedAt);
    const config = await readConfig(app, book);
    const position = pick(config, positionFields);
    if (Object.keys(position).length) record(rows, 'position/' + id, position, config.updatedAt);
    for (const note of config.booknotes ?? []) {
      record(rows, 'note/' + id + '/' + encodeURIComponent(note.id), note, Math.max(note.updatedAt, note.deletedAt || 0));
    }
    for (const chat of await loadConversationIndex(id)) {
      if (!chatIdPattern.test(chat.id)) continue;
      const prefix = id + '/' + chat.id;
      record(rows, 'chat/' + prefix, { createdAt: chat.createdAt }, chat.createdAt);
      const counts = new Map<string, number>();
      for (const msg of await loadMessages(id, chat.id)) {
        const digest = md5(JSON.stringify(msg));
        const n = counts.get(digest) ?? 0;
        counts.set(digest, n + 1);
        record(rows, 'message/' + prefix + '/' + digest + '-' + n, msg, msg.timestamp);
      }
    }
  }
  return rows;
}

function validateSnapshot(text: string, device: string): Versions {
  const data = JSON.parse(text);
  if (data.version !== 1 || !data.records || typeof data.records !== 'object' || Array.isArray(data.records)) throw new Error('Unsupported iCloud snapshot.');
  for (const [key, row] of Object.entries(data.records as Versions)) {
    const [type, hash, id, message, extra] = key.split('/');
    if (!hashPattern.test(hash ?? '') || extra !== undefined || !row || row.device !== device || !Number.isSafeInteger(row.time) ||
      !['book','removed','cover','position','note','chat','message'].includes(type ?? '') ||
      (['book','removed','cover','position'].includes(type!) && id !== undefined) ||
      (type === 'note' && (!id || message !== undefined)) ||
      ((type === 'chat' || type === 'message') && !chatIdPattern.test(id ?? '')) ||
      (type === 'chat' && message !== undefined) ||
      (type === 'message' && !/^[a-f0-9]{32}-\d+$/.test(message ?? ''))) throw new Error('Invalid iCloud record.');
    const v = row.value;
    if (v == null) continue;
    if (type === 'book') {
      const b = v as Book;
      if (b.hash !== hash || typeof b.title !== 'string' || typeof b.author !== 'string' || !Object.hasOwn(EXTS,b.format) ||
        (b.sourceTitle !== undefined && typeof b.sourceTitle !== 'string')) throw new Error('Invalid iCloud book.');
    } else if (type === 'message') {
      const m = v as ChatMessage;
      if (!['user','assistant'].includes(m.role) || typeof m.content !== 'string' || !Number.isFinite(m.timestamp)) throw new Error('Invalid iCloud chat message.');
    } else if (type === 'note' && (typeof (v as BookNote).id !== 'string' || encodeURIComponent((v as BookNote).id) !== id)) throw new Error('Invalid iCloud annotation.');
  }
  return data.records;
}

async function apply(app: AppService, directory: string, books: Book[], rows: Rows, versions: Versions) {
  const changed = Object.keys(versions).filter(k => {
    const [kind, hash, chat] = k.split('/');
    if (kind === 'message' && !versions['chat/' + hash + '/' + chat]?.value) return false;
    return JSON.stringify(rows[k]?.value ?? null) !== JSON.stringify(versions[k]!.value);
  });
  if (!changed.length) return false;
  const byHash = new Map(books.map(b => [b.hash,b]));
  const byBook = new Map<string, string[]>();
  for (const key of changed) {
    const hash = key.split('/')[1]!;
    if (!byBook.has(hash)) byBook.set(hash, []);
    byBook.get(hash)!.push(key);
  }
  for (const [hash, changes] of byBook) {
    const remote = versions['book/' + hash]?.value as Book | undefined;
    if (!remote) continue;
    const existing = byHash.get(hash);
    const book = { ...existing, ...pick(remote, bookFields) } as Book;
    book.deletedAt = (versions['removed/' + hash]?.value as number | null) || null;
    if (!book.deletedAt) {
      await asset(directory, hash, getLocalBookFilename(book), false);
      book.downloadedAt ||= Date.now();
      if (versions['cover/' + hash]?.value) await asset(directory, hash, getCoverFilename(book), false);
    }
    byHash.set(hash, book);
    const entries = Object.entries(versions).filter(([k, v]) => k.split('/')[1] === hash && v.value !== null);
    if (changes.some(k => k.startsWith('position/') || k.startsWith('note/'))) {
      const config = await readConfig(app, book);
      for (const key of positionFields) delete config[key];
      Object.assign(config, pick((versions['position/' + hash]?.value ?? {}) as BookConfig, positionFields));
      config.booknotes = entries.filter(([k]) => k.startsWith('note/')).map(([,v]) => v.value as BookNote);
      config.updatedAt = changes.reduce((time, k) => Math.max(time, versions[k]!.time), config.updatedAt || 0);
      await app.createDir(hash, 'Books');
      await app.writeFile(getConfigFilename(book), 'Books', JSON.stringify(config));
    }
    const chats = new Set(changes.filter(k => k.startsWith('chat/') || k.startsWith('message/')).map(k => k.split('/')[2]!));
    if (!chats.size) continue;
    let index = await loadConversationIndex(hash);
    for (const id of chats) {
      index = index.filter(c => c.id !== id);
      const meta = versions['chat/' + hash + '/' + id]?.value as Pick<ConversationMeta,'createdAt'> | null;
      const messages = meta ? entries.filter(([k]) => k.startsWith('message/' + hash + '/' + id + '/'))
        .map(([,v]) => v.value as ChatMessage).sort((a,b) => a.timestamp-b.timestamp) : [];
      if (messages.length) index.push({ id, createdAt: meta!.createdAt, name: messages[0]!.content.slice(0,50), lastMessageAt: messages.at(-1)!.timestamp, messageCount: messages.length });
      await saveMessages(hash, id, messages);
    }
    await saveConversationIndex(hash, index);
  }
  await saveLibraryBooks(app, [...byHash.values()]);
  return true;
}

export async function syncDrive(app: AppService, receive: boolean) {
  const directory = await app.resolveFilePath('', 'Books');
  const id = localStorage.getItem(deviceKey) || crypto.randomUUID();
  localStorage.setItem(deviceKey, id);
  const saved: DriveCheckpoint = await exists(checkpointFile, fsOptions)
    ? JSON.parse(await readTextFile(checkpointFile, fsOptions)) : { versions: {}, shadow: {} };
  const versions: Versions[] = [];
  let own = '';
  for (const name of JSON.parse(await readCloud()) as string[]) {
    const device = name.slice(7, -5);
    if (!devicePattern.test(device) || name !== 'device-' + device + '.json') continue;
    const contents = await readCloud(name);
    versions.push(validateSnapshot(contents, device));
    if (device === id) own = contents;
  }
  const books = await app.loadLibraryBooks();
  const local = await collect(app, books, directory, saved.versions);
  const merged = mergeDriveRecords(local, saved, versions, id, Date.now());
  const mine = Object.fromEntries(Object.entries(merged).filter(([,r]) => r.device === id));
  const contents = JSON.stringify({ version: 1, records: mine });
  if (contents !== own) await invoke('icloud_records', { name: 'device-' + id + '.json', content: contents });
  const changed = receive && await apply(app, directory, books, local, merged);
  const shadow = changed ? await collect(app, await app.loadLibraryBooks(), directory, merged) : local;
  const next = JSON.stringify({ versions: merged, shadow });
  await writeTextFile(checkpointFile + '.tmp', next, fsOptions);
  await rename(checkpointFile + '.tmp', checkpointFile, { oldPathBaseDir: BaseDirectory.AppData, newPathBaseDir: BaseDirectory.AppData });
  return changed;
}

export async function resetDriveCheckpoint() {
  const { remove } = await import('@tauri-apps/plugin-fs');
  if (await exists(checkpointFile, fsOptions)) await remove(checkpointFile, fsOptions);
}
