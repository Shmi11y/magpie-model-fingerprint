import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  headerPresets,
  headersForPreset,
  resolveHeaderPresets,
  syncClientPresetVersions,
} from '../src/header-presets';
import { readPolicy } from '../src/monitor-policy';
import { changesFor, latestChecks, monitorTargets, pairKey } from '../src/account-monitor';
import { addAccountVerdicts, assessAccount } from '../src/verdict';
import { ACCOUNT_MONITOR_ID, type Account, type Job, type Model, type Preset } from '../src/types';
import { demoHistory } from '../src/demo';
import { MonitorSettings } from '../web/monitor-settings';
import { ProviderPicker } from '../web/provider-picker';
import { HeaderPresetPicker } from '../web/HeaderPresetPicker';
import { AccountVerdicts } from '../web/account-verdict';

describe('v2.2.2 relay header presets, API-provider auto-monitor, and empty-model guidance', () => {
  test('header presets default to latest Codex CLI 0.180.0 and syncClientPresetVersions upgrades cleanly without downgrades', async () => {
    const codex = headerPresets.find((p) => p.id === 'codex-cli')!;
    expect(codex.version).toBe('0.180.0');
    expect(codex.headers['User-Agent']).toBe('codex_cli_rs/0.180.0');

    // Never downgrade or accept malformed versions
    const rejected = resolveHeaderPresets({ 'codex-cli': '0.100.0', 'claude-code': 'bad;ver' });
    expect(rejected.find((p) => p.id === 'codex-cli')?.version).toBe('0.180.0');
    expect(rejected.find((p) => p.id === 'claude-code')?.version).toBe('2.1.358');

    // Syncs newer versions cleanly
    const mockFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('@openai/codex')) return new Response(JSON.stringify({ version: '0.185.0' }));
      if (s.includes('@anthropic-ai/claude-code'))
        return new Response(JSON.stringify({ version: '2.2.10' }));
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const synced = await syncClientPresetVersions(mockFetch);
    expect(synced.presets.find((p) => p.id === 'codex-cli')?.headers['User-Agent']).toBe(
      'codex_cli_rs/0.185.0',
    );
    expect(synced.presets.find((p) => p.id === 'claude-code')?.headers['User-Agent']).toBe(
      'claude-cli/2.2.10 (external, sdk-cli)',
    );
    expect(synced.errors.opencode).toBe('HTTP 404');
    expect(headersForPreset('codex-cli', synced.presets)).toEqual({
      'User-Agent': 'codex_cli_rs/0.185.0',
      originator: 'codex_cli_rs',
    });
  });

  test('readPolicy validates headerPreset and safe customHeaders while blocking credentials', () => {
    const ok = readPolicy({
      headerPreset: 'codex-cli',
      customHeaders: { 'User-Agent': 'codex_cli_rs/0.181.0', originator: 'codex_cli_rs' },
    });
    expect(ok.headerPreset).toBe('codex-cli');
    expect(ok.customHeaders).toEqual({
      'user-agent': 'codex_cli_rs/0.181.0',
      originator: 'codex_cli_rs',
    });

    expect(() => readPolicy({ headerPreset: 'nonexistent-preset' })).toThrow();
    expect(() => readPolicy({ customHeaders: { Authorization: 'Bearer sk-123' } })).toThrow();
    expect(() => readPolicy({ customHeaders: { 'X-API-Key': 'sk-123' } })).toThrow();
  });

  test('scheduled API-provider monitor runs produce verdicts, latestChecks, and degradation changes', () => {
    const apiModel: Model = {
      id: 'ker/gpt-6.3-astra',
      name: 'GPT-6.3 Astra',
      provider: 'ker',
      efforts: [],
      nativeEndpoints: ['/v1/responses'],
    };
    const targets = monitorTargets([apiModel.id], [apiModel], []);
    expect(targets).toEqual([{ model: 'ker/gpt-6.3-astra' }]);

    const [normalDemo, degradedDemo] = demoHistory().results;
    const makeApiMonitorJob = (id: string, createdAt: string, degraded: boolean): Job => {
      const base = degraded ? degradedDemo : normalDemo;
      return {
        ...demoHistory(),
        id,
        createdAt,
        preset: { id: ACCOUNT_MONITOR_ID, name: 'Account monitoring' },
        results: [
          {
            ...base,
            id: `${id}-r0`,
            target: { model: 'ker/gpt-6.3-astra' },
            verdict: undefined,
            sampleLeaders: degraded ? ['gpt-5.6-luna', 'gpt-5.6-luna', 'gpt-5.6-luna'] : ['gpt-6.3-astra', 'gpt-6.3-astra', 'gpt-6.3-astra'],
            referenceFound: true,
          },
        ],
      };
    };

    const j1 = makeApiMonitorJob('j-api-1', '2026-12-29T10:00:00Z', false);
    const j2 = makeApiMonitorJob('j-api-2', '2026-12-30T10:00:00Z', true);
    // Unpinned manual assessAccount stays undefined for backwards compatibility
    expect(assessAccount(j1.results[0])).toBeUndefined();
    addAccountVerdicts(j1);
    addAccountVerdicts(j2);
    expect(j1.results[0].verdict?.automatic).toBe('normal');
    expect(j2.results[0].verdict?.automatic).toBe('degraded');

    const latest = latestChecks([j2, j1]);
    expect(latest.get(pairKey({ model: 'ker/gpt-6.3-astra' }))?.id).toBe('j-api-2-r0');

    const changes = changesFor(j2, [j1]);
    expect(changes).toEqual([{ resultId: 'j-api-2-r0', from: 'normal', to: 'degraded' }]);
  });

  test('MonitorSettings lists API providers, AccountVerdicts shows empty-model guide, and HeaderPresetPicker renders Codex 0.180.0', () => {
    const apiModels: Model[] = [
      {
        id: 'ker/gpt-6.3-astra',
        name: 'GPT-6.3 Astra',
        provider: 'ker',
        efforts: [],
        nativeEndpoints: ['/v1/responses'],
      },
    ];
    const monitor: Preset = {
      id: ACCOUNT_MONITOR_ID,
      name: 'Account monitoring',
      intervalMinutes: 300,
      nextRunAt: Date.now() + 60000,
      monitorModels: ['ker/gpt-6.3-astra'],
      config: {
        targets: [],
        api: 'auto',
        effort: '',
        serviceTier: 'default',
        strict: false,
        targetParallel: 1,
        sampleParallel: 1,
        deadlineSeconds: 300,
      },
    };
    const monHtml = renderToStaticMarkup(
      <MonitorSettings
        accounts={[]}
        models={apiModels}
        monitor={monitor}
        running={false}
        ready
        locale="zh-Hans"
        onAction={async () => true}
      />,
    );
    const pickerHtml = renderToStaticMarkup(
      <ProviderPicker
        accounts={[]}
        apiModels={apiModels}
        locale="zh-Hans"
        value="ker"
        onChange={() => {}}
      />,
    );
    expect(pickerHtml).toContain('ker · API 供应商');
    expect(monHtml).toContain('ker · GPT-6.3 Astra');
    expect(monHtml).toContain('覆盖 1 个 API 模型');
    expect(monHtml).toContain('1 API 模型');

    const codexOnlyAccounts: Account[] = [{ id: 'a@codex.test', name: 'Team 1', provider: 'codex' }];
    const ovHtml = renderToStaticMarkup(
      <AccountVerdicts
        provider="codex"
        accounts={codexOnlyAccounts}
        availableModels={apiModels}
        monitoredModels={[]}
        jobs={[]}
        locale="zh-Hans"
        onProviderChange={() => {}}
        onChange={async () => {}}
        renderDetails={() => null}
      />,
    );
    expect(ovHtml).toContain('Magpie 网关暂未暴露 codex 的模型');

    const hpHtml = renderToStaticMarkup(
      <HeaderPresetPicker
        locale="zh-Hans"
        presetId="codex-cli"
        headerText="User-Agent: codex_cli_rs/0.180.0"
        onSelectPreset={() => {}}
        onChangeText={() => {}}
        onSyncLatest={async () => null}
      />,
    );
    expect(hpHtml).toContain('Codex CLI · v0.180.0');
    expect(hpHtml).toContain('同步最新版');
  });
});
