import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import { build as viteBuild } from 'vite';

/**
 * Compile a truly single-file standalone executable (`dist-bin/model-fingerprint.exe`)
 * by embedding `dist/ui/*` into a generated module before invoking `bun build --compile`.
 */
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};

async function collectFiles(dir: string, root = dir): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await collectFiles(full, root)));
    else out.push(relative(root, full).replaceAll('\\', '/'));
  }
  return out;
}

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await mkdir('dist-bin', { recursive: true });
await viteBuild();

const uiDir = join(process.cwd(), 'dist', 'ui');
const files = await collectFiles(uiDir);
const assets: Record<string, { mime: string; content: string; base64?: boolean }> = {};
for (const rel of files) {
  const ext = extname(rel).toLowerCase();
  const full = join(uiDir, rel);
  const isBinary = ext === '.png' || ext === '.woff2';
  const buf = await readFile(full);
  assets[`/${rel}`] = {
    mime: MIME[ext] || 'application/octet-stream',
    content: isBinary ? buf.toString('base64') : buf.toString('utf8'),
    ...(isBinary ? { base64: true } : {}),
  };
}

const entryPath = join(process.cwd(), '.standalone-entry.tmp.ts');
const generated = `import { startStandaloneCli } from './src/cli-runner';
const EMBEDDED_UI = ${JSON.stringify(assets)};
await startStandaloneCli({ embeddedUi: EMBEDDED_UI, defaultStandalone: true });
`;
await writeFile(entryPath, generated, 'utf8');

try {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const outfile = join('dist-bin', `model-fingerprint${ext}`);
  const proc = Bun.spawn(
    [process.execPath, 'build', '--compile', '--minify', entryPath, '--outfile', outfile],
    { stdout: 'inherit', stderr: 'inherit' },
  );
  const code = await proc.exited;
  if (code !== 0) process.exit(code);
  console.log(`STANDALONE_EXE_OK: ${outfile} (embedded ${files.length} UI assets)`);
} finally {
  await rm(entryPath, { force: true });
}
