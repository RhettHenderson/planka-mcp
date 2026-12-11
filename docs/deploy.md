# Exposing planka-mcp to Claude securely

Claude's custom connectors (used by claude.ai, the apps, and Claude Duet) connect to MCP servers
**from Anthropic's cloud**, so the server must be reachable from the internet over HTTPS on port
443. This guide does that with a Cloudflare Tunnel, which needs no open ports on your router.

## The layers of protection

| Layer | What it stops |
| --- | --- |
| Cloudflare Tunnel | No inbound ports on your network; TLS terminates at Cloudflare. |
| Cloudflare WAF IP rule | Anyone not on Anthropic's published egress ranges gets blocked before reaching your network. |
| Bearer token (`MCP_AUTH_TOKEN`) | Requests without the 32+ character secret get 401. |
| Host allow-list (`MCP_ALLOWED_HOSTS`) | Requests for any other hostname get 403 (DNS-rebinding and stray routes). |
| Tool policy (`MCP_DISABLED_TOOLS`, `MCP_READ_ONLY`) | Limits what an agent can do while you are not watching. |
| Dedicated Planka user | The API key can only touch boards that user is a member of. |
| Hardened container | Read-only filesystem, no Linux capabilities, no published host port. |
| Audit log | Every tool call is logged with tool name, outcome and ids. |

Cloudflare Access (the login page in front of an app) is **not** used: Claude cannot complete an
interactive login, and Access service-token headers aren't among the header names Claude
connectors send without Anthropic's approval.

## 1. Prepare Planka

1. Sign in to Planka as an admin and create a user for Claude, for example `claude`.
2. Decide how much it can reach. Planka checks card access per board: even admins and project
   managers need to be a board's **editor** to change its cards.
   - **Chosen boards only**: keep the default *Board user* role and add it to each board as an
     **editor** (the **+** next to the member avatars at the top of the board).
   - **Whole projects, including new boards**: give it the *Project owner* role (Administration
     → Users), then add it under each project's **Managers**. Only Admin and Project owner users
     can be managers, which is why a Board user isn't offered there. A **private** project (one
     with a single owner) can't have other managers: make it shared first, from the project's
     settings (the pencil next to its name) → **Make project shared**. A manager sees every board
     in the project and can create boards with `create_board`. Those boards get Claude and the
     project's other managers as editors; for boards that already exist, still add it as an
     editor.
3. Create an API key for it: Administration → Users → the user's menu → API key. Copy it.

## 2. Configure the server

On the machine that will run it (it must stay on for Claude Duet to use it while you're away):

1. Get the code there, for example `git clone` from your GitHub repo.
2. `cp .env.example .env` and set:
   - `PLANKA_URL`: how this machine reaches Planka, e.g. `http://<docker host IP>:3000`.
   - `PLANKA_PUBLIC_URL`: the address you open Planka at in your browser.
   - `PLANKA_API_KEY`: the key from step 1.
   - `MCP_AUTH_TOKEN`: a fresh secret,
     `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
     (or `openssl rand -base64 32 | tr -d '=+/'`).
   - `MCP_ALLOWED_HOSTS`: the hostname you'll use in step 3, e.g. `planka-mcp.example.com`.
   - `MCP_DISABLED_TOOLS`: empty allows the delete tools. To stop Claude deleting anything,
     `delete_card,delete_list,delete_board,delete_project`.
3. Find cloudflared's Docker network and put it in `.env` as `TUNNEL_NETWORK`:

   ```sh
   docker inspect <cloudflared container> --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'
   ```

   If it prints `host`, cloudflared uses host networking: follow the note at the top of
   `docker-compose.yml` instead. If it prints `bridge` (Docker's default network, where
   container names don't resolve), make a shared network and attach cloudflared to it:

   ```sh
   docker network create tunnel
   docker network connect tunnel <cloudflared container>
   ```

   and use `TUNNEL_NETWORK=tunnel`.
4. Start it and check it's healthy:

   ```sh
   docker compose up -d --build
   docker ps --filter name=planka-mcp     # STATUS should become "(healthy)"
   docker logs planka-mcp                 # shows the policy and allowed hosts
   ```

## 3. Add the tunnel route

In the Cloudflare dashboard, go to **Networking** → **Tunnels**, select your tunnel, open the
**Routes** tab, then **Add route** → **Published application**. (Older dashboards called this
"Public hostname".)

- Subdomain: e.g. `planka-mcp`. Domain: yours. Path: leave empty.
- **Service URL**: `http://planka-mcp:3333` (or `http://localhost:3333` with host networking).

Select **Add route**. Leave other settings at their defaults. Cloudflare creates the DNS record.

This only works for a tunnel managed from the dashboard (one run with a token, `cloudflared tunnel
run --token ...` or `TUNNEL_TOKEN`). A tunnel created with `cloudflared tunnel create` and a local
`config.yml` takes its routes from that file instead.

## 4. Allow only Anthropic's IPs

Open your domain (zone) in the Cloudflare dashboard, go to **Security** → **Security rules**, and
select **Create rule** → **Custom rules** (custom rules are available on the Free plan):

- **Rule name**: `planka-mcp: Anthropic only`
- **When incoming requests match**: select **Edit expression** and paste:

  ```
  (http.host eq "planka-mcp.example.com" and not ip.src in {160.79.104.0/21 153.61.208.0/20})
  ```

  Or build it with the **Field** / **Operator** / **Value** rows: *Hostname* *equals*
  `planka-mcp.example.com`, **And** *IP Source Address* *is not in* `160.79.104.0/21`,
  `153.61.208.0/20`.
- **Then take action**: **Block**.
- Select **Deploy**.

These are the outbound ranges Anthropic publishes for MCP connector traffic at
<https://platform.claude.com/docs/en/api/ip-addresses>. Check that page now and then; if Claude
suddenly reports "Couldn't reach the MCP server", look at the zone's security events (under
**Security**) for blocked requests and update the list.

To also use the server from Claude Code at home, add your home IP to the set, or reach the server
over your LAN or VPN instead of the public hostname.

Optional: **Security** → **Security rules** → **Create rule** → **Rate limiting rules**, matching
`http.host eq "planka-mcp.example.com"`, for example 100 requests per 10 seconds per IP, action
Block.

If **Bot Fight Mode** is on for the zone and connections fail, check the security events: it can
challenge automated clients, and Claude cannot solve a challenge.

## 5. Check it from outside

From a network that is **not** allowed (your phone on mobile data, for example):

```sh
curl -i https://planka-mcp.example.com/healthz
```

You should get a Cloudflare **403 block page**, which proves the IP rule works. (Temporarily
remove the rule, or add your IP, if you want to see `{"status":"ok"}` and a `401` from
`/mcp` without the token.)

## 6. Connect Claude

In Claude: **Settings → Connectors → Add custom connector**

- Name: `Planka`
- URL: `https://planka-mcp.example.com/mcp`
- Sign-in method: **API key**, Send as: **Authorization: Bearer**, key: your `MCP_AUTH_TOKEN`.

Then enable the connector in a chat and ask "list my Planka projects". Claude Duet uses the
connectors on your Claude account, so once the connector works in a chat, ask Duet to do the same.

Watch what Claude does:

```sh
docker logs -f planka-mcp | grep '\[tool\]'
```

## Rotating the token

1. Generate a new `MCP_AUTH_TOKEN`, put it in `.env`, run `docker compose up -d`.
2. In Claude, remove the connector and add it again with the new key (connectors can't be edited).
