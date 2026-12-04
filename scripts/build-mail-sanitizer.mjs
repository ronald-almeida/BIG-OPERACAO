import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function buildMailSanitizer() {
  // Vercel's instrumented loader cannot require htmlparser2's ESM from sanitize-html.
  // Bundle the maintained sanitizer and its dependencies into one CommonJS module.
  await build({
    entryPoints: [createRequire(import.meta.url).resolve('sanitize-html')],
    outfile: fileURLToPath(new URL('../src/generated/mail-sanitizer.cjs', import.meta.url)),
    bundle: true, platform: 'node', target: 'node22', format: 'cjs', legalComments: 'eof',
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await buildMailSanitizer();
