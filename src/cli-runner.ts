import { spawn } from 'node:child_process';
import { startServer } from './server';
import type { Options } from './config';

function openBrowser(url: string) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // Headless or restricted environment: user can open the printed URL manually.
  }
}

export async function startStandaloneCli(
  extra: Pick<Options, 'embeddedUi'> & { defaultStandalone?: boolean } = {},
) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(
      [
        'Model Fingerprint (模型指纹)',
        '  model-fingerprint [--demo] [--standalone] [--no-open] [--port 4389] [--feedback-url URL] [--feedback-timeout-ms MS] [--feedback-proxy URL]',
        'Environment:',
        '  MAGPIE_FINGERPRINT_GATEWAY, MAGPIE_FINGERPRINT_API_KEY,',
        '  MAGPIE_FINGERPRINT_DATA_DIR, MAGPIE_FINGERPRINT_BANK_SOURCE,',
        '  MAGPIE_FINGERPRINT_FEEDBACK_URL, MAGPIE_FINGERPRINT_FEEDBACK_TIMEOUT_MS,',
        '  MAGPIE_FINGERPRINT_FEEDBACK_PROXY',
      ].join('\n'),
    );
    process.exit(0);
  }
  const readFlag = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const portRaw = readFlag('--port');
  const feedbackUrl = readFlag('--feedback-url');
  const feedbackTimeoutRaw = readFlag('--feedback-timeout-ms');
  const feedbackProxy = readFlag('--feedback-proxy');
  const standalone = argv.includes('--standalone') || Boolean(extra.defaultStandalone);
  const service = await startServer({
    demo: argv.includes('--demo'),
    standalone,
    ...(portRaw ? { port: Number(portRaw) } : {}),
    ...(feedbackUrl ? { feedbackUrl } : {}),
    ...(feedbackTimeoutRaw ? { feedbackTimeoutMs: Number(feedbackTimeoutRaw) } : {}),
    ...(feedbackProxy ? { feedbackProxy } : {}),
    ...(extra.embeddedUi ? { embeddedUi: extra.embeddedUi } : {}),
  });
  const url = `http://127.0.0.1:${service.port}`;
  console.log(
    `Model Fingerprint: ${url}${service.demo ? ' (demo; no provider requests)' : standalone ? ' (standalone mode — works without Magpie)' : ''}`,
  );
  if (!argv.includes('--no-open') && !process.env.CI) {
    openBrowser(url);
  }
  for (const event of ['SIGINT', 'SIGTERM'] as const) {
    process.on(event, async () => {
      await service.close();
      process.exit(0);
    });
  }
}
