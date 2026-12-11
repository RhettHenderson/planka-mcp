# planka-mcp

An [MCP](https://modelcontextprotocol.io) server for [Planka](https://planka.app) 2.x. It
lets Claude (claude.ai, the desktop and mobile apps, Claude Duet, Claude Code) read your boards
and create, move and update cards over HTTPS.

- Streamable HTTP transport, built on the MCP TypeScript SDK v2 (stateless, one server
  instance per request, also answers 2025-era clients).
- Bearer-token auth that matches the "API key" sign-in method of Claude's custom connectors.
- Tool policy for unattended agents: read-only mode, or hide specific tools such as the delete tools.
- Audit log of every tool call (tool, outcome, duration, ids; never card text).
- Talks to Planka with a per-user API key (`X-Api-Key`) or a username and password.
- Written against the Planka **v2.2.0** API routes.

## Tools

| Tool | What it does |
| --- | --- |
| `list_projects` | Projects and their boards. Start here to find board ids. |
| `get_board` | A board's lists in order, with cards (due date, labels, members, task progress), labels, members, and the archive/trash list ids. |
| `get_card` | One card in full: description, list, labels, members, checklists with task ids, comments. |
| `find_cards` | Case-insensitive search of card names and descriptions on one board or all boards. |
| `create_card` | New card in a list, with optional description, due date, labels and checklist tasks. Top or bottom of the list. |
| `update_card` | Change title, description or due date (`null` clears), or mark the due date done. |
| `move_card` | Move to another list, on the same board or another board. Top or bottom. |
| `archive_card` | Move a card to its board's archive list (reversible). |
| `delete_card` | Permanently delete a card. |
| `add_comment` | Comment on a card. |
| `add_tasks` | Append checklist tasks to a card, creating the task list if needed. |
| `update_task` | Rename a task or tick it off. |
| `create_board` | New board in a project, with starter lists (default To Do, Doing, Done). Adds the project's other managers as editors. Needs the Planka user to be a project manager. |
| `delete_board` | Permanently delete a board and everything on it. Needs the board's exact name as `confirmName`, and project manager rights. |
| `delete_project` | Permanently delete an empty project (Planka refuses while it has boards). Needs the exact name as `confirmName`. |
| `create_list` | New list (column), `active` or `closed` (a "done" list). |
| `delete_list` | Delete a list. Planka moves its cards to the board's trash, from where `move_card` can bring them back. |
| `create_label` | New board label (skips names that already exist). |
| `set_card_labels` | Attach and detach labels by name or id. |

Ids are Planka's numeric ids, passed as strings. Due dates take ISO 8601; a bare date such as
`2026-12-24` is stored as noon UTC so it shows on that day in American and European timezones.
Results over 100,000 characters are compacted, then truncated with a hint, to stay under
Claude's ~150,000-character tool result limit.

## Configuration

Copy `.env.example` to `.env` and fill it in. The main settings:

| Variable | Purpose |
| --- | --- |
| `PLANKA_URL` | Where the server calls the Planka API. Can be an internal address. |
| `PLANKA_PUBLIC_URL` | Planka address used in links returned to Claude (defaults to `PLANKA_URL`). |
| `PLANKA_API_KEY` | Planka API key. Only an admin can create one (Administration → Users → the user's menu). |
| `MCP_AUTH_TOKEN` | Secret clients send as `Authorization: Bearer <token>`. 32+ characters, required. |
| `MCP_ALLOWED_HOSTS` | Public hostname(s) of the tunnel. Other `Host` headers get 403. |
| `MCP_READ_ONLY` | `true` hides every tool that changes Planka. |
| `MCP_DISABLED_TOOLS` | Comma-separated tools to hide, e.g. `delete_card,delete_list,delete_board,delete_project`. Unknown names stop startup. |

Generate the token with:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Consider a separate Planka user (for example `claude`) that is a member of only the boards it
should touch, and use its API key. Its changes then show under its own name, and it cannot see
your other boards.

## Running

Locally (Node.js 22 or newer):

```powershell
npm install
npm run build
npm start
```

`npm run dev` reloads on change. The server logs its address, by default
`http://127.0.0.1:3333/mcp`, and the tool policy in force. `GET /healthz` answers without auth.

With Docker, next to `cloudflared`: see [`docker-compose.yml`](docker-compose.yml). It joins
cloudflared's Docker network, publishes no host port, and runs with a read-only filesystem and
no Linux capabilities.

```powershell
docker compose up -d --build
docker logs -f planka-mcp
```

## Exposing it to Claude

Claude's custom connectors (and so Claude Duet, which uses your account's connectors) reach MCP
servers from Anthropic's cloud, over HTTPS on port 443. [docs/deploy.md](docs/deploy.md) walks
through doing that securely with a Cloudflare Tunnel: no open router ports, the bearer token,
a Host allow-list, and a Cloudflare firewall rule that only admits Anthropic's published IP
ranges.

Adding it in Claude: **Settings → Connectors → Add custom connector**, URL
`https://<your hostname>/mcp`, sign-in method **API key**, Send as **Authorization: Bearer**,
key = your `MCP_AUTH_TOKEN`.

Claude Code:

```powershell
claude mcp add --transport http planka https://<your hostname>/mcp --header "Authorization: Bearer <MCP_AUTH_TOKEN>"
```

## Development

```powershell
npm test           # unit tests + end-to-end tests against an in-memory fake Planka
npm run typecheck  # src and tests
npm run build      # compile to dist/
```

The end-to-end tests start the real HTTP server and drive it with the official MCP client SDK, so
they cover auth, transport, the tool policy and every tool. They use a fake Planka
(`test/fake-planka.ts`) that mimics the 2.2 routes, so run a quick manual check against a real
instance after upgrading Planka.

### Layout

```
src/
  index.ts          entry point: config, start the HTTP server, graceful shutdown
  config.ts         environment variable parsing and validation
  http.ts           node:http server: /healthz, bearer auth, Host checks, MCP handler
  server.ts         McpServer factory (one instance per request)
  tools.ts          tool definitions, tool policy, audit log, result size cap
  tool-names.ts     the list of tool names
  planka/
    client.ts       Planka REST client (API key or login, error mapping)
    types.ts        Planka API object shapes
    views.ts        compact board/card summaries returned to the model
    positions.ts    Planka position math (65536 gaps)
test/
  fake-planka.ts    in-memory Planka imitation
  *.test.ts         vitest suites
docs/
  deploy.md         secure exposure with a Cloudflare Tunnel
```
