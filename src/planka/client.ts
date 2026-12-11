import type {
  Board,
  BoardIncluded,
  BoardMembership,
  Card,
  CardIncluded,
  CardLabel,
  CardType,
  Comment,
  CommentsIncluded,
  Id,
  ItemResponse,
  ItemsResponse,
  Label,
  LabelColor,
  List,
  ListIncluded,
  Project,
  ProjectsIncluded,
  Task,
  TaskList,
} from './types.js';

export class PlankaError extends Error {
  override name = 'PlankaError';

  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export interface PlankaClientOptions {
  baseUrl: string;
  apiKey?: string;
  username?: string;
  password?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export interface CreateCardInput {
  type?: CardType;
  position: number;
  name: string;
  description?: string | null;
  dueDate?: string;
  isDueCompleted?: boolean | null;
}

export interface UpdateCardInput {
  boardId?: Id;
  listId?: Id;
  position?: number | null;
  name?: string;
  description?: string | null;
  dueDate?: string | null;
  isDueCompleted?: boolean | null;
}

const enc = encodeURIComponent;

export class PlankaClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private accessToken?: string;
  private loginPromise?: Promise<string>;

  constructor(private readonly options: PlankaClientOptions) {
    if (!options.apiKey && !(options.username && options.password)) {
      throw new Error('PlankaClient needs an apiKey or a username and password');
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  // ---------------------------------------------------------------------------
  // Transport
  // ---------------------------------------------------------------------------

  private async rawRequest(
    method: Method,
    path: string,
    body: unknown,
    headers: Record<string, string>,
  ): Promise<Response> {
    const init: RequestInit = {
      method,
      headers: { accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(this.timeoutMs),
    };
    if (body !== undefined) {
      (init.headers as Record<string, string>)['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, init);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new PlankaError(`Could not reach Planka at ${this.baseUrl}: ${reason}`, 0);
    }
  }

  private async authHeaders(forceLogin = false): Promise<Record<string, string>> {
    if (this.options.apiKey) {
      return { 'x-api-key': this.options.apiKey };
    }
    if (forceLogin) this.accessToken = undefined;
    if (!this.accessToken) {
      this.loginPromise ??= this.login().finally(() => {
        this.loginPromise = undefined;
      });
      this.accessToken = await this.loginPromise;
    }
    return { authorization: `Bearer ${this.accessToken}` };
  }

  private async login(): Promise<string> {
    const res = await this.rawRequest(
      'POST',
      '/api/access-tokens',
      { emailOrUsername: this.options.username, password: this.options.password },
      {},
    );
    const payload = await readJson(res);
    if (res.ok && typeof payload?.item === 'string') {
      return payload.item;
    }
    if (typeof payload?.pendingToken === 'string') {
      throw new PlankaError(
        `Planka login needs an extra step (${String(payload.step ?? 'unknown')}), such as ` +
          'accepting terms or a TOTP code. Log in once in the web UI, or use PLANKA_API_KEY instead.',
        res.status,
        payload.code as string | undefined,
      );
    }
    throw toPlankaError(res, payload, 'Planka login failed');
  }

  async request<T>(method: Method, path: string, body?: unknown): Promise<T> {
    let res = await this.rawRequest(method, path, body, await this.authHeaders());

    // Session tokens can expire or be revoked; retry once with a fresh login.
    if (res.status === 401 && !this.options.apiKey) {
      res = await this.rawRequest(method, path, body, await this.authHeaders(true));
    }

    const payload = await readJson(res);
    if (!res.ok) {
      throw toPlankaError(res, payload, `Planka ${method} ${path} failed`);
    }
    return payload as T;
  }

  // ---------------------------------------------------------------------------
  // Projects and boards
  // ---------------------------------------------------------------------------

  getProjects() {
    return this.request<ItemsResponse<Project, ProjectsIncluded>>('GET', '/api/projects');
  }

  getBoard(boardId: Id) {
    return this.request<ItemResponse<Board, BoardIncluded>>('GET', `/api/boards/${enc(boardId)}`);
  }

  /** Planka only lets project managers create boards. The creator becomes an editor of it. */
  createBoard(projectId: Id, input: { position: number; name: string }) {
    return this.request<ItemResponse<Board>>('POST', `/api/projects/${enc(projectId)}/boards`, input);
  }

  /** Project managers only. Deletes every list and card on the board. */
  deleteBoard(boardId: Id) {
    return this.request<ItemResponse<Board>>('DELETE', `/api/boards/${enc(boardId)}`);
  }

  /** Project managers only, and Planka refuses while the project still has boards. */
  deleteProject(projectId: Id) {
    return this.request<ItemResponse<Project>>('DELETE', `/api/projects/${enc(projectId)}`);
  }

  /** Only project managers may add members, and only Admin or Project owner users may add others. */
  addBoardMember(boardId: Id, userId: Id, role: 'editor' | 'viewer' = 'editor') {
    return this.request<ItemResponse<BoardMembership>>(
      'POST',
      `/api/boards/${enc(boardId)}/board-memberships`,
      { userId, role },
    );
  }

  // ---------------------------------------------------------------------------
  // Lists
  // ---------------------------------------------------------------------------

  getList(listId: Id) {
    return this.request<ItemResponse<List, ListIncluded>>('GET', `/api/lists/${enc(listId)}`);
  }

  createList(boardId: Id, input: { type: 'active' | 'closed'; position: number; name: string }) {
    return this.request<ItemResponse<List>>('POST', `/api/boards/${enc(boardId)}/lists`, input);
  }

  /** Board editors only, kanban lists only. Planka moves the list's cards to the board's trash. */
  deleteList(listId: Id) {
    return this.request<ItemResponse<List, { cards?: Card[] }>>('DELETE', `/api/lists/${enc(listId)}`);
  }

  // ---------------------------------------------------------------------------
  // Cards
  // ---------------------------------------------------------------------------

  getCard(cardId: Id) {
    return this.request<ItemResponse<Card, CardIncluded>>('GET', `/api/cards/${enc(cardId)}`);
  }

  createCard(listId: Id, input: CreateCardInput) {
    return this.request<ItemResponse<Card>>('POST', `/api/lists/${enc(listId)}/cards`, {
      type: 'project',
      ...input,
    });
  }

  updateCard(cardId: Id, input: UpdateCardInput) {
    return this.request<ItemResponse<Card>>('PATCH', `/api/cards/${enc(cardId)}`, input);
  }

  deleteCard(cardId: Id) {
    return this.request<ItemResponse<Card>>('DELETE', `/api/cards/${enc(cardId)}`);
  }

  // ---------------------------------------------------------------------------
  // Labels
  // ---------------------------------------------------------------------------

  createLabel(boardId: Id, input: { position: number; name: string; color: LabelColor }) {
    return this.request<ItemResponse<Label>>('POST', `/api/boards/${enc(boardId)}/labels`, input);
  }

  addLabelToCard(cardId: Id, labelId: Id) {
    return this.request<ItemResponse<CardLabel>>('POST', `/api/cards/${enc(cardId)}/card-labels`, {
      labelId,
    });
  }

  removeLabelFromCard(cardId: Id, labelId: Id) {
    return this.request<ItemResponse<CardLabel>>(
      'DELETE',
      `/api/cards/${enc(cardId)}/card-labels/labelId:${enc(labelId)}`,
    );
  }

  // ---------------------------------------------------------------------------
  // Task lists and tasks
  // ---------------------------------------------------------------------------

  createTaskList(cardId: Id, input: { position: number; name: string }) {
    return this.request<ItemResponse<TaskList>>(
      'POST',
      `/api/cards/${enc(cardId)}/task-lists`,
      input,
    );
  }

  createTask(taskListId: Id, input: { position: number; name: string; isCompleted?: boolean }) {
    return this.request<ItemResponse<Task>>(
      'POST',
      `/api/task-lists/${enc(taskListId)}/tasks`,
      input,
    );
  }

  updateTask(taskId: Id, input: { name?: string; isCompleted?: boolean }) {
    return this.request<ItemResponse<Task>>('PATCH', `/api/tasks/${enc(taskId)}`, input);
  }

  deleteTask(taskId: Id) {
    return this.request<ItemResponse<Task>>('DELETE', `/api/tasks/${enc(taskId)}`);
  }

  // ---------------------------------------------------------------------------
  // Comments
  // ---------------------------------------------------------------------------

  getComments(cardId: Id) {
    return this.request<ItemsResponse<Comment, CommentsIncluded>>(
      'GET',
      `/api/cards/${enc(cardId)}/comments`,
    );
  }

  createComment(cardId: Id, text: string) {
    return this.request<ItemResponse<Comment>>('POST', `/api/cards/${enc(cardId)}/comments`, {
      text,
    });
  }
}

async function readJson(res: Response): Promise<Record<string, unknown> | undefined> {
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { message: text.slice(0, 300) };
  }
}

function toPlankaError(
  res: Response,
  payload: Record<string, unknown> | undefined,
  prefix: string,
): PlankaError {
  const code = typeof payload?.code === 'string' ? payload.code : undefined;
  const message = typeof payload?.message === 'string' ? payload.message : res.statusText;
  const problems = Array.isArray(payload?.problems) ? ` (${payload.problems.join('; ')})` : '';
  return new PlankaError(
    `${prefix}: ${res.status}${code ? ` ${code}` : ''} ${message}${problems}`.trim(),
    res.status,
    code,
  );
}
