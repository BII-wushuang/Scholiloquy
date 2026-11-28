import { describe, expect, it } from 'vitest';
import { chatMessagesToAgentMessages, createReadingAgent } from '../../services/pi/agent';
import type { ChatMessage } from '../../services/pi/chatPersistence';

const history: ChatMessage[] = [
  { role: 'user', content: 'Explain this.', timestamp: 1, selection: { text: 'An earlier passage', chapter: 'Chapter 1' } },
  { role: 'assistant', content: 'Our earlier interpretation.', timestamp: 2 },
];
describe('conversation compatibility', () => {
  it.each(['anthropic', 'openai', 'openai-codex'])('retains history and passage context for %s', (provider) => {
    const snapshot = structuredClone(history);
    const modelId = provider === 'anthropic' ? 'claude-sonnet-5-5' : 'gpt-6.2-sol';
    const messages = chatMessagesToAgentMessages(history, provider, modelId);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ role: 'user', timestamp: 1 });
    expect(messages[0]!.content).toContain('An earlier passage');
    expect(messages[1]).toMatchObject({ provider, model: modelId, content: [{ type: 'text', text: 'Our earlier interpretation.' }] });
    expect(history).toEqual(snapshot);
  });
  it('relabels restored assistant messages with the actual provider API', () => {
    expect(chatMessagesToAgentMessages(history, 'openai', 'gpt-6.2-sol')[1]).toMatchObject({ api: 'openai-responses' });
    expect(chatMessagesToAgentMessages(history, 'openai-codex', 'gpt-6.2-sol')[1]).toMatchObject({ api: 'openai-codex-responses' });
  });
  it('creates a reasoning-capable agent for new models without a cast through Function', () => {
    const agent = createReadingAgent({ provider: 'openai', modelId: 'gpt-6.2-sol', getApiKey: () => 'test-key' });
    expect(agent.state.model.id).toBe('gpt-6.2-sol'); expect(agent.state.thinkingLevel).toBe('medium');
  });
});
