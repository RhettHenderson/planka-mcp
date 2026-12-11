// Compact, model-friendly views of Planka API responses.

import type {
  BoardIncluded,
  Card,
  CardIncluded,
  CardLabel,
  CardMembership,
  Comment,
  Id,
  Label,
  List,
  Task,
  TaskList,
  User,
} from './types.js';
import { FINITE_LIST_TYPES } from './types.js';

function groupBy<T>(items: T[] | undefined, key: (item: T) => Id): Map<Id, T[]> {
  const map = new Map<Id, T[]>();
  for (const item of items ?? []) {
    const k = key(item);
    const bucket = map.get(k);
    if (bucket) bucket.push(item);
    else map.set(k, [item]);
  }
  return map;
}

function byPosition<T extends { position: number | null }>(a: T, b: T): number {
  return (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER);
}

export function cardUrl(baseUrl: string, cardId: Id): string {
  return `${baseUrl}/cards/${cardId}`;
}

export function labelName(label: Label): string {
  return label.name ?? `(${label.color})`;
}

export function userName(user: User | undefined): string | undefined {
  if (!user) return undefined;
  return user.username ? `${user.name} (@${user.username})` : user.name;
}

interface CardContext {
  labelsById: Map<Id, Label>;
  usersById: Map<Id, User>;
  cardLabelsByCard: Map<Id, CardLabel[]>;
  membershipsByCard: Map<Id, CardMembership[]>;
  taskListsByCard: Map<Id, TaskList[]>;
  tasksByTaskList: Map<Id, Task[]>;
}

function buildContext(included: BoardIncluded | CardIncluded, labels: Label[] = []): CardContext {
  return {
    labelsById: new Map(labels.map((l) => [l.id, l])),
    usersById: new Map((included.users ?? []).map((u) => [u.id, u])),
    cardLabelsByCard: groupBy(included.cardLabels, (cl) => cl.cardId),
    membershipsByCard: groupBy(included.cardMemberships, (m) => m.cardId),
    taskListsByCard: groupBy(included.taskLists, (tl) => tl.cardId),
    tasksByTaskList: groupBy(included.tasks, (t) => t.taskListId),
  };
}

function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(obj).filter(
      ([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0),
    ),
  ) as Partial<T>;
}

function summarizeCard(card: Card, ctx: CardContext) {
  const labels = (ctx.cardLabelsByCard.get(card.id) ?? [])
    .map((cl) => ctx.labelsById.get(cl.labelId))
    .filter((l): l is Label => Boolean(l))
    .map(labelName);
  const members = (ctx.membershipsByCard.get(card.id) ?? [])
    .map((m) => userName(ctx.usersById.get(m.userId)))
    .filter((n): n is string => Boolean(n));
  const tasks = (ctx.taskListsByCard.get(card.id) ?? []).flatMap(
    (tl) => ctx.tasksByTaskList.get(tl.id) ?? [],
  );
  const done = tasks.filter((t) => t.isCompleted).length;

  return compact({
    id: card.id,
    name: card.name,
    dueDate: card.dueDate,
    dueCompleted: card.dueDate ? Boolean(card.isDueCompleted) : undefined,
    labels,
    members,
    tasks: tasks.length ? `${done}/${tasks.length}` : undefined,
    hasDescription: card.description ? true : undefined,
  });
}

export function summarizeBoard(
  board: { id: Id; name: string; projectId: Id },
  included: BoardIncluded,
  options: { baseUrl: string },
) {
  const labels = [...(included.labels ?? [])].sort((a, b) => a.position - b.position);
  const ctx = buildContext(included, labels);
  const cardsByList = groupBy(included.cards, (c) => c.listId);
  const allLists = included.lists ?? [];

  const lists = allLists
    .filter((l) => FINITE_LIST_TYPES.includes(l.type))
    .sort(byPosition)
    .map((list) => ({
      id: list.id,
      name: list.name,
      type: list.type,
      cards: [...(cardsByList.get(list.id) ?? [])].sort(byPosition).map((c) => summarizeCard(c, ctx)),
    }));

  const members = (included.boardMemberships ?? []).map((m) =>
    compact({ userId: m.userId, name: userName(ctx.usersById.get(m.userId)), role: m.role }),
  );

  return {
    board: {
      id: board.id,
      name: board.name,
      projectId: board.projectId,
      url: `${options.baseUrl}/boards/${board.id}`,
    },
    lists,
    archiveListId: allLists.find((l) => l.type === 'archive')?.id,
    trashListId: allLists.find((l) => l.type === 'trash')?.id,
    labels: labels.map((l) => compact({ id: l.id, name: l.name, color: l.color })),
    members,
  };
}

export function describeCard(
  card: Card,
  included: CardIncluded,
  labels: Label[],
  list: List | undefined,
  comments: Comment[],
  commentUsers: User[],
  options: { baseUrl: string },
) {
  const ctx = buildContext(included, labels);
  for (const u of commentUsers) ctx.usersById.set(u.id, u);

  const taskLists = [...(ctx.taskListsByCard.get(card.id) ?? [])]
    .sort((a, b) => a.position - b.position)
    .map((tl) => ({
      id: tl.id,
      name: tl.name,
      tasks: [...(ctx.tasksByTaskList.get(tl.id) ?? [])]
        .sort((a, b) => a.position - b.position)
        .map((t) => ({ id: t.id, name: t.name, isCompleted: t.isCompleted })),
    }));

  const summary = summarizeCard(card, ctx);

  return compact({
    id: card.id,
    name: card.name,
    url: cardUrl(options.baseUrl, card.id),
    boardId: card.boardId,
    listId: card.listId,
    listName: list?.name ?? list?.type,
    listType: list?.type,
    description: card.description,
    dueDate: card.dueDate,
    dueCompleted: card.dueDate ? Boolean(card.isDueCompleted) : undefined,
    labels: summary.labels,
    members: summary.members,
    taskLists,
    comments: [...comments]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((c) =>
        compact({
          id: c.id,
          author: c.userId ? userName(ctx.usersById.get(c.userId)) : undefined,
          createdAt: c.createdAt,
          text: c.text,
        }),
      ),
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  });
}
