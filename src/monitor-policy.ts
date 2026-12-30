import type { Preset } from './types';
import { HEADER_PRESET_IDS } from './header-presets';
import { requestHeaders } from './request-headers';

export type QuarantineMode = 'off' | 'limited' | 'abnormal';

export interface MonitorPolicy {
  dailyLimit: number;
  jitter: number;
  start: string;
  end: string;
  alerts: boolean;
  desktopNotify?: boolean;
  recheck?: boolean;
  quotaRecheck?: boolean;
  maxAgeHours?: number;
  excluded?: string[];
  quarantine?: QuarantineMode;
  quarantineHours?: number;
  webhookUrl?: string;
  webhookOnlyDegrade?: boolean;
  webhookQuietStart?: string;
  webhookQuietEnd?: string;
  /** Optional safe client identity header preset (e.g. 'codex-cli') for relay API providers. */
  headerPreset?: string;
  /** Optional validated non-credential client headers overriding headerPreset. */
  customHeaders?: Record<string, string>;
}

export const defaults: MonitorPolicy = {
  dailyLimit: 0,
  jitter: 0,
  start: '00:00',
  end: '00:00',
  alerts: true,
  desktopNotify: false,
  recheck: false,
  quotaRecheck: false,
  maxAgeHours: 0,
  excluded: [],
  quarantine: 'off',
  quarantineHours: 6,
  webhookUrl: '',
  webhookOnlyDegrade: false,
  webhookQuietStart: '',
  webhookQuietEnd: '',
  headerPreset: '',
};

export function isValidWebhookUrl(raw: unknown): boolean {
  if (raw === '' || raw === undefined) return true;
  if (typeof raw !== 'string' || raw.length > 512) return false;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:') return Boolean(u.hostname);
    if (u.protocol === 'http:') {
      return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
    }
    return false;
  } catch {
    return false;
  }
}

export function readPolicy(input: unknown): MonitorPolicy {
  if (input === undefined) return { ...defaults };
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Invalid schedule');
  const {
    dailyLimit,
    jitter,
    start,
    end,
    alerts,
    desktopNotify,
    recheck,
    quotaRecheck,
    maxAgeHours,
    excluded,
    quarantine,
    quarantineHours,
    webhookUrl,
    webhookOnlyDegrade,
    webhookQuietStart,
    webhookQuietEnd,
    headerPreset,
    customHeaders,
  } = {
    ...defaults,
    ...input,
  };
  const clock = (s: unknown) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
  const optClock = (s: unknown) => s === '' || s === undefined || clock(s);
  const cleanWebhook = typeof webhookUrl === 'string' ? webhookUrl.trim() : '';
  const cleanQuietStart = typeof webhookQuietStart === 'string' ? webhookQuietStart.trim() : '';
  const cleanQuietEnd = typeof webhookQuietEnd === 'string' ? webhookQuietEnd.trim() : '';
  const cleanHeaderPreset = typeof headerPreset === 'string' ? headerPreset.trim() : '';
  let cleanCustomHeaders: Record<string, string> | undefined;
  if (customHeaders !== undefined) {
    const parsed = requestHeaders(customHeaders);
    if (Object.keys(parsed).length > 0) cleanCustomHeaders = parsed;
  }
  if (
    !Number.isInteger(dailyLimit) ||
    dailyLimit < 0 ||
    dailyLimit > 1440 ||
    !Number.isInteger(jitter) ||
    jitter < 0 ||
    jitter > 50 ||
    !clock(start) ||
    !clock(end) ||
    typeof alerts !== 'boolean' ||
    typeof desktopNotify !== 'boolean' ||
    typeof recheck !== 'boolean' ||
    typeof quotaRecheck !== 'boolean' ||
    typeof maxAgeHours !== 'number' ||
    !Number.isInteger(maxAgeHours) ||
    maxAgeHours < 0 ||
    maxAgeHours > 8760 ||
    !Array.isArray(excluded) ||
    excluded.some((key) => typeof key !== 'string') ||
    !['off', 'limited', 'abnormal'].includes(quarantine as string) ||
    !Number.isInteger(quarantineHours) ||
    (quarantineHours as number) < 1 ||
    (quarantineHours as number) > 168 ||
    !isValidWebhookUrl(cleanWebhook) ||
    typeof webhookOnlyDegrade !== 'boolean' ||
    !optClock(cleanQuietStart) ||
    !optClock(cleanQuietEnd) ||
    (cleanHeaderPreset !== '' && !HEADER_PRESET_IDS.has(cleanHeaderPreset))
  )
    throw new Error('Invalid monitoring limits or time window');
  return {
    dailyLimit,
    jitter,
    start,
    end,
    alerts,
    desktopNotify,
    recheck,
    quotaRecheck,
    maxAgeHours,
    excluded: [...new Set(excluded)],
    quarantine: quarantine as QuarantineMode,
    quarantineHours: quarantineHours as number,
    webhookUrl: cleanWebhook,
    webhookOnlyDegrade,
    webhookQuietStart: cleanQuietStart,
    webhookQuietEnd: cleanQuietEnd,
    headerPreset: cleanHeaderPreset,
    ...(cleanCustomHeaders ? { customHeaders: cleanCustomHeaders } : {}),
  };
}

export function localDay(ms: number) {
  const date = new Date(ms);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
}

export function usedToday(p: Preset, now: number) {
  return p.usage?.day === localDay(now) ? p.usage.rounds : 0;
}

function minutes(clock: string) {
  const [hour, minute] = clock.split(':').map(Number);
  return hour * 60 + minute;
}

// Apply the daily budget first, then move into the local window, including overnight windows.
export function permittedTime(p: Preset, ms: number) {
  const policy = p.policy ?? defaults;
  const date = new Date(ms);
  if (policy.dailyLimit && usedToday(p, ms) >= policy.dailyLimit) date.setHours(24, 0, 0, 0);
  const start = minutes(policy.start),
    end = minutes(policy.end);
  const clock = date.getHours() * 60 + date.getMinutes();
  if (
    start === end ||
    (start < end ? clock >= start && clock < end : clock >= start || clock < end)
  )
    return +date;
  date.setHours((clock >= start ? 24 : 0) + Math.floor(start / 60), start % 60, 0, 0);
  return +date;
}
export function nextRound(p: Preset, now: number, random = Math.random()) {
  const delta = p.intervalMinutes * 60000 * (1 + (random * (p.policy?.jitter ?? 0)) / 100);
  return permittedTime(p, now + Math.round(delta));
}
export function reserveRound(p: Preset, now: number) {
  const allowed = permittedTime(p, now);
  if (allowed > now) return { ...p, nextRunAt: allowed };
  const counted = {
    ...p,
    usage: { day: localDay(now), rounds: usedToday(p, now) + 1 },
    lastAttemptAt: now,
    error: undefined,
  };
  return { ...counted, nextRunAt: nextRound(counted, now) };
}
