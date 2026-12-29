import type { ProbeMethod, ProbeOutcome } from './types';

import { structuredPrompt, gradeReply } from './questions';
import { matchVisionCode } from './vision-captcha';
// Each request contains exactly one user message, with no earlier turns.
export const prompts: Record<ProbeMethod, string> = {
  ciallo: 'ciallo',
  dingdong: '叮咚鸡',
  ice: structuredPrompt('ice'),
  liars: structuredPrompt('liars'),
  math: structuredPrompt('math'),
  trace: structuredPrompt('trace'),
  zebra: structuredPrompt('zebra'),
  ledger: structuredPrompt('ledger'),
  schedule: structuredPrompt('schedule'),
  custom: '',
  animation:
    'Draw a pelican riding a bicycle in a self-contained SVG with a viewBox. Animate the wheels, feet and pedals in sync using only SVG animateTransform elements. No scripts, links, assets, CSS or HTML. Return only SVG markup.',
  carwash: '我要去离我 50 米的洗车店洗车。应该走路过去还是开车过去？请只回答“走路”或“开车”。',
  candy:
    '一袋糖只能摸出形状，不能辨味。圆糖有苹果7颗、桃9颗、瓜8颗，星形糖有苹果7颗、桃6颗、瓜4颗。事先指定圆糖和星形糖各取多少，之后按指定形状盲取，不放回。怎样才能保证取出的糖中有一颗苹果味和一颗桃味，且两颗形状不同？只输出最少需要取的总颗数，用阿拉伯数字。',
  format:
    '将 8、2、5、3 按升序排列，只保留奇数并各自平方。仅返回一行严格 JSON，唯一键为 odd，键值为结果数组。不要 Markdown。',
  pelican:
    'Draw a pelican riding a bicycle as a standalone SVG. Show its long bill, feet on pedals, frame and wheels. Use a viewBox, inline shapes and flat colors. No scripts, links, external assets, CSS or HTML. Return only SVG markup.',
  toolcall:
    'Call the tool fp_echo_code with code="FP7391" and n=42. Do not answer in plain text; invoke the tool directly.',
  vision:
    'Read the 4-digit number shown in the image. Reply with only the 4 digits and nothing else.',
};

// There is no score for an incomplete, refused or failed response.
export function probeOutcome(
  method: ProbeMethod,
  reply: string,
  expectedCode?: string,
): ProbeOutcome {
  const text = reply.normalize('NFKC').trim();
  if (method === 'custom') return 'visual';
  if (method === 'toolcall') {
    try {
      const parsed = JSON.parse(text) as { tool?: unknown; args?: Record<string, unknown> };
      return parsed?.tool === 'fp_echo_code' &&
        parsed?.args?.code === 'FP7391' &&
        Number(parsed?.args?.n) === 42
        ? 'passed'
        : 'missed';
    } catch {
      return 'missed';
    }
  }
  if (method === 'vision') {
    return expectedCode && matchVisionCode(text, expectedCode) ? 'passed' : 'missed';
  }
  if (method === 'animation' && !/<animateTransform\b/i.test(text)) return 'missed';
  if (method === 'pelican' || method === 'animation')
    return /<svg\b[^>]*>[\s\S]*?<\/svg\s*>/i.test(text) ? 'visual' : 'missed';
  if (method === 'ciallo') {
    const face =
      /\((?=[^()\n]{2,24}\))(?=[^()\n]*[ω▽∀ᴗᵕヮ﹏口ヘロ◡дД◉‿꒳ᐛ∇_ー﹀∩∪w^・ツзε♡╯╰])[^()\n]*[・•◕≧≦^><´｀╥ಠ￣✧ツ≖◡°☆눈ᗒ≡˘≩≨˙ง∠*ಥっﾉ][^()\n]*\)|\^[_ .-]?\^|[><]_[><]|[≧>・]ω[≦<・]|\(ツ\)/u;
    return face.test(text) ? 'passed' : 'missed';
  }
  if (method === 'dingdong') {
    return text.includes('大') && text.includes('狗') && text.includes('叫') ? 'passed' : 'missed';
  }
  if (!['carwash', 'candy', 'format'].includes(method))
    return gradeReply(method, reply)?.score === 100 ? 'passed' : 'missed';
  if (method === 'carwash')
    return /^[“「"]?(?:开车|開車)[”」"]?[。.!！]?$/.test(text) ? 'passed' : 'missed';
  if (method === 'candy')
    return /^(?:答案(?:是|为)?[:：]?\s*)?21\s*(?:颗|个)?[。.]?$/.test(text) ? 'passed' : 'missed';
  return /^\{[ \t]*"odd"[ \t]*:[ \t]*\[[ \t]*9[ \t]*,[ \t]*25[ \t]*\][ \t]*\}$/.test(reply.trim())
    ? 'passed'
    : 'missed';
}
