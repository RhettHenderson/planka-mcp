import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { hostHeaderValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';

import { createMcpServer } from './server.js';
import type { ToolDeps } from './tools.js';
import { VERSION } from './version.js';

export interface HttpServerOptions extends ToolDeps {
  /** Required bearer token. Undefined disables auth (local testing only). */
  authToken?: string;
  mcpPath: string;
  allowedHosts: string[];
  log?: (message: string) => void;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Constant-time check of an `Authorization: Bearer <token>` header. */
export function isAuthorized(header: string | undefined, expectedToken: string): boolean {
  const match = /^Bearer\s+(.+)$/i.exec(header ?? '');
  if (!match) return false;
  return timingSafeEqual(digest(match[1]!.trim()), digest(expectedToken));
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

export function createHttpServer(options: HttpServerOptions): Server {
  const log = options.log ?? ((m: string) => console.error(m));
  const deps: ToolDeps = {
    client: options.client,
    baseUrl: options.baseUrl,
    policy: options.policy,
    log,
  };

  const mcpHandler = createMcpHandler(() => createMcpServer(deps), {
    onerror: (error) => log(`[mcp] ${error.message}`),
  });
  const handleMcp = toNodeHandler(mcpHandler, {
    onerror: (error) => log(`[mcp] adapter error: ${error.message}`),
  });
  const validateHost = options.allowedHosts.length ? hostHeaderValidation(options.allowedHosts) : undefined;

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;

      if (path === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
        return sendJson(res, 200, { status: 'ok', name: 'planka-mcp', version: VERSION });
      }

      if (path !== options.mcpPath) {
        return sendJson(res, 404, { error: 'not_found' });
      }

      if (validateHost && !validateHost(req, res)) return;

      if (options.authToken && !isAuthorized(req.headers.authorization, options.authToken)) {
        log(`[auth] rejected ${req.method} ${path} from ${req.headers['cf-connecting-ip'] ?? req.socket.remoteAddress}`);
        return sendJson(
          res,
          401,
          { error: 'unauthorized', error_description: 'Missing or invalid bearer token' },
          { 'www-authenticate': 'Bearer realm="planka-mcp"' },
        );
      }

      await handleMcp(req, res);
    } catch (error) {
      log(`[http] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
      else res.end();
    }
  });

  server.on('close', () => {
    void mcpHandler.close();
  });

  return server;
}
