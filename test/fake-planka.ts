// A tiny in-memory imitation of the Planka 2.2 REST routes this server calls.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export const API_KEY = 'test-api-key';
export const USERNAME = 'demo';
export const PASSWORD = 'demo-password';

type Row = Record<string, any>;

export interface RecordedRequest {
  method: string;
  path: string;
  body: any;
  headers: Record<string, string | string[] | undefined>;
}

export interface FakePlanka {
  url: string;
  requests: RecordedRequest[];
  db: {
    projects: Row[];
    boards: Row[];
    lists: Row[];
    cards: Row[];
    labels: Row[];
    cardLabels: Row[];
    taskLists: Row[];
    tasks: Row[];
    comments: Row[];
    users: Row[];
    projectManagers: Row[];
    boardMemberships: Row[];
    cardMemberships: Row[];
  };
  close(): Promise<void>;
}

export async function startFakePlanka(): Promise<FakePlanka> {
  let nextId = 1000;
  const newId = () => String(nextId++);
  const validTokens = new Set<string>();

  const db: FakePlanka['db'] = {
    // User 1 owns the API key. User 3 stands in for someone Planka won't add to a board.
    users: [
      { id: '1', name: 'Demo User', username: 'demo' },
      { id: '2', name: 'Alex Owner', username: 'alex' },
      { id: '3', name: 'Gone User', username: 'gone' },
    ],
    projectManagers: [
      { id: '15', projectId: '10', userId: '1' },
      { id: '16', projectId: '10', userId: '2' },
      { id: '17', projectId: '10', userId: '3' },
    ],
    projects: [
      { id: '10', name: 'Home' },
      { id: '11', name: 'Shared' },
    ],
    boards: [
      { id: '20', projectId: '10', name: 'Chores', position: 65536 },
      { id: '21', projectId: '10', name: 'Projects', position: 131072 },
    ],
    boardMemberships: [
      { id: '25', boardId: '20', userId: '1', role: 'editor' },
      { id: '26', boardId: '21', userId: '1', role: 'editor' },
    ],
    lists: [
      { id: '30', boardId: '20', type: 'active', name: 'To Do', position: 65536 },
      { id: '31', boardId: '20', type: 'active', name: 'Doing', position: 131072 },
      { id: '32', boardId: '20', type: 'closed', name: 'Done', position: 196608 },
      { id: '33', boardId: '20', type: 'archive', name: null, position: null },
      { id: '34', boardId: '20', type: 'trash', name: null, position: null },
      { id: '35', boardId: '21', type: 'active', name: 'Backlog', position: 65536 },
      { id: '36', boardId: '21', type: 'archive', name: null, position: null },
    ],
    cards: [
      { id: '40', boardId: '20', listId: '30', type: 'project', position: 65536, name: 'Take out trash', description: null, dueDate: null, createdAt: '2026-12-01T00:00:00.000Z' },
      { id: '41', boardId: '20', listId: '30', type: 'project', position: 131072, name: 'Clean gutters', description: 'Before the snow', dueDate: '2026-12-20T17:00:00.000Z', isDueCompleted: false, createdAt: '2026-12-02T00:00:00.000Z' },
      { id: '42', boardId: '20', listId: '31', type: 'project', position: 65536, name: 'Fix fence', description: null, dueDate: null, createdAt: '2026-12-03T00:00:00.000Z' },
    ],
    labels: [
      { id: '50', boardId: '20', position: 65536, name: 'Urgent', color: 'berry-red' },
      { id: '51', boardId: '20', position: 131072, name: 'Outdoor', color: 'fresh-salad' },
    ],
    cardLabels: [{ id: '60', cardId: '41', labelId: '51' }],
    taskLists: [{ id: '70', cardId: '41', position: 65536, name: 'Steps' }],
    tasks: [
      { id: '80', taskListId: '70', position: 65536, name: 'Get ladder', isCompleted: true },
      { id: '81', taskListId: '70', position: 131072, name: 'Scoop leaves', isCompleted: false },
    ],
    comments: [{ id: '90', cardId: '41', userId: '1', text: 'Rain on Saturday', createdAt: '2026-12-05T10:00:00.000Z' }],
    cardMemberships: [{ id: '95', cardId: '42', userId: '1' }],
  };

  const requests: RecordedRequest[] = [];

  const cardIncluded = (cardIds: string[]) => {
    const taskLists = db.taskLists.filter((tl) => cardIds.includes(tl.cardId));
    return {
      cardLabels: db.cardLabels.filter((cl) => cardIds.includes(cl.cardId)),
      cardMemberships: db.cardMemberships.filter((m) => cardIds.includes(m.cardId)),
      taskLists,
      tasks: db.tasks.filter((t) => taskLists.some((tl) => tl.id === t.taskListId)),
      users: db.users,
    };
  };

  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : undefined;
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const method = req.method ?? 'GET';
    requests.push({ method, path, body: structuredClone(body), headers: req.headers });

    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const notFound = (what: string) => send(404, { code: 'E_NOT_FOUND', message: `${what} not found` });
    const m = (pattern: RegExp) => pattern.exec(`${method} ${path}`);

    // --- auth ---
    if (method === 'POST' && path === '/api/access-tokens') {
      if (body?.emailOrUsername === USERNAME && body?.password === PASSWORD) {
        const token = `token-${newId()}`;
        validTokens.add(token);
        return send(200, { item: token });
      }
      return send(401, { code: 'E_UNAUTHORIZED', message: 'Invalid credentials' });
    }
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (req.headers['x-api-key'] !== API_KEY && !(bearer && validTokens.has(bearer))) {
      return send(401, { code: 'E_UNAUTHORIZED', message: 'Access token is missing, invalid or expired' });
    }

    let match: RegExpExecArray | null;

    if ((match = m(/^GET \/api\/projects$/))) {
      return send(200, {
        items: db.projects,
        included: { boards: db.boards, boardMemberships: db.boardMemberships, projectManagers: db.projectManagers, users: db.users },
      });
    }

    if ((match = m(/^GET \/api\/boards\/(\d+)$/))) {
      const board = db.boards.find((b) => b.id === match![1]);
      if (!board) return notFound('Board');
      const lists = db.lists.filter((l) => l.boardId === board.id);
      const finite = lists.filter((l) => l.type === 'active' || l.type === 'closed').map((l) => l.id);
      const cards = db.cards.filter((c) => finite.includes(c.listId));
      return send(200, {
        item: board,
        included: {
          boardMemberships: db.boardMemberships.filter((bm) => bm.boardId === board.id),
          labels: db.labels.filter((l) => l.boardId === board.id),
          lists,
          cards,
          ...cardIncluded(cards.map((c) => c.id)),
          projects: db.projects.filter((p) => p.id === board.projectId),
        },
      });
    }

    if ((match = m(/^DELETE \/api\/projects\/(\d+)$/))) {
      const idx = db.projects.findIndex((p) => p.id === match![1]);
      if (idx < 0 || match[1] === '11') return notFound('Project');
      if (db.boards.some((b) => b.projectId === match![1])) {
        return send(422, { code: 'E_UNPROCESSABLE_ENTITY', message: 'Must not have boards' });
      }
      const [project] = db.projects.splice(idx, 1);
      return send(200, { item: project });
    }

    if ((match = m(/^DELETE \/api\/boards\/(\d+)$/))) {
      const idx = db.boards.findIndex((b) => b.id === match![1]);
      if (idx < 0) return notFound('Board');
      const [board] = db.boards.splice(idx, 1);
      const listIds = db.lists.filter((l) => l.boardId === board.id).map((l) => l.id);
      db.lists = db.lists.filter((l) => l.boardId !== board.id);
      db.cards = db.cards.filter((c) => !listIds.includes(c.listId));
      db.boardMemberships = db.boardMemberships.filter((bm) => bm.boardId !== board.id);
      return send(200, { item: board });
    }

    if ((match = m(/^DELETE \/api\/lists\/(\d+)$/))) {
      const list = db.lists.find((l) => l.id === match![1]);
      if (!list) return notFound('List');
      if (!['active', 'closed'].includes(list.type)) {
        return send(403, { code: 'E_FORBIDDEN', message: 'Not enough rights' });
      }
      const trash = db.lists.find((l) => l.boardId === list.boardId && l.type === 'trash');
      const cards = db.cards.filter((c) => c.listId === list.id);
      for (const card of cards) Object.assign(card, { listId: trash!.id, position: null });
      db.lists = db.lists.filter((l) => l.id !== list.id);
      return send(200, { item: list, included: { cards } });
    }

    if ((match = m(/^GET \/api\/lists\/(\d+)$/))) {
      const list = db.lists.find((l) => l.id === match![1]);
      if (!list || !['active', 'closed'].includes(list.type)) return notFound('List');
      const cards = db.cards.filter((c) => c.listId === list.id);
      return send(200, { item: list, included: { cards, ...cardIncluded(cards.map((c) => c.id)) } });
    }

    if ((match = m(/^POST \/api\/projects\/(\d+)\/boards$/))) {
      // Project 11 stands in for one where the user is not a project manager.
      if (!db.projects.some((p) => p.id === match![1]) || match[1] === '11') return notFound('Project');
      if (typeof body?.position !== 'number' || !body.name) {
        return send(400, { code: 'E_MISSING_OR_INVALID_PARAMS', message: 'Missing params' });
      }
      const board = { id: newId(), projectId: match[1], name: body.name, position: body.position };
      db.boards.push(board);
      db.boardMemberships.push({ id: newId(), boardId: board.id, userId: '1', role: 'editor' });
      for (const type of ['archive', 'trash']) {
        db.lists.push({ id: newId(), boardId: board.id, type, name: null, position: null });
      }
      return send(200, { item: board });
    }

    if ((match = m(/^POST \/api\/boards\/(\d+)\/board-memberships$/))) {
      if (!['editor', 'viewer'].includes(body?.role) || !body.userId) {
        return send(400, { code: 'E_MISSING_OR_INVALID_PARAMS', message: 'Missing params' });
      }
      if (body.userId === '3') return notFound('User');
      if (db.boardMemberships.some((bm) => bm.boardId === match![1] && bm.userId === body.userId)) {
        return send(409, { code: 'E_CONFLICT', message: 'User already a board member' });
      }
      const bm = { id: newId(), boardId: match[1], userId: body.userId, role: body.role };
      db.boardMemberships.push(bm);
      return send(200, { item: bm });
    }

    if ((match = m(/^POST \/api\/boards\/(\d+)\/lists$/))) {
      if (!body?.type || typeof body.position !== 'number' || !body.name) {
        return send(400, { code: 'E_MISSING_OR_INVALID_PARAMS', message: 'Missing params' });
      }
      const list = { id: newId(), boardId: match[1], type: body.type, name: body.name, position: body.position };
      db.lists.push(list);
      return send(200, { item: list });
    }

    if ((match = m(/^POST \/api\/boards\/(\d+)\/labels$/))) {
      const label = { id: newId(), boardId: match[1], position: body.position, name: body.name, color: body.color };
      db.labels.push(label);
      return send(200, { item: label });
    }

    if ((match = m(/^GET \/api\/cards\/(\d+)$/))) {
      const card = db.cards.find((c) => c.id === match![1]);
      if (!card) return notFound('Card');
      return send(200, { item: card, included: cardIncluded([card.id]) });
    }

    if ((match = m(/^POST \/api\/lists\/(\d+)\/cards$/))) {
      const list = db.lists.find((l) => l.id === match![1]);
      if (!list) return notFound('List');
      if (!['project', 'story'].includes(body?.type)) {
        return send(400, { code: 'E_MISSING_OR_INVALID_PARAMS', message: 'type is required' });
      }
      if (typeof body.position !== 'number') {
        return send(422, { code: 'E_UNPROCESSABLE_ENTITY', message: 'Position must be present' });
      }
      const card = {
        id: newId(),
        boardId: list.boardId,
        listId: list.id,
        type: body.type,
        position: body.position,
        name: body.name,
        description: body.description ?? null,
        dueDate: body.dueDate ?? null,
        isDueCompleted: body.isDueCompleted ?? null,
        createdAt: '2026-12-11T00:00:00.000Z',
      };
      db.cards.push(card);
      return send(200, { item: card });
    }

    if ((match = m(/^PATCH \/api\/cards\/(\d+)$/))) {
      const card = db.cards.find((c) => c.id === match![1]);
      if (!card) return notFound('Card');
      if (body.description === '') {
        return send(400, { code: 'E_MISSING_OR_INVALID_PARAMS', message: 'description must not be empty' });
      }
      if (body.listId) {
        const boardId = body.boardId ?? card.boardId;
        const list = db.lists.find((l) => l.id === body.listId && l.boardId === boardId);
        if (!list) return notFound('List');
        if (['active', 'closed'].includes(list.type) && typeof body.position !== 'number') {
          return send(422, { code: 'E_UNPROCESSABLE_ENTITY', message: 'Position must be present' });
        }
        if (!['active', 'closed'].includes(list.type)) body.position = null;
      }
      Object.assign(card, body);
      return send(200, { item: card });
    }

    if ((match = m(/^DELETE \/api\/cards\/(\d+)$/))) {
      const idx = db.cards.findIndex((c) => c.id === match![1]);
      if (idx < 0) return notFound('Card');
      const [card] = db.cards.splice(idx, 1);
      return send(200, { item: card });
    }

    if ((match = m(/^GET \/api\/cards\/(\d+)\/comments$/))) {
      return send(200, { items: db.comments.filter((c) => c.cardId === match![1]), included: { users: db.users } });
    }

    if ((match = m(/^POST \/api\/cards\/(\d+)\/comments$/))) {
      const comment = { id: newId(), cardId: match[1], userId: '1', text: body.text, createdAt: '2026-12-11T01:00:00.000Z' };
      db.comments.push(comment);
      return send(200, { item: comment });
    }

    if ((match = m(/^POST \/api\/cards\/(\d+)\/card-labels$/))) {
      if (db.cardLabels.some((cl) => cl.cardId === match![1] && cl.labelId === body.labelId)) {
        return send(409, { code: 'E_CONFLICT', message: 'Label already in card' });
      }
      const cl = { id: newId(), cardId: match[1], labelId: body.labelId };
      db.cardLabels.push(cl);
      return send(200, { item: cl });
    }

    if ((match = m(/^DELETE \/api\/cards\/(\d+)\/card-labels\/labelId:(\d+)$/))) {
      const idx = db.cardLabels.findIndex((cl) => cl.cardId === match![1] && cl.labelId === match![2]);
      if (idx < 0) return notFound('Label');
      const [cl] = db.cardLabels.splice(idx, 1);
      return send(200, { item: cl });
    }

    if ((match = m(/^POST \/api\/cards\/(\d+)\/task-lists$/))) {
      const tl = { id: newId(), cardId: match[1], position: body.position, name: body.name };
      db.taskLists.push(tl);
      return send(200, { item: tl });
    }

    if ((match = m(/^POST \/api\/task-lists\/(\d+)\/tasks$/))) {
      const task = { id: newId(), taskListId: match[1], position: body.position, name: body.name, isCompleted: body.isCompleted ?? false };
      db.tasks.push(task);
      return send(200, { item: task });
    }

    if ((match = m(/^PATCH \/api\/tasks\/(\d+)$/))) {
      const task = db.tasks.find((t) => t.id === match![1]);
      if (!task) return notFound('Task');
      Object.assign(task, body);
      return send(200, { item: task });
    }

    return send(404, { code: 'E_NOT_FOUND', message: `No route ${method} ${path}` });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    db,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
