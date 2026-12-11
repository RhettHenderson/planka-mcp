export interface PlankaAuthConfig {
  apiKey?: string;
  username?: string;
  password?: string;
}

export interface Config {
  plankaUrl: string;
  plankaAuth: PlankaAuthConfig;
  /** Bearer token MCP clients must send. Undefined only when auth is explicitly disabled. */
  authToken?: string;
  host: string;
  port: number;
  mcpPath: string;
  /** Hostnames accepted in the Host header (DNS-rebinding protection). Empty = accept any. */
  allowedHosts: string[];
  requestTimeoutMs: number;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

const MIN_TOKEN_LENGTH = 32;

function readString(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function readInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = readString(env, key);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(`${key} must be a positive integer, got "${raw}"`);
  }
  return value;
}

function readBool(env: NodeJS.ProcessEnv, key: string): boolean {
  const raw = readString(env, key)?.toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const plankaUrlRaw = readString(env, 'PLANKA_URL');
  if (!plankaUrlRaw) {
    throw new ConfigError('PLANKA_URL is required (e.g. https://todo.example.com)');
  }
  let plankaUrl: string;
  try {
    const parsed = new URL(plankaUrlRaw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('bad protocol');
    }
    plankaUrl = parsed.toString().replace(/\/+$/, '');
  } catch {
    throw new ConfigError(`PLANKA_URL is not a valid http(s) URL: "${plankaUrlRaw}"`);
  }

  const apiKey = readString(env, 'PLANKA_API_KEY');
  const username = readString(env, 'PLANKA_USERNAME');
  const password = readString(env, 'PLANKA_PASSWORD');
  if (!apiKey && !(username && password)) {
    throw new ConfigError(
      'Set PLANKA_API_KEY (recommended), or both PLANKA_USERNAME and PLANKA_PASSWORD',
    );
  }

  const allowUnauthenticated = readBool(env, 'MCP_ALLOW_UNAUTHENTICATED');
  const authToken = readString(env, 'MCP_AUTH_TOKEN');
  if (!authToken && !allowUnauthenticated) {
    throw new ConfigError(
      'MCP_AUTH_TOKEN is required. Generate one with: ' +
        'node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64url\'))"',
    );
  }
  if (authToken && authToken.length < MIN_TOKEN_LENGTH) {
    throw new ConfigError(`MCP_AUTH_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters`);
  }

  let mcpPath = readString(env, 'MCP_PATH') ?? '/mcp';
  if (!mcpPath.startsWith('/')) mcpPath = `/${mcpPath}`;

  const allowedHosts = (readString(env, 'MCP_ALLOWED_HOSTS') ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

  return {
    plankaUrl,
    plankaAuth: apiKey ? { apiKey } : { username, password },
    authToken,
    host: readString(env, 'HOST') ?? '127.0.0.1',
    port: readInt(env, 'PORT', 3333),
    mcpPath,
    allowedHosts,
    requestTimeoutMs: readInt(env, 'PLANKA_TIMEOUT_MS', 15000),
  };
}
