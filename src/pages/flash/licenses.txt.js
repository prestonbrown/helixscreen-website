// License texts of the libraries bundled into the flash page's script, read from
// the installed packages so the versions always match.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// What src/lib/ktouch-flasher.mjs pulls in, dependencies included.
const LIBRARIES = ['esptool-js', 'atob-lite', 'pako', 'spark-md5'];

function notice(name) {
  const dir = join(process.cwd(), 'node_modules', name);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const files = readdirSync(dir).filter((f) => /^(licen[sc]e|notice)/i.test(f));
  if (!files.length) throw new Error(`${name} ships no license file`);
  const texts = files.map((f) => readFileSync(join(dir, f), 'utf8').trim());
  return [`${name} ${pkg.version} (${pkg.license})`, `https://www.npmjs.com/package/${name}`, '', ...texts].join('\n');
}

export function GET() {
  const rule = `\n\n${'='.repeat(80)}\n\n`;
  const intro = 'Libraries in the helixscreen.org/flash page and their licenses.';
  return new Response([intro, ...LIBRARIES.map(notice)].join(rule) + '\n', {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
