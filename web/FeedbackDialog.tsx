import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowClockwise,
  ArrowDown,
  ArrowLeft,
  ArrowSquareOut,
  ChatCircleDots,
  Check,
  CheckCircle,
  Checks,
  Clipboard,
  Clock,
  Eye,
  PaperPlaneTilt,
  Sparkle,
  WarningCircle,
  Wrench,
  X,
} from '@phosphor-icons/react';
import { copyText } from './clipboard';
import {
  scrubText,
  type FeedbackAttachment,
  type FeedbackKind,
  type FeedbackMessage,
  type FeedbackStatus,
  type FeedbackSummary,
  type PublicTicket,
} from '../src/feedback-shared';

export type TrFn = (cn: string, tw: string, en: string) => string;
export type ApiFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export interface FeedbackPrefill {
  seq: number;
  kind?: FeedbackKind;
  summary?: string;
  description?: string;
  jobId?: string;
  resultId?: string;
  contextLabel?: string;
  recentError?: string;
  initialTab?: 'new' | 'mine';
  openCode?: string;
}

export interface FeedbackListResponse {
  configured: boolean;
  appId?: string;
  issuesUrl: string;
  submitTimeoutMs?: number;
  tickets: PublicTicket[];
  summary: FeedbackSummary;
  syncedAt?: number;
  failedCodes?: string[];
}

export interface TicketDetailResponse {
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
  fixedUnseen?: boolean;
  offline?: boolean;
  offlineError?: string;
}

const KIND_META: Record<
  FeedbackKind,
  { label: [string, string, string]; desc: [string, string, string] }
> = {
  bug: {
    label: ['问题反馈', '問題回報', 'Bug report'],
    desc: ['报错、403、界面或功能异常', '報錯、403、介面或功能異常', 'Errors, 403s, or broken UI'],
  },
  suggestion: {
    label: ['功能建议', '功能建議', 'Suggestion'],
    desc: ['新功能想法或交互优化', '新功能想法或互動最佳化', 'Feature ideas & UX polish'],
  },
  false_positive: {
    label: ['误判样本', '誤判樣本', 'False positive'],
    desc: ['模型指纹或快测判定偏差', '模型指紋或快測判定偏差', 'Fingerprint or probe mismatch'],
  },
};

const STATUS_LABELS: Record<FeedbackStatus, [string, string, string]> = {
  open: ['待处理', '待處理', 'Pending'],
  in_progress: ['正在处理', '正在處理', 'In progress'],
  fixed: ['已修复', '已修復', 'Fixed'],
  closed: ['已关闭', '已關閉', 'Closed'],
};

function fmtTime(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '';
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

export function FeedbackDialog({
  open,
  onClose,
  tr,
  api,
  standalone,
  recentError,
  lastJobId,
  prefill,
  onSummaryChange,
}: {
  open: boolean;
  onClose: () => void;
  tr: TrFn;
  api: ApiFn;
  standalone: boolean;
  recentError?: string;
  lastJobId?: string;
  prefill?: FeedbackPrefill | null;
  onSummaryChange?: (summary: FeedbackSummary, tickets: PublicTicket[]) => void;
}) {
  const [tab, setTab] = useState<'new' | 'mine'>('mine');
  const [configured, setConfigured] = useState(true);
  const [issuesUrl, setIssuesUrl] = useState(
    'https://github.com/Shmi11y/magpie-model-fingerprint/issues/new',
  );
  const [submitTimeoutMs, setSubmitTimeoutMs] = useState(12000);
  const [tickets, setTickets] = useState<PublicTicket[]>([]);
  const [summaryStats, setSummaryStats] = useState<FeedbackSummary>({
    totalCount: 0,
    totalUnread: 0,
    fixedUnseenCount: 0,
  });
  const [statusFilter, setStatusFilter] = useState<'all' | FeedbackStatus>('all');
  const [syncingList, setSyncingList] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number>(0);

  // New feedback form state
  const [kind, setKind] = useState<FeedbackKind>('bug');
  const [summary, setSummary] = useState('');
  const [description, setDescription] = useState('');
  const [contact, setContact] = useState('');
  const [includeDiag, setIncludeDiag] = useState(true);
  const [consent, setConsent] = useState(false);
  const [scopedJobId, setScopedJobId] = useState<string | undefined>(undefined);
  const [scopedResultId, setScopedResultId] = useState<string | undefined>(undefined);
  const [scopedError, setScopedError] = useState<string | undefined>(undefined);
  const [contextLabel, setContextLabel] = useState<string | undefined>(undefined);
  const [previewJson, setPreviewJson] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitRemainSec, setSubmitRemainSec] = useState<number | null>(null);
  const [submitFailed, setSubmitFailed] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [receipt, setReceipt] = useState<{ code: string; warning?: string } | null>(null);
  const [notice, setNotice] = useState<{
    ok: boolean;
    text: string;
    fallbackActions?: boolean;
  } | null>(null);

  // Detail & conversation state
  const [activeCode, setActiveCode] = useState('');
  const [detail, setDetail] = useState<TicketDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [draftsByCode, setDraftsByCode] = useState<Record<string, string>>({});
  const [scrubReviewCode, setScrubReviewCode] = useState('');
  const [replying, setReplying] = useState(false);

  // Refs to prevent stale overwrite, overlapping requests, and read-sync races
  const listReqSeq = useRef(0);
  const detailReqSeq = useRef(0);
  const listInFlight = useRef(false);
  const detailInFlight = useRef(false);
  const threadScrollRef = useRef<HTMLDivElement>(null);
  const syncedReadRef = useRef<Record<string, number>>({});
  const readInFlightRef = useRef<Record<string, number>>({});
  const pendingReadRef = useRef<Record<string, number>>({});
  const ackedFixedRef = useRef<Record<string, number>>({});
  const lastPrefillSeq = useRef(0);
  const initializedTabRef = useRef(false);
  const apiRef = useRef(api);
  apiRef.current = api;
  const onSummaryChangeRef = useRef(onSummaryChange);
  onSummaryChangeRef.current = onSummaryChange;

  const applyListState = useCallback((res: FeedbackListResponse) => {
    setConfigured(res.configured);
    if (res.issuesUrl) setIssuesUrl(res.issuesUrl);
    if (typeof res.submitTimeoutMs === 'number' && res.submitTimeoutMs >= 2000) {
      setSubmitTimeoutMs(res.submitTimeoutMs);
    }
    setTickets(res.tickets);
    setSummaryStats(res.summary);
    if (res.syncedAt) setLastSyncedAt(res.syncedAt);
    onSummaryChangeRef.current?.(res.summary, res.tickets);
  }, []);

  const loadLocalList = useCallback(async () => {
    const seq = ++listReqSeq.current;
    try {
      const res = await apiRef.current<FeedbackListResponse>('api/feedback');
      if (seq !== listReqSeq.current) return null;
      applyListState(res);
      return res;
    } catch (e) {
      if (seq === listReqSeq.current) {
        setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
      }
      return null;
    }
  }, [applyListState]);

  const syncRemoteList = useCallback(
    async (silent = false) => {
      if (listInFlight.current) return null;
      listInFlight.current = true;
      const seq = ++listReqSeq.current;
      if (!silent) setSyncingList(true);
      try {
        const res = await apiRef.current<FeedbackListResponse>('api/feedback/sync', {
          method: 'POST',
          body: '{}',
        });
        if (seq !== listReqSeq.current) return null;
        applyListState(res);
        return res;
      } catch (e) {
        if (!silent && seq === listReqSeq.current) {
          setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
        }
        return null;
      } finally {
        listInFlight.current = false;
        if (!silent) setSyncingList(false);
      }
    },
    [applyListState],
  );

  const fetchDetail = useCallback(
    async (code: string, opts?: { silent?: boolean }) => {
      if (!code) return null;
      if (opts?.silent && detailInFlight.current) return null;
      detailInFlight.current = true;
      const seq = ++detailReqSeq.current;
      if (!opts?.silent) setLoadingDetail(true);
      try {
        const res = await apiRef.current<TicketDetailResponse>(
          `api/feedback/${encodeURIComponent(code)}`,
        );
        if (seq !== detailReqSeq.current) return null;
        setDetail((prev) => {
          // Guard against stale response regressing monotonic read/authorRead timestamps
          if (prev && prev.ticket.code === res.ticket.code) {
            const mergedLastSeen = Math.max(prev.lastSeen ?? 0, res.lastSeen ?? 0);
            const mergedAuthorLastSeen =
              res.authorLastSeen !== undefined || prev.authorLastSeen !== undefined
                ? Math.max(prev.authorLastSeen ?? 0, res.authorLastSeen ?? 0)
                : undefined;
            const mergedAuthorReadAt =
              typeof res.authorReadAt === 'number'
                ? res.authorReadAt
                : typeof prev.authorReadAt === 'number'
                  ? prev.authorReadAt
                  : res.authorReadAt;
            return {
              ...res,
              lastSeen: mergedLastSeen,
              ...(mergedAuthorLastSeen !== undefined ? { authorLastSeen: mergedAuthorLastSeen } : {}),
              ...(mergedAuthorReadAt !== undefined ? { authorReadAt: mergedAuthorReadAt } : {}),
            };
          }
          return res;
        });
        if (typeof res.lastSeen === 'number') {
          syncedReadRef.current[code] = Math.max(syncedReadRef.current[code] ?? 0, res.lastSeen);
        }
        // Keep left list row aligned without re-fetching Echo
        void loadLocalList();
        return res;
      } catch (e) {
        if (!opts?.silent && seq === detailReqSeq.current) {
          setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
        }
        return null;
      } finally {
        detailInFlight.current = false;
        if (!opts?.silent) setLoadingDetail(false);
      }
    },
    [loadLocalList],
  );

  // Sync user's read position ONLY when an unread admin message is genuinely visible in the open detail pane
  const syncReadUpTo = useCallback(
    async (code: string, messageId: number) => {
      if (!code || !Number.isSafeInteger(messageId) || messageId < 1) return;
      if (!open || tab !== 'mine' || activeCode !== code) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const alreadySynced = syncedReadRef.current[code] ?? 0;
      if (messageId <= alreadySynced) return;
      if (readInFlightRef.current[code]) {
        pendingReadRef.current[code] = Math.max(pendingReadRef.current[code] ?? 0, messageId);
        return;
      }
      readInFlightRef.current[code] = messageId;
      try {
        const res = await apiRef.current<{
          ok: boolean;
          lastSeen: number;
          unreadCount: number;
          summary: FeedbackSummary;
        }>(`api/feedback/${encodeURIComponent(code)}/read`, {
          method: 'POST',
          body: JSON.stringify({ messageId }),
        });
        const nextSeen = Math.max(syncedReadRef.current[code] ?? 0, res.lastSeen);
        syncedReadRef.current[code] = nextSeen;
        setDetail((prev) =>
          prev && prev.ticket.code === code
            ? {
                ...prev,
                lastSeen: Math.max(prev.lastSeen ?? 0, nextSeen),
                unreadCount: res.unreadCount,
              }
            : prev,
        );
        setTickets((prev) => {
          const next = prev.map((t) =>
            t.code === code
              ? { ...t, lastSeen: Math.max(t.lastSeen ?? 0, nextSeen), unreadCount: res.unreadCount }
              : t,
          );
          if (res.summary) {
            setSummaryStats(res.summary);
            onSummaryChangeRef.current?.(res.summary, next);
          }
          return next;
        });
      } catch {
        // Retain unsynced target so next foreground/scroll pass retries cleanly
        pendingReadRef.current[code] = Math.max(pendingReadRef.current[code] ?? 0, messageId);
      } finally {
        delete readInFlightRef.current[code];
        const queued = pendingReadRef.current[code];
        if (queued && queued > (syncedReadRef.current[code] ?? 0)) {
          delete pendingReadRef.current[code];
          setTimeout(() => void syncReadUpTo(code, queued), 1500);
        }
      }
    },
    [activeCode, open, tab],
  );

  // Independently acknowledge fixed progress reminder when user views a fixed ticket detail
  const ackFixedProgress = useCallback(
    async (code: string, updatedAt: number) => {
      if (!code || !open || tab !== 'mine' || activeCode !== code) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if ((ackedFixedRef.current[code] ?? 0) >= updatedAt) return;
      ackedFixedRef.current[code] = updatedAt;
      try {
        const res = await apiRef.current<{ ok: boolean; fixedUnseen: boolean; summary: FeedbackSummary }>(
          `api/feedback/${encodeURIComponent(code)}/ack-progress`,
          {
            method: 'POST',
            body: JSON.stringify({ updatedAt }),
          },
        );
        setDetail((prev) =>
          prev && prev.ticket.code === code ? { ...prev, fixedUnseen: false } : prev,
        );
        setTickets((prev) => {
          const next = prev.map((t) => (t.code === code ? { ...t, fixedUnseen: false } : t));
          if (res.summary) {
            setSummaryStats(res.summary);
            onSummaryChangeRef.current?.(res.summary, next);
          }
          return next;
        });
      } catch {
        delete ackedFixedRef.current[code];
      }
    },
    [activeCode, open, tab],
  );

  // Apply external prefill (e.g. one-click from failed/degraded result or toast click)
  useEffect(() => {
    if (!prefill || prefill.seq === lastPrefillSeq.current) return;
    lastPrefillSeq.current = prefill.seq;
    setNotice(null);
    setReceipt(null);
    if (prefill.openCode) {
      setTab('mine');
      setActiveCode(prefill.openCode);
      void fetchDetail(prefill.openCode);
      return;
    }
    if (prefill.initialTab) {
      setTab(prefill.initialTab);
    }
    if (prefill.kind) setKind(prefill.kind);
    if (prefill.summary !== undefined) setSummary(prefill.summary);
    if (prefill.description !== undefined) setDescription(prefill.description);
    setScopedJobId(prefill.jobId);
    setScopedResultId(prefill.resultId);
    setScopedError(prefill.recentError);
    setContextLabel(prefill.contextLabel);
    setShowPreview(false);
    setPreviewJson('');
  }, [fetchDetail, prefill]);

  // On open: load immediately, sync remote tickets, choose initial tab smartly
  useEffect(() => {
    if (!open) {
      initializedTabRef.current = false;
      return;
    }
    setNotice(null);
    void (async () => {
      const localRes = await loadLocalList();
      if (!initializedTabRef.current && !prefill?.openCode && prefill?.initialTab !== 'new') {
        initializedTabRef.current = true;
        if (localRes && localRes.tickets.length > 0) {
          setTab('mine');
          // On desktop wide screens, auto-select the first ticket only if there are NO unread/fixed
          // alerts to prevent accidental read-clearing? No — better keep user in explicit control
          // when unread exist, or let user click! Only auto-refresh if activeCode already set.
        } else {
          setTab('new');
        }
      }
      await syncRemoteList(true);
    })();
  }, [loadLocalList, open, prefill?.initialTab, prefill?.openCode, syncRemoteList]);

  // Foreground active detail 15s polling + visibility/online immediate catch-up
  useEffect(() => {
    if (!open) return;
    const onVisibleOrOnline = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (tab === 'mine' && activeCode) {
        void fetchDetail(activeCode, { silent: true });
      }
      void syncRemoteList(true);
    };
    const detailTimer =
      tab === 'mine' && activeCode
        ? window.setInterval(() => {
            if (document.visibilityState === 'visible') {
              void fetchDetail(activeCode, { silent: true });
            }
          }, 15_000)
        : undefined;
    const listTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void syncRemoteList(true);
      }
    }, 45_000);
    document.addEventListener('visibilitychange', onVisibleOrOnline);
    window.addEventListener('online', onVisibleOrOnline);
    return () => {
      if (detailTimer) window.clearInterval(detailTimer);
      window.clearInterval(listTimer);
      document.removeEventListener('visibilitychange', onVisibleOrOnline);
      window.removeEventListener('online', onVisibleOrOnline);
    };
  }, [activeCode, fetchDetail, open, syncRemoteList, tab]);

  // Genuine viewport observation for unread admin replies (never triggered by list preview or prefetch!)
  useEffect(() => {
    if (!open || tab !== 'mine' || !detail || detail.ticket.code !== activeCode) return;
    if (detail.offline) return;
    if (detail.fixedUnseen) {
      void ackFixedProgress(detail.ticket.code, detail.ticket.updatedAt);
    }
    const lastSeen = detail.lastSeen ?? 0;
    const unreadAdminIds = detail.messages
      .filter((m): m is FeedbackMessage & { id: number } => m.author === 'admin' && typeof m.id === 'number' && m.id > lastSeen)
      .map((m) => m.id);
    if (!unreadAdminIds.length) return;

    const root = threadScrollRef.current;
    if (!root) return;
    const targets = Array.from(root.querySelectorAll<HTMLElement>('[data-unread-admin-id]'));
    if (!targets.length) return;

    let dwellTimer: number | null = null;
    let pendingVisibleMax = 0;
    const scheduleVisibleRead = (maxVisible: number) => {
      if (maxVisible <= 0 || document.visibilityState === 'hidden') return;
      if (maxVisible <= pendingVisibleMax && dwellTimer !== null) return;
      pendingVisibleMax = Math.max(pendingVisibleMax, maxVisible);
      if (dwellTimer !== null) window.clearTimeout(dwellTimer);
      dwellTimer = window.setTimeout(() => {
        dwellTimer = null;
        if (document.visibilityState === 'hidden') return;
        const targetId = pendingVisibleMax;
        if (targetId > 0) void syncReadUpTo(detail.ticket.code, targetId);
      }, 650);
    };

    const checkVisibleNodes = () => {
      if (document.visibilityState === 'hidden') return;
      const rootRect = root.getBoundingClientRect();
      if (rootRect.height === 0) return;
      let maxVisible = 0;
      for (const node of targets) {
        const rect = node.getBoundingClientRect();
        const visibleHeight = Math.min(rect.bottom, rootRect.bottom) - Math.max(rect.top, rootRect.top);
        if (visibleHeight >= Math.min(20, rect.height * 0.4)) {
          const id = Number(node.dataset.unreadAdminId);
          if (Number.isSafeInteger(id) && id > maxVisible) maxVisible = id;
        }
      }
      if (maxVisible > 0) scheduleVisibleRead(maxVisible);
    };

    let io: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          if (document.visibilityState === 'hidden') return;
          let maxVisible = 0;
          for (const entry of entries) {
            if (entry.isIntersecting && entry.intersectionRatio >= 0.35) {
              const id = Number((entry.target as HTMLElement).dataset.unreadAdminId);
              if (Number.isSafeInteger(id) && id > maxVisible) maxVisible = id;
            }
          }
          if (maxVisible > 0) scheduleVisibleRead(maxVisible);
        },
        { root, threshold: [0.35, 0.75] },
      );
      for (const node of targets) io.observe(node);
    }

    const onScrollOrVis = () => checkVisibleNodes();
    root.addEventListener('scroll', onScrollOrVis, { passive: true });
    document.addEventListener('visibilitychange', onScrollOrVis);
    const initialTimer = window.setTimeout(checkVisibleNodes, 200);
    return () => {
      io?.disconnect();
      root.removeEventListener('scroll', onScrollOrVis);
      document.removeEventListener('visibilitychange', onScrollOrVis);
      window.clearTimeout(initialTimer);
      if (dwellTimer !== null) window.clearTimeout(dwellTimer);
    };
  }, [ackFixedProgress, activeCode, detail, open, syncReadUpTo, tab]);

  const effectiveJobId = scopedJobId ?? lastJobId;
  const effectiveError = scopedError ?? recentError;

  const loadPreview = async () => {
    if (showPreview) {
      setShowPreview(false);
      return;
    }
    try {
      const res = await api<{ diagnostics: unknown }>('api/feedback/preview', {
        method: 'POST',
        body: JSON.stringify({
          source: standalone ? 'standalone' : 'magpie',
          recentError: effectiveError,
          jobId: effectiveJobId,
          resultId: scopedResultId,
        }),
      });
      setPreviewJson(JSON.stringify(res.diagnostics, null, 2));
      setShowPreview(true);
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const copyDiagnostics = async () => {
    try {
      const res = await api<{ diagnostics: unknown }>('api/feedback/preview', {
        method: 'POST',
        body: JSON.stringify({
          source: standalone ? 'standalone' : 'magpie',
          recentError: effectiveError,
          jobId: effectiveJobId,
          resultId: scopedResultId,
        }),
      });
      const text = [
        `[${kind}] ${summary || '(待补充标题)'}`,
        description || '(待补充描述)',
        '',
        '```json',
        JSON.stringify(res.diagnostics, null, 2),
        '```',
      ].join('\n');
      if (await copyText(text)) {
        setCopiedDiag(true);
        setTimeout(() => setCopiedDiag(false), 2000);
      }
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const githubIssueHref = useMemo(() => {
    const cleanTitle = scrubText(summary.trim());
    const cleanDesc = scrubText(description.trim());
    const titleParam = cleanTitle ? `[${kind}] ${cleanTitle}` : `[${kind}] `;
    const bodyLines = [
      cleanDesc || tr('（请补充复现步骤与现象）', '（請補充重現步驟與現象）', '(Please add details)'),
      '',
      tr(
        '<!-- 可点击插件内「复制脱敏包」后粘贴到此处 -->',
        '<!-- 可點擊外掛內「複製脫敏包」後貼上到此處 -->',
        '<!-- Click "Copy diagnostics" in the plugin and paste below -->',
      ),
    ];
    const bodyParam = bodyLines.join('\n').slice(0, 1800);
    return `${issuesUrl}?title=${encodeURIComponent(titleParam)}&body=${encodeURIComponent(bodyParam)}`;
  }, [description, issuesUrl, kind, summary, tr]);

  useEffect(() => {
    if (!submitting) {
      setSubmitRemainSec(null);
      return;
    }
    const deadline = Date.now() + submitTimeoutMs;
    const tick = () => {
      setSubmitRemainSec(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [submitTimeoutMs, submitting]);

  const submit = async () => {
    if (submitting) return;
    if (!summary.trim() || !description.trim()) {
      setNotice({
        ok: false,
        text: tr(
          '请先填写标题和问题描述。',
          '請先填寫標題與問題描述。',
          'Please fill in both summary and description.',
        ),
      });
      return;
    }
    if (!consent) {
      setNotice({
        ok: false,
        text: tr(
          '请先勾选同意上传脱敏信息。',
          '請先勾選同意上傳脫敏資訊。',
          'Please confirm consent before sending.',
        ),
      });
      return;
    }
    setSubmitting(true);
    setNotice(null);
    setReceipt(null);
    try {
      const res = await api<{ ticketCode: string; status: FeedbackStatus; saveWarning?: string }>(
        'api/feedback',
        {
          method: 'POST',
          body: JSON.stringify({
            kind,
            source: standalone ? 'standalone' : 'magpie',
            summary: summary.trim(),
            description: description.trim(),
            contact: contact.trim(),
            includeDiagnostics: includeDiag,
            consent: true,
            recentError: effectiveError,
            jobId: effectiveJobId,
            resultId: scopedResultId,
          }),
        },
      );
      setSummary('');
      setDescription('');
      setConsent(false);
      setSubmitFailed(false);
      setScopedJobId(undefined);
      setScopedResultId(undefined);
      setScopedError(undefined);
      setContextLabel(undefined);
      setShowPreview(false);
      setPreviewJson('');
      setReceipt({ code: res.ticketCode, warning: res.saveWarning });
      await loadLocalList();
    } catch (e) {
      setSubmitFailed(true);
      const raw = e instanceof Error ? e.message : String(e);
      const text = /\b(timed?\s*out|timeout|aborted|fetch failed|unable to connect)\b/i.test(raw)
        ? tr(
            `连接 Echo 超时或不可达（${raw}），请检查服务器网络/代理，或改用下方 GitHub Issue / 复制脱敏包。`,
            `連線 Echo 逾時或無法存取（${raw}），請檢查伺服器網路/代理，或改用下方 GitHub Issue / 複製脫敏包。`,
            `Could not reach Echo (${raw}). Check server network/proxy or use GitHub Issue / Copy diagnostics below.`,
          )
        : raw;
      setNotice({ ok: false, text, fallbackActions: true });
    } finally {
      setSubmitting(false);
    }
  };

  const openTicket = async (code: string) => {
    setActiveCode(code);
    setNotice(null);
    setScrubReviewCode('');
    if (detail?.ticket.code !== code) setDetail(null);
    await fetchDetail(code);
  };

  const activeDraft = activeCode ? draftsByCode[activeCode] ?? '' : '';

  const setActiveDraft = (val: string) => {
    if (!activeCode) return;
    setScrubReviewCode('');
    setDraftsByCode((prev) => ({ ...prev, [activeCode]: val }));
  };

  const sendReply = async () => {
    if (!activeCode || replying) return;
    const raw = activeDraft.trim();
    if (!raw) return;
    const scrubbed = scrubText(raw);
    if (scrubbed !== raw && scrubReviewCode !== activeCode) {
      setDraftsByCode((prev) => ({ ...prev, [activeCode]: scrubbed }));
      setScrubReviewCode(activeCode);
      setNotice({
        ok: false,
        text: tr(
          '检测到可能的密钥/凭证内容，已自动脱敏。请复核输入框内容后再次点击发送。',
          '偵測到可能的金鑰/憑證內容，已自動脫敏。請複核後再次點擊傳送。',
          'Possible secret detected and redacted. Review the updated text and send again.',
        ),
      });
      return;
    }
    setReplying(true);
    setNotice(null);
    setScrubReviewCode('');
    try {
      await api(`api/feedback/${encodeURIComponent(activeCode)}/reply`, {
        method: 'POST',
        body: JSON.stringify({ body: scrubbed }),
      });
      setDraftsByCode((prev) => ({ ...prev, [activeCode]: '' }));
      await fetchDetail(activeCode);
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setReplying(false);
    }
  };

  const filteredTickets = useMemo(() => {
    if (statusFilter === 'all') return tickets;
    return tickets.filter((t) => t.status === statusFilter);
  }, [statusFilter, tickets]);

  const firstUnreadAdminId = useMemo(() => {
    if (!detail) return null;
    const seen = detail.lastSeen ?? 0;
    const first = detail.messages.find(
      (m) => m.author === 'admin' && typeof m.id === 'number' && m.id > seen,
    );
    return first?.id ?? null;
  }, [detail]);

  const scrollToFirstUnread = () => {
    if (!firstUnreadAdminId || !threadScrollRef.current) return;
    const el = threadScrollRef.current.querySelector<HTMLElement>(
      `[data-unread-admin-id="${firstUnreadAdminId}"]`,
    );
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  if (!open) return null;

  const renderPipeline = (d: TicketDetailResponse) => {
    const st = d.ticket.status;
    const hasAuthorRead = typeof d.authorReadAt === 'number';
    const isFixed = st === 'fixed';
    const isClosed = st === 'closed';
    const isProcessing = st === 'in_progress' || isFixed || isClosed;

    const step2State = hasAuthorRead ? 'done' : 'pending';
    const step3State =
      st === 'in_progress' ? 'active' : isFixed || isClosed ? 'done' : 'pending';
    const step4State = isFixed ? 'done-ok' : isClosed ? 'done' : 'pending';

    const link1 = step2State !== 'pending' ? ' link-accent' : '';
    const link2 = step3State !== 'pending' ? ' link-accent' : '';
    const link3 =
      step4State === 'done-ok' ? ' link-ok' : step4State !== 'pending' ? ' link-accent' : '';

    return (
      <div className="fb-pipeline" aria-label={tr('工单处理进度', '工單處理進度', 'Ticket progress')}>
        <div className={`fb-step done${link1}`}>
          <span className="fb-step-node">
            <Check size={11} weight="bold" />
          </span>
          <span className="fb-step-label">{tr('已提交', '已提交', 'Submitted')}</span>
          <span className="fb-step-time">{fmtTime(d.ticket.createdAt) || '—'}</span>
        </div>

        <div className={`fb-step ${step2State}${link2}`}>
          <span className="fb-step-node">
            {hasAuthorRead ? <Checks size={12} weight="bold" /> : <Eye size={11} />}
          </span>
          <span className="fb-step-label">
            {hasAuthorRead
              ? tr('作者已读', '作者已讀', 'Author read')
              : d.authorReadAt === null
                ? tr('等待查看', '等待查看', 'Awaiting review')
                : tr('等待确认', '等待確認', 'Unconfirmed')}
          </span>
          <span className="fb-step-time">
            {hasAuthorRead
              ? fmtTime(d.authorReadAt)
              : d.authorReadAt === null
                ? tr('尚未打开', '尚未打開', 'Not opened yet')
                : '—'}
          </span>
        </div>

        <div className={`fb-step ${step3State}${link3}`}>
          <span className="fb-step-node">
            {isFixed || isClosed ? <Check size={11} weight="bold" /> : <Wrench size={11} />}
          </span>
          <span className="fb-step-label">{tr('正在处理', '正在處理', 'In progress')}</span>
          <span className="fb-step-time">
            {st === 'in_progress'
              ? tr('跟进中', '跟進中', 'Active')
              : isProcessing
                ? tr('已推进', '已推進', 'Completed')
                : tr('排队中', '排隊中', 'Queued')}
          </span>
        </div>

        <div className={`fb-step ${step4State}`}>
          <span className="fb-step-node">
            {isFixed ? <CheckCircle size={12} weight="fill" /> : <Sparkle size={11} />}
          </span>
          <span className="fb-step-label">
            {isClosed ? tr('已关闭', '已關閉', 'Closed') : tr('已修复', '已修復', 'Fixed')}
          </span>
          <span className="fb-step-time">
            {isFixed || isClosed ? fmtTime(d.ticket.updatedAt) : tr('待完成', '待完成', 'Pending')}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div
      className="fp-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="fp-modal-sheet fb-center-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={tr('反馈中心', '回饋中心', 'Feedback Center')}
      >
        <header className="fp-modal-head">
          <div className="fb-head-left">
            <h2 style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <ChatCircleDots size={16} weight="duotone" />
              {tr('反馈中心', '回饋中心', 'Feedback Center')}
            </h2>
            <span className="fb-head-tag">
              {standalone
                ? tr('独立版 · Echo 联动', '獨立版 · Echo 聯動', 'Standalone · Echo')
                : tr('Magpie 插件 · Echo 联动', 'Magpie 外掛 · Echo 聯動', 'Magpie · Echo')}
            </span>
          </div>

          <div className="fb-head-actions">
            <div className="fb-segs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'mine'}
                className={'fb-seg' + (tab === 'mine' ? ' on' : '')}
                onClick={() => {
                  setTab('mine');
                  void syncRemoteList(true);
                }}
              >
                <span>{tr('我的反馈', '我的回饋', 'My tickets')}</span>
                {summaryStats.totalUnread > 0 ? (
                  <span className="fb-seg-count unread">{summaryStats.totalUnread}</span>
                ) : summaryStats.fixedUnseenCount > 0 ? (
                  <span className="fb-seg-count fixed">
                    {tr('已修复', '已修復', 'Fixed')}
                  </span>
                ) : summaryStats.totalCount > 0 ? (
                  <span className="fb-seg-count neutral">{summaryStats.totalCount}</span>
                ) : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'new'}
                className={'fb-seg' + (tab === 'new' ? ' on' : '')}
                onClick={() => setTab('new')}
              >
                <span>{tr('提交反馈', '提交回饋', 'Submit')}</span>
              </button>
            </div>

            {tab === 'mine' && (
              <button
                type="button"
                className="icon icon-button"
                disabled={syncingList}
                onClick={() => {
                  void syncRemoteList(false);
                  if (activeCode) void fetchDetail(activeCode);
                }}
                aria-label={tr('刷新反馈状态', '重新整理回饋狀態', 'Refresh feedback')}
                title={
                  lastSyncedAt
                    ? tr(
                        `手动刷新（上次同步 ${fmtTime(lastSyncedAt)}）`,
                        `手動重新整理（上次同步 ${fmtTime(lastSyncedAt)}）`,
                        `Refresh (last synced ${fmtTime(lastSyncedAt)})`,
                      )
                    : tr('手动刷新', '手動重新整理', 'Refresh')
                }
              >
                <ArrowClockwise size={14} className={syncingList ? 'spin' : ''} />
              </button>
            )}

            <button
              type="button"
              className="icon icon-button"
              onClick={onClose}
              aria-label={tr('关闭', '關閉', 'Close')}
            >
              <X size={15} />
            </button>
          </div>
        </header>

        <div className="fb-body-shell">
          {notice && (
            <div className="fb-banner-wrap">
              <div className={'notice fb-notice-row ' + (notice.ok ? 'ok' : 'error')} role="status">
                <span>{notice.text}</span>
                {notice.fallbackActions && (
                  <div className="fb-notice-actions">
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => void copyDiagnostics()}
                    >
                      {copiedDiag ? <Check size={13} /> : <Clipboard size={13} />}
                      {copiedDiag
                        ? tr('已复制脱敏包', '已複製脫敏包', 'Copied')
                        : tr('复制脱敏包', '複製脫敏包', 'Copy diagnostics')}
                    </button>
                    <a
                      className="ghost-button"
                      href={githubIssueHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        textDecoration: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      {tr('前往 GitHub Issue', '前往 GitHub Issue', 'GitHub Issue')}{' '}
                      <ArrowSquareOut size={13} />
                    </a>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'mine' ? (
            <div className={'fb-split' + (activeCode ? ' has-active' : '')}>
              {/* Left Column: Filter + Ticket List */}
              <aside className="fb-list-pane" aria-label={tr('历史反馈列表', '歷史回饋列表', 'Feedback history')}>
                <div className="fb-filter-bar" role="group" aria-label={tr('按状态筛选', '依狀態篩選', 'Filter by status')}>
                  {(
                    [
                      ['all', tr('全部', '全部', 'All')],
                      ['open', tr(...STATUS_LABELS.open)],
                      ['in_progress', tr(...STATUS_LABELS.in_progress)],
                      ['fixed', tr(...STATUS_LABELS.fixed)],
                      ['closed', tr(...STATUS_LABELS.closed)],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={'fb-filter-pill' + (statusFilter === val ? ' on' : '')}
                      aria-pressed={statusFilter === val}
                      onClick={() => setStatusFilter(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="fb-list-scroll">
                  {filteredTickets.length === 0 ? (
                    <div className="fb-detail-empty" style={{ padding: '24px 12px' }}>
                      <ChatCircleDots size={24} weight="duotone" />
                      <span style={{ fontSize: 12.5 }}>
                        {tickets.length === 0
                          ? tr(
                              '还没有反馈记录。遇到检测异常或有建议时，随时在这里提交。',
                              '尚無回饋紀錄。遇到檢測異常或有建議時，隨時在此提交。',
                              'No saved tickets yet. Submit a report anytime.',
                            )
                          : tr('该状态下暂无反馈记录。', '該狀態下暫無回饋紀錄。', 'No tickets in this status.')}
                      </span>
                      {tickets.length === 0 && (
                        <button
                          type="button"
                          className="primary-button"
                          onClick={() => setTab('new')}
                        >
                          {tr('写第一条反馈', '寫第一條回饋', 'Write feedback')}
                        </button>
                      )}
                    </div>
                  ) : (
                    filteredTickets.map((row) => {
                      const unread = row.unreadCount ?? 0;
                      const hasAuthorRead = typeof row.authorReadAt === 'number';
                      const hasFollowup = (row.latestUserMessageId ?? 0) > 0;
                      const followupRead =
                        hasFollowup &&
                        typeof row.authorLastSeen === 'number' &&
                        row.authorLastSeen >= (row.latestUserMessageId ?? 0);
                      return (
                        <button
                          key={row.code}
                          type="button"
                          className={'fb-ticket-card' + (activeCode === row.code ? ' active' : '')}
                          onClick={() => void openTicket(row.code)}
                        >
                          <div className="fb-ticket-top">
                            <span className="fb-ticket-title">{row.summary}</span>
                            <span className="fb-ticket-alerts">
                              {unread > 0 && (
                                <span
                                  className="fb-unread-pill"
                                  title={tr(
                                    `${unread} 条未读作者回复`,
                                    `${unread} 則未讀作者回覆`,
                                    `${unread} unread replies`,
                                  )}
                                >
                                  {unread}
                                </span>
                              )}
                              {row.fixedUnseen && (
                                <span className="fb-fixed-pill">
                                  {tr('新修复', '新修復', 'New fix')}
                                </span>
                              )}
                            </span>
                          </div>

                          <div className="fb-ticket-chips">
                            <span className={`fb-status-chip ${row.status}`}>
                              {tr(...STATUS_LABELS[row.status])}
                            </span>
                            {hasAuthorRead ? (
                              <span className="fb-read-chip confirmed">
                                <Checks size={11} weight="bold" />
                                {tr('作者已读', '作者已讀', 'Read')}
                              </span>
                            ) : row.authorReadAt === null ? (
                              <span className="fb-read-chip">
                                <Clock size={10} />
                                {tr('等待查看', '等待查看', 'Waiting')}
                              </span>
                            ) : null}
                            {hasFollowup && typeof row.authorLastSeen === 'number' && (
                              <span className={'fb-read-chip ' + (followupRead ? 'confirmed' : 'pending')}>
                                {followupRead
                                  ? tr('追评已读', '追評已讀', 'Follow-up read')
                                  : tr('追评待阅', '追評待閱', 'Follow-up unread')}
                              </span>
                            )}
                          </div>

                          <div className="fb-ticket-meta">
                            <span className="fb-code-mono">
                              {row.code} · {tr(...KIND_META[row.kind].label)}
                            </span>
                            <span>{fmtTime(row.updatedAt)}</span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </aside>

              {/* Right Column: Ticket Detail & Live Conversation */}
              <section className="fb-detail-pane" aria-label={tr('工单详情', '工單詳情', 'Ticket details')}>
                {!activeCode ? (
                  <div className="fb-detail-empty">
                    <ChatCircleDots size={30} weight="duotone" />
                    <strong style={{ fontSize: 13.5, color: 'var(--fg)' }}>
                      {tr('选择一条反馈查看完整处理进度', '選擇一條回饋查看完整處理進度', 'Select a ticket to view progress')}
                    </strong>
                    <span style={{ fontSize: 12, maxWidth: 320 }}>
                      {tr(
                        '实时同步作者已读时间、正在处理状态、作者回复、已修复进展以及你的追评已读状态。',
                        '即時同步作者已讀時間、正在處理狀態、作者回覆、已修復進展與你的追評已讀狀態。',
                        'Tracks author read confirmations, live status, replies, fix notices, and follow-up read receipts.',
                      )}
                    </span>
                  </div>
                ) : !detail ? (
                  <div className="fb-detail-empty">
                    <ArrowClockwise size={22} className="spin" />
                    <span style={{ fontSize: 12.5 }}>
                      {tr('正在同步工单进度…', '正在同步工單進度…', 'Syncing ticket progress…')}
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="fb-detail-head">
                      <div className="fb-detail-title-row">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                          <button
                            type="button"
                            className="ghost-button fb-back-btn"
                            onClick={() => {
                              setActiveCode('');
                              setDetail(null);
                            }}
                          >
                            <ArrowLeft size={13} />
                            {tr('列表', '列表', 'Back')}
                          </button>
                          <h3>{detail.ticket.summary}</h3>
                        </div>
                        <button
                          type="button"
                          className="ghost-button"
                          disabled={loadingDetail}
                          onClick={() => void fetchDetail(activeCode)}
                        >
                          <ArrowClockwise size={13} className={loadingDetail ? 'spin' : ''} />
                          {tr('刷新', '重新整理', 'Refresh')}
                        </button>
                      </div>

                      <div className="fb-detail-sub">
                        <button
                          type="button"
                          className="fb-code-copy"
                          onClick={async () => {
                            if (await copyText(detail.ticket.code)) {
                              setCopiedCode(true);
                              setTimeout(() => setCopiedCode(false), 1600);
                            }
                          }}
                        >
                          {copiedCode ? <Check size={11} /> : <Clipboard size={11} />}
                          {detail.ticket.code}
                        </button>
                        <span className={`fb-status-chip ${detail.ticket.status}`}>
                          {tr(...STATUS_LABELS[detail.ticket.status])}
                        </span>
                        <span>{tr(...KIND_META[detail.ticket.kind].label)}</span>
                        <span>
                          {tr('提交于', '提交於', 'Submitted')} {fmtTime(detail.ticket.createdAt)}
                        </span>
                        {detail.offline && (
                          <span style={{ color: 'var(--fb-warn)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <WarningCircle size={12} />
                            {tr('离线缓存模式（恢复网络后自动同步）', '離線快取模式', 'Offline cache')}
                          </span>
                        )}
                      </div>
                    </div>

                    {renderPipeline(detail)}

                    <div className="fb-thread-scroll" ref={threadScrollRef}>
                      {/* Original feedback description */}
                      <div className="fb-orig-card">
                        <div className="fb-orig-head">
                          <strong>{tr('原始反馈内容', '原始回饋內容', 'Original report')}</strong>
                          {typeof detail.authorReadAt === 'number' ? (
                            <span className="fb-read-chip confirmed">
                              <Checks size={12} weight="bold" />
                              {tr(
                                `作者已于 ${fmtTime(detail.authorReadAt)} 查看`,
                                `作者已於 ${fmtTime(detail.authorReadAt)} 查看`,
                                `Author read at ${fmtTime(detail.authorReadAt)}`,
                              )}
                            </span>
                          ) : detail.authorReadAt === null ? (
                            <span className="fb-read-chip">
                              <Clock size={11} />
                              {tr('等待作者查看', '等待作者查看', 'Waiting for author')}
                            </span>
                          ) : null}
                        </div>
                        <div className="fb-orig-body">
                          {detail.ticket.description || tr('（无详细描述）', '（無詳細描述）', '(No description)')}
                        </div>
                      </div>

                      {firstUnreadAdminId !== null && detail.messages.length >= 2 && (
                        <button
                          type="button"
                          className="fb-jump-unread"
                          onClick={scrollToFirstUnread}
                        >
                          <ArrowDown size={12} weight="bold" />
                          {tr('定位首条未读回复', '定位首則未讀回覆', 'Jump to first unread')}
                        </button>
                      )}

                      {detail.messages.length === 0 ? (
                        <p className="muted-line" style={{ textAlign: 'center', margin: '10px 0' }}>
                          {typeof detail.authorReadAt === 'number'
                            ? tr(
                                '作者已查看你的反馈，暂无文字回复；你可以在下方继续补充信息。',
                                '作者已查看你的回饋，暫無文字回覆；你可在下方繼續補充資訊。',
                                'Author has reviewed your ticket. No text replies yet; you can add more details below.',
                              )
                            : tr(
                                '已送达 Echo 反馈中心，等待作者查看与回复。',
                                '已送達 Echo 回饋中心，等待作者查看與回覆。',
                                'Delivered to Echo. Waiting for author review.',
                              )}
                        </p>
                      ) : (
                        detail.messages.map((m, idx) => {
                          const isAdmin = m.author === 'admin';
                          const msgId = typeof m.id === 'number' ? m.id : undefined;
                          const isUnreadAdmin =
                            isAdmin && msgId !== undefined && msgId > (detail.lastSeen ?? 0);
                          const hasAuthorFollowupState =
                            !isAdmin &&
                            msgId !== undefined &&
                            typeof detail.authorLastSeen === 'number';
                          const userFollowupRead =
                            hasAuthorFollowupState && msgId <= (detail.authorLastSeen ?? 0);
                          return (
                            <div
                              key={msgId ?? `m-${idx}`}
                              className={
                                `fb-msg-row ${m.author}` + (isUnreadAdmin ? ' is-unread' : '')
                              }
                              {...(isUnreadAdmin && msgId !== undefined
                                ? { 'data-unread-admin-id': String(msgId) }
                                : {})}
                            >
                              <div className="fb-msg-bubble">{m.body}</div>
                              <div className="fb-msg-meta">
                                <span>
                                  {isAdmin
                                    ? tr('作者回复', '作者回覆', 'Author')
                                    : tr('我的追评', '我的追評', 'You')}
                                </span>
                                <span>·</span>
                                <span>{fmtTime(m.created_at)}</span>
                                {isUnreadAdmin && (
                                  <span className="fb-new-tag">
                                    {tr('新回复', '新回覆', 'New')}
                                  </span>
                                )}
                                {hasAuthorFollowupState && (
                                  <span
                                    className={
                                      'fb-msg-receipt ' + (userFollowupRead ? 'read' : 'unread')
                                    }
                                  >
                                    {userFollowupRead ? (
                                      <>
                                        <Checks size={12} weight="bold" />
                                        {tr('追评已读', '追評已讀', 'Read by author')}
                                      </>
                                    ) : (
                                      <>
                                        <Check size={11} />
                                        {tr('追评待阅', '追評待閱', 'Unread by author')}
                                      </>
                                    )}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>

                    {/* Follow-up composer */}
                    <div className="fb-composer">
                      <div className="fb-composer-row">
                        <textarea
                          rows={2}
                          maxLength={2000}
                          value={activeDraft}
                          onChange={(e) => setActiveDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                              e.preventDefault();
                              void sendReply();
                            }
                          }}
                          placeholder={
                            detail.ticket.status === 'fixed' || detail.ticket.status === 'closed'
                              ? tr(
                                  '补充复测结果或继续追评（发送后将自动重新打开工单）…',
                                  '補充複測結果或繼續追評（傳送後將自動重新開啟工單）…',
                                  'Add follow-up (reopens this ticket automatically)…',
                                )
                              : tr(
                                  '补充复现细节、报错信息或继续追评（Ctrl+Enter 发送）…',
                                  '補充重現細節或繼續追評（Ctrl+Enter 傳送）…',
                                  'Add follow-up details (Ctrl+Enter to send)…',
                                )
                          }
                        />
                        <button
                          type="button"
                          className="primary-button"
                          disabled={replying || !activeDraft.trim()}
                          onClick={() => void sendReply()}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, height: 36 }}
                        >
                          <PaperPlaneTilt size={13} />
                          {replying
                            ? tr('发送中…', '傳送中…', 'Sending…')
                            : tr('发送追评', '傳送追評', 'Send')}
                        </button>
                      </div>
                      <div className="fb-composer-hint">
                        <span>
                          {detail.ticket.status === 'fixed' || detail.ticket.status === 'closed'
                            ? tr(
                                '已修复/已关闭工单仍可继续追评，发送后按服务端规则恢复为「待处理」。',
                                '已修復/已關閉工單仍可繼續追評，傳送後恢復為「待處理」。',
                                'Follow-ups on fixed/closed tickets reopen as pending.',
                              )
                            : tr(
                                '发送前会自动检查并脱敏常见密钥；自动刷新不会打断你的输入。',
                                '傳送前會自動檢查並脫敏常見金鑰；自動重新整理不會打斷輸入。',
                                'Secrets are scrubbed before sending; auto-sync preserves your draft.',
                              )}
                        </span>
                        <span>{activeDraft.length}/2000</span>
                      </div>
                    </div>
                  </>
                )}
              </section>
            </div>
          ) : (
            /* Submit Feedback Form */
            <div className="fb-form-wrap">
              <div className="fb-form-scroll">
              {receipt && (
                <div className="fb-receipt-card" role="status">
                  <div>
                    <strong style={{ fontSize: 13.5, display: 'block', marginBottom: 2 }}>
                      {tr(
                        `反馈已送达！回执码：${receipt.code}`,
                        `回饋已送達！回執碼：${receipt.code}`,
                        `Feedback submitted! Ticket: ${receipt.code}`,
                      )}
                    </strong>
                    <span style={{ fontSize: 12, color: 'var(--fg-2)' }}>
                      {receipt.warning ||
                        tr(
                          '当前状态：待处理 · 等待作者查看。已保存至「我的反馈」，作者查看、回复或修复后会自动同步提醒。',
                          '目前狀態：待處理 · 等待作者查看。已儲存至「我的回饋」。',
                          'Status: Pending · Waiting for author review. Saved in My tickets.',
                        )}
                    </span>
                  </div>
                  {!receipt.warning && (
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => {
                        const code = receipt.code;
                        setTab('mine');
                        void openTicket(code);
                      }}
                    >
                      {tr('查看处理进度 →', '查看處理進度 →', 'Track progress →')}
                    </button>
                  )}
                </div>
              )}

              {!configured && (
                <div className="notice" role="status" style={{ fontSize: 12.5 }}>
                  <span>
                    {tr(
                      '当前环境未配置 Echo 反馈地址。你可以先复制脱敏诊断包，或主动打开 GitHub Issue 提交。',
                      '目前環境未設定 Echo 回饋位址。可先複製脫敏診斷包或提交 GitHub Issue。',
                      'Echo backend URL is not configured. Copy redacted diagnostics or open a GitHub issue.',
                    )}
                  </span>
                </div>
              )}

              {contextLabel && (
                <div className="fb-context-pill">
                  <span>
                    <strong>{tr('已关联检测结果：', '已關聯檢測結果：', 'Linked result: ')}</strong>
                    {contextLabel}
                  </span>
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => {
                      setScopedJobId(undefined);
                      setScopedResultId(undefined);
                      setScopedError(undefined);
                      setContextLabel(undefined);
                      setShowPreview(false);
                      setPreviewJson('');
                    }}
                  >
                    {tr('取消关联', '取消關聯', 'Clear')}
                  </button>
                </div>
              )}

              <div className="fb-kind-grid" role="group" aria-label={tr('反馈类型', '回饋類型', 'Feedback type')}>
                {(['bug', 'suggestion', 'false_positive'] as FeedbackKind[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className={'fb-kind-card' + (kind === k ? ' on' : '')}
                    aria-pressed={kind === k}
                    onClick={() => setKind(k)}
                  >
                    <strong>{tr(...KIND_META[k].label)}</strong>
                    <span>{tr(...KIND_META[k].desc)}</span>
                  </button>
                ))}
              </div>

              <label className="fb-field">
                <span>{tr('简要标题', '簡要標題', 'Summary')}</span>
                <input
                  value={summary}
                  maxLength={120}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder={tr(
                    '例如：中转检测 gpt-6.3-astra 返回 403 / 叮咚鸡误判',
                    '例如：中轉檢測回傳 403 / 快測誤判',
                    'e.g. Relay returned HTTP 403 on gpt-6.3-astra',
                  )}
                />
              </label>

              <label className="fb-field">
                <span>{tr('详细描述 / 复现步骤', '詳細描述 / 重現步驟', 'Description / steps')}</span>
                <textarea
                  rows={5}
                  maxLength={4000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={tr(
                    '说明发生了什么、期望结果以及复现步骤（请勿填写 API Key 或密码）…',
                    '說明發生了什麼與重現步驟（請勿填寫金鑰或密碼）…',
                    'Describe what happened, expected outcome, and steps (no API keys or passwords)…',
                  )}
                />
              </label>

              <label className="fb-field">
                <span>
                  {tr(
                    '联系方式（可选，留邮箱可收作者回复与修复通知）',
                    '聯絡方式（可選，留信箱可收回覆與修復通知）',
                    'Contact (optional, email receives reply & fix alerts)',
                  )}
                </span>
                <input
                  value={contact}
                  maxLength={200}
                  onChange={(e) => setContact(e.target.value)}
                  placeholder={tr('邮箱 / GitHub ID / 微信号', 'Email / GitHub ID', 'email@example.com or @handle')}
                />
              </label>

              <div className="fb-diag-box">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                    fontSize: 12.5,
                  }}
                >
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={includeDiag}
                      onChange={(e) => setIncludeDiag(e.target.checked)}
                    />
                    {tr(
                      '附带自动脱敏诊断包（隐藏邮箱、API Key、私人域名、请求头与完整对话）',
                      '附帶自動脫敏診斷包（隱藏信箱、金鑰、私人網域與完整對話）',
                      'Attach redacted diagnostics (strips emails, keys, private hosts, headers & prompts)',
                    )}
                  </label>
                  <button type="button" className="ghost-button" onClick={() => void loadPreview()}>
                    {showPreview
                      ? tr('收起脱敏预览', '收起脫敏預覽', 'Hide preview')
                      : tr('预览脱敏诊断包', '預覽脫敏診斷包', 'Preview JSON')}
                  </button>
                </div>
                {showPreview && <pre className="fb-diag-pre">{previewJson}</pre>}
              </div>
              </div>

              <div className="fb-form-footer">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                {tr(
                  '我已确认内容不含密钥或账号密码，同意主动上传至 Echo 反馈中心（不会静默上报）。',
                  '我已確認不含金鑰或密碼，同意主動上傳至 Echo 回饋中心。',
                  'I confirm no secrets are included and consent to send this report (never sent silently).',
                )}
              </label>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="ghost-button" onClick={() => void copyDiagnostics()}>
                    {copiedDiag ? <Check size={14} /> : <Clipboard size={14} />}
                    {copiedDiag
                      ? tr('已复制脱敏包', '已複製脫敏包', 'Copied')
                      : tr('复制脱敏包', '複製脫敏包', 'Copy diagnostics')}
                  </button>
                  {(!configured || submitFailed) && (
                    <a
                      className="ghost-button"
                      href={githubIssueHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    >
                      GitHub Issue <ArrowSquareOut size={13} />
                    </a>
                  )}
                </div>

                <button
                  type="button"
                  className="primary-button"
                  disabled={!configured || submitting}
                  onClick={() => void submit()}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <PaperPlaneTilt size={14} />
                  {submitting
                    ? submitRemainSec && submitRemainSec > 0
                      ? tr(
                          `提交中（${submitRemainSec}s）…`,
                          `提交中（${submitRemainSec}s）…`,
                          `Sending (${submitRemainSec}s)…`,
                        )
                      : tr('等待响应…', '等待回應…', 'Waiting…')
                    : tr('提交反馈', '提交回饋', 'Send feedback')}
                </button>
              </div>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
