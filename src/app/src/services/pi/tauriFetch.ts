import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import type { StreamFn } from '@earendil-works/pi-agent-core';
import { getReadingProvider } from './models';
import { invoke } from '@tauri-apps/api/core';
import { CHATGPT_SESSION, chatGptPayload } from './chatgptAccount';

/** Explicit per-request transport avoids replacing the reader's global fetch. */
export const nativeFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  if (!/^https?:$/.test(new URL(request.url).protocol)) {
    throw new Error('AI connections require an HTTP or HTTPS endpoint.');
  }
  const headers = new Headers(request.headers);
  const chatGpt = headers.get('authorization') === `Bearer ${CHATGPT_SESSION}`;
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
  if (chatGpt) {
    if (!['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/models'].includes(request.url)) {
      throw new Error('The ChatGPT connection requires the official Responses endpoint.');
    }
    headers.set('authorization', `Bearer ${await invoke<string>('chatgpt_access_token')}`);
  }
  headers.delete('anthropic-dangerous-direct-browser-access');
  headers.delete('origin');
  headers.set('origin', '');
  return tauriFetch(request.url, {
    method: request.method,
    headers,
    body,
    signal: request.signal,
  });
};

export function createTauriStreamFn(): StreamFn {
  return (model, context, options) => getReadingProvider(model.provider).streamSimple(model, context, {
    ...options,
    fetch: nativeFetch,
    transport: 'sse',
    maxTokens: Math.min(model.maxTokens, 8_192),
    ...(model.provider === 'chatgpt' ? {
      onPayload: async (payload: unknown) => chatGptPayload(payload as Record<string, unknown>),
    } : {}),
  });
}
