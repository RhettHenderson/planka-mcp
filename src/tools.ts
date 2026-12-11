import type { CallToolResult, McpServer, RegisteredTool } from '@modelcontextprotocol/server';
import * as z from 'zod';

import type { ToolPolicy } from './config.js';
import { PlankaError, type PlankaClient } from './planka/client.js';
import { appendPositions, positionFor, POSITION_GAP } from './planka/positions.js';
import type { BoardIncluded, Id, Label, List } from './planka/types.js';
import { FINITE_LIST_TYPES, LABEL_COLORS } from './planka/types.js';
import { cardUrl, describeCard, labelName, summarizeBoard, userName } from './planka/views.js';

export interface ToolDeps {
  client: PlankaClient;
  /** Public Planka URL, used to build links to boards and cards. */
  baseUrl: string;
  /** Which tools to expose. Defaults to all. */
  policy?: ToolPolicy;
  /** Audit log for tool calls. Defaults to stderr. */
  log?: (message: string) => void;
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

export class ToolInputError extends Error {
  override name = 'ToolInputError';
}

/** Claude truncates tool results near 150k characters; stay well under. */
export const MAX_RESULT_CHARS = 100_000;

export function toText(result: unknown): string {
  const text = JSON.stringify(result, null, 2);
  if (text.length <= MAX_RESULT_CHARS) return text;
  // Retry without indentation before cutting anything off.
  const dense = JSON.stringify(result);
  if (dense.length <= MAX_RESULT_CHARS) return dense;
  return (
    dense.slice(0, MAX_RESULT_CHARS) +
    `\n\n[Result truncated at ${MAX_RESULT_CHARS} of ${dense.length} characters. ` +
    'Narrow the request, for example get_card for one card or find_cards with a boardId.]'
  );
}

async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const result = await fn();
    return { content: [{ type: 'text', text: toText(result) }] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: 'text', text: message }] };
  }
}

/** Only ids are logged, never card text, so the audit log stays free of task contents. */
function describeArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  return Object.entries(args as Record<string, unknown>)
    .filter(([key, value]) => /Id$/.test(key) && typeof value === 'string')
    .map(([key, value]) => `${key}=${value as string}`)
    .join(' ');
}

/**
 * Wraps McpServer.registerTool so every tool gets the same policy filter and
 * audit logging without repeating it in each definition.
 */
function policyServer(
  server: McpServer,
  policy: ToolPolicy,
  log: (message: string) => void,
): Pick<McpServer, 'registerTool'> {
  const disabled = new Set<string>(policy.disabled);
  const registerTool = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, cb: Function) => {
    const wrapped = async (...cbArgs: unknown[]) => {
      const started = Date.now();
      const result = (await cb(...cbArgs)) as CallToolResult;
      const outcome = result.isError ? 'error' : 'ok';
      const detail = result.isError ? ` error="${String((result.content[0] as { text?: string })?.text).slice(0, 200)}"` : '';
      log(`[tool] ${name} ${outcome} ${Date.now() - started}ms ${describeArgs(cbArgs[0])}${detail}`.trimEnd());
      return result;
    };
    const tool = (server.registerTool as Function).call(server, name, config, wrapped) as RegisteredTool;
    const readOnly = config.annotations?.readOnlyHint === true;
    if (disabled.has(name) || (policy.readOnly && !readOnly)) tool.remove();
    return tool;
  };
  return { registerTool: registerTool as unknown as McpServer['registerTool'] };
}

const id = (what: string) =>
  z
    .string()
    .regex(/^\d{1,20}$/, `${what} must be a numeric Planka id (as a string)`)
    .describe(`${what} (numeric string id from Planka)`);

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Accepts ISO 8601; a bare date becomes noon UTC so it lands on that day in most timezones. */
export function normalizeDueDate(value: string): string {
  const input = DATE_ONLY.test(value) ? `${value}T12:00:00.000Z` : value;
  const ms = Date.parse(input);
  if (Number.isNaN(ms)) {
    throw new ToolInputError(`dueDate "${value}" is not a valid ISO 8601 date or date-time`);
  }
  return new Date(ms).toISOString();
}

const dueDateSchema = z
  .string()
  .describe(
    'Due date in ISO 8601, e.g. "2026-12-24T17:00:00-05:00". A bare date ("2026-12-24") is stored as noon UTC.',
  );

const placementSchema = z
  .enum(['top', 'bottom'])
  .default('bottom')
  .describe('Where to place the item among its siblings');

/** Find labels by id or case-insensitive name. Throws listing valid labels if any are unknown. */
export function resolveLabels(wanted: string[], labels: Label[]): Label[] {
  const missing: string[] = [];
  const found = wanted.map((w) => {
    const needle = w.trim().toLowerCase();
    const match =
      labels.find((l) => l.id === w) ?? labels.find((l) => l.name?.toLowerCase() === needle);
    if (!match) missing.push(w);
    return match;
  });
  if (missing.length) {
    const available = labels.map((l) => `"${labelName(l)}" (${l.id})`).join(', ') || 'none';
    throw new ToolInputError(
      `Unknown label(s): ${missing.join(', ')}. Labels on this board: ${available}. ` +
        'Use create_label to add a new one.',
    );
  }
  return [...new Map(found.map((l) => [l!.id, l!])).values()];
}

const confirmNameSchema = z
  .string()
  .min(1)
  .describe('The exact current name, as a check that the right one is being deleted');

/** Guards against deleting the wrong thing because of a mistyped or stale id. */
function checkConfirmName(kind: string, actual: string, confirmName: string): void {
  if (actual.trim().toLowerCase() !== confirmName.trim().toLowerCase()) {
    throw new ToolInputError(
      `Not deleted: ${kind} is named "${actual}", not "${confirmName}". ` +
        'Check the id, and pass the exact name as confirmName.',
    );
  }
}

function findList(included: BoardIncluded, listId: Id, boardId: Id): List {
  const list = included.lists?.find((l) => l.id === listId);
  if (!list) {
    throw new ToolInputError(
      `List ${listId} is not on board ${boardId}. Call get_board to see its lists; ` +
        'for a move to another board, pass that boardId.',
    );
  }
  return list;
}

function cardPositionsInList(included: BoardIncluded, listId: Id, excludeCardId?: Id) {
  return (included.cards ?? [])
    .filter((c) => c.listId === listId && c.id !== excludeCardId)
    .map((c) => c.position);
}

// -----------------------------------------------------------------------------
// Tool registration
// -----------------------------------------------------------------------------

export function registerTools(mcpServer: McpServer, deps: ToolDeps): void {
  const { client, baseUrl } = deps;
  const server = policyServer(
    mcpServer,
    deps.policy ?? { readOnly: false, disabled: [] },
    deps.log ?? ((m) => console.error(m)),
  );

  // ---- Read tools ----------------------------------------------------------

  server.registerTool(
    'list_projects',
    {
      title: 'List projects and boards',
      description:
        'List every Planka project the user can see, with the boards in each. ' +
        'Start here to find board ids.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () =>
      run(async () => {
        const res = await client.getProjects();
        const boards = res.included?.boards ?? [];
        return res.items.map((project) => ({
          id: project.id,
          name: project.name,
          boards: boards
            .filter((b) => b.projectId === project.id)
            .sort((a, b) => a.position - b.position)
            .map((b) => ({ id: b.id, name: b.name })),
        }));
      }),
  );

  server.registerTool(
    'get_board',
    {
      title: 'Get board',
      description:
        'Show a board: its lists in order with their cards (name, due date, labels, ' +
        'members, task progress), plus the board labels, members, and the ids of its ' +
        'archive and trash lists. Use this to find list ids and card ids.',
      inputSchema: z.object({ boardId: id('Board id') }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ boardId }) =>
      run(async () => {
        const res = await client.getBoard(boardId);
        return summarizeBoard(res.item, res.included ?? {}, { baseUrl });
      }),
  );

  server.registerTool(
    'get_card',
    {
      title: 'Get card details',
      description:
        'Full details of one card: description, due date, list, labels, members, ' +
        'task lists with task ids, and comments.',
      inputSchema: z.object({ cardId: id('Card id') }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ cardId }) =>
      run(async () => {
        const cardRes = await client.getCard(cardId);
        const card = cardRes.item;
        const [boardRes, commentsRes] = await Promise.all([
          client.getBoard(card.boardId),
          client.getComments(cardId),
        ]);
        const list = boardRes.included?.lists?.find((l) => l.id === card.listId);
        return describeCard(
          card,
          cardRes.included ?? {},
          boardRes.included?.labels ?? [],
          list,
          commentsRes.items,
          commentsRes.included?.users ?? [],
          { baseUrl },
        );
      }),
  );

  server.registerTool(
    'find_cards',
    {
      title: 'Find cards',
      description:
        'Search card names and descriptions (case-insensitive substring) on one board, ' +
        'or on every board when boardId is omitted. Searches open kanban lists only, ' +
        'not archive or trash.',
      inputSchema: z.object({
        query: z.string().min(1).describe('Text to look for'),
        boardId: id('Board id').optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ query, boardId }) =>
      run(async () => {
        let boardIds: Id[];
        if (boardId) {
          boardIds = [boardId];
        } else {
          const projects = await client.getProjects();
          boardIds = (projects.included?.boards ?? []).map((b) => b.id);
        }
        const needle = query.toLowerCase();
        const matches = [];
        for (const bId of boardIds) {
          const res = await client.getBoard(bId);
          const listsById = new Map((res.included?.lists ?? []).map((l) => [l.id, l]));
          for (const card of res.included?.cards ?? []) {
            const haystack = `${card.name}\n${card.description ?? ''}`.toLowerCase();
            if (!haystack.includes(needle)) continue;
            const list = listsById.get(card.listId);
            matches.push({
              id: card.id,
              name: card.name,
              board: res.item.name,
              boardId: res.item.id,
              list: list?.name ?? list?.type,
              listId: card.listId,
              dueDate: card.dueDate ?? undefined,
              url: cardUrl(baseUrl, card.id),
            });
          }
        }
        return { query, count: matches.length, cards: matches };
      }),
  );

  // ---- Card write tools ----------------------------------------------------

  server.registerTool(
    'create_card',
    {
      title: 'Create card',
      description:
        'Create a card (task) in a list. Optionally set a description (Markdown), due date, ' +
        'labels (existing label names or ids), and a checklist of tasks.',
      inputSchema: z.object({
        listId: id('List id'),
        name: z.string().min(1).max(1024).describe('Card title'),
        description: z.string().max(1048576).optional().describe('Markdown description'),
        dueDate: dueDateSchema.optional(),
        placement: placementSchema,
        labels: z
          .array(z.string().min(1))
          .optional()
          .describe('Existing label names or ids to attach'),
        tasks: z
          .array(z.string().min(1).max(1024))
          .optional()
          .describe('Checklist items to add to the card'),
        taskListName: z
          .string()
          .min(1)
          .max(128)
          .default('Tasks')
          .describe('Name of the checklist when tasks are given'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (args) =>
      run(async () => {
        const listRes = await client.getList(args.listId);
        const list = listRes.item;

        let labels: Label[] = [];
        if (args.labels?.length) {
          const boardRes = await client.getBoard(list.boardId);
          labels = resolveLabels(args.labels, boardRes.included?.labels ?? []);
        }
        const dueDate = args.dueDate ? normalizeDueDate(args.dueDate) : undefined;

        const position = positionFor(
          args.placement,
          (listRes.included?.cards ?? []).map((c) => c.position),
        );
        const { item: card } = await client.createCard(list.id, {
          name: args.name,
          position,
          ...(args.description ? { description: args.description } : {}),
          ...(dueDate ? { dueDate } : {}),
        });

        for (const label of labels) {
          await client.addLabelToCard(card.id, label.id);
        }

        const createdTasks: { id: Id; name: string }[] = [];
        if (args.tasks?.length) {
          const { item: taskList } = await client.createTaskList(card.id, {
            position: POSITION_GAP,
            name: args.taskListName,
          });
          const positions = appendPositions(args.tasks.length, []);
          for (const [i, name] of args.tasks.entries()) {
            const { item: task } = await client.createTask(taskList.id, {
              name,
              position: positions[i]!,
            });
            createdTasks.push({ id: task.id, name: task.name });
          }
        }

        return {
          created: true,
          card: {
            id: card.id,
            name: card.name,
            listId: card.listId,
            listName: list.name,
            boardId: card.boardId,
            dueDate: card.dueDate ?? undefined,
            url: cardUrl(baseUrl, card.id),
          },
          labels: labels.map(labelName),
          tasks: createdTasks,
        };
      }),
  );

  server.registerTool(
    'update_card',
    {
      title: 'Update card',
      description:
        'Change a card\'s title, description, or due date, or mark its due date done. ' +
        'Pass null for description or dueDate to clear it. Use move_card to change lists.',
      inputSchema: z.object({
        cardId: id('Card id'),
        name: z.string().min(1).max(1024).optional(),
        description: z.string().max(1048576).nullable().optional(),
        dueDate: dueDateSchema.nullable().optional(),
        isDueCompleted: z.boolean().optional().describe('Mark the due date as done or not done'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ cardId, name, description, dueDate, isDueCompleted }) =>
      run(async () => {
        const patch: Record<string, unknown> = {};
        if (name !== undefined) patch.name = name;
        // Planka rejects "" for description; treat it as clearing.
        if (description !== undefined) patch.description = description === '' ? null : description;
        if (dueDate !== undefined) patch.dueDate = dueDate === null ? null : normalizeDueDate(dueDate);
        if (isDueCompleted !== undefined) patch.isDueCompleted = isDueCompleted;
        if (Object.keys(patch).length === 0) {
          throw new ToolInputError('Nothing to update: pass at least one field to change');
        }
        const { item: card } = await client.updateCard(cardId, patch);
        return {
          updated: true,
          card: {
            id: card.id,
            name: card.name,
            description: card.description,
            dueDate: card.dueDate,
            isDueCompleted: card.isDueCompleted ?? undefined,
            url: cardUrl(baseUrl, card.id),
          },
        };
      }),
  );

  server.registerTool(
    'move_card',
    {
      title: 'Move card',
      description:
        'Move a card to another list, on the same board or (with boardId) another board. ' +
        'Moving into a list of type "closed" marks the card done in Planka.',
      inputSchema: z.object({
        cardId: id('Card id'),
        listId: id('Destination list id'),
        boardId: id('Destination board id (only for moves to another board)').optional(),
        placement: placementSchema,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    ({ cardId, listId, boardId, placement }) =>
      run(async () => {
        const { item: card } = await client.getCard(cardId);
        const targetBoardId = boardId ?? card.boardId;
        const boardRes = await client.getBoard(targetBoardId);
        const included = boardRes.included ?? {};
        const target = findList(included, listId, targetBoardId);

        const patch: Record<string, unknown> = { listId };
        if (targetBoardId !== card.boardId) patch.boardId = targetBoardId;
        if (FINITE_LIST_TYPES.includes(target.type)) {
          patch.position = positionFor(placement, cardPositionsInList(included, listId, cardId));
        }

        const { item: moved } = await client.updateCard(cardId, patch);
        return {
          moved: true,
          card: { id: moved.id, name: moved.name, url: cardUrl(baseUrl, moved.id) },
          from: { boardId: card.boardId, listId: card.listId },
          to: { boardId: moved.boardId, listId: moved.listId, listName: target.name ?? target.type },
        };
      }),
  );

  server.registerTool(
    'archive_card',
    {
      title: 'Archive card',
      description:
        'Move a card to its board\'s archive list. Reversible with move_card; ' +
        'prefer this over delete_card.',
      inputSchema: z.object({ cardId: id('Card id') }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ cardId }) =>
      run(async () => {
        const { item: card } = await client.getCard(cardId);
        const boardRes = await client.getBoard(card.boardId);
        const archive = boardRes.included?.lists?.find((l) => l.type === 'archive');
        if (!archive) {
          throw new ToolInputError(`Board ${card.boardId} has no archive list`);
        }
        await client.updateCard(cardId, { listId: archive.id });
        return { archived: true, card: { id: card.id, name: card.name }, archiveListId: archive.id };
      }),
  );

  server.registerTool(
    'delete_card',
    {
      title: 'Delete card',
      description:
        'Permanently delete a card with its tasks, comments and attachments. ' +
        'This cannot be undone; use archive_card unless the user asked for deletion.',
      inputSchema: z.object({ cardId: id('Card id') }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ cardId }) =>
      run(async () => {
        const { item: card } = await client.deleteCard(cardId);
        return { deleted: true, card: { id: card.id, name: card.name } };
      }),
  );

  server.registerTool(
    'add_comment',
    {
      title: 'Add comment',
      description: 'Add a comment (Markdown) to a card.',
      inputSchema: z.object({
        cardId: id('Card id'),
        text: z.string().min(1).max(1048576),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    ({ cardId, text }) =>
      run(async () => {
        const { item } = await client.createComment(cardId, text);
        return { created: true, comment: { id: item.id, cardId: item.cardId, createdAt: item.createdAt } };
      }),
  );

  // ---- Tasks ---------------------------------------------------------------

  server.registerTool(
    'add_tasks',
    {
      title: 'Add checklist tasks',
      description:
        'Append checklist tasks to a card. Adds to the task list named taskListName ' +
        '(created if missing), or to the card\'s first task list when no name is given.',
      inputSchema: z.object({
        cardId: id('Card id'),
        tasks: z.array(z.string().min(1).max(1024)).min(1),
        taskListName: z.string().min(1).max(128).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    ({ cardId, tasks, taskListName }) =>
      run(async () => {
        const cardRes = await client.getCard(cardId);
        const taskLists = [...(cardRes.included?.taskLists ?? [])].sort(
          (a, b) => a.position - b.position,
        );
        let taskList = taskListName
          ? taskLists.find((tl) => tl.name.toLowerCase() === taskListName.toLowerCase())
          : taskLists[0];

        if (!taskList) {
          ({ item: taskList } = await client.createTaskList(cardId, {
            name: taskListName ?? 'Tasks',
            position: positionFor('bottom', taskLists.map((tl) => tl.position)),
          }));
        }

        const existing = (cardRes.included?.tasks ?? [])
          .filter((t) => t.taskListId === taskList.id)
          .map((t) => t.position);
        const positions = appendPositions(tasks.length, existing);
        const created = [];
        for (const [i, name] of tasks.entries()) {
          const { item } = await client.createTask(taskList.id, { name, position: positions[i]! });
          created.push({ id: item.id, name: item.name });
        }
        return { taskList: { id: taskList.id, name: taskList.name }, created };
      }),
  );

  server.registerTool(
    'update_task',
    {
      title: 'Update checklist task',
      description: 'Rename a checklist task or mark it complete/incomplete. Task ids come from get_card.',
      inputSchema: z.object({
        taskId: id('Task id'),
        name: z.string().min(1).max(1024).optional(),
        isCompleted: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ taskId, name, isCompleted }) =>
      run(async () => {
        if (name === undefined && isCompleted === undefined) {
          throw new ToolInputError('Nothing to update: pass name and/or isCompleted');
        }
        const { item } = await client.updateTask(taskId, {
          ...(name !== undefined ? { name } : {}),
          ...(isCompleted !== undefined ? { isCompleted } : {}),
        });
        return { updated: true, task: { id: item.id, name: item.name, isCompleted: item.isCompleted } };
      }),
  );

  // ---- Boards, lists and labels --------------------------------------------

  server.registerTool(
    'create_board',
    {
      title: 'Create board',
      description:
        'Create a board in a project, with starter lists (default: To Do, Doing, and a ' +
        'closed Done list). The project\'s other managers are added as board editors. ' +
        'Only works in projects where the Planka user is a project manager.',
      inputSchema: z.object({
        projectId: id('Project id'),
        name: z.string().min(1).max(128).describe('Board name'),
        lists: z
          .array(
            z.object({
              name: z.string().min(1).max(128),
              type: z.enum(['active', 'closed']).default('active'),
            }),
          )
          .default([
            { name: 'To Do', type: 'active' },
            { name: 'Doing', type: 'active' },
            { name: 'Done', type: 'closed' },
          ])
          .describe('Lists to create, left to right. Pass [] for an empty board.'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    ({ projectId, name, lists }) =>
      run(async () => {
        const projects = await client.getProjects();
        const project = projects.items.find((p) => p.id === projectId);
        if (!project) {
          throw new ToolInputError(
            `Project ${projectId} is not visible to the Planka user. Call list_projects for ids.`,
          );
        }
        const siblings = (projects.included?.boards ?? [])
          .filter((b) => b.projectId === projectId)
          .map((b) => b.position);

        let board;
        try {
          ({ item: board } = await client.createBoard(projectId, {
            name,
            position: positionFor('bottom', siblings),
          }));
        } catch (error) {
          // Planka answers 404 rather than 403 when the user is not a project manager.
          if (error instanceof PlankaError && error.status === 404) {
            throw new ToolInputError(
              `Planka refused to create a board in "${project.name}": the Planka user must be a ` +
                'project manager of that project. Ask the user to add it under the project\'s ' +
                'Managers. That needs the Planka user to have the Project owner or Admin role, ' +
                'and a private project must be made shared first.',
            );
          }
          throw error;
        }

        const positions = appendPositions(lists.length, []);
        const created = [];
        for (const [i, list] of lists.entries()) {
          const { item } = await client.createList(board.id, { ...list, position: positions[i]! });
          created.push({ id: item.id, name: item.name, type: item.type });
        }

        // Planka only makes the creator a member. Add the project's other managers as
        // editors so the people who run the project can work on the new board too.
        const boardRes = await client.getBoard(board.id);
        const members = new Set((boardRes.included?.boardMemberships ?? []).map((m) => m.userId));
        const users = new Map((projects.included?.users ?? []).map((u) => [u.id, u]));
        const managerIds = [
          ...new Set(
            (projects.included?.projectManagers ?? [])
              .filter((pm) => pm.projectId === projectId)
              .map((pm) => pm.userId),
          ),
        ].filter((userId) => !members.has(userId));
        const editorsAdded: string[] = [];
        const editorsNotAdded: { user: string; reason: string }[] = [];
        for (const userId of managerIds) {
          const who = userName(users.get(userId)) ?? userId;
          try {
            await client.addBoardMember(board.id, userId, 'editor');
            editorsAdded.push(who);
          } catch (error) {
            editorsNotAdded.push({ user: who, reason: error instanceof Error ? error.message : String(error) });
          }
        }

        return {
          created: true,
          board: { id: board.id, name: board.name, projectId, url: `${baseUrl}/boards/${board.id}` },
          lists: created,
          editorsAdded,
          ...(editorsNotAdded.length ? { editorsNotAdded } : {}),
        };
      }),
  );

  server.registerTool(
    'delete_board',
    {
      title: 'Delete board',
      description:
        'Permanently delete a board with all its lists, cards, tasks and comments. This cannot ' +
        'be undone. Only use when the user explicitly asks; confirmName must be the board\'s ' +
        'exact name. Needs the Planka user to be a manager of the board\'s project.',
      inputSchema: z.object({ boardId: id('Board id'), confirmName: confirmNameSchema }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ boardId, confirmName }) =>
      run(async () => {
        const { item: board, included } = await client.getBoard(boardId);
        checkConfirmName('the board', board.name, confirmName);
        const cardCount = (included?.cards ?? []).length;
        try {
          await client.deleteBoard(boardId);
        } catch (error) {
          if (error instanceof PlankaError && error.status === 404) {
            throw new ToolInputError(
              `Planka refused to delete "${board.name}": the Planka user must be a manager of the ` +
                'board\'s project.',
            );
          }
          throw error;
        }
        return { deleted: true, board: { id: board.id, name: board.name, projectId: board.projectId }, cardsDeleted: cardCount };
      }),
  );

  server.registerTool(
    'delete_project',
    {
      title: 'Delete project',
      description:
        'Permanently delete an empty project. Planka refuses while it still has boards, so ' +
        'delete those first. Only use when the user explicitly asks; confirmName must be the ' +
        'project\'s exact name. Needs the Planka user to be a manager of the project.',
      inputSchema: z.object({ projectId: id('Project id'), confirmName: confirmNameSchema }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ projectId, confirmName }) =>
      run(async () => {
        const projects = await client.getProjects();
        const project = projects.items.find((p) => p.id === projectId);
        if (!project) {
          throw new ToolInputError(
            `Project ${projectId} is not visible to the Planka user. Call list_projects for ids.`,
          );
        }
        checkConfirmName('the project', project.name, confirmName);
        const boards = (projects.included?.boards ?? []).filter((b) => b.projectId === projectId);
        if (boards.length) {
          throw new ToolInputError(
            `Not deleted: "${project.name}" still has ${boards.length} board(s): ` +
              `${boards.map((b) => `"${b.name}" (${b.id})`).join(', ')}. Planka only deletes empty ` +
              'projects, so delete those boards first if that is what the user wants.',
          );
        }
        try {
          await client.deleteProject(projectId);
        } catch (error) {
          if (error instanceof PlankaError && error.status === 404) {
            throw new ToolInputError(
              `Planka refused to delete "${project.name}": the Planka user must be a manager of it.`,
            );
          }
          throw error;
        }
        return { deleted: true, project: { id: project.id, name: project.name } };
      }),
  );

  server.registerTool(
    'create_list',
    {
      title: 'Create list',
      description:
        'Add a list (column) to a board. Type "closed" makes it a done-style list: ' +
        'cards moved into it are marked closed.',
      inputSchema: z.object({
        boardId: id('Board id'),
        name: z.string().min(1).max(128),
        type: z.enum(['active', 'closed']).default('active'),
        placement: z
          .enum(['left', 'right'])
          .default('right')
          .describe('Put the list before (left) or after (right) the existing lists'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    ({ boardId, name, type, placement }) =>
      run(async () => {
        const boardRes = await client.getBoard(boardId);
        const siblings = (boardRes.included?.lists ?? [])
          .filter((l) => FINITE_LIST_TYPES.includes(l.type))
          .map((l) => l.position);
        const position = positionFor(placement === 'left' ? 'top' : 'bottom', siblings);
        const { item } = await client.createList(boardId, { name, type, position });
        return { created: true, list: { id: item.id, name: item.name, type: item.type, boardId } };
      }),
  );

  server.registerTool(
    'delete_list',
    {
      title: 'Delete list',
      description:
        'Delete a list (column). Planka moves any cards in it to the board\'s trash list ' +
        '(get_board shows its id), so they can be moved back with move_card. Only use when ' +
        'the user asks; to keep the cards in view, move them to another list first.',
      inputSchema: z.object({ listId: id('List id') }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ listId }) =>
      run(async () => {
        const { item, included } = await client.deleteList(listId);
        const cards = included?.cards ?? [];
        return {
          deleted: true,
          list: { id: item.id, name: item.name, boardId: item.boardId },
          cardsMovedToTrash: cards.map((c) => ({ id: c.id, name: c.name })),
          ...(cards.length ? { trashListId: cards[0]!.listId } : {}),
        };
      }),
  );

  server.registerTool(
    'create_label',
    {
      title: 'Create label',
      description: 'Create a label on a board so it can be attached to cards.',
      inputSchema: z.object({
        boardId: id('Board id'),
        name: z.string().min(1).max(128),
        color: z.enum(LABEL_COLORS).describe('One of Planka\'s named label colors'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    ({ boardId, name, color }) =>
      run(async () => {
        const boardRes = await client.getBoard(boardId);
        const existing = boardRes.included?.labels ?? [];
        const duplicate = existing.find((l) => l.name?.toLowerCase() === name.toLowerCase());
        if (duplicate) {
          return { created: false, reason: 'A label with this name already exists', label: duplicate };
        }
        const position = positionFor('bottom', existing.map((l) => l.position));
        const { item } = await client.createLabel(boardId, { name, color, position });
        return { created: true, label: { id: item.id, name: item.name, color: item.color } };
      }),
  );

  server.registerTool(
    'set_card_labels',
    {
      title: 'Add or remove card labels',
      description:
        'Attach and/or detach labels on a card. Labels are given by name or id and must ' +
        'already exist on the card\'s board.',
      inputSchema: z.object({
        cardId: id('Card id'),
        add: z.array(z.string().min(1)).optional().describe('Label names or ids to attach'),
        remove: z.array(z.string().min(1)).optional().describe('Label names or ids to detach'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ cardId, add = [], remove = [] }) =>
      run(async () => {
        if (!add.length && !remove.length) {
          throw new ToolInputError('Pass labels in add and/or remove');
        }
        const cardRes = await client.getCard(cardId);
        const boardRes = await client.getBoard(cardRes.item.boardId);
        const boardLabels = boardRes.included?.labels ?? [];
        const toAdd = resolveLabels(add, boardLabels);
        const toRemove = resolveLabels(remove, boardLabels);
        const current = new Set((cardRes.included?.cardLabels ?? []).map((cl) => cl.labelId));

        for (const label of toAdd) {
          if (!current.has(label.id)) await client.addLabelToCard(cardId, label.id);
          current.add(label.id);
        }
        for (const label of toRemove) {
          if (current.has(label.id)) await client.removeLabelFromCard(cardId, label.id);
          current.delete(label.id);
        }

        const byId = new Map(boardLabels.map((l) => [l.id, l]));
        return {
          cardId,
          labels: [...current].map((lid) => (byId.get(lid) ? labelName(byId.get(lid)!) : lid)),
        };
      }),
  );
}
