import { readFile, writeFile, stat } from 'node:fs/promises';
import { configuration } from '../config/env.js';
import { lockPlanRuntime, openStore } from '../database/store.js';
import { Vault } from '../security/vault.js';
import { Accounts } from '../admin/accounts.js';
import { ChatGPTPlanProvider } from './providers.js';
import { credentialsSchema, OAuthError, signInPlan } from './plan-oauth.js';

const config = configuration();
if (config.AI_PROVIDER !== 'chatgpt-plan') throw new Error('Set AI_PROVIDER=chatgpt-plan for your personal runtime');
process.umask(0o077);
const lock = lockPlanRuntime(config.DATABASE_PATH);
const db = openStore(config.DATABASE_PATH);
const vault = new Vault(config.ENCRYPTION_KEY);
const accounts = new Accounts(db, vault);
const owner = config.PLAN_PRIVATE_OWNER_ID;

try {
  const [action, id, file] = process.argv.slice(2);
  if (action === 'list') console.table(accounts.list(owner));
  else if (action === 'catalog') {
    const models = await new ChatGPTPlanProvider(accounts,owner).catalog(owner,accounts.active(owner));
    console.table(models.filter(model => !/(codex|agent|shell|terminal|code.?interpreter|computer.?use)/i.test(model.id + ' ' + model.label)));
  } else if (action === 'export' && id && file) {
    const envelope = accounts.exportRegistration(owner,id);
    await writeFile(file,envelope,{ mode:0o600,flag:'wx' });
    console.log('Зашифрованная регистрация сохранена. Остановите её использование на исходном компьютере.');
  } else if (action === 'import' && id) {
    if ((await stat(id)).size > 128000) throw new OAuthError('import_too_large');
    const blob = await readFile(id,'utf8');
    const credentials = credentialsSchema.parse(vault.open(blob,'bastion-plan-transfer:v1:' + owner));
    accounts.hostId();
    const imported = accounts.save(owner,credentials);
    accounts.select(owner,imported);
    console.log('Регистрация перенесена: ' + imported);
  } else if (action === 'select' && id) accounts.select(owner, id);
  else if (action === 'disconnect' && id) {
    console.log(await accounts.disconnect(owner, id)
      ? 'Подключение отключено.' : 'Локальные токены удалены. Проверьте отзыв в ChatGPT Settings.');
  } else if (action === 'signin' || (action === 'reauthorize' && id)) {
    const identity = id ? accounts.identity(owner, id) : undefined;
    const prior = identity ? { client:identity.client, subject:identity.subject } : undefined;
    const secret = await signInPlan(accounts.hostId(), url => {
      console.log('Continue with ChatGPT\n' + url);
    }, prior);
    const account = accounts.save(owner, secret);
    accounts.select(owner, account);
    console.log('Подключение сохранено: ' + account);
  } else throw new OAuthError('usage: signin | list | catalog | reauthorize <id> | select <id> | disconnect <id> | export <id> <file> | import <file>');
} catch (error) {
  console.error(error instanceof OAuthError ? error.code : 'Операция подключения не выполнена.');
  process.exitCode = 1;
} finally {
  db.close();
  lock.close();
}
