import { URLExt } from '@jupyterlab/coreutils';
import { ServerConnection } from '@jupyterlab/services';
import {
  GenerationSettings,
  LLMMessage,
  ModelTurnResult,
  StreamDelta,
  TokenUsage,
  ToolSchema
} from './types';

export class ChatRequestError extends Error {
  constructor(
    message: string,
    readonly status: number = 0,
    readonly hint?: string
  ) {
    super(message);
    this.name = 'ChatRequestError';
  }
}

interface PartialToolCall {
  id: string;
  name: string;
  args: string;
}

/**
 * Small SSE client for the authenticated Jupyter Server proxy.
 *
 * The browser never sees the API key. The proxy streams the upstream
 * OpenAI-compatible SSE frames verbatim; this client turns them into content,
 * reasoning and tool-call fragments.
 */
export class LLMClient {
  constructor(private readonly _settings: ServerConnection.ISettings) {}

  async streamTurn(
    messages: LLMMessage[],
    tools: ToolSchema[],
    generation: GenerationSettings,
    signal: AbortSignal,
    onDelta: (delta: StreamDelta) => void
  ): Promise<ModelTurnResult> {
    const url = URLExt.join(this._settings.baseUrl, 'dsh-jupyterlab', 'api', 'chat');
    let response: Response;
    try {
      response = await ServerConnection.makeRequest(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream'
          },
          body: JSON.stringify({
            messages,
            tools,
            model: generation.model,
            reasoning_effort: generation.effort
          }),
          signal
        },
        this._settings
      );
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      throw new ChatRequestError(
        '无法连接 Jupyter Server 的 DeepSeek 代理。请确认扩展已启用并重启 JupyterLab。'
      );
    }

    if (!response.ok) {
      const detail = await readErrorResponse(response);
      throw new ChatRequestError(
        detail.message || `请求失败（HTTP ${response.status}）`,
        response.status,
        detail.hint
      );
    }
    if (!response.body) {
      throw new ChatRequestError('浏览器不支持流式响应，请升级浏览器。');
    }

    let content = '';
    let reasoning = '';
    let finishReason: string | null = null;
    let usage: TokenUsage | null = null;
    const toolCalls = new Map<number, PartialToolCall>();

    const handleEvent = (data: string): void => {
      if (!data || data === '[DONE]') {
        return;
      }
      let parsed: any;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      if (parsed?.dsh_error) {
        throw new ChatRequestError(String(parsed.dsh_error.message ?? '代理错误'));
      }
      if (parsed?.error) {
        const error = parsed.error;
        throw new ChatRequestError(
          typeof error === 'string'
            ? error
            : String(error.message ?? error.type ?? 'DeepSeek API 错误')
        );
      }
      if (parsed?.usage) {
        usage = normalizeUsage(parsed.usage);
      }
      const choice = parsed?.choices?.[0];
      if (!choice) {
        return;
      }
      if (choice.finish_reason) {
        finishReason = choice.finish_reason;
      }
      const delta = choice.delta;
      if (!delta) {
        return;
      }
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        content += delta.content;
        onDelta({ content: delta.content });
      }
      const reasoningDelta = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoningDelta === 'string' && reasoningDelta.length > 0) {
        reasoning += reasoningDelta;
        onDelta({ reasoning: reasoningDelta });
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const call of delta.tool_calls) {
          const index = Number.isInteger(call.index) ? call.index : 0;
          let aggregate = toolCalls.get(index);
          if (!aggregate) {
            aggregate = { id: '', name: '', args: '' };
            toolCalls.set(index, aggregate);
          }
          if (typeof call.id === 'string' && call.id) {
            aggregate.id = call.id;
          }
          if (typeof call.function?.name === 'string' && call.function.name) {
            aggregate.name += call.function.name;
          }
          if (typeof call.function?.arguments === 'string') {
            aggregate.args += call.function.arguments;
          }
        }
      }
    };

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let done = false;

    const consume = (final: boolean): void => {
      const normalized = buffer.replace(/\r\n/g, '\n');
      const events = normalized.split('\n\n');
      buffer = final ? '' : (events.pop() ?? '');
      if (final) {
        // Keep a final event without a trailing blank line.
        if (normalized.trim().length > 0 && events.length === 0) {
          events.push(normalized);
        }
      }
      for (const event of events) {
        const dataLines: string[] = [];
        for (const line of event.split('\n')) {
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).replace(/^ /, ''));
          }
        }
        if (dataLines.length > 0) {
          handleEvent(dataLines.join('\n'));
        }
      }
    };

    try {
      while (!done) {
        const result = await reader.read();
        if (result.done) {
          done = true;
          buffer += decoder.decode();
          consume(true);
          break;
        }
        buffer += decoder.decode(result.value, { stream: true });
        consume(false);
      }
    } finally {
      reader.releaseLock();
    }

    if (finishReason === null && toolCalls.size === 0 && content.length === 0) {
      throw new ChatRequestError(
        '模型连接意外结束，没有收到回复。请检查 DeepSeek API 配置或稍后重试。'
      );
    }

    return {
      content,
      reasoning,
      finishReason,
      usage,
      toolCalls: [...toolCalls.entries()]
        .sort(([a], [b]) => a - b)
        .map(([index, call]) => ({
          id: call.id || `call_${Date.now()}_${index}`,
          name: call.name,
          arguments: call.args || '{}'
        }))
        .filter(call => call.name.length > 0)
    };
  }
}

function normalizeUsage(raw: any): TokenUsage {
  const promptTokens = numberOrZero(raw?.prompt_tokens);
  const completionTokens = numberOrZero(raw?.completion_tokens);
  return {
    promptTokens,
    completionTokens,
    totalTokens: numberOrZero(raw?.total_tokens) || promptTokens + completionTokens,
    cachedTokens:
      numberOrZero(raw?.prompt_cache_hit_tokens) ||
      numberOrZero(raw?.prompt_tokens_details?.cached_tokens)
  };
}

function numberOrZero(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

async function readErrorResponse(
  response: Response
): Promise<{ message: string; hint?: string }> {
  const text = await response.text().catch(() => '');
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.error === 'string') {
      return { message: parsed.error, hint: parsed.hint };
    }
    if (parsed?.error?.message) {
      return { message: String(parsed.error.message), hint: parsed.hint };
    }
    if (parsed?.message) {
      return { message: String(parsed.message), hint: parsed.hint };
    }
  } catch {
    // fall through to text
  }
  return {
    message:
      text.length > 0
        ? text.slice(0, 500)
        : `DeepSeek 代理请求失败（HTTP ${response.status}）。`
  };
}
