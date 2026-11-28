import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import ChatPanel from '../../app/reader/components/chat/ChatPanel';
import { useChatStore } from '../../store/chatStore';
import { useSidebarStore } from '../../store/sidebarStore';
import { editConversation } from '../../services/pi/chatPersistence';

vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});
const saveFile = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('../../context/EnvContext', () => ({ useEnv: () => ({ appService: { saveFile } }) }));
const files = vi.hoisted(() => new Map<string, string>());
vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { AppData: 1 },
  exists: async (path: string) => files.has(path),
  readTextFile: async (path: string) => files.get(path),
  mkdir: async () => {},
  writeTextFile: async (path: string, text: string) => files.set(path, text),
  rename: async (from: string, to: string) => { files.set(to, files.get(from)!); files.delete(from); },
  remove: async (path: string) => files.delete(path),
}));
vi.mock('../../store/apiKeyStore', () => ({
  useApiKeyStore: () => ({ loadExternalTokens: loadTokens, getKey: () => '' }),
}));
const loadTokens = vi.fn();
vi.mock('../../app/reader/components/chat/ModelSelector', () => ({ default: () => null }));
vi.mock('../../app/reader/components/chat/InspectOverlay', () => ({ default: () => null }));
vi.mock('../../services/pi/agent', () => ({ chatMessagesToAgentMessages: () => [] }));

it('deletes only a confirmed reply or the chosen chat and remembers both after reopening', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.scrollIntoView = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  let root = createRoot(host);
  const open = () => act(async () => { root.render(<ChatPanel />); });
  const click = (element: Element | null) => act(async () => {
    expect(element).toBeTruthy();
    (element as HTMLElement).click();
  });
  const rightClick = (element: Element) => act(async () => {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
  });
  const confirm = () => click(host.querySelector('[role="group"][aria-label^="Delete"] .btn-error'));
  const switcher = () => host.querySelector<HTMLSelectElement>('[aria-label="Saved chats for this book"]')!;
  try {
    useChatStore.setState({ isOpen: true, bookTitle: 'Test Book' });
    useSidebarStore.setState({ sideBarBookKey: 'test-reader' });
    for (const [id, content, time] of [['one', 'Keep this chat', 1], ['two', 'My question', 2]] as const) {
      await editConversation('test', id, { type: 'append', newChat: true,
        message: { role: 'user', content, timestamp: time } });
    }
    await editConversation('test', 'two', { type: 'append', newChat: false,
      message: { role: 'assistant', content: 'The reply', timestamp: 3 } });
    await open();
    expect(switcher().value).toBe('two');
    await click(host.querySelector('button[aria-label="Rename session"]'));
    const title = host.querySelector<HTMLInputElement>('[aria-label="Session title"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'My renamed session');
      title.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(host.querySelector('button[type="submit"]'));
    expect(switcher().selectedOptions[0]?.textContent).toBe('My renamed session');

    await click(host.querySelector('button[aria-label="Export notes and chat as Markdown"]'));
    expect(saveFile).toHaveBeenCalledWith('Test Book_My renamed session.md', expect.stringContaining('### You\n\nMy question\n\n### Scholi\n\nThe reply'), { mimeType: 'text/markdown' });
    expect(saveFile.mock.calls[0]![1]).not.toContain('Keep this chat');
    expect(host.querySelector('button[aria-label="Delete reply"] svg')).toBeTruthy();
    expect(host.querySelector('button[aria-label="Erase entire conversation"] svg')).toBeTruthy();
    await rightClick(host.querySelector('.chat-end .chat-bubble')!);
    expect(host.querySelector('[role="menuitem"]')?.textContent).toBe('Delete message');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(host.querySelector('[role="group"][aria-label^="Delete"]')).toBeNull();
    const text = host.querySelector('.chat-start .chat-markdown')!;
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    expect(window.getSelection()?.toString().trim()).toBe('The reply');
    await rightClick(text);
    expect(Array.from(host.querySelectorAll('[role="menuitem"]'), item => item.textContent)).toEqual(['Copy', 'Delete reply']);
    await act(async () => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    window.getSelection()!.removeAllRanges();
    expect(host.querySelector('[role="menu"]')).toBeNull();
    await click(host.querySelector('button[aria-label="Delete reply"]'));
    await click(host.querySelector('[role="group"][aria-label^="Delete"] .btn-ghost'));
    expect(host.querySelectorAll('.chat-bubble')).toHaveLength(2);
    await click(host.querySelector('button[aria-label="Delete reply"]'));
    await confirm();
    expect(host.querySelector('.chat-bubble')?.textContent?.trim()).toBe('My question');
    expect(host.querySelectorAll('.chat-bubble')).toHaveLength(1);
    await act(async () => root.unmount());
    root = createRoot(host);
    await open();
    expect(host.querySelector('[title="Delete reply"]')).toBeNull();
    expect(switcher().selectedOptions[0]?.textContent).toBe('My renamed session');
    await click(host.querySelector('button[aria-label="Erase entire conversation"]'));
    await confirm();
    expect(Array.from(switcher().options, o => o.text)).toEqual(['New conversation', 'Keep this chat']);
    await act(async () => {
      switcher().value = 'one';
      switcher().dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.querySelector('.chat-bubble')?.textContent?.trim()).toBe('Keep this chat');
    await act(async () => root.unmount());
    root = createRoot(host);
    await open();
    expect(Array.from(switcher().options, o => o.value)).toEqual(['one']);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

 it('keeps a custom session title through appends and deleting the first message', async () => {
  await editConversation('rename-test', 'session', { type: 'append', newChat: true,
    message: { role: 'user', content: 'Original first message', timestamp: 1 } });
  await editConversation('rename-test', 'session', { type: 'rename', name: '  Reading notes  ' });
  const appended = await editConversation('rename-test', 'session', { type: 'append', newChat: false,
    message: { role: 'assistant', content: 'A reply', timestamp: 2 } });
  const deleted = await editConversation('rename-test', 'session', { type: 'delete-message', index: 0, expected: appended.messages });
  expect(deleted.conversations[0]?.name).toBe('Reading notes');
  expect(deleted.messages.map(message => message.content)).toEqual(['A reply']);
  await expect(editConversation('rename-test', 'session', { type: 'rename', name: '  ' })).rejects.toThrow('Enter a session title');
});
