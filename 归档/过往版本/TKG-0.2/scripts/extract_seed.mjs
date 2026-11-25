// One-time utility: extract seed data (domains/nodes/queue) from the TKG-0.1
// single-file prototype into JSON files consumed by the TKG-0.2 backend.
// Usage: node scripts/extract_seed.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HTML = join(ROOT, '..', 'TKG-0.1', 'KnowledgeGarden_v2.6_MultiPerspective.html');
const html = readFileSync(HTML, 'utf8');

function extractConst(name) {
  const re = new RegExp('const ' + name + '\\s*=\\s*(\\[[\\s\\S]*?\\n\\s{6}\\]);');
  const m = html.match(re);
  if (!m) throw new Error('Could not find const ' + name);
  // eslint-disable-next-line no-new-func
  return new Function('return ' + m[1])();
}

const domains = extractConst('DOMAINS');
const nodes = extractConst('SEED_NODES');
const queue = extractConst('SEED_QUEUE');

const outDir = join(ROOT, 'data');
mkdirSync(join(outDir, 'config'), { recursive: true });
mkdirSync(join(outDir, 'seed'), { recursive: true });

writeFileSync(join(outDir, 'config', 'domains.json'), JSON.stringify(domains, null, 2) + '\n');
writeFileSync(join(outDir, 'seed', 'nodes.json'), JSON.stringify(nodes, null, 2) + '\n');
writeFileSync(join(outDir, 'seed', 'queue.json'), JSON.stringify(queue, null, 2) + '\n');

console.log('domains:', domains.length);
console.log('nodes:', nodes.length);
console.log('queue:', queue.length);
console.log('written to', join(outDir, 'config', 'domains.json'), 'and', join(outDir, 'seed'));
