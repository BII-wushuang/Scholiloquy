import type { BookNote } from '@/types/book';
import { makeSafeFilename } from '@/utils/misc';
import { formatBlockQuote } from '@/utils/note';
import type { ChatMessage } from './chatPersistence';

export function hasExportableNote(note: BookNote) {
  return !note.deletedAt && Boolean(note.note?.trim() || (note.type !== 'bookmark' && note.text?.trim()));
}

export function sessionMarkdown(bookTitle: string, sessionTitle: string, notes: BookNote[], messages: ChatMessage[]) {
  const book = bookTitle.trim().replace(/\s+/g, ' ') || 'Untitled book';
  const session = sessionTitle.trim().replace(/\s+/g, ' ') || 'New conversation';
  // Preserve both parts even when a book title alone exceeds the filesystem limit.
  const bytes = (value: string) => new TextEncoder().encode(value).length;
  const safeBook = makeSafeFilename(book, '_', Math.max(125, 250 - bytes(makeSafeFilename(session))));
  const safeSession = makeSafeFilename(session, '_', 250 - bytes(safeBook));
  const filename = `${safeBook}_${safeSession}.md`;
  const blocks = [`# ${book}`, `Session: ${session}`];
  const annotations = notes.filter(hasExportableNote);
  if (annotations.length) {
    blocks.push('## Book notes and highlights');
    annotations.forEach((note, index) => {
      blocks.push(`### Note ${index + 1}${note.page != null ? ` · Page ${note.page}` : ''}`);
      if (note.text?.trim()) blocks.push(formatBlockQuote(note.text));
      if (note.note?.trim()) blocks.push(note.note);
    });
  }
  if (messages.length) {
    blocks.push('## Discussion with Scholi');
    for (const message of messages) {
      blocks.push(message.role === 'user' ? '### You' : '### Scholi');
      if (message.selection?.text) {
        if (message.selection.chapter) blocks.push(message.selection.chapter);
        blocks.push(formatBlockQuote(message.selection.text));
      }
      if (message.content) blocks.push(message.content);
    }
  }
  const markdown = blocks.join('\n\n')
    .replace(/\\{1,2}[()]/g, '$')
    .replace(/\\{1,2}(?:\[|\])/g, () => '$$');
  return { filename, markdown: markdown + '\n' };
}
