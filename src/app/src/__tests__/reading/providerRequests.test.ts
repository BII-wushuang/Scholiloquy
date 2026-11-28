import { describe, expect, it, vi } from 'vitest';
import { zstdDecompressSync } from 'node:zlib';
const request = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: request }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async (command: string) => {
  if (command === 'chatgpt_access_token') return 'oauth-access-fixture';
  throw new Error('Unexpected native command');
}) }));
import { CHATGPT_SESSION, claudeHandoffText } from '../../services/pi/chatgptAccount';
import { nativeFetch } from '../../services/pi/tauriFetch';
import { createReadingAgent } from '../../services/pi/agent';
import { createChatEventHandler } from '../../services/pi/chatEvents';

const codexToken = `eyJhbGciOiJub25lIn0.${btoa(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'test-account' } }))}.fixture`;
const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
function claudeResponse() {
  return new Response([
    event('message_start', { message: { id: 'test', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], usage: { input_tokens: 1, output_tokens: 0 } } }),
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Hello reader' } }),
    event('content_block_stop', { index: 0 }),
    event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }),
    event('message_stop', {}),
  ].join(''), { headers: { 'content-type': 'text/event-stream' } });
}
function openaiResponse() {
  const item = { id: 'msg-test', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Hello reader', annotations: [] }] };
  return new Response([
    event('response.created', { response: { id: 'resp-test', model: 'gpt-6.2-sol', status: 'in_progress', output: [] } }),
    event('response.output_item.added', { output_index: 0, item: { ...item, content: [], status: 'in_progress' } }),
    event('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }),
    event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: 'Hello reader' }),
    event('response.output_item.done', { output_index: 0, item }),
    event('response.completed', { response: { id: 'resp-test', model: 'gpt-6.2-sol', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } }),
  ].join(''), { headers: { 'content-type': 'text/event-stream' } });
}

describe('current provider HTTP adapters', () => {
  it('rejects sending the ChatGPT session to another destination', async () => {
    request.mockReset();
    await expect(nativeFetch('https://example.com/v1/responses', {
      headers: { authorization: `Bearer ${CHATGPT_SESSION}` },
    })).rejects.toThrow('official Responses endpoint');
    expect(request).not.toHaveBeenCalled();
  });
  it.each([
    ['anthropic', 'claude-sonnet-5-5', 'sk-ant-api03-fixture', claudeResponse, 'https://api.anthropic.com/v1/messages'],
    ['openai', 'gpt-6.2-sol', 'sk-fixture', openaiResponse, 'https://api.openai.com/v1/responses'],
    ['openai-codex', 'gpt-6.2-sol', codexToken, openaiResponse, 'https://chatgpt.com/backend-api/codex/responses'],
  ] as const)('streams %s replies through native HTTP', async (provider, modelId, key, response, url) => {
    request.mockReset(); request.mockImplementation(async () => response());
    const agent = createReadingAgent({ provider, modelId, getApiKey: () => key });
    const onMessage = vi.fn(); const onError = vi.fn();
    agent.subscribe(createChatEventHandler({ onMessage, onError, onText: () => {}, onTool: () => {}, onFinish: () => {} }));
    await agent.prompt('Hello');
    const actualUrl = new URL(request.mock.calls[0]?.[0]);
    expect(`${actualUrl.origin}${actualUrl.pathname}`).toBe(url);
    const init = request.mock.calls[0]?.[1];
    const bytes = init.headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(new Uint8Array(init.body)) : init.body;
    const body = JSON.parse(new TextDecoder().decode(bytes));
    expect(body.model).toBe(modelId);
    expect(onError).not.toHaveBeenCalled();
    expect(onMessage).toHaveBeenCalledWith('Hello reader');
  });
  it('displays real HTTP authentication failures from the SDK adapter', async () => {
    request.mockReset(); request.mockImplementation(async () => new Response(JSON.stringify({ error: { message: 'Invalid API key', type: 'authentication_error' } }), { status: 401, headers: { 'content-type': 'application/json' } }));
    const agent = createReadingAgent({ provider: 'openai', modelId: 'gpt-6.2-sol', getApiKey: () => 'sk-fixture' });
    const onError = vi.fn();
    agent.subscribe(createChatEventHandler({ onError, onMessage: () => {}, onText: () => {}, onTool: () => {}, onFinish: () => {} }));
    await agent.prompt('Hello');
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/401|Invalid API key/));
  });
  it('uses a renewed ChatGPT token and the supported Responses parameters', async () => {
    request.mockReset(); request.mockImplementation(async () => openaiResponse());
    const agent = createReadingAgent({ provider: 'chatgpt', modelId: 'gpt-6.2-sol', getApiKey: () => CHATGPT_SESSION });
    agent.state.messages = [{ role: 'system', content: 'Help explain this book.', timestamp: Date.now() }];
    const onMessage = vi.fn(); const onError = vi.fn();
    agent.subscribe(createChatEventHandler({ onMessage, onError, onText: () => {}, onTool: () => {}, onFinish: () => {} }));
    await agent.prompt('Explain the selected passage.');
    expect(request.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/responses');
    const init = request.mock.calls[0]?.[1];
    expect(init.headers.get('authorization')).toBe('Bearer oauth-access-fixture');
    const bytes = init.headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(new Uint8Array(init.body)) : init.body;
    const body = JSON.parse(new TextDecoder().decode(bytes));
    expect(body).toMatchObject({ store: false, stream: true });
    expect(body).not.toHaveProperty('max_output_tokens');
    expect(body).not.toHaveProperty('temperature');
    expect(onError).not.toHaveBeenCalled();
    expect(onMessage).toHaveBeenCalledWith('Hello reader');
  });
  it('prepares the explicit Claude handoff from the chosen passage and draft', () => {
    const text = claudeHandoffText('A Book', 'An Author', 'Chapter 2', 'A chosen passage', 'Why is this true?');
    expect(text).toContain('A chosen passage');
    expect(text).toContain('Why is this true?');
    expect(text).toContain('A Book');
    expect(claudeHandoffText('A Book', '', '', '', '')).toContain('Help me understand this passage.');
  });
});
