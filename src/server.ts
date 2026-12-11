import { McpServer } from '@modelcontextprotocol/server';

import { registerTools, type ToolDeps } from './tools.js';
import { VERSION } from './version.js';

const INSTRUCTIONS = `Tools for a Planka kanban instance.
Hierarchy: project > board > list (column) > card > task list > task.
Ids are numeric strings. Typical flow: list_projects to find a board, get_board to see
its lists and cards, then create_card / move_card / update_card with those ids.
create_board needs the Planka user to be a manager of the project.
Prefer archive_card over delete_card unless the user explicitly asks to delete.
Deleting a board or project is permanent: only do it when the user explicitly asks, and
confirm which one with them first if there is any doubt.`;

/** Builds a fresh MCP server instance. Called once per HTTP request. */
export function createMcpServer(deps: ToolDeps): McpServer {
  const server = new McpServer(
    { name: 'planka-mcp', title: 'Planka', version: VERSION },
    { instructions: INSTRUCTIONS },
  );
  registerTools(server, deps);
  return server;
}
