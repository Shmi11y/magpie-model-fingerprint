import { isValidWebhookUrl } from './monitor-policy';
import { stripSecrets } from './secrets';
import type { Job, MonitorStatus } from './types';

export type StatusChange = NonNullable<Job['changes']>[number];

export type WebhookFormat =
  | 'bark'
  | 'ntfy'
  | 'feishu'
  | 'wecom'
  | 'dingtalk'
  | 'discord'
  | 'generic';

export function detectWebhookFormat(rawUrl: string): WebhookFormat {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase();
    if (host === 'api.day.app' || host.endsWith('.day.app')) return 'bark';
    if (host === 'ntfy.sh' || host.startsWith('ntfy.')) return 'ntfy';
    if (host.includes('feishu.cn') || host.includes('larksuite.com')) return 'feishu';
    if (host.includes('qyapi.weixin.qq.com')) return 'wecom';
    if (host.includes('oapi.dingtalk.com')) return 'dingtalk';
    if (host.includes('discord.com') || host.includes('discordapp.com')) return 'discord';
  } catch {}
  return 'generic';
}

const statusName = (s?: MonitorStatus) =>
  ({
    normal: '正常',
    passed: '快测正常',
    degraded: '疑似降智',
    high: '高度疑似降智',
    missed: '未通过',
    rate: '请求限流',
    limited: '限流',
    available429: '有额 429',
    overload: '服务过载',
    unavailable503: '服务 503',
    timeout: '响应超时',
    blocked: '请求被拒',
    quota: '额度耗尽',
    failed: '检测失败',
    recovering: '恢复中',
    volatile: '模型波动',
    drift: '偏离基线',
    pending: '待确认',
    visual: '人工判断',
    mixed: '多种异常',
  })[s ?? 'pending'] ?? (s || '未知');

export function isQuietWindow(start?: string, end?: string, now = new Date()): boolean {
  if (!start || !end) return false;
  const parse = (s: string) => {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s.trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
  };
  const s = parse(start);
  const e = parse(end);
  if (s === undefined || e === undefined || s === e) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

export function filterWebhookChanges(
  changes: StatusChange[],
  onlyDegrade?: boolean,
): StatusChange[] {
  if (!onlyDegrade) return changes;
  return changes.filter((c) => c.to !== 'normal' && c.to !== 'passed');
}

export function buildChangeNotification(job: Job, changesOverride?: StatusChange[]) {
  const changes = changesOverride ?? job.changes ?? [];
  const byId = new Map(job.results.map((r) => [r.id, r]));
  const lines = changes.slice(0, 10).map((c) => {
    const r = byId.get(c.resultId);
    const who = r?.target.account || r?.target.model || c.resultId;
    const arrow = c.from ? `${statusName(c.from)} → ${statusName(c.to)}` : statusName(c.to);
    return `• ${who}: ${arrow}`;
  });
  if (changes.length > 10) lines.push(`… 另有 ${changes.length - 10} 条变化`);
  return {
    title: `Magpie 模型指纹 · ${changes.length} 个账号状态变化`,
    body: lines.join('\n') || '检测到账号状态更新',
    changes: changes.map((c) => {
      const r = byId.get(c.resultId);
      return {
        account: r?.target.account,
        model: r?.target.model,
        from: c.from,
        to: c.to,
      };
    }),
  };
}

export async function sendWebhook(
  url: string,
  payload: { title: string; body: string; changes?: unknown[] },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const clean = url.trim();
  if (!clean || !isValidWebhookUrl(clean)) {
    return { ok: false, error: '无效的推送地址（需使用 https:// 或本机 http://）' };
  }
  const format = detectWebhookFormat(clean);
  const safeTitle = stripSecrets(payload.title);
  const safeBody = stripSecrets(payload.body);
  const text = `${safeTitle}\n${safeBody}`;
  let init: RequestInit;
  if (format === 'ntfy') {
    init = {
      method: 'POST',
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        title: safeTitle.replace(/[^\x20-\x7e]/g, '') || 'Magpie Fingerprint',
      },
      body: text,
    };
  } else if (format === 'bark') {
    init = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: safeTitle,
        body: safeBody,
        group: 'Magpie Fingerprint',
      }),
    };
  } else if (format === 'feishu') {
    init = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ msg_type: 'text', content: { text } }),
    };
  } else if (format === 'wecom' || format === 'dingtalk') {
    init = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ msgtype: 'text', text: { content: text } }),
    };
  } else if (format === 'discord') {
    init = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: text }),
    };
  } else {
    init = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event: 'fingerprint.status_change',
        title: safeTitle,
        body: safeBody,
        changes: payload.changes ?? [],
        createdAt: new Date().toISOString(),
      }),
    };
  }
  try {
    const res = await fetchImpl(clean, {
      ...init,
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    });
    await res.body?.cancel().catch(() => {});
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    return { ok: true, status: res.status };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message.slice(0, 160) : 'Network error' };
  }
}
