import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './src/config.ts';
import { initDatabase } from './src/db.ts';
import { apiRouter } from './src/routes.ts';

async function bootstrap() {
  initDatabase();

  const app = express();
  app.set('trust proxy', 1);

  // Mount backend API routes
  app.use('/api', apiRouter);

  const rootDir = process.cwd();

  // Always serve generated local image assets cleanly
  const assetsDir = path.resolve(rootDir, 'src/assets');
  if (fs.existsSync(assetsDir)) {
    app.use('/src/assets', express.static(assetsDir));
  }

  if (!config.isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });

    const serveHtml = async (
      req: express.Request,
      res: express.Response,
      relPath: string
    ) => {
      try {
        const fullPath = path.resolve(rootDir, relPath);
        const rawHtml = fs.readFileSync(fullPath, 'utf-8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').end(transformed);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        res.status(500).send('Error al cargar la página.');
      }
    };

    app.get(['/', '/dash', '/dash.html', '/web/dash.html'], (req, res) =>
      serveHtml(req, res, 'web/dash.html')
    );
    app.get(['/login', '/login.html', '/web/login.html'], (req, res) =>
      serveHtml(req, res, 'web/login.html')
    );
    app.get(['/admin', '/admin.html'], (req, res) =>
      serveHtml(req, res, 'admin.html')
    );

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(rootDir, 'dist');
    app.use(express.static(distDir, { index: false }));

    const sendDistFile = (res: express.Response, relPath: string) => {
      const distFile = path.resolve(distDir, relPath);
      if (fs.existsSync(distFile)) {
        res.sendFile(distFile);
        return;
      }
      res.sendFile(path.resolve(rootDir, relPath));
    };

    app.get(['/', '/dash', '/dash.html', '/web/dash.html'], (_req, res) =>
      sendDistFile(res, 'web/dash.html')
    );
    app.get(['/login', '/login.html', '/web/login.html'], (_req, res) =>
      sendDistFile(res, 'web/login.html')
    );
    app.get(['/admin', '/admin.html'], (_req, res) =>
      sendDistFile(res, 'admin.html')
    );
  }

  app.listen(config.port, '0.0.0.0', () => {
    console.log(`VibraMusic servidor activo en http://0.0.0.0:${config.port}`);
  });
}

bootstrap().catch((err) => {
  console.error('Error iniciando VibraMusic:', err);
  process.exit(1);
});
