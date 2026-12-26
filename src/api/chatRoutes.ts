import { Router, type Response } from 'express';
import { z } from 'zod';
import {
  type AgentSessionState,
  type AgentTurnMessage,
  runGenieAgentTurn,
} from '../agent/genieAgent.js';
import { getPool } from '../db/pool.js';
import { getUserWithProfile } from '../domain/auth.js';
import { AppError } from '../domain/errors.js';
import { type AuthenticatedRequest, requireAuth } from './middleware/auth.js';

const streamChatSchema = z.object({
  sessionId: z.string().uuid().optional(),
  message: z.string().min(1).max(1000),
});

export function createChatRouter(): Router {
  const router = Router();

  router.get(
    '/api/chat/sessions',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const pool = getPool();
      const rows = await pool.query<{
        id: string;
        title: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `
        SELECT id, title, created_at, updated_at
        FROM chat_sessions
        WHERE user_id = $1
        ORDER BY updated_at DESC
        LIMIT 20
        `,
        [req.userId!],
      );
      res.status(200).json({ sessions: rows.rows });
    },
  );

  router.post(
    '/api/chat/sessions',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const pool = getPool();
      const created = await pool.query<{
        id: string;
        title: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `
        INSERT INTO chat_sessions (user_id, title)
        VALUES ($1, 'New Order Chat')
        RETURNING id, title, created_at, updated_at
        `,
        [req.userId!],
      );
      res.status(201).json({ session: created.rows[0] });
    },
  );

  router.get(
    '/api/chat/sessions/:id/messages',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const sessionId = String(req.params.id);
      const pool = getPool();
      const own = await pool.query<{ id: string }>(
        `SELECT id FROM chat_sessions WHERE id = $1 AND user_id = $2`,
        [sessionId, req.userId!],
      );
      if (own.rowCount === 0) {
        throw new AppError(404, 'SESSION_NOT_FOUND', 'Chat session not found.');
      }

      const msgs = await pool.query<{
        id: string;
        role: 'user' | 'assistant';
        content: string;
        tool_trace: unknown;
        preview: unknown;
        order_data: unknown;
        created_at: Date;
      }>(
        `
        SELECT id, role, content, tool_trace, preview, order_data, created_at
        FROM chat_messages
        WHERE session_id = $1
        ORDER BY created_at ASC
        `,
        [sessionId],
      );

      res.status(200).json({ messages: msgs.rows });
    },
  );

  router.post(
    '/api/chat/stream',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const body = streamChatSchema.parse(req.body);
      const userId = req.userId!;
      const userToken = req.headers.authorization!.slice('Bearer '.length).trim();
      const pool = getPool();

      const { profile } = await getUserWithProfile(userId);

      let sessionId = body.sessionId;
      let sessionState: AgentSessionState = { turnCount: 0, latestPreview: null };

      if (sessionId) {
        const sRes = await pool.query<{ id: string; state: AgentSessionState }>(
          `SELECT id, state FROM chat_sessions WHERE id = $1 AND user_id = $2`,
          [sessionId, userId],
        );
        const row = sRes.rows[0];
        if (!row) {
          throw new AppError(404, 'SESSION_NOT_FOUND', 'Chat session not found.');
        }
        if (row.state && typeof row.state.turnCount === 'number') {
          sessionState = row.state;
        }
      } else {
        const title = body.message.trim().slice(0, 48) || 'New Order Chat';
        const created = await pool.query<{ id: string }>(
          `INSERT INTO chat_sessions (user_id, title) VALUES ($1, $2) RETURNING id`,
          [userId, title],
        );
        sessionId = created.rows[0]!.id;
      }

      const historyRes = await pool.query<AgentTurnMessage>(
        `
        SELECT role, content
        FROM chat_messages
        WHERE session_id = $1
        ORDER BY created_at ASC
        `,
        [sessionId],
      );

      await pool.query(
        `INSERT INTO chat_messages (session_id, role, content) VALUES ($1, 'user', $2)`,
        [sessionId, body.message],
      );

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const sendSse = (event: string, data: unknown) => {
        if (!res.writableEnded) {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
      };

      const port = req.socket.localPort || Number(process.env.PORT || 3000);
      const mcpUrl = `http://127.0.0.1:${port}/mcp`;

      try {
        const result = await runGenieAgentTurn({
          mcpUrl,
          userToken,
          profile,
          history: historyRes.rows,
          userMessage: body.message,
          sessionState,
          onEvent: (ev) => sendSse(ev.type, ev.data),
        });

        await pool.query(
          `
          INSERT INTO chat_messages (session_id, role, content, tool_trace, preview, order_data)
          VALUES ($1, 'assistant', $2, $3::jsonb, $4::jsonb, $5::jsonb)
          `,
          [
            sessionId,
            result.reply,
            JSON.stringify(result.toolTrace),
            result.preview ? JSON.stringify(result.preview) : null,
            result.order ? JSON.stringify(result.order) : null,
          ],
        );

        await pool.query(
          `UPDATE chat_sessions SET state = $1::jsonb, updated_at = NOW() WHERE id = $2`,
          [JSON.stringify(result.sessionState), sessionId],
        );

        sendSse('done', {
          sessionId,
          reply: result.reply,
          replyLanguage: result.replyLanguage,
          toolTrace: result.toolTrace,
          cart: result.cart,
          preview: result.preview,
          order: result.order,
          usage: result.usage,
          quotaExhausted: result.quotaExhausted,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Chat agent failed.';
        sendSse('error', { code: 'AGENT_ERROR', message });
      } finally {
        if (!res.writableEnded) {
          res.end();
        }
      }
    },
  );

  return router;
}
