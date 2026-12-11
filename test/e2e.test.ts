import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createHttpServer } from '../src/http.js';
import { PlankaClient } from '../src/planka/client.js';
import { TOOL_NAMES } from '../src/tool-names.js';
import { API_KEY, startFakePlanka, type FakePlanka } from './fake-planka.js';

const TOKEN = 'test-token-0123456789-abcdefghijklmnop';

let planka: FakePlanka;
let http: Server;
let baseUrl: string;
let client: Client;
const logs: string[] = [];

async function connect(token?: string) {
  const c = new Client({ name: 'planka-mcp-test', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: token ? { headers: { authorization: `Bearer ${token}` } } : {},
  });
  await c.connect(transport);
  return c;
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ type: string; text: string }>)[0]?.text ?? '';
  if (result.isError) return { error: text };
  return JSON.parse(text);
}

beforeAll(async () => {
  planka = await startFakePlanka();
  http = createHttpServer({
    client: new PlankaClient({ baseUrl: planka.url, apiKey: API_KEY }),
    baseUrl: 'https://todo.example.com',
    authToken: TOKEN,
    mcpPath: '/mcp',
    allowedHosts: [],
    log: (line) => logs.push(line),
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  client = await connect(TOKEN);
});

afterAll(async () => {
  await client?.close();
  await new Promise((resolve) => http.close(resolve));
  await planka.close();
});

beforeEach(() => {
  planka.requests.length = 0;
});

describe('HTTP endpoint', () => {
  it('serves a health check without auth', async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok' });
  });

  it('rejects MCP requests without the bearer token', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/Bearer/);
  });

  it('rejects a wrong token through the MCP client', async () => {
    await expect(connect('wrong-token-wrong-token-wrong-token')).rejects.toThrow();
  });

  it('returns 404 for other paths', async () => {
    expect((await fetch(`${baseUrl}/nope`)).status).toBe(404);
  });

  it('enforces allowed hosts when configured', async () => {
    const guarded = createHttpServer({
      client: new PlankaClient({ baseUrl: planka.url, apiKey: API_KEY }),
      baseUrl: 'https://todo.example.com',
      authToken: TOKEN,
      mcpPath: '/mcp',
      allowedHosts: ['mcp.example.com'],
      log: () => {},
    });
    await new Promise<void>((resolve) => guarded.listen(0, '127.0.0.1', resolve));
    const port = (guarded.address() as AddressInfo).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: '{}',
      });
      expect(res.status).toBe(403);
    } finally {
      await new Promise((resolve) => guarded.close(resolve));
    }
  });
});

describe('MCP tools', () => {
  it('lists the expected tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(tools.find((t) => t.name === 'delete_card')?.annotations?.destructiveHint).toBe(true);
  });

  it('list_projects nests boards under projects', async () => {
    expect(await call('list_projects')).toEqual([
      { id: '10', name: 'Home', boards: [{ id: '20', name: 'Chores' }, { id: '21', name: 'Projects' }] },
      { id: '11', name: 'Shared', boards: [] },
    ]);
  });

  it('get_board summarizes lists, cards, labels and special lists', async () => {
    const board = await call('get_board', { boardId: '20' });
    expect(board.board.url).toBe('https://todo.example.com/boards/20');
    expect(board.lists.map((l: { name: string }) => l.name)).toEqual(['To Do', 'Doing', 'Done']);
    expect(board.lists[0].cards[1]).toEqual({
      id: '41',
      name: 'Clean gutters',
      dueDate: '2026-12-20T17:00:00.000Z',
      dueCompleted: false,
      labels: ['Outdoor'],
      tasks: '1/2',
      hasDescription: true,
    });
    expect(board.archiveListId).toBe('33');
    expect(board.trashListId).toBe('34');
    expect(board.labels).toHaveLength(2);
  });

  it('get_card includes tasks, comments and list name', async () => {
    const card = await call('get_card', { cardId: '41' });
    expect(card).toMatchObject({
      name: 'Clean gutters',
      listName: 'To Do',
      description: 'Before the snow',
      labels: ['Outdoor'],
      url: 'https://todo.example.com/cards/41',
    });
    expect(card.taskLists[0].tasks.map((t: { name: string }) => t.name)).toEqual(['Get ladder', 'Scoop leaves']);
    expect(card.comments[0]).toMatchObject({ author: 'Demo User (@demo)', text: 'Rain on Saturday' });
  });

  it('find_cards searches every board when boardId is omitted', async () => {
    const res = await call('find_cards', { query: 'SNOW' });
    expect(res.count).toBe(1);
    expect(res.cards[0]).toMatchObject({ id: '41', board: 'Chores', list: 'To Do' });
  });

  it('create_card creates a card with labels, due date and tasks', async () => {
    const res = await call('create_card', {
      listId: '30',
      name: 'Buy salt',
      description: 'For the driveway',
      dueDate: '2026-12-15',
      labels: ['urgent', 'Outdoor'],
      tasks: ['Check garage', 'Go to store'],
    });
    expect(res.created).toBe(true);
    expect(res.labels).toEqual(['Urgent', 'Outdoor']);
    expect(res.tasks.map((t: { name: string }) => t.name)).toEqual(['Check garage', 'Go to store']);

    const createReq = planka.requests.find((r) => r.method === 'POST' && r.path === '/api/lists/30/cards');
    expect(createReq?.body).toMatchObject({
      type: 'project',
      name: 'Buy salt',
      description: 'For the driveway',
      dueDate: '2026-12-15T12:00:00.000Z',
      position: 131072 + 65536,
    });
    const stored = planka.db.cards.find((c) => c.id === res.card.id);
    expect(stored?.listId).toBe('30');
  });

  it('create_card can place a card at the top', async () => {
    const res = await call('create_card', { listId: '31', name: 'Top card', placement: 'top' });
    expect(planka.db.cards.find((c) => c.id === res.card.id)?.position).toBe(32768);
  });

  it('create_card refuses unknown labels before creating anything', async () => {
    const before = planka.db.cards.length;
    const res = await call('create_card', { listId: '30', name: 'X', labels: ['Nope'] });
    expect(res.error).toMatch(/Unknown label\(s\): Nope/);
    expect(planka.db.cards.length).toBe(before);
  });

  it('rejects malformed ids at the schema level', async () => {
    const result = await client.callTool({ name: 'get_card', arguments: { cardId: 'abc' } });
    expect(result.isError).toBe(true);
  });

  it('update_card edits fields and clears with null', async () => {
    const res = await call('update_card', { cardId: '41', name: 'Clean all gutters', dueDate: null, description: '' });
    expect(res.card).toMatchObject({ name: 'Clean all gutters', dueDate: null, description: null });
    expect(planka.requests.at(-1)?.body).toEqual({ name: 'Clean all gutters', description: null, dueDate: null });
  });

  it('update_card with no fields is an error', async () => {
    expect((await call('update_card', { cardId: '41' })).error).toMatch(/Nothing to update/);
  });

  it('move_card moves within a board to the bottom of the target list', async () => {
    const res = await call('move_card', { cardId: '40', listId: '32' });
    expect(res.to).toMatchObject({ listId: '32', listName: 'Done' });
    const patch = planka.requests.find((r) => r.method === 'PATCH');
    expect(patch?.body).toEqual({ listId: '32', position: 65536 });
  });

  it('move_card across boards sends the boardId', async () => {
    const res = await call('move_card', { cardId: '42', listId: '35', boardId: '21' });
    expect(res.to.boardId).toBe('21');
    expect(planka.requests.find((r) => r.method === 'PATCH')?.body).toEqual({ listId: '35', boardId: '21', position: 65536 });
  });

  it('move_card explains a list that is not on the board', async () => {
    const res = await call('move_card', { cardId: '41', listId: '35' });
    expect(res.error).toMatch(/not on board 20/);
  });

  it('archive_card moves the card to the archive list without a position', async () => {
    const res = await call('archive_card', { cardId: '41' });
    expect(res).toMatchObject({ archived: true, archiveListId: '33' });
    expect(planka.requests.find((r) => r.method === 'PATCH')?.body).toEqual({ listId: '33' });
  });

  it('add_comment posts to the card', async () => {
    const res = await call('add_comment', { cardId: '41', text: 'Done by Sunday' });
    expect(res.created).toBe(true);
    expect(planka.db.comments.at(-1)).toMatchObject({ cardId: '41', text: 'Done by Sunday' });
  });

  it('add_tasks appends to an existing named task list', async () => {
    const res = await call('add_tasks', { cardId: '41', taskListName: 'steps', tasks: ['Bag leaves'] });
    expect(res.taskList).toEqual({ id: '70', name: 'Steps' });
    expect(planka.db.tasks.at(-1)).toMatchObject({ taskListId: '70', name: 'Bag leaves', position: 196608 });
  });

  it('add_tasks creates a task list when the card has none', async () => {
    const res = await call('add_tasks', { cardId: '42', tasks: ['Buy posts'] });
    expect(res.taskList.name).toBe('Tasks');
  });

  it('update_task toggles completion', async () => {
    const res = await call('update_task', { taskId: '81', isCompleted: true });
    expect(res.task).toEqual({ id: '81', name: 'Scoop leaves', isCompleted: true });
  });

  it('create_board adds a board after the others with default lists', async () => {
    const res = await call('create_board', { projectId: '10', name: 'Garden' });
    expect(res.board).toMatchObject({ name: 'Garden', projectId: '10' });
    expect(res.board.url).toBe(`https://todo.example.com/boards/${res.board.id}`);
    expect(res.lists.map((l: { name: string; type: string }) => [l.name, l.type])).toEqual([
      ['To Do', 'active'],
      ['Doing', 'active'],
      ['Done', 'closed'],
    ]);
    const posts = planka.requests.filter((r) => r.method === 'POST');
    expect(posts[0]).toMatchObject({ path: '/api/projects/10/boards', body: { name: 'Garden', position: 131072 + 65536 } });
    expect(posts.filter((r) => r.path.endsWith('/lists')).map((r) => r.body.position)).toEqual([65536, 131072, 196608]);

    const board = await call('get_board', { boardId: res.board.id });
    expect(board.lists.map((l: { name: string }) => l.name)).toEqual(['To Do', 'Doing', 'Done']);
  });

  it('create_board adds the other project managers as editors and reports failures', async () => {
    const res = await call('create_board', { projectId: '10', name: 'Family', lists: [] });
    expect(res.editorsAdded).toEqual(['Alex Owner (@alex)']);
    expect(res.editorsNotAdded).toEqual([{ user: 'Gone User (@gone)', reason: expect.stringMatching(/404/) }]);
    const memberPosts = planka.requests.filter((r) => r.path === `/api/boards/${res.board.id}/board-memberships`);
    // The creator (user 1) is already a member, so only users 2 and 3 are tried.
    expect(memberPosts.map((r) => r.body)).toEqual([
      { userId: '2', role: 'editor' },
      { userId: '3', role: 'editor' },
    ]);
    expect(planka.db.boardMemberships.filter((bm) => bm.boardId === res.board.id).map((bm) => [bm.userId, bm.role])).toEqual([
      ['1', 'editor'],
      ['2', 'editor'],
    ]);
  });

  it('create_board can make an empty board', async () => {
    const res = await call('create_board', { projectId: '10', name: 'Blank', lists: [] });
    expect(res.lists).toEqual([]);
  });

  it('create_board explains when the user is not a project manager', async () => {
    const res = await call('create_board', { projectId: '11', name: 'Nope' });
    expect(res.error).toMatch(/must be a project manager/);
    const unknown = await call('create_board', { projectId: '12345', name: 'Nope' });
    expect(unknown.error).toMatch(/not visible/);
    expect(planka.requests.filter((r) => r.path === '/api/projects/12345/boards')).toEqual([]);
  });

  it('delete_board needs the exact name, then deletes the board and its cards', async () => {
    const { board } = await call('create_board', { projectId: '10', name: 'Scratch' });
    await call('create_card', { listId: (await call('get_board', { boardId: board.id })).lists[0].id, name: 'Temp' });

    const wrong = await call('delete_board', { boardId: board.id, confirmName: 'Chores' });
    expect(wrong.error).toMatch(/named "Scratch", not "Chores"/);
    expect(planka.requests.some((r) => r.method === 'DELETE')).toBe(false);

    const res = await call('delete_board', { boardId: board.id, confirmName: ' scratch ' });
    expect(res).toMatchObject({ deleted: true, board: { id: board.id, name: 'Scratch' }, cardsDeleted: 1 });
    expect(planka.db.boards.some((b) => b.id === board.id)).toBe(false);
  });

  it('delete_project refuses while boards remain and deletes an empty project', async () => {
    const busy = await call('delete_project', { projectId: '10', confirmName: 'Home' });
    expect(busy.error).toMatch(/still has \d+ board\(s\): "Chores" \(20\)/);

    planka.db.projects.push({ id: '12', name: 'Old Stuff' });
    expect((await call('delete_project', { projectId: '12', confirmName: 'Old' })).error).toMatch(/not "Old"/);
    expect(await call('delete_project', { projectId: '12', confirmName: 'Old Stuff' })).toEqual({
      deleted: true,
      project: { id: '12', name: 'Old Stuff' },
    });
    expect(planka.requests.filter((r) => r.method === 'DELETE').map((r) => r.path)).toEqual(['/api/projects/12']);

    expect((await call('delete_project', { projectId: '11', confirmName: 'Shared' })).error).toMatch(/must be a manager/);
  });

  it('delete_list moves its cards to the trash and reports them', async () => {
    const { board } = await call('create_board', { projectId: '10', name: 'Lists', lists: [{ name: 'Gone' }] });
    const listId = (await call('get_board', { boardId: board.id })).lists[0].id;
    const { card } = await call('create_card', { listId, name: 'Survivor' });

    const res = await call('delete_list', { listId });
    const trash = planka.db.lists.find((l) => l.boardId === board.id && l.type === 'trash')!;
    expect(res).toEqual({
      deleted: true,
      list: { id: listId, name: 'Gone', boardId: board.id },
      cardsMovedToTrash: [{ id: card.id, name: 'Survivor' }],
      trashListId: trash.id,
    });
    expect(planka.db.cards.find((c) => c.id === card.id)?.listId).toBe(trash.id);

    expect((await call('delete_list', { listId: trash.id })).error).toMatch(/403/);
  });

  it('create_list appends an active list', async () => {
    const res = await call('create_list', { boardId: '20', name: 'Waiting' });
    expect(res.list).toMatchObject({ name: 'Waiting', type: 'active' });
    expect(planka.requests.find((r) => r.method === 'POST')?.body).toEqual({ name: 'Waiting', type: 'active', position: 196608 + 65536 });
  });

  it('create_label skips duplicates by name', async () => {
    expect(await call('create_label', { boardId: '20', name: 'urgent', color: 'berry-red' })).toMatchObject({ created: false });
    expect(await call('create_label', { boardId: '20', name: 'Indoor', color: 'lagoon-blue' })).toMatchObject({
      created: true,
      label: { name: 'Indoor', color: 'lagoon-blue' },
    });
  });

  it('set_card_labels adds and removes labels idempotently', async () => {
    // Card 40 is still on board 20 (card 42 was moved to board 21 above).
    const res = await call('set_card_labels', { cardId: '40', add: ['Urgent', 'Urgent'], remove: ['Outdoor'] });
    expect(res.labels).toEqual(['Urgent']);
    const again = await call('set_card_labels', { cardId: '40', remove: ['urgent'] });
    expect(again.labels).toEqual([]);
  });

  it('delete_card removes the card', async () => {
    const res = await call('delete_card', { cardId: '42' });
    expect(res).toMatchObject({ deleted: true, card: { id: '42' } });
    expect(planka.db.cards.some((c) => c.id === '42')).toBe(false);
  });

  it('surfaces Planka errors as tool errors', async () => {
    const res = await call('get_card', { cardId: '999999' });
    expect(res.error).toMatch(/404 E_NOT_FOUND/);
  });
});
