import { z } from 'zod';
import type { Accounts } from '../admin/accounts.js';

export type Mode = 'instant' | 'medium' | 'high' | 'extra' | 'auto';
export type Model = { id: string; label: string };
export type Message = { role: 'user' | 'assistant'; content: string };
export type Attachment = { mime: string; name: string; bytes: Buffer };
export type Request = {
  owner: number; account?: string; model: string; instructions: string;
  messages: Message[]; effort?: 'medium' | 'high' | 'xhigh'; attachment?: Attachment; signal: AbortSignal;
};
export interface AIProvider {
  name: string;
  catalog(owner: number, account?: string, signal?: AbortSignal): Promise<Model[]>;
  stream(request: Request): AsyncGenerator<string>;
}
export class ProviderError extends Error {
  constructor(readonly code: string, readonly status = 0, readonly retryMs = 0) { super(code); }
}

async function checked(response: Response) {
  if (response.ok) return response;
  await response.body?.cancel().catch(() => {});
  const retry = response.headers.get('retry-after');
  const delay = retry ? (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 0;
  throw new ProviderError('provider_http_' + response.status, response.status, Number.isFinite(delay) ? Math.max(0, delay) : 0);
}

async function* events(response: Response): AsyncGenerator<string> {
  if (!response.body) throw new ProviderError('missing_stream');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      if (buffer.length > 2_000_000) throw new ProviderError('stream_event_too_large');
      let split = /\r?\n\r?\n/.exec(buffer);
      while (split) {
        const data = buffer.slice(0, split.index).split(/\r?\n/)
          .filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        buffer = buffer.slice(split.index + split[0].length);
        if (data) yield data;
        split = /\r?\n\r?\n/.exec(buffer);
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
}

const openAIBase = 'https://api.openai.com/v1';
export class ChatGPTPlanProvider implements AIProvider {
  readonly name = 'chatgpt-plan';
  constructor(private readonly accounts: Pick<Accounts, 'access'>, private readonly ownerId: number) {}

  private async bearer(owner: number, account?: string) {
    if (owner !== this.ownerId || !account) throw new ProviderError('plan_owner_required');
    return this.accounts.access(owner, account);
  }

  async catalog(owner: number, account?: string, signal?: AbortSignal) {
    const token = await this.bearer(owner, account);
    const timeout = AbortSignal.timeout(15000);
    const response = await checked(await fetch(openAIBase + '/models', {
      headers: { Authorization: 'Bearer ' + token }, signal: signal ? AbortSignal.any([signal,timeout]) : timeout, redirect: 'error',
    }));
    const data: unknown = await response.json();
    return z.object({ models: z.array(z.object({ slug: z.string(), display_name: z.string(), visibility: z.string() })) })
      .parse(data).models.filter(model => model.visibility === 'list')
      .map(model => ({ id: model.slug, label: model.display_name }));
  }

  async *stream(request: Request) {
    const token = await this.bearer(request.owner, request.account);
    request.signal.throwIfAborted();
    const input = request.messages.map(message => ({ ...message })) as { role: string; content: unknown }[];
    const attachment = request.attachment;
    if (attachment) {
      const last = input.at(-1);
      if (!last || last.role !== 'user') throw new ProviderError('invalid_attachment_message');
      const data = 'data:' + attachment.mime + ';base64,' + attachment.bytes.toString('base64');
      last.content = [
        { type: 'input_text', text: last.content },
        attachment.mime.startsWith('image/')
          ? { type: 'input_image', image_url: data, detail: 'auto' }
          : { type: 'input_file', file_data: data, filename: attachment.name },
      ];
    }
    const response = await checked(await fetch(openAIBase + '/responses', {
      method: 'POST', redirect: 'error', signal: request.signal,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: request.model, instructions: request.instructions, input, store: false, stream: true,
        ...(request.effort && { reasoning: { effort: request.effort } }),
      }),
    }));
    for await (const data of events(response)) {
      if (data === '[DONE]') continue;
      const event = JSON.parse(data);
      if (event.type === 'response.output_item.added' &&
          !['message','reasoning'].includes(event.item?.type)) throw new ProviderError('tool_output_forbidden');
      if (event.type === 'response.completed') {
        if (event.response?.output?.some((item: { type: string }) => !['message','reasoning'].includes(item.type))) {
          throw new ProviderError('tool_output_forbidden');
        }
        return;
      }
      if (['error', 'response.failed', 'response.incomplete'].includes(event.type)) throw new ProviderError('response_failed');
      if (['response.output_text.delta', 'response.refusal.delta'].includes(event.type) && typeof event.delta === 'string') yield event.delta;
    }
    throw new ProviderError('stream_incomplete');
  }
}

export class DisabledProvider implements AIProvider {
  readonly name = 'disabled';
  async catalog() { return []; }
  async *stream(_request: Request): AsyncGenerator<string> { throw new ProviderError('plan_disabled'); }
}

export class MockProvider implements AIProvider {
  readonly name = 'mock';
  async catalog() { return [{ id: 'mock', label: 'Mock · локальная проверка' }]; }
  async *stream(request: Request) {
    request.signal.throwIfAborted();
    yield JSON.stringify({ format: 'text', content: 'Тестовый ответ MockProvider.\n\n' + (request.messages.at(-1)?.content ?? '').slice(0, 1000) });
  }
}
