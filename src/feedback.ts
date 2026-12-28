import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { redactJobForExport } from './export-redact';
import type { Job } from './types';

/**
 * Default deployed Cloudflare Worker endpoint for in-app feedback.
 * Leave empty until your Worker is deployed (see feedback-worker/README.md);
 * users can also override via MAGPIE_FINGERPRINT_FEEDBACK_URL or `--feedback-url`.
 */
export const DEFAULT_FEEDBACK_URL = 'https://shmi1y-feedback.shmi1y.workers.dev';

export type FeedbackKind = 'bug' | 'false_positive' | 'suggestion';
export type FeedbackSource = 'magpie' | 'standalone' | 'web';
export type FeedbackStatus = 'open' | 'in_progress' | 'fixed' | 'closed';

export interface SavedTicket {
  code: string;
  token: string;
  kind: FeedbackKind;
  status: FeedbackStatus;
  summary: string;
  createdAt: number;
  updatedAt: number;
  messageCount?: number;
}

export interface FeedbackMessage {
  id?: number;
  author: 'user' | 'admin';
  body: string;
  created_at: number;
}

const SECRET_RE =
  /\b(?:sk-[a-zA-Z0-9_-]{12,}|sk-ant-[a-zA-Z0-9_-]{12,}|ghp_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,}|re_[a-zA-Z0-9_]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._\-+=]{12,}/gi;

export function scrubText(raw: string): string {
  return raw.replace(BEARER_RE, 'Bearer [redacted]').replace(SECRET_RE, '[redacted-key]');
}

export function buildDiagnostics(params: {
  version: string;
  source: FeedbackSource;
  gatewayReachable: boolean;
  bankBuiltAt?: string;
  bankModelCount?: number;
  lastJob?: Job;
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
    diag.lastJob = {
      state: clean.state,
      method: clean.config.method ?? 'fingerprint',
      api: clean.config.api,
      effort: clean.config.effort,
      external: clean.external ?? null,
      targetCount: clean.config.targets.length,
      results: clean.results.slice(0, 5).map((r) => ({
        model: r.target.model,
        state: r.state,
        verdict: r.verdict?.automatic ?? null,
        reason: r.verdict?.reason ?? null,
        bestMatch: r.verdict?.best ?? null,
        service: r.service ?? null,
        error: r.error ? scrubText(r.error).slice(0, 300) : null,
      })),
    };
  }
  return diag;
}

export class FeedbackStore {
  private loaded = false;
  private tickets: SavedTicket[] = [];
  constructor(private readonly filePath: string) {}

  private async ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8'));
      if (Array.isArray(raw)) {
        this.tickets = raw.filter(
          (x): x is SavedTicket =>
            x && typeof x.code === 'string' && typeof x.token === 'string' && typeof x.summary === 'string',
        );
      }
    } catch {
      this.tickets = [];
    }
  }

  private async save() {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, JSON.stringify(this.tickets.slice(0, 50), null, 2), { mode: 0o600 });
    await rename(tmp, this.filePath);
    await chmod(this.filePath, 0o600).catch(() => {});
  }

  async listPublic(): Promise<Array<Omit<SavedTicket, 'token'>>> {
    await this.ensureLoaded();
    return this.tickets.map(({ token: _hidden, ...rest }) => rest);
  }

  async get(code: string): Promise<SavedTicket | undefined> {
    await this.ensureLoaded();
    return this.tickets.find((t) => t.code === code);
  }

  async add(ticket: SavedTicket) {
    await this.ensureLoaded();
    this.tickets = [ticket, ...this.tickets.filter((t) => t.code !== ticket.code)].slice(0, 50);
    await this.save();
  }

  async patch(code: string, updates: Partial<Pick<SavedTicket, 'status' | 'updatedAt' | 'messageCount'>>) {
    await this.ensureLoaded();
    const row = this.tickets.find((t) => t.code === code);
    if (!row) return;
    if (updates.status) row.status = updates.status;
    if (updates.updatedAt != null) row.updatedAt = updates.updatedAt;
    if (updates.messageCount != null) row.messageCount = updates.messageCount;
    await this.save();
  }
}

export function resolveFeedbackUrl(configured?: string): string {
  return (configured || DEFAULT_FEEDBACK_URL || '').trim().replace(/\/+$/, '');
}

export async function remoteSubmitFeedback(
  baseUrl: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ticketCode: string; token: string; status: FeedbackStatus; createdAt: number }> {
  const res = await fetchImpl(`${baseUrl}/api/feedback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
  return {
    ticketCode: String(data.ticketCode),
    token: String(data.token),
    status: (data.status as FeedbackStatus) || 'open',
    createdAt: Number(data.createdAt) || Date.now(),
  };
}

export async function remoteGetTicket(
  baseUrl: string,
  code: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ticket: { code: string; status: FeedbackStatus; summary: string; description: string; updatedAt: number; createdAt: number; kind: FeedbackKind }; messages: FeedbackMessage[] }> {
  const res = await fetchImpl(`${baseUrl}/api/ticket/${encodeURIComponent(code)}`, {
    headers: { 'x-ticket-token': token },
    signal: AbortSignal.timeout(10000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
  return data as any;
}

export async function remoteReplyTicket(
  baseUrl: string,
  code: string,
  token: string,
  body: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: FeedbackStatus; createdAt: number }> {
  const res = await fetchImpl(`${baseUrl}/api/ticket/${encodeURIComponent(code)}/reply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ticket-token': token },
    body: JSON.stringify({ body }),
    signal: AbortSignal.timeout(10000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
  return {
    ok: true,
    status: (data.status as FeedbackStatus) || 'open',
    createdAt: Number(data.createdAt) || Date.now(),
  };
}
