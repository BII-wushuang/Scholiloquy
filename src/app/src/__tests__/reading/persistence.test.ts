import { beforeEach, describe, expect, it, vi } from 'vitest';
const files = vi.hoisted(() => new Map<string, string>());
vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { AppData: 1 },
  exists: vi.fn(async (path: string) => files.has(path)),
  mkdir: vi.fn(async () => {}),
  readTextFile: vi.fn(async (path: string) => { if (!files.has(path)) throw new Error('Missing'); return files.get(path); }),
  writeTextFile: vi.fn(async (path: string, value: string) => { files.set(path, value); }),
  rename: vi.fn(async (from: string, to: string) => {
    files.set(to, files.get(from)!);
    files.delete(from);
  }),
  remove: vi.fn(async (path: string) => { files.delete(path); }),
}));
import { rename, remove } from '@tauri-apps/plugin-fs';
import { editConversation, loadMessages, saveMessages, loadConversationIndex, saveConversationIndex } from '../../services/pi/chatPersistence';

describe('existing conversation files', () => {
  beforeEach(() => files.clear());
  it('loads old JSONL files without rewriting them', async () => {
    const legacy = '{"role":"user","content":"Earlier question","timestamp":1}\n{"role":"assistant","content":"Earlier answer","timestamp":2}';
    files.set('chats/book/old.jsonl', legacy);
    const loaded = await loadMessages('book', 'old');
    expect(loaded.map((message) => message.content)).toEqual(['Earlier question', 'Earlier answer']);
    expect(files.get('chats/book/old.jsonl')).toBe(legacy);
    await saveMessages('book', 'old', [...loaded, { role: 'user', content: 'Continue', timestamp: 3 }]);
    expect(files.get('chats/book/old.jsonl')).toBe(legacy + '\n{"role":"user","content":"Continue","timestamp":3}');
  });
  it('keeps per-book conversations isolated and retains old indexes', async () => {
    const index = [{ id: 'old', name: 'Discussion', createdAt: 1, lastMessageAt: 2, messageCount: 2 }];
    await saveConversationIndex('book-a', index);
    expect(await loadConversationIndex('book-a')).toEqual(index);
    expect(await loadConversationIndex('book-b')).toEqual([]);
  });
});


describe('targeted chat deletion', () => {
  const question = { role: 'user', content: 'Question', timestamp: 1 } as const;
  const answer = { role: 'assistant', content: 'Answer', timestamp: 2 } as const;
  const append = (id: string, message = question as typeof question | typeof answer) =>
    editConversation('book', id, { type: 'append', message, newChat: message === question });
  beforeEach(() => files.clear());

  it('removes just one of two identical replies, persists it, and updates the chat list', async () => {
    await append('one');
    await Promise.all([append('one', answer), append('one', answer)]);
    const expected = await loadMessages('book', 'one');
    await editConversation('book', 'one', { type: 'delete-message', index: 1, expected });
    expect(await loadMessages('book', 'one')).toEqual([question, answer]);
    expect(await loadConversationIndex('book')).toMatchObject([{ id: 'one', messageCount: 2 }]);
    await expect(editConversation('book', 'one', { type: 'delete-message', index: 1, expected })).rejects.toThrow('changed');
  });

  it('removes the selected chat or its last message and keeps other chats', async () => {
    await Promise.all(['one', 'two', 'three'].map(id => append(id)));
    await editConversation('book', 'two', { type: 'delete-chat' });
    await editConversation('book', 'one', { type: 'delete-message', index: 0, expected: [question] });
    expect(await loadConversationIndex('book')).toMatchObject([{ id: 'three' }]);
    expect(await loadMessages('book', 'three')).toEqual([question]);
    expect(files.has('chats/book/two.jsonl')).toBe(false);
    expect(files.has('chats/book/one.jsonl')).toBe(false);
    await expect(append('two', answer)).rejects.toThrow('deleted');
  });

  it('keeps the original history on delete or index errors', async () => {
    await append('one');
    vi.mocked(remove).mockRejectedValueOnce(new Error('Permission denied'));
    await expect(editConversation('book', 'one', { type: 'delete-chat' })).rejects.toThrow();
    vi.mocked(rename).mockRejectedValueOnce(new Error('Cannot update index'));
    await expect(editConversation('book', 'one', { type: 'delete-chat' })).rejects.toThrow();
    expect(await loadMessages('book', 'one')).toEqual([question]);
    expect(await loadConversationIndex('book')).toMatchObject([{ id: 'one' }]);
  });
});
