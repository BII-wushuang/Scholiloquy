import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { getReadingModels, type ReadingProvider } from '@/services/pi/models';

export interface CatalogEntry { provider: ReadingProvider; id: string; name: string }
interface CatalogState {
  additions: CatalogEntry[];
  addModels: (models: CatalogEntry[]) => void;
  replaceChatGptModels: (models: { id: string; name: string }[]) => void;
}

/** Only model identifiers and labels are persisted here; never credentials. */
export const useModelCatalogStore = create<CatalogState>()(persist((set) => ({
  additions: [],
  addModels: (models) => set((state) => ({
    additions: [...new Map([...state.additions, ...models].map((model) => [`${model.provider}:${model.id}`, model])).values()],
  })),
  replaceChatGptModels: (models) => set((state) => ({
    additions: [...state.additions.filter((model) => model.provider !== 'chatgpt'),
      ...models.map((model) => ({ ...model, provider: 'chatgpt' as const }))],
  })),
}), { name: 'marginalia-model-catalog' }));

export function mergeCatalog(additions: CatalogEntry[], codexModels: Pick<CatalogEntry, 'id' | 'name'>[] | null = null): CatalogEntry[] {
  const bundled = getReadingModels().map((model) => ({ provider: model.provider as ReadingProvider, id: model.id, name: model.name }));
  const base = bundled.filter((model) => model.provider !== 'chatgpt' && (codexModels === null || model.provider !== 'openai-codex'));
  const local = (codexModels ?? []).map((model) => ({ ...model, provider: 'openai-codex' as const }));
  const entries = new Map([...base, ...local].map((model) => [`${model.provider}:${model.id}`, model]));
  for (const model of additions) {
    const key = `${model.provider}:${model.id}`;
    if (model.provider !== 'openai-codex' || !entries.has(key)) entries.set(key, model);
  }
  return [...entries.values()];
}
