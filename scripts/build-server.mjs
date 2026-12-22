import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

/**
 * Compiles and bundles the `@swarm/control-plane` workspace graph into a single
 * Node 22 ESM module (`dist/server-runtime.mjs`) so `npm run start` (`node server.ts`)
 * runs natively without `tsx` or `tsconfig.json` path-alias resolution at runtime.
 */
async function buildServerRuntime() {
  const entryPoint = path.join(rootDir, 'apps/control-plane/src/index.ts');
  const outfile = path.join(rootDir, 'dist/server-runtime.mjs');

  fs.mkdirSync(path.dirname(outfile), { recursive: true });

  await build({
    entryPoints: [entryPoint],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    tsconfig: path.join(rootDir, 'tsconfig.json'),
    sourcemap: true,
    logLevel: 'info',
    plugins: [
      {
        name: 'externalize-third-party-and-builtins',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
            // Bundle internal monorepo packages (@swarm/*); externalize node:* and npm deps
            if (args.path.startsWith('@swarm/')) {
              return null;
            }
            return { path: args.path, external: true };
          });
        },
      },
    ],
  });
}

buildServerRuntime().catch((err) => {
  console.error('[build-server] Failed to bundle server runtime:', err);
  process.exit(1);
});
