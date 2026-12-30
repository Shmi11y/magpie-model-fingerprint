export const DEFAULT_FEEDBACK_URL = 'https://shmi1y-feedback.shmi1y.workers.dev';
export const DEFAULT_FEEDBACK_APP_ID = 'magpie-fingerprint';

export type FeedbackKind = 'bug' | 'false_positive' | 'suggestion';
export type FeedbackSource = 'magpie' | 'standalone' | 'web';
export type FeedbackStatus = 'open' | 'in_progress' | 'fixed' | 'closed';

export interface FeedbackMessage {
  id?: number;
  author: 'user' | 'admin';
  body: string;
  created_at: number;
}

export interface FeedbackAttachment {
  id: string;
  messageId?: number | null;
  mime?: string;
  size?: number;
  createdAt?: number;
}

export interface SavedTicket {
  code: string;
  token: string;
  appId?: string;
  kind: FeedbackKind;
  status: FeedbackStatus;
  summary: string;
  description?: string;
  createdAt: number;
  updatedAt: number;
  messageCount?: number;
  /** Echo 2.0: Unix ms when author first confirmed reading original ticket; null = unconfirmed; undefined = legacy server. */
  authorReadAt?: number | null;
  /** Echo 2.0: Highest author==='user' follow-up message ID seen by author (0 initial; undefined = legacy server). */
  authorLastSeen?: number;
  /** Echo 2.0: Highest author==='admin' reply message ID read by user. */
  lastSeen?: number;
  /** Count of unread author==='admin' replies. */
  unreadCount?: number;
  /** Highest author==='user' follow-up message ID in this ticket (for list-level follow-up read indicator). */
  latestUserMessageId?: number;
  /** Highest author==='admin' message ID in this ticket. */
  latestAdminMessageId?: number;
  /** Server-controlled attachments capability flag. */
  attachmentsEnabled?: boolean;
  /** Local independent fixed-progress reminder (never coupled to unreadCount). */
  fixedUnseen?: boolean;
  /** Server updatedAt last acknowledged when viewing a fixed ticket. */
  seenFixedUpdatedAt?: number;
  /** Last successful sync timestamp (Unix ms). */
  lastSyncedAt?: number;
  /** Local offline cache of messages (never contains credentials). */
  cachedMessages?: FeedbackMessage[];
}

export type PublicTicket = Omit<SavedTicket, 'token' | 'cachedMessages'>;

export interface FeedbackSummary {
  totalCount: number;
  totalUnread: number;
  fixedUnseenCount: number;
}

export interface RemoteTicketDetail {
  ticket: {
    code: string;
    appId?: string;
    appName?: string;
    kind: FeedbackKind;
    status: FeedbackStatus;
    source?: string;
    summary: string;
    description: string;
    createdAt: number;
    updatedAt: number;
  };
  messages: FeedbackMessage[];
  authorReadAt?: number | null;
  authorLastSeen?: number;
  lastSeen?: number;
  unreadCount?: number;
  attachmentsEnabled?: boolean;
  attachments?: FeedbackAttachment[];
}

const SECRET_RE =
  /\b(?:sk-[a-zA-Z0-9_-]{12,}|sk-ant-[a-zA-Z0-9_-]{12,}|ghp_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,}|re_[a-zA-Z0-9_]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._\-+=]{8,}/gi;
const HEADER_SECRET_RE =
  /\b(authorization|x-api-key|x-ticket-token)\s*[:=]\s*(?:Bearer\s+)?[^\s;,]{6,}/gi;
const COOKIE_RE = /\b(cookie|set-cookie)\s*[:=]\s*[^\r\n;]{4,}/gi;
const URL_RE = /https?:\/\/[^\s'"<>]+/gi;
const PUBLIC_URL_HOSTS = new Set(['github.com', 'www.github.com', 'www.npmjs.com', 'npmjs.com']);

export function scrubText(raw: string): string {
  return raw
    .replace(URL_RE, (match) => {
      try {
        const u = new URL(match);
        if (!u.username && !u.password && PUBLIC_URL_HOSTS.has(u.hostname.toLowerCase())) {
          return match;
        }
        return `${u.protocol}//[redacted-host]`;
      } catch {
        return '[redacted-url]';
      }
    })
    .replace(COOKIE_RE, '$1: [redacted]')
    .replace(HEADER_SECRET_RE, '$1: [redacted]')
    .replace(BEARER_RE, 'Bearer [redacted]')
    .replace(SECRET_RE, '[redacted-key]');
}
