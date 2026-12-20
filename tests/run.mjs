// Optional regression suite. Node 20+ supplies Web Crypto and Web Streams.
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const sources = ['transport','storage','requests','home','relay-media','calls','app'].map(name => read('../src/' + name + '.js'));
const test = new Function('crypto', 'sources', 'log',
  [sources[0], sources[1], read('testdb.js'), 'const window = simulatedStorage();',
    read('checks.js'), read('accounts.js'), read('flow.js'),
    'return checkTransport(LowTransport, log).then(() => checkAccounts(LowStorage, log)).then(() => checkFlow(sources, log));'].join('\n'));
await test(webcrypto, sources, console.log);
