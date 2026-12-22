import type { Job } from './types';

function redactHost(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.protocol}//[redacted-host]`;
  } catch {
    return '[redacted-url]';
  }
}

/** Return a deep-cloned Job stripped of account emails, names, custom URLs, and local session IDs. */
export function redactJobForExport(job: Job): Job {
  const copy = structuredClone(job);
  const labelMap = new Map<string, string>();
  const alias = (raw: string | undefined) => {
    if (!raw) return raw;
    let mapped = labelMap.get(raw);
    if (!mapped) {
      mapped = `account-${labelMap.size + 1}`;
      labelMap.set(raw, mapped);
    }
    return mapped;
  };
  if (copy.config.account) copy.config.account = alias(copy.config.account);
  if (copy.config.accountName) delete copy.config.accountName;
  copy.config.targets = copy.config.targets.map((t) => ({
    model: t.model,
    ...(t.account ? { account: alias(t.account) } : {}),
  }));
  if (copy.external) {
    copy.external = {
      baseUrl: redactHost(copy.external.baseUrl),
      model: copy.external.model,
    };
  }
  copy.results = copy.results.map((r) => ({
    ...r,
    target: {
      model: r.target.model,
      ...(r.target.account ? { account: alias(r.target.account) } : {}),
    },
    provenance: r.provenance.map((p, i) => ({
      ...p,
      session: `redacted-${i + 1}`,
      route: undefined,
    })),
  }));
  return copy;
}
