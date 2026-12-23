// Joins the engine into one file and puts everything the site needs in dist/. No packages needed.
import { readFile, writeFile, mkdir, copyFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const parts = ['1-rewrite.js', '2-worker.js', '3-page.js'];
const engine = (await Promise.all(parts.map(p => readFile('src/' + p, 'utf8')))).join('');
const mark = createHash('sha256').update(engine).digest('hex').slice(0, 16);      // a new build is a new file, so browsers update

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await writeFile('dist/portware.js', `${engine}\n// ${mark}\n`);
await copyFile('src/portware-client.js', 'dist/portware-client.js');
await copyFile('src/portware-client.d.ts', 'dist/portware-client.d.ts');
for (const f of await readdir('example')) await copyFile('example/' + f, 'dist/' + f);
console.log('Built dist/ from', parts.length, 'engine files,', (engine.length / 1024).toFixed(0), 'KB');
