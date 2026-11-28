import { beforeEach, describe, expect, it, vi } from 'vitest';
const tauriFetch = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: tauriFetch }));
import { nativeFetch } from '../../services/pi/tauriFetch';

describe('native request transport', () => {
  beforeEach(() => tauriFetch.mockReset());
  it('preserves auth, payload, and cancellation while removing browser-only headers', async () => {
    const globalFetch = globalThis.fetch;
    const controller = new AbortController();
    tauriFetch.mockResolvedValue(new Response('ok'));
    await nativeFetch(new Request('https://api.anthropic.com/v1/messages', {
      method: 'POST', headers: { Authorization: 'Bearer test-token', origin: 'tauri://localhost', 'anthropic-dangerous-direct-browser-access': 'true', 'Content-Type': 'application/json' },
      body: '{"model":"test"}', signal: controller.signal,
    }));
    const [url, init] = tauriFetch.mock.calls[0]!;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers.get('Authorization')).toBe('Bearer test-token');
    expect(init.headers.get('origin')).toBe('');
    expect(init.headers.has('anthropic-dangerous-direct-browser-access')).toBe(false);
    expect(new TextDecoder().decode(init.body)).toBe('{"model":"test"}');
    controller.abort(); expect(init.signal.aborted).toBe(true);
    expect(globalThis.fetch).toBe(globalFetch);
  });
  it('supports string URLs without an explicit init object', async () => {
    tauriFetch.mockResolvedValue(new Response('ok'));
    await nativeFetch('https://api.openai.com/v1/models');
    expect(tauriFetch).toHaveBeenCalledWith('https://api.openai.com/v1/models', expect.objectContaining({ method: 'GET', body: undefined }));
  });
  it('rejects non-HTTP requests before invoking the native bridge', async () => {
    await expect(nativeFetch('file:///tmp/test')).rejects.toThrow('HTTP');
    expect(tauriFetch).not.toHaveBeenCalled();
  });
});
