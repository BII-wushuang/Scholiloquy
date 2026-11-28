import { Channel, invoke } from '@tauri-apps/api/core';
import { buildUserMessageWithContext } from './agent';
import type { ChatMessage } from './chatPersistence';

export async function askClaudeCode(options: {
  modelId: string;
  context: string;
  history: ChatMessage[];
  question: string;
  webSearch: boolean;
  signal: AbortSignal;
  onText: (text: string) => void;
}): Promise<string> {
  const id = crypto.randomUUID();
  const updates = new Channel<string | null>();
  const cancel = () => { void invoke('cancel_claude_chat', { id }).catch(() => {}); };
  let content = '';
  updates.onmessage = (delta) => {
    if (delta === null) {
      if (options.signal.aborted) cancel();
    } else if (!options.signal.aborted) {
      content += delta;
      options.onText(content);
    }
  };
  options.signal.throwIfAborted();
  options.signal.addEventListener('abort', cancel, { once: true });
  try {
    const history = options.history.map((message) => ({
      role: message.role,
      content: buildUserMessageWithContext(message.content, message.selection ? {
        selectedText: message.selection.text, chapterTitle: message.selection.chapter, surroundingText: '',
      } : null),
    }));
    return await invoke<string>('claude_chat', {
      id, model: options.modelId, webSearch: options.webSearch, updates,
      prompt: JSON.stringify({ context: options.context, history, question: options.question }),
    });
  } finally {
    options.signal.removeEventListener('abort', cancel);
  }
}
