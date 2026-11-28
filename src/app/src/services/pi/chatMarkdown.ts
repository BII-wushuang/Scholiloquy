import DOMPurify from 'dompurify';
import katex from 'katex';
import { Marked, type TokenizerAndRendererExtension } from 'marked';

// Tokenize math before Markdown consumes TeX backslashes or emphasis markers.
// Marked handles code spans and fenced code separately.
const math: TokenizerAndRendererExtension = {
  name: 'chatMath',
  level: 'inline',
  start(src) { return src.search(/\$|\\[([]/); },
  tokenizer(src) {
    const match = /^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([^\n]+?)\\\)|\$(?![\s$])((?:\\.|[^$`\\\n])+?)(?<!\s)\$(?![\d$]))/.exec(src);
    if (!match) return;
    const tex = match[1] ?? match[2] ?? match[3] ?? match[4];
    return { type: 'chatMath', raw: match[0], tex, display: match[1] !== undefined || match[2] !== undefined };
  },
  renderer(token) {
    return katex.renderToString(token.tex, { displayMode: token.display, throwOnError: false, trust: false });
  },
};
const parser = new Marked({ extensions: [math] });

export function renderChatMarkdown(content: string): string {
  return DOMPurify.sanitize(parser.parse(content, { async: false }));
}
