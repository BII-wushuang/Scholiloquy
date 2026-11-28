import type { Api, Model, Provider } from '@earendil-works/pi-ai';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';

export const READING_PROVIDERS = [
  { id: 'anthropic', label: 'Claude' },
  { id: 'openai', label: 'OpenAI API' },
  { id: 'openai-codex', label: 'ChatGPT subscription (Codex)' },
  { id: 'chatgpt', label: 'ChatGPT subscription' },
] as const;
export type ReadingProvider = typeof READING_PROVIDERS[number]['id'];

const providers: Record<ReadingProvider, Provider> = {
  anthropic: anthropicProvider(),
  openai: openaiProvider(),
  'openai-codex': openaiCodexProvider(),
  chatgpt: openaiProvider(),
};

export function isReadingProvider(value: string): value is ReadingProvider {
  return Object.hasOwn(providers, value);
}

export function getReadingProvider(id: string): Provider {
  if (!isReadingProvider(id)) throw new Error(`Unsupported AI connection: ${id}`);
  return providers[id];
}

/** The maintained SDK owns the model catalogue, rather than a UI allowlist. */
export function getReadingModels(provider?: string): Model<Api>[] {
  const list = provider ? [getReadingProvider(provider)] : Object.values(providers);
  return list.flatMap((entry, index) => [...entry.getModels()].map((model) =>
    (provider ?? Object.keys(providers)[index]) === 'chatgpt' ? { ...model, provider: 'chatgpt' } : model))
    .filter((model) => model.input.includes('text'))
    .sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }));
}

export function validateModelId(id: string): string {
  const value = id.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)) {
    throw new Error('Enter a valid model ID from your provider.');
  }
  return value;
}

/** Newly released IDs can use an existing provider without waiting for an app release. */
export function resolveReadingModel(provider: string, id: string): Model<Api> {
  const modelId = validateModelId(id);
  const models = getReadingModels(provider);
  const known = models.find((model) => model.id === modelId);
  if (known) return known;
  const family = modelId.startsWith('claude-') ? modelId.split('-').slice(0, 2).join('-')
    : modelId.startsWith('gpt-') ? 'gpt-' : modelId.match(/^o\d/)?.[0];
  const template = models.find((model) => model.reasoning && (!family || model.id.startsWith(family)))
    ?? models.find((model) => model.reasoning) ?? models[0];
  if (!template) throw new Error(`No chat models are available for ${provider}.`);
  return {
    ...template, id: modelId, name: modelId,
    contextWindow: Math.min(template.contextWindow, 128_000),
    maxTokens: Math.min(template.maxTokens, 8_192),
  };
}

export function defaultReadingModel(): Model<Api> {
  return getReadingModels('anthropic').find((model) => model.id.startsWith('claude-sonnet-'))!;
}

type ListedModel = { id: string; display_name?: string; lifecycle?: string };
type ModelPage = { data: ListedModel[]; has_more?: boolean; last_id?: string };

/** Discover models over the network. Desktop Codex discovery uses its local catalogue. */
export async function discoverReadingModels(provider: ReadingProvider, apiKey: string, fetcher: typeof fetch): Promise<{ id: string; name: string }[]> {
  if (provider === 'chatgpt') {
    const response = await fetcher('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`ChatGPT model discovery failed (HTTP ${response.status}). Check your connection and plan access.`);
    const result = await response.json() as { models?: { slug: string; display_name: string; visibility: string }[] };
    if (!Array.isArray(result.models)) throw new Error('ChatGPT returned an invalid model catalogue.');
    return result.models.filter((model) => model.visibility === 'list')
      .map((model) => ({ id: validateModelId(model.slug), name: model.display_name || model.slug }));
  }
  if (provider === 'openai-codex') {
    throw new Error('Subscription model discovery for Codex uses the local model catalogue.');
  }
  if (apiKey.includes('sk-ant-oat')) {
    throw new Error('Subscription connections use the bundled catalogue. Enter a custom model ID for a newer release, or connect an API key to refresh from the provider.');
  }
  const endpoint = provider === 'anthropic' ? 'https://api.anthropic.com/v1/models?limit=100' : 'https://api.openai.com/v1/models';
  const headers: Record<string, string> = provider === 'anthropic'
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${apiKey}` };
  const models: { id: string; name: string }[] = [];
  const cursors = new Set<string>();
  let url = endpoint;
  for (let page = 0; page < 20; page++) {
    const response = await fetcher(url, { headers, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`Model discovery failed: HTTP ${response.status}. Check your API key and account access.`);
    const result = await response.json() as ModelPage;
    if (!Array.isArray(result.data)) throw new Error('The provider returned an invalid model catalogue.');
    for (const entry of result.data) {
      const isChat = provider === 'anthropic' ? entry.id.startsWith('claude-')
        : /^(gpt-|o\d)/.test(entry.id) && !/(audio|realtime|transcrib|tts|image|search|embedding|decisions)/.test(entry.id);
      if (isChat && entry.lifecycle !== 'retired') models.push({ id: validateModelId(entry.id), name: entry.display_name || entry.id });
    }
    if (!result.has_more) return [...new Map(models.map((model) => [model.id, model])).values()];
    if (!result.last_id || cursors.has(result.last_id)) throw new Error('The provider returned invalid catalogue pagination.');
    cursors.add(result.last_id);
    url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}after_id=${encodeURIComponent(result.last_id)}`;
  }
  throw new Error('The model catalogue exceeded the supported number of pages.');
}
