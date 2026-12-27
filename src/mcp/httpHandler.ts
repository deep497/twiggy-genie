import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { verifyUserToken } from '../domain/auth.js';
import { createTwiggyMcpServer } from './tools.js';

interface McpSessionEntry {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  userId: string;
  lastActivityAt: number;
}

const SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
const MAX_MCP_SESSIONS = 200;

export class McpSessionManager {
  private readonly sessions = new Map<string, McpSessionEntry>();
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      const cutoff = Date.now() - SESSION_IDLE_TTL_MS;
      for (const [id, entry] of this.sessions.entries()) {
        if (entry.lastActivityAt < cutoff) {
          this.sessions.delete(id);
          void entry.transport.close().catch(() => undefined);
          void entry.server.close().catch(() => undefined);
        }
      }
    }, 60_000);
    this.cleanupTimer.unref();
  }

  public async closeAll(): Promise<void> {
    clearInterval(this.cleanupTimer);
    const entries = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(
      entries.map(async (entry) => {
        await entry.transport.close().catch(() => undefined);
        await entry.server.close().catch(() => undefined);
      }),
    );
  }

  public handleRequest = async (req: Request, res: Response): Promise<void> => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res
        .status(401)
        .setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp"')
        .json({
          jsonrpc: '2.0',
          error: {
            code: -32001,
            message: 'Missing or malformed Authorization Bearer token.',
          },
          id: null,
        });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    let userId: string;
    try {
      const verified = await verifyUserToken(token);
      userId = verified.userId;
    } catch {
      res
        .status(401)
        .setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp", error="invalid_token"')
        .json({
          jsonrpc: '2.0',
          error: {
            code: -32001,
            message: 'Invalid or expired Authorization Bearer token.',
          },
          id: null,
        });
      return;
    }

    const sessionIdHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;

    if (sessionId) {
      const existing = this.sessions.get(sessionId);
      if (!existing) {
        res.status(404).json({
          jsonrpc: '2.0',
          error: {
            code: -32001,
            message: 'MCP session not found or expired. Re-initialize connection.',
          },
          id: null,
        });
        return;
      }

      if (existing.userId !== userId) {
        res.status(403).json({
          jsonrpc: '2.0',
          error: {
            code: -32003,
            message: 'Forbidden: MCP session belongs to a different user.',
          },
          id: null,
        });
        return;
      }

      existing.lastActivityAt = Date.now();
      await existing.transport.handleRequest(req, res, req.body);
      return;
    }

    if (req.method === 'POST' && isInitializeRequest(req.body)) {
      const mcpServer = createTwiggyMcpServer(userId);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (newSessionId) => {
          if (this.sessions.size >= MAX_MCP_SESSIONS) {
            let oldestId: string | null = null;
            let oldestTs = Infinity;
            for (const [id, entry] of this.sessions.entries()) {
              if (entry.lastActivityAt < oldestTs) {
                oldestTs = entry.lastActivityAt;
                oldestId = id;
              }
            }
            if (oldestId) {
              const evicted = this.sessions.get(oldestId);
              this.sessions.delete(oldestId);
              if (evicted) {
                void evicted.transport.close().catch(() => undefined);
                void evicted.server.close().catch(() => undefined);
              }
            }
          }
          this.sessions.set(newSessionId, {
            server: mcpServer,
            transport,
            userId,
            lastActivityAt: Date.now(),
          });
        },
        onsessionclosed: (closedSessionId) => {
          this.sessions.delete(closedSessionId);
        },
      });

      transport.onclose = () => {
        const sid = transport.sessionId;
        if (sid) {
          this.sessions.delete(sid);
        }
        void mcpServer.close().catch(() => undefined);
      };

      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
      return;
    }

    res.status(400).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Bad Request: No valid mcp-session-id provided for non-initialize request.',
      },
      id: null,
    });
  };
}
