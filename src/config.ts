import { TOOL_NAMES, type ToolName } from './tool-names.js';

export interface PlankaAuthConfig {
  apiKey?: string;
  username?: string;
  password?: string;
}

export interface ToolPolicy {
  /** Expose only tools annotated readOnlyHint. */
  readOnly: boolean;
  /** Tools never exposed. */
  disabled: ToolName[];
}

export interface Config {
  /** Where this server calls the Planka API (may be an internal address). */
  plankaUrl: string;
  /** Planka address used in links returned to the model (defaults to plankaUrl). */
  plankaPublicUrl: string;
  plankaAuth: PlankaAuthConfig;
  toolPolicy: ToolPolicy;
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

function readUrl(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const raw = readString(env, key);
  if (raw === undefined) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('bad protocol');
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    throw new ConfigError(`${key} is not a valid http(s) URL: "${raw}"`);
  }
}

function readList(env: NodeJS.ProcessEnv, key: string): string[] {
  return (readString(env, key) ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const plankaUrl = readUrl(env, 'PLANKA_URL');
  if (!plankaUrl) {
    throw new ConfigError('PLANKA_URL is required (e.g. https://todo.example.com)');
  }
  const plankaPublicUrl = readUrl(env, 'PLANKA_PUBLIC_URL') ?? plankaUrl;

  const disabled = readList(env, 'MCP_DISABLED_TOOLS').map((n) => n.toLowerCase());
  const unknown = disabled.filter((n) => !(TOOL_NAMES as readonly string[]).includes(n));
  if (unknown.length) {
    throw new ConfigError(
      `MCP_DISABLED_TOOLS has unknown tool(s): ${unknown.join(', ')}. Valid: ${TOOL_NAMES.join(', ')}`,
    );
  }
  const toolPolicy: ToolPolicy = {
    readOnly: readBool(env, 'MCP_READ_ONLY'),
    disabled: disabled as ToolName[],
  };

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

  const allowedHosts = readList(env, 'MCP_ALLOWED_HOSTS').map((h) => h.toLowerCase());

  return {
    plankaUrl,
    plankaPublicUrl,
    plankaAuth: apiKey ? { apiKey } : { username, password },
    toolPolicy,
    authToken,
    host: readString(env, 'HOST') ?? '127.0.0.1',
    port: readInt(env, 'PORT', 3333),
    mcpPath,
    allowedHosts,
    requestTimeoutMs: readInt(env, 'PLANKA_TIMEOUT_MS', 15000),
  };
}
