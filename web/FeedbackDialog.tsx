import { useEffect, useState } from 'react';
import {
  ArrowClockwise,
  ArrowSquareOut,
  ChatCircleDots,
  Check,
  Clipboard,
  PaperPlaneTilt,
  X,
} from '@phosphor-icons/react';
import { copyText } from './clipboard';
import { embedded } from './magpie';
import type { FeedbackKind, FeedbackMessage, FeedbackStatus, SavedTicket } from '../src/feedback';

type TrFn = (cn: string, tw: string, en: string) => string;
type ApiFn = <T>(path: string, init?: RequestInit) => Promise<T>;

interface FeedbackListResponse {
  configured: boolean;
  issuesUrl: string;
  tickets: Array<Omit<SavedTicket, 'token'>>;
}

interface TicketDetailResponse {
  ticket: {
    code: string;
    kind: FeedbackKind;
    status: FeedbackStatus;
    summary: string;
    description: string;
    createdAt: number;
    updatedAt: number;
  };
  messages: FeedbackMessage[];
}

const KIND_LABELS: Record<FeedbackKind, [string, string, string]> = {
  bug: ['Bug 反馈', 'Bug 回報', 'Bug report'],
  false_positive: ['误判样本', '誤判樣本', 'Misclassification'],
  suggestion: ['功能建议', '功能建議', 'Suggestion'],
};

const STATUS_LABELS: Record<FeedbackStatus, [string, string, string]> = {
  open: ['待处理', '待處理', 'Open'],
  in_progress: ['跟进中', '跟進中', 'In progress'],
  fixed: ['已修复', '已修復', 'Fixed'],
  closed: ['已关闭', '已關閉', 'Closed'],
};

export function FeedbackDialog({
  open,
  onClose,
  tr,
  api,
  standalone,
  recentError,
  lastJobId,
}: {
  open: boolean;
  onClose: () => void;
  tr: TrFn;
  api: ApiFn;
  standalone: boolean;
  recentError?: string;
  lastJobId?: string;
}) {
  const [tab, setTab] = useState<'new' | 'mine'>('new');
  const [configured, setConfigured] = useState(false);
  const [issuesUrl, setIssuesUrl] = useState('https://github.com/Shmi11y/magpie-model-fingerprint/issues/new');
  const [tickets, setTickets] = useState<Array<Omit<SavedTicket, 'token'>>>([]);

  const [kind, setKind] = useState<FeedbackKind>('bug');
  const [summary, setSummary] = useState('');
  const [description, setDescription] = useState('');
  const [contact, setContact] = useState('');
  const [includeDiag, setIncludeDiag] = useState(true);
  const [consent, setConsent] = useState(false);
  const [previewJson, setPreviewJson] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedDiag, setCopiedDiag] = useState(false);

  const [activeCode, setActiveCode] = useState('');
  const [detail, setDetail] = useState<TicketDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [replying, setReplying] = useState(false);

  const loadList = async () => {
    try {
      const res = await api<FeedbackListResponse>('api/feedback');
      setConfigured(res.configured);
      if (res.issuesUrl) setIssuesUrl(res.issuesUrl);
      setTickets(res.tickets);
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  useEffect(() => {
    if (!open) return;
    setNotice(null);
    void loadList();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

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
          recentError,
          jobId: lastJobId,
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
          recentError,
          jobId: lastJobId,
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

  const submit = async () => {
    if (!summary.trim() || !description.trim()) {
      setNotice({ ok: false, text: tr('请先填写标题和问题描述。', '請先填寫標題與問題描述。', 'Please fill in both summary and description.') });
      return;
    }
    if (!consent) {
      setNotice({ ok: false, text: tr('请先勾选同意上传脱敏信息。', '請先勾選同意上傳脫敏資訊。', 'Please confirm consent before sending.') });
      return;
    }
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await api<{ ticketCode: string; status: FeedbackStatus }>('api/feedback', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          source: standalone ? 'standalone' : 'magpie',
          summary: summary.trim(),
          description: description.trim(),
          contact: contact.trim(),
          includeDiagnostics: includeDiag,
          consent: true,
          recentError,
          jobId: lastJobId,
        }),
      });
      setSummary('');
      setDescription('');
      setConsent(false);
      await loadList();
      setNotice({
        ok: true,
        text: tr(
          `提交成功！回执码：${res.ticketCode}（已保存至「我的反馈」，作者回复后可直接查看）`,
          `提交成功！回執碼：${res.ticketCode}（已儲存至「我的回饋」）`,
          `Submitted! Ticket code: ${res.ticketCode}`,
        ),
      });
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSubmitting(false);
    }
  };

  const openTicket = async (code: string) => {
    setActiveCode(code);
    setLoadingDetail(true);
    setNotice(null);
    try {
      const res = await api<TicketDetailResponse>(`api/feedback/${encodeURIComponent(code)}`);
      setDetail(res);
      await loadList();
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoadingDetail(false);
    }
  };

  const sendReply = async () => {
    if (!activeCode || !replyText.trim()) return;
    setReplying(true);
    try {
      await api(`api/feedback/${encodeURIComponent(activeCode)}/reply`, {
        method: 'POST',
        body: JSON.stringify({ body: replyText.trim() }),
      });
      setReplyText('');
      await openTicket(activeCode);
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setReplying(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fp-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="fp-modal-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={tr('问题反馈与互动', '問題回饋與互動', 'Feedback & tickets')}
        style={{ maxWidth: 680 }}
      >
        <header className="fp-modal-head">
          <h2 style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <ChatCircleDots size={17} weight="duotone" />
            {tr('问题反馈', '問題回饋', 'Feedback')}
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className={tab === 'new' ? 'secondary-button' : 'ghost-button'}
              onClick={() => setTab('new')}
            >
              {tr('提交反馈', '提交回饋', 'New')}
            </button>
            <button
              type="button"
              className={tab === 'mine' ? 'secondary-button' : 'ghost-button'}
              onClick={() => {
                setTab('mine');
                void loadList();
              }}
            >
              {tr('我的反馈', '我的回饋', 'My tickets')}
              {tickets.length > 0 ? ` (${tickets.length})` : ''}
            </button>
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

        <div className="fp-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {notice && (
            <div className={'notice ' + (notice.ok ? 'ok' : 'error')} role="status">
              <span>{notice.text}</span>
            </div>
          )}

          {tab === 'new' ? (
            <>
              {!configured && (
                <div className="notice" role="status" style={{ fontSize: 13 }}>
                  <span>
                    {tr(
                      '当前版本尚未连接作者反馈后台（可配置环境变量 MAGPIE_FINGERPRINT_FEEDBACK_URL）。你现在可以直接复制脱敏诊断包，或前往 GitHub 提交 Issue。',
                      '目前版本尚未連接作者回饋後台，可直接複製脫敏診斷包或前往 GitHub 提交 Issue。',
                      'Feedback backend is not configured in this build. Copy the redacted diagnostics bundle or open a GitHub issue.',
                    )}
                  </span>
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {(['bug', 'false_positive', 'suggestion'] as FeedbackKind[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className={kind === k ? 'secondary-button' : 'ghost-button'}
                    aria-pressed={kind === k}
                    onClick={() => setKind(k)}
                  >
                    {tr(...KIND_LABELS[k])}
                  </button>
                ))}
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13 }}>
                <span>{tr('简要标题', '簡要標題', 'Summary')}</span>
                <input
                  value={summary}
                  maxLength={120}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder={tr('例如：中转接口检测 6.3 Astra 报超时', '例如：中轉介面檢測逾時', 'e.g. External endpoint timed out on 6.3 Astra')}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13 }}>
                <span>{tr('问题描述 / 复现步骤', '問題描述 / 重現步驟', 'Description / steps')}</span>
                <textarea
                  rows={4}
                  maxLength={4000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={tr('描述发生了什么、你期待什么结果……', '描述發生了什麼…', 'Describe what happened and what you expected…')}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 13 }}>
                <span>{tr('联系方式（可选，留邮箱可收回复提醒）', '聯絡方式（可選）', 'Contact (optional, email receives reply alerts)')}</span>
                <input
                  value={contact}
                  maxLength={200}
                  onChange={(e) => setContact(e.target.value)}
                  placeholder={tr('邮箱 / GitHub ID / 微信号', 'Email / GitHub ID', 'email@example.com or @handle')}
                />
              </label>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 12.5 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={includeDiag}
                    onChange={(e) => setIncludeDiag(e.target.checked)}
                  />
                  {tr('附带自动脱敏诊断包（隐藏邮箱、API Key、域名与 session ID）', '附帶自動脫敏診斷包', 'Attach redacted diagnostics (no emails, keys, URLs or sessions)')}
                </label>
                <button type="button" className="ghost-button" onClick={() => void loadPreview()}>
                  {showPreview
                    ? tr('收起预览', '收起預覽', 'Hide preview')
                    : tr('查看脱敏内容', '查看脫敏內容', 'Preview JSON')}
                </button>
              </div>

              {showPreview && (
                <pre
                  style={{
                    margin: 0,
                    maxHeight: 190,
                    overflow: 'auto',
                    padding: 12,
                    borderRadius: 10,
                    fontSize: 12,
                    background: 'var(--bg-subtle, rgba(127,127,127,0.08))',
                    border: '1px solid var(--border, rgba(127,127,127,0.18))',
                  }}
                >
                  {previewJson}
                </pre>
              )}

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                {tr(
                  '我已确认上述内容不含密码或 API Key，同意主动上传用于排查问题（默认不会静默发送任何数据）。',
                  '我已確認不含金鑰或密碼，同意主動上傳。',
                  'I confirm no secrets are included and consent to send this report.',
                )}
              </label>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="ghost-button" onClick={() => void copyDiagnostics()}>
                    {copiedDiag ? <Check size={14} /> : <Clipboard size={14} />}
                    {copiedDiag
                      ? tr('已复制脱敏包', '已複製脫敏包', 'Copied')
                      : tr('复制脱敏包', '複製脫敏包', 'Copy diagnostics')}
                  </button>
                  {!embedded && (
                    <a
                      className="ghost-button"
                      href={`${issuesUrl}?title=${encodeURIComponent(summary)}`}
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
                    ? tr('提交中…', '提交中…', 'Sending…')
                    : tr('发送反馈', '傳送回饋', 'Send feedback')}
                </button>
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {tickets.length === 0 ? (
                <p style={{ opacity: 0.65, fontSize: 13 }}>
                  {tr('还没有本地反馈记录。提交后会在这里保存回执码，方便查看作者回复并追评。', '尚無本地回饋紀錄。', 'No saved tickets yet. Submitted feedback appears here for author replies.')}
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {tickets.map((row) => (
                    <button
                      key={row.code}
                      type="button"
                      className="secondary-button"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        textAlign: 'left',
                        padding: '10px 12px',
                        width: '100%',
                      }}
                      onClick={() => void openTicket(row.code)}
                    >
                      <span>
                        <strong>{row.summary}</strong>
                        <span style={{ display: 'block', fontSize: 11.5, opacity: 0.65 }}>
                          {row.code} · {tr(...KIND_LABELS[row.kind])}
                        </span>
                      </span>
                      <span className="badge">{tr(...STATUS_LABELS[row.status])}</span>
                    </button>
                  ))}
                </div>
              )}

              {activeCode && (
                <div
                  style={{
                    marginTop: 6,
                    padding: 12,
                    borderRadius: 12,
                    border: '1px solid var(--border, rgba(127,127,127,0.2))',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>{activeCode}</strong>
                    <button
                      type="button"
                      className="ghost-button"
                      disabled={loadingDetail}
                      onClick={() => void openTicket(activeCode)}
                    >
                      <ArrowClockwise size={13} /> {tr('刷新回复', '重新整理', 'Refresh')}
                    </button>
                  </div>
                  {detail && (
                    <>
                      <div style={{ fontSize: 13, opacity: 0.85, whiteSpace: 'pre-wrap' }}>
                        {detail.ticket.description}
                      </div>
                      {detail.messages.map((m, i) => (
                        <div
                          key={m.id ?? i}
                          style={{
                            padding: '8px 10px',
                            borderRadius: 9,
                            background:
                              m.author === 'admin'
                                ? 'rgba(94,92,230,0.12)'
                                : 'rgba(127,127,127,0.08)',
                            fontSize: 13,
                            whiteSpace: 'pre-wrap',
                          }}
                        >
                          <div style={{ fontSize: 11.5, opacity: 0.65, marginBottom: 3 }}>
                            {m.author === 'admin'
                              ? tr('作者回复', '作者回覆', 'Author')
                              : tr('我的追评', '我的追評', 'You')}
                            {' · '}
                            {new Date(m.created_at).toLocaleString()}
                          </div>
                          {m.body}
                        </div>
                      ))}
                      <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                        <input
                          style={{ flex: 1 }}
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                          placeholder={tr('补充复测结果或继续追评…', '繼續補充…', 'Add a follow-up…')}
                        />
                        <button
                          type="button"
                          className="primary-button"
                          disabled={replying || !replyText.trim()}
                          onClick={() => void sendReply()}
                        >
                          {tr('发送追评', '傳送', 'Send')}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
