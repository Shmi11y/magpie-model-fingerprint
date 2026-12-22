import { buildRequest, type DetectConfig } from '../vendor/lmfpd-sdk/index.js';
import type { ProbeMethod, Sample } from './types';
import { boundedText } from './http';
import { renderDigitsPngBase64 } from './vision-captcha';

function patchToolBody(api: DetectConfig['api'], body: Record<string, any>) {
  const schema = {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'Exact verification code' },
      n: { type: 'integer', description: 'Exact integer value' },
    },
    required: ['code', 'n'],
    additionalProperties: false,
  };
  if (api === 'messages') {
    // Anthropic forbids enabling thinking when tool_choice forces a specific tool.
    delete body.thinking;
    delete body.output_config;
    body.tools = [
      {
        name: 'fp_echo_code',
        description: 'Echo a verification code and integer for capability testing.',
        input_schema: schema,
      },
    ];
    body.tool_choice = { type: 'tool', name: 'fp_echo_code' };
  } else if (api === 'responses') {
    delete body.reasoning;
    body.tools = [
      {
        type: 'function',
        name: 'fp_echo_code',
        description: 'Echo a verification code and integer for capability testing.',
        parameters: schema,
      },
    ];
    body.tool_choice = { type: 'function', name: 'fp_echo_code' };
  } else {
    delete body.reasoning_effort;
    body.tools = [
      {
        type: 'function',
        function: {
          name: 'fp_echo_code',
          description: 'Echo a verification code and integer for capability testing.',
          parameters: schema,
        },
      },
    ];
    body.tool_choice = { type: 'function', function: { name: 'fp_echo_code' } };
  }
}

function patchVisionBody(api: DetectConfig['api'], body: Record<string, any>, prompt: string, code: string) {
  const b64 = renderDigitsPngBase64(code);
  const dataUrl = `data:image/png;base64,${b64}`;
  if (api === 'messages') {
    body.messages = [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64 } },
          { type: 'text', text: prompt },
        ],
      },
    ];
  } else if (api === 'responses') {
    body.input = [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: prompt },
          { type: 'input_image', image_url: dataUrl },
        ],
      },
    ];
  } else {
    body.messages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ];
  }
}

// Use the same one-shot Magpie transport as fingerprinting, but do not run
// the SDK's numeric-output validator against prose or SVG.
export async function requestProbe(
  config: DetectConfig,
  prompt: string,
  signal: AbortSignal,
  options?: { probeMethod?: ProbeMethod; visionCode?: string },
): Promise<Sample> {
  const req = buildRequest({ ...config, count: 1, strict: false }, prompt);
  if ('error' in req) throw new Error(req.error);
  const body = structuredClone(req.body as Record<string, any>);
  if (options?.probeMethod === 'toolcall') {
    patchToolBody(config.api, body);
  } else if (options?.probeMethod === 'vision') {
    patchVisionBody(config.api, body, prompt, options.visionCode || '4829');
  }
  const response = await fetch(req.url, {
    method: 'POST',
    headers: req.headers,
    body: JSON.stringify(body),
    signal,
    redirect: 'error',
    timeout: false,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('HTTP ' + response.status);
  }
  const raw = await boundedText(response, 2 * 1024 * 1024);
  let text = '',
    toolName = '',
    toolArgs = '',
    done = false;
  const stream =
    response.headers.get('content-type')?.includes('text/event-stream') ||
    /^(?:event:|data:)/.test(raw.trimStart());
  const frames = stream
    ? raw
        .split(/\r?\n\r?\n/)
        .map((f) =>
          f
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((l) => l.slice(5).trimStart())
            .join('\n'),
        )
        .filter(Boolean)
    : [raw];
  for (const frame of frames) {
    if (frame.trim() === '[DONE]') continue;
    let e;
    try {
      e = JSON.parse(frame);
    } catch {
      throw new Error('Invalid model response');
    }
    const r = e.response ?? e;
    if (
      e.error ||
      r.error ||
      e.type === 'error' ||
      e.type === 'response.failed' ||
      e.type === 'response.incomplete' ||
      ['failed', 'incomplete', 'cancelled'].includes(r.status)
    )
      throw new Error('Probe request failed or incomplete');
    const choice = e.choices?.[0];
    const finish = choice?.finish_reason ?? e.delta?.stop_reason ?? e.stop_reason;
    if (
      choice?.delta?.refusal ||
      choice?.message?.refusal ||
      e.type?.startsWith('response.refusal') ||
      r.output?.some((o: any) => o.content?.some((c: any) => c.type === 'refusal')) ||
      ['refusal', 'content_filter'].includes(finish)
    )
      throw new Error('Request blocked by content policy');
    if (finish && !['end_turn', 'stop', 'stop_sequence', 'tool_calls', 'tool_use'].includes(finish))
      throw new Error('Probe response truncated or incomplete');
    // Capture tool calls across Chat Completions, Responses, and Anthropic Messages.
    const tcDelta = choice?.delta?.tool_calls?.[0];
    if (tcDelta?.function?.name) toolName = tcDelta.function.name;
    if (typeof tcDelta?.function?.arguments === 'string') toolArgs += tcDelta.function.arguments;
    const tcMsg = choice?.message?.tool_calls?.[0];
    if (tcMsg?.function?.name) toolName = tcMsg.function.name;
    if (typeof tcMsg?.function?.arguments === 'string') toolArgs = tcMsg.function.arguments;
    if (e.type === 'response.output_item.added' && e.item?.type === 'function_call') {
      if (typeof e.item.name === 'string') toolName = e.item.name;
    }
    if (e.type === 'response.function_call_arguments.delta' && typeof e.delta === 'string') {
      toolArgs += e.delta;
    }
    if (e.type === 'response.output_item.done' && e.item?.type === 'function_call') {
      if (typeof e.item.name === 'string') toolName = e.item.name;
      if (typeof e.item.arguments === 'string') toolArgs = e.item.arguments;
    }
    if (e.type === 'content_block_start' && e.content_block?.type === 'tool_use') {
      if (typeof e.content_block.name === 'string') toolName = e.content_block.name;
      if (e.content_block.input && Object.keys(e.content_block.input).length)
        toolArgs = JSON.stringify(e.content_block.input);
    }
    if (e.type === 'content_block_delta' && e.delta?.type === 'input_json_delta' && typeof e.delta.partial_json === 'string') {
      toolArgs += e.delta.partial_json;
    }
    const delta =
      choice?.delta?.content ??
      choice?.message?.content ??
      (e.type === 'response.output_text.delta'
        ? e.delta
        : e.type === 'content_block_delta' && e.delta?.type === 'text_delta'
          ? e.delta.text
          : e.type === 'content_block_start' && e.content_block?.type === 'text'
            ? e.content_block.text
            : undefined);
    if (typeof delta === 'string') text += delta;
    if (!text && e.type === 'response.output_text.done' && typeof e.text === 'string')
      text = e.text;
    if (e.type === 'response.completed' || !stream) {
      const fnItem = r.output?.find((item: any) => item.type === 'function_call');
      if (fnItem) {
        if (typeof fnItem.name === 'string') toolName = fnItem.name;
        if (typeof fnItem.arguments === 'string') toolArgs = fnItem.arguments;
      }
      const toolBlock = Array.isArray(r.content)
        ? r.content.find((c: any) => c.type === 'tool_use')
        : undefined;
      if (toolBlock) {
        if (typeof toolBlock.name === 'string') toolName = toolBlock.name;
        if (toolBlock.input) toolArgs = JSON.stringify(toolBlock.input);
      }
      const content = r.output?.flatMap((item: any) => item.content ?? []) ?? r.content;
      if (Array.isArray(content))
        text =
          content
            .filter((c) => ['text', 'output_text'].includes(c.type))
            .map((c) => c.text)
            .join('') || text;
    }
    if (finish || e.type === 'response.completed' || (r.status === 'completed' && !stream))
      done = true;
    if (text.length > 100000) throw new Error('Probe response too large');
  }
  if (options?.probeMethod === 'toolcall' && toolName) {
    let parsedArgs: unknown = toolArgs;
    try {
      parsedArgs = toolArgs ? JSON.parse(toolArgs) : {};
    } catch {}
    text = JSON.stringify({ tool: toolName, args: parsedArgs });
  }
  if (!done || !text.trim()) throw new Error('No complete text reply');
  return {
    state: 'complete',
    text,
    raw_text: text,
    count: 0,
    expected_count: 0,
    first_byte_ms: null,
    response_id: null,
    response_model: null,
    error: null,
  };
}
