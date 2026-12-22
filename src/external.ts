import type { Account, Api, Model } from './types';

/** A direct OpenAI/Anthropic-compatible endpoint tested outside Magpie's routing. */
export interface ExternalTarget {
  baseUrl: string;
  apiKey: string;
  model: string;
  api?: Api | 'auto';
}

/** The in-memory route a sample ticket forwards to. The key is never persisted. */
export interface ExternalRoute {
  url: string;
  apiKey: string;
  model: string;
}

export const EXTERNAL_PROVIDER = 'external';

export function normalizeExternalBase(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('Base URL must be a valid http(s) URL.');
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('Base URL must use http or https.');
  if (url.username || url.password) throw new Error('Put the API key in its own field, not in the URL.');
  url.search = '';
  url.hash = '';
  let path = url.pathname.replace(/\/+$/, '');
  path = path.replace(/\/(chat\/completions|responses|messages|models)$/i, '');
  if (!path) path = '/v1';
  return `${url.origin}${path}`;
}

export function guessExternalApi(base: string): Api {
  return /anthropic|claude/i.test(base) ? 'messages' : 'chat_completions';
}

export function parseExternal(input: unknown): {
  route: ExternalRoute;
  api: Api;
  cat: { models: Model[]; accounts: Account[] };
} {
  const x = input as Partial<ExternalTarget> | null;
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('Invalid external endpoint.');
  const base = normalizeExternalBase(typeof x.baseUrl === 'string' ? x.baseUrl : '');
  const apiKey = typeof x.apiKey === 'string' ? x.apiKey.trim() : '';
  if (!apiKey) throw new Error('API key is required.');
  if (apiKey.length > 1024 || /[\r\n\s]/.test(apiKey)) throw new Error('API key is malformed.');
  const model = typeof x.model === 'string' ? x.model.trim() : '';
  if (!model) throw new Error('Model ID is required.');
  if (model.length > 200 || /\s/.test(model)) throw new Error('Model ID is malformed.');
  const api: Api =
    x.api === 'responses' || x.api === 'chat_completions' || x.api === 'messages'
      ? x.api
      : guessExternalApi(base);
  return {
    route: { url: base, apiKey, model },
    api,
    cat: {
      models: [
        {
          id: `${EXTERNAL_PROVIDER}/${model}`,
          name: model,
          provider: EXTERNAL_PROVIDER,
          efforts: [],
          nativeEndpoints: [api],
        },
      ],
      accounts: [],
    },
  };
}

/** Whether a reference bank lists the model, comparing the last path segment case-insensitively. */
export function bankHasModel(bankModels: readonly string[] | undefined, model: string) {
  if (!bankModels?.length || !model) return undefined;
  const id = (s: string) => s.trim().toLowerCase().split('/').at(-1);
  const want = id(model);
  return bankModels.some((m) => id(m) === want);
}
