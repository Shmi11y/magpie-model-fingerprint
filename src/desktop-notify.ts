import { execFile } from 'node:child_process';
import { stripSecrets } from './secrets';

export type NotificationChannel = 'desktop' | 'webhook';

export interface DesktopNotifyResult {
  ok: boolean;
  error?: string;
}

export type ExecRunner = (
  file: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ ok: boolean; error?: string }>;

const defaultRunner: ExecRunner = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    try {
      execFile(file, args, { timeout: timeoutMs, windowsHide: true }, (err, _stdout, stderr) => {
        if (!err) {
          resolve({ ok: true });
          return;
        }
        const detail = (stderr || err.message || 'Desktop notification failed').trim();
        resolve({ ok: false, error: stripSecrets(detail).slice(0, 180) });
      });
    } catch (e) {
      resolve({
        ok: false,
        error: stripSecrets(e instanceof Error ? e.message : e).slice(0, 180),
      });
    }
  });

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildWindowsToastScript(title: string, body: string): string {
  const safeTitle = escapeXml(title.slice(0, 120));
  const safeBody = escapeXml(body.slice(0, 360));
  return [
    "$ErrorActionPreference = 'Stop'",
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null',
    `$xmlText = '<toast><visual><binding template="ToastGeneric"><text>${safeTitle}</text><text>${safeBody}</text></binding></visual></toast>'`,
    '$xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
    '$xml.LoadXml($xmlText)',
    '$toast = New-Object Windows.UI.Notifications.ToastNotification $xml',
    '$appId = "Magpie Model Fingerprint"',
    '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)',
  ].join('\n');
}

/**
 * Send a native OS desktop notification without shell string interpolation.
 * - Windows: PowerShell EncodedCommand Toast notification
 * - macOS: osascript argv-passed display notification
 * - Linux: notify-send
 */
export async function sendDesktopNotification(
  payload: { title: string; body: string },
  opts: { platform?: NodeJS.Platform; runner?: ExecRunner; timeoutMs?: number } = {},
): Promise<DesktopNotifyResult> {
  const platform = opts.platform ?? process.platform;
  const runner = opts.runner ?? defaultRunner;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const title = stripSecrets(payload.title || 'Magpie 模型指纹').slice(0, 120);
  const body = stripSecrets(payload.body || '').slice(0, 360);

  if (platform === 'win32') {
    const encoded = Buffer.from(buildWindowsToastScript(title, body), 'utf16le').toString('base64');
    return runner(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      timeoutMs,
    );
  }
  if (platform === 'darwin') {
    return runner(
      'osascript',
      [
        '-e',
        'on run argv',
        '-e',
        'display notification (item 2 of argv) with title (item 1 of argv)',
        '-e',
        'end run',
        '--',
        title,
        body,
      ],
      timeoutMs,
    );
  }
  if (platform === 'linux') {
    return runner('notify-send', ['--', title, body], timeoutMs);
  }
  return { ok: false, error: `Unsupported platform: ${platform}` };
}

/**
 * Independent per-channel notification cooldown tracker.
 * Channels only enter the full cooldown window after delivery succeeds;
 * failed deliveries stay eligible for retry after `retryMs` (default 30s).
 */
export class ChannelCooldown {
  private readonly until = new Map<string, number>();

  constructor(
    private readonly cooldownMs = 10 * 60_000,
    private readonly retryMs = 30_000,
  ) {}

  private key(channel: NotificationChannel, target: string, kind: string): string {
    return `${channel}\0${target}\0${kind}`;
  }

  eligible(channel: NotificationChannel, target: string, kind: string, now = Date.now()): boolean {
    const next = this.until.get(this.key(channel, target, kind));
    return next === undefined || now >= next;
  }

  record(
    channel: NotificationChannel,
    target: string,
    kind: string,
    ok: boolean,
    now = Date.now(),
  ): void {
    this.until.set(this.key(channel, target, kind), now + (ok ? this.cooldownMs : this.retryMs));
  }
}
