import { expect, test } from 'bun:test';
import {
  headerPresets,
  headersCoverNames,
  presetHeaderText,
  resolveRerunPlan,
  sameHeaderMap,
} from '../src/header-presets';
import { parseRequestHeaders } from '../src/request-headers';

test('every client preset produces valid, bounded inference headers with source provenance', () => {
  for (const id of ['codex-cli', 'claude-code', 'opencode', 'cline', 'roo-code'])
    expect(headerPresets.some((preset) => preset.id === id)).toBe(true);
  expect(new Set(headerPresets.map((preset) => preset.id)).size).toBe(headerPresets.length);
  for (const preset of headerPresets) {
    const headers = parseRequestHeaders(presetHeaderText(preset));
    expect(Object.keys(headers).length).toBeGreaterThan(0);
    expect(headers).toEqual(
      Object.fromEntries(
        Object.entries(preset.headers).map(([name, value]) => [name.toLowerCase(), value]),
      ),
    );
    expect(preset.name).toBeTruthy();
    expect(preset.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(preset.sources.length).toBeGreaterThan(0);
    for (const source of preset.sources) expect(new URL(source).protocol).toBe('https:');
  }
});

test('identity presets exclude ephemeral sessions, SDK runtime claims and protocol feature opt-ins', () => {
  for (const preset of headerPresets) {
    const names = Object.keys(parseRequestHeaders(presetHeaderText(preset)));
    for (const name of names) {
      expect(name).not.toMatch(/session|request-id|trace|^x-stainless-/);
      expect(name).not.toBe('anthropic-beta');
      expect(name).not.toBe('openai-beta');
    }
  }
});

test('sameHeaderMap & headersCoverNames match case-insensitively', () => {
  expect(
    sameHeaderMap(
      { 'User-Agent': 'codex_cli_rs/0.180.0', originator: 'codex_cli_rs' },
      { 'user-agent': 'codex_cli_rs/0.180.0', ORIGINATOR: 'codex_cli_rs' },
    ),
  ).toBe(true);
  expect(
    sameHeaderMap(
      { 'User-Agent': 'codex_cli_rs/0.180.0' },
      { 'User-Agent': 'codex_cli_rs/0.180.0', originator: 'codex_cli_rs' },
    ),
  ).toBe(false);
  expect(headersCoverNames({ 'user-agent': 'a', 'x-custom': 'b' }, ['User-Agent'])).toBe(true);
  expect(headersCoverNames({ 'user-agent': 'a' }, ['user-agent', 'originator'])).toBe(false);
  expect(headersCoverNames(undefined, undefined)).toBe(true);
});

test('resolveRerunPlan restores one-click rerun for presets, in-memory headers, and legacy fallbacks (FP-6SQR-VAYA)', () => {
  // 1. Plain job with no headers -> direct rerun
  expect(resolveRerunPlan({ config: {} }, {})).toEqual({ mode: 'direct' });

  // 2. Built-in headerPreset (e.g. codex-cli) -> direct rerun even across page reloads
  expect(
    resolveRerunPlan(
      { config: { headerNames: ['user-agent', 'originator'], headerPreset: 'codex-cli' } },
      { sessionHeaders: {} },
    ),
  ).toEqual({ mode: 'direct', headerPreset: 'codex-cli' });

  // 3. Custom temporary headers still in current session -> direct rerun with session headers
  const sessionHeaders = { 'user-agent': 'custom/1.0', 'x-tenant': 'dev' };
  expect(
    resolveRerunPlan(
      { config: { headerNames: ['user-agent', 'x-tenant'] } },
      { sessionHeaders },
    ),
  ).toEqual({ mode: 'direct', headers: sessionHeaders });

  // 4. Legacy v2.3.0 / reloaded custom headers not in memory -> load into form instead of hiding button
  expect(
    resolveRerunPlan(
      { config: { headerNames: ['user-agent', 'originator'] } },
      { sessionHeaders: {} },
    ),
  ).toEqual({ mode: 'load', reason: 'temp-headers' });

  // 5. Unknown/forged headerPreset falls back safely to temp-headers check
  expect(
    resolveRerunPlan(
      { config: { headerNames: ['user-agent'], headerPreset: 'unknown-preset' } },
      { sessionHeaders: {} },
    ),
  ).toEqual({ mode: 'load', reason: 'temp-headers' });

  // 6. Auto-monitor customHeaders -> direct rerun
  const monitorCustomHeaders = { 'user-agent': 'mon/2.0' };
  expect(
    resolveRerunPlan(
      { config: { headerNames: ['user-agent'] }, preset: { id: 'account-monitor' } },
      { monitorCustomHeaders, monitorPresetId: 'account-monitor' },
    ),
  ).toEqual({ mode: 'direct', headers: monitorCustomHeaders });

  // 7. External relay without API key -> load; with API key + preset -> direct rerun
  expect(
    resolveRerunPlan(
      {
        config: { headerNames: ['user-agent', 'originator'], headerPreset: 'codex-cli' },
        external: { baseUrl: 'https://relay.example/v1', model: 'gpt-6.3-astra' },
      },
      { extKey: '' },
    ),
  ).toEqual({ mode: 'load', reason: 'external-key' });
  expect(
    resolveRerunPlan(
      {
        config: { headerNames: ['user-agent', 'originator'], headerPreset: 'codex-cli' },
        external: { baseUrl: 'https://relay.example/v1', model: 'gpt-6.3-astra' },
      },
      { extKey: 'sk-live' },
    ),
  ).toEqual({ mode: 'direct', headerPreset: 'codex-cli' });
});
