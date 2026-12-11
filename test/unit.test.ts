import { describe, expect, it } from 'vitest';

import { ConfigError, loadConfig } from '../src/config.js';
import { isAuthorized } from '../src/http.js';
import { appendPositions, positionFor, POSITION_GAP } from '../src/planka/positions.js';
import { normalizeDueDate, resolveLabels } from '../src/tools.js';

const TOKEN = 'x'.repeat(40);

describe('positions', () => {
  it('starts at the gap for an empty list', () => {
    expect(positionFor('top', [])).toBe(POSITION_GAP);
    expect(positionFor('bottom', [null])).toBe(POSITION_GAP);
  });

  it('places at the top by halving the smallest position', () => {
    expect(positionFor('top', [65536, 131072])).toBe(32768);
  });

  it('places at the bottom one gap after the largest position', () => {
    expect(positionFor('bottom', [65536, 131072, null])).toBe(131072 + POSITION_GAP);
  });

  it('appends several positions in order', () => {
    expect(appendPositions(3, [65536])).toEqual([131072, 196608, 262144]);
  });
});

describe('normalizeDueDate', () => {
  it('keeps full ISO timestamps, converted to UTC', () => {
    expect(normalizeDueDate('2026-12-24T17:00:00-05:00')).toBe('2026-12-24T22:00:00.000Z');
  });

  it('turns a bare date into noon UTC', () => {
    expect(normalizeDueDate('2026-12-24')).toBe('2026-12-24T12:00:00.000Z');
  });

  it('rejects garbage', () => {
    expect(() => normalizeDueDate('next tuesday')).toThrow(/not a valid ISO 8601/);
  });
});

describe('resolveLabels', () => {
  const labels = [
    { id: '1', boardId: 'b', position: 1, name: 'Urgent', color: 'berry-red' },
    { id: '2', boardId: 'b', position: 2, name: null, color: 'fresh-salad' },
  ];

  it('matches by id or case-insensitive name and de-duplicates', () => {
    expect(resolveLabels(['urgent', '1', '2'], labels).map((l) => l.id)).toEqual(['1', '2']);
  });

  it('lists the available labels when one is unknown', () => {
    expect(() => resolveLabels(['Nope'], labels)).toThrow(/Unknown label\(s\): Nope.*"Urgent" \(1\)/);
  });
});

describe('loadConfig', () => {
  const base = { PLANKA_URL: 'https://todo.example.com/', PLANKA_API_KEY: 'k', MCP_AUTH_TOKEN: TOKEN };

  it('applies defaults and trims the trailing slash', () => {
    const config = loadConfig(base);
    expect(config).toMatchObject({
      plankaUrl: 'https://todo.example.com',
      plankaAuth: { apiKey: 'k' },
      host: '127.0.0.1',
      port: 3333,
      mcpPath: '/mcp',
      allowedHosts: [],
      plankaPublicUrl: 'https://todo.example.com',
      toolPolicy: { readOnly: false, disabled: [] },
    });
  });

  it('uses PLANKA_PUBLIC_URL for links when set', () => {
    const config = loadConfig({ ...base, PLANKA_URL: 'http://172.16.0.5:3000', PLANKA_PUBLIC_URL: 'https://todo.example.com/' });
    expect(config.plankaUrl).toBe('http://172.16.0.5:3000');
    expect(config.plankaPublicUrl).toBe('https://todo.example.com');
  });

  it('parses the tool policy and rejects unknown tool names', () => {
    expect(loadConfig({ ...base, MCP_READ_ONLY: 'true', MCP_DISABLED_TOOLS: 'Delete_Card, archive_card' }).toolPolicy).toEqual({
      readOnly: true,
      disabled: ['delete_card', 'archive_card'],
    });
    expect(() => loadConfig({ ...base, MCP_DISABLED_TOOLS: 'delete_cards' })).toThrow(/unknown tool\(s\): delete_cards/);
  });

  it('requires an MCP auth token unless explicitly disabled', () => {
    expect(() => loadConfig({ ...base, MCP_AUTH_TOKEN: '' })).toThrow(ConfigError);
    expect(loadConfig({ ...base, MCP_AUTH_TOKEN: '', MCP_ALLOW_UNAUTHENTICATED: 'true' }).authToken).toBeUndefined();
  });

  it('rejects short auth tokens', () => {
    expect(() => loadConfig({ ...base, MCP_AUTH_TOKEN: 'short' })).toThrow(/at least 32/);
  });

  it('requires Planka credentials', () => {
    expect(() => loadConfig({ PLANKA_URL: 'https://x', MCP_AUTH_TOKEN: TOKEN })).toThrow(/PLANKA_API_KEY/);
    expect(loadConfig({ PLANKA_URL: 'https://x', MCP_AUTH_TOKEN: TOKEN, PLANKA_USERNAME: 'u', PLANKA_PASSWORD: 'p' }).plankaAuth).toEqual({
      username: 'u',
      password: 'p',
    });
  });

  it('parses allowed hosts and validates the port', () => {
    expect(loadConfig({ ...base, MCP_ALLOWED_HOSTS: 'A.example.com, b.example.com' }).allowedHosts).toEqual([
      'a.example.com',
      'b.example.com',
    ]);
    expect(() => loadConfig({ ...base, PORT: 'abc' })).toThrow(/PORT/);
  });
});

describe('isAuthorized', () => {
  it('accepts only the exact bearer token', () => {
    expect(isAuthorized(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(isAuthorized(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(isAuthorized(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(isAuthorized(TOKEN, TOKEN)).toBe(false);
    expect(isAuthorized(undefined, TOKEN)).toBe(false);
  });
});
