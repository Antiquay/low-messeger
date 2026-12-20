// Optional regression suite. Node 20+ supplies Web Crypto and Web Streams.
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const sources = ['transport','calls','app'].map(name => read('../src/' + name + '.js'));
const test = new Function('crypto', 'sources', 'log',
  [sources[0], read('checks.js'), read('flow.js'),
    'return checkTransport(LowTransport, log).then(() => checkFlow(sources, log));'].join('\n'));
await test(webcrypto, sources, console.log);
