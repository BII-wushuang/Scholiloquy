import { describe, expect, it, vi } from 'vitest';
import { defaultReadingModel, discoverReadingModels, getReadingModels, resolveReadingModel, validateModelId } from '../../services/pi/models';
import { mergeCatalog } from '../../store/modelCatalogStore';

it('uses the current Codex snapshot and keeps manually added models', () => {
  const custom = [{ provider: 'openai-codex' as const, id: 'manual', name: 'Manual' }];
  const local = [{ id: 'future', name: 'Future' }];
  const ids = (catalog: ReturnType<typeof mergeCatalog>) => catalog.filter(m => m.provider === 'openai-codex').map(m => m.id);
  expect(ids(mergeCatalog(custom, local))).toEqual(['future', 'manual']);
  expect(ids(mergeCatalog(custom, []))).toEqual(['manual']);
  expect(ids(mergeCatalog(custom))).toContain(getReadingModels('openai-codex')[0]!.id);
});

describe('reading model catalogue', () => {
  it('uses the models visible to the signed-in ChatGPT account', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ models: [
      { slug: 'gpt-6.2-sol', display_name: 'GPT 6.2', visibility: 'list' },
      { slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hidden' },
    ] })));
    await expect(discoverReadingModels('chatgpt', 'session-marker', fetcher)).resolves.toEqual([
      { id: 'gpt-6.2-sol', name: 'GPT 6.2' },
    ]);
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/models');
  });
  it('includes current Claude models from the maintained SDK', () => {
    const ids = getReadingModels('anthropic').map((model) => model.id);
    expect(ids).toContain('claude-opus-5-5');
    expect(ids).toContain('claude-sonnet-5-5');
    expect(ids).toContain('claude-fable-5-2');
    expect(defaultReadingModel().id).toBe('claude-sonnet-5-5');
  });
  it('keeps API and subscription routes distinct, including new model IDs', () => {
    expect(resolveReadingModel('openai', 'gpt-6.2-sol').api).toBe('openai-responses');
    expect(resolveReadingModel('openai-codex', 'gpt-6.2-sol').api).toBe('openai-codex-responses');
    expect(resolveReadingModel('openai', 'gpt-6.2-astra').baseUrl).toBe('https://api.openai.com/v1');
  });
  it('retains older selections and does not mutate SDK model definitions', () => {
    expect(resolveReadingModel('anthropic', 'claude-opus-4-6').id).toBe('claude-opus-4-6');
    const before = structuredClone(getReadingModels('anthropic'));
    resolveReadingModel('anthropic', 'claude-sonnet-future');
    expect(getReadingModels('anthropic')).toEqual(before);
  });
  it('rejects endpoint-like IDs and unsupported providers', () => {
    expect(() => validateModelId('https://example.com')).toThrow();
    expect(() => resolveReadingModel('other', 'model')).toThrow('Unsupported');
  });
  it('discovers paginated Claude models and excludes retired entries', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'claude-new', display_name: 'New Claude' }], has_more: true, last_id: 'claude-new' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'claude-retired', lifecycle: 'retired' }], has_more: false })));
    const result = await discoverReadingModels('anthropic', 'test-api-key', fetcher);
    expect(result).toEqual([{ id: 'claude-new', name: 'New Claude' }]);
    expect(fetcher.mock.calls[1]![0]).toContain('after_id=claude-new');
  });
  it('does not offer image, audio, or classifier models for reading chat', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: ['gpt-6.2-sol', 'gpt-image-2', 'gpt-realtime-2', 'gpt-6-luna-decisions', 'text-embedding-3-small'].map((id) => ({ id })) })));
    expect(await discoverReadingModels('openai', 'test-key', fetcher)).toEqual([{ id: 'gpt-6.2-sol', name: 'gpt-6.2-sol' }]);
  });
  it('reports authentication and pagination failures without returning a partial catalogue', async () => {
    await expect(discoverReadingModels('openai', 'test-key', vi.fn().mockResolvedValue(new Response('', { status: 401 })))).rejects.toThrow('401');
    const fetcher = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ data: [], has_more: true, last_id: 'repeat' })));
    await expect(discoverReadingModels('anthropic', 'test-key', fetcher)).rejects.toThrow('pagination');
  });
  it('does not send subscription credentials to API model-list endpoints', async () => {
    const fetcher = vi.fn();
    await expect(discoverReadingModels('anthropic', 'sk-ant-oat-test', fetcher)).rejects.toThrow('Subscription');
    await expect(discoverReadingModels('openai-codex', 'test-token', fetcher)).rejects.toThrow('Subscription');
    expect(fetcher).not.toHaveBeenCalled();
  });
});
