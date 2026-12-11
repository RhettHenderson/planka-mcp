import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ToolPolicy } from '../src/config.js';
import { createHttpServer } from '../src/http.js';
import { PlankaClient } from '../src/planka/client.js';
import { MAX_RESULT_CHARS, toText } from '../src/tools.js';
import { API_KEY, startFakePlanka, type FakePlanka } from './fake-planka.js';

const TOKEN = 'policy-token-0123456789-abcdefghijklmnop';

let planka: FakePlanka;
const servers: Server[] = [];
const clients: Client[] = [];

beforeEach(async () => {
  planka = await startFakePlanka();
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
  await planka.close();
});

async function connectWith(policy: ToolPolicy, logs: string[] = []) {
  const http = createHttpServer({
    client: new PlankaClient({ baseUrl: planka.url, apiKey: API_KEY }),
    baseUrl: 'https://todo.example.com',
    policy,
    authToken: TOKEN,
    mcpPath: '/mcp',
    allowedHosts: [],
    log: (line) => logs.push(line),
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  servers.push(http);
  const port = (http.address() as AddressInfo).port;
  const client = new Client({ name: 'policy-test', version: '0.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
    }),
  );
  clients.push(client);
  return client;
}

describe('tool policy', () => {
  it('read-only mode exposes only read tools', async () => {
    const client = await connectWith({ readOnly: true, disabled: [] });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['find_cards', 'get_board', 'get_card', 'list_projects']);
  });

  it('disabled tools are hidden and cannot be called', async () => {
    const client = await connectWith({ readOnly: false, disabled: ['delete_card', 'archive_card'] });
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('delete_card');
    expect(names).not.toContain('archive_card');
    expect(names).toContain('create_card');

    const outcome = await client
      .callTool({ name: 'delete_card', arguments: { cardId: '40' } })
      .then((r) => (r.isError ? 'tool-error' : 'ran'))
      .catch(() => 'protocol-error');
    expect(outcome).not.toBe('ran');
    expect(planka.db.cards.some((c) => c.id === '40')).toBe(true);
    expect(planka.requests.some((r) => r.method === 'DELETE')).toBe(false);
  });
});

describe('audit log', () => {
  it('logs tool name, outcome and ids, but not card text', async () => {
    const logs: string[] = [];
    const client = await connectWith({ readOnly: false, disabled: [] }, logs);
    await client.callTool({ name: 'create_card', arguments: { listId: '30', name: 'Secret surprise party' } });
    await client.callTool({ name: 'get_card', arguments: { cardId: '999999' } });

    const toolLines = logs.filter((l) => l.startsWith('[tool]'));
    expect(toolLines[0]).toMatch(/^\[tool\] create_card ok \d+ms listId=30$/);
    expect(toolLines[1]).toMatch(/^\[tool\] get_card error \d+ms cardId=999999 error=".*404/);
    expect(logs.join('\n')).not.toContain('Secret surprise party');
  });
});

describe('toText', () => {
  it('pretty-prints small results', () => {
    expect(toText({ a: 1 })).toBe('{\n  "a": 1\n}');
  });

  it('drops indentation before truncating, then truncates with a hint', () => {
    const medium = { items: Array.from({ length: 2000 }, (_, i) => ({ id: String(i), name: 'card name here' })) };
    expect(JSON.stringify(medium, null, 2).length).toBeGreaterThan(MAX_RESULT_CHARS);
    const mediumText = toText(medium);
    expect(mediumText.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(JSON.parse(mediumText)).toEqual(medium);

    const huge = { text: 'x'.repeat(MAX_RESULT_CHARS * 2) };
    const hugeText = toText(huge);
    expect(hugeText.length).toBeLessThan(MAX_RESULT_CHARS + 500);
    expect(hugeText).toMatch(/Result truncated at 100000 of \d+ characters/);
  });
});
