// Shapes of the Planka 2.x REST API objects this server uses.
// Only the fields we rely on are typed; Planka returns more.

export type Id = string;

export type ListType = 'active' | 'closed' | 'archive' | 'trash';
export type CardType = 'project' | 'story';

export interface Project {
  id: Id;
  name: string;
  description?: string | null;
}

export interface Board {
  id: Id;
  projectId: Id;
  name: string;
  position: number;
}

export interface BoardMembership {
  id: Id;
  boardId: Id;
  userId: Id;
  role: 'editor' | 'viewer';
}

export interface ProjectManager {
  id: Id;
  projectId: Id;
  userId: Id;
}

export interface List {
  id: Id;
  boardId: Id;
  type: ListType;
  name: string | null;
  position: number | null;
  color?: string | null;
}

export interface Card {
  id: Id;
  boardId: Id;
  listId: Id;
  creatorUserId?: Id | null;
  type: CardType;
  position: number | null;
  name: string;
  description: string | null;
  dueDate: string | null;
  isDueCompleted?: boolean | null;
  isClosed?: boolean;
  createdAt?: string;
  updatedAt?: string | null;
}

export interface Label {
  id: Id;
  boardId: Id;
  position: number;
  name: string | null;
  color: string;
}

export interface CardLabel {
  id: Id;
  cardId: Id;
  labelId: Id;
}

export interface CardMembership {
  id: Id;
  cardId: Id;
  userId: Id;
}

export interface TaskList {
  id: Id;
  cardId: Id;
  position: number;
  name: string;
}

export interface Task {
  id: Id;
  taskListId: Id;
  position: number;
  name: string;
  isCompleted: boolean;
  assigneeUserId?: Id | null;
}

export interface User {
  id: Id;
  name: string;
  username?: string | null;
  email?: string;
}

export interface Comment {
  id: Id;
  cardId: Id;
  userId: Id | null;
  text: string;
  createdAt: string;
}

export interface ItemResponse<T, I = Record<string, unknown>> {
  item: T;
  included?: I;
}

export interface ItemsResponse<T, I = Record<string, unknown>> {
  items: T[];
  included?: I;
}

export interface ProjectsIncluded {
  boards?: Board[];
  boardMemberships?: BoardMembership[];
  projectManagers?: ProjectManager[];
  users?: User[];
}

export interface BoardIncluded {
  boardMemberships?: BoardMembership[];
  labels?: Label[];
  lists?: List[];
  cards?: Card[];
  cardMemberships?: CardMembership[];
  cardLabels?: CardLabel[];
  taskLists?: TaskList[];
  tasks?: Task[];
  users?: User[];
  projects?: Project[];
}

export interface ListIncluded {
  cards?: Card[];
  cardLabels?: CardLabel[];
  cardMemberships?: CardMembership[];
  taskLists?: TaskList[];
  tasks?: Task[];
  users?: User[];
}

export interface CardIncluded {
  cardMemberships?: CardMembership[];
  cardLabels?: CardLabel[];
  taskLists?: TaskList[];
  tasks?: Task[];
  users?: User[];
}

export interface CommentsIncluded {
  users?: User[];
}

export const LABEL_COLORS = [
  'muddy-grey',
  'autumn-leafs',
  'morning-sky',
  'antique-blue',
  'egg-yellow',
  'desert-sand',
  'dark-granite',
  'fresh-salad',
  'lagoon-blue',
  'midnight-blue',
  'light-orange',
  'pumpkin-orange',
  'light-concrete',
  'sunny-grass',
  'navy-blue',
  'lilac-eyes',
  'apricot-red',
  'orange-peel',
  'silver-glint',
  'bright-moss',
  'deep-ocean',
  'summer-sky',
  'berry-red',
  'light-cocoa',
  'grey-stone',
  'tank-green',
  'coral-green',
  'sugar-plum',
  'pink-tulip',
  'shady-rust',
  'wet-rock',
  'wet-moss',
  'turquoise-sea',
  'lavender-fields',
  'piggy-red',
  'light-mud',
  'gun-metal',
  'modern-green',
  'french-coast',
  'sweet-lilac',
  'red-burgundy',
  'pirate-gold',
] as const;

export type LabelColor = (typeof LABEL_COLORS)[number];

/** List types that hold positioned cards on the kanban (Planka's "finite" lists). */
export const FINITE_LIST_TYPES: readonly ListType[] = ['active', 'closed'];
