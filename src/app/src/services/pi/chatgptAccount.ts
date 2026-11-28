import { invoke } from '@tauri-apps/api/core';

export const CHATGPT_SESSION = 'marginalia-chatgpt-session';
export interface ChatGptStatus { connected: boolean; email?: string }
export const chatGptStatus = () => invoke<ChatGptStatus>('chatgpt_status');
export const signInChatGpt = () => invoke<ChatGptStatus>('chatgpt_sign_in');
export const finishChatGptFromClipboard = () => invoke('chatgpt_finish_from_clipboard');
export const cancelChatGptSignIn = () => invoke('chatgpt_cancel_sign_in');
export const submitChatGptReturnLink = (link: string) => invoke('chatgpt_submit_return_link', { link });
export const signOutChatGpt = () => invoke('chatgpt_sign_out');

/** Apply the documented restrictions for Responses requests using a ChatGPT plan. */
export function chatGptPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const result = { ...payload, store: false, stream: true };
  const unsupported = [
    'background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata',
    'moderation', 'multi_agent', 'prompt', 'prompt_cache_retention', 'safety_identifier',
    'temperature', 'top_logprobs', 'top_p', 'truncation', 'user', 'previous_response_id',
  ];
  for (const key of unsupported) delete (result as Record<string, unknown>)[key];
  return result;
}

export function claudeHandoffText(book: string, author: string, chapter: string, passage: string, question: string): string {
  return [
    `I'm reading "${book}"${author ? ` by ${author}` : ''}.`,
    chapter ? `Chapter: ${chapter}` : '',
    passage ? `Selected passage:\n${passage}` : '',
    question.trim() || 'Help me understand this passage.',
  ].filter(Boolean).join('\n\n');
}
