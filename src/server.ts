import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, mkdir, rename, unlink, access } from 'node:fs/promises';
import { basename, join, resolve, relative, isAbsolute, extname } from 'node:path';
import {
  DEFAULT_DATA_URLS,
  generateChallenges,
  loadDetector,
  parseNumbers,
  requestSample,
  type Detector,
} from '../vendor/lmfpd-sdk/index.js';
import { migrateLegacyDataDir, options, type Options } from './config';
import { setCodexCustomRemark, syncAliases, syncCodexOrder, syncManualAlias } from './aliases';
import {
  buildChangeNotification,
  filterWebhookChanges,
  isQuietWindow,
  sendWebhook,
} from './notify';
import { ChannelCooldown, sendDesktopNotification } from './desktop-notify';
import { checkLatestVersion } from './version-check';
import { Badges } from './badges';
import { Gateway, accountHeader } from './gateway';
import { executeStrategy } from './strategy';
import { quotaChange } from './quota';
import { readUsage, RequestBudget, retryTime } from './budget';
import { cases } from './questions';
import { Store } from './store';
import { LocalData } from './local-data';
import { boundedText, BodyTooLargeError } from './http';
import { classifyFailure } from './failure';
import { normalizeChatStream } from './sse';
import { requestHeaders } from './request-headers';
import {
  HEADER_PRESET_IDS,
  headerPresets as defaultHeaderPresets,
  headersForPreset,
  sameHeaderMap,
  syncClientPresetVersions,
  type HeaderPreset,
} from './header-presets';
import { EXTERNAL_PROVIDER, parseExternal, type ExternalRoute } from './external';
import { redactJobForExport } from './export-redact';
import {
  buildDiagnostics,
  computeTicketUnread,
  DEFAULT_FEEDBACK_APP_ID,
  DEFAULT_FEEDBACK_SUBMIT_TIMEOUT_MS,
  FeedbackNetworkError,
  FeedbackStore,
  remoteGetTicket,
  remoteMarkTicketRead,
  remoteReplyTicket,
  remoteSubmitFeedback,
  resolveFeedbackUrl,
  scrubText,
  summarizePublicTickets,
  type FeedbackKind,
  type FeedbackSource,
} from './feedback';
import {
  BANK_CHECK_INTERVAL_MS,
  BANK_RETRY_INTERVAL_MS,
  probeReferenceSource,
  readBankManifest,
  verifyBankDownload,
  type RemoteBank,
} from './reference-bank';
import { serviceIdentity, VERSION } from './service-identity';
import { computeSampleLeaders, createJob, isScoreableSample, runJob } from './detector';
import { addAccountVerdicts, MANUAL_VERDICTS } from './verdict';
import { presetInput, Presets } from './presets';
import { readPolicy, reserveRound, nextRound, permittedTime } from './monitor-policy';
import { monitorTargets, latestChecks, changesFor, pairKey, issue } from './account-monitor';
import {
  ACCOUNT_MONITOR_ID,
  MAX_TARGETS,
  DEFAULT_INTERVAL_MINUTES,
  type RunSettings,
} from './types';
import { defaultSettings, readSettings } from './run-settings';
import { demoModels, demoAccounts, demoGroups, demoHistory, demoAnalysis } from './demo';
import type {
  Account,
  BankUpdate,
  Job,
  ManualVerdict,
  Model,
  Preset,
  Provenance,
  RouteGroup,
  RunConfig,
  TargetResult,
  RunRequest,
} from './types';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  Response.json(data, { status, headers });
const equal = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const isTerminal = (job: Job) => !['queued', 'running'].includes(job.state);
const uuid = () => crypto.randomUUID();
class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
type SampleTicket = {
  job: Job;
  result: TargetResult;
  index: number;
  secret: string;
  controller: AbortController;
  used: boolean;
  done: Promise<void>;
  finish: () => void;
  headers: Record<string, string>;
  external?: ExternalRoute;
};

export async function startServer(input: Options = {}) {
  const opt = options(input);
  if (!input.dataDir && !process.env.MAGPIE_FINGERPRINT_DATA_DIR && !opt.demo) {
    await migrateLegacyDataDir(opt.dataDir).catch(() => {});
  }
  const budget = new RequestBudget(
    join(opt.dataDir, opt.demo ? 'demo-request-counts.json' : 'request-counts.json'),
  );
  const badges = new Badges(join(opt.dataDir,opt.demo?'demo-badges.json':'account-badges.json'));
  const feedbackStore = new FeedbackStore(
    join(opt.dataDir, opt.demo ? 'demo-feedback-tickets.json' : 'feedback-tickets.json'),
  );
  const feedbackUrl = resolveFeedbackUrl(opt.feedbackUrl);
  const feedbackRemoteOpts = {
    ...(opt.feedbackTimeoutMs !== undefined ? { timeoutMs: opt.feedbackTimeoutMs } : {}),
    ...(opt.feedbackProxy ? { proxy: opt.feedbackProxy } : {}),
  };
  const ISSUES_NEW_URL = 'https://github.com/Shmi11y/magpie-model-fingerprint/issues/new';
  const local = new LocalData(opt.dataDir, !!opt.demo);
  const gateway = new Gateway(opt.gateway, opt.apiKey);
  const store = new Store(join(opt.dataDir, opt.demo ? 'demo-jobs' : 'jobs'));
  const presets = new Presets(join(opt.dataDir, opt.demo ? 'demo-presets.json' : 'presets.json'));
  const token = randomBytes(32).toString('hex');
  const active = new Map<string, AbortController>();
  const tickets = new Map<string, SampleTicket>();
  const externalRoutes = new Map<string, ExternalRoute>();
  let liveHeaderPresets: HeaderPreset[] = [...defaultHeaderPresets];
  const notifyCooldown = new ChannelCooldown();
  const listeners = new Map<string, Set<(job: Job) => void>>();
  const cachePath = join(opt.dataDir, 'reference.bin');
  const localSource = opt.bankSource && !/^https?:\/\//i.test(opt.bankSource);
  const sources =
    opt.bankSource && !localSource ? [opt.bankSource.replace(/\/+$/, '') + '/'] : DEFAULT_DATA_URLS;
  let detector: Detector | undefined,
    bankError = '',
    loading: Promise<Detector | undefined> | undefined;
  let bankCheck: Promise<void> | undefined,
    nextBankCheckAt = 0,
    bankUpdate: BankUpdate = { state: 'idle' };
  let models: Model[] = [],
    accounts: Account[] = [],
    groups: RouteGroup[] = [],
    catalogError = '';
  let closed = false,
    creatingJob = false,
    clearingHistory = false;
  let historyRevision = 0;
  let retentionDays = 0;
  async function expireHistory() {
    if (!retentionDays) return;
    for (const j of store.list()) {
      if (
        isTerminal(j) &&
        !j.protected &&
        !active.has(j.id) &&
        Date.parse(j.finishedAt ?? j.createdAt) < Date.now() - retentionDays * 86400000
      ) {
        await store.remove(j.id);
        historyRevision++;
      }
    }
  }
  let monitorRunning = false;
  let scheduleTimer: ReturnType<typeof setTimeout> | undefined;
  let scheduleAttempt: Promise<void> | undefined;
  let managingData = false;
  let manualRound: Promise<void> | undefined;
  const busy = () =>
    !!manualRound || active.size > 0 || creatingJob || clearingHistory || managingData;
  let modelCount: number | undefined;
  let bankModels: string[] | undefined;
  const emit = (job: Job) => {
    for (const fn of listeners.get(job.id) || []) fn(job);
  };
  const persist = async (job: Job) => {
    emit(job);
    await store.save(job);
  };
  async function ensureDetector(mode: 'cached' | 'load' | 'refresh' = 'load', remote?: RemoteBank) {
    if (opt.demo) return undefined;
    if (detector && mode !== 'refresh') return detector;
    if (loading) {
      if (mode !== 'refresh') return loading;
      await loading;
      return ensureDetector(mode, remote);
    }
    loading = (async () => {
      try {
        await mkdir(opt.dataDir, { recursive: true, mode: 0o700 });
        const cache =
          mode === 'refresh' && !localSource
            ? join(opt.dataDir, `reference-refresh-${uuid()}.bin`)
            : cachePath;
        try {
          // With no remote sources the SDK only reads and validates its cache.
          const source = localSource
            ? opt.bankSource
            : mode === 'cached'
              ? []
              : remote?.source || sources;
          const next = await loadDetector({
            source,
            cache,
            ttl: Infinity,
          });
          if (remote) await verifyBankDownload(cache, remote, next.builtAt);
          const manifest = localSource
            ? undefined
            : await readBankManifest(cache).catch(() => undefined);
          if (closed) throw new Error('Plugin service stopped');
          if (cache !== cachePath) await rename(cache, cachePath);
          detector = next;
          modelCount = manifest?.modelCount;
          bankModels = manifest?.models;
        } finally {
          if (cache !== cachePath) await unlink(cache).catch(() => {});
        }
        bankError = '';
        return detector;
      } catch (e) {
        if (mode !== 'cached') bankError = gateway.redact(e);
        return undefined;
      } finally {
        loading = undefined;
      }
    })();
    return loading;
  }
  async function refreshBank(): Promise<'current' | 'updated'> {
    await ensureDetector('cached');
    const cached = detector && (await readBankManifest(cachePath).catch(() => undefined));
    const failures: string[] = [];
    for (const source of sources) {
      try {
        if (closed) throw new Error('Plugin service stopped');
        const remote = await probeReferenceSource(source);
        if (closed) throw new Error('Plugin service stopped');
        if (remote.version === cached?.version) return 'current';
        if (detector && Date.parse(remote.builtAt) < Date.parse(detector.builtAt))
          throw new Error('Source has an older reference snapshot');
        if (await ensureDetector('refresh', remote)) return 'updated';
        throw new Error(bankError || 'Reference data update failed');
      } catch (error) {
        failures.push(`${source} (${errorText(error)})`);
      }
    }
    throw new Error(`Could not update reference data from ${failures.join(', ')}`);
  }
  async function checkBankUpdate(force = false, download = false) {
    if (opt.demo) return;
    if (bankCheck) return bankCheck;
    if (!force && Date.now() < nextBankCheckAt) return;
    bankCheck = (async () => {
      try {
        if (localSource || download) {
          if (!(await ensureDetector(force ? 'refresh' : 'load')))
            throw new Error(bankError || 'Reference data is unavailable');
          bankUpdate = { state: localSource ? 'local' : 'updated' };
        } else bankUpdate = { state: await refreshBank() };
        bankError = '';
        nextBankCheckAt = Date.now() + BANK_CHECK_INTERVAL_MS;
      } catch (error) {
        bankError = '';
        bankUpdate = {
          state: 'failed',
          error: gateway.redact(error),
        };
        nextBankCheckAt = Date.now() + BANK_RETRY_INTERVAL_MS;
      } finally {
        bankCheck = undefined;
      }
    })();
    return bankCheck;
  }
  function bankInfo() {
    return opt.demo
      ? { builtAt: 'Demo reference data', modelCount: 64 }
      : detector
        ? { builtAt: detector.builtAt, modelCount, models: bankModels }
        : null;
  }
  async function bankStatus() {
    if (opt.demo || detector) return { state: 'ready' as const };
    const file = localSource ? join(opt.bankSource!, 'unified_bank.json') : cachePath;
    const cached = await access(file).then(
      () => true,
      () => false,
    );
    return { state: cached ? ('cached' as const) : ('missing' as const) };
  }
  async function catalog() {
    if (opt.demo) {
      models = demoModels;
      accounts = demoAccounts;
      groups = demoGroups;
      return { models, accounts, groups };
    }
    try {
      const result = await gateway.catalog();
      models = result.models;
      accounts = badges.decorate(result.accounts);
      groups = result.groups;
      catalogError = '';
      return result;
    } catch (e) {
      catalogError = gateway.redact(e);
      return { models: [], accounts: [], groups: [] };
    }
  }
  // The SDK talks only to this private, one-shot, job-bound transport. It is
  // never exposed through Magpie's page service and cannot select a URL/model.
  const transport = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.headers.get('host') !== url.host || url.hostname !== '127.0.0.1')
        return new Response('Forbidden', { status: 403 });
      const match = url.pathname.match(
        /^\/sample\/([\w-]+)\/v1\/(responses|chat\/completions|messages)$/,
      );
      const ticket = match ? tickets.get(match[1]) : undefined;
      if (!ticket || req.method !== 'POST' || ticket.used || ticket.controller.signal.aborted)
        return new Response('Unknown sample', { status: 404 });
      const key =
        req.headers.get('authorization')?.replace(/^Bearer /, '') ||
        req.headers.get('x-api-key') ||
        '';
      if (!equal(key, ticket.secret)) return new Response('Unauthorized', { status: 401 });
      ticket.used = true;
      const { job, result, index, controller } = ticket;
      const external = ticket.external;
      const scrub = (e: unknown) => {
        const text = gateway.redact(e);
        return external ? text.replaceAll(external.apiKey, '[redacted]') : text;
      };
      const provenance: Provenance = {
        session: `fp-${uuid()}`,
        requestedModel: result.target.model,
      };
      result.provenance[index] = provenance;
      let finishing: Promise<void> | undefined;
      const finish = () =>
        (finishing ??= (async () => {
          try {
            provenance.finishedAt ??= Date.now();
            if (!external) await gateway.route(provenance);
            emit(job);
          } finally {
            ticket.finish();
          }
        })());
      try {
        const payload = await boundedText(req, 32768);
        if (payload.length > 32768) throw new Error('Sample request too large.');
        const body = JSON.parse(payload);
        if (body.model !== result.target.model)
          throw new Error('Sample model does not match its job.');
        const expected = {
          responses: 'responses',
          chat_completions: 'chat/completions',
          messages: 'messages',
        }[result.api];
        if (match![2] !== expected) throw new Error('Sample protocol does not match its job.');
        const startedAt = Date.now();
        if (result.quota && result.quota.validUntil <= startedAt) delete result.quota;
        const headers = external
          ? new Headers({
              'content-type': 'application/json',
              authorization: `Bearer ${external.apiKey}`,
              ...(result.api === 'messages' ? { 'x-api-key': external.apiKey } : {}),
            })
          : new Headers(
              gateway.headers({
                'X-Magpie-Session': provenance.session,
                ...(result.target.account
                  ? { 'X-Magpie-Account': accountHeader(result.target.account) }
                  : {}),
              }),
            );
        for (const name of ['anthropic-version', 'anthropic-beta', 'accept']) {
          const value = req.headers.get(name);
          if (value) headers.set(name, value);
        }
        for (const [name, value] of Object.entries(ticket.headers)) headers.set(name, value);
        provenance.sentAt = Date.now();
        const upstream = await fetch(
          external ? `${external.url}/${expected}` : `${gateway.url}/v1/${expected}`,
          {
            method: 'POST',
            headers,
            body: external ? JSON.stringify({ ...body, model: external.model }) : payload,
            signal: controller.signal,
            redirect: 'error',
            timeout: false,
          },
        );
        if (upstream.status === 429 || upstream.status === 503)
          provenance.retryAt = retryTime(upstream.headers.get('retry-after'));
        provenance.provider = external
          ? EXTERNAL_PROVIDER
          : upstream.headers.get('X-Magpie-Provider') || undefined;
        provenance.model = external
          ? external.model
          : upstream.headers.get('X-Magpie-Model') || undefined;
        const turnState = upstream.headers.get('x-codex-turn-state');
        if (turnState) provenance.turnStateBytes = turnState.length;
        const safetyBuf =
          upstream.headers.get('x-codex-safety-buffering') ||
          upstream.headers.get('safety-buffering');
        if (safetyBuf) provenance.safetyBuffering = safetyBuf.slice(0, 64);
        provenance.mismatch =
          !external &&
          !!(
            (provenance.model && provenance.model !== result.target.model) ||
            (provenance.provider && provenance.provider !== result.target.model.split('/')[0])
          );
        if (!upstream.ok || !upstream.body) {
          provenance.httpStatus = upstream.status;
          // Keep only a safe category, never forward or persist the gateway error body.
          const detail = await boundedText(upstream, 16384).catch(() => '');
          provenance.failure = classifyFailure(detail, upstream.status);
          await finish();
          const snippet = external
            ? scrub(detail.replace(/\s+/g, ' ').trim().slice(0, 240))
            : '';
          return json(
            {
              error: {
                message: external
                  ? `Endpoint returned HTTP ${upstream.status}${snippet ? `: ${snippet}` : ''}`
                  : `Magpie returned HTTP ${upstream.status}. Inspect Magpie's request log for details.`,
              },
            },
            upstream.ok ? 502 : upstream.status,
          );
        }
        let ended = false,
          text = '',
          lineBuffer = '',
          totalBytes = 0;
        const responseBody =
          result.api === 'chat_completions' &&
          upstream.headers.get('content-type')?.includes('text/event-stream')
            ? normalizeChatStream(upstream.body, () => {
                provenance.streamNormalization = 'chat-done-after-stop';
              })
            : upstream.body;
        const reader = responseBody.getReader();
        let lastEmit = 0;
        let firstTextAt = 0;
        let lastTextAt = 0;
        let textChunks = 0;
        let firstCount = 0;
        const decoder = new TextDecoder();
        const recordChunk = (bytes: Uint8Array) => {
          const sample = result.samples[index];
          if (!sample) return;
          totalBytes += bytes.byteLength;
          if (totalBytes > 2 * 1024 * 1024)
            throw new Error('Sample exceeded the 2 MiB response limit.');
          sample.state = 'streaming';
          sample.first_byte_ms ??= Date.now() - startedAt;
          lineBuffer += decoder.decode(bytes, { stream: true });
          const initialLength = text.length;
          let newline: number;
          while ((newline = lineBuffer.indexOf('\n')) >= 0) {
            const line = lineBuffer.slice(0, newline).trim();
            lineBuffer = lineBuffer.slice(newline + 1);
            if (!line.startsWith('data:')) continue;
            try {
              const event = JSON.parse(line.slice(5));
              readUsage(provenance, event, result.api);
              const error = event.response?.error ?? (event.type === 'error' ? event : event.error);
              if (error) {
                const status = event.status ?? error.status ?? event.error?.status;
                if (Number.isInteger(status) && status >= 400 && status < 600)
                  provenance.httpStatus = status;
                provenance.failure ??= classifyFailure(error, provenance.httpStatus);
              }
              const delta =
                event.choices?.[0]?.delta?.content ??
                (event.type === 'response.output_text.delta' ? event.delta : undefined) ??
                (event.type === 'content_block_delta' ? event.delta?.text : undefined);
              if (typeof delta === 'string') text += delta;
            } catch {
              /* SSE metadata and [DONE] are not sample text. */
            }
          }
          if (text.length > 100000 || lineBuffer.length > 100000)
            throw new Error('Sample text exceeded the response limit.');
          sample.raw_text = text;
          if (result.probeMethod) return;
          sample.count = parseNumbers(text).length;
          if (text.length > initialLength) {
            const now = Date.now();
            textChunks++;
            lastTextAt = now;
            if (!firstTextAt) {
              firstTextAt = now;
              firstCount = sample.count;
            } else if (now - firstTextAt >= 250 && sample.count > firstCount) {
              provenance.numbersPerSecond =
                ((sample.count - firstCount) * 1000) / (now - firstTextAt);
            }
            provenance.streamChunks = textChunks;
            provenance.streamSpanMs = Math.max(0, lastTextAt - firstTextAt);
          }
          if (Date.now() - lastEmit > 150) {
            lastEmit = Date.now();
            emit(job);
          }
        };
        const stream = new ReadableStream<Uint8Array>({
          async pull(out) {
            try {
              const chunk = await reader.read();
              if (chunk.done) {
                try {
                  const tail = lineBuffer.trim().replace(/^data:\s*/, '');
                  if (tail && tail !== '[DONE]') {
                    const e = JSON.parse(tail);
                    readUsage(provenance, e, result.api);
                    if (e?.error) provenance.failure ??= classifyFailure(e.error);
                  }
                } catch {
                  /* SSE comments and incomplete replies */
                }
                ended = true;
                await finish();
                out.close();
              } else {
                recordChunk(chunk.value);
                out.enqueue(chunk.value);
              }
            } catch (e) {
              await reader.cancel().catch(() => {});
              if (!ended) {
                ended = true;
                await finish();
              }
              out.error(e);
            }
          },
          async cancel() {
            if (!ended) {
              ended = true;
              await reader.cancel().catch(() => {});
              await finish();
            }
          },
        });
        return new Response(stream, {
          headers: {
            'content-type': upstream.headers.get('content-type') || 'text/event-stream',
            'cache-control': 'no-store',
          },
        });
      } catch (e) {
        await finish();
        return json(
          {
            error: {
              message: controller.signal.aborted
                ? 'Detection cancelled or deadline exceeded.'
                : scrub(e),
            },
          },
          502,
        );
      }
    },
  });

  async function launch(
    root: Job,
    cat: { models: Model[]; accounts: Account[] },
    preloaded?: Detector,
    headers: Record<string, string> = {},
  ) {
    const job = root;
    const controller = new AbortController();
    let finalState: Job['state'] = 'failed';
    active.set(job.id, controller);
    const timer = setTimeout(
      () => controller.abort(new Error('Job deadline exceeded')),
      job.config.deadlineSeconds * 1000,
    );
    try {
      const run = async (job: Job, engine?: Detector) => {
        if (opt.demo) {
          job.demo = true;
          job.state = 'running';
          await persist(root);
          for (const r of job.results) {
            r.state = 'running';
            for (let i = 0; i < job.challenges.length; i++) {
              if (controller.signal.aborted) break;
              if (r.probeMethod) {
                const demoReplies: Partial<
                  Record<NonNullable<TargetResult['probeMethod']>, string>
                > = {
                  custom: job.config.question?.answer || 'Demo reply',
                  animation:
                    '<svg viewBox="0 0 100 100"><circle r="8" cx="10" cy="50"><animateTransform attributeName="transform" type="translate" from="0 0" to="60 0" dur="3s" repeatCount="indefinite"/></circle></svg>',
                  ciallo: 'Ciallo～(∠・ω< )⌒☆',
                  dingdong: '大狗叫！',
                  carwash: '开车',
                  candy: '21',
                  format: '{"odd":[9,25]}',
                  toolcall: '{"tool":"fp_echo_code","args":{"code":"FP7391","n":42}}',
                  vision: r.visionCode || '4829',
                  pelican:
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><text x="20" y="50">Demo SVG</text></svg>',
                };
                const reply =
                  demoReplies[r.probeMethod] ??
                  JSON.stringify(cases[r.probeMethod as keyof typeof cases]?.expected ?? {});
                r.provenance[i].sentAt = Date.now();
                r.samples[i] = { ...r.samples[i], state: 'complete', text: reply, raw_text: reply };
                continue;
              }
              r.samples[i] = {
                state: 'streaming',
                text: '',
                raw_text: '',
                count: 0,
                expected_count: job.challenges[i].expected_count,
                first_byte_ms: 650,
                response_model: r.target.model.split('/')[1],
                response_id: 'demo',
                error: null,
              };
              const count = job.challenges[i].expected_count;
              const nums = Array.from(
                { length: count },
                (_, n) => 1 + ((n * 137 + n * n * 23 + i * 59) % 355),
              );
              for (let k = 1; k <= 4; k++) {
                if (controller.signal.aborted) break;
                const partial = nums.slice(0, Math.floor((count * k) / 4));
                r.samples[i].raw_text = partial.join(', ');
                r.samples[i].count = partial.length;
                emit(root);
                await Bun.sleep(85);
              }
              r.samples[i] = {
                ...r.samples[i],
                state: 'complete',
                text: nums.join(', '),
                raw_text: nums.join(', '),
                count: job.challenges[i].expected_count,
              };
              r.provenance[i] = {
                sentAt: Date.now(),
                session: `demo-${i}`,
                requestedModel: r.target.model,
                model: r.target.model,
                provider: r.target.model.split('/')[0],
              };
              emit(root);
            }
            r.state = controller.signal.aborted ? 'cancelled' : 'completed';
            r.analysis =
              controller.signal.aborted || r.probeMethod
                ? null
                : demoAnalysis(
                    r.target.model,
                    job.preset?.id === ACCOUNT_MONITOR_ID && r.target.account === 'demo-b',
                  );
            await persist(root);
            if (controller.signal.aborted) break;
          }
          job.state = controller.signal.aborted ? 'cancelled' : 'completed';
          job.finishedAt = new Date().toISOString();
        } else {
          if (!engine && !job.results[0]?.probeMethod)
            throw new Error(bankError || 'Reference data is not loaded.');
          await runJob(job, {
            detector: engine,
            signal: controller.signal,
            sampleEndpoint: (result, index) => {
              const id = uuid();
              let finish!: () => void;
              const done = new Promise<void>((r) => {
                finish = r;
              });
              const ticket: SampleTicket = {
                job: root,
                result,
                index,
                secret: randomBytes(32).toString('hex'),
                controller,
                used: false,
                done,
                finish,
                headers,
                external: externalRoutes.get(root.id),
              };
              tickets.set(id, ticket);
              return {
                baseUrl: `http://127.0.0.1:${transport.port}/sample/${id}/v1`,
                apiKey: ticket.secret,
              };
            },
            afterSample: async (result, index) => {
              const entry = [...tickets.values()].find(
                (t) => t.job === root && t.result === result && t.index === index,
              );
              if (entry?.used) await Promise.race([entry.done, Bun.sleep(3500)]);
            },
            onUpdate: () => {
              if (!isTerminal(job)) return root.results[0]?.steps ? emit(root) : persist(root);
            },
          });
        }
      };
      finalState = await executeStrategy(job, {
        ...cat,
        accounts:badges.decorate(cat.accounts),
        history: store.list().filter((j) => j.id !== job.id),
        run,
        budget,
        signal: controller.signal,
        update: () => persist(root),
        bank: async () => {
          const loaded = preloaded ?? (await ensureDetector('cached'));
          if (loaded) return loaded;
          await checkBankUpdate(true);
          return detector;
        },
      });
    } catch (e) {
      finalState = controller.signal.aborted ? 'cancelled' : 'failed';
      job.error = gateway.redact(e);
    } finally {
      clearTimeout(timer);
      externalRoutes.delete(job.id);
      if (controller.signal.aborted && !job.error)
        job.error = errorText(controller.signal.reason || 'Cancelled');
      for (const [id, t] of tickets)
        if (t.job === job) {
          t.finish();
          tickets.delete(id);
        }
      for (const r of job.results)
        if (r.state === 'running' || r.state === 'queued') {
          r.state = 'cancelled';
          r.analysis = null;
        }
      if (!opt.demo && job.results.some((r) => r.quota && r.provenance.some((p) => p.sentAt))) {
        const fresh = await gateway.cachedAccounts();
        if (fresh.length) accounts = badges.decorate(fresh);
        for (const r of job.results) {
          const a = fresh.find(
            (a) => a.id === r.target.account && a.provider === r.target.model.split('/')[0],
          );
          const start = Math.min(...r.provenance.map((p) => p.sentAt ?? Infinity));
          if (Number.isFinite(start)) r.quotaChange = quotaChange(r.quota, a?.quota, start);
        }
      }
      const nextState = controller.signal.aborted ? 'cancelled' : finalState;
      addAccountVerdicts(job);
      const prior = store.list().filter((j) => j.id !== job.id);
      const finishedJob = { ...job, state: nextState };
      if (!job.external) await badges.record(finishedJob, accounts);
      if (
        !job.external &&
        opt.syncAliases &&
        !opt.demo &&
        nextState !== 'cancelled' &&
        /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(opt.gateway)
      ) {
        await syncAliases(finishedJob, accounts, prior);
        if (finishedJob.results.some((r) => r.target.model.startsWith('codex/'))) {
          const monPolicy = presets.get(ACCOUNT_MONITOR_ID)?.policy;
          await syncCodexOrder(accounts, undefined, undefined, {
            quarantine: monPolicy?.quarantine,
            quarantineHours: monPolicy?.quarantineHours,
          });
        }
      }
      job.state = nextState;
      job.finishedAt = new Date().toISOString();
      job.changes = job.external ? [] : changesFor(job, prior);
      const scheduled = job.preset?.id === ACCOUNT_MONITOR_ID;
      // The first scheduled round also reports existing issues seen only in manual history.
      if (scheduled && job.state === 'completed') {
        const monitored = latestChecks(prior.filter((j) => j.preset?.id === ACCOUNT_MONITOR_ID));
        for (const r of job.results) {
          const to = r.verdict?.probe ?? r.verdict?.automatic;
          if (
            to &&
            issue(to) &&
            !monitored.has(pairKey(r.target)) &&
            !job.changes.some((c) => c.resultId === r.id)
          )
            job.changes.push({ resultId: r.id, to: r.verdict?.failure ?? to });
        }
      }
      const activePolicy = presets.get(ACCOUNT_MONITOR_ID)?.policy;
      if (
        activePolicy?.alerts !== false &&
        (job.changes.length ||
          (scheduled &&
            job.state === 'failed' &&
            !job.results.some((r) => issue(r.verdict?.automatic))))
      )
        job.alert = 'unread';
      if (
        job.changes.length &&
        !opt.demo &&
        !isQuietWindow(activePolicy?.webhookQuietStart, activePolicy?.webhookQuietEnd)
      ) {
        const pushChanges = filterWebhookChanges(job.changes, activePolicy?.webhookOnlyDegrade);
        if (pushChanges.length) {
          const payload = buildChangeNotification(job, pushChanges);
          const nowMs = Date.now();
          if (activePolicy?.webhookUrl) {
            const hookDue = pushChanges.filter((c) =>
              notifyCooldown.eligible('webhook', c.resultId, c.to, nowMs),
            );
            if (hookDue.length) {
              const hookPayload =
                hookDue.length === pushChanges.length
                  ? payload
                  : buildChangeNotification(job, hookDue);
              void sendWebhook(activePolicy.webhookUrl, hookPayload).then((res) => {
                const doneAt = Date.now();
                for (const c of hookDue) {
                  notifyCooldown.record('webhook', c.resultId, c.to, res.ok, doneAt);
                }
              });
            }
          }
          if (activePolicy?.desktopNotify) {
            const deskDue = pushChanges.filter((c) =>
              notifyCooldown.eligible('desktop', c.resultId, c.to, nowMs),
            );
            if (deskDue.length) {
              const deskPayload =
                deskDue.length === pushChanges.length
                  ? payload
                  : buildChangeNotification(job, deskDue);
              void sendDesktopNotification(deskPayload).then((res) => {
                const doneAt = Date.now();
                for (const c of deskDue) {
                  notifyCooldown.record('desktop', c.resultId, c.to, res.ok, doneAt);
                }
              });
            }
          }
        }
      }
      // Publish completion after releasing the run, and queue its final write
      // before a new batch or a history deletion can touch the store.
      active.delete(job.id);
      historyRevision++;
      await persist(job);
    }
  }

  function resolveJobHeaders(
    rawHeaders: Record<string, string> | undefined,
    rawPreset: unknown,
  ): { headers: Record<string, string>; headerPreset?: string } {
    const cleanPreset = typeof rawPreset === 'string' ? rawPreset.trim() : '';
    if (cleanPreset && !HEADER_PRESET_IDS.has(cleanPreset)) {
      throw new RequestError('Unknown client header preset.', 400);
    }
    const explicitHeaders = requestHeaders(rawHeaders);
    const presetHeaders = cleanPreset
      ? requestHeaders(headersForPreset(cleanPreset, liveHeaderPresets))
      : {};
    if (!Object.keys(explicitHeaders).length) {
      return {
        headers: presetHeaders,
        headerPreset: cleanPreset || undefined,
      };
    }
    return {
      headers: explicitHeaders,
      headerPreset:
        cleanPreset && sameHeaderMap(explicitHeaders, presetHeaders) ? cleanPreset : undefined,
    };
  }

  async function queueJob(
    config: RunConfig,
    options: {
      headers?: Record<string, string>;
      headerPreset?: string;
      preset?: Preset;
      waitForFinish?: boolean;
      cat?: { models: Model[]; accounts: Account[] };
      recycle?: Job;
      round?: { id: string; targeted: boolean; batch?: Job['batch'] };
      onLaunch?: (job: Job, done: Promise<void>) => void;
    },
  ): Promise<Job | undefined> {
    const { headers = {}, headerPreset, preset, waitForFinish, recycle, round, onLaunch } = options;
    let { cat } = options;
    let external: ExternalRoute | undefined;
    if ((config as RunRequest).external !== undefined) {
      if (preset) throw new RequestError('External endpoints cannot be scheduled.', 400);
      let parsed: ReturnType<typeof parseExternal>;
      try {
        parsed = parseExternal((config as RunRequest).external);
      } catch (error) {
        throw new RequestError(errorText(error), 400);
      }
      external = parsed.route;
      cat = parsed.cat;
      const { external: _drop, headers: _h, ...rest } = config as RunRequest;
      config = {
        ...rest,
        targets: [{ model: parsed.cat.models[0].id }],
        account: undefined,
        accountName: undefined,
        api: parsed.api,
        effort: '',
      };
    }
    if (store.jobs.size >= 200 && !recycle)
      throw new RequestError(
        'History limit reached (200 batches). Export and delete older batches first.',
        409,
      );
    if (!cat) {
      cat = await catalog();
      if (catalogError) throw new RequestError(catalogError, 503);
    }
    // Reject malformed targets before allowing any reference download.
    const job = createJob(config, cat.models, '', cat.accounts);
    // Apply the saved daily cap only to background scheduled monitor runs so
    // explicit user-triggered manual tests and retests are never silently skipped.
    const cap = preset ? presets.get(ACCOUNT_MONITOR_ID)?.config.accountLimit : undefined;
    if (cap && !external) job.config.accountLimit = Math.min(cap, job.config.accountLimit || cap);
    if (Object.keys(headers).length) job.config.headerNames = Object.keys(headers);
    if (headerPreset) job.config.headerPreset = headerPreset;
    const needsBank =
      !job.results[0]?.probeMethod &&
      !job.results[0]?.steps &&
      job.results.some((r) => r.quota?.state !== 'empty');
    let engine = needsBank ? await ensureDetector('cached') : undefined;
    if (needsBank && !opt.demo && !engine) {
      await checkBankUpdate(true);
      engine = detector;
    }
    if (closed) throw new RequestError('Plugin service stopped', 503);
    if (needsBank && !opt.demo && !engine)
      throw new RequestError(
        bankError ||
          (bankUpdate.state === 'failed' && bankUpdate.error) ||
          'Reference data unavailable',
        503,
      );
    if (preset) {
      if (presets.get(preset.id) !== preset) return;
      job.preset = { id: preset.id, name: preset.name };
    }
    job.bank.builtAt = !needsBank ? '' : opt.demo ? 'Demo reference data' : engine!.builtAt;
    if (round) {
      job.roundId = round.id;
      job.targeted = round.targeted;
      if (round.batch) job.batch = round.batch;
    }
    if (opt.demo) job.demo = true;
    if (external) {
      job.external = { baseUrl: external.url, model: external.model };
      externalRoutes.set(job.id, external);
    }
    await store.save(job);
    if (closed || (preset && presets.get(preset.id) !== preset)) {
      externalRoutes.delete(job.id);
      await store.remove(job.id);
      if (closed) throw new RequestError('Plugin service stopped', 503);
      return;
    }
    if (recycle) {
      try {
        await store.remove(recycle.id);
      } catch (error) {
        await store.remove(job.id);
        throw error;
      }
    }
    store.jobs.set(job.id, job);
    historyRevision++;
    const done = launch(job, cat, engine, headers).catch((e) => {
      job.state = 'failed';
      job.error = `Could not save task history: ${gateway.redact(e)}`;
      emit(job);
    });
    onLaunch?.(job, done);
    if (waitForFinish) await done;
    return job;
  }

  function batchConfig(settings: RunSettings, targets: RunConfig['targets']): RunConfig {
    // Scale the default time allowance for large batches, but respect custom deadlines.
    const waves = Math.ceil(targets.length / settings.targetParallel);
    return {
      ...settings,
      targets,
      deadlineSeconds:
        settings.deadlineSeconds === defaultSettings.deadlineSeconds
          ? Math.min(900, Math.max(settings.deadlineSeconds, 75 * waves))
          : settings.deadlineSeconds,
    };
  }

  async function runAll(request: {
    model: string;
    settings: RunSettings;
    headers?: Record<string, string>;
    headerPreset?: string;
    count: number;
  }) {
    const cat = await catalog();
    if (catalogError) throw new RequestError(catalogError, 503);
    const model = cat.models.find((m) => m.id === request.model);
    if (!model) throw new RequestError('Choose an available model.', 400);
    const settings = readSettings(request.settings, [model]);
    const { headers, headerPreset } = resolveJobHeaders(request.headers, request.headerPreset);
    const targets = monitorTargets([model.id], cat.models, cat.accounts);
    if (!targets.length || request.count !== targets.length)
      throw new RequestError('Account count changed. Refresh the list before testing.', 409);
    const total = Math.ceil(targets.length / MAX_TARGETS);
    if (store.jobs.size + total > 200)
      throw new RequestError('Free up detection history before testing all accounts.', 409);
    const id = uuid();
    const batch = (index: number) => ({
      config: batchConfig(settings, targets.slice((index - 1) * MAX_TARGETS, index * MAX_TARGETS)),
      round: { id, targeted: false, batch: { index, total, accounts: targets.length } },
    });
    const first = batch(1);
    // Keep the entire round on the service. A failed account must not skip later batches.
    return queueJob(first.config, {
      headers,
      headerPreset,
      cat,
      round: first.round,
      onLaunch(initial, done) {
        if (total === 1) return;
        manualRound = (async () => {
          let last = initial;
          try {
            await done;
            for (let index = 2; index <= total && !closed && last.state !== 'cancelled'; index++) {
              const next = batch(index);
              const job = await queueJob(next.config, {
                headers,
                headerPreset,
                cat,
                round: next.round,
                waitForFinish: true,
              });
              if (!job) break;
              last = job;
            }
          } catch (error) {
            if (!closed) {
              await store.update(last.id, (current) => ({
                ...current,
                state: 'failed',
                error: 'Batch stopped: ' + gateway.redact(error),
              }));
              historyRevision++;
            }
          }
        })()
          .catch((error) => console.warn(gateway.redact(error)))
          .finally(() => {
            manualRound = undefined;
          });
      },
    });
  }

  async function runMonitor(preset: Preset, retry?: Set<string>) {
    await expireHistory();
    const cat = await catalog();
    if (catalogError) throw new RequestError(catalogError, 503);
    const targets = monitorTargets(
      preset.monitorModels ?? [],
      cat.models,
      cat.accounts,
      preset.policy?.excluded,
    ).filter((t) => !retry || retry.has(pairKey(t)));
    if (retry && !targets.length) return [];
    const flagged: NonNullable<Preset['recheck']>['targets'] = [];
    if (!targets.length)
      throw new RequestError('No accounts have an available monitored model.', 409);
    const batches = Math.ceil(targets.length / MAX_TARGETS);
    const old = store
      .list()
      .filter((job) => job.preset?.id === ACCOUNT_MONITOR_ID)
      .reverse();
    const excess = Math.max(0, store.jobs.size + batches - 200);
    if (excess > old.length)
      throw new RequestError('Free up detection history before monitoring these accounts.', 409);
    // Recycle only earlier account-monitor batches to keep recurring runs going.
    const monitorPreset =
      !preset.policy?.customHeaders && preset.policy?.headerPreset
        ? preset.policy.headerPreset
        : undefined;
    const monitorHeaders = preset.policy?.customHeaders
      ? requestHeaders(preset.policy.customHeaders)
      : requestHeaders(headersForPreset(monitorPreset, liveHeaderPresets));
    const round = { id: uuid(), targeted: !!retry };
    for (let offset = 0; offset < targets.length; offset += MAX_TARGETS) {
      if (closed || presets.get(preset.id) !== preset) break;
      const recycle = store.jobs.size >= 200 ? old.shift() : undefined;
      const batch = targets.slice(offset, offset + MAX_TARGETS);
      const config = batchConfig(readSettings(preset.config), batch);
      const job = await queueJob(config, {
        headers: monitorHeaders,
        headerPreset: monitorPreset,
        preset,
        waitForFinish: true,
        cat,
        recycle,
        round,
      });
      if (!job || job.state === 'cancelled') return [];
      if (
        !retry &&
        preset.policy?.recheck &&
        (!preset.config.method || preset.config.method === 'fingerprint')
      )
        for (const r of job.results)
          if (
            job.changes?.some(
              (c) => c.resultId === r.id && (c.to === 'degraded' || c.to === 'drift'),
            )
          )
            flagged.push({ ...r.target, resultId: r.id, kind: 'degraded' });
      if (!retry && preset.policy?.quotaRecheck) {
        const nowMs = Date.now();
        const qMode = preset.policy.quarantine ?? 'off';
        const qHours = preset.policy.quarantineHours ?? 6;
        for (const r of job.results) {
          if (flagged.some((f) => pairKey(f) === pairKey(r.target))) continue;
          const quotaExhausted =
            r.skip === 'quota' ||
            r.verdict?.failure === 'quota' ||
            r.quota?.state === 'empty';
          if (quotaExhausted) {
            const readyAt =
              r.quota?.validUntil && r.quota.validUntil > nowMs
                ? r.quota.validUntil + 60_000
                : nowMs + 30 * 60_000;
            flagged.push({ ...r.target, resultId: r.id, kind: 'quota', readyAt });
            continue;
          }
          const quarantinedNow =
            qMode !== 'off' &&
            r.target.model.startsWith('codex/') &&
            (r.verdict?.automatic === 'failed' ||
              (qMode === 'abnormal' && r.verdict?.automatic === 'degraded'));
          if (quarantinedNow) {
            flagged.push({
              ...r.target,
              resultId: r.id,
              kind: 'quota',
              readyAt: nowMs + qHours * 3600_000 + 60_000,
            });
          }
        }
      }
    }
    return flagged;
  }

  function armSchedule(minDelay = 0) {
    clearTimeout(scheduleTimer);
    if (closed || scheduleAttempt) return;
    const next = presets.next();
    if (!next) return;
    scheduleTimer = setTimeout(
      () => {
        if (closed) return;
        if (busy()) {
          armSchedule(1000);
          return;
        }
        creatingJob = true;
        scheduleAttempt = runDueMonitor()
          .catch((error) => {
            console.warn(`Fingerprint schedule: ${gateway.redact(error)}`);
          })
          .finally(() => {
            creatingJob = false;
            scheduleAttempt = undefined;
            armSchedule(1000);
          });
      },
      Math.max(minDelay, Math.min(next.nextRunAt, next.recheck?.at ?? Infinity) - Date.now()),
    );
    scheduleTimer.unref();
  }

  async function runDueMonitor() {
    const next = presets.next();
    const now = Date.now();
    if (!next || Math.min(next.nextRunAt, next.recheck?.at ?? Infinity) > now) return;
    let retry: Set<string> | undefined;
    if (next.nextRunAt > now && next.recheck) {
      const recent = latestChecks(store.list());
      retry = new Set(
        next.recheck.targets
          .filter((target) => {
            const last = recent.get(pairKey(target));
            if (target.kind === 'quota') {
              if (!next.policy?.quotaRecheck) return false;
              if (target.readyAt && target.readyAt > now) return false;
              if (last?.id !== target.resultId) return false;
              const liveAcc = accounts.find(
                (a) =>
                  a.provider === target.model.split('/')[0] && a.id === target.account,
              );
              if (
                liveAcc?.quota &&
                liveAcc.quota.validUntil > now &&
                liveAcc.quota.state === 'empty'
              )
                return false;
              return true;
            }
            return (
              Boolean(next.policy?.recheck) &&
              last?.id === target.resultId &&
              (last.verdict?.automatic === 'degraded' || last.verdict?.reason === 'uncertain') &&
              !last.verdict.override
            );
          })
          .map(pairKey),
      );
      if (
        !retry.size ||
        (!next.policy?.recheck && !next.policy?.quotaRecheck) ||
        permittedTime(next, now) > now
      ) {
        await presets.update(next.id, (current) =>
          current === next ? { ...next, recheck: undefined } : current,
        );
        return;
      }
    }
    // Persist the next due time before dispatch so a restart cannot repeat this slot.
    const deferred = permittedTime(next, now) > now;
    const claimed = reserveRound({ ...next, recheck: undefined }, now);
    if (retry) claimed.nextRunAt = permittedTime(claimed, next.nextRunAt);
    const result = await presets.update(next.id, (current) =>
      current === next ? claimed : current,
    );
    if (deferred || result !== claimed || presets.get(next.id) !== claimed || closed) return;
    monitorRunning = true;
    try {
      const targets = await runMonitor(claimed, retry);
      const hasDegraded = targets.some((t) => !t.kind || t.kind === 'degraded');
      const at = hasDegraded
        ? Date.now() + 300000
        : Math.min(...targets.map((t) => t.readyAt ?? Date.now() + 1800_000));
      if (!closed && targets.length && at < claimed.nextRunAt && permittedTime(claimed, at) === at)
        await presets.update(claimed.id, (current) =>
          current === claimed ? { ...claimed, recheck: { at, targets } } : current,
        );
    } catch (error) {
      if (!closed)
        await presets.update(claimed.id, (current) =>
          current === claimed ? { ...claimed, error: gateway.redact(error) } : current,
        );
    } finally {
      if (!closed) {
        const finish = Date.now();
        await presets
          .update(claimed.id, (current) =>
            current?.nextRunAt === claimed.nextRunAt && claimed.nextRunAt <= finish
              ? { ...current, nextRunAt: nextRound(claimed, finish) }
              : current,
          )
          .finally(() => {
            monitorRunning = false;
          });
      } else monitorRunning = false;
    }
  }

  async function changeMonitor(body: {
    policy?: unknown;
    action?: string;
    settings?: RunSettings;
    base?: number;
    models?: string[];
    intervalMinutes?: number;
  }) {
    const action = body?.action;
    const converted = action === 'convert';
    if (action === 'save' || converted) {
      const cat = await catalog();
      if (catalogError) throw new RequestError(catalogError, 503);
      const ids = body.models;
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== 'string' || !cat.models.some((model) => model.id === id))
      )
        throw new RequestError('Select available models for account monitoring.', 400);
      const previous = presets.get(ACCOUNT_MONITOR_ID);
      if (converted && (ids.length !== 1 || !body.settings))
        throw new RequestError('Choose one model and detection settings.', 400);
      const selected = cat.models.filter((m) => ids.includes(m.id));
      const settings = readSettings(
        body.settings === undefined ? (previous?.config ?? defaultSettings) : body.settings,
        selected,
      );
      const policy = readPolicy(converted ? previous?.policy : (body.policy ?? previous?.policy));
      if (converted)
        policy.excluded = policy.excluded?.filter((key) => {
          try {
            return JSON.parse(key)[0] !== selected[0].provider;
          } catch {
            return true;
          }
        });
      const targets = monitorTargets(ids, cat.models, cat.accounts, policy.excluded);
      if (!targets.length)
        throw new RequestError('Select an available model from an API provider or a provider with active accounts.', 400);
      const draft = presetInput({
        name: 'Account monitoring',
        intervalMinutes:
          body.intervalMinutes === undefined
            ? converted
              ? DEFAULT_INTERVAL_MINUTES
              : (previous?.intervalMinutes ?? DEFAULT_INTERVAL_MINUTES)
            : body.intervalMinutes,
        config: { ...settings, targets: [] },
      });
      return presets.update(ACCOUNT_MONITOR_ID, (current) => {
        if (monitorRunning)
          throw new RequestError('Wait for the current round before editing.', 409);
        if (converted && (body.base !== (current?.savedAt ?? 0) || current !== previous))
          throw new RequestError('Schedule changed. Review it before replacing.', 409);
        const updated: Preset = {
          ...draft,
          savedAt: Math.max(Date.now(), (current?.savedAt ?? 0) + 1),
          id: ACCOUNT_MONITOR_ID,
          monitorModels: ids,
          policy,
          usage: current?.usage,
          lastAttemptAt: current?.lastAttemptAt,
          nextRunAt: null,
        };
        updated.nextRunAt =
          converted || current?.nextRunAt != null
            ? nextRound(updated, Date.now())
            : permittedTime(updated, Date.now());
        return updated;
      });
    }
    if (!['pause', 'resume', 'run'].includes(action ?? ''))
      throw new RequestError('Unknown account monitoring action.', 400);
    return presets.update(ACCOUNT_MONITOR_ID, (current) => {
      if (!current) throw new RequestError('Set up account monitoring first.', 404);
      if (action === 'run' && monitorRunning)
        throw new RequestError('Account monitoring is already running.', 409);
      if (action === 'run' && current.nextRunAt === null)
        throw new RequestError('Resume account monitoring first.', 409);
      if (action === 'resume' && current.nextRunAt !== null) return current;
      return {
        ...current,
        recheck: undefined,
        nextRunAt: action === 'pause' ? null : permittedTime(current, Date.now()),
        error: undefined,
      };
    });
  }

  const uiDir =
    opt.uiDir ||
    resolve(import.meta.dir, basename(import.meta.dir) === 'src' ? '../dist/ui' : 'ui');
  let server: ReturnType<typeof Bun.serve>;
  let initialized = Promise.resolve();
  try {
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: opt.port,
      idleTimeout: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const own = `127.0.0.1:${server.port}`;
        const host = req.headers.get('host');
        if (host !== own && host !== `localhost:${server.port}`)
          return new Response('Invalid host', { status: 403 });
        const origin = req.headers.get('origin');
        if (
          origin &&
          origin !== 'null' &&
          origin !== `http://${own}` &&
          origin !== `http://localhost:${server.port}`
        )
          return new Response('Invalid origin', { status: 403 });
        const cors: Record<string, string> = {
          'access-control-allow-origin': origin || '*',
          'access-control-allow-headers': 'Authorization, Content-Type',
          'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
          vary: 'Origin',
          'cache-control': 'no-store',
        };
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
        if (url.pathname === '/_fingerprint/health' && req.method === 'GET')
          return json(serviceIdentity(opt), 200, cors);
        await initialized;
        const api = url.pathname.startsWith('/api/');
        if (api && !equal(req.headers.get('authorization')?.replace(/^Bearer /, '') || '', token))
          return json({ error: 'Unauthorized' }, 401, cors);
        try {
          let response: Response;
          if (api) {
            const path = url.pathname;
            if (path === '/api/bootstrap' && req.method === 'GET') {
              const cat = await catalog();
              response = json({
                version: VERSION,
                retentionDays,
                monitorDraft: await local.draft(presets.get(ACCOUNT_MONITOR_ID)?.savedAt ?? 0),
                liveMeters: opt.demo ? undefined : gateway.liveMeters,
                demo: opt.demo,
                ...cat,
                jobs: store.list(),
                presets: presets.list(),
                historyRevision,
                requestsToday: budget.today(),
                monitorRunning,
                bank: bankInfo(),
                bankStatus: await bankStatus(),
                bankUpdate,
                localBank: Boolean(localSource),
                gateway: {
                  url: opt.gateway,
                  reachable: opt.demo || !catalogError,
                  ...(catalogError ? { error: catalogError } : {}),
                },
                headerPresets: liveHeaderPresets,
                ...(bankError ? { bankError } : {}),
              });
            } else if (path === '/api/models' && req.method === 'GET')
              response = json(await catalog());
            else if (path === '/api/jobs' && req.method === 'GET') response = json(store.list());
            else if (path === '/api/updates' && req.method === 'GET') {
              response = json({
                presets: presets.list(),
                historyRevision,
                requestsToday: budget.today(),
                monitorRunning,
                liveMeters: opt.demo ? undefined : gateway.liveMeters,
                ...(!catalogError && models.length ? { catalog: { models, accounts, groups } } : {}),
                ...(url.searchParams.get('since') === String(historyRevision)
                  ? {}
                  : { jobs: store.list() }),
              });
            } else if (path === '/api/monitor-draft' && req.method === 'POST') {
              await local.saveDraft(JSON.parse(await boundedText(req, 16384)));
              response = json({ ok: true });
            } else if (
              (path === '/api/backup' || path === '/api/restore') &&
              req.method === 'POST'
            ) {
              if (busy()) throw new RequestError('Wait for the current operation.', 409);
              managingData = true;
              try {
                if (path === '/api/backup') response = json(await local.backup(store, presets));
                else {
                  response = json(await local.restore(store, presets));
                  armSchedule();
                }
              } finally {
                managingData = false;
                historyRevision++;
              }
            } else if (path === '/api/retention' && req.method === 'POST') {
              if (busy() || monitorRunning)
                throw new RequestError('Wait for the running batch.', 409);
              managingData = true;
              try {
                const { days } = JSON.parse(await boundedText(req, 1024));
                await local.setRetention(days);
                retentionDays = days;
                await expireHistory();
                response = json({ days });
              } finally {
                managingData = false;
              }
            } else if (path === '/api/monitor' && req.method === 'POST') {
              if (managingData) throw new RequestError('Wait for the current operation.', 409);
              const monitor = await changeMonitor(JSON.parse(await boundedText(req, 16384)));
              armSchedule();
              response = json(monitor);
            } else if (path === '/api/jobs' && req.method === 'DELETE') {
              if (busy())
                return json(
                  { error: 'Wait for the current batch before clearing history.' },
                  409,
                  cors,
                );
              clearingHistory = true;
              try {
                await store.clear(true);
                await presets.update(ACCOUNT_MONITOR_ID, (p) =>
                  p?.recheck ? { ...p, recheck: undefined } : p,
                );
                armSchedule();
                response = json({ ok: true, kept: store.jobs.size });
              } finally {
                historyRevision++;
                clearingHistory = false;
              }
            } else if (path === '/api/jobs' && req.method === 'POST') {
              if (busy())
                return json({ error: 'A detection batch is already running.' }, 409, cors);
              creatingJob = true;
              try {
                await expireHistory();
                if (Number(req.headers.get('content-length') || 0) > 16384)
                  return json({ error: 'Request too large' }, 413, cors);
                const text = await boundedText(req, 16384);
                if (url.searchParams.get('scope') === 'all') {
                  return json(await runAll(JSON.parse(text)), 202, cors);
                }
                const config = JSON.parse(text) as RunRequest;
                const { headers, headerPreset } = resolveJobHeaders(
                  config.headers,
                  config.headerPreset,
                );
                const targeted = url.searchParams.get('targeted') === '1';
                response = json(
                  await queueJob(config, {
                    headers,
                    headerPreset,
                    round: targeted ? { id: uuid(), targeted } : undefined,
                  }),
                  202,
                );
              } finally {
                creatingJob = false;
              }
            } else if (path === '/api/bank/check' && req.method === 'POST') {
              await checkBankUpdate(url.searchParams.get('force') === '1');
              response = json({
                bank: bankInfo(),
                bankStatus: await bankStatus(),
                bankUpdate,
                checkAgainInMs:
                  opt.demo || localSource ? null : Math.max(0, nextBankCheckAt - Date.now()),
              });
            } else if (
              (path === '/api/bank/download' || path === '/api/reload-data') &&
              req.method === 'POST'
            ) {
              await checkBankUpdate(true, true);
              const error = bankUpdate.state === 'failed' ? bankUpdate.error : undefined;
              response = json(
                {
                  bank: bankInfo(),
                  bankStatus: await bankStatus(),
                  error,
                },
                error ? 503 : 200,
              );
            } else if (path === '/api/version-check' && req.method === 'GET') {
              response = json(await checkLatestVersion(VERSION));
            } else if (path === '/api/header-presets/sync' && req.method === 'POST') {
              const synced = await syncClientPresetVersions();
              liveHeaderPresets = synced.presets;
              response = json(synced);
            } else if (path === '/api/notify-test' && req.method === 'POST') {
              const body = JSON.parse(await boundedText(req, 4096)) as {
                url?: string;
                desktop?: boolean;
              } | null;
              if (body?.desktop) {
                const res = await sendDesktopNotification({
                  title: 'Magpie 模型指纹 · 桌面提醒测试',
                  body: '系统原生弹窗已就绪，检测发现异常时将在此提醒。',
                });
                response = json(res, res.ok ? 200 : 400);
              } else {
                const targetUrl = typeof body?.url === 'string' ? body.url.trim() : '';
                const res = await sendWebhook(targetUrl, {
                  title: 'Magpie 模型指纹 · 测试推送',
                  body: '这是一条来自 Magpie Model Fingerprint 的状态推送测试消息。',
                });
                response = json(res, res.ok ? 200 : 400);
              }
            } else if (path === '/api/codex-sync' && req.method === 'POST') {
              if (opt.demo) {
                response = json({ ok: true, changed: false });
              } else {
                const monPolicy = presets.get(ACCOUNT_MONITOR_ID)?.policy;
                const changed = await syncCodexOrder(accounts, undefined, undefined, {
                  quarantine: monPolicy?.quarantine,
                  quarantineHours: monPolicy?.quarantineHours,
                });
                response = json({ ok: true, changed });
              }
            } else if (path === '/api/codex-remark' && req.method === 'POST') {
              if (opt.demo) {
                response = json({ ok: false, error: '演示模式不支持修改本机备注。' }, 400);
              } else {
                const body = JSON.parse(await boundedText(req, 2048)) as {
                  account?: string;
                  remark?: string;
                } | null;
                if (!body?.account || typeof body.remark !== 'string')
                  throw new RequestError('Invalid remark request.', 400);
                const res = await setCodexCustomRemark(body.account, body.remark, accounts);
                if (res.ok) historyRevision++;
                response = json(res, res.ok ? 200 : 400);
              }
            } else if (path === '/api/monitor/exclude' && req.method === 'POST') {
              if (monitorRunning)
                throw new RequestError('Wait for the current round before editing.', 409);
              const body = JSON.parse(await boundedText(req, 4096)) as {
                key?: string;
                keys?: string[];
                excluded?: boolean;
              } | null;
              const targetKeys = Array.isArray(body?.keys)
                ? body.keys.filter((k): k is string => typeof k === 'string' && Boolean(k))
                : body?.key
                  ? [body.key]
                  : [];
              if (!targetKeys.length || typeof body?.excluded !== 'boolean')
                throw new RequestError('Invalid exclude request.', 400);
              const updated = await presets.update(ACCOUNT_MONITOR_ID, (current) => {
                if (!current) throw new RequestError('Set up account monitoring first.', 404);
                const prev = readPolicy(current.policy);
                const set = new Set(prev.excluded ?? []);
                for (const k of targetKeys) {
                  if (body.excluded) set.add(k);
                  else set.delete(k);
                }
                return {
                  ...current,
                  savedAt: Math.max(Date.now(), (current.savedAt ?? 0) + 1),
                  policy: { ...prev, excluded: [...set] },
                };
              });
              response = json(updated ?? { ok: false }, updated ? 200 : 404);
            } else if (
              /^\/api\/jobs\/[\w-]+\/results\/[\w-]+\/verdict$/.test(path) &&
              req.method === 'POST'
            ) {
              const [, , , jobId, , resultId] = path.split('/');
              if (managingData) throw new RequestError('Wait for the current operation.', 409);
              const input = JSON.parse(await boundedText(req, 1024)) as {
                status?: ManualVerdict | null;
              } | null;
              const status = input?.status;
              if (status !== null && (!status || !MANUAL_VERDICTS.includes(status)))
                throw new RequestError('Invalid account verdict.', 400);
              let editedTarget: { model: string; account?: string } | undefined;
              const job = await store.update(jobId, (current) => {
                if (!isTerminal(current) || active.has(current.id))
                  throw new RequestError(
                    'Wait for the batch to finish before changing a verdict.',
                    409,
                  );
                const result = current.results.find((target) => target.id === resultId);
                if (!result?.verdict) throw new RequestError('Account verdict not found.', 404);
                editedTarget = result.target;
                const { override, ...automatic } = result.verdict;
                // A manual normal label can override "recovering" even when this run matched.
                const nextStatus = status;
                if ((override?.status ?? null) === nextStatus) return current;
                const verdict = nextStatus
                  ? {
                      ...automatic,
                      override: { status: nextStatus, updatedAt: new Date().toISOString() },
                    }
                  : automatic;
                return {
                  ...current,
                  results: current.results.map((item) =>
                    item === result ? { ...item, verdict } : item,
                  ),
                };
              });
              if (!job) throw new RequestError('Job not found', 404);
              if (
                editedTarget?.account &&
                (status === 'normal' || status === 'degraded') &&
                !opt.demo
              ) {
                const provider = editedTarget.model.split('/')[0];
                await badges.setManual({ provider, id: editedTarget.account }, status, accounts);
                if (
                  opt.syncAliases &&
                  provider === 'codex' &&
                  /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(opt.gateway)
                ) {
                  await syncManualAlias(editedTarget.account, status, accounts);
                  const monPolicy = presets.get(ACCOUNT_MONITOR_ID)?.policy;
                  await syncCodexOrder(accounts, undefined, undefined, {
                    quarantine: monPolicy?.quarantine,
                    quarantineHours: monPolicy?.quarantineHours,
                  });
                }
              }
              historyRevision++;
              response = json(job);
            } else if (path === '/api/jobs/ack-all' && req.method === 'POST') {
              if (managingData) throw new RequestError('Wait for the current operation.', 409);
              let count = 0;
              for (const current of [...store.jobs.values()]) {
                if (current.alert !== 'unread') continue;
                const updated = await store.update(current.id, (item) =>
                  item.alert === 'unread' ? { ...item, alert: 'read' } : item,
                );
                if (updated) count++;
              }
              if (count > 0) historyRevision++;
              response = json({ ok: true, count });
            } else if (path === '/api/feedback' && req.method === 'GET') {
              const tickets = await feedbackStore.listPublic();
              response = json({
                configured: Boolean(feedbackUrl),
                appId: DEFAULT_FEEDBACK_APP_ID,
                issuesUrl: ISSUES_NEW_URL,
                submitTimeoutMs: opt.feedbackTimeoutMs ?? DEFAULT_FEEDBACK_SUBMIT_TIMEOUT_MS,
                tickets,
                summary: summarizePublicTickets(tickets),
              });
            } else if (path === '/api/feedback/sync' && req.method === 'POST') {
              const rawBody = await boundedText(req, 16 * 1024).catch(() => '');
              const body = (rawBody ? JSON.parse(rawBody) : {}) as { codes?: string[] };
              const allSaved = await feedbackStore.listAll();
              const filterSet =
                Array.isArray(body.codes) && body.codes.length
                  ? new Set(body.codes.filter((c): c is string => typeof c === 'string'))
                  : null;
              const queue = (filterSet ? allSaved.filter((t) => filterSet.has(t.code)) : allSaved).slice(
                0,
                30,
              );
              const failedCodes: string[] = [];
              if (feedbackUrl && queue.length) {
                const concurrency = Math.min(3, queue.length);
                let cursor = 0;
                await Promise.all(
                  Array.from({ length: concurrency }, async () => {
                    while (cursor < queue.length) {
                      const item = queue[cursor++];
                      try {
                        const detail = await remoteGetTicket(
                          feedbackUrl,
                          item.code,
                          item.token,
                          feedbackRemoteOpts,
                        );
                        await feedbackStore.applyRemoteDetail(item.code, detail);
                      } catch {
                        failedCodes.push(item.code);
                      }
                    }
                  }),
                );
              }
              const tickets = await feedbackStore.listPublic();
              response = json({
                configured: Boolean(feedbackUrl),
                tickets,
                summary: summarizePublicTickets(tickets),
                syncedAt: Date.now(),
                failedCodes,
              });
            } else if (path === '/api/feedback/preview' && req.method === 'POST') {
              const body = (JSON.parse(await boundedText(req, 16 * 1024)) ?? {}) as {
                source?: FeedbackSource;
                jobId?: string;
                resultId?: string;
                recentError?: string;
              };
              const lastJob = body.jobId
                ? store.jobs.get(body.jobId)
                : store.list().find((j) => isTerminal(j));
              const bank = bankInfo();
              const diagnostics = buildDiagnostics({
                version: VERSION,
                source: body.source === 'standalone' || body.source === 'web' ? body.source : 'magpie',
                gatewayReachable: opt.demo || !catalogError,
                bankBuiltAt: bank?.builtAt,
                bankModelCount: bank?.modelCount,
                lastJob,
                resultId: typeof body.resultId === 'string' ? body.resultId : undefined,
                recentError: typeof body.recentError === 'string' ? body.recentError : undefined,
              });
              response = json({ diagnostics });
            } else if (path === '/api/feedback' && req.method === 'POST') {
              if (!feedbackUrl) {
                throw new RequestError('反馈后台尚未配置，请先复制脱敏诊断包或前往 GitHub 提交 Issue。', 503);
              }
              const body = (JSON.parse(await boundedText(req, 128 * 1024)) ?? {}) as {
                kind?: FeedbackKind;
                source?: FeedbackSource;
                summary?: string;
                description?: string;
                contact?: string;
                includeDiagnostics?: boolean;
                consent?: boolean;
                jobId?: string;
                resultId?: string;
                recentError?: string;
              };
              if (!body.consent) throw new RequestError('Please confirm upload consent first.', 400);
              const kind: FeedbackKind =
                body.kind === 'false_positive' || body.kind === 'suggestion' ? body.kind : 'bug';
              const source: FeedbackSource =
                body.source === 'standalone' || body.source === 'web' ? body.source : 'magpie';
              const bank = bankInfo();
              const lastJob = body.jobId
                ? store.jobs.get(body.jobId)
                : store.list().find((j) => isTerminal(j));
              const diagnostics = body.includeDiagnostics
                ? buildDiagnostics({
                    version: VERSION,
                    source,
                    gatewayReachable: opt.demo || !catalogError,
                    bankBuiltAt: bank?.builtAt,
                    bankModelCount: bank?.modelCount,
                    lastJob,
                    resultId: typeof body.resultId === 'string' ? body.resultId : undefined,
                    recentError: typeof body.recentError === 'string' ? body.recentError : undefined,
                  })
                : undefined;
              const cleanSummary = scrubText(
                typeof body.summary === 'string' ? body.summary.trim() : '',
              ).slice(0, 120);
              const cleanDescription = scrubText(
                typeof body.description === 'string' ? body.description.trim() : '',
              ).slice(0, 4000);
              const created = await remoteSubmitFeedback(
                feedbackUrl,
                {
                  appId: DEFAULT_FEEDBACK_APP_ID,
                  kind,
                  source,
                  version: VERSION,
                  platform: `${process.platform}-${process.arch}`,
                  summary: cleanSummary,
                  description: cleanDescription,
                  contact: typeof body.contact === 'string' ? body.contact.trim().slice(0, 200) : '',
                  diagnostics,
                },
                feedbackRemoteOpts,
              );
              let saveWarning: string | undefined;
              try {
                await feedbackStore.add({
                  code: created.ticketCode,
                  token: created.token,
                  appId: created.appId,
                  kind,
                  status: created.status,
                  summary: cleanSummary,
                  description: cleanDescription,
                  createdAt: created.createdAt,
                  updatedAt: created.createdAt,
                  messageCount: 0,
                  authorReadAt: null,
                  authorLastSeen: 0,
                  lastSeen: 0,
                  unreadCount: 0,
                  fixedUnseen: false,
                  seenFixedUpdatedAt: 0,
                  lastSyncedAt: Date.now(),
                  cachedMessages: [],
                });
              } catch {
                saveWarning = '回执凭证本地保存失败，已记录回执码但无法自动拉取后续回复。';
              }
              response = json(
                {
                  ticketCode: created.ticketCode,
                  appId: created.appId,
                  status: created.status,
                  createdAt: created.createdAt,
                  ...(saveWarning ? { saveWarning } : {}),
                },
                201,
              );
            } else if (
              /^\/api\/feedback\/(FP-[A-Z0-9]{4}-[A-Z0-9]{4})(?:\/(reply|read|ack-progress))?$/.test(
                path,
              )
            ) {
              const fm = path.match(
                /^\/api\/feedback\/(FP-[A-Z0-9]{4}-[A-Z0-9]{4})(?:\/(reply|read|ack-progress))?$/,
              )!;
              const saved = await feedbackStore.get(fm[1]);
              if (!saved) throw new RequestError('Ticket not found locally.', 404);
              if (!fm[2] && req.method === 'GET') {
                if (!feedbackUrl) throw new RequestError('Feedback backend is not configured.', 503);
                try {
                  const detail = await remoteGetTicket(
                    feedbackUrl,
                    saved.code,
                    saved.token,
                    feedbackRemoteOpts,
                  );
                  const merged = await feedbackStore.applyRemoteDetail(saved.code, detail);
                  const effectiveLastSeen = merged?.lastSeen ?? detail.lastSeen ?? 0;
                  const effectiveUnread = merged?.unreadCount ?? detail.unreadCount ?? 0;
                  response = json({
                    ...detail,
                    lastSeen: effectiveLastSeen,
                    unreadCount: effectiveUnread,
                    fixedUnseen: merged?.fixedUnseen ?? false,
                    offline: false,
                  });
                } catch (err) {
                  // Offline fallback: return local cached ticket + messages without exposing token
                  response = json({
                    offline: true,
                    offlineError: gateway.redact(err),
                    ticket: {
                      code: saved.code,
                      appId: saved.appId ?? DEFAULT_FEEDBACK_APP_ID,
                      kind: saved.kind,
                      status: saved.status,
                      summary: saved.summary,
                      description: saved.description ?? '',
                      createdAt: saved.createdAt,
                      updatedAt: saved.updatedAt,
                    },
                    messages: saved.cachedMessages ?? [],
                    ...(saved.authorReadAt !== undefined ? { authorReadAt: saved.authorReadAt } : {}),
                    ...(saved.authorLastSeen !== undefined
                      ? { authorLastSeen: saved.authorLastSeen }
                      : {}),
                    lastSeen: saved.lastSeen ?? 0,
                    unreadCount: saved.unreadCount ?? 0,
                    attachmentsEnabled: Boolean(saved.attachmentsEnabled),
                    fixedUnseen: saved.fixedUnseen ?? false,
                  });
                }
              } else if (fm[2] === 'read' && req.method === 'POST') {
                if (!feedbackUrl) throw new RequestError('Feedback backend is not configured.', 503);
                const body = (JSON.parse(await boundedText(req, 4 * 1024)) ?? {}) as {
                  messageId?: number;
                };
                const messageId = body.messageId;
                if (typeof messageId !== 'number' || !Number.isSafeInteger(messageId) || messageId < 1) {
                  throw new RequestError('Invalid messageId.', 400);
                }
                let nextLastSeen = Math.max(saved.lastSeen ?? 0, messageId);
                try {
                  const res = await remoteMarkTicketRead(
                    feedbackUrl,
                    saved.code,
                    saved.token,
                    messageId,
                    feedbackRemoteOpts,
                  );
                  nextLastSeen = Math.max(nextLastSeen, res.lastSeen);
                } catch (err) {
                  // Legacy Echo without /read returns 404/405: still advance local read watermark cleanly
                  const msg = err instanceof Error ? err.message : '';
                  if (!/\b(404|405|Not found)\b/i.test(msg)) throw err;
                }
                const nextUnread = computeTicketUnread(saved.cachedMessages ?? [], nextLastSeen);
                await feedbackStore.patch(saved.code, {
                  lastSeen: nextLastSeen,
                  unreadCount: nextUnread,
                });
                const tickets = await feedbackStore.listPublic();
                response = json({
                  ok: true,
                  lastSeen: nextLastSeen,
                  unreadCount: nextUnread,
                  summary: summarizePublicTickets(tickets),
                });
              } else if (fm[2] === 'ack-progress' && req.method === 'POST') {
                const rawBody = await boundedText(req, 4 * 1024).catch(() => '');
                const body = (rawBody ? JSON.parse(rawBody) : {}) as { updatedAt?: number };
                const ackAt =
                  typeof body.updatedAt === 'number' && Number.isFinite(body.updatedAt)
                    ? body.updatedAt
                    : saved.updatedAt;
                await feedbackStore.patch(saved.code, {
                  fixedUnseen: false,
                  seenFixedUpdatedAt: Math.max(saved.seenFixedUpdatedAt ?? 0, ackAt),
                });
                const tickets = await feedbackStore.listPublic();
                response = json({
                  ok: true,
                  fixedUnseen: false,
                  summary: summarizePublicTickets(tickets),
                });
              } else if (fm[2] === 'reply' && req.method === 'POST') {
                if (!feedbackUrl) throw new RequestError('Feedback backend is not configured.', 503);
                const body = (JSON.parse(await boundedText(req, 16 * 1024)) ?? {}) as {
                  body?: string;
                };
                const cleanBody = scrubText(
                  typeof body.body === 'string' ? body.body.trim() : '',
                ).slice(0, 2000);
                if (!cleanBody) throw new RequestError('Reply body is required.', 400);
                const res = await remoteReplyTicket(
                  feedbackUrl,
                  saved.code,
                  saved.token,
                  cleanBody,
                  feedbackRemoteOpts,
                );
                const nextMsgs = [
                  ...(saved.cachedMessages ?? []),
                  {
                    ...(res.messageId !== undefined ? { id: res.messageId } : {}),
                    author: 'user' as const,
                    body: cleanBody,
                    created_at: res.createdAt,
                  },
                ];
                await feedbackStore.patch(saved.code, {
                  status: res.status,
                  updatedAt: res.createdAt,
                  messageCount: nextMsgs.length,
                  ...(res.messageId !== undefined ? { latestUserMessageId: res.messageId } : {}),
                  ...(res.status !== 'fixed' ? { fixedUnseen: false } : {}),
                  cachedMessages: nextMsgs,
                });
                response = json(res, 201);
              } else {
                response = json({ error: 'Not found' }, 404);
              }
            } else {
              const redrawMatch = path.match(
                /^\/api\/jobs\/([\w-]+)\/results\/([\w-]+)\/samples\/(\d+)\/redraw$/,
              );
              if (redrawMatch && req.method === 'POST') {
                if (busy())
                  return json({ error: 'A detection batch is already running.' }, 409, cors);
                const job = store.jobs.get(redrawMatch[1]);
                if (!job || !isTerminal(job))
                  return json({ error: 'Job not found or still running.' }, 404, cors);
                if (job.external)
                  return json({ error: 'External jobs cannot be redrawn without re-entering API key.' }, 400, cors);
                const targetResult = job.results.find((r) => r.id === redrawMatch[2]);
                const sampleIdx = Number(redrawMatch[3]);
                if (
                  !targetResult ||
                  targetResult.probeMethod ||
                  targetResult.steps ||
                  !Number.isInteger(sampleIdx) ||
                  sampleIdx < 0 ||
                  sampleIdx >= targetResult.samples.length
                )
                  return json({ error: 'Invalid sample target.' }, 400, cors);
                const engine = opt.demo ? undefined : await ensureDetector('cached');
                if (!opt.demo && !engine)
                  return json({ error: 'Reference data unavailable.' }, 503, cors);
                const [freshChallenge] = generateChallenges(1);
                const controller = new AbortController();
                const id = uuid();
                let finishTicket!: () => void;
                const done = new Promise<void>((resolve) => {
                  finishTicket = resolve;
                });
                const ticket: SampleTicket = {
                  job,
                  result: targetResult,
                  index: sampleIdx,
                  secret: randomBytes(32).toString('hex'),
                  controller,
                  used: false,
                  done,
                  finish: finishTicket,
                  headers: {},
                };
                tickets.set(id, ticket);
                try {
                  const prevOverride = targetResult.verdict?.override;
                  if (opt.demo) {
                    job.challenges[sampleIdx] = freshChallenge;
                    const count = freshChallenge.expected_count;
                    const nums = Array.from(
                      { length: count },
                      (_, n) => 1 + ((n * 149 + n * n * 19 + sampleIdx * 43 + Date.now() % 97) % 355),
                    );
                    targetResult.samples[sampleIdx] = {
                      state: 'complete',
                      text: nums.join(', '),
                      raw_text: nums.join(', '),
                      count,
                      expected_count: count,
                      first_byte_ms: 540,
                      response_model: targetResult.target.model.split('/')[1],
                      response_id: 'demo-redraw',
                      error: null,
                    };
                    targetResult.provenance[sampleIdx] = {
                      sentAt: Date.now() - 1800,
                      finishedAt: Date.now(),
                      session: `demo-redraw-${sampleIdx}`,
                      requestedModel: targetResult.target.model,
                      model: targetResult.target.model,
                      provider: targetResult.target.model.split('/')[0],
                    };
                    targetResult.state = 'completed';
                    targetResult.error = null;
                    targetResult.analysis = demoAnalysis(targetResult.target.model, false);
                  } else {
                    const nextSample = await requestSample(
                      {
                        baseUrl: `http://127.0.0.1:${transport.port}/sample/${id}/v1`,
                        apiKey: ticket.secret,
                        model: targetResult.target.model,
                        api: targetResult.api,
                        effort: job.config.effort,
                        serviceTier: job.config.serviceTier,
                        strict: job.config.strict,
                        count: 1,
                        parallel: 1,
                        stream: true,
                      },
                      freshChallenge,
                    );
                    job.challenges[sampleIdx] = freshChallenge;
                    targetResult.samples[sampleIdx] = nextSample;
                    if (ticket.used) await Promise.race([ticket.done, Bun.sleep(3500)]);
                    const scoreable = targetResult.samples.filter((s) =>
                      isScoreableSample(s, job.config.strict),
                    );
                    if (scoreable.length > 0 && engine) {
                      targetResult.analysis = engine.analyze(
                        scoreable.map((s) => ({
                          text: s.text,
                          expected_count: s.expected_count,
                        })),
                        { strict: job.config.strict },
                      );
                      if (targetResult.target.account) {
                        targetResult.sampleLeaders = computeSampleLeaders(
                          targetResult,
                          engine,
                          job.config.strict,
                        );
                      }
                    }
                    const mismatch = targetResult.provenance.some((p) => p?.mismatch);
                    const strictBad =
                      job.config.strict &&
                      targetResult.samples.some((s) => s.state !== 'complete');
                    targetResult.state =
                      mismatch ||
                      strictBad ||
                      targetResult.samples.some((s) => s.state === 'failed')
                        ? 'failed'
                        : 'completed';
                    targetResult.error = mismatch
                      ? 'Provider/model response does not match the requested target; result was not scored.'
                      : strictBad
                        ? 'Strict mode requires complete, untruncated samples.'
                        : (targetResult.samples.find((s) => s.error)?.error ?? null);
                  }
                  delete targetResult.verdict;
                  addAccountVerdicts(job);
                  const refreshedVerdict = (targetResult as TargetResult).verdict;
                  if (prevOverride && refreshedVerdict) {
                    refreshedVerdict.override = prevOverride;
                  }
                  job.state = job.results.some((r) => r.state === 'failed')
                    ? 'failed'
                    : job.results.some((r) => r.state === 'cancelled')
                      ? 'cancelled'
                      : 'completed';
                  await badges.record(job, accounts);
                  await store.save(job);
                  historyRevision++;
                  emit(job);
                  response = json(job);
                } finally {
                  tickets.delete(id);
                  ticket.finish();
                }
              } else {
              const m = path.match(/^\/api\/jobs\/([\w-]+)(?:\/(cancel|events|export|ack|protect))?$/);
              const job = m ? store.jobs.get(m[1]) : undefined;
              if (!job) return json({ error: 'Job not found' }, 404, cors);
              if (managingData && req.method !== 'GET')
                throw new RequestError('Wait for the current operation.', 409);
              if (m![2] === 'protect' && req.method === 'POST') {
                const body = JSON.parse(await boundedText(req, 512)) as { protected?: unknown };
                const flag = Boolean(body?.protected);
                const updated = await store.update(job.id, (current) => ({
                  ...current,
                  protected: flag || undefined,
                }));
                if (!updated) throw new RequestError('Job not found', 404);
                historyRevision++;
                response = json({ ok: true, protected: flag });
              } else if (m![2] === 'ack' && req.method === 'POST') {
                const updated = await store.update(job.id, (current) =>
                  current.alert === 'unread' ? { ...current, alert: 'read' } : current,
                );
                if (!updated) throw new RequestError('Job not found', 404);
                historyRevision++;
                response = json({ ok: true });
              } else if (m![2] === 'cancel' && req.method === 'POST') {
                active.get(job.id)?.abort(new Error('Cancelled by user'));
                response = json(job);
              } else if (m![2] === 'export' && req.method === 'GET') {
                const redact = url.searchParams.get('redact') === '1';
                const payload = redact ? redactJobForExport(job) : job;
                response = new Response(
                  JSON.stringify({ schema: 'magpie-fingerprint/v1', ...payload }, null, 2),
                  {
                    headers: {
                      'content-type': 'application/json',
                      'content-disposition': `attachment; filename="fingerprint-${job.id}${redact ? '-redacted' : ''}.json"`,
                    },
                  },
                );
              } else if (m![2] === 'events' && req.method === 'GET') {
                if ((listeners.get(job.id)?.size || 0) >= 6)
                  return json({ error: 'Too many event subscribers.' }, 429, cors);
                const encoder = new TextEncoder();
                let release = () => {};
                const stream = new ReadableStream<Uint8Array>({
                  start(out) {
                    let finished = false;
                    let beat: ReturnType<typeof setInterval> | undefined;
                    const send = (j: Job) => {
                      if (finished || ((out.desiredSize ?? 0) <= 0 && !isTerminal(j))) return;
                      try {
                        out.enqueue(
                          encoder.encode(`event: snapshot\ndata: ${JSON.stringify(j)}\n\n`),
                        );
                        if (isTerminal(j)) {
                          finished = true;
                          release();
                          out.close();
                        }
                      } catch {
                        finished = true;
                        release();
                      }
                    };
                    const set = listeners.get(job.id) || new Set();
                    set.add(send);
                    listeners.set(job.id, set);
                    release = () => {
                      if (beat) clearInterval(beat);
                      set.delete(send);
                      if (!set.size) listeners.delete(job.id);
                    };
                    beat = setInterval(() => {
                      if (!finished && (out.desiredSize ?? 0) > 0)
                        try {
                          out.enqueue(encoder.encode(': heartbeat\n\n'));
                        } catch {
                          finished = true;
                          release();
                        }
                    }, 15000);
                    req.signal.addEventListener(
                      'abort',
                      () => {
                        finished = true;
                        release();
                        try {
                          out.close();
                        } catch {}
                      },
                      { once: true },
                    );
                    send(job);
                  },
                  cancel() {
                    release();
                  },
                });
                response = new Response(stream, {
                  headers: {
                    'content-type': 'text/event-stream',
                    'x-accel-buffering': 'no',
                  },
                });
              } else if (!m![2] && req.method === 'GET') response = json(job);
              else if (!m![2] && req.method === 'DELETE') {
                if (active.has(job.id))
                  return json({ error: 'Cancel the running batch before deleting it.' }, 409, cors);
                await store.remove(job.id);
                historyRevision++;
                response = json({ ok: true });
              } else response = json({ error: 'Method not allowed' }, 405);
              }
            }
            for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
            return response;
          }
          if (req.method !== 'GET' && req.method !== 'HEAD')
            return new Response('Method not allowed', { status: 405 });
          if (url.pathname === '/' || url.pathname === '/index.html') {
            const uiOrigin = url.searchParams.get('uiOrigin');
            if (uiOrigin) {
              const parsed = new URL(uiOrigin);
              if (
                !['http:', 'https:'].includes(parsed.protocol) ||
                parsed.hostname.includes('*') ||
                parsed.origin !== uiOrigin
              )
                throw new Error('Invalid UI origin.');
            }
            // This document's own origins, named: in magpie's frame the
            // document is sandboxed to an opaque origin, and WebKitGTK
            // (magpie's Linux window) then matches nothing to 'self', so
            // a policy of 'self' alone loads no script, style or image
            // there and the page stays blank.
            const ownSources = [
              ...new Set([`http://${host}`, ...(uiOrigin ? [uiOrigin] : [])]),
            ].join(' ');
            let html =
              opt.embeddedUi?.['/index.html']?.content ??
              (await readFile(join(uiDir, 'index.html'), 'utf8').catch(
                () =>
                  '<!doctype html><title>Build required</title><p>Run bun run build to create the Fingerprint interface.</p>',
              ));
            const boot = JSON.stringify({
              token,
              initialProvider: url.searchParams.get('provider') || '',
              theme: url.searchParams.get('theme') || '',
              lang: url.searchParams.get('lang') || '',
            }).replaceAll('<', '\\u003c');
            const nonce = randomBytes(16).toString('base64');
            html = html.replace(
              '</head>',
              `<script nonce="${nonce}">window.__FINGERPRINT__=${boot}</script></head>`,
            );
            return new Response(html, {
              headers: {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-store',
                'referrer-policy': 'no-referrer',
                'x-content-type-options': 'nosniff',
                // Opaque sandbox origins cannot reliably match 'self'. The
                // launcher supplies the HTTP(S) origin of Magpie's proxy;
                // it affects this document's CSP only, never API admission.
                'content-security-policy': `default-src 'self' ${ownSources}; connect-src 'self' ${ownSources}; script-src 'self' ${ownSources} 'nonce-${nonce}'; style-src 'self' ${ownSources} 'unsafe-inline'; img-src 'self' ${ownSources} data:; object-src 'none'; base-uri 'none'; form-action 'none'`,
              },
            });
          }
          const decoded = decodeURIComponent(url.pathname);
          const embeddedAsset = opt.embeddedUi?.[decoded];
          if (embeddedAsset) {
            const payload = embeddedAsset.base64
              ? Buffer.from(embeddedAsset.content, 'base64')
              : embeddedAsset.content;
            return new Response(payload, {
              headers: {
                'content-type': embeddedAsset.mime,
                'access-control-allow-origin': '*',
                'x-content-type-options': 'nosniff',
              },
            });
          }
          const file = resolve(uiDir, `.${decoded}`);
          // inside uiDir by the system's own separator: on Windows resolve
          // gives back slashes, and a check for "/" refused every asset
          const inside = relative(resolve(uiDir), file);
          if (!inside || inside.startsWith('..') || isAbsolute(inside) || decoded.includes('..'))
            return new Response('Not found', { status: 404 });
          const asset = Bun.file(file);
          if (!(await asset.exists())) return new Response('Not found', { status: 404 });
          const mime: Record<string, string> = {
            '.js': 'text/javascript',
            '.css': 'text/css',
            '.svg': 'image/svg+xml',
            '.png': 'image/png',
            '.woff2': 'font/woff2',
          };
          return new Response(asset, {
            headers: {
              'content-type': mime[extname(file)] || 'application/octet-stream',
              'access-control-allow-origin': '*',
              'x-content-type-options': 'nosniff',
            },
          });
        } catch (e) {
          return json(
            {
              error: gateway.redact(e),
              ...(e instanceof FeedbackNetworkError ? { code: `echo_${e.kind}` } : {}),
            },
            e instanceof BodyTooLargeError
              ? 413
              : e instanceof RequestError || e instanceof FeedbackNetworkError
                ? e.status
                : 400,
            cors,
          );
        }
      },
    });
  } catch (e) {
    transport.stop(true);
    throw e;
  }
  initialized = (async () => {
    // Only the process that owns the listening port may repair persisted jobs.
    const firstDemoLoad =
      opt.demo &&
      !(await access(store.dir).then(
        () => true,
        () => false,
      ));
    await store.load();
    await budget.load();
    await badges.load();
    retentionDays = await local.retention();
    await expireHistory();
    await presets.load();
    if (firstDemoLoad) {
      const job = demoHistory();
      addAccountVerdicts(job);
      await store.save(job);
      store.jobs.set(job.id, job);
    }
  })();
  try {
    await initialized;
  } catch (error) {
    server.stop(true);
    transport.stop(true);
    throw error;
  }
  armSchedule();
  return {
    port: server.port,
    demo: opt.demo,
    async close() {
      if (closed) return;
      closed = true;
      clearTimeout(scheduleTimer);
      for (const c of active.values()) c.abort(new Error('Plugin service stopped'));
      await scheduleAttempt;
      await manualRound;
      while (active.size || creatingJob || clearingHistory) await Bun.sleep(20);
      await store.flush();
      await presets.flush();
      await badges.flush();
      server.stop(true);
      transport.stop(true);
    },
  };
}
