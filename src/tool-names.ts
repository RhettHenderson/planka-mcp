/** Every tool this server can expose. Kept in sync with tools.ts by a test. */
export const TOOL_NAMES = [
  'list_projects',
  'get_board',
  'get_card',
  'find_cards',
  'create_card',
  'update_card',
  'move_card',
  'archive_card',
  'delete_card',
  'add_comment',
  'add_tasks',
  'update_task',
  'create_board',
  'delete_board',
  'delete_project',
  'create_list',
  'delete_list',
  'create_label',
  'set_card_labels',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];
