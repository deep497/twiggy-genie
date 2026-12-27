import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import { createAuthRouter, type AuthRouterOptions } from './api/authRoutes.js';
import { createChatRouter } from './api/chatRoutes.js';
import { createCommerceRouter } from './api/commerceRoutes.js';
import { createGroupRouter } from './api/groupRoutes.js';
import { errorHandler } from './api/middleware/errorHandler.js';
import { query } from './db/pool.js';
import { McpSessionManager } from './mcp/httpHandler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface CreateAppOptions extends AuthRouterOptions {}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  // Render sits behind a single reverse-proxy hop; trusting 1 hop preserves client IPs without allowing X-Forwarded-For spoofing.
  app.set('trust proxy', 1);

  const mcpManager = new McpSessionManager();
  app.locals.mcpManager = mcpManager;

  app.use(
    cors({
      exposedHeaders: ['mcp-session-id'],
      allowedHeaders: ['Content-Type', 'Authorization', 'mcp-session-id', 'Last-Event-ID'],
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'twiggy-genie',
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  app.get('/api/health', async (_req: Request, res: Response) => {
    await query('SELECT 1');
    res.status(200).json({ status: 'ok', service: 'twiggy-genie', db: 'ok' });
  });

  app.all('/mcp', mcpManager.handleRequest);

  app.use(createAuthRouter(options));
  app.use(createCommerceRouter());
  app.use(createChatRouter());
  app.use(createGroupRouter());

  // Serve built React Vite app when web/dist exists
  const webDist = path.resolve(__dirname, '../../web/dist');
  const legacyWebDist = path.resolve(process.cwd(), 'web/dist');
  const staticDir = fsSync.existsSync(webDist)
    ? webDist
    : fsSync.existsSync(legacyWebDist)
      ? legacyWebDist
      : null;

  if (staticDir) {
    app.use(express.static(staticDir));
    app.get(/^(?!\/api|\/mcp).*/, (_req: Request, res: Response) => {
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  app.use(errorHandler);

  return app;
}
