import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const subjects = ['math','geometry','physics','chemistry','biology','literature','russian','history','geography','informatics','languages'] as const;
export const formats = ['auto','text','photo','pdf','presentation'] as const;
export const names = [
  'core/master','core/student_profile','core/style',
  ...subjects.map(name => 'subjects/' + name), ...formats.map(name => 'formats/' + name),
  'input/image','input/document','input/text','actions/shorten','actions/explain','actions/retry',
];
const variables = new Set(['name','grade','country','curriculum','language','format','detail','subject']);

export function validateTemplate(body: string) {
  if (!body.trim() || body.length > 12000) throw new Error('invalid_template_size');
  const removed = body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, key) => {
    if (!variables.has(key)) throw new Error('unknown_template_variable');
    return '';
  });
  if (removed.includes('{{') || removed.includes('}}')) throw new Error('invalid_template_variable');
}
export function supply(body: string, values: Record<string, unknown>) {
  validateTemplate(body);
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, key) => JSON.stringify(String(values[key] ?? '')));
}
export class Prompts {
  constructor(private readonly db: DatabaseSync) {}
  get(name: string) {
    if (!names.includes(name)) throw new Error('unknown_template');
    const stored = this.db.prepare('SELECT body,enabled FROM prompt_versions WHERE name=? ORDER BY id DESC LIMIT 1')
      .get(name) as { body: string; enabled: number } | undefined;
    return stored ? (stored.enabled ? stored.body : '') : readFileSync('prompts/' + name + '.txt', 'utf8');
  }
  update(name: string, body: string, author: number, enabled = true) {
    if (!names.includes(name)) throw new Error('unknown_template');
    validateTemplate(body);
    this.db.prepare('INSERT INTO prompt_versions(name,body,enabled,author,created) VALUES (?,?,?,?,?)')
      .run(name, body, Number(enabled), author, Date.now());
  }
  compose(parts: string[], profile: Record<string, unknown>) {
    return parts.map(part => this.get(part)).filter(Boolean).map(body => supply(body, profile).trim()).join('\n\n');
  }
  master(profile: Record<string, unknown>) {
    const text = this.compose(['core/master','core/student_profile','core/style'], profile);
    return { text, version: createHash('sha256').update(text).digest('hex') };
  }
}
export function inferSubject(text: string) {
  const tests = [
    /\b(sin|cos|log)\b|уравнен|дробь|вычисл|equation|algebra/iu, /геометр|треуголь|угол|triangle/iu,
    /скорост|ускорени|физик|энерги|force|velocity/iu, /реакци|моляр|хими|chemistry/iu,
    /клетк|генетик|биологи|biology/iu, /стих|роман|литератур|poem/iu,
    /русский язык|орфограф|синтакс/iu, /истори|революци|century|history/iu,
    /географ|материк|климат|geography/iu, /алгоритм|программ|код|algorithm/iu,
    /переведи|английск|translate|grammar/iu,
  ];
  return subjects[tests.findIndex(test => test.test(text))];
}
