import { z } from 'zod';
import type { AIProvider, Model, Request } from '../providers/providers.js';

const blocked = /(?:codex|agent|terminal|shell|tool.?use|code.?interpreter|computer.?use)/i;
const rule = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$/).refine(id => !blocked.test(id)),
  label: z.string().trim().min(1).max(70).refine(label => !blocked.test(label)).optional(),
  levels: z.array(z.enum(['medium','high','xhigh'])).max(3).optional(),
  image: z.boolean().optional(), pdf: z.boolean().optional(),
}).strict();
export type ModelRule = z.infer<typeof rule>;

export function modelAllowlist(json: string, provider: string) {
  const configured = z.array(rule).max(100).parse(JSON.parse(json));
  if (new Set(configured.map(entry => entry.id)).size !== configured.length) throw new Error('Duplicate model IDs');
  return provider === 'mock' ? [{ id: 'mock', label: 'Mock · локальная проверка' }] : configured;
}

export class RestrictedProvider implements AIProvider {
  readonly name: string;
  private readonly models: Map<string, ModelRule>;
  constructor(
    private readonly delegate: AIProvider, entries: ModelRule[],
    private readonly effortAuthorized: (owner: number, effort: NonNullable<Request['effort']>) => boolean = () => false,
  ) {
    this.name = delegate.name;
    this.models = new Map(entries.map(entry => {
      const validated = rule.parse(entry);
      return [validated.id, validated];
    }));
  }
  async catalog(owner: number, account?: string, signal?: AbortSignal): Promise<Model[]> {
    const models = await this.delegate.catalog(owner, account, signal);
    return models.flatMap(model => {
      const allowed = this.models.get(model.id);
      if (!allowed || (blocked.test(model.label) && !allowed.label)) return [];
      return [{ id: model.id, label: allowed.label ?? model.label }];
    });
  }
  async *stream(request: Request) {
    const model = this.models.get(request.model);
    if (!model || blocked.test(request.model)) throw new Error('model_forbidden');
    const effort = request.effort;
    if (effort !== undefined &&
        (!this.effortAuthorized(request.owner, effort) || !model.levels?.includes(effort))) {
      throw new Error('reasoning_forbidden');
    }
    const attachment = request.attachment;
    if (attachment && !(attachment.mime.startsWith('image/') ? model.image : model.pdf)) {
      throw new Error('attachment_forbidden');
    }
    // Project the known fields. Extra runtime properties cannot enable provider tools.
    yield* this.delegate.stream({
      owner: request.owner, account: request.account, model: request.model, instructions: request.instructions,
      messages: request.messages.map(message => {
        if (!['user','assistant'].includes(message.role) || typeof message.content !== 'string') throw new Error('message_forbidden');
        return { role: message.role, content: message.content };
      }),
      effort, attachment, signal: request.signal,
    });
  }
}
