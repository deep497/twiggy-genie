import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import { createAuthRouter, type AuthRouterOptions } from './api/authRoutes.js';
import { createCommerceRouter } from './api/commerceRoutes.js';
import { errorHandler } from './api/middleware/errorHandler.js';
import { getPool } from './db/pool.js';
import { McpSessionManager } from './mcp/httpHandler.js';

export interface CreateAppOptions extends AuthRouterOptions {}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  const mcpManager = new McpSessionManager();
  app.locals.mcpManager = mcpManager;

  app.use(
    cors({
      exposedHeaders: ['mcp-session-id'],
      allowedHeaders: ['Content-Type', 'Authorization', 'mcp-session-id', 'Last-Event-ID'],
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', async (_req: Request, res: Response) => {
    await getPool().query('SELECT 1');
    res.status(200).json({ status: 'ok', service: 'twiggy-genie' });
  });

  app.all('/mcp', mcpManager.handleRequest);

  app.use(createAuthRouter(options));
  app.use(createCommerceRouter());

  app.use(errorHandler);

  return app;
}
