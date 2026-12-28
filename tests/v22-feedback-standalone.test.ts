import { Database } from 'bun:sqlite';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { options } from '../src/config';
import { buildDiagnostics, FeedbackStore } from '../src/feedback';
import { startServer } from '../src/server';
import { createWorkerHandler, type D1DatabaseLike, type Env } from '../feedback-worker/src/index';

function sqliteD1(): D1DatabaseLike {
  const sqlite = new Database(':memory:');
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
    exec(sql: string) {
      sqlite.exec(sql);
    },
  } as any;
}

describe('v2.2 standalone mode and in-app feedback', () => {
  test('standalone option uses isolated data dir and validates feedbackUrl', () => {
    const opt = options({ standalone: true, feedbackUrl: 'https://fb.example.com/' });
    expect(opt.standalone).toBe(true);
    expect(opt.feedbackUrl).toBe('https://fb.example.com');
    expect(opt.dataDir.replaceAll('\\', '/')).toContain('/model-fingerprint');
    expect(opt.dataDir.replaceAll('\\', '/')).not.toContain('/magpie/model-fingerprint');
    expect(() => options({ feedbackUrl: 'https://user:pass@fb.example.com' })).toThrow();
  });

  test('buildDiagnostics scrubs emails, URLs, session IDs and API keys', () => {
    const diag = buildDiagnostics({
      version: '2.2.0',
      source: 'standalone',
      gatewayReachable: false,
      recentError: 'upstream failed with Bearer eyJhbGciOiJIUzI1NiJ9.abcdef and sk-1234567890abcdef1234',
      lastJob: {
        id: 'job-1',
        createdAt: new Date().toISOString(),
        state: 'completed',
        config: {
          method: 'fingerprint',
          api: 'chat_completions',
          effort: 'default',
          serviceTier: 'default',
          strict: false,
          targetParallel: 1,
          sampleParallel: 1,
          deadlineSeconds: 60,
          account: 'secret-email@example.com',
          accountName: 'My Personal Team',
          targets: [{ model: 'codex/gpt-6.3-astra', account: 'secret-email@example.com' }],
        },
        external: { baseUrl: 'https://private-relay.example.net/v1', model: 'gpt-6.3-astra' },
        challenges: [],
        bank: { builtAt: '2026-12-22', sdk: '0.2.0' },
        results: [
          {
            id: 'r1',
            target: { model: 'codex/gpt-6.3-astra', account: 'secret-email@example.com' },
            api: 'chat_completions',
            state: 'failed',
            samples: [],
            provenance: [{ session: 'sess-secret-123', route: 'internal-route' } as any],
            analysis: null,
            error: 'HTTP 401 sk-secretkeyvalue99999999',
          },
        ],
      },
    });
    const text = JSON.stringify(diag);
    expect(text).not.toContain('secret-email@example.com');
    expect(text).not.toContain('private-relay.example.net');
    expect(text).not.toContain('My Personal Team');
    expect(text).not.toContain('sess-secret-123');
    expect(text).not.toContain('sk-1234567890abcdef1234');
    expect(text).not.toContain('sk-secretkeyvalue99999999');
    expect(text).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(text).toContain('[redacted-host]');
  });

  test('FeedbackStore persists tickets without exposing token in listPublic', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fp-fb-'));
    try {
      const store = new FeedbackStore(join(dir, 'tickets.json'));
      await store.add({
        code: 'FP-AAAA-BBBB',
        token: 'super-secret-token',
        kind: 'bug',
        status: 'open',
        summary: 'test bug',
        createdAt: 1,
        updatedAt: 1,
      });
      const list = await store.listPublic();
      expect(list).toHaveLength(1);
      expect((list[0] as any).token).toBeUndefined();
      expect((await store.get('FP-AAAA-BBBB'))?.token).toBe('super-secret-token');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('server serves embeddedUi and completes full feedback round-trip with worker', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fp-e2e-'));
    const db = sqliteD1();
    (db as any).exec(await readFile(join(import.meta.dir, '..', 'feedback-worker', 'schema.sql'), 'utf8'));
    const env: Env = { DB: db, ADMIN_TOKEN: 'e2e-admin-secret-token-12345' };
    const worker = createWorkerHandler();
    const backend = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (req) => worker(req, env),
    });

    const app = await startServer({
      port: 0,
      demo: true,
      standalone: true,
      dataDir: dir,
      feedbackUrl: `http://127.0.0.1:${backend.port}`,
      embeddedUi: {
        '/index.html': { mime: 'text/html; charset=utf-8', content: '<!doctype html><head></head><body>OK</body>' },
        '/assets/app.js': { mime: 'text/javascript', content: 'console.log("hi");' },
      },
    });
    try {
      // Embedded HTML + injected nonce + asset serving
      const htmlRes = await fetch(`http://127.0.0.1:${app.port}/`);
      const html = await htmlRes.text();
      expect(html).toContain('window.__FINGERPRINT__=');
      const tokMatch = html.match(/"token":"([a-f0-9]+)"/);
      expect(tokMatch).toBeTruthy();
      const auth = { authorization: `Bearer ${tokMatch![1]}`, 'content-type': 'application/json' };

      const jsRes = await fetch(`http://127.0.0.1:${app.port}/assets/app.js`);
      expect(jsRes.status).toBe(200);
      expect(await jsRes.text()).toContain('console.log("hi")');

      // Submit through local proxy -> worker D1
      const subRes = await fetch(`http://127.0.0.1:${app.port}/api/feedback`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          kind: 'bug',
          source: 'standalone',
          summary: 'E2E bug',
          description: 'Something failed with sk-abcdef1234567890abcdef',
          includeDiagnostics: true,
          consent: true,
        }),
      });
      expect(subRes.status).toBe(201);
      const { ticketCode } = (await subRes.json()) as { ticketCode: string };
      expect(ticketCode).toMatch(/^FP-/);

      // Admin replies on Worker
      const adminReply = await fetch(`http://127.0.0.1:${backend.port}/api/admin/tickets/${ticketCode}/reply`, {
        method: 'POST',
        headers: { authorization: `Bearer ${env.ADMIN_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ body: '已修复，请更新！', status: 'fixed' }),
      });
      expect(adminReply.status).toBe(201);

      // Client pulls reply through local proxy & posts follow-up
      const detail = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback/${ticketCode}`, { headers: auth })
      ).json()) as { ticket: { status: string }; messages: Array<{ body: string }> };
      expect(detail.ticket.status).toBe('fixed');
      expect(detail.messages[0].body).toBe('已修复，请更新！');

      const follow = await fetch(`http://127.0.0.1:${app.port}/api/feedback/${ticketCode}/reply`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ body: '收到，感谢！' }),
      });
      expect(follow.status).toBe(201);
    } finally {
      await app.close();
      backend.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  });
});
