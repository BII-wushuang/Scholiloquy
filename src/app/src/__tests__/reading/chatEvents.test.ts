import { describe, expect, it, vi } from 'vitest';
import { Agent, type AgentEvent, type StreamFn } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { createChatEventHandler, safeProviderError } from '../../services/pi/chatEvents';
import { resolveReadingModel } from '../../services/pi/models';

function callbacks() {
  return { onText: vi.fn(), onMessage: vi.fn(), onError: vi.fn(), onTool: vi.fn(), onFinish: vi.fn() };
}
function message(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return { role: 'assistant', content: [], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-5-5', stopReason: 'stop', timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, ...overrides };
}

describe('reading chat stream handling', () => {
  it('surfaces an actual Agent provider failure even when prompt resolves', async () => {
    const streamFn: StreamFn = () => {
      const stream = createAssistantMessageEventStream();
      stream.push({ type: 'error', reason: 'error', error: message({ stopReason: 'error', errorMessage: 'HTTP 401: expired sign-in' }) });
      return stream;
    };
    const agent = new Agent({ initialState: { model: resolveReadingModel('anthropic', 'claude-sonnet-5-5') }, streamFn });
    const cb = callbacks(); agent.subscribe(createChatEventHandler(cb));
    await agent.prompt('Hello');
    expect(cb.onError).toHaveBeenCalledWith('HTTP 401: expired sign-in');
    expect(cb.onMessage).not.toHaveBeenCalled();
    expect(cb.onFinish).toHaveBeenCalledOnce();
  });
  it('keeps text from separate assistant tool turns separate', () => {
    const cb = callbacks(); const handle = createChatEventHandler(cb);
    handle({ type: 'message_end', message: message({ content: [{ type: 'text', text: 'Looking it up.' }], stopReason: 'toolUse' }) });
    handle({ type: 'message_end', message: message({ content: [{ type: 'text', text: 'Here is the explanation.' }] }) });
    handle({ type: 'agent_end', messages: [] });
    expect(cb.onMessage.mock.calls.map((call) => call[0])).toEqual(['Looking it up.', 'Here is the explanation.']);
    expect(cb.onError).not.toHaveBeenCalled();
  });
  it('does not report an empty tool-call turn as a failure', () => {
    const cb = callbacks(); const handle = createChatEventHandler(cb);
    handle({ type: 'message_end', message: message({ stopReason: 'toolUse' }) });
    expect(cb.onError).not.toHaveBeenCalled();
    expect(cb.onFinish).not.toHaveBeenCalled();
  });
  it('reports empty completed responses instead of going silent', () => {
    const cb = callbacks(); const handle = createChatEventHandler(cb);
    handle({ type: 'message_end', message: message() });
    handle({ type: 'agent_end', messages: [] });
    expect(cb.onError).toHaveBeenCalledWith(expect.stringContaining('no readable response'));
  });
  it('handles user cancellation without a spurious failure', () => {
    const cb = callbacks(); const handle = createChatEventHandler(cb);
    handle({ type: 'message_end', message: message({ stopReason: 'aborted' }) });
    handle({ type: 'agent_end', messages: [] });
    expect(cb.onError).not.toHaveBeenCalled(); expect(cb.onFinish).toHaveBeenCalledOnce();
  });
  it('redacts credentials in provider errors and caps displayed length', () => {
    expect(safeProviderError(new Error('invalid sk-ant-test-secret and Bearer eyFakeToken'))).not.toMatch(/test-secret|eyFakeToken/);
    expect(safeProviderError('x'.repeat(2000))).toHaveLength(1000);
  });
  it('uses authoritative final text without duplicating streamed deltas', () => {
    const cb = callbacks(); const handle = createChatEventHandler(cb);
    const partial = message({ content: [{ type: 'text', text: 'Hello' }] });
    handle({ type: 'message_update', message: partial, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hello', partial } } as AgentEvent);
    handle({ type: 'message_end', message: partial }); handle({ type: 'agent_end', messages: [] });
    expect(cb.onMessage).toHaveBeenCalledExactlyOnceWith('Hello');
  });
});
