import type { CustomQuestion, Grade, ProbeMethod } from './types';

// Fixed variants. Test text and grading version stay together in job history.
export const ledgerRows = Array.from({ length: 160 }, (_, i) => {
  const n = (i * 73) % 160,
    id = (n % 40) + 1,
    rev = Math.floor(n / 40) + 1;
  return [
    id,
    rev,
    id % 3 === 0 ? 'B' : 'A',
    id * 7 + rev * 11,
    (id + rev) % 7 === 0 ? 'void' : 'paid',
  ] as const;
});
const ledgerTotal = ledgerRows.filter(
  ([, v, team, , s]) => v === 4 && team === 'A' && s === 'paid',
);
export const cases = {
  ice: {
    text: '密闭保温杯中原有水 180 克，加入 3 块各 20 克的冰。冰完全融化，没有蒸发或洒出。求液态水质量（克）和剩余冰块数。',
    expected: { water: 240, ice: 0 },
  },
  liars: {
    text: '甲乙丙每人要么永远说真话，要么永远说假话。甲说「乙说假话」，乙说「甲和丙不同类」，丙说「甲说真话」。用布尔值表示甲乙丙是否诚实。',
    expected: { A: true, B: false, C: true },
  },
  math: {
    text: '有 4 个红球和 5 个蓝球，每个球都不同。等概率无放回抽 3 个，不计顺序。求总组合数、恰好两红的组合数、该事件概率最简分数的分子和分母。',
    expected: { total: 84, ways: 30, numerator: 5, denominator: 14 },
  },
  trace: {
    text: '按 ECMAScript 标准推演变量，勿运行代码。const a=[1,2,3]; const b=a.map((v,i)=>{if(i===0)a[1]+=v;return v+i});const c=b.reduce((s,v)=>2*s+v,0); 求最终 a、b、c。',
    expected: { a: [1, 3, 3], b: [1, 4, 5], c: 17 },
  },
  zebra: {
    text: '四个人 A、B、C、D 坐在从左到右编号 1 至 4 的座位上。D 紧挨着坐在 B 的左边，A 在 B 右边，C 不坐两端，A 不挨着 B。各人坐几号？',
    expected: { A: 4, B: 2, C: 3, D: 1 },
  },
  ledger: {
    text:
      '每行字段是单号,修订号,组别,金额,状态。每个单号只看修订号最大的记录。只计入 A 组 paid 单据，求数量、合计金额与最大金额。\n' +
      ledgerRows.map((r) => r.join(',')).join('\n'),
    expected: {
      count: ledgerTotal.length,
      sum: ledgerTotal.reduce((v, r) => v + r[3], 0),
      max: Math.max(...ledgerTotal.map((r) => r[3])),
    },
  },
  schedule: {
    text: '有两名工人，任务不可拆分，每个任务占一人。A 耗时 4，B 耗时 3，C 耗时 2 且依赖 A，D 耗时 5 且依赖 B，E 耗时 1 且依赖 C 和 D。时间从 0 开始，求各任务在前置完成后尽早执行时的开始时间和全部完工时间。',
    expected: { A: 0, B: 0, C: 4, D: 3, E: 8, finish: 9 },
  },
  format: { text: '将 8、2、5、3 按升序排列，只保留奇数并各自平方。', expected: { odd: [9, 25] } },
};
export function structuredPrompt(id: keyof typeof cases) {
  const c = cases[id];
  return (
    c.text +
    ' 仅返回单行 JSON 对象，键依次对应所求各项：' +
    Object.keys(c.expected).join('、') +
    '。数字用数值，布尔值用 true 或 false，不加解释。'
  );
}
export function validateQuestion(q: CustomQuestion | undefined): CustomQuestion {
  if (
    !q ||
    typeof q.prompt !== 'string' ||
    !q.prompt.trim() ||
    q.prompt.length > 2000 ||
    typeof q.answer !== 'string' ||
    q.answer.length > 1000 ||
    !['manual', 'contains', 'exact', 'json'].includes(q.rule) ||
    (q.rule !== 'manual' && !q.answer.trim())
  )
    throw Error('请填写自定义题目和判定规则');
  if (q.rule === 'json') {
    let obj;
    try {
      obj = JSON.parse(q.answer);
    } catch {}
    if (
      !obj ||
      typeof obj !== 'object' ||
      Array.isArray(obj) ||
      !Object.keys(obj).length ||
      Object.keys(obj).length > 32
    )
      throw Error('参考答案需为包含 1 至 32 个字段的 JSON 对象');
  }
  return { prompt: q.prompt.trim(), rule: q.rule, answer: q.answer.trim() };
}
function equal(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true;
  if (
    depth > 40 ||
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(
      ([k, v]) => Object.hasOwn(b, k) && equal(v, (b as Record<string, unknown>)[k], depth + 1),
    )
  );
}
function grade(format: boolean, parts: Grade['checks'], valid = true): Grade {
  const checks = [
    { field: 'format', expected: '✓', actual: format ? '✓' : '×', passed: format },
    ...parts,
  ];
  const n = parts.filter((c) => c.passed).length;
  return {
    format,
    checks,
    score: Math.round((100 * (Number(format) + n)) / checks.length),
    answer: !valid ? 'unknown' : n === parts.length ? 'pass' : n ? 'partial' : 'fail',
  };
}
export function gradeReply(
  method: ProbeMethod,
  reply: string,
  q?: CustomQuestion,
): Grade | undefined {
  const text = reply.trim();
  if (
    !text ||
    ['ciallo', 'dingdong', 'pelican', 'animation'].includes(method) ||
    (method === 'custom' && (!q || q.rule === 'manual'))
  )
    return;
  if (method === 'custom' && q && q.rule !== 'json') {
    const passed = q.rule === 'contains' ? text.includes(q.answer) : text === q.answer;
    return {
      answer: passed ? 'pass' : 'fail',
      format: true,
      score: passed ? 100 : 0,
      checks: [{ field: q.rule, expected: q.answer, actual: text.slice(0, 1024), passed }],
    };
  }
  if (method === 'carwash' || method === 'candy') {
    const value = text
      .normalize('NFKC')
      .replace(/^[“「"]|[”」"]?[。.!！]?$|[”」"]$/g, '')
      .replace('開車', '开车');
    const expected = method === 'carwash' ? '开车' : '21';
    const valid = method === 'carwash' ? /^(开车|走路)$/.test(value) : /^\d+$/.test(value);
    return grade(valid, [
      { field: 'answer', expected, actual: value.slice(0, 100), passed: value === expected },
    ]);
  }
  const expected =
    method === 'custom' ? JSON.parse(q!.answer) : cases[method as keyof typeof cases].expected;
  let actual: Record<string, unknown> = {};
  let parsed = false;
  try {
    actual = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gi, ''));
    parsed = true;
  } catch {}
  const valid = parsed && !!actual && typeof actual === 'object' && !Array.isArray(actual);
  const keys = Object.keys(expected);
  // Built-in flat objects have one key token per field. Reject duplicates as format errors.
  const format =
    valid &&
    !/[\r\n]/.test(text) &&
    text.startsWith('{') &&
    keys.length === Object.keys(actual).length &&
    keys.every((k) => Object.hasOwn(actual, k)) &&
    (method === 'custom' || text.match(/"\s*:/g)?.length === keys.length);
  return grade(
    format,
    keys.map((field) => ({
      field,
      expected: JSON.stringify(expected[field]),
      actual:
        valid && Object.hasOwn(actual, field) ? JSON.stringify(actual[field]).slice(0, 500) : '—',
      passed: valid && Object.hasOwn(actual, field) && equal(expected[field], actual[field]),
    })),
    valid,
  );
}
