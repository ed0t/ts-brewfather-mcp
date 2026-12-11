# ts-brewfather-mcp

A TypeScript port of [mindsocket/brewfather-mcp](https://github.com/mindsocket/brewfather-mcp) (Python/FastMCP), an MCP server for the
[Brewfather](https://brewfather.app) API. The tool names and behaviour follow that project (which itself began as a fork of
[renanvieira/brewfather-mcp](https://github.com/renanvieira/brewfather-mcp)), including `update_recipe` (PATCH `/v2/recipes/{id}`). Licensed Apache-2.0, like the original (see [LICENSE](LICENSE) and [NOTICE](NOTICE)).

One portable core, three ways to run it:

| Mode | Entry | Auth | Use for |
|---|---|---|---|
| stdio | `src/stdio.ts` | none (local process) | Claude Desktop / Claude Code on your machine |
| Node HTTP | `src/node.ts` | bearer token | self-hosting on a VPS, Docker, Railway, Fly... |
| Cloudflare Workers | `src/worker.ts` | bearer token **or** OAuth 2.1 | free-tier serverless; works as a claude.ai custom connector |

```
src/core/      plain TypeScript on fetch / Request / Response / crypto. No Node or Cloudflare APIs.
  brewfather.ts  API client      tools.ts  MCP tools + prompt      recipes.ts  enums + create_recipe
  handler.ts     auth + streamable-HTTP MCP handler (stateless)
src/stdio.ts, src/node.ts, src/worker.ts   thin adapters (worker.ts adds the OAuth layer)
```

## Tools

- Recipes: `list_recipes`, `get_recipe_detail`, `update_recipe` (shallow merge, arrays replaced whole, needs `recipes.write`), `create_recipe` (builds import JSON, offline), `get_recipe_enums`
- Batches: `list_batches`, `get_batch_detail`, `update_batch`, `get_batch_brewtracker`, `get_batch_last_reading`, `get_batch_readings_summary`
- Inventory: list / detail / update for fermentables, hops, yeasts and misc items, plus `inventory_summary`
- Prompt: `suggest_beer_styles`

Differences from the original Python version: detail tools return the raw API JSON instead of formatted text, `update_batch` takes an
`updates` object rather than one argument per field, `list_inventory_categories` is dropped, and the `brewfather-cli` command line is not ported
(the MCP tools cover the same ground). `create_recipe` emits the essential recipe fields; Brewfather computes OG/IBU/etc. on import.

## Configuration

| Variable | Needed by | Meaning |
|---|---|---|
| `BREWFATHER_API_USER_ID` | all | Brewfather API user ID |
| `BREWFATHER_API_KEY` | all | Brewfather API key (needs `recipes.write` to update recipes) |
| `MCP_AUTH_TOKEN` | HTTP modes | Clients must send `Authorization: Bearer <token>`; on the Worker it is also the password on the OAuth login page |

Generate a token with `openssl rand -hex 32`. Never commit these; `.dev.vars` and `.env` are git-ignored.

## Run: stdio

```bash
npm install
BREWFATHER_API_USER_ID=... BREWFATHER_API_KEY=... npm run stdio
```
Claude Code: `claude mcp add brewfather -e BREWFATHER_API_USER_ID=... -e BREWFATHER_API_KEY=... -- npx tsx /path/to/ts-brewfather-mcp/src/stdio.ts`

Claude Desktop (`claude_desktop_config.json`):
```json
{ "mcpServers": { "brewfather": { "command": "npx", "args": ["tsx", "/path/to/ts-brewfather-mcp/src/stdio.ts"],
  "env": { "BREWFATHER_API_USER_ID": "...", "BREWFATHER_API_KEY": "..." } } } }
```

## Run: Node HTTP server (Node 20+)

```bash
npm install
BREWFATHER_API_USER_ID=... BREWFATHER_API_KEY=... MCP_AUTH_TOKEN=... npm start     # http://127.0.0.1:8787/mcp
# or compiled: npm run build && npm run start:built
```
`PORT` (default 8787) and `HOST` (default 127.0.0.1; use 0.0.0.0 in a container) are configurable. Put it behind TLS (reverse proxy) before exposing it.

## Run: Cloudflare Workers

Each tool call is one Brewfather API subrequest (`inventory_summary` is four). The Worker keeps OAuth state (registered clients, grants, tokens) in one KV namespace, `OAUTH_KV`; `wrangler deploy` creates and binds it automatically on first deploy (no id to paste).

```bash
npm install
npx wrangler login
openssl rand -hex 32                              # your MCP_AUTH_TOKEN; keep a copy
npx wrangler secret put BREWFATHER_API_USER_ID
npx wrangler secret put BREWFATHER_API_KEY
npx wrangler secret put MCP_AUTH_TOKEN
npx wrangler deploy
```
The endpoint is `https://ts-brewfather-mcp.<your-subdomain>.workers.dev/mcp`. Redeploying after pulling updates is just `git pull && npm install && npx wrangler deploy`; secrets stay as they are.
If the automatic KV provisioning is unavailable in your wrangler version, run `npx wrangler kv namespace create OAUTH_KV` and put the printed id in `wrangler.jsonc` as `"kv_namespaces": [{ "binding": "OAUTH_KV", "id": "<id>" }]`.

Local dev: copy `.dev.vars.example` to `.dev.vars`, then `npm run dev`.

### Authentication on the Worker

`/mcp` accepts two kinds of credential:

- the static `MCP_AUTH_TOKEN` as `Authorization: Bearer ...` (Claude Code, `mcp-remote`, scripts);
- an OAuth 2.1 access token (authorization code + PKCE, dynamic client registration), which is what the claude.ai connector uses. The consent page at `/authorize` asks for a password, which is your `MCP_AUTH_TOKEN`, so there is no extra secret. Only someone who knows it can authorize a client.

## Connect to Claude (HTTP modes)

```bash
claude mcp add --transport http brewfather https://<host>/mcp --header "Authorization: Bearer $MCP_AUTH_TOKEN"
```
Claude Desktop via the `mcp-remote` bridge:
```json
{ "mcpServers": { "brewfather": { "command": "npx",
  "args": ["-y", "mcp-remote", "https://<host>/mcp", "--header", "Authorization: Bearer ${TOKEN}"],
  "env": { "TOKEN": "<MCP_AUTH_TOKEN>" } } } }
```
### claude.ai web and mobile (custom connector)

1. Deploy the Worker as above.
2. In claude.ai: Settings, Connectors, Add custom connector. Name it `Brewfather`, URL `https://ts-brewfather-mcp.<your-subdomain>.workers.dev/mcp`. Leave the OAuth client ID/secret fields (under Advanced settings) empty; Claude registers itself.
3. Click Connect. A page from your Worker opens; enter your `MCP_AUTH_TOKEN` as the password and press Allow.
4. Enable the connector in a chat (the `+` menu, Connectors). It syncs to the phone app once added on the web.

To revoke access, rotate `MCP_AUTH_TOKEN` (`npx wrangler secret put MCP_AUTH_TOKEN`; this also changes the static bearer token and the login password) and remove the connector in claude.ai; existing OAuth grants can be wiped by deleting the `OAUTH_KV` namespace contents.

## Credits

This is a port of [mindsocket/brewfather-mcp](https://github.com/mindsocket/brewfather-mcp), Apache-2.0, itself derived from
[renanvieira/brewfather-mcp](https://github.com/renanvieira/brewfather-mcp), Apache-2.0. Tool names, descriptions and behaviour come from those projects;
the TypeScript code is a new implementation. Not affiliated with Brewfather.

## Development

```bash
npm test         # vitest: core (mocked Brewfather API) + Node adapter end to end
npm run typecheck
```
