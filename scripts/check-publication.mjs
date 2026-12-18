import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const git = args => execFileSync('git',args,{encoding:'utf8',maxBuffer:24 * 1024 ** 2});
const names = raw => raw.split('\0').filter(Boolean);
const keep = file => file === 'data/.gitkeep' || /^(?:(?:\.github\/workflows\/[a-z0-9._-]+\.ya?ml)|(?:web\/(?:Dockerfile|\.env\.example|tsconfig\.json))|(?:[A-Za-z0-9_.-]+\.(?:md|json|bat|mjs))|Dockerfile|\.env\.example|\.gitignore|\.gitattributes|\.dockerignore|\.gitleaks\.toml|(?:assets|config|docs|prompts|scripts|src|tests|web\/(?:src|public|tests))\/[A-Za-z0-9_./-]+)$/.test(file);

function forbidden(file) {
  const basename = file.split('/').at(-1).toLowerCase();
  if (file === '.env.example' || file === 'web/.env.example') return false;
  return !keep(file) || /(^|\/)(?:data|uploads|downloads|backup[s]?|scratch|node_modules|dist|\.auth|\.aws|\.codex|\.cache|\.browser|\.bastion-browser)\//i.test(file) && file !== 'data/.gitkeep' ||
    /^\.env(?:$|\.)/.test(basename) ||
    /(?:\.(?:sqlite[\d]*|db)(?:$|-)|\.(?:pem|key|p12|pfx|session|zip|tgz|bak|backup|log)(?:$|\.))/.test(basename) ||
    /^(?:credentials|secrets|cookies|storage-state)\.json$/.test(basename);
}

const checked = new Set();
let bad = false;
function inspect(records) {
  for (const record of names(records)) {
    const tab = record.indexOf('\t');
    const mode = record.slice(0,6);
    const file = record.slice(tab + 1);
    checked.add(file);
    if (tab < 0 || !['100644','100755'].includes(mode)) {
      console.error('Publication entry must be a regular file: ' + JSON.stringify(file));
      bad = true;
    }
  }
}
inspect(git(['ls-files','--stage','-z']));
const revisions = git(['log','--all','--reflog','--format=%T']).trim().split('\n').filter(Boolean);
for (const tree of new Set(revisions)) inspect(git(['ls-tree','-r','-z',tree]));

for (const file of checked) {
  if (forbidden(file)) { console.error('Publication path prohibited: ' + JSON.stringify(file)); bad = true; }
}
const confidential = new Set(['BOT_TOKEN','OWNER_TELEGRAM_ID','OPENAI_API_KEY','ENCRYPTION_KEY','COMPATIBLE_API_KEY',
  'OPENAI_CLIENT_ID','PLAN_PRIVATE_OWNER_ID','ADMIN_IDS','GH_TOKEN','GITHUB_TOKEN']);
for (const file of ['.env.example','web/.env.example']) {
  for (const line of readFileSync(file,'utf8').split(/\r?\n/)) {
    const entry = /^\s*([A-Z_]+)\s*=(.*)$/.exec(line);
    if (!entry || !confidential.has(entry[1]) || ['', '""', "''"].includes(entry[2].trim())) continue;
    if (entry[1] === 'PLAN_PRIVATE_OWNER_ID' && entry[2].trim() === '0') continue;
    console.error('Unredacted configuration in ' + file + ': ' + entry[1]);
    bad = true;
  }
}
if (bad) process.exitCode = 1;
else console.log('Publication path policy: ' + checked.size + ' paths checked; ' + new Set(revisions).size + ' historical trees.');
