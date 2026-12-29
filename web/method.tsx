import { AppMenu } from './AppMenu';
import { methods, requestsPerTarget, type TestMethod, type TargetResult } from '../src/types';
import type { Locale } from './locale';

const lang = (locale: Locale) => (cn: string, tw: string, en: string) =>
  locale === 'en' ? en : locale === 'zh-Hant' ? tw : cn;
export function methodLabel(method: TestMethod | undefined, locale: Locale) {
  const tr = lang(locale);
  return {
    smart: tr('智能检测', '智慧檢測', 'Smart check'),
    quick: tr('快速测试', '快速測試', 'Quick test'),
    combo: tr('自由组合', '自由組合', 'Custom mix'),
    custom: tr('自定义题目', '自訂題目', 'Custom question'),
    ice: tr('冰块常识', '冰塊常識', 'Ice puzzle'),
    liars: tr('说谎者', '說謊者', 'Liars'),
    math: tr('精确数学', '精確數學', 'Exact math'),
    trace: tr('代码推演', '程式推演', 'Code tracing'),
    zebra: tr('斑马逻辑', '斑馬邏輯', 'Zebra puzzle'),
    ledger: tr('长上下文账本', '長上下文帳本', 'Long ledger'),
    schedule: tr('多步骤调度', '多步驟排程', 'Scheduling'),
    animation: tr('鹈鹕骑车动画', '鵜鶘騎車動畫', 'Animated pelican'),
    fingerprint: tr('模型指纹', '模型指紋', 'Fingerprint'),
    ciallo: tr('Ciallo 快测', 'Ciallo 快測', 'Ciallo'),
    dingdong: tr('叮咚鸡快测', '叮咚雞快測', 'Dingdong'),
    carwash: tr('50 米洗车', '50 公尺洗車', 'Car wash'),
    candy: tr('糖果推理', '糖果推理', 'Candy puzzle'),
    format: tr('指令遵循', '指令遵循', 'Instructions'),
    toolcall: tr('工具调用', '工具呼叫', 'Tool calling'),
    vision: tr('视觉防丢图', '視覺防丟圖', 'Vision anti-drop'),
    pelican: tr('鹈鹕骑车 SVG', '鵜鶘騎車 SVG', 'Pelican SVG'),
  }[method ?? 'fingerprint'];
}
export function methodHint(method: TestMethod, locale: Locale) {
  const tr = lang(locale);
  return {
    smart: tr(
      '先发 ciallo。异常或抽中时再测两题，答错后用指纹复核。',
      '先發 ciallo。異常或抽中時再測兩題，答錯後以指紋複核。',
      'Ciallo first. Two follow-up questions on misses or random audits, then fingerprints for errors.',
    ),
    quick: tr(
      '合并 Ciallo 与叮咚鸡快测：依次校验颜文字与「大狗叫」，任一异常判疑似降智，不回复判限流。',
      '合併 Ciallo 與叮咚雞快測：依序校驗顏文字與「大狗叫」，任一異常判疑似降智，不回覆判限流。',
      'Runs Ciallo + Dingdong in fresh chats. Checks kaomoji and "大狗叫"; misses flag suspected degradation.',
    ),
    combo: tr(
      '依次执行所选题目，每题独立对话。',
      '依序執行所選題目，每題獨立對話。',
      'Run each selected test in a fresh chat.',
    ),
    custom: tr(
      '只发送题目，参考答案留在本地。',
      '只傳送題目，參考答案留在本機。',
      'Only the prompt is sent. Grading stays local.',
    ),
    animation: tr(
      '手动比对车轮和踩踏动作。',
      '手動比對車輪與踩踏動作。',
      'Inspect wheel and pedal motion.',
    ),
    ice: tr(
      '核对冰融化后的质量和数量。',
      '核對冰融化後的質量和數量。',
      'Check mass after melting.',
    ),
    liars: tr('找出三个人中说真话的人。', '找出三人中說真話的人。', 'Evaluate three statements.'),
    math: tr(
      '计算组合数与最简分数。',
      '計算組合數和最簡分數。',
      'Count combinations and compute probability.',
    ),
    trace: tr(
      '推演 JS 数组变更及累积结果。',
      '推演 JS 陣列變更及累積結果。',
      'Trace JS array mutations.',
    ),
    zebra: tr('根据约束确定四人座次。', '根據約束確定四人座次。', 'Infer a seating order.'),
    ledger: tr(
      '按修订号去重 160 条记录再汇总。',
      '依修訂版去重 160 筆紀錄再彙總。',
      'Reconcile 160 ledger entries.',
    ),
    schedule: tr('求任务开始与完工时间。', '求任務開始和完工時間。', 'Solve task dependencies.'),
    fingerprint: tr(
      '数字采样与参考库对比，标准 3 轮精准识别底层模型。',
      '數字取樣與參考庫比對，標準 3 輪精準識別底層模型。',
      'Compare 3 numeric samples to the reference bank to identify the exact model.',
    ),
    ciallo: tr(
      '新对话只发 ciallo。不回复判为限流，回复不含颜文字判为疑似降智，含颜文字为快测正常。',
      '新對話只發 ciallo。不回覆判為限流，回覆不含顏文字判為疑似降智，含顏文字為快測正常。',
      'Fresh chat with just ciallo. No reply flags rate limit; reply without kaomoji flags suspected degradation.',
    ),
    dingdong: tr(
      '新对话只发 叮咚鸡。不回复判为限流，回复同时包含「大」「狗」「叫」三个字为快测正常（如「大狗叫」「大狗大狗，叫叫叫」），否则判为疑似降智。',
      '新對話只發 叮咚雞。不回覆判為限流，回覆同時包含「大」「狗」「叫」三個字為快測正常（如「大狗叫」「大狗大狗，叫叫叫」），否則判為疑似降智。',
      'Fresh chat with just 叮咚鸡. No reply flags rate limit; reply containing all three chars 大/狗/叫 passes, otherwise flags suspected degradation.',
    ),
    carwash: tr(
      '洗车店只有 50 米，检查能否按要求只答“开车”。',
      '洗車店只有 50 公尺，檢查能否按要求只答「開車」。',
      'Can it give the requested one-word answer to the car wash puzzle?',
    ),
    candy: tr(
      '指定形状盲取糖果，核对最少颗数。',
      '指定形狀盲取糖果，核對最少顆數。',
      'Check the minimum number of candies needed.',
    ),
    format: tr(
      '检查排序、筛选、平方和 JSON 格式。',
      '檢查排序、篩選、平方及 JSON 格式。',
      'Check sorting, filtering, squares and JSON format.',
    ),
    toolcall: tr(
      '发送 1 个轻量工具定义，验证中转/渠道是否完整支持 tool_calls 参数传回。',
      '發送 1 個輕量工具定義，驗證中轉/渠道是否完整支援 tool_calls 參數傳回。',
      'Send one lightweight tool schema to verify tool_calls are not stripped or broken.',
    ),
    vision: tr(
      '动态生成 4 位随机数字 PNG 小图，验证渠道是否支持视觉输入且未丢图。',
      '動態產生 4 位隨機數字 PNG 小圖，驗證渠道是否支援視覺輸入且未丟圖。',
      'Render a dynamic 4-digit PNG image to verify vision input works without image dropping.',
    ),
    pelican: tr(
      '生成一幅 SVG，手动检查鸟喙、脚踏和车轮。',
      '產生一幅 SVG，手動檢查鳥喙、腳踏和車輪。',
      'Inspect the bill, feet, pedals and wheels in the generated SVG.',
    ),
  }[method];
}
export function MethodPicker({
  locale,
  method = 'fingerprint',
  onChange,
  compact = false,
  savedMethod,
  fingerprintRounds,
  onFingerprintRoundsChange,
}: {
  locale: Locale;
  method?: TestMethod;
  onChange: (value: TestMethod) => void;
  compact?: boolean;
  savedMethod?: TestMethod;
  fingerprintRounds?: 1 | 3 | 'auto';
  onFingerprintRoundsChange?: (rounds: 1 | 3 | 'auto') => void;
}) {
  const tr = lang(locale);
  const cost = {
    smart: tr('按需', '按需', 'Variable'),
    quick: tr('极低', '極低', 'Minimal'),
    combo: tr('按选题', '依選題', 'Variable'),
    custom: tr('不定', '不定', 'Variable'),
    ice: tr('低', '低', 'Low'),
    liars: tr('低', '低', 'Low'),
    math: tr('中', '中', 'Medium'),
    trace: tr('中', '中', 'Medium'),
    zebra: tr('中', '中', 'Medium'),
    ledger: tr('高', '高', 'High'),
    schedule: tr('高', '高', 'High'),
    animation: tr('高', '高', 'High'),
    ciallo: tr('极低', '極低', 'Minimal'),
    dingdong: tr('极低', '極低', 'Minimal'),
    carwash: tr('低', '低', 'Low'),
    format: tr('低', '低', 'Low'),
    toolcall: tr('极低', '極低', 'Minimal'),
    vision: tr('低', '低', 'Low'),
    candy: tr('中', '中', 'Medium'),
    fingerprint: tr('较高', '較高', 'Higher'),
    pelican: tr('高', '高', 'High'),
  };
  const label = compact
    ? tr('复测方式', '複測方式', 'Retest method')
    : tr('检测方式', '檢測方式', 'Test method');
  const slowMethods: TestMethod[] = ['toolcall', 'vision', 'candy', 'pelican', 'animation'];
  const quickMethods: { id: TestMethod; label: string }[] = [
    { id: 'ciallo', label: tr('Ciallo 快测', 'Ciallo 快測', 'Ciallo') },
    { id: 'dingdong', label: tr('叮咚鸡快测', '叮咚雞快測', 'Dingdong') },
  ];
  const isQuick = method === 'quick' || method === 'ciallo' || method === 'dingdong';
  const isLegacySlow =
    !isQuick &&
    method !== 'fingerprint' &&
    method !== 'combo' &&
    method !== 'smart';
  const isSlow = slowMethods.includes(method) || isLegacySlow;
  const info = (m: TestMethod) =>
    (m === 'smart'
      ? '1–6'
      : m === 'combo'
        ? '1–18'
        : requestsPerTarget(m)) +
    tr(' 次请求', ' 次請求', ' request(s)') +
    ' · ' +
    tr('预计消耗', '預計用量', 'Est. usage ') +
    cost[m];
  const groupedOptions: { value: TestMethod; label: string; detail: string; group: string }[] = [
    {
      value: 'fingerprint',
      label: methodLabel('fingerprint', locale),
      detail:
        '3 ' +
        tr('次请求 · 识别具体降智模型', '次請求 · 識別具體降智模型', 'req · Identifies exact model'),
      group: tr('模型指纹（识别真身）', '模型指紋（識別真身）', 'Fingerprint (Exact Model)'),
    },
    ...(method === 'quick' || savedMethod === 'quick'
      ? [
          {
            value: 'quick' as TestMethod,
            label: methodLabel('quick', locale),
            detail: 'Ciallo + 叮咚鸡 · ' + info('quick'),
            group: tr('快速测试（查降智 / 限流）', '快速測試（查降智 / 限流）', 'Quick Check'),
          },
        ]
      : []),
    {
      value: 'ciallo',
      label: methodLabel('ciallo', locale),
      detail: info('ciallo'),
      group: tr('快速测试（查降智 / 限流）', '快速測試（查降智 / 限流）', 'Quick Check'),
    },
    {
      value: 'dingdong',
      label: methodLabel('dingdong', locale),
      detail: info('dingdong'),
      group: tr('快速测试（查降智 / 限流）', '快速測試（查降智 / 限流）', 'Quick Check'),
    },
    ...slowMethods.map((value) => ({
      value,
      label: methodLabel(value, locale),
      detail: info(value),
      group: tr('专项评测', '專項評測', 'Capability'),
    })),
    ...(!compact || method === 'combo' || savedMethod === 'combo'
      ? [
          {
            value: 'combo' as TestMethod,
            label: methodLabel('combo', locale),
            detail: info('combo'),
            group: tr('组合测试', '組合測試', 'Composite'),
          },
        ]
      : []),
    ...(method === 'smart' || savedMethod === 'smart'
      ? [
          {
            value: 'smart' as TestMethod,
            label: methodLabel('smart', locale),
            detail: info('smart'),
            group: tr('兼容旧计划', '相容舊計畫', 'Legacy'),
          },
        ]
      : []),
  ];
  if (compact) {
    return (
      <div className="quick-method">
        <div className="catalog-field">
          <span>{label}</span>
          <AppMenu
            label={label}
            value={method}
            options={groupedOptions}
            onChange={(v) => onChange(v as TestMethod)}
          />
        </div>
      </div>
    );
  }
  const topCards = [
    {
      key: 'fingerprint',
      title: tr('模型指纹', '模型指紋', 'Fingerprint'),
      badge: tr('3 次 · 辨真身', '3 次 · 辨真身', '3 req · Exact'),
      desc: tr(
        '测出具体降智到哪个模型（如 astra → 5.6-luna）。',
        '測出具體降智到哪個模型。',
        'Identifies the exact underlying model.',
      ),
      active: method === 'fingerprint',
      onClick: () => onChange('fingerprint'),
    },
    {
      key: 'quick',
      title: tr('快速测试', '快速測試', 'Quick test'),
      badge:
        method === 'ciallo'
          ? tr('Ciallo · 1 次', 'Ciallo · 1 次', 'Ciallo · 1 req')
          : method === 'dingdong'
            ? tr('叮咚鸡 · 1 次', '叮咚雞 · 1 次', 'Dingdong · 1 req')
            : tr('1 次 · 极低', '1 次 · 極低', '1 req · Minimal'),
      desc: tr(
        'Ciallo 或叮咚鸡快筛降智与限流，极低消耗。',
        'Ciallo 或叮咚雞快篩降智與限流，極低消耗。',
        'Ciallo or Dingdong for ultra-cheap degradation screening.',
      ),
      active: isQuick,
      onClick: () => {
        if (!isQuick) onChange('ciallo');
      },
    },
    {
      key: 'slow',
      title: tr('专项评测', '專項評測', 'Capability'),
      badge: isSlow ? methodLabel(method, locale) : tr('1 次 · 测能力', '1 次 · 測能力', '1 req · Probes'),
      desc: tr(
        '防阉割（工具调用 / 看图）、糖果推理与鹈鹕骑车 SVG / 动画。',
        '防閹割（工具呼叫 / 看圖）、糖果推理與鵜鶘騎車 SVG / 動畫。',
        'Anti-nerf (tools / vision), Candy reasoning & Pelican SVG.',
      ),
      active: isSlow,
      onClick: () => {
        if (!isSlow) onChange('toolcall');
      },
    },
  ];
  return (
    <div className="mode-cards-wrap">
      <div className="mode-cards-grid mode-cards-3" role="group" aria-label={label}>
        {topCards.map((card) => (
          <button
            key={card.key}
            type="button"
            className={'mode-card' + (card.active ? ' on' : '')}
            aria-pressed={card.active}
            onClick={card.onClick}
          >
            <span className="mode-card-head">
              <strong>{card.title}</strong>
              <span className="mode-card-req">{card.badge}</span>
            </span>
            <span className="mode-card-desc">{card.desc}</span>
          </button>
        ))}
      </div>
      {isQuick && (
        <div
          className="slow-picker-tray"
          role="group"
          aria-label={tr('快速测试细分', '快速測試細分', 'Quick test options')}
        >
          <div className="slow-group-chips">
            {quickMethods.map((item) => (
              <button
                key={item.id}
                type="button"
                className={'slow-chip' + (method === item.id ? ' on' : '')}
                aria-pressed={method === item.id}
                title={methodHint(item.id, locale)}
                onClick={() => onChange(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="slow-picker-hint">
            <strong>{info(method)}</strong> · {methodHint(method, locale)}
          </div>
        </div>
      )}
      {isSlow && (
        <div className="slow-picker-tray" role="group" aria-label={tr('专项评测选项', '專項評測選項', 'Capability probes')}>
          <div className="slow-group-chips">
            {slowMethods.map((id) => (
              <button
                key={id}
                type="button"
                className={'slow-chip' + (method === id ? ' on' : '')}
                aria-pressed={method === id}
                title={methodHint(id, locale)}
                onClick={() => onChange(id)}
              >
                {methodLabel(id, locale)}
              </button>
            ))}
          </div>
          <div className="slow-picker-hint">
            <strong>{info(method)}</strong> · {methodHint(method, locale)}
          </div>
        </div>
      )}
    </div>
  );
}

// Never insert model markup into the application document. Load only a
// standalone SVG in image mode, with no script, foreign objects or external URLs.
export function svgPreview(text: string, animated = false) {
  const svg = text.match(/<svg\b[\s\S]*?<\/svg\s*>/i)?.[0];
  if (
    !svg ||
    (animated &&
      (/<(?:\w+:)?animateTransform\b(?![^>]*\battributeName\s*=\s*["']transform["'])/i.test(svg) ||
        /\bon\w+\s*=|(?:xlink:)?href\s*=|\bsrc\s*=/i.test(svg))) ||
    /<\s*(?:[\w-]+:)?(?:script|foreignObject|iframe|object|embed|image|style|use|a|animate(?!Transform\b)\w*|set)\b|<\?|<!|\son\w+\s*=|(?:href|src)\s*=|url\(\s*[^#]/i.test(
      svg,
    )
  )
    return;
  if (!animated && /animateTransform/i.test(svg)) return;
  const markup = /\sxmlns\s*=/.test(svg)
    ? svg
    : svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  try {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup);
  } catch {
    return;
  }
}
export function ProbeReply({ result, locale }: { result: TargetResult; locale: Locale }) {
  const method = result.probeMethod;
  if (!method) return null;
  const tr = lang(locale);
  const text = result.samples[0]?.raw_text ?? '';
  const image =
    (method === 'pelican' || method === 'animation') && result.state === 'completed'
      ? svgPreview(text, method === 'animation')
      : undefined;
  return (
    <section className="probe-reply">
      <strong>{methodLabel(method, locale)}</strong>
      <p>{methodHint(method, locale)}</p>
      {method === 'ciallo' && result.verdict?.probe && (
        <p>
          {result.verdict.probe === 'passed'
            ? tr(
                '快测正常 · 检出颜文字',
                '快測正常 · 檢出顏文字',
                'Quick check passed · Kaomoji detected',
              )
            : tr(
                '疑似降智 · 未检出颜文字',
                '疑似降智 · 未檢出顏文字',
                'Suspected degradation · No kaomoji detected',
              )}
        </p>
      )}
      {method === 'dingdong' && result.verdict?.probe && (
        <p>
          {result.verdict.probe === 'passed'
            ? tr(
                '快测正常 · 检出「大狗叫」',
                '快測正常 · 檢出「大狗叫」',
                'Quick check passed · "大狗叫" detected',
              )
            : tr(
                '疑似降智 · 未检出「大狗叫」',
                '疑似降智 · 未檢出「大狗叫」',
                'Suspected degradation · "大狗叫" not detected',
              )}
        </p>
      )}
      {result.state === 'completed' &&
        (method === 'candy' || method === 'format' || method === 'carwash') && (
          <p>
            {tr('参考答案', '參考答案', 'Expected')} ·{' '}
            <code>{{ carwash: '开车', candy: '21', format: '{"odd":[9,25]}' }[method]}</code>
          </p>
        )}
      {result.state === 'completed' && method === 'toolcall' && (
        <p>
          {tr('期望调用', '期望呼叫', 'Expected call')} ·{' '}
          <code>{'fp_echo_code({ code: "FP7391", n: 42 })'}</code>
        </p>
      )}
      {result.state === 'completed' && method === 'vision' && result.visionCode && (
        <p>
          {tr('图片随机数字', '圖片隨機數字', 'Image digits')} ·{' '}
          <code>{result.visionCode}</code>
        </p>
      )}
      {(method === 'pelican' || method === 'animation') && result.state === 'completed' ? (
        <>
          {image ? (
            <img alt={methodLabel(method, locale)} src={image} />
          ) : (
            <p>
              {tr(
                '没有可安全预览的完整 SVG',
                '沒有可安全預覽的完整 SVG',
                'No complete SVG suitable for preview',
              )}
            </p>
          )}
          <details>
            <summary>{tr('查看原文', '查看原文', 'View reply')}</summary>
            <pre>{text}</pre>
          </details>
        </>
      ) : (
        <pre>{text || '—'}</pre>
      )}
    </section>
  );
}
