const NPM_LATEST_URL = 'https://registry.npmjs.org/magpie-model-fingerprint/latest';
const PACKAGE_PAGE_URL = 'https://www.npmjs.com/package/magpie-model-fingerprint';
const RELEASES_URL = 'https://github.com/Shmi11y/magpie-model-fingerprint/releases';

export interface VersionCheckResult {
  current: string;
  latest?: string;
  hasUpdate: boolean;
  url: string;
  releasesUrl: string;
  error?: string;
}

function parseSemver(raw: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(raw.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function isNewerSemver(current: string, candidate: string): boolean {
  const a = parseSemver(current);
  const b = parseSemver(candidate);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (b[i] !== a[i]) return b[i] > a[i];
  }
  return false;
}

/** Explicit user-initiated check against npm registry (returns fixed allowlisted URLs only). */
export async function checkLatestVersion(
  current: string,
  fetchImpl: typeof fetch = fetch,
): Promise<VersionCheckResult> {
  try {
    const res = await fetchImpl(NPM_LATEST_URL, {
      headers: { accept: 'application/json', 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return {
        current,
        hasUpdate: false,
        url: PACKAGE_PAGE_URL,
        releasesUrl: RELEASES_URL,
        error: `HTTP ${res.status}`,
      };
    }
    const data = (await res.json()) as { version?: unknown };
    const latest = typeof data?.version === 'string' ? data.version.trim() : '';
    if (!latest) {
      return {
        current,
        hasUpdate: false,
        url: PACKAGE_PAGE_URL,
        releasesUrl: RELEASES_URL,
        error: 'Invalid registry response',
      };
    }
    return {
      current,
      latest,
      hasUpdate: isNewerSemver(current, latest),
      url: PACKAGE_PAGE_URL,
      releasesUrl: RELEASES_URL,
    };
  } catch (e) {
    return {
      current,
      hasUpdate: false,
      url: PACKAGE_PAGE_URL,
      releasesUrl: RELEASES_URL,
      error: e instanceof Error ? e.message.slice(0, 120) : 'Network error',
    };
  }
}
