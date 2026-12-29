/**
 * Unified Multi-App / Multi-Game Feedback Hub (Cloudflare Workers + D1).
 *
 * - Supports unlimited apps, games, plugins, and web apps under one Worker & D1 database.
 * - Backwards-compatible: omitting `appId` routes to `magpie-fingerprint`.
 * - Zero secrets in client code; ADMIN_TOKEN / IP_SALT / ALERT_EMAIL_* / ALERT_WEBHOOK_URL live in Worker secrets.
 * - Per-ticket random token stored only as SHA-256 hash in D1.
 * - Raw IPs are never stored (SHA-256 salted hash for rate limiting only).
 * - Public `/submit?app=<id>` form lets any game/app link straight to a clean web feedback page.
 */

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface EmailBindingLike {
  send(message: {
    from: { email: string; name?: string } | string;
    to: string | string[];
    subject: string;
    text: string;
    html?: string;
    replyTo?: string;
  }): Promise<unknown>;
}

export interface Env {
  DB: D1DatabaseLike;
  ADMIN_TOKEN?: string;
  IP_SALT?: string;
  ALLOWED_ORIGINS?: string;
  ALERT_WEBHOOK_URL?: string;
  RESEND_API_KEY?: string;
  ALERT_EMAIL_FROM?: string;
  ALERT_EMAIL_TO?: string;
  EMAIL?: EmailBindingLike;
}

interface AppRow {
  id: string;
  name: string;
  kind: 'app' | 'game' | 'plugin' | 'web';
  alert_email: string;
  alert_webhook: string;
  enabled: number;
  created_at: number;
  total_count?: number;
  open_count?: number;
}

interface TicketRow {
  code: string;
  token_hash: string;
  app_id: string;
  app_name?: string;
  kind: 'bug' | 'false_positive' | 'suggestion';
  status: 'open' | 'in_progress' | 'fixed' | 'closed';
  source: string;
  version: string;
  platform: string;
  summary: string;
  description: string;
  contact: string;
  diagnostics_json: string | null;
  created_at: number;
  updated_at: number;
  message_count?: number;
}

interface MessageRow {
  id: number;
  ticket_code: string;
  author: 'user' | 'admin';
  body: string;
  created_at: number;
}

const DEFAULT_APP_ID = 'magpie-fingerprint';
const MAX_BODY_BYTES = 200 * 1024;
const MAX_DIAG_BYTES = 120 * 1024;
const HOUR_MS = 60 * 60 * 1000;
const APP_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const KINDS = new Set(['bug', 'false_positive', 'suggestion']);
const APP_KINDS = new Set(['app', 'game', 'plugin', 'web']);
const STATUSES = new Set(['open', 'in_progress', 'fixed', 'closed']);

const SECRET_RE =
  /\b(?:sk-[a-zA-Z0-9_-]{12,}|sk-ant-[a-zA-Z0-9_-]{12,}|ghp_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,}|re_[a-zA-Z0-9_]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._\-+=]{12,}/gi;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SENSITIVE_KEY_RE = /^(?:api[-_]?key|authorization|token|secret|password|cookie|x-api-key)$/i;

export function scrubString(raw: string): string {
  return raw.replace(BEARER_RE, 'Bearer [redacted]').replace(SECRET_RE, '[redacted-key]');
}

export function scrubUnknown(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[truncated]';
  if (typeof value === 'string') return scrubString(value).slice(0, 4000);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 60).map((item) => scrubUnknown(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (count >= 80) break;
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[redacted]' : scrubUnknown(v, depth + 1);
      count++;
    }
    return out;
  }
  return String(value).slice(0, 200);
}

const enc = new TextEncoder();

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function randomCode(): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return `FP-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

function randomToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get('origin') || '';
  const allow = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const headers: Record<string, string> = {
    'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Authorization, X-Ticket-Token',
    'x-content-type-options': 'nosniff',
  };
  if (origin && (allow.includes('*') || allow.includes(origin))) {
    headers['access-control-allow-origin'] = origin;
    headers['vary'] = 'Origin';
  }
  return headers;
}

function json(data: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...extra },
  });
}

function htmlResponse(html: string): Response {
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'content-security-policy':
        "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    },
  });
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function readBoundedJson(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const lenHeader = Number(req.headers.get('content-length') || 0);
  if (lenHeader > maxBytes) throw new HttpError(413, 'Payload too large.');
  const buf = await req.arrayBuffer();
  if (buf.byteLength > maxBytes) throw new HttpError(413, 'Payload too large.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(buf));
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'JSON object required.');
  }
  return parsed as Record<string, unknown>;
}

async function checkRateLimit(
  db: D1DatabaseLike,
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): Promise<boolean> {
  const row = await db
    .prepare('SELECT window_start, count FROM rate_limits WHERE key = ?')
    .bind(key)
    .first<{ window_start: number; count: number }>();
  if (!row || now - row.window_start >= windowMs) {
    await db
      .prepare(
        'INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start, count = 1',
      )
      .bind(key, now)
      .run();
    return true;
  }
  if (row.count >= limit) return false;
  await db.prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?').bind(key).run();
  return true;
}

function bearerToken(req: Request): string {
  const auth = req.headers.get('authorization') || '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

function isAdmin(req: Request, env: Env): boolean {
  const expected = env.ADMIN_TOKEN?.trim() || '';
  if (expected.length < 16) return false;
  const got = bearerToken(req);
  return got.length > 0 && timingSafeEqualStr(got, expected);
}

function strField(raw: unknown, maxLen: number): string {
  return typeof raw === 'string' ? scrubString(raw.trim()).slice(0, maxLen) : '';
}

function sourceField(raw: unknown): string {
  if (typeof raw !== 'string') return 'app';
  const clean = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
  return clean || 'app';
}

const KIND_LABELS: Record<string, string> = {
  bug: 'Bug 反馈',
  false_positive: '误判样本',
  suggestion: '功能建议',
};

const STATUS_LABELS: Record<string, string> = {
  open: '待处理',
  in_progress: '跟进中',
  fixed: '已修复',
  closed: '已关闭',
};

async function sendEmailAlert(
  env: Env,
  to: string,
  subject: string,
  text: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const from = env.ALERT_EMAIL_FROM?.trim();
  if (!from || !to) return;
  if (env.EMAIL) {
    await env.EMAIL.send({
      from: { email: from, name: 'Shmi1y 反馈中心' },
      to,
      subject,
      text,
    });
    return;
  }
  const key = env.RESEND_API_KEY?.trim();
  if (!key) return;
  await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ from, to: [to], subject, text }),
  });
}

async function sendWebhookAlert(
  webhookUrl: string,
  title: string,
  text: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const url = webhookUrl.trim();
  if (!url) return;
  let body: Record<string, unknown>;
  if (/feishu\.cn|larksuite\.com|dingtalk\.com|qyapi\.weixin\.qq\.com/i.test(url)) {
    body = /feishu\.cn|larksuite\.com/i.test(url)
      ? { msg_type: 'text', content: { text: `${title}\n\n${text}` } }
      : { msgtype: 'text', text: { content: `${title}\n\n${text}` } };
  } else {
    body = { text: `${title}\n\n${text}` };
  }
  await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function notifyOwner(
  env: Env,
  app: Pick<AppRow, 'alert_email' | 'alert_webhook'>,
  subject: string,
  text: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  const hook = app.alert_webhook?.trim() || env.ALERT_WEBHOOK_URL?.trim() || '';
  if (hook) tasks.push(sendWebhookAlert(hook, subject, text, fetchImpl));
  const to = app.alert_email?.trim() || env.ALERT_EMAIL_TO?.trim() || '';
  if (to) tasks.push(sendEmailAlert(env, to, subject, text, fetchImpl));
  await Promise.allSettled(tasks);
}

const ADMIN_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Shmi1y 反馈中心 · 管理后台</title>
<style>
:root{color-scheme:light dark;--bg:#f5f5f7;--card:#fff;--line:rgba(0,0,0,.09);--fg:#1d1d1f;--muted:#6e6e73;--accent:#5e5ce6;--ok:#16a34a;--warn:#d97706;--bad:#dc2626;--soft:rgba(94,92,230,.12)}
@media(prefers-color-scheme:dark){:root{--bg:#101014;--card:#18181e;--line:rgba(255,255,255,.11);--fg:#f5f5f7;--muted:#a1a1aa;--soft:rgba(129,140,248,.18)}}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;background:var(--bg);color:var(--fg);font-size:14px}
header{position:sticky;top:0;z-index:10;display:flex;align-items:center;justify-content:space-between;padding:12px 24px;background:var(--card);border-bottom:1px solid var(--line);gap:12px}
header h1{margin:0;font-size:16px;font-weight:700;display:flex;align-items:center;gap:8px}
header .dot{width:8px;height:8px;border-radius:50%;background:var(--accent)}
.nav{display:flex;gap:6px;background:var(--bg);padding:3px;border-radius:10px;border:1px solid var(--line)}
.nav button{border:0;background:transparent;padding:6px 14px;border-radius:7px;font-weight:500;color:var(--muted)}
.nav button.active{background:var(--card);color:var(--fg);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.08)}
.wrap{max-width:1360px;margin:0 auto;padding:20px 24px;display:grid;grid-template-columns:380px 1fr;gap:16px;min-height:calc(100vh - 58px)}
.single{max-width:1080px;margin:0 auto;padding:20px 24px;display:flex;flex-direction:column;gap:16px}
@media(max-width:900px){.wrap{grid-template-columns:1fr}}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
input,select,textarea,button{font:inherit;color:inherit}
input,select,textarea{background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 10px;outline:none}
input:focus,select:focus,textarea:focus{border-color:var(--accent)}
button{border:1px solid var(--line);background:var(--card);border-radius:8px;padding:7px 12px;cursor:pointer}
button:hover{border-color:rgba(94,92,230,.45)}
button.primary{background:var(--accent);color:#fff;border-color:transparent;font-weight:600}
button.danger{color:var(--bad);border-color:rgba(220,38,38,.28)}
button:disabled{opacity:.5;cursor:default}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px;font-size:12.5px}
.stat{padding:4px 10px;border-radius:999px;background:var(--bg);border:1px solid var(--line)}
.list{display:flex;flex-direction:column;gap:8px;margin-top:12px;max-height:68vh;overflow:auto}
.item{border:1px solid var(--line);border-radius:10px;padding:11px 12px;cursor:pointer;text-align:left;background:transparent;width:100%}
.item.active{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent) inset;background:var(--soft)}
.item .meta{font-size:12px;color:var(--muted);display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:5px}
.item .sum{font-weight:600;line-height:1.35;margin-bottom:3px}
.pill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:600;background:var(--soft);color:var(--accent);white-space:nowrap}
.pill.open{background:rgba(217,119,6,.14);color:var(--warn)}
.pill.fixed{background:rgba(22,163,74,.14);color:var(--ok)}
.pill.closed{background:rgba(120,120,128,.16);color:var(--muted)}
.app-tag{display:inline-flex;align-items:center;padding:2px 7px;border-radius:6px;font-size:11px;font-weight:600;background:var(--bg);border:1px solid var(--line)}
pre{background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:12px;overflow:auto;max-height:280px;font-size:12px;margin:8px 0;white-space:pre-wrap;word-break:break-all}
.msg{padding:10px 12px;border-radius:10px;background:var(--bg);border:1px solid var(--line);margin-bottom:8px;white-space:pre-wrap}
.msg.admin{border-color:rgba(94,92,230,.4);background:var(--soft)}
.msg .who{font-size:11.5px;color:var(--muted);margin-bottom:4px}
#login{max-width:400px;margin:14vh auto;padding:28px;display:flex;flex-direction:column;gap:12px}
.apps-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}
.app-card{border:1px solid var(--line);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px;background:var(--bg)}
.muted{color:var(--muted);font-size:12.5px}
.ok{color:var(--ok)}
.bad{color:var(--bad)}
</style>
</head>
<body>
<header>
  <h1><span class="dot"></span>Shmi1y 反馈中心</h1>
  <div id="navTabs" class="nav" hidden>
    <button id="tabInbox" class="active">工单收件箱</button>
    <button id="tabApps">应用 / 游戏管理</button>
  </div>
  <div class="row">
    <button id="refreshBtn" hidden>刷新</button>
    <button id="logoutBtn" hidden>退出</button>
  </div>
</header>

<form id="login" class="card" method="post" action="/admin">
  <strong style="font-size:16px">登录 Shmi1y 反馈中心</strong>
  <span class="muted">请输入 ADMIN_TOKEN（保存在 feedback-worker/.dev.secrets）</span>
  <input id="userInput" name="username" type="text" value="Shmi1y" autocomplete="username" aria-label="管理员账号" />
  <input id="tokInput" name="password" type="password" placeholder="粘贴 ADMIN_TOKEN" autocomplete="current-password" required />
  <label class="row muted" style="gap:6px;cursor:pointer"><input id="rememberChk" type="checkbox" checked /> 在本浏览器记住登录（关闭页面免重输）</label>
  <button id="loginBtn" type="submit" class="primary">登录后台</button>
  <div id="loginErr" class="muted bad"></div>
</form>

<main id="inboxView" class="wrap" hidden>
  <section class="card">
    <div id="stats" class="stats"></div>
    <div class="row" style="margin-bottom:8px">
      <select id="fApp" style="flex:1;min-width:120px"><option value="">全部应用 / 游戏</option></select>
      <select id="fStatus"><option value="">全部状态</option><option value="open">待处理</option><option value="in_progress">跟进中</option><option value="fixed">已修复</option><option value="closed">已关闭</option></select>
    </div>
    <div class="row">
      <input id="fSearch" placeholder="搜标题 / 回执码 / 联系..." style="flex:1" />
      <input id="fSource" placeholder="来源(可选)" style="width:108px" />
    </div>
    <div id="ticketList" class="list"></div>
  </section>
  <section class="card" id="detail"><p class="muted">从左侧选择一条反馈查看详情、脱敏诊断包与回复。</p></section>
</main>

<main id="appsView" class="single" hidden>
  <section class="card">
    <strong style="font-size:15px;display:block;margin-bottom:10px">新增应用 / 游戏 / 插件通道</strong>
    <div class="row">
      <input id="newAppId" placeholder="英文 ID，如 dudu-run" style="width:190px" />
      <input id="newAppName" placeholder="显示名称，如 嘟嘟快跑" style="width:200px" />
      <select id="newAppKind">
        <option value="game">游戏</option>
        <option value="app">桌面/手机应用</option>
        <option value="plugin">插件</option>
        <option value="web">网页应用</option>
      </select>
      <input id="newAppEmail" placeholder="独立提醒邮箱(可选，默认用全局)" style="flex:1;min-width:200px" />
      <input id="newAppHook" placeholder="独立群机器人 Webhook(可选)" style="flex:1;min-width:200px" />
      <button id="addAppBtn" class="primary">添加通道</button>
    </div>
    <div id="appMsg" class="muted" style="margin-top:8px"></div>
  </section>

  <section class="card">
    <strong style="font-size:15px;display:block;margin-bottom:12px">已接入的应用与游戏</strong>
    <div id="appsGrid" class="apps-grid"></div>
  </section>

  <section class="card" id="snippetCard" hidden>
    <div class="row" style="justify-content:space-between;margin-bottom:6px">
      <strong id="snippetTitle">接入代码</strong>
      <div class="row">
        <button id="copySnippetBtn">复制代码</button>
        <button id="closeSnippetBtn">关闭</button>
      </div>
    </div>
    <pre id="snippetPre"></pre>
  </section>
</main>

<script>
const STATUS = {open:'待处理',in_progress:'跟进中',fixed:'已修复',closed:'已关闭'};
const KIND = {bug:'Bug',false_positive:'误判样本',suggestion:'建议'};
const A_KIND = {game:'游戏',app:'应用',plugin:'插件',web:'网页'};
let tok = localStorage.getItem('fp_admin_tok') || sessionStorage.getItem('fp_admin_tok') || '';
let activeCode = '';
let activeTab = 'inbox';
let appsCache = [];
const el = (id) => document.getElementById(id);
const api = async (p, opt={}) => {
  const r = await fetch(p, {...opt, headers:{'content-type':'application/json',authorization:'Bearer '+tok,...(opt.headers||{})}});
  if (!r.ok) throw new Error((await r.json().catch(()=>({}))).error || ('HTTP '+r.status));
  return r.json();
};
const fmt = (ms) => new Date(ms).toLocaleString();
function setTab(t) {
  activeTab = t;
  el('tabInbox').classList.toggle('active', t==='inbox');
  el('tabApps').classList.toggle('active', t==='apps');
  el('inboxView').hidden = t !== 'inbox';
  el('appsView').hidden = t !== 'apps';
  if (t==='apps') void loadApps();
  else void loadList();
}
async function loadApps() {
  const {apps} = await api('/api/admin/apps');
  appsCache = apps;
  const sel = el('fApp');
  const prev = sel.value;
  sel.replaceChildren();
  const all = document.createElement('option'); all.value=''; all.textContent='全部应用 / 游戏'; sel.append(all);
  for (const a of apps) {
    const o = document.createElement('option'); o.value=a.id; o.textContent=a.name + (a.open_count ? ' ('+a.open_count+')' : '');
    sel.append(o);
  }
  if ([...sel.options].some(o=>o.value===prev)) sel.value = prev;

  const grid = el('appsGrid'); grid.replaceChildren();
  for (const a of apps) {
    const c = document.createElement('div'); c.className='app-card';
    const top = document.createElement('div'); top.className='row'; top.style.justifyContent='space-between';
    const nm = document.createElement('strong'); nm.textContent = a.name;
    const kd = document.createElement('span'); kd.className='pill'; kd.textContent = A_KIND[a.kind]||a.kind;
    top.append(nm, kd);
    const meta = document.createElement('div'); meta.className='muted';
    meta.textContent = 'ID: ' + a.id + ' · 待处理 ' + (a.open_count||0) + ' / 共 ' + (a.total_count||0);
    const alertInfo = document.createElement('div'); alertInfo.className='muted';
    alertInfo.textContent = '提醒：' + (a.alert_email || '全局默认邮箱') + (a.alert_webhook ? ' + 独立 Webhook' : '');
    const btns = document.createElement('div'); btns.className='row';
    const bView = document.createElement('button'); bView.textContent='看工单'; bView.onclick=()=>{ el('fApp').value=a.id; setTab('inbox'); };
    const bLink = document.createElement('button'); bLink.textContent='网页表单'; bLink.onclick=()=>window.open('/submit?app='+encodeURIComponent(a.id),'_blank');
    const bCode = document.createElement('button'); bCode.textContent='接入代码'; bCode.onclick=()=>showSnippet(a);
    btns.append(bView, bLink, bCode);
    if (a.id !== 'magpie-fingerprint') {
      const bDel = document.createElement('button'); bDel.className='danger'; bDel.textContent='删除';
      bDel.onclick = async () => {
        if (!confirm('确定删除应用「'+a.name+'」？仅在无工单时可删。')) return;
        try { await api('/api/admin/apps/'+encodeURIComponent(a.id),{method:'DELETE'}); await loadApps(); }
        catch(e){ el('appMsg').className='muted bad'; el('appMsg').textContent=e.message; }
      };
      btns.append(bDel);
    }
    c.append(top, meta, alertInfo, btns);
    grid.append(c);
  }
}
function showSnippet(app) {
  const origin = location.origin;
  const text = [
    '# 1) 网页表单直达链接（任何游戏/App 直接用浏览器打开即可反馈）',
    origin + '/submit?app=' + app.id,
    '',
    '# 2) JS / TS / Electron / Tauri / 网页通用上报',
    'const res = await fetch("' + origin + '/api/feedback", {',
    '  method: "POST",',
    '  headers: { "content-type": "application/json" },',
    '  body: JSON.stringify({',
    '    appId: "' + app.id + '",',
    '    kind: "bug", // bug | suggestion | false_positive',
    '    source: "windows", // steam | android | ios | web | windows',
    '    version: "1.0.0",',
    '    platform: navigator.userAgent,',
    '    summary: "玩家遇到的简短标题",',
    '    description: "详细复现步骤",',
    '    contact: "可选邮箱/QQ",',
    '    diagnostics: { scene: "level-2" }',
    '  })',
    '});',
    'const { ticketCode, token } = await res.json(); // 保存到本地即可轮询回复！',
    '',
    '# 3) curl 快速测试',
    'curl -X POST "' + origin + '/api/feedback" -H "content-type: application/json" -d ' + JSON.stringify(JSON.stringify({ appId: app.id, kind: 'bug', source: 'test', summary: '测试反馈', description: '收到请忽略' })),
  ].join('\\n');
  el('snippetTitle').textContent = app.name + ' · 接入代码';
  el('snippetPre').textContent = text;
  el('snippetCard').hidden = false;
  el('snippetCard').scrollIntoView({behavior:'smooth'});
}
async function loadList() {
  const q = new URLSearchParams();
  if (el('fApp').value) q.set('app', el('fApp').value);
  if (el('fStatus').value) q.set('status', el('fStatus').value);
  if (el('fSource').value.trim()) q.set('source', el('fSource').value.trim());
  if (el('fSearch').value.trim()) q.set('q', el('fSearch').value.trim());
  const {tickets, counts} = await api('/api/admin/tickets?'+q.toString());
  const stats = el('stats'); stats.replaceChildren();
  for (const [label, val] of [['待处理', counts?.open||0], ['跟进中', counts?.in_progress||0], ['已修复', counts?.fixed||0], ['总计', counts?.total||0]]) {
    const s = document.createElement('span'); s.className='stat'; s.textContent = label + ' ' + val; stats.append(s);
  }
  const box = el('ticketList'); box.replaceChildren();
  if (!tickets.length) { const p = document.createElement('p'); p.className='muted'; p.textContent='暂无符合条件的反馈。'; box.append(p); return; }
  for (const t of tickets) {
    const b = document.createElement('button');
    b.className = 'item' + (t.code===activeCode ? ' active' : '');
    const m = document.createElement('div'); m.className='meta';
    const left = document.createElement('div'); left.className='row'; left.style.gap='5px';
    const ag = document.createElement('span'); ag.className='app-tag'; ag.textContent = t.app_name || t.app_id;
    const c = document.createElement('span'); c.textContent = t.code + ' · ' + (KIND[t.kind]||t.kind);
    left.append(ag, c);
    const s = document.createElement('span'); s.className='pill '+t.status; s.textContent = STATUS[t.status]||t.status;
    m.append(left, s);
    const sum = document.createElement('div'); sum.className='sum'; sum.textContent = t.summary;
    const sub = document.createElement('div'); sub.className='muted'; sub.textContent = t.source + ' · ' + fmt(t.updated_at) + ' · 消息 ' + (t.message_count||0);
    b.append(m,sum,sub);
    b.onclick = () => loadDetail(t.code);
    box.append(b);
  }
}
async function loadDetail(code) {
  activeCode = code;
  const {ticket, messages} = await api('/api/admin/tickets/'+encodeURIComponent(code));
  const d = el('detail'); d.replaceChildren();
  const top = document.createElement('div'); top.className='row'; top.style.justifyContent='space-between';
  const h = document.createElement('strong'); h.style.fontSize='17px'; h.textContent = ticket.summary;
  const ops = document.createElement('div'); ops.className='row';
  const sel = document.createElement('select');
  for (const [k,v] of Object.entries(STATUS)) { const o=document.createElement('option'); o.value=k; o.textContent=v; if(k===ticket.status) o.selected=true; sel.append(o); }
  sel.onchange = async () => { await api('/api/admin/tickets/'+encodeURIComponent(code),{method:'PATCH',body:JSON.stringify({status:sel.value})}); await loadList(); await loadDetail(code); };
  const delBtn = document.createElement('button'); delBtn.className='danger'; delBtn.textContent='删除';
  delBtn.onclick = async () => {
    if (!confirm('确认删除工单 '+code+'？')) return;
    await api('/api/admin/tickets/'+encodeURIComponent(code),{method:'DELETE'});
    activeCode=''; d.textContent='已删除。'; await loadApps(); await loadList();
  };
  ops.append(sel, delBtn);
  top.append(h, ops);
  const meta = document.createElement('p'); meta.className='muted';
  meta.textContent = (ticket.app_name||ticket.app_id) + ' · ' + ticket.code + ' · ' + (KIND[ticket.kind]||ticket.kind) + ' · 来源: ' + ticket.source + ' · 版本: ' + (ticket.version||'未知') + ' · 平台: ' + (ticket.platform||'未知') + (ticket.contact ? ' · 联系: ' + ticket.contact : '');
  const desc = document.createElement('div'); desc.className='msg'; desc.textContent = ticket.description;
  d.append(top, meta, desc);
  if (ticket.diagnostics_json) {
    const lbl = document.createElement('div'); lbl.className='row'; lbl.style.justifyContent='space-between';
    const title = document.createElement('strong'); title.textContent='脱敏诊断包';
    const cp = document.createElement('button'); cp.textContent='复制 JSON';
    cp.onclick = async () => { await navigator.clipboard.writeText(ticket.diagnostics_json); cp.textContent='已复制'; setTimeout(()=>cp.textContent='复制 JSON',1800); };
    lbl.append(title, cp);
    const pre = document.createElement('pre'); pre.textContent = ticket.diagnostics_json;
    d.append(lbl, pre);
  }
  const mt = document.createElement('strong'); mt.style.display='block'; mt.style.margin='14px 0 8px'; mt.textContent='互动记录';
  d.append(mt);
  for (const m of messages) {
    const div = document.createElement('div'); div.className='msg ' + (m.author==='admin'?'admin':'');
    const who = document.createElement('div'); who.className='who'; who.textContent = (m.author==='admin'?'作者回复':'用户追评') + ' · ' + fmt(m.created_at);
    const body = document.createElement('div'); body.textContent = m.body;
    div.append(who, body); d.append(div);
  }
  const ta = document.createElement('textarea'); ta.rows=3; ta.style.width='100%'; ta.placeholder='输入回复内容（用户可在软件「我的反馈」或网页回执中看到）';
  const sendRow = document.createElement('div'); sendRow.className='row'; sendRow.style.marginTop='8px';
  const sendBtn = document.createElement('button'); sendBtn.className='primary'; sendBtn.textContent='发送回复';
  const setFixed = document.createElement('label'); setFixed.className='muted';
  const cb = document.createElement('input'); cb.type='checkbox'; setFixed.append(cb, ' 同时标为已修复');
  sendBtn.onclick = async () => {
    const text = ta.value.trim(); if (!text) return;
    sendBtn.disabled = true;
    await api('/api/admin/tickets/'+encodeURIComponent(code)+'/reply',{method:'POST',body:JSON.stringify({body:text,status:cb.checked?'fixed':undefined})});
    await loadApps(); await loadList(); await loadDetail(code);
  };
  sendRow.append(sendBtn, setFixed);
  d.append(ta, sendRow);
  await loadList();
}
async function enter(fromSubmit) {
  try {
    await loadApps();
    if (fromSubmit) {
      try {
        if (window.PasswordCredential && navigator.credentials) {
          const cred = new PasswordCredential({ id: (el('userInput').value || 'Shmi1y').trim(), password: tok, name: 'Shmi1y 反馈中心' });
          navigator.credentials.store(cred).catch(()=>{});
        }
        if (history && history.replaceState) history.replaceState(null, '', '/admin#inbox');
      } catch {}
    }
    el('login').hidden = true;
    el('navTabs').hidden = false;
    el('refreshBtn').hidden = false;
    el('logoutBtn').hidden = false;
    el('loginErr').textContent = '';
    setTab(activeTab);
  } catch (e) {
    localStorage.removeItem('fp_admin_tok');
    sessionStorage.removeItem('fp_admin_tok');
    el('loginErr').textContent = '验证失败：' + e.message;
    el('login').hidden = false;
    el('navTabs').hidden = true;
    el('inboxView').hidden = true;
    el('appsView').hidden = true;
  }
}
el('login').onsubmit = (e) => {
  e.preventDefault();
  tok = el('tokInput').value.trim();
  if (!tok) return;
  if (el('rememberChk').checked) {
    localStorage.setItem('fp_admin_tok', tok);
    sessionStorage.removeItem('fp_admin_tok');
  } else {
    sessionStorage.setItem('fp_admin_tok', tok);
    localStorage.removeItem('fp_admin_tok');
  }
  void enter(true);
};
el('logoutBtn').onclick = () => { tok=''; localStorage.removeItem('fp_admin_tok'); sessionStorage.removeItem('fp_admin_tok'); if (history && history.replaceState) history.replaceState(null, '', '/admin'); location.reload(); };
el('refreshBtn').onclick = () => { if (activeTab==='apps') void loadApps(); else { void loadApps(); void loadList(); if(activeCode) void loadDetail(activeCode); } };
el('tabInbox').onclick = () => setTab('inbox');
el('tabApps').onclick = () => setTab('apps');
el('fApp').onchange = () => void loadList();
el('fStatus').onchange = () => void loadList();
el('fSource').oninput = () => void loadList();
el('fSearch').oninput = () => void loadList();
el('copySnippetBtn').onclick = async () => { await navigator.clipboard.writeText(el('snippetPre').textContent||''); el('copySnippetBtn').textContent='已复制'; setTimeout(()=>el('copySnippetBtn').textContent='复制代码',1500); };
el('closeSnippetBtn').onclick = () => { el('snippetCard').hidden = true; };
el('addAppBtn').onclick = async () => {
  const id = el('newAppId').value.trim().toLowerCase();
  const name = el('newAppName').value.trim();
  const kind = el('newAppKind').value;
  const alertEmail = el('newAppEmail').value.trim();
  const alertWebhook = el('newAppHook').value.trim();
  if (!id || !name) { el('appMsg').className='muted bad'; el('appMsg').textContent='请填写英文 ID 和显示名称。'; return; }
  try {
    await api('/api/admin/apps',{method:'POST',body:JSON.stringify({id,name,kind,alertEmail,alertWebhook})});
    el('newAppId').value=''; el('newAppName').value=''; el('newAppEmail').value=''; el('newAppHook').value='';
    el('appMsg').className='muted ok'; el('appMsg').textContent='已添加：'+name+'（'+id+'）';
    await loadApps();
  } catch(e) { el('appMsg').className='muted bad'; el('appMsg').textContent=e.message; }
};
if (tok) void enter();
</script>
</body>
</html>`;

const SUBMIT_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>提交反馈</title>
<style>
:root{color-scheme:light dark;--bg:#f5f5f7;--card:#fff;--line:rgba(0,0,0,.09);--fg:#1d1d1f;--muted:#6e6e73;--accent:#5e5ce6;--ok:#16a34a;--bad:#dc2626}
@media(prefers-color-scheme:dark){:root{--bg:#101014;--card:#18181e;--line:rgba(255,255,255,.11);--fg:#f5f5f7;--muted:#a1a1aa}}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;background:var(--bg);color:var(--fg);padding:24px 16px}
.card{max-width:560px;margin:0 auto;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:24px;display:flex;flex-direction:column;gap:12px}
input,select,textarea,button{font:inherit;color:inherit}
input,select,textarea{width:100%;background:var(--bg);border:1px solid var(--line);border-radius:9px;padding:10px 12px}
button.primary{background:var(--accent);color:#fff;border:0;border-radius:9px;padding:11px 16px;font-weight:600;cursor:pointer}
.muted{color:var(--muted);font-size:12.5px}
.ok{color:var(--ok)}.bad{color:var(--bad)}
</style>
</head>
<body>
<div class="card">
  <h2 id="title" style="margin:0">提交问题反馈</h2>
  <div class="muted">无需登录 · 提交后会生成回执码，方便后续查看作者回复</div>
  <select id="kind"><option value="bug">Bug 反馈</option><option value="suggestion">功能建议</option><option value="false_positive">误判样本</option></select>
  <input id="summary" maxlength="120" placeholder="一句话描述问题或建议" />
  <textarea id="desc" rows="5" maxlength="4000" placeholder="请描述发生了什么、复现步骤或你的想法…"></textarea>
  <input id="contact" maxlength="200" placeholder="联系方式（可选：邮箱 / QQ / 微信）" />
  <input id="website" hidden tabindex="-1" autocomplete="off" />
  <button id="sendBtn" class="primary">提交反馈</button>
  <div id="msg" class="muted"></div>
</div>
<script>
const appId = new URLSearchParams(location.search).get('app') || 'magpie-fingerprint';
fetch('/api/apps/' + encodeURIComponent(appId)).then(r=>r.json()).then(d=>{
  if (d.name) { document.title = d.name + ' · 反馈'; document.getElementById('title').textContent = d.name + ' · 提交反馈'; }
}).catch(()=>{});
document.getElementById('sendBtn').onclick = async () => {
  const btn = document.getElementById('sendBtn');
  const msg = document.getElementById('msg');
  const summary = document.getElementById('summary').value.trim();
  const description = document.getElementById('desc').value.trim();
  if (!summary || !description) { msg.className='muted bad'; msg.textContent='请填写标题与详细描述。'; return; }
  btn.disabled = true;
  try {
    const r = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        appId, kind: document.getElementById('kind').value, source: 'web',
        platform: navigator.userAgent.slice(0,100), summary, description,
        contact: document.getElementById('contact').value.trim(),
        website: document.getElementById('website').value
      })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    msg.className='muted ok';
    msg.textContent = '提交成功！你的回执码：' + d.ticketCode + '（作者已收到提醒，感谢反馈！）';
    document.getElementById('summary').value=''; document.getElementById('desc').value='';
  } catch (e) {
    msg.className='muted bad'; msg.textContent = '提交失败：' + e.message;
  } finally { btn.disabled = false; }
};
</script>
</body>
</html>`;

export function createWorkerHandler(deps: { fetchImpl?: typeof fetch; now?: () => number } = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowFn = deps.now ?? (() => Date.now());

  return async function handle(
    req: Request,
    env: Env,
    ctx: { waitUntil(p: Promise<unknown>): void } = { waitUntil: () => {} },
  ): Promise<Response> {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const url = new URL(req.url);
    const path = url.pathname;
    const now = nowFn();

    try {
      if (path === '/health' && req.method === 'GET') {
        return json({ ok: true, service: 'shmi1y-feedback', multiApp: true }, 200, cors);
      }

      if (path === '/admin' && req.method === 'GET') return htmlResponse(ADMIN_HTML);
      if (path === '/submit' && req.method === 'GET') return htmlResponse(SUBMIT_HTML);

      // Public app display name lookup for /submit page
      const pubAppMatch = path.match(/^\/api\/apps\/([a-z0-9][a-z0-9_-]{1,47})$/);
      if (pubAppMatch && req.method === 'GET') {
        const app = await env.DB.prepare('SELECT id, name, kind, enabled FROM apps WHERE id = ?')
          .bind(pubAppMatch[1])
          .first<AppRow>();
        if (!app || !app.enabled) throw new HttpError(404, 'App not found.');
        return json({ id: app.id, name: app.name, kind: app.kind }, 200, cors);
      }

      // Public feedback submission (defaults to magpie-fingerprint if appId omitted)
      if (path === '/api/feedback' && req.method === 'POST') {
        const ip = req.headers.get('cf-connecting-ip') || 'local';
        const ipHash = await sha256Hex(`${env.IP_SALT || 'default-salt'}:${ip}`);
        if (!(await checkRateLimit(env.DB, `submit:${ipHash}`, 8, HOUR_MS, now))) {
          throw new HttpError(429, '提交太频繁，请稍后再试。');
        }
        const body = await readBoundedJson(req, MAX_BODY_BYTES);
        if (typeof body.website === 'string' && body.website.trim().length > 0) {
          return json({ ticketCode: randomCode(), status: 'open', createdAt: now }, 201, cors);
        }
        const appId =
          typeof body.appId === 'string' && body.appId.trim()
            ? body.appId.trim().toLowerCase()
            : DEFAULT_APP_ID;
        if (!APP_ID_RE.test(appId)) throw new HttpError(400, '无效的应用 ID。');
        const app = await env.DB.prepare('SELECT * FROM apps WHERE id = ? AND enabled = 1')
          .bind(appId)
          .first<AppRow>();
        if (!app) throw new HttpError(404, '未找到该应用通道，请先在后台添加。');

        const kind = typeof body.kind === 'string' && KINDS.has(body.kind) ? body.kind : 'bug';
        const source = sourceField(body.source);
        const summary = strField(body.summary, 120);
        const description = strField(body.description, 4000);
        if (!summary || !description) throw new HttpError(400, '请填写标题与问题描述。');
        const contact = strField(body.contact, 200);
        const version = strField(body.version, 40);
        const platform = strField(body.platform, 120);

        let diagnosticsJson: string | null = null;
        if (body.diagnostics !== undefined && body.diagnostics !== null) {
          const scrubbed = scrubUnknown(body.diagnostics);
          const encoded = JSON.stringify(scrubbed, null, 2);
          if (enc.encode(encoded).byteLength > MAX_DIAG_BYTES) {
            throw new HttpError(413, '诊断包过大，请精简后再试。');
          }
          diagnosticsJson = encoded;
        }

        const code = randomCode();
        const token = randomToken();
        const tokenHash = await sha256Hex(token);
        await env.DB.prepare(
          `INSERT INTO tickets
            (code, token_hash, app_id, kind, status, source, version, platform, summary, description, contact, diagnostics_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            code,
            tokenHash,
            app.id,
            kind,
            source,
            version,
            platform,
            summary,
            description,
            contact,
            diagnosticsJson,
            now,
            now,
          )
          .run();

        const alertText = [
          `应用：${app.name} (${app.id})`,
          `回执码：${code}`,
          `类型：${KIND_LABELS[kind]} · 来源：${source} · 版本：${version || '未知'}`,
          `平台：${platform || '未知'}`,
          contact ? `联系方式：${contact}` : '联系方式：未填写',
          `描述：${description.slice(0, 600)}`,
          `管理后台：${url.origin}/admin`,
        ].join('\n');
        ctx.waitUntil(
          notifyOwner(env, app, `[${app.name}] 新反馈：${summary}`, alertText, fetchImpl),
        );

        return json({ ticketCode: code, token, appId: app.id, status: 'open', createdAt: now }, 201, cors);
      }

      // User ticket view / follow-up
      const ticketMatch = path.match(/^\/api\/ticket\/(FP-[A-Z0-9]{4}-[A-Z0-9]{4})(?:\/(reply))?$/);
      if (ticketMatch) {
        const code = ticketMatch[1];
        const action = ticketMatch[2];
        const provided =
          req.headers.get('x-ticket-token')?.trim() || url.searchParams.get('token')?.trim() || '';
        if (!provided) throw new HttpError(401, 'Missing ticket token.');
        const row = await env.DB.prepare(
          `SELECT t.*, a.name AS app_name, a.alert_email, a.alert_webhook
           FROM tickets t LEFT JOIN apps a ON a.id = t.app_id WHERE t.code = ?`,
        )
          .bind(code)
          .first<TicketRow & { alert_email?: string; alert_webhook?: string }>();
        if (!row) throw new HttpError(404, 'Ticket not found.');
        const gotHash = await sha256Hex(provided);
        if (!timingSafeEqualStr(gotHash, row.token_hash)) {
          throw new HttpError(403, 'Invalid ticket token.');
        }

        if (!action && req.method === 'GET') {
          const { results: messages } = await env.DB.prepare(
            'SELECT id, author, body, created_at FROM messages WHERE ticket_code = ? ORDER BY created_at ASC',
          )
            .bind(code)
            .all<MessageRow>();
          return json(
            {
              ticket: {
                code: row.code,
                appId: row.app_id,
                appName: row.app_name || row.app_id,
                kind: row.kind,
                status: row.status,
                source: row.source,
                summary: row.summary,
                description: row.description,
                createdAt: row.created_at,
                updatedAt: row.updated_at,
              },
              messages,
            },
            200,
            cors,
          );
        }

        if (action === 'reply' && req.method === 'POST') {
          if (!(await checkRateLimit(env.DB, `reply:${code}`, 15, HOUR_MS, now))) {
            throw new HttpError(429, '追评太频繁，请稍后再试。');
          }
          const body = await readBoundedJson(req, 16 * 1024);
          const text = strField(body.body, 2000);
          if (!text) throw new HttpError(400, '回复内容不能为空。');
          await env.DB.prepare(
            'INSERT INTO messages (ticket_code, author, body, created_at) VALUES (?, ?, ?, ?)',
          )
            .bind(code, 'user', text, now)
            .run();
          const nextStatus = row.status === 'fixed' || row.status === 'closed' ? 'open' : row.status;
          await env.DB.prepare('UPDATE tickets SET status = ?, updated_at = ? WHERE code = ?')
            .bind(nextStatus, now, code)
            .run();
          ctx.waitUntil(
            notifyOwner(
              env,
              { alert_email: row.alert_email || '', alert_webhook: row.alert_webhook || '' },
              `[${row.app_name || row.app_id}] 用户追评 ${code}`,
              `标题：${row.summary}\n追评内容：${text.slice(0, 600)}\n管理后台：${url.origin}/admin`,
              fetchImpl,
            ),
          );
          return json({ ok: true, status: nextStatus, createdAt: now }, 201, cors);
        }
      }

      // Admin APIs
      if (path.startsWith('/api/admin/')) {
        if (!isAdmin(req, env)) throw new HttpError(401, 'Unauthorized');

        if (path === '/api/admin/apps' && req.method === 'GET') {
          const { results } = await env.DB.prepare(
            `SELECT a.*,
                    (SELECT COUNT(*) FROM tickets t WHERE t.app_id = a.id) AS total_count,
                    (SELECT COUNT(*) FROM tickets t WHERE t.app_id = a.id AND t.status = 'open') AS open_count
             FROM apps a ORDER BY a.created_at ASC`,
          ).all<AppRow>();
          return json({ apps: results }, 200, cors);
        }

        if (path === '/api/admin/apps' && req.method === 'POST') {
          const body = await readBoundedJson(req, 8192);
          const id = typeof body.id === 'string' ? body.id.trim().toLowerCase() : '';
          const name = strField(body.name, 80);
          const kind = typeof body.kind === 'string' && APP_KINDS.has(body.kind) ? body.kind : 'app';
          const alertEmail = strField(body.alertEmail, 200);
          const alertWebhook = strField(body.alertWebhook, 500);
          if (!APP_ID_RE.test(id)) throw new HttpError(400, 'ID 需为 2–48 位小写字母/数字/-/_。');
          if (!name) throw new HttpError(400, '请填写显示名称。');
          if (alertEmail && !EMAIL_RE.test(alertEmail)) throw new HttpError(400, '提醒邮箱格式不正确。');
          if (alertWebhook && !/^https:\/\//i.test(alertWebhook)) {
            throw new HttpError(400, 'Webhook 需以 https:// 开头。');
          }
          await env.DB.prepare(
            `INSERT INTO apps (id, name, kind, alert_email, alert_webhook, enabled, created_at)
             VALUES (?, ?, ?, ?, ?, 1, ?)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, kind=excluded.kind, alert_email=excluded.alert_email, alert_webhook=excluded.alert_webhook`,
          )
            .bind(id, name, kind, alertEmail, alertWebhook, now)
            .run();
          return json({ ok: true, id }, 201, cors);
        }

        const delAppMatch = path.match(/^\/api\/admin\/apps\/([a-z0-9][a-z0-9_-]{1,47})$/);
        if (delAppMatch && req.method === 'DELETE') {
          const id = delAppMatch[1];
          if (id === DEFAULT_APP_ID) throw new HttpError(400, '默认主应用不可删除。');
          const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM tickets WHERE app_id = ?')
            .bind(id)
            .first<{ c: number }>();
          if ((cnt?.c || 0) > 0) throw new HttpError(409, '该应用下仍有工单，请先处理或删除工单。');
          await env.DB.prepare('DELETE FROM apps WHERE id = ?').bind(id).run();
          return json({ ok: true }, 200, cors);
        }

        if (path === '/api/admin/tickets' && req.method === 'GET') {
          const appId = url.searchParams.get('app') || '';
          const status = url.searchParams.get('status') || '';
          const source = url.searchParams.get('source') || '';
          const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
          const clauses: string[] = [];
          const params: unknown[] = [];
          if (appId && APP_ID_RE.test(appId)) {
            clauses.push('t.app_id = ?');
            params.push(appId);
          }
          if (STATUSES.has(status)) {
            clauses.push('t.status = ?');
            params.push(status);
          }
          if (source) {
            clauses.push('t.source = ?');
            params.push(sourceField(source));
          }
          if (q) {
            clauses.push('(t.code LIKE ? OR t.summary LIKE ? OR t.description LIKE ? OR t.contact LIKE ?)');
            const like = `%${q}%`;
            params.push(like, like, like, like);
          }
          const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
          const { results } = await env.DB.prepare(
            `SELECT t.code, t.app_id, a.name AS app_name, t.kind, t.status, t.source, t.version, t.platform, t.summary, t.contact, t.created_at, t.updated_at,
                    (SELECT COUNT(*) FROM messages m WHERE m.ticket_code = t.code) AS message_count
             FROM tickets t LEFT JOIN apps a ON a.id = t.app_id ${where}
             ORDER BY t.updated_at DESC LIMIT 200`,
          )
            .bind(...params)
            .all<TicketRow>();

          const countWhere = appId && APP_ID_RE.test(appId) ? 'WHERE app_id = ?' : '';
          const countParams = appId && APP_ID_RE.test(appId) ? [appId] : [];
          const countsRow = await env.DB.prepare(
            `SELECT COUNT(*) AS total,
                    SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open,
                    SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress,
                    SUM(CASE WHEN status = 'fixed' THEN 1 ELSE 0 END) AS fixed
             FROM tickets ${countWhere}`,
          )
            .bind(...countParams)
            .first<{ total: number; open: number; in_progress: number; fixed: number }>();

          return json({ tickets: results, counts: countsRow ?? { total: 0, open: 0, in_progress: 0, fixed: 0 } }, 200, cors);
        }

        const adminMatch = path.match(
          /^\/api\/admin\/tickets\/(FP-[A-Z0-9]{4}-[A-Z0-9]{4})(?:\/(reply))?$/,
        );
        if (adminMatch) {
          const code = adminMatch[1];
          const action = adminMatch[2];
          const row = await env.DB.prepare(
            `SELECT t.*, a.name AS app_name FROM tickets t LEFT JOIN apps a ON a.id = t.app_id WHERE t.code = ?`,
          )
            .bind(code)
            .first<TicketRow>();
          if (!row) throw new HttpError(404, 'Ticket not found.');

          if (!action && req.method === 'GET') {
            const { results: messages } = await env.DB.prepare(
              'SELECT id, author, body, created_at FROM messages WHERE ticket_code = ? ORDER BY created_at ASC',
            )
              .bind(code)
              .all<MessageRow>();
            const { token_hash: _hidden, ...safeTicket } = row;
            return json({ ticket: safeTicket, messages }, 200, cors);
          }

          if (!action && req.method === 'PATCH') {
            const body = await readBoundedJson(req, 4096);
            const nextStatus = typeof body.status === 'string' ? body.status : '';
            if (!STATUSES.has(nextStatus)) throw new HttpError(400, 'Invalid status.');
            await env.DB.prepare('UPDATE tickets SET status = ?, updated_at = ? WHERE code = ?')
              .bind(nextStatus, now, code)
              .run();
            return json({ ok: true, status: nextStatus }, 200, cors);
          }

          if (!action && req.method === 'DELETE') {
            await env.DB.prepare('DELETE FROM tickets WHERE code = ?').bind(code).run();
            return json({ ok: true }, 200, cors);
          }

          if (action === 'reply' && req.method === 'POST') {
            const body = await readBoundedJson(req, 16 * 1024);
            const text = typeof body.body === 'string' ? body.body.trim().slice(0, 4000) : '';
            if (!text) throw new HttpError(400, 'Reply cannot be empty.');
            const nextStatus =
              typeof body.status === 'string' && STATUSES.has(body.status)
                ? body.status
                : row.status === 'open'
                  ? 'in_progress'
                  : row.status;
            await env.DB.prepare(
              'INSERT INTO messages (ticket_code, author, body, created_at) VALUES (?, ?, ?, ?)',
            )
              .bind(code, 'admin', text, now)
              .run();
            await env.DB.prepare('UPDATE tickets SET status = ?, updated_at = ? WHERE code = ?')
              .bind(nextStatus, now, code)
              .run();
            if (EMAIL_RE.test(row.contact)) {
              ctx.waitUntil(
                sendEmailAlert(
                  env,
                  row.contact,
                  `[${row.app_name || row.app_id}] 你的反馈 ${code} 有新回复`,
                  `问题：${row.summary}\n当前状态：${STATUS_LABELS[nextStatus]}\n\n作者回复：\n${text}\n\n你也可以打开软件「我的反馈」查看并继续追评。`,
                  fetchImpl,
                ),
              );
            }
            return json({ ok: true, status: nextStatus, createdAt: now }, 201, cors);
          }
        }
      }

      return json({ error: 'Not found' }, 404, cors);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status, cors);
      return json({ error: 'Internal error' }, 500, cors);
    }
  };
}

const defaultHandler = createWorkerHandler();
export default {
  fetch(req: Request, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    return defaultHandler(req, env, ctx);
  },
};
