import { describe, expect, test } from 'bun:test';
import {
  buildFingerprintConclusion,
  buildSummaryText,
  conclusionLabel,
  extractDateSuffix,
  normalizeModelStem,
} from '../src/fingerprint-verdict';
import { ChannelCooldown, sendDesktopNotification } from '../src/desktop-notify';
import { readPolicy } from '../src/monitor-policy';
import { sendWebhook } from '../src/notify';
import { parseExternalKeys, stripSecrets } from '../src/secrets';
import { checkLatestVersion, isNewerSemver } from '../src/version-check';
import type { Job, TargetResult } from '../src/types';

function makeResult(targetModel: string, topModel: string): TargetResult {
  return {
    id: 'r1',
    target: { model: targetModel },
    api: 'chat_completions',
    state: 'completed',
    error: null,
    samples: [
      {
        state: 'complete',
        text: '1 2 3',
        raw_text: '1 2 3',
        count: 3,
        expected_count: 3,
        first_byte_ms: 400,
        response_model: topModel,
        response_id: 'id-1',
        error: null,
      },
    ],
    provenance: [],
    analysis: {
      decision: 'identified',
      used_outputs: 1,
      expected_count: 3,
      results: [
        {
          model: topModel,
          display_name: topModel,
          family: 'deepseek',
          family_name: 'DeepSeek',
          probability: 0.92,
          score: 3.8,
        },
        {
          model: 'deepseek-chat',
          display_name: 'deepseek-chat',
          family: 'deepseek',
          family_name: 'DeepSeek',
          probability: 0.08,
          score: 1.5,
        },
      ],
    } as unknown as TargetResult['analysis'],
  };
}

function makeJob(r: TargetResult, baseUrl = 'https://relay.example.com?key=secret123'): Job {
  return {
    id: 'j1',
    state: 'completed',
    createdAt: '2026-12-22T00:00:00.000Z',
    demo: false,
    external: { baseUrl, model: r.target.model },
    config: {
      api: 'chat_completions',
      effort: '',
      serviceTier: 'default',
      strict: false,
      sampleParallel: 1,
      targetParallel: 1,
      deadlineSeconds: 60,
      method: 'fingerprint',
      targets: [r.target],
    },
    challenges: [],
    results: [r],
    bank: { builtAt: '2026-12-22T00:00:00.000Z', sdk: '0.2.0' },
  };
}

describe('date-version suffix precision', () => {
  test('extracts YYYY-MM-DD, YYYYMMDD, and valid -MMDD suffixes only', () => {
    expect(extractDateSuffix('codex/gpt-5.1-2026-10-01')).toBe('20261001');
    expect(extractDateSuffix('claude-sonnet-4.6-20250514')).toBe('20250514');
    expect(extractDateSuffix('deepseek-v4.1-flash-1017')).toBe('1017');
    expect(extractDateSuffix('deepseek-v4.1-flash-1214')).toBe('1214');
    expect(extractDateSuffix('deepseek-v4.1-flash-9999')).toBeNull();
    expect(extractDateSuffix('gpt-6.3-astra')).toBeNull();
    expect(normalizeModelStem('deepseek-v4.1-flash-1017')).toBe('deepseek-v4.1-flash');
  });

  test('distinguishes dated-variant match, version-mismatch, and missing-date', () => {
    const bank = ['deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash-1214'];

    const datedMatch = buildFingerprintConclusion(
      makeResult('deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017'),
      bank,
    );
    expect(datedMatch?.kind).toBe('match');
    expect(datedMatch?.dateDetail).toBe('dated-variant');
    expect(conclusionLabel('match', 'zh-Hans', 'dated-variant')).toContain('日期版本');

    const diffDate = buildFingerprintConclusion(
      makeResult('deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash-1214'),
      bank,
    );
    expect(diffDate?.kind).toBe('version-mismatch');
    expect(diffDate?.dateDetail).toBe('version-diff');
    expect(diffDate?.cross).toBe('uncertain');
    expect(conclusionLabel('version-mismatch', 'zh-Hans')).toContain('版本差异');

    const undatedTop = buildFingerprintConclusion(
      makeResult('deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash'),
      bank,
    );
    expect(undatedTop?.kind).toBe('insufficient');
    expect(undatedTop?.dateDetail).toBe('missing-date');

    const r = makeResult('deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017');
    const summary = buildSummaryText(makeJob(r), r, datedMatch!, 'zh-Hans');
    expect(summary).toContain('?key=[redacted]');
    expect(summary).not.toContain('secret123');
  });
});

describe('secrets scrubbing & safe key parsing', () => {
  test('stripSecrets scrubs API keys, bearer tokens, and secret query params', () => {
    const msg =
      'Failed Authorization: Bearer sk-1234567890abcdef at https://api.test/v1?api_key=mytopsecret99 and AIzaSyD1234567890abcdef12345';
    const scrubbed = stripSecrets(msg, ['custom_secret_val']);
    expect(scrubbed).not.toContain('sk-1234567890abcdef');
    expect(scrubbed).not.toContain('mytopsecret99');
    expect(scrubbed).not.toContain('AIzaSyD1234567890abcdef12345');
    expect(scrubbed).toContain('[redacted]');
    expect(stripSecrets('leaked custom_secret_val!', ['custom_secret_val'])).toBe(
      'leaked [redacted]!',
    );
  });

  test('parseExternalKeys preserves trailing = padding and Bearer prefix', () => {
    const raw = [
      'abc123def==',
      'Bearer key=with=equals==',
      'teamA=sk-test-123456',
      '# comment line',
    ].join('\n');
    const strict = parseExternalKeys(raw, false);
    expect(strict).toEqual([
      { apiKey: 'abc123def==' },
      { apiKey: 'key=with=equals==' },
      { apiKey: 'teamA=sk-test-123456' },
    ]);
    const labeled = parseExternalKeys(raw, true);
    expect(labeled[2]).toEqual({ label: 'teamA', apiKey: 'sk-test-123456' });
  });

  test('sendWebhook scrubs secrets from outbound text body', async () => {
    let sentBody = '';
    const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sentBody = String(init?.body ?? '');
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const res = await sendWebhook(
      'https://example.com/hook',
      { title: 'Alert', body: 'Bad key sk-abcdefgh12345678' },
      fakeFetch,
    );
    expect(res.ok).toBe(true);
    expect(sentBody).not.toContain('sk-abcdefgh12345678');
    expect(sentBody).toContain('[redacted]');
  });
});

describe('desktop notifications & independent channel cooldown', () => {
  test('readPolicy validates desktopNotify flag with false default', () => {
    expect(readPolicy({}).desktopNotify).toBe(false);
    expect(readPolicy({ desktopNotify: true }).desktopNotify).toBe(true);
    expect(() => readPolicy({ desktopNotify: 'yes' })).toThrow();
  });

  test('sendDesktopNotification uses safe argv/EncodedCommand across platforms', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const runner = async (file: string, args: string[]) => {
      calls.push({ file, args });
      return { ok: true };
    };
    await sendDesktopNotification(
      { title: 'Test <A&B>', body: 'Key sk-1234567890abcdef' },
      { platform: 'win32', runner },
    );
    await sendDesktopNotification(
      { title: 'Title "quoted"', body: 'Body' },
      { platform: 'darwin', runner },
    );
    await sendDesktopNotification({ title: 'Title', body: 'Body' }, { platform: 'linux', runner });
    expect(calls[0].file).toBe('powershell.exe');
    expect(calls[0].args).toContain('-EncodedCommand');
    const decoded = Buffer.from(calls[0].args.at(-1)!, 'base64').toString('utf16le');
    expect(decoded).toContain('&lt;A&amp;B&gt;');
    expect(decoded).not.toContain('sk-1234567890abcdef');
    expect(calls[1].file).toBe('osascript');
    expect(calls[1].args.at(-2)).toBe('Title "quoted"');
    expect(calls[2].file).toBe('notify-send');
  });

  test('ChannelCooldown retries failures in 30s and tracks channels independently', () => {
    const cd = new ChannelCooldown(600_000, 30_000);
    expect(cd.eligible('webhook', 'acc1', 'degraded', 0)).toBe(true);
    expect(cd.eligible('desktop', 'acc1', 'degraded', 0)).toBe(true);

    cd.record('webhook', 'acc1', 'degraded', false, 1_000);
    cd.record('desktop', 'acc1', 'degraded', true, 1_000);

    expect(cd.eligible('webhook', 'acc1', 'degraded', 20_000)).toBe(false);
    expect(cd.eligible('webhook', 'acc1', 'degraded', 31_000)).toBe(true);
    expect(cd.eligible('desktop', 'acc1', 'degraded', 31_000)).toBe(false);
    expect(cd.eligible('desktop', 'acc1', 'degraded', 601_000)).toBe(true);
  });
});

describe('version check', () => {
  test('compares semver cleanly and returns allowlisted URLs only', async () => {
    expect(isNewerSemver('2.0.0', '2.1.0')).toBe(true);
    expect(isNewerSemver('2.0.0', '2.0.0')).toBe(false);
    expect(isNewerSemver('2.1.0', '2.0.9')).toBe(false);

    const fakeFetch = (async () =>
      new Response(JSON.stringify({ version: '2.1.0' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
    const res = await checkLatestVersion('2.0.0', fakeFetch);
    expect(res.hasUpdate).toBe(true);
    expect(res.latest).toBe('2.1.0');
    expect(res.url).toBe('https://www.npmjs.com/package/magpie-model-fingerprint');
  });
});
