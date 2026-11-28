import { beforeEach, describe, expect, it, vi } from 'vitest';
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/path', () => ({ homeDir: async () => '/home/reader' }));
import { useApiKeyStore } from '../../store/apiKeyStore';

describe('reading authentication', () => {
  beforeEach(() => {
    useApiKeyStore.setState({ keys: {}, sources: {}, errors: {}, claudeCodeConnected: false });
    window.__MARGINALIA_CLI_ACCESS = true;
    invoke.mockReset();
  });
  it('checks Claude Code sign-in without importing an OAuth token', async () => {
    invoke.mockResolvedValue(true);
    await useApiKeyStore.getState().loadExternalTokens('anthropic');
    expect(invoke.mock.calls).toEqual([['claude_signed_in']]);
    expect(useApiKeyStore.getState().getConfiguredProviders()).toContain('anthropic');
    expect(useApiKeyStore.getState().getKey('anthropic')).toBeUndefined();
    invoke.mockResolvedValue(false);
    await useApiKeyStore.getState().loadExternalTokens('anthropic');
    expect(useApiKeyStore.getState().claudeCodeConnected).toBe(false);
    expect(useApiKeyStore.getState().errors.anthropic).toContain('claude auth login');
  });
  it('uses a manually connected Anthropic key without requiring Claude Code', async () => {
    useApiKeyStore.getState().setKey('anthropic', 'test-api-key');
    await useApiKeyStore.getState().loadExternalTokens('anthropic');
    expect(invoke).not.toHaveBeenCalled();
    expect(useApiKeyStore.getState().getKey('anthropic')).toBe('test-api-key');
  });
  it('loads Codex independently and clears stale tokens on failure', async () => {
    invoke.mockResolvedValue(JSON.stringify({ tokens: { access_token: 'codex-test-token' } }));
    await useApiKeyStore.getState().loadExternalTokens('openai-codex');
    expect(useApiKeyStore.getState().getKey('openai-codex')).toBe('codex-test-token');
    expect(invoke).not.toHaveBeenCalledWith('claude_signed_in');
    invoke.mockRejectedValue(new Error('unavailable'));
    await useApiKeyStore.getState().loadExternalTokens('openai-codex');
    expect(useApiKeyStore.getState().getKey('openai-codex')).toBeUndefined();
  });
  it('uses session API keys on mobile without probing desktop credentials', async () => {
    window.__MARGINALIA_CLI_ACCESS = undefined;
    useApiKeyStore.getState().setKey('openai', 'test-mobile-key');
    await useApiKeyStore.getState().loadExternalTokens('anthropic');
    await useApiKeyStore.getState().loadExternalTokens('openai-codex');
    expect(invoke).not.toHaveBeenCalled();
    expect(useApiKeyStore.getState().getConfiguredProviders()).toEqual(['openai']);
  });
  it('recognizes a separate macOS reader window without the main window flag', async () => {
    window.__MARGINALIA_CLI_ACCESS = undefined;
    vi.stubGlobal('__TAURI_OS_PLUGIN_INTERNALS__', { os_type: 'macos' });
    try {
      invoke.mockResolvedValue(JSON.stringify({ tokens: { access_token: 'test-reader-token' } }));
      await useApiKeyStore.getState().loadExternalTokens('openai-codex');
      expect(useApiKeyStore.getState().getKey('openai-codex')).toBe('test-reader-token');
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('keeps entered keys in memory', () => {
    const persist = vi.spyOn(Storage.prototype, 'setItem');
    useApiKeyStore.getState().setKey('openai', 'test-secret');
    expect(persist).not.toHaveBeenCalled(); persist.mockRestore();
  });
});
