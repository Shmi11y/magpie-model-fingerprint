import { isNewerSemver } from './version-check';

export interface HeaderPreset {
  id: string;
  name: string;
  version: string;
  scope: 'agent' | 'openai' | 'openrouter' | 'cline';
  headers: Readonly<Record<string, string>>;
  sources: readonly string[];
}

/** Client identity snapshots, not complete SDK or authentication configurations. */
export const headerPresets: readonly HeaderPreset[] = [
  {
    id: 'codex-cli',
    name: 'Codex CLI',
    version: '0.180.0',
    scope: 'agent',
    headers: {
      'User-Agent': 'codex_cli_rs/0.180.0',
      originator: 'codex_cli_rs',
    },
    sources: [
      'https://registry.npmjs.org/@openai/codex/latest',
      'https://github.com/openai/codex/blob/d32063f96c2dff1dc96af839b3952abb6acfeda4/codex-rs/login/src/auth/default_client.rs',
    ],
  },
  {
    id: 'claude-code',
    name: 'Claude Code (headless)',
    version: '2.1.358',
    scope: 'agent',
    headers: {
      'User-Agent': 'claude-cli/2.1.358 (external, sdk-cli)',
      'x-app': 'cli',
    },
    sources: [
      'https://registry.npmjs.org/@anthropic-ai/claude-code/latest',
      'https://code.claude.com/docs/en/llm-gateway-protocol',
    ],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    version: '1.19.6',
    scope: 'openai',
    headers: {
      'User-Agent': 'opencode/1.19.6',
      originator: 'opencode',
    },
    sources: [
      'https://registry.npmjs.org/opencode-ai/latest',
      'https://github.com/anomalyco/opencode/blob/f4e363c8295fa90a03dddc451882fffe8fbce357/packages/opencode/src/plugin/openai/codex.ts',
    ],
  },
  {
    id: 'cline',
    name: 'Cline',
    version: '4.1.26',
    scope: 'cline',
    headers: {
      'User-Agent': 'Cline/4.1.26',
      'HTTP-Referer': 'https://cline.bot',
      'X-Title': 'Cline',
    },
    sources: [
      'https://github.com/cline/cline/blob/4cdfb19a5e897b9e75827cbb4f280f322e27e44a/sdk/packages/llms/src/providers/request-headers.ts',
      'https://github.com/cline/cline/blob/4cdfb19a5e897b9e75827cbb4f280f322e27e44a/apps/vscode/src/sdk/cline-session-factory.ts',
    ],
  },
  {
    id: 'roo-code',
    name: 'Roo Code',
    version: '3.53.0',
    scope: 'openrouter',
    headers: {
      'User-Agent': 'RooCode/3.53.0',
      'HTTP-Referer': 'https://github.com/RooVetGit/Roo-Cline',
      'X-Title': 'Roo Code',
    },
    sources: [
      'https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/src/api/providers/constants.ts',
      'https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/src/api/providers/openrouter.ts',
    ],
  },
];

export const HEADER_PRESET_IDS = new Set(headerPresets.map((p) => p.id));

const SAFE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,32})?$/;

const SYNC_PACKAGES: ReadonlyArray<{ id: string; url: string }> = [
  { id: 'codex-cli', url: 'https://registry.npmjs.org/@openai/codex/latest' },
  { id: 'claude-code', url: 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest' },
  { id: 'opencode', url: 'https://registry.npmjs.org/opencode-ai/latest' },
];

export function resolveHeaderPresets(
  versionOverrides: Partial<Record<string, string>> = {},
): HeaderPreset[] {
  return headerPresets.map((preset) => {
    const next = versionOverrides[preset.id]?.trim();
    if (!next || !SAFE_VERSION.test(next) || !isNewerSemver(preset.version, next)) {
      return preset;
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(preset.headers)) {
      headers[k] = v.replaceAll(preset.version, next);
    }
    return { ...preset, version: next, headers };
  });
}

export function headersForPreset(
  id: string | undefined,
  presets: readonly HeaderPreset[] = headerPresets,
): Record<string, string> {
  if (!id) return {};
  const hit = presets.find((p) => p.id === id);
  return hit ? { ...hit.headers } : {};
}

export async function syncClientPresetVersions(
  fetchImpl: typeof fetch = fetch,
): Promise<{ presets: HeaderPreset[]; syncedAt: string; errors: Record<string, string> }> {
  const overrides: Partial<Record<string, string>> = {};
  const errors: Record<string, string> = {};
  await Promise.all(
    SYNC_PACKAGES.map(async ({ id, url }) => {
      try {
        const res = await fetchImpl(url, {
          headers: { accept: 'application/json', 'cache-control': 'no-cache' },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          errors[id] = `HTTP ${res.status}`;
          return;
        }
        const data = (await res.json()) as { version?: unknown };
        const ver = typeof data?.version === 'string' ? data.version.trim() : '';
        if (ver && SAFE_VERSION.test(ver)) overrides[id] = ver;
      } catch (e) {
        errors[id] = e instanceof Error ? e.message.slice(0, 120) : 'Network error';
      }
    }),
  );
  return {
    presets: resolveHeaderPresets(overrides),
    syncedAt: new Date().toISOString(),
    errors,
  };
}

export function presetHeaderText(preset: HeaderPreset): string {
  return Object.entries(preset.headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join('\n');
}

export function sameHeaderMap(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const norm = (map: Readonly<Record<string, string>>) => {
    const out = new Map<string, string>();
    for (const [k, v] of Object.entries(map)) {
      const key = k.trim().toLowerCase();
      if (key) out.set(key, v.trim());
    }
    return out;
  };
  const na = norm(a);
  const nb = norm(b);
  if (na.size !== nb.size) return false;
  for (const [k, v] of na) {
    if (nb.get(k) !== v) return false;
  }
  return true;
}

export function headersCoverNames(
  headers: Readonly<Record<string, string>> | undefined,
  names: readonly string[] | undefined,
): boolean {
  if (!names?.length) return true;
  if (!headers) return false;
  const available = new Set(Object.keys(headers).map((k) => k.trim().toLowerCase()));
  return names.every((n) => available.has(n.trim().toLowerCase()));
}

export type RerunPlan =
  | { mode: 'direct'; headerPreset?: string; headers?: Record<string, string> }
  | { mode: 'load'; reason: 'temp-headers' | 'external-key' };

export function resolveRerunPlan(
  job: {
    config: { headerNames?: string[]; headerPreset?: string };
    external?: { baseUrl: string; model: string };
    preset?: { id: string };
  },
  ctx: {
    extKey?: string;
    sessionHeaders?: Record<string, string>;
    monitorCustomHeaders?: Record<string, string>;
    monitorPresetId?: string;
  },
): RerunPlan {
  if (job.external && !ctx.extKey?.trim()) {
    return { mode: 'load', reason: 'external-key' };
  }
  const preset = job.config.headerPreset?.trim();
  if (preset && HEADER_PRESET_IDS.has(preset)) {
    return { mode: 'direct', headerPreset: preset };
  }
  const names = job.config.headerNames;
  if (!names?.length) {
    return { mode: 'direct' };
  }
  if (ctx.sessionHeaders && headersCoverNames(ctx.sessionHeaders, names)) {
    return { mode: 'direct', headers: ctx.sessionHeaders };
  }
  if (
    ctx.monitorPresetId &&
    job.preset?.id === ctx.monitorPresetId &&
    ctx.monitorCustomHeaders &&
    headersCoverNames(ctx.monitorCustomHeaders, names)
  ) {
    return { mode: 'direct', headers: ctx.monitorCustomHeaders };
  }
  return { mode: 'load', reason: 'temp-headers' };
}
