import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { options } from '../src/config';
import {
  buildDiagnostics,
  DEFAULT_FEEDBACK_APP_ID,
  FeedbackNetworkError,
  FeedbackStore,
  remoteSubmitFeedback,
  scrubText,
  type FeedbackSummary,
  type PublicTicket,
} from '../src/feedback';
import { startServer } from '../src/server';
import { FeedbackDialog } from '../web/FeedbackDialog';

/**
 * Self-contained Echo 2.0 protocol mock server (independent of local feedback-worker/ state
 * so CI and standalone test runs verify the exact Echo 2.0 contract deterministically).
 */
async function startMockEcho() {
  const ADMIN_TOKEN = 'test-only-local-admin-token-0001';
  type MockMsg = { id: number; author: 'user' | 'admin'; body: string; created_at: number };
  type MockTicket = {
    code: string;
    token: string;
    appId: string;
    kind: string;
    status: string;
    source: string;
    summary: string;
    description: string;
    createdAt: number;
    updatedAt: number;
    authorReadAt: number | null;
    authorLastSeen: number;
    userLastSeen: number;
    messages: MockMsg[];
  };
  const tickets = new Map<string, MockTicket>();
  let nextSeq = 1;
  let nextMsgId = 1;

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      const now = Date.now();

      if (req.method === 'POST' && path === '/api/feedback') {
        const body = (await req.json()) as Record<string, unknown>;
        const code = `FP-E2T${nextSeq}-000${nextSeq}`;
        nextSeq++;
        const token = `mock-secret-ticket-token-${code.toLowerCase()}-001122334455`;
        const row: MockTicket = {
          code,
          token,
          appId: typeof body.appId === 'string' && body.appId ? body.appId : DEFAULT_FEEDBACK_APP_ID,
          kind: typeof body.kind === 'string' ? body.kind : 'bug',
          status: 'open',
          source: typeof body.source === 'string' ? body.source : 'magpie',
          summary: String(body.summary || ''),
          description: String(body.description || ''),
          createdAt: now,
          updatedAt: now,
          authorReadAt: null,
          authorLastSeen: 0,
          userLastSeen: 0,
          messages: [],
        };
        tickets.set(code, row);
        return json({ ticketCode: code, token, appId: row.appId, status: 'open', createdAt: now }, 201);
      }

      const m = path.match(/^\/api\/(admin\/tickets|ticket)\/(FP-[A-Z0-9]{4}-[A-Z0-9]{4})(?:\/(read|reply))?$/);
      if (!m) return json({ error: 'Not found' }, 404);
      const [, scope, code, action] = m;
      const isAdmin = scope === 'admin/tickets';
      const row = tickets.get(code);
      if (!row) return json({ error: 'Ticket not found' }, 404);

      if (isAdmin) {
        if (req.headers.get('authorization') !== `Bearer ${ADMIN_TOKEN}`) {
          return json({ error: 'Unauthorized' }, 401);
        }
      } else {
        if (req.headers.get('x-ticket-token') !== row.token) {
          return json({ error: 'Invalid ticket token' }, 403);
        }
      }

      if (!action && req.method === 'GET') {
        if (isAdmin) {
          return json({
            ticket: { ...row, updated_at: row.updatedAt, created_at: row.createdAt },
            messages: row.messages,
            authorReadAt: row.authorReadAt,
            authorLastSeen: row.authorLastSeen,
          });
        }
        const unreadCount = row.messages.filter(
          (msg) => msg.author === 'admin' && msg.id > row.userLastSeen,
        ).length;
        return json({
          ticket: {
            code: row.code,
            appId: row.appId,
            appName: '模型指纹 Model Fingerprint',
            kind: row.kind,
            status: row.status,
            source: row.source,
            summary: row.summary,
            description: row.description,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          },
          messages: row.messages,
          lastSeen: row.userLastSeen,
          authorReadAt: row.authorReadAt,
          authorLastSeen: row.authorLastSeen,
          attachmentsEnabled: false,
          attachments: [],
          unreadCount,
        });
      }

      if (!action && isAdmin && req.method === 'PATCH') {
        const body = (await req.json()) as { status?: string };
        if (body.status) {
          row.status = body.status;
          row.updatedAt = Math.max(row.updatedAt + 1, now);
        }
        return json({ ok: true, status: row.status, updatedAt: row.updatedAt });
      }

      if (action === 'read' && req.method === 'POST') {
        const body = (await req.json()) as { messageId?: number; opened?: boolean; updatedAt?: number };
        if (!isAdmin) {
          const msg = row.messages.find((x) => x.id === body.messageId && x.author === 'admin');
          if (!msg) return json({ error: 'Invalid messageId' }, 400);
          row.userLastSeen = Math.max(row.userLastSeen, msg.id);
          return json({ ok: true, lastSeen: row.userLastSeen });
        }
        if (body.messageId !== undefined) {
          const msg = row.messages.find((x) => x.id === body.messageId && x.author === 'user');
          if (!msg) return json({ error: 'Invalid messageId' }, 400);
          row.authorLastSeen = Math.max(row.authorLastSeen, msg.id);
        }
        if (row.authorReadAt === null) row.authorReadAt = now;
        if (body.opened && row.status === 'open' && body.updatedAt === row.updatedAt) {
          row.status = 'in_progress';
          row.updatedAt = Math.max(row.updatedAt + 1, now);
        }
        return json({ ok: true, authorReadAt: row.authorReadAt, authorLastSeen: row.authorLastSeen });
      }

      if (action === 'reply' && req.method === 'POST') {
        const body = (await req.json()) as { body?: string; status?: string };
        const text = String(body.body || '').trim();
        if (!text) return json({ error: 'Empty body' }, 400);
        const id = nextMsgId++;
        row.messages.push({ id, author: isAdmin ? 'admin' : 'user', body: text, created_at: now });
        if (isAdmin) {
          if (body.status) row.status = body.status;
          else if (row.status === 'open') row.status = 'in_progress';
        } else if (row.status === 'fixed' || row.status === 'closed') {
          row.status = 'open';
        }
        row.updatedAt = Math.max(row.updatedAt + 1, now);
        return json({ ok: true, status: row.status, createdAt: now, messageId: id }, 201);
      }

      return json({ error: 'Method not allowed' }, 405);
    },
  });

  return {
    server,
    url: `http://127.0.0.1:${server.port}`,
    adminHeaders: {
      authorization: `Bearer ${ADMIN_TOKEN}`,
      'content-type': 'application/json',
    },
  };
}

async function getAppAuth(port: number | undefined): Promise<Record<string, string>> {
  expect(port).toBeDefined();
  const html = await (await fetch(`http://127.0.0.1:${port!}/`)).text();
  const match = html.match(/"token":"([a-f0-9]+)"/);
  expect(match).toBeTruthy();
  return {
    authorization: `Bearer ${match![1]}`,
    'content-type': 'application/json',
  };
}

describe('Echo 2.0 built-in Feedback Center full lifecycle', () => {
  test('full Echo 2.0 lifecycle: submit -> authorRead -> reply/unread -> read -> fixed -> reopen -> follow-up read -> restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fp-echo2-'));
    const echo = await startMockEcho();
    let app = await startServer({
      port: 0,
      demo: true,
      standalone: false,
      dataDir: dir,
      feedbackUrl: echo.url,
    });
    try {
      let auth = await getAppAuth(app.port);

      // 1. Submit a new ticket
      const subRes = await fetch(`http://127.0.0.1:${app.port}/api/feedback`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          kind: 'bug',
          source: 'magpie',
          summary: '中转检测返回 403',
          description: '使用中转接口时报错 403，已附脱敏诊断',
          includeDiagnostics: true,
          consent: true,
        }),
      });
      expect(subRes.status).toBe(201);
      const created = (await subRes.json()) as { ticketCode: string; status: string };
      const code = created.ticketCode;
      expect(code).toMatch(/^FP-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      expect(created.status).toBe('open');

      // Verify initial local list: open, authorReadAt: null, no token leaked
      const list1 = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback`, { headers: auth })
      ).json()) as { appId: string; tickets: PublicTicket[]; summary: FeedbackSummary };
      expect(list1.appId).toBe(DEFAULT_FEEDBACK_APP_ID);
      expect(list1.tickets).toHaveLength(1);
      expect(list1.tickets[0].code).toBe(code);
      expect(list1.tickets[0].status).toBe('open');
      expect(list1.tickets[0].authorReadAt).toBeNull();
      expect(list1.tickets[0].unreadCount).toBe(0);
      expect(list1.tickets[0].fixedUnseen).toBe(false);
      expect((list1.tickets[0] as any).token).toBeUndefined();
      expect(JSON.stringify(list1)).not.toContain('token_hash');

      // 2. Author opens the ticket in Echo admin -> marks authorReadAt & transitions open -> in_progress
      const adminGet = (await (
        await fetch(`${echo.url}/api/admin/tickets/${code}`, { headers: echo.adminHeaders })
      ).json()) as { ticket: { updated_at: number } };
      const adminOpenRes = await fetch(`${echo.url}/api/admin/tickets/${code}/read`, {
        method: 'POST',
        headers: echo.adminHeaders,
        body: JSON.stringify({ opened: true, updatedAt: adminGet.ticket.updated_at }),
      });
      expect(adminOpenRes.status).toBe(200);

      // Client syncs list -> sees authorReadAt timestamp + in_progress without any fake messages
      const sync1 = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback/sync`, {
          method: 'POST',
          headers: auth,
          body: '{}',
        })
      ).json()) as { tickets: PublicTicket[]; summary: FeedbackSummary };
      expect(sync1.tickets[0].status).toBe('in_progress');
      expect(typeof sync1.tickets[0].authorReadAt).toBe('number');
      expect(sync1.tickets[0].authorReadAt!).toBeGreaterThan(0);
      expect(sync1.tickets[0].unreadCount).toBe(0);
      expect(sync1.summary.totalUnread).toBe(0);

      // 3. Author replies -> list sync raises unreadCount; detail GET (prefetch) MUST NOT clear unread!
      const reply1Res = await fetch(`${echo.url}/api/admin/tickets/${code}/reply`, {
        method: 'POST',
        headers: echo.adminHeaders,
        body: JSON.stringify({ body: '已定位到 403 原因，正在更新请求头预设。' }),
      });
      expect(reply1Res.status).toBe(201);
      const reply1Data = (await reply1Res.json()) as { messageId: number };
      expect(reply1Data.messageId).toBeGreaterThan(0);

      const sync2 = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback/sync`, {
          method: 'POST',
          headers: auth,
          body: '{}',
        })
      ).json()) as { tickets: PublicTicket[]; summary: FeedbackSummary };
      expect(sync2.tickets[0].unreadCount).toBe(1);
      expect(sync2.summary.totalUnread).toBe(1);

      // Prefetching detail does NOT clear unread
      const detail1 = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback/${code}`, { headers: auth })
      ).json()) as {
        unreadCount: number;
        lastSeen: number;
        authorReadAt: number | null;
        authorLastSeen: number;
        attachmentsEnabled: boolean;
        messages: Array<{ id: number; author: string; body: string }>;
      };
      expect(detail1.unreadCount).toBe(1);
      expect(detail1.lastSeen).toBe(0);
      expect(detail1.authorLastSeen).toBe(0);
      expect(detail1.attachmentsEnabled).toBe(false);
      expect(typeof detail1.authorReadAt).toBe('number');
      expect(detail1.messages).toHaveLength(1);
      expect(detail1.messages[0].id).toBe(reply1Data.messageId);
      expect(JSON.stringify(detail1)).not.toContain('token');

      // 4. User genuinely views the reply -> POST /api/feedback/:code/read clears unread
      const markReadRes = await fetch(`http://127.0.0.1:${app.port}/api/feedback/${code}/read`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ messageId: reply1Data.messageId }),
      });
      expect(markReadRes.status).toBe(200);
      const markReadData = (await markReadRes.json()) as {
        ok: boolean;
        lastSeen: number;
        unreadCount: number;
        summary: FeedbackSummary;
      };
      expect(markReadData.ok).toBe(true);
      expect(markReadData.lastSeen).toBe(reply1Data.messageId);
      expect(markReadData.unreadCount).toBe(0);
      expect(markReadData.summary.totalUnread).toBe(0);

      // 5. Author replies AND marks fixed simultaneously -> client sees BOTH unreadCount=1 AND fixedUnseen=true
      const replyFixedRes = await fetch(`${echo.url}/api/admin/tickets/${code}/reply`, {
        method: 'POST',
        headers: echo.adminHeaders,
        body: JSON.stringify({ body: '已修复并同步了新版 Codex CLI 预设。', status: 'fixed' }),
      });
      expect(replyFixedRes.status).toBe(201);
      const replyFixedData = (await replyFixedRes.json()) as { messageId: number };

      const sync3 = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback/sync`, {
          method: 'POST',
          headers: auth,
          body: '{}',
        })
      ).json()) as { tickets: PublicTicket[]; summary: FeedbackSummary };
      expect(sync3.tickets[0].status).toBe('fixed');
      expect(sync3.tickets[0].unreadCount).toBe(1);
      expect(sync3.tickets[0].fixedUnseen).toBe(true);
      expect(sync3.summary.totalUnread).toBe(1);
      expect(sync3.summary.fixedUnseenCount).toBe(1);

      // Acknowledge fixed progress independently -> does NOT wipe unreadCount!
      const ack1 = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback/${code}/ack-progress`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ updatedAt: sync3.tickets[0].updatedAt }),
        })
      ).json()) as { ok: boolean; fixedUnseen: boolean; summary: FeedbackSummary };
      expect(ack1.ok).toBe(true);
      expect(ack1.fixedUnseen).toBe(false);
      expect(ack1.summary.fixedUnseenCount).toBe(0);
      expect(ack1.summary.totalUnread).toBe(1);

      // Now read the second admin reply too
      await fetch(`http://127.0.0.1:${app.port}/api/feedback/${code}/read`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ messageId: replyFixedData.messageId }),
      });

      // 6. Test fixed WITHOUT text reply on a second ticket!
      const sub2 = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({
            kind: 'suggestion',
            source: 'magpie',
            summary: '支持巡检 API 供应商',
            description: '希望能选择自定义 API 供应商参与巡检',
            includeDiagnostics: false,
            consent: true,
          }),
        })
      ).json()) as { ticketCode: string };
      const code2 = sub2.ticketCode;

      const patchFixed = await fetch(`${echo.url}/api/admin/tickets/${code2}`, {
        method: 'PATCH',
        headers: echo.adminHeaders,
        body: JSON.stringify({ status: 'fixed' }),
      });
      expect(patchFixed.status).toBe(200);

      const sync4 = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback/sync`, {
          method: 'POST',
          headers: auth,
          body: '{}',
        })
      ).json()) as { tickets: PublicTicket[]; summary: FeedbackSummary };
      const t2 = sync4.tickets.find((x) => x.code === code2)!;
      expect(t2.status).toBe('fixed');
      expect(t2.unreadCount).toBe(0);
      expect(t2.fixedUnseen).toBe(true);
      expect(sync4.summary.totalUnread).toBe(0);
      expect(sync4.summary.fixedUnseenCount).toBe(1);

      // 7. User sends follow-up on fixed ticket 1 -> reopens as 'open', authorLastSeen < messageId (追评待阅)
      const followRes = await fetch(`http://127.0.0.1:${app.port}/api/feedback/${code}/reply`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          body: '补充复现：自定义请求头带 Authorization: Bearer secret-jwt-1234567890 时仍偶发 403',
        }),
      });
      expect(followRes.status).toBe(201);
      const followData = (await followRes.json()) as {
        ok: boolean;
        status: string;
        messageId: number;
      };
      expect(followData.status).toBe('open');
      expect(followData.messageId).toBeGreaterThan(replyFixedData.messageId);

      // Verify follow-up was scrubbed before hitting Echo and shows as unread by author
      const detailAfterFollow = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback/${code}`, { headers: auth })
      ).json()) as {
        ticket: { status: string };
        authorLastSeen: number;
        lastSeen: number;
        messages: Array<{ id: number; author: string; body: string }>;
      };
      expect(detailAfterFollow.ticket.status).toBe('open');
      expect(detailAfterFollow.authorLastSeen).toBe(0);
      expect(detailAfterFollow.lastSeen).toBe(replyFixedData.messageId);
      const userMsg = detailAfterFollow.messages.find((m) => m.id === followData.messageId)!;
      expect(userMsg.author).toBe('user');
      expect(userMsg.body).not.toContain('secret-jwt-1234567890');
      expect(userMsg.body).toMatch(/\[(?:redacted|凭证)\]/);

      // 8. Author reads user's follow-up -> authorLastSeen advances cleanly without touching user lastSeen
      const adminReadFollow = await fetch(`${echo.url}/api/admin/tickets/${code}/read`, {
        method: 'POST',
        headers: echo.adminHeaders,
        body: JSON.stringify({ messageId: followData.messageId }),
      });
      expect(adminReadFollow.status).toBe(200);

      const sync5 = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback/sync`, {
          method: 'POST',
          headers: auth,
          body: '{}',
        })
      ).json()) as { tickets: PublicTicket[] };
      const t1 = sync5.tickets.find((x) => x.code === code)!;
      expect(t1.authorLastSeen).toBe(followData.messageId);
      expect(t1.lastSeen).toBe(replyFixedData.messageId);
      expect(t1.latestUserMessageId).toBe(followData.messageId);

      // 9. Restart server on same dataDir -> all tickets, tokens, read receipts & fixedUnseen persist!
      await app.close();
      app = await startServer({
        port: 0,
        demo: true,
        standalone: false,
        dataDir: dir,
        feedbackUrl: echo.url,
      });
      auth = await getAppAuth(app.port);

      const afterRestart = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback`, { headers: auth })
      ).json()) as { tickets: PublicTicket[]; summary: FeedbackSummary };
      expect(afterRestart.tickets).toHaveLength(2);
      const r1 = afterRestart.tickets.find((x) => x.code === code)!;
      const r2 = afterRestart.tickets.find((x) => x.code === code2)!;
      expect(r1.authorLastSeen).toBe(followData.messageId);
      expect(r1.lastSeen).toBe(replyFixedData.messageId);
      expect(typeof r1.authorReadAt).toBe('number');
      expect(r2.fixedUnseen).toBe(true);
      expect(afterRestart.summary.fixedUnseenCount).toBe(1);

      // Ack ticket 2 fixed reminder -> stays cleared across sync & another restart
      await fetch(`http://127.0.0.1:${app.port}/api/feedback/${code2}/ack-progress`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ updatedAt: r2.updatedAt }),
      });
      const syncAfterAck = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback/sync`, {
          method: 'POST',
          headers: auth,
          body: '{}',
        })
      ).json()) as { summary: FeedbackSummary };
      expect(syncAfterAck.summary.fixedUnseenCount).toBe(0);

      // 13. Offline fallback: stop Echo server -> GET /api/feedback/:code serves cached messages gracefully
      echo.server.stop(true);
      const offlineRes = await fetch(`http://127.0.0.1:${app.port}/api/feedback/${code}`, {
        headers: auth,
      });
      expect(offlineRes.status).toBe(200);
      const offlineData = (await offlineRes.json()) as {
        offline?: boolean;
        messages: Array<{ id: number }>;
      };
      expect(offlineData.offline).toBe(true);
      expect(offlineData.messages.length).toBeGreaterThanOrEqual(3);
    } finally {
      await app.close();
      echo.server.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('legacy v2.2 saved tickets migrate safely & legacy Echo server missing Echo 2.0 fields works without fabricating read states', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fp-legacy-'));
    const ticketsFile = join(dir, 'demo-feedback-tickets.json');
    // Write legacy v2.2 format (no authorReadAt, authorLastSeen, lastSeen, unreadCount, fixedUnseen)
    await writeFile(
      ticketsFile,
      JSON.stringify(
        [
          {
            code: 'FP-OLD1-2200',
            token: 'legacy-secret-token-abcdef123456',
            kind: 'bug',
            status: 'fixed',
            summary: '旧版已修复工单',
            createdAt: 1700000000000,
            updatedAt: 1700000050000,
            messageCount: 1,
          },
          {
            code: 'FP-OLD2-2200',
            token: 'legacy-secret-token-999999888888',
            kind: 'suggestion',
            status: 'open',
            summary: '旧版待处理工单',
            createdAt: 1700000100000,
            updatedAt: 1700000100000,
            messageCount: 0,
          },
        ],
        null,
        2,
      ),
    );

    // Mock a legacy Echo 1.0 server (omits authorReadAt/authorLastSeen/unreadCount/lastSeen, returns 404 on /read)
    const legacyServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname.endsWith('/read')) {
          return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
        }
        if (url.pathname === '/api/ticket/FP-OLD2-2200') {
          return Response.json({
            ticket: {
              code: 'FP-OLD2-2200',
              kind: 'suggestion',
              status: 'in_progress',
              summary: '旧版待处理工单',
              description: '旧版描述',
              createdAt: 1700000100000,
              updatedAt: 1700000200000,
            },
            messages: [
              { id: 10, author: 'admin', body: '旧服务端的一条回复', created_at: 1700000200000 },
            ],
          });
        }
        if (url.pathname === '/api/ticket/FP-OLD1-2200') {
          return Response.json({
            ticket: {
              code: 'FP-OLD1-2200',
              kind: 'bug',
              status: 'fixed',
              summary: '旧版已修复工单',
              description: '旧版描述',
              createdAt: 1700000000000,
              updatedAt: 1700000050000,
            },
            messages: [],
          });
        }
        return new Response('Not found', { status: 404 });
      },
    });

    const app = await startServer({
      port: 0,
      demo: true,
      standalone: true,
      dataDir: dir,
      feedbackUrl: `http://127.0.0.1:${legacyServer.port}`,
    });
    try {
      const auth = await getAppAuth(app.port);

      // Legacy fixed ticket should NOT spuriously raise fixedUnseen on migration
      const initList = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback`, { headers: auth })
      ).json()) as { tickets: PublicTicket[]; summary: FeedbackSummary };
      expect(initList.tickets).toHaveLength(2);
      const old1 = initList.tickets.find((x) => x.code === 'FP-OLD1-2200')!;
      expect(old1.fixedUnseen).toBe(false);
      expect(old1.authorReadAt).toBeUndefined();
      expect(old1.authorLastSeen).toBeUndefined();

      // Sync against legacy Echo 1.0: computes unread locally, does NOT fabricate authorReadAt/authorLastSeen
      const synced = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback/sync`, {
          method: 'POST',
          headers: auth,
          body: '{}',
        })
      ).json()) as { tickets: PublicTicket[]; summary: FeedbackSummary };
      const old2 = synced.tickets.find((x) => x.code === 'FP-OLD2-2200')!;
      expect(old2.unreadCount).toBe(1);
      expect(old2.authorReadAt).toBeUndefined();
      expect(old2.authorLastSeen).toBeUndefined();
      expect(synced.summary.totalUnread).toBe(1);

      // Marking read against legacy 404 /read falls back cleanly to local lastSeen
      const readRes = await fetch(`http://127.0.0.1:${app.port}/api/feedback/FP-OLD2-2200/read`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ messageId: 10 }),
      });
      expect(readRes.status).toBe(200);
      const readJson = (await readRes.json()) as { ok: boolean; lastSeen: number; unreadCount: number };
      expect(readJson.ok).toBe(true);
      expect(readJson.lastSeen).toBe(10);
      expect(readJson.unreadCount).toBe(0);
    } finally {
      await app.close();
      legacyServer.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('scoped resultId diagnostics & scrubText strip all credentials, cookies, private URLs, prompts and tokens', () => {
    const dirty =
      'Failed at https://user:pw@my-private-relay.internal/v1/chat Cookie: sid=abc123; Authorization: Bearer eyJhbGciOi.payload.sig x-api-key: sk-proj-1234567890abcdefghij x-ticket-token: aabbccddeeff001122334455';
    const clean = scrubText(dirty);
    expect(clean).not.toContain('my-private-relay.internal');
    expect(clean).not.toContain('user:pw');
    expect(clean).not.toContain('sid=abc123');
    expect(clean).not.toContain('eyJhbGciOi');
    expect(clean).not.toContain('sk-proj-1234567890abcdefghij');
    expect(clean).not.toContain('aabbccddeeff001122334455');

    const diag = buildDiagnostics({
      version: '2.2.2',
      source: 'magpie',
      gatewayReachable: true,
      resultId: 'res-err',
      recentError: 'HTTP 403 x-api-key=ghp_1234567890abcdefghijklmnopqrstuvwxyz',
      lastJob: {
        id: 'job-99',
        createdAt: new Date().toISOString(),
        state: 'completed',
        config: {
          method: 'dingdong',
          api: 'responses',
          effort: 'medium',
          serviceTier: 'default',
          strict: false,
          targetParallel: 2,
          sampleParallel: 1,
          deadlineSeconds: 60,
          account: 'private-user@corp.example',
          accountName: 'Boss Private Key',
          targets: [{ model: 'gpt-6.3-astra', account: 'private-user@corp.example' }],
        },
        external: { baseUrl: 'https://relay.secret-corp.io/v1', model: 'gpt-6.3-astra' },
        challenges: [{ id: 'c1', prompt: 'SECRET_PROMPT_SHOULD_NOT_APPEAR', expected_count: 10 }],
        bank: { builtAt: '2026-12-27', sdk: '0.2.0' },
        results: [
          {
            id: 'res-ok',
            target: { model: 'other-model', account: 'other@corp.example' },
            api: 'responses',
            state: 'completed',
            samples: [{ state: 'completed', count: 10, expected_count: 10, raw: 'SECRET_RAW_RESPONSE_1' } as any],
            provenance: [],
            analysis: null,
            error: null,
          },
          {
            id: 'res-err',
            target: { model: 'gpt-6.3-astra', account: 'private-user@corp.example' },
            api: 'responses',
            probeMethod: 'dingdong',
            state: 'failed',
            samples: [{ state: 'failed', count: 0, expected_count: 1, raw: 'SECRET_RAW_RESPONSE_2' } as any],
            provenance: [{ httpStatus: 403, session: 'sess-99999', route: 'r-secret' } as any],
            analysis: null,
            error: 'HTTP 403 Bearer token-secret-value-xyz123',
          },
        ],
      },
    });
    const text = JSON.stringify(diag);
    const lastJobDiag = diag.lastJob as {
      deadlineSeconds: number;
      targetParallel: number;
      sampleParallel: number;
      results: Array<{ model: string; httpStatuses: number[]; sampleStates: string[] }>;
    };
    expect(lastJobDiag.deadlineSeconds).toBe(60);
    expect(lastJobDiag.targetParallel).toBe(2);
    expect(lastJobDiag.sampleParallel).toBe(1);
    expect(lastJobDiag.results).toHaveLength(1);
    expect(lastJobDiag.results[0].model).toBe('gpt-6.3-astra');
    expect(lastJobDiag.results[0].httpStatuses).toEqual([403]);
    expect(lastJobDiag.results[0].sampleStates).toEqual(['failed']);
    expect(text).not.toContain('private-user@corp.example');
    expect(text).not.toContain('Boss Private Key');
    expect(text).not.toContain('relay.secret-corp.io');
    expect(text).not.toContain('SECRET_PROMPT_SHOULD_NOT_APPEAR');
    expect(text).not.toContain('SECRET_RAW_RESPONSE_2');
    expect(text).not.toContain('sess-99999');
    expect(text).not.toContain('ghp_1234567890');
    expect(text).not.toContain('token-secret-value-xyz123');
  });

  test('FeedbackDialog SSR renders cleanly across zh-Hans, zh-Hant, en and standalone/plugin modes', () => {
    const dummyApi = async () => ({}) as any;
    const htmlZh = renderToStaticMarkup(
      <FeedbackDialog
        open
        onClose={() => {}}
        tr={(cn) => cn}
        api={dummyApi}
        standalone={false}
      />,
    );
    expect(htmlZh).toContain('反馈中心');
    expect(htmlZh).toContain('我的反馈');
    expect(htmlZh).toContain('提交反馈');
    expect(htmlZh).toContain('Magpie 插件');

    const htmlTw = renderToStaticMarkup(
      <FeedbackDialog
        open
        onClose={() => {}}
        tr={(_, tw) => tw}
        api={dummyApi}
        standalone={true}
      />,
    );
    expect(htmlTw).toContain('回饋中心');
    expect(htmlTw).toContain('獨立版');

    const htmlEn = renderToStaticMarkup(
      <FeedbackDialog
        open
        onClose={() => {}}
        tr={(_, __, en) => en}
        api={dummyApi}
        standalone={false}
      />,
    );
    expect(htmlEn).toContain('Feedback Center');
    expect(htmlEn).toContain('My tickets');
    expect(htmlEn).toContain('Submit');
  });

  test('FeedbackStore monotonic applyRemoteDetail never loses local read position or fabricates fixedUnseen', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fp-store-'));
    try {
      const store = new FeedbackStore(join(dir, 'tickets.json'));
      await store.add({
        code: 'FP-TEST-0001',
        token: 'tok-1234567890',
        appId: DEFAULT_FEEDBACK_APP_ID,
        kind: 'bug',
        status: 'open',
        summary: 'Test ticket',
        createdAt: 1000,
        updatedAt: 1000,
      });
      await store.patch('FP-TEST-0001', { lastSeen: 50 });
      // Stale remote payload with lastSeen: 10 must not regress local lastSeen: 50
      const updated = await store.applyRemoteDetail('FP-TEST-0001', {
        ticket: {
          code: 'FP-TEST-0001',
          kind: 'bug',
          status: 'in_progress',
          summary: 'Test ticket',
          description: 'desc',
          createdAt: 1000,
          updatedAt: 2000,
        },
        messages: [
          { id: 10, author: 'admin', body: 'old reply', created_at: 1500 },
          { id: 50, author: 'admin', body: 'already read', created_at: 1800 },
        ],
        lastSeen: 10,
        unreadCount: 1,
        authorReadAt: 1400,
        authorLastSeen: 0,
      });
      expect(updated?.lastSeen).toBe(50);
      expect(updated?.unreadCount).toBe(0);
      expect(updated?.authorReadAt).toBe(1400);
      expect(updated?.fixedUnseen).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('Echo timeout & unreachable network errors map to clear 504/502 messages, respect configurable timeout/proxy, and never leak proxy URL', async () => {
    // 1. Config option validation
    const opt = options({
      feedbackTimeoutMs: 5000,
      feedbackProxy: 'http://user:pass@127.0.0.1:7890',
    });
    expect(opt.feedbackTimeoutMs).toBe(5000);
    expect(opt.feedbackProxy).toBe('http://user:pass@127.0.0.1:7890');
    expect(() => options({ feedbackTimeoutMs: 500 })).toThrow();
    expect(() => options({ feedbackTimeoutMs: 90000 })).toThrow();
    expect(() => options({ feedbackProxy: 'socks5://127.0.0.1:1080' })).toThrow();

    // 2. remoteSubmitFeedback forwards proxy & translates timeout/network errors cleanly
    let seenProxy: unknown;
    const timeoutFetch = (async (_url: unknown, init?: RequestInit & { proxy?: string }) => {
      seenProxy = init?.proxy;
      const err = new Error('The operation timed out.');
      err.name = 'TimeoutError';
      throw err;
    }) as unknown as typeof fetch;

    let caught: unknown;
    try {
      await remoteSubmitFeedback(
        'https://echo.example.invalid',
        { summary: 'test', description: 'desc' },
        { timeoutMs: 4000, proxy: 'http://127.0.0.1:7890', fetchImpl: timeoutFetch },
      );
    } catch (e) {
      caught = e;
    }
    expect(seenProxy).toBe('http://127.0.0.1:7890');
    expect(caught).toBeInstanceOf(FeedbackNetworkError);
    expect((caught as FeedbackNetworkError).kind).toBe('timeout');
    expect((caught as FeedbackNetworkError).status).toBe(504);
    expect((caught as FeedbackNetworkError).message).toContain('超时（4s）');
    expect((caught as FeedbackNetworkError).message).toContain('GitHub Issue');

    // 3. End-to-end local server returns submitTimeoutMs (never proxy) & 502 on unreachable Echo
    const dir = await mkdtemp(join(tmpdir(), 'fp-echo-down-'));
    // Grab an unused ephemeral port by starting and immediately stopping a server
    const dead = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ok') });
    const deadPort = dead.port;
    dead.stop(true);

    const app = await startServer({
      port: 0,
      demo: true,
      standalone: false,
      dataDir: dir,
      feedbackUrl: `http://127.0.0.1:${deadPort}`,
      feedbackTimeoutMs: 3000,
    });
    try {
      const auth = await getAppAuth(app.port);
      const meta = (await (
        await fetch(`http://127.0.0.1:${app.port}/api/feedback`, { headers: auth })
      ).json()) as Record<string, unknown>;
      expect(meta.submitTimeoutMs).toBe(3000);
      expect(meta.feedbackProxy).toBeUndefined();
      expect(meta.issuesUrl).toBe(
        'https://github.com/Shmi11y/magpie-model-fingerprint/issues/new',
      );

      const failRes = await fetch(`http://127.0.0.1:${app.port}/api/feedback`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          kind: 'bug',
          source: 'magpie',
          summary: 'Unreachable test',
          description: 'Echo down test',
          includeDiagnostics: false,
          consent: true,
        }),
      });
      expect(failRes.status).toBe(502);
      const failBody = (await failRes.json()) as { error: string; code: string };
      expect(failBody.code).toBe('echo_network');
      expect(failBody.error).toContain('无法连接 Echo 反馈服务');
      expect(failBody.error).toContain('GitHub Issue');
    } finally {
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
