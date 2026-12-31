import { access, cp, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
export const DEFAULT_PORT = 4389;
export interface Options {
  syncAliases?: boolean;
  port?: number;
  gateway?: string;
  apiKey?: string;
  dataDir?: string;
  bankSource?: string;
  demo?: boolean;
  uiDir?: string;
  feedbackUrl?: string;
  feedbackTimeoutMs?: number;
  feedbackProxy?: string;
  standalone?: boolean;
  embeddedUi?: Record<string, { mime: string; content: string; base64?: boolean }>;
}
export function options(
  input: Options = {},
): Required<
  Omit<
    Options,
    'bankSource' | 'uiDir' | 'feedbackUrl' | 'feedbackTimeoutMs' | 'feedbackProxy' | 'standalone' | 'embeddedUi'
  >
> &
  Pick<
    Options,
    'bankSource' | 'uiDir' | 'feedbackUrl' | 'feedbackTimeoutMs' | 'feedbackProxy' | 'standalone' | 'embeddedUi'
  > {
  const addr = process.env.MAGPIE_ADDR?.replace(/^(0\.0\.0\.0|\[::\]):/, '127.0.0.1:');
  const gateway = (
    input.gateway ||
    process.env.MAGPIE_FINGERPRINT_GATEWAY ||
    (addr ? `http://${addr}` : 'http://127.0.0.1:3425')
  ).replace(/\/+$/, '');
  const url = new URL(gateway);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== '/' && url.pathname !== '')
  )
    throw new Error(
      'Gateway must be an HTTP(S) origin without credentials, path, query or fragment.',
    );
  const port = input.port ?? Number(process.env.MAGPIE_FINGERPRINT_PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid service port.');
  const rawFeedback = (input.feedbackUrl ?? process.env.MAGPIE_FINGERPRINT_FEEDBACK_URL ?? '').trim();
  const feedbackUrl = rawFeedback ? rawFeedback.replace(/\/+$/, '') : undefined;
  if (feedbackUrl) {
    const fb = new URL(feedbackUrl);
    if (!['http:', 'https:'].includes(fb.protocol) || fb.username || fb.password || fb.search || fb.hash)
      throw new Error('Feedback URL must be an HTTP(S) URL without credentials, query or fragment.');
  }
  const rawTimeout =
    input.feedbackTimeoutMs !== undefined
      ? String(input.feedbackTimeoutMs)
      : (process.env.MAGPIE_FINGERPRINT_FEEDBACK_TIMEOUT_MS ?? '').trim();
  let feedbackTimeoutMs: number | undefined;
  if (rawTimeout) {
    const parsed = Number(rawTimeout);
    if (!Number.isFinite(parsed) || parsed < 2000 || parsed > 60000) {
      throw new Error('Feedback timeout must be between 2000 and 60000 ms.');
    }
    feedbackTimeoutMs = Math.round(parsed);
  }
  const rawProxy = (
    input.feedbackProxy ??
    process.env.MAGPIE_FINGERPRINT_FEEDBACK_PROXY ??
    ''
  ).trim();
  const feedbackProxy = rawProxy || undefined;
  if (feedbackProxy) {
    const px = new URL(feedbackProxy);
    if (!['http:', 'https:'].includes(px.protocol)) {
      throw new Error('Feedback proxy must be an HTTP(S) URL.');
    }
  }
  const standalone = input.standalone ?? false;
  return {
    syncAliases: input.syncAliases === true,
    port,
    gateway,
    apiKey: input.apiKey || process.env.MAGPIE_FINGERPRINT_API_KEY || '',
    dataDir:
      input.dataDir ||
      process.env.MAGPIE_FINGERPRINT_DATA_DIR ||
      (standalone
        ? join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'model-fingerprint')
        : join(
            process.env.XDG_CONFIG_HOME || join(homedir(), '.config'),
            'magpie',
            'model-fingerprint',
          )),
    bankSource: input.bankSource || process.env.MAGPIE_FINGERPRINT_BANK_SOURCE,
    demo: input.demo ?? false,
    uiDir: input.uiDir,
    feedbackUrl,
    feedbackTimeoutMs,
    feedbackProxy,
    standalone,
    embeddedUi: input.embeddedUi,
  };
}

/** One-time non-destructive copy from legacy ~/.config/magpie/fingerprint into isolated model-fingerprint/. */
export async function migrateLegacyDataDir(
  targetDir: string,
  legacyDir = join(dirname(targetDir), 'fingerprint'),
): Promise<boolean> {
  if (targetDir === legacyDir) return false;
  try {
    await access(targetDir);
    return false;
  } catch {}
  try {
    await access(legacyDir);
  } catch {
    return false;
  }
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  const entries = [
    'jobs',
    'account-badges.json',
    'presets.json',
    'request-counts.json',
    'reference.bin',
  ];
  let copied = false;
  for (const name of entries) {
    try {
      const src = join(legacyDir, name);
      await access(src);
      await cp(src, join(targetDir, name), { recursive: true, errorOnExist: false });
      copied = true;
    } catch {}
  }
  return copied;
}
