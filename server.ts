import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type ControlPlaneModule = typeof import('@swarm/control-plane');

function isRunningUnderTsx(): boolean {
  return process.execArgv.some((arg) => arg.includes('tsx'));
}

async function loadControlPlane(useProductionBundle: boolean): Promise<ControlPlaneModule> {
  const bundlePath = path.join(__dirname, 'dist', 'server-runtime.mjs');
  if (useProductionBundle || (!isRunningUnderTsx() && fs.existsSync(bundlePath))) {
    if (!fs.existsSync(bundlePath)) {
      throw new Error(
        `Production server bundle missing at ${bundlePath}. Run "npm run build" before "npm run start".`
      );
    }
    return (await import(pathToFileURL(bundlePath).href)) as ControlPlaneModule;
  }

  if (!isRunningUnderTsx()) {
    throw new Error(
      'Cannot load TypeScript workspace packages with plain node without a build. Run "npm run build" then "npm run start", or use "npm run dev" for development.'
    );
  }

  // In development (`tsx server.ts`), load live TypeScript source directly via tsconfig paths
  return await import('@swarm/control-plane');
}

async function startServer() {
  const distIndex = path.join(__dirname, 'dist', 'index.html');
  const distDir = path.join(__dirname, 'dist');
  const explicitDev = process.env.NODE_ENV === 'development';
  const explicitProd = process.env.NODE_ENV === 'production';
  const hasBuiltClient = fs.existsSync(distIndex);

  // Serve production assets when NODE_ENV=production, or when booted via `node server.ts` after `npm run build`
  const isProd = explicitProd || (!explicitDev && !isRunningUnderTsx() && hasBuiltClient);

  if (isProd && !hasBuiltClient) {
    throw new Error(
      `Production client bundle missing at ${distIndex}. Run "npm run build" before starting in production.`
    );
  }

  const { createControlPlaneRouter, PlatformRuntime } = await loadControlPlane(isProd);

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));

  // Baseline HTTP security headers (iframe-compatible for AI Studio preview)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  const runtime = new PlatformRuntime(__dirname, { persistent: true });
  app.use('/api', createControlPlaneRouter(runtime));

  // Explicit JSON 404 for unknown /api/* routes so SPA fallback never returns HTML for bad API calls
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Structured JSON error boundary for /api routes (handles malformed JSON 400 vs 500)
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api')) {
      next(err);
      return;
    }
    const status =
      typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : 500;
    if (status >= 400 && status < 500) {
      res.status(status).json({ error: 'Invalid request payload' });
      return;
    }
    console.error('[api-error]', err);
    res.status(500).json({
      error: isProd ? 'Internal server error' : err instanceof Error ? err.message : 'Internal server error',
    });
  });

  if (isProd) {
    // Content-hashed Vite chunks are safe to cache immutably
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
        fallthrough: false,
      })
    );
    // Unbundled studio assets (avatars)
    app.use(
      '/src/assets',
      express.static(path.join(distDir, 'src', 'assets'), {
        maxAge: '7d',
      })
    );
    app.use(
      express.static(distDir, {
        index: false,
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(distIndex);
    });
  } else {
    // Lazy-import Vite strictly in development so production never loads build tooling
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const PORT = Number(process.env.PORT) || 3000;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `SwarmBoard platform (${isProd ? 'production' : 'development'}) running on http://0.0.0.0:${PORT}`
    );
  });

  // 12-Factor Disposability: gracefully drain HTTP & SSE connections, release sandboxes, and close SQLite
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] Received ${signal}; releasing active sandboxes and closing SQLite...`);
    runtime.dispose();
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
    setTimeout(() => process.exit(0), 5_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
