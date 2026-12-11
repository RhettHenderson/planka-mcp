import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PlankaClient, PlankaError } from '../src/planka/client.js';
import { API_KEY, PASSWORD, startFakePlanka, USERNAME, type FakePlanka } from './fake-planka.js';

let planka: FakePlanka;

beforeEach(async () => {
  planka = await startFakePlanka();
});

afterEach(async () => {
  await planka.close();
});

describe('PlankaClient', () => {
  it('authenticates with the X-Api-Key header', async () => {
    const client = new PlankaClient({ baseUrl: planka.url, apiKey: API_KEY });
    const res = await client.getProjects();
    expect(res.items[0]?.name).toBe('Home');
    expect(planka.requests[0]?.headers['x-api-key']).toBe(API_KEY);
  });

  it('logs in with username and password, then reuses the token', async () => {
    const client = new PlankaClient({ baseUrl: planka.url, username: USERNAME, password: PASSWORD });
    await client.getProjects();
    await client.getBoard('20');
    const logins = planka.requests.filter((r) => r.path === '/api/access-tokens');
    expect(logins).toHaveLength(1);
    expect(planka.requests.at(-1)?.headers.authorization).toMatch(/^Bearer token-/);
  });

  it('turns Planka errors into PlankaError with status and code', async () => {
    const client = new PlankaClient({ baseUrl: planka.url, apiKey: API_KEY });
    const error = await client.getCard('999999').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlankaError);
    expect(error).toMatchObject({ status: 404, code: 'E_NOT_FOUND' });
  });

  it('reports a bad API key clearly', async () => {
    const client = new PlankaClient({ baseUrl: planka.url, apiKey: 'wrong' });
    await expect(client.getProjects()).rejects.toThrow(/401 E_UNAUTHORIZED/);
  });

  it('reports an unreachable server', async () => {
    const client = new PlankaClient({ baseUrl: 'http://127.0.0.1:1', apiKey: API_KEY, timeoutMs: 2000 });
    await expect(client.getProjects()).rejects.toThrow(/Could not reach Planka/);
  });

  it('builds the label-removal route Planka expects', async () => {
    const client = new PlankaClient({ baseUrl: planka.url, apiKey: API_KEY });
    await client.removeLabelFromCard('41', '51');
    expect(planka.requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/api/cards/41/card-labels/labelId:51' });
  });
});
