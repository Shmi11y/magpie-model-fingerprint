import { expect, test } from 'bun:test';
import {
  bankHasModel,
  guessExternalApi,
  normalizeExternalBase,
  parseExternal,
} from '../src/external';
import pkg from '../package.json';

test('normalizeExternalBase cleans trailing paths and rejects credentials or non-http URLs', () => {
  expect(normalizeExternalBase('https://api.example.com')).toBe('https://api.example.com/v1');
  expect(normalizeExternalBase('https://api.example.com/v1/chat/completions')).toBe(
    'https://api.example.com/v1',
  );
  expect(normalizeExternalBase('https://api.example.com/custom/v1/responses/')).toBe(
    'https://api.example.com/custom/v1',
  );
  expect(() => normalizeExternalBase('ftp://api.example.com')).toThrow();
  expect(() => normalizeExternalBase('https://user:pass@api.example.com/v1')).toThrow();
});

test('parseExternal infers protocol and validates key/model', () => {
  expect(guessExternalApi('https://api.anthropic.com/v1')).toBe('messages');
  expect(guessExternalApi('https://api.openai.com/v1')).toBe('chat_completions');

  const parsed = parseExternal({
    baseUrl: 'https://relay.example.com/v1/chat/completions',
    apiKey: 'sk-test-123',
    model: 'gpt-5',
    api: 'auto',
  });
  expect(parsed.route).toEqual({
    url: 'https://relay.example.com/v1',
    apiKey: 'sk-test-123',
    model: 'gpt-5',
  });
  expect(parsed.api).toBe('chat_completions');
  expect(parsed.cat.models[0].id).toBe('external/gpt-5');

  expect(() => parseExternal({ baseUrl: 'https://x.com/v1', apiKey: '', model: 'm' })).toThrow();
  expect(() =>
    parseExternal({ baseUrl: 'https://x.com/v1', apiKey: 'sk-bad key', model: 'm' }),
  ).toThrow();
});

test('bankHasModel matches model id case-insensitively by last segment', () => {
  const list = ['claude-sonnet-4.6', 'gpt-5.1'];
  expect(bankHasModel(list, 'openai/GPT-5.1')).toBe(true);
  expect(bankHasModel(list, 'external/unknown-model')).toBe(false);
  expect(bankHasModel([], 'gpt-5.1')).toBeUndefined();
});

test('package.json defines Magpie Discover display name and multilingual summary', () => {
  expect(pkg.magpie.name).toBe('模型指纹 Model Fingerprint');
  expect(pkg.magpie.summary.zh).toBeTruthy();
  expect(pkg.magpie.summary.en).toBeTruthy();
});
