import { expect, it } from 'vitest';
import { sessionMarkdown } from '@/services/pi/sessionExport';
import type { BookNote } from '@/types/book';

const note: BookNote = { type: 'annotation', id: 'note', cfi: '', text: 'First line\n第二行', note: 'My note', page: 49, createdAt: 1, updatedAt: 1 };

it('exports book notes, quoted selections and raw session Markdown in order', () => {
  const { filename, markdown } = sessionMarkdown('Fields / Waves', 'Chapter 3', [
    note, { ...note, deletedAt: 2, note: 'Deleted note' }, { ...note, type: 'bookmark', text: 'Bookmark preview', note: '' },
  ], [
    { role: 'user', content: 'Explain this.', timestamp: 1, selection: { chapter: 'Chapter 3', text: 'A selected passage' } },
    { role: 'assistant', content: 'Compare $x^2$ with **energy**.', timestamp: 2 },
  ]);
  expect(filename).toBe('Fields _ Waves_Chapter 3.md');
  expect(markdown).toContain('Page 49\n\n> First line\n> 第二行\n\nMy note');
  expect(markdown).toContain('### You\n\nChapter 3\n\n> A selected passage\n\nExplain this.\n\n### Scholi\n\nCompare $x^2$ with **energy**.');
  expect(markdown).not.toMatch(/Deleted note|Bookmark preview/);
});

it('supports notes without a conversation and keeps both parts of long Unicode filenames', () => {
  const result = sessionMarkdown('场'.repeat(150), '讨论'.repeat(100), [note], []);
  expect(new TextEncoder().encode(result.filename).length).toBeLessThanOrEqual(255);
  expect(result.filename).toMatch(/^场+_讨论?.*\.md$/);
  expect(result.markdown).not.toContain('## Discussion');
  expect(sessionMarkdown('Fields', '', [note], []).filename).toBe('Fields_New conversation.md');
});

it('converts both ends of inline and display math throughout the Markdown export', () => {
  const { markdown } = sessionMarkdown('Fields', 'Math', [
    { ...note, text: 'Use \\(x\\) and \\(y\\).', note: '\\[\n\\frac{x}{y}\n\\]' },
  ], [
    { role: 'user', timestamp: 1, selection: { chapter: '', text: '\\\\(p\\\\)' }, content: 'How about $q$?' },
    { role: 'assistant', timestamp: 2, content: '\\\\[E=mc^2\\\\] and $$F=ma$$.' },
  ]);
  expect(markdown).toContain('> Use $x$ and $y$.\n\n$$\n\\frac{x}{y}\n$$');
  expect(markdown).toContain('> $p$\n\nHow about $q$?');
  expect(markdown).toContain('$$E=mc^2$$ and $$F=ma$$.');
});
