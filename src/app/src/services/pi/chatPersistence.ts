/**
 * Persist chat conversations as JSONL files via Tauri fs.
 * Storage: $APPDATA/marginalia/chats/{bookHash}/{conversationId}.jsonl
 */
import { libraryWrite } from '../libraryWriteLock';
import {
  exists,
  mkdir,
  readTextFile,
  writeTextFile,
  remove,
  rename,
  BaseDirectory,
} from '@tauri-apps/plugin-fs';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  /** For user messages with a book selection — displayed as a compact quote */
  selection?: {
    text: string;
    chapter: string;
  };
}

interface ConversationMeta {
  id: string;
  name: string;
  customName?: boolean;
  createdAt: number;
  lastMessageAt: number;
  messageCount: number;
}

const CHATS_DIR = 'chats';

async function ensureDir(path: string): Promise<void> {
  try {
    const dirExists = await exists(path, { baseDir: BaseDirectory.AppData });
    if (!dirExists) {
      await mkdir(path, { baseDir: BaseDirectory.AppData, recursive: true });
    }
  } catch {
    await mkdir(path, { baseDir: BaseDirectory.AppData, recursive: true });
  }
}

function bookDir(bookHash: string): string {
  return `${CHATS_DIR}/${bookHash}`;
}

function conversationFile(bookHash: string, conversationId: string): string {
  return `${bookDir(bookHash)}/${conversationId}.jsonl`;
}

function indexFile(bookHash: string): string {
  return `${bookDir(bookHash)}/conversations.json`;
}

const fsOptions = { baseDir: BaseDirectory.AppData };

async function writeChatFile(path: string, content: string) {
  const temporary = path + '.tmp';
  await writeTextFile(temporary, content, fsOptions);
  await rename(temporary, path, { oldPathBaseDir: BaseDirectory.AppData, newPathBaseDir: BaseDirectory.AppData });
}

export async function saveMessages(bookHash: string, id: string, messages: ChatMessage[]) {
  await ensureDir(bookDir(bookHash));
  await writeChatFile(conversationFile(bookHash, id), messages.map((m) => JSON.stringify(m)).join('\n'));
}

export async function loadMessages(bookHash: string, id: string): Promise<ChatMessage[]> {
  const path = conversationFile(bookHash, id);
  if (!(await exists(path, fsOptions))) return [];
  const content = await readTextFile(path, fsOptions);
  return content.split('\n').filter(Boolean).map((line) => JSON.parse(line) as ChatMessage);
}

export async function saveConversationIndex(bookHash: string, index: ConversationMeta[]) {
  await ensureDir(bookDir(bookHash));
  await writeChatFile(indexFile(bookHash), JSON.stringify(index, null, 2));
}

export async function loadConversationIndex(bookHash: string): Promise<ConversationMeta[]> {
  const path = indexFile(bookHash);
  if (!(await exists(path, fsOptions))) return [];
  return JSON.parse(await readTextFile(path, fsOptions)) as ConversationMeta[];
}

type ChatEdit =
  | { type: 'append'; message: ChatMessage; newChat: boolean }
  | { type: 'delete-message'; index: number; expected: ChatMessage[] }
  | { type: 'delete-chat' }
  | { type: 'rename'; name: string };

let pending: Promise<void> = Promise.resolve();

export function editConversation(bookHash: string, id: string, edit: ChatEdit) {
  const apply = async () => {
    const index = await loadConversationIndex(bookHash);
    const previous = await loadMessages(bookHash, id);
    const meta = index.find((chat) => chat.id === id);
    if (edit.type === 'rename') {
      if (!meta) throw new Error('This conversation was deleted.');
      const name = edit.name.trim().slice(0, 120);
      if (!name) throw new Error('Enter a session title.');
      const conversations = index.map(chat => chat.id === id ? { ...chat, name, customName: true } : chat);
      await saveConversationIndex(bookHash, conversations);
      return { messages: previous, conversations };
    }
    let messages: ChatMessage[] = [];
    if (edit.type === 'append') {
      if (!meta && !previous.length && !edit.newChat) throw new Error('This conversation was deleted.');
      messages = [...previous, edit.message];
    } else if (edit.type === 'delete-message') {
      if (!previous[edit.index] || JSON.stringify(previous) !== JSON.stringify(edit.expected)) {
        throw new Error('This chat changed. Reopen it before deleting a message.');
      }
      messages = previous.filter((_, i) => i !== edit.index);
    }

    const updated = index.filter((chat) => chat.id !== id);
    const first = messages[0];
    const path = conversationFile(bookHash, id);
    if (first) {
      updated.push({
        id, name: meta?.customName ? meta.name : first.content.substring(0, 50) || 'New conversation',
        ...(meta?.customName ? { customName: true } : {}),
        createdAt: meta?.createdAt ?? first.timestamp,
        lastMessageAt: messages[messages.length - 1]!.timestamp, messageCount: messages.length,
      });
      await saveMessages(bookHash, id, messages);
    } else if (await exists(path, fsOptions)) {
      await remove(path, fsOptions);
    }
    try {
      await saveConversationIndex(bookHash, updated);
    } catch (error) {
      if (previous.length) await saveMessages(bookHash, id, previous);
      else if (await exists(path, fsOptions)) await remove(path, fsOptions);
      throw error;
    }
    return { messages, conversations: updated };
  };
  // Coordinate edits to the same book across reader windows and preserve submission order locally.
  const operation = pending.then(() => libraryWrite(async () => navigator.locks
    ? await navigator.locks.request('marginalia-chat-' + bookHash, apply)
    : await apply()));
  pending = operation.then(() => {}, () => {});
  return operation;
}

export type { ChatMessage, ConversationMeta };
