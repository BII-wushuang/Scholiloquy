import { create } from 'zustand';
import { safeProviderError } from '@/services/pi/chatEvents';

import { hasCli, hasMobileAccounts } from '@/services/environment';
import { CHATGPT_SESSION, chatGptStatus } from '@/services/pi/chatgptAccount';

interface ApiKeyState {
  claudeCodeConnected: boolean;
  keys: Record<string, string>;
  sources: Record<string, 'session' | 'external'>;
  errors: Record<string, string>;
  getKey: (provider: string) => string | undefined;
  setKey: (provider: string, key: string) => void;
  removeKey: (provider: string) => void;
  getConfiguredProviders: () => string[];
  loadExternalTokens: (provider?: string) => Promise<void>;
}

/** Keys remain in memory. Existing CLI credentials stay in their original stores. */
export const useApiKeyStore = create<ApiKeyState>()((set, get) => {
  const externalResult = (provider: string, key?: string, error?: string) => {
    if (get().sources[provider] === 'session') return;
    set((state) => {
      const keys = { ...state.keys };
      const errors = { ...state.errors };
      if (key) keys[provider] = key; else delete keys[provider];
      if (error) errors[provider] = safeProviderError(error); else delete errors[provider];
      return { keys, errors, sources: { ...state.sources, [provider]: 'external' } };
    });
  };
  return {
    claudeCodeConnected: false, keys: {}, sources: {}, errors: {},
    getKey: (provider) => get().keys[provider],
    setKey: (provider, key) => set((state) => ({
      keys: { ...state.keys, [provider]: key.trim() },
      sources: { ...state.sources, [provider]: 'session' },
      errors: { ...state.errors, [provider]: '' },
    })),
    removeKey: (provider) => set((state) => {
      const keys = { ...state.keys }; const sources = { ...state.sources };
      delete keys[provider]; delete sources[provider];
      return { keys, sources };
    }),
    getConfiguredProviders: () => [...new Set([
      ...Object.keys(get().keys).filter((provider) => get().keys[provider]),
      ...(get().claudeCodeConnected ? ['anthropic'] : []),
    ])],
    loadExternalTokens: async (provider) => {
      if (hasMobileAccounts() && (!provider || provider === 'chatgpt')) {
        try {
          const status = await chatGptStatus();
          externalResult('chatgpt', status.connected ? CHATGPT_SESSION : undefined);
        } catch {
          externalResult('chatgpt', undefined, 'Could not load your ChatGPT account. Unlock the device and try again.');
        }
      }
      if (!hasCli()) return;
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        if ((!provider || provider === 'anthropic') && !get().getKey('anthropic')) {
          let connected = false;
          let error = '';
          try {
            connected = await invoke<boolean>('claude_signed_in');
            if (!connected) error = 'Run claude auth login in Terminal, then reload your Claude connection.';
          } catch (reason) {
            error = safeProviderError(reason);
          }
          set((state) => ({
            claudeCodeConnected: connected,
            errors: { ...state.errors, anthropic: error },
          }));
        }
        if (provider && provider !== 'openai-codex') return;
        try {
          const { homeDir } = await import('@tauri-apps/api/path');
          const home = await homeDir();
          const content = await invoke<string>('read_file_contents', { path: `${home.replace(/\/$/, '')}/.codex/auth.json` });
          const data = JSON.parse(content);
          if (typeof data.tokens?.access_token === 'string' && data.tokens.access_token) {
            externalResult('openai-codex', data.tokens.access_token);
          } else {
            externalResult('openai-codex', undefined, 'Sign in with Codex to use your ChatGPT connection, or connect an OpenAI API key.');
          }
        } catch {
          externalResult('openai-codex', undefined, 'Cannot read Codex credentials. Sign in with Codex or connect an OpenAI API key.');
        }
      } catch {
        // Native credential loading is unavailable in the web preview.
      }
    },
  };
});
