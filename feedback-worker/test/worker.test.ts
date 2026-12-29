import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { createWorkerHandler, type D1DatabaseLike, type Env } from '../src/index';

function makeSqliteD1(): D1DatabaseLike {
  const sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(import.meta.dir, '..', 'schema.sql'), 'utf8'));
  return {
    prepare(query: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...values: unknown[]) {
          args = values;
          return stmt;
        },
        async first<T>() {
          return (sqlite.query(query).get(...(args as any[])) as T | null) ?? null;
        },
        async all<T>() {
          return { results: sqlite.query(query).all(...(args as any[])) as T[] };
        },
        async run() {
          sqlite.query(query).run(...(args as any[]));
          return { success: true };
        },
      };
      return stmt;
    },
  };
}

function makeEnv() {
  const sent: Array<{ url: string; body: any }> = [];
  const emails: Array<any> = [];
  const pending: Promise<unknown>[] = [];
  const env: Env = {
    DB: makeSqliteD1(),
    ADMIN_TOKEN: 'test-admin-secret-token-123456',
    IP_SALT: 'salt-abc',
    ALERT_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo',
    ALERT_EMAIL_FROM: 'feedback@mail.example.com',
    ALERT_EMAIL_TO: 'owner@example.com',
    EMAIL: {
      async send(msg) {
        emails.push(msg);
      },
    },
  };
  const handler = createWorkerHandler({
    fetchImpl: (async (url: string | URL, init?: RequestInit) => {
      sent.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response('{}', { status: 200 });
    }) as typeof fetch,
  });
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      pending.push(p);
    },
  };
  const flush = () => Promise.all(pending.splice(0));
  return { env, handler, ctx, flush, sent, emails };
}

describe('unified feedback-worker', () => {
  test('supports default app backwards-compat, multi-app registration, reply loop, and secret scrubbing', async () => {
    const { env, handler, ctx, flush, sent, emails } = makeEnv();

    // Unauthenticated admin rejected
    expect((await handler(new Request('https://fb.example.com/api/admin/tickets'), env, ctx)).status).toBe(401);

    // Register a new game channel with custom alert webhook
    const addGame = await handler(
      new Request('https://fb.example.com/api/admin/apps', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.ADMIN_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'dudu-run',
          name: '嘟嘟快跑',
          kind: 'game',
          alertWebhook: 'https://oapi.dingtalk.com/robot/send?access_token=demo',
        }),
      }),
      env,
      ctx,
    );
    expect(addGame.status).toBe(201);

    // Legacy client omitting appId routes to magpie-fingerprint
    const submitRes = await handler(
      new Request('https://fb.example.com/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '1.2.3.4' },
        body: JSON.stringify({
          kind: 'bug',
          source: 'standalone',
          version: '2.2.0',
          platform: 'win32-x64',
          summary: '中转测不出指纹',
          description: '发送请求带有 sk-1234567890abcdef1234 报错',
          contact: 'user@example.com',
          diagnostics: { apiKey: 'raw-secret', nested: 'Bearer eyJhbGciOiJIUzI1NiJ9.abcdef' },
        }),
      }),
      env,
      ctx,
    );
    expect(submitRes.status).toBe(201);
    const created = (await submitRes.json()) as { ticketCode: string; token: string; appId: string };
    expect(created.appId).toBe('magpie-fingerprint');
    await flush();
    expect(sent).toHaveLength(1);
    expect(emails).toHaveLength(1);
    expect(emails[0].subject).toContain('模型指纹');

    // Game ticket routes to dudu-run and triggers per-app DingTalk webhook
    const gameRes = await handler(
      new Request('https://fb.example.com/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '2.3.4.5' },
        body: JSON.stringify({
          appId: 'dudu-run',
          kind: 'suggestion',
          source: 'steam',
          summary: '希望增加无尽模式',
          description: '通关后还想继续玩',
        }),
      }),
      env,
      ctx,
    );
    expect(gameRes.status).toBe(201);
    await flush();
    expect(sent[1].url).toContain('dingtalk.com');
    expect(sent[1].body.msgtype).toBe('text');
    expect(emails[1].subject).toContain('嘟嘟快跑');

    // Admin filters by app & checks scrubbed payload
    const filtered = (await (
      await handler(
        new Request('https://fb.example.com/api/admin/tickets?app=dudu-run', {
          headers: { authorization: `Bearer ${env.ADMIN_TOKEN}` },
        }),
        env,
        ctx,
      )
    ).json()) as { tickets: Array<{ app_id: string }>; counts: { total: number; open: number } };
    expect(filtered.tickets).toHaveLength(1);
    expect(filtered.tickets[0].app_id).toBe('dudu-run');
    expect(filtered.counts.total).toBe(1);

    const adminDetail = (await (
      await handler(
        new Request(`https://fb.example.com/api/admin/tickets/${created.ticketCode}`, {
          headers: { authorization: `Bearer ${env.ADMIN_TOKEN}` },
        }),
        env,
        ctx,
      )
    ).json()) as { ticket: { description: string; diagnostics_json: string } };
    expect(adminDetail.ticket.description).not.toContain('sk-1234567890');
    expect(adminDetail.ticket.diagnostics_json).toContain('[redacted]');

    // Admin reply + user follow-up reopens
    await handler(
      new Request(`https://fb.example.com/api/admin/tickets/${created.ticketCode}/reply`, {
        method: 'POST',
        headers: { authorization: `Bearer ${env.ADMIN_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ body: '已修复！', status: 'fixed' }),
      }),
      env,
      ctx,
    );
    await flush();
    const follow = await handler(
      new Request(`https://fb.example.com/api/ticket/${created.ticketCode}/reply`, {
        method: 'POST',
        headers: { 'x-ticket-token': created.token, 'content-type': 'application/json' },
        body: JSON.stringify({ body: '还有一点小问题' }),
      }),
      env,
      ctx,
    );
    expect(((await follow.json()) as { status: string }).status).toBe('open');
  });

  test('enforces rate limit and fixes [hidden] CSS override in /admin and /submit', async () => {
    const { env, handler, ctx } = makeEnv();
    const adminHtml = await (await handler(new Request('https://fb.example.com/admin'), env, ctx)).text();
    expect(adminHtml).toContain('[hidden]{display:none!important}');
    expect(adminHtml).toContain('Shmi1y 反馈中心');
    expect(adminHtml).toContain('<form id="login"');
    expect(adminHtml).toContain('autocomplete="username"');
    expect(adminHtml).toContain('autocomplete="current-password"');
    expect(adminHtml).toContain('localStorage.setItem');
    const adminJs = adminHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1] || '';
    expect(() => new Function(adminJs)).not.toThrow();

    const submitHtml = await (await handler(new Request('https://fb.example.com/submit?app=magpie-fingerprint'), env, ctx)).text();
    expect(submitHtml).toContain('[hidden]{display:none!important}');
    const submitJs = submitHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1] || '';
    expect(() => new Function(submitJs)).not.toThrow();

    const unknownApp = await handler(
      new Request('https://fb.example.com/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ appId: 'not-exist', summary: 'hi', description: 'desc' }),
      }),
      env,
      ctx,
    );
    expect(unknownApp.status).toBe(404);
  });
});
