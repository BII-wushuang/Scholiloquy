import { expect, it } from 'vitest';
import { renderChatMarkdown } from '../../services/pi/chatMarkdown';

function render(text: string) {
  const element = document.createElement('div');
  element.innerHTML = renderChatMarkdown(text);
  return element;
}

it('typesets both delimiter styles, multiline equations, and surrounding Markdown', () => {
  const content = render(String.raw`**Energy** $E=mc^2$, \(p=\hbar k\).

\[
\frac{1}{2}mv^2
\]

$$x_1+x_2$$`);
  expect(content.querySelectorAll('.katex')).toHaveLength(4);
  expect(content.querySelectorAll('.katex-display')).toHaveLength(2);
  expect(content.querySelector('strong')?.textContent).toBe('Energy');
  expect(content.querySelector('mfrac')).toBeTruthy();
});

it('leaves code, prices and incomplete streamed equations readable', () => {
  const content = render('Price $5 to $10. `$x$`\n\n```tex\n$$y$$\n```\n\n$$x_1');
  expect(content.querySelector('.katex')).toBeNull();
  expect(content.querySelectorAll('code')).toHaveLength(2);
  expect(content.textContent).toContain('Price $5 to $10');
});

it('sanitizes chat markup alongside math', () => {
  const content = render('<img src=x onerror="alert(1)"> $x$');
  expect(content.querySelector('[onerror]')).toBeNull();
  expect(content.querySelector('.katex')).toBeTruthy();
});
