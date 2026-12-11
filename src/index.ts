#!/usr/bin/env node
import { ConfigError, loadConfig } from './config.js';
import { createHttpServer } from './http.js';
import { PlankaClient } from './planka/client.js';
import { VERSION } from './version.js';

function main() {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`Configuration error: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }

  const client = new PlankaClient({
    baseUrl: config.plankaUrl,
    ...config.plankaAuth,
    timeoutMs: config.requestTimeoutMs,
  });

  const server = createHttpServer({
    client,
    baseUrl: config.plankaPublicUrl,
    policy: config.toolPolicy,
    authToken: config.authToken,
    mcpPath: config.mcpPath,
    allowedHosts: config.allowedHosts,
  });

  server.listen(config.port, config.host, () => {
    const { readOnly, disabled } = config.toolPolicy;
    console.error(
      `planka-mcp ${VERSION} listening on http://${config.host}:${config.port}${config.mcpPath} ` +
        `(Planka: ${config.plankaUrl}, auth: ${config.authToken ? 'bearer token' : 'DISABLED'}, ` +
        `tools: ${readOnly ? 'read-only' : 'read-write'}${disabled.length ? `, disabled: ${disabled.join(',')}` : ''}, ` +
        `allowed hosts: ${config.allowedHosts.join(',') || 'any'})`,
    );
    if (!config.authToken) {
      console.error('WARNING: MCP_ALLOW_UNAUTHENTICATED is set. Do not expose this server publicly.');
    }
  });

  const shutdown = (signal: string) => {
    console.error(`Received ${signal}, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
