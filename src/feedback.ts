import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { redactJobForExport } from './export-redact';
import type { Job } from './types';
import {
  DEFAULT_FEEDBACK_APP_ID,
  DEFAULT_FEEDBACK_URL,
  scrubText,
  type FeedbackAttachment,
  type FeedbackKind,
  type FeedbackMessage,
  type FeedbackSource,
  type FeedbackStatus,
  type FeedbackSummary,
  type PublicTicket,
  type RemoteTicketDetail,
  type SavedTicket,
} from './feedback-shared';

export {
  DEFAULT_FEEDBACK_APP_ID,
  DEFAULT_FEEDBACK_URL,
  scrubText,
  type FeedbackAttachment,
  type FeedbackKind,
  type FeedbackMessage,
  type FeedbackSource,
  type FeedbackStatus,
  type FeedbackSummary,
  type PublicTicket,
  type RemoteTicketDetail,
  type SavedTicket,
};

export function computeTicketUnread(
  messages: readonly FeedbackMessage[],
  lastSeen: number,
  serverUnread?: number,
): number {
  if (typeof serverUnread === 'number' && Number.isFinite(serverUnread) && serverUnread >= 0) {
    return Math.floor(serverUnread);
  }
  return messages.filter(
    (m) => m.author === 'admin' && typeof m.id === 'number' && m.id > lastSeen,
  ).length;
}

export function maxMessageIdByAuthor(
  messages: readonly FeedbackMessage[],
  author: 'user' | 'admin',
): number {
  let maxId = 0;
  for (const m of messages) {
    if (m.author === author && typeof m.id === 'number' && m.id > maxId) {
      maxId = m.id;
    }
  }
  return maxId;
}

export function summarizePublicTickets(tickets: readonly PublicTicket[]): FeedbackSummary {
  let totalUnread = 0;
  let fixedUnseenCount = 0;
  for (const t of tickets) {
    totalUnread += Math.max(0, t.unreadCount ?? 0);
    if (t.fixedUnseen) fixedUnseenCount++;
  }
  return {
    totalCount: tickets.length,
    totalUnread,
    fixedUnseenCount,
  };
}

export function buildDiagnostics(params: {
  version: string;
  source: FeedbackSource;
  gatewayReachable: boolean;
  bankBuiltAt?: string;
  bankModelCount?: number;
  lastJob?: Job;
  resultId?: string;
  recentError?: string;
}) {
  const diag: Record<string, unknown> = {
    version: params.version,
    source: params.source,
    os: process.platform,
    arch: process.arch,
    runtime: typeof Bun !== 'undefined' ? `bun-${Bun.version}` : process.version,
    gatewayReachable: params.gatewayReachable,
    bank: params.bankModelCount
      ? { modelCount: params.bankModelCount, builtAt: params.bankBuiltAt ?? null }
      : null,
  };
  if (params.recentError) diag.recentError = scrubText(params.recentError).slice(0, 500);
  if (params.lastJob) {
    const clean = redactJobForExport(params.lastJob);
    const chosenResults = params.resultId
      ? clean.results.filter((r) => r.id === params.resultId)
      : clean.results.slice(0, 5);
    const results = (chosenResults.length ? chosenResults : clean.results.slice(0, 5)).map((r) => ({
      model: r.target.model,
      api: r.api,
      state: r.state,
      probeMethod: r.probeMethod ?? null,
      verdict: r.verdict?.automatic ?? null,
      reason: r.verdict?.reason ?? null,
      failure: r.verdict?.failure ?? null,
      bestMatch: r.verdict?.best ?? null,
      expectedMatch: r.verdict?.expected ?? null,
      sampleLeaders: r.sampleLeaders ?? null,
      sampleStates: r.samples.map((s) => s.state),
      firstByteMs: r.samples.map((s) => s.first_byte_ms ?? null),
      httpStatuses: r.provenance
        .map((p) => p.httpStatus)
        .filter((s): s is number => typeof s === 'number'),
      service: r.service ?? null,
      error: r.error ? scrubText(r.error).slice(0, 300) : null,
    }));
    const createdMs = Date.parse(clean.createdAt);
    const finishedMs = clean.finishedAt ? Date.parse(clean.finishedAt) : Number.NaN;
    const elapsedSeconds =
      Number.isFinite(createdMs) && Number.isFinite(finishedMs)
        ? Math.max(0, Math.round((finishedMs - createdMs) / 1000))
        : null;
    diag.lastJob = {
      state: clean.state,
      method: clean.config.method ?? 'fingerprint',
      api: clean.config.api,
      effort: clean.config.effort,
      deadlineSeconds: clean.config.deadlineSeconds,
      targetParallel: clean.config.targetParallel,
      sampleParallel: clean.config.sampleParallel,
      paceSeconds: clean.config.paceSeconds ?? null,
      fingerprintRounds: clean.config.fingerprintRounds ?? null,
      elapsedSeconds,
      external: clean.external ?? null,
      targetCount: clean.config.targets.length,
      results,
    };
  }
  return diag;
}

function normalizeSavedTicket(raw: unknown): SavedTicket | null {
  if (!raw || typeof raw !== 'object') return null;
  const x = raw as Record<string, unknown>;
  if (typeof x.code !== 'string' || typeof x.token !== 'string' || typeof x.summary !== 'string') {
    return null;
  }
  const kind: FeedbackKind =
    x.kind === 'false_positive' || x.kind === 'suggestion' ? x.kind : 'bug';
  const status: FeedbackStatus =
    x.status === 'in_progress' || x.status === 'fixed' || x.status === 'closed' ? x.status : 'open';
  const createdAt = typeof x.createdAt === 'number' && Number.isFinite(x.createdAt) ? x.createdAt : Date.now();
  const updatedAt = typeof x.updatedAt === 'number' && Number.isFinite(x.updatedAt) ? x.updatedAt : createdAt;
  const authorReadAt =
    typeof x.authorReadAt === 'number'
      ? x.authorReadAt
      : x.authorReadAt === null
        ? null
        : undefined;
  const authorLastSeen =
    typeof x.authorLastSeen === 'number' && Number.isFinite(x.authorLastSeen)
      ? x.authorLastSeen
      : undefined;
  const lastSeen =
    typeof x.lastSeen === 'number' && Number.isFinite(x.lastSeen) && x.lastSeen >= 0
      ? x.lastSeen
      : 0;
  const unreadCount =
    typeof x.unreadCount === 'number' && Number.isFinite(x.unreadCount) && x.unreadCount >= 0
      ? Math.floor(x.unreadCount)
      : 0;
  const seenFixedUpdatedAt =
    typeof x.seenFixedUpdatedAt === 'number' && Number.isFinite(x.seenFixedUpdatedAt)
      ? x.seenFixedUpdatedAt
      : status === 'fixed'
        ? updatedAt
        : 0;
  const fixedUnseen =
    typeof x.fixedUnseen === 'boolean' ? x.fixedUnseen : false;
  const cachedMessages = Array.isArray(x.cachedMessages)
    ? x.cachedMessages
        .filter(
          (m): m is FeedbackMessage =>
            Boolean(m) &&
            typeof m === 'object' &&
            ((m as any).author === 'user' || (m as any).author === 'admin') &&
            typeof (m as any).body === 'string' &&
            typeof (m as any).created_at === 'number',
        )
        .slice(-100)
    : undefined;

  return {
    code: x.code,
    token: x.token,
    appId: typeof x.appId === 'string' && x.appId ? x.appId : DEFAULT_FEEDBACK_APP_ID,
    kind,
    status,
    summary: x.summary,
    ...(typeof x.description === 'string' ? { description: x.description } : {}),
    createdAt,
    updatedAt,
    ...(typeof x.messageCount === 'number' ? { messageCount: x.messageCount } : {}),
    ...(authorReadAt !== undefined ? { authorReadAt } : {}),
    ...(authorLastSeen !== undefined ? { authorLastSeen } : {}),
    lastSeen,
    unreadCount,
    ...(typeof x.latestUserMessageId === 'number' ? { latestUserMessageId: x.latestUserMessageId } : {}),
    ...(typeof x.latestAdminMessageId === 'number' ? { latestAdminMessageId: x.latestAdminMessageId } : {}),
    ...(typeof x.attachmentsEnabled === 'boolean' ? { attachmentsEnabled: x.attachmentsEnabled } : {}),
    fixedUnseen,
    seenFixedUpdatedAt,
    ...(typeof x.lastSyncedAt === 'number' ? { lastSyncedAt: x.lastSyncedAt } : {}),
    ...(cachedMessages ? { cachedMessages } : {}),
  };
}

export class FeedbackStore {
  private loaded = false;
  private tickets: SavedTicket[] = [];
  private writing: Promise<void> = Promise.resolve();
  constructor(private readonly filePath: string) {}

  private async ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8'));
      if (Array.isArray(raw)) {
        this.tickets = raw
          .map(normalizeSavedTicket)
          .filter((x): x is SavedTicket => x !== null)
          .filter((x) => !x.appId || x.appId === DEFAULT_FEEDBACK_APP_ID);
      }
    } catch {
      this.tickets = [];
    }
  }

  private save(): Promise<void> {
    const task = this.writing.then(async () => {
      await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      await writeFile(tmp, JSON.stringify(this.tickets.slice(0, 50), null, 2), { mode: 0o600 });
      await rename(tmp, this.filePath);
      await chmod(this.filePath, 0o600).catch(() => {});
    });
    this.writing = task.catch(() => {});
    return task;
  }

  async listPublic(): Promise<PublicTicket[]> {
    await this.ensureLoaded();
    return [...this.tickets]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(({ token: _hidden, cachedMessages: _msgs, ...rest }) => rest);
  }

  async listAll(): Promise<SavedTicket[]> {
    await this.ensureLoaded();
    return [...this.tickets].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async get(code: string): Promise<SavedTicket | undefined> {
    await this.ensureLoaded();
    return this.tickets.find((t) => t.code === code);
  }

  async add(ticket: SavedTicket) {
    await this.ensureLoaded();
    const clean = normalizeSavedTicket({
      appId: DEFAULT_FEEDBACK_APP_ID,
      lastSeen: 0,
      unreadCount: 0,
      fixedUnseen: false,
      seenFixedUpdatedAt: 0,
      ...ticket,
    });
    if (!clean) return;
    this.tickets = [clean, ...this.tickets.filter((t) => t.code !== clean.code)].slice(0, 50);
    await this.save();
  }

  async patch(
    code: string,
    updates: Partial<Omit<SavedTicket, 'code' | 'token'>>,
  ): Promise<SavedTicket | undefined> {
    await this.ensureLoaded();
    const row = this.tickets.find((t) => t.code === code);
    if (!row) return undefined;
    if (updates.status !== undefined) row.status = updates.status;
    if (updates.summary !== undefined) row.summary = updates.summary;
    if (updates.description !== undefined) row.description = updates.description;
    if (updates.updatedAt !== undefined) row.updatedAt = Math.max(row.updatedAt, updates.updatedAt);
    if (updates.messageCount !== undefined) row.messageCount = updates.messageCount;
    if (updates.authorReadAt !== undefined) {
      // Never regress a confirmed authorReadAt back to null
      if (updates.authorReadAt !== null || row.authorReadAt === undefined) {
        row.authorReadAt = updates.authorReadAt;
      }
    }
    if (updates.authorLastSeen !== undefined) {
      row.authorLastSeen = Math.max(row.authorLastSeen ?? 0, updates.authorLastSeen);
    }
    if (updates.lastSeen !== undefined) {
      row.lastSeen = Math.max(row.lastSeen ?? 0, updates.lastSeen);
    }
    if (updates.unreadCount !== undefined) {
      row.unreadCount = Math.max(0, Math.floor(updates.unreadCount));
    }
    if (updates.latestUserMessageId !== undefined) {
      row.latestUserMessageId = Math.max(row.latestUserMessageId ?? 0, updates.latestUserMessageId);
    }
    if (updates.latestAdminMessageId !== undefined) {
      row.latestAdminMessageId = Math.max(row.latestAdminMessageId ?? 0, updates.latestAdminMessageId);
    }
    if (updates.attachmentsEnabled !== undefined) {
      row.attachmentsEnabled = updates.attachmentsEnabled;
    }
    if (updates.fixedUnseen !== undefined) {
      row.fixedUnseen = updates.fixedUnseen;
    }
    if (updates.seenFixedUpdatedAt !== undefined) {
      row.seenFixedUpdatedAt = Math.max(row.seenFixedUpdatedAt ?? 0, updates.seenFixedUpdatedAt);
    }
    if (updates.lastSyncedAt !== undefined) {
      row.lastSyncedAt = updates.lastSyncedAt;
    }
    if (updates.cachedMessages !== undefined) {
      row.cachedMessages = updates.cachedMessages.slice(-100);
    }
    await this.save();
    return row;
  }

  /** Merge a live Echo GET /api/ticket/:code response without clearing unread or fixedUnseen. */
  async applyRemoteDetail(code: string, detail: RemoteTicketDetail): Promise<SavedTicket | undefined> {
    await this.ensureLoaded();
    const prev = this.tickets.find((t) => t.code === code);
    if (!prev) return undefined;

    const nextStatus = detail.ticket.status;
    const nextUpdatedAt = Math.max(prev.updatedAt, detail.ticket.updatedAt);
    const effectiveLastSeen =
      typeof detail.lastSeen === 'number'
        ? Math.max(prev.lastSeen ?? 0, detail.lastSeen)
        : (prev.lastSeen ?? 0);
    // If server returned a stale lastSeen lower than our monotonically recorded local lastSeen,
    // compute unread against effectiveLastSeen so already-read replies do not flicker back.
    const serverUnread =
      typeof detail.lastSeen === 'number' && detail.lastSeen < effectiveLastSeen
        ? undefined
        : detail.unreadCount;
    const unreadCount = computeTicketUnread(detail.messages, effectiveLastSeen, serverUnread);

    let fixedUnseen = prev.fixedUnseen ?? false;
    if (nextStatus === 'fixed') {
      if (prev.status !== 'fixed' || (prev.seenFixedUpdatedAt ?? 0) === 0) {
        fixedUnseen = true;
      }
    } else {
      fixedUnseen = false;
    }

    return this.patch(code, {
      status: nextStatus,
      summary: detail.ticket.summary || prev.summary,
      description: detail.ticket.description,
      updatedAt: nextUpdatedAt,
      messageCount: detail.messages.length,
      ...(detail.authorReadAt !== undefined ? { authorReadAt: detail.authorReadAt } : {}),
      ...(detail.authorLastSeen !== undefined ? { authorLastSeen: detail.authorLastSeen } : {}),
      lastSeen: effectiveLastSeen,
      unreadCount,
      latestUserMessageId: maxMessageIdByAuthor(detail.messages, 'user'),
      latestAdminMessageId: maxMessageIdByAuthor(detail.messages, 'admin'),
      ...(detail.attachmentsEnabled !== undefined
        ? { attachmentsEnabled: detail.attachmentsEnabled }
        : {}),
      fixedUnseen,
      lastSyncedAt: Date.now(),
      cachedMessages: detail.messages,
    });
  }
}

export const DEFAULT_FEEDBACK_SUBMIT_TIMEOUT_MS = 12_000;
export const DEFAULT_FEEDBACK_QUERY_TIMEOUT_MS = 10_000;

export interface FeedbackRemoteOptions {
  timeoutMs?: number;
  proxy?: string;
  fetchImpl?: typeof fetch;
}

export class FeedbackNetworkError extends Error {
  constructor(
    message: string,
    readonly kind: 'timeout' | 'network',
    readonly status: 504 | 502,
  ) {
    super(message);
    this.name = 'FeedbackNetworkError';
  }
}

function normalizeRemoteOpts(
  fetchOrOpts?: typeof fetch | FeedbackRemoteOptions,
): FeedbackRemoteOptions {
  if (typeof fetchOrOpts === 'function') return { fetchImpl: fetchOrOpts };
  return fetchOrOpts ?? {};
}

async function feedbackFetch(
  url: string,
  init: RequestInit,
  defaultTimeoutMs: number,
  fetchOrOpts?: typeof fetch | FeedbackRemoteOptions,
): Promise<Response> {
  const opts = normalizeRemoteOpts(fetchOrOpts);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : defaultTimeoutMs;
  const reqInit: RequestInit & { proxy?: string } = {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
    ...(opts.proxy ? { proxy: opts.proxy } : {}),
  };
  try {
    return await fetchImpl(url, reqInit as RequestInit);
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isTimeout =
      name === 'TimeoutError' ||
      name === 'AbortError' ||
      /\b(timed?\s*out|timeout|aborted)\b/i.test(rawMsg);
    if (isTimeout) {
      const sec = Math.max(1, Math.round(timeoutMs / 1000));
      throw new FeedbackNetworkError(
        `连接 Echo 反馈服务超时（${sec}s），当前网络可能无法直连反馈服务。请检查服务器网络/代理，或改用下方「GitHub Issue」/「复制脱敏包」反馈。`,
        'timeout',
        504,
      );
    }
    throw new FeedbackNetworkError(
      '无法连接 Echo 反馈服务，当前网络可能受限或 DNS 异常。请检查服务器网络/代理，或改用下方「GitHub Issue」/「复制脱敏包」反馈。',
      'network',
      502,
    );
  }
}

export function resolveFeedbackUrl(configured?: string): string {
  return (configured || DEFAULT_FEEDBACK_URL || '').trim().replace(/\/+$/, '');
}

export async function remoteSubmitFeedback(
  baseUrl: string,
  payload: Record<string, unknown>,
  fetchOrOpts?: typeof fetch | FeedbackRemoteOptions,
): Promise<{
  ticketCode: string;
  token: string;
  appId: string;
  status: FeedbackStatus;
  createdAt: number;
}> {
  const res = await feedbackFetch(
    `${baseUrl}/api/feedback`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId: DEFAULT_FEEDBACK_APP_ID, ...payload }),
    },
    DEFAULT_FEEDBACK_SUBMIT_TIMEOUT_MS,
    fetchOrOpts,
  );
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
  const ticketCode = typeof data.ticketCode === 'string' ? data.ticketCode.trim() : '';
  const token = typeof data.token === 'string' ? data.token.trim() : '';
  if (!/^FP-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(ticketCode) || !token) {
    throw new Error('Invalid ticket receipt returned by Echo.');
  }
  return {
    ticketCode,
    token,
    appId: typeof data.appId === 'string' && data.appId ? data.appId : DEFAULT_FEEDBACK_APP_ID,
    status: (data.status as FeedbackStatus) || 'open',
    createdAt: Number(data.createdAt) || Date.now(),
  };
}

export async function remoteGetTicket(
  baseUrl: string,
  code: string,
  token: string,
  fetchOrOpts?: typeof fetch | FeedbackRemoteOptions,
): Promise<RemoteTicketDetail> {
  const res = await feedbackFetch(
    `${baseUrl}/api/ticket/${encodeURIComponent(code)}`,
    {
      headers: { 'x-ticket-token': token },
    },
    DEFAULT_FEEDBACK_QUERY_TIMEOUT_MS,
    fetchOrOpts,
  );
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
  const rawTicket = (data.ticket ?? {}) as Record<string, unknown>;
  const messages: FeedbackMessage[] = Array.isArray(data.messages)
    ? (data.messages as Record<string, unknown>[])
        .filter((m) => m && (m.author === 'user' || m.author === 'admin') && typeof m.body === 'string')
        .map((m) => ({
          ...(typeof m.id === 'number' ? { id: m.id } : {}),
          author: m.author as 'user' | 'admin',
          body: String(m.body),
          created_at: Number(m.created_at) || 0,
        }))
    : [];
  const detail: RemoteTicketDetail = {
    ticket: {
      code: String(rawTicket.code || code),
      ...(typeof rawTicket.appId === 'string' ? { appId: rawTicket.appId } : {}),
      ...(typeof rawTicket.appName === 'string' ? { appName: rawTicket.appName } : {}),
      kind:
        rawTicket.kind === 'false_positive' || rawTicket.kind === 'suggestion'
          ? rawTicket.kind
          : 'bug',
      status:
        rawTicket.status === 'in_progress' ||
        rawTicket.status === 'fixed' ||
        rawTicket.status === 'closed'
          ? rawTicket.status
          : 'open',
      ...(typeof rawTicket.source === 'string' ? { source: rawTicket.source } : {}),
      summary: String(rawTicket.summary || ''),
      description: String(rawTicket.description || ''),
      createdAt: Number(rawTicket.createdAt) || 0,
      updatedAt: Number(rawTicket.updatedAt) || Number(rawTicket.createdAt) || 0,
    },
    messages,
  };
  if (typeof data.authorReadAt === 'number' || data.authorReadAt === null) {
    detail.authorReadAt = data.authorReadAt;
  }
  if (typeof data.authorLastSeen === 'number' && Number.isFinite(data.authorLastSeen)) {
    detail.authorLastSeen = data.authorLastSeen;
  }
  if (typeof data.lastSeen === 'number' && Number.isFinite(data.lastSeen)) {
    detail.lastSeen = data.lastSeen;
  }
  if (typeof data.unreadCount === 'number' && Number.isFinite(data.unreadCount)) {
    detail.unreadCount = data.unreadCount;
  }
  if (typeof data.attachmentsEnabled === 'boolean') {
    detail.attachmentsEnabled = data.attachmentsEnabled;
  }
  if (Array.isArray(data.attachments)) {
    detail.attachments = data.attachments as FeedbackAttachment[];
  }
  return detail;
}

export async function remoteMarkTicketRead(
  baseUrl: string,
  code: string,
  token: string,
  messageId: number,
  fetchOrOpts?: typeof fetch | FeedbackRemoteOptions,
): Promise<{ ok: boolean; lastSeen: number }> {
  if (!Number.isSafeInteger(messageId) || messageId < 1) {
    throw new Error('Invalid messageId.');
  }
  const res = await feedbackFetch(
    `${baseUrl}/api/ticket/${encodeURIComponent(code)}/read`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ticket-token': token },
      body: JSON.stringify({ messageId }),
    },
    DEFAULT_FEEDBACK_QUERY_TIMEOUT_MS,
    fetchOrOpts,
  );
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
  return {
    ok: true,
    lastSeen:
      typeof data.lastSeen === 'number' && Number.isFinite(data.lastSeen)
        ? data.lastSeen
        : messageId,
  };
}

export async function remoteReplyTicket(
  baseUrl: string,
  code: string,
  token: string,
  body: string,
  fetchOrOpts?: typeof fetch | FeedbackRemoteOptions,
): Promise<{ ok: boolean; status: FeedbackStatus; createdAt: number; messageId?: number }> {
  const res = await feedbackFetch(
    `${baseUrl}/api/ticket/${encodeURIComponent(code)}/reply`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ticket-token': token },
      body: JSON.stringify({ body }),
    },
    DEFAULT_FEEDBACK_QUERY_TIMEOUT_MS,
    fetchOrOpts,
  );
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
  return {
    ok: true,
    status: (data.status as FeedbackStatus) || 'open',
    createdAt: Number(data.createdAt) || Date.now(),
    ...(typeof data.messageId === 'number' && Number.isSafeInteger(data.messageId)
      ? { messageId: data.messageId }
      : {}),
  };
}
