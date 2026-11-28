import type { AgentEvent } from '@earendil-works/pi-agent-core';

export function safeProviderError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || 'The AI request failed.');
  return message.replace(/Bearer\s+[^\s"',}]+/gi, 'Bearer [redacted]')
    .replace(/\bsk-[a-zA-Z0-9_-]+/g, '[redacted]').slice(0, 1_000);
}

export interface ChatEventCallbacks {
  onText: (text: string) => void;
  onMessage: (text: string) => void;
  onError: (error: string) => void;
  onTool: (tool: string | null) => void;
  onFinish: () => void;
}

/** Provider failures are stream results, and do not necessarily reject agent.prompt(). */
export function createChatEventHandler(callbacks: ChatEventCallbacks): (event: AgentEvent) => void {
  let accumulated = '';
  let receivedText = false;
  let failed = false;
  let aborted = false;
  return (event) => {
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
      accumulated += event.assistantMessageEvent.delta;
      callbacks.onText(accumulated);
    }
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      const message = event.message;
      if (message.stopReason === 'error') {
        failed = true;
        callbacks.onError(safeProviderError(message.errorMessage || 'The provider rejected the request.'));
      }
      if (message.stopReason === 'aborted') aborted = true;
      const text = message.content.filter((block) => block.type === 'text').map((block) => block.text).join('') || accumulated;
      if (text) { receivedText = true; callbacks.onMessage(text); }
      accumulated = '';
      callbacks.onText('');
    }
    if (event.type === 'tool_execution_start') callbacks.onTool(event.toolName);
    if (event.type === 'tool_execution_end') callbacks.onTool(null);
    if (event.type === 'agent_end') {
      if (!receivedText && !failed && !aborted) callbacks.onError('The model returned no readable response. Try another model or check your connection.');
      callbacks.onText(''); callbacks.onTool(null); callbacks.onFinish();
    }
  };
}
