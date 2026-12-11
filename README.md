# planka-mcp

An [MCP](https://modelcontextprotocol.io) server for [Planka](https://planka.app) 2.x. It
lets an AI assistant read your boards and create, move and update cards over HTTPS.

- Streamable HTTP transport, built on the MCP TypeScript SDK v2 (stateless, one server
  instance per request, also answers 2025-era clients).
- Required bearer-token auth on the MCP endpoint, safe to put behind a Cloudflare Tunnel.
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
| `delete_card` | Permanently delete a card (marked destructive). |
| `add_comment` | Comment on a card. |
| `add_tasks` | Append checklist tasks to a card, creating the task list if needed. |
| `update_task` | Rename a task or tick it off. |
| `create_list` | New list (column), `active` or `closed` (a "done" list). |
| `create_label` | New board label (skips names that already exist). |
| `set_card_labels` | Attach and detach labels by name or id. |

Ids are Planka's numeric ids, passed as strings. Due dates take ISO 8601; a bare date such as
`2026-12-24` is stored as noon UTC so it shows on that day in American and European timezones.

## Setup

Requires Node.js 22 or newer.

```powershell
npm install
copy .env.example .env
```

Then fill in `.env`:

1. **`PLANKA_URL`**: your Planka address, for example `https://todo.example.com`.
2. **`PLANKA_API_KEY`**: in Planka 2.2 only an admin can create API keys
   (Administration → Users → the user's menu → API key). Consider creating a separate Planka
   user such as `claude`, adding it only to the boards it should touch, and using that user's key.
   Its actions then show up under its own name, and it can't see other boards.
   (`PLANKA_USERNAME` / `PLANKA_PASSWORD` also work, but not for accounts with TOTP enabled.)
3. **`MCP_AUTH_TOKEN`**: a long random secret that MCP clients must send. Generate one with:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

Run it:

```powershell
npm run build
npm start
```

Or, during development, `npm run dev` (reloads on change). The server logs its address, by default
`http://127.0.0.1:3333/mcp`. `GET /healthz` answers without auth for uptime checks.

### Docker

```powershell
docker build -t planka-mcp .
docker run -d --name planka-mcp --restart unless-stopped --env-file .env -e HOST=0.0.0.0 -p 3333:3333 planka-mcp
```

## Exposing it with a Cloudflare Tunnel

Point a tunnel public hostname (for example `planka-mcp.example.com`) at
`http://<host running planka-mcp>:3333`. Then:

- Set `MCP_ALLOWED_HOSTS=planka-mcp.example.com` so requests with any other `Host` header are refused.
- Set `HOST=0.0.0.0` if `cloudflared` runs on a different machine or container; keep `127.0.0.1`
  if it runs on the same host.
- Optionally add a Cloudflare WAF rate-limit rule on the hostname. The bearer token is the only
  thing guarding write access to your boards, so keep it secret and rotate it if it leaks.

## Connecting a client

Claude Code:

```powershell
claude mcp add --transport http planka https://planka-mcp.example.com/mcp --header "Authorization: Bearer <MCP_AUTH_TOKEN>"
```

Any MCP client that can send a custom `Authorization` header works the same way. Clients that only
support OAuth for remote servers (such as claude.ai custom connectors) need an OAuth layer in front,
which this server does not provide yet.

## Development

```powershell
npm test           # unit tests + end-to-end tests against an in-memory fake Planka
npm run typecheck  # src and tests
npm run build      # compile to dist/
```

The end-to-end tests start the real HTTP server and drive it with the official MCP client SDK, so
they cover auth, transport and every tool. They use a fake Planka (`test/fake-planka.ts`) that
mimics the 2.2 routes, so run a quick manual check against a real instance after upgrading Planka.

### Layout

```
src/
  index.ts          entry point: config, start the HTTP server, graceful shutdown
  config.ts         environment variable parsing and validation
  http.ts           node:http server: /healthz, bearer auth, Host checks, MCP handler
  server.ts         McpServer factory (one instance per request)
  tools.ts          tool definitions
  planka/
    client.ts       Planka REST client (API key or login, error mapping)
    types.ts        Planka API object shapes
    views.ts        compact board/card summaries returned to the model
    positions.ts    Planka position math (65536 gaps)
test/
  fake-planka.ts    in-memory Planka imitation
  *.test.ts         vitest suites
```
