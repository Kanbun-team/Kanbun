# Assistants (MCP)

Kanbun can act as an MCP server: an assistant that speaks the [Model Context Protocol](https://modelcontextprotocol.io) can find, read, create, move and change cards and comment on them, through the same permissions as the [REST API](API.md).

- It signs in with a **personal access token** (Settings, API tokens). The assistant can do what the token can and nothing more: a **read-only** token only gets the reading tools, and on a board where the token's owner is an observer it can read and comment, nothing else.
- It is **off** until an admin turns it on.
- Kanbun itself has no AI feature and sends board data nowhere by itself. The endpoint only answers the requests an assistant sends, as the token's owner.

## Turning it on

Set this in the environment and restart:

```
MCP_ENABLED=1
```

Without it, `/api/mcp` answers 404. When it is on, Settings, API tokens shows the address to give an assistant, `https://<your Kanbun>/api/mcp` (built from `NEXTAUTH_URL`).

## Connecting an assistant

Create a token in Settings, API tokens. Pick **Read only** if the assistant should only look, **Read and write** if it should change cards. Give it an expiry, and revoke it when you stop using the assistant.

The endpoint uses the Streamable HTTP transport with the token in the `Authorization` header. For example, in Claude Code:

```
claude mcp add --transport http kanbun https://kanbun.example.com/api/mcp \
  --header "Authorization: Bearer kbn_..."
```

Other clients take the same two things: the address and the `Authorization: Bearer kbn_...` header. Clients that can only sign in with OAuth (no custom header) can not connect yet.

## Tools

| Tool | Token | What it does |
| --- | --- | --- |
| `list_boards` | read | The boards the token's owner can open. |
| `get_board` | read | One board with its columns (in order, with WIP limits), tags and members, and their ids. |
| `search_cards` | read | Full-text search over titles, descriptions and comments, like the command palette. |
| `list_cards` | read | The cards on a board, optionally one column, assignee or tag, or the archived ones. |
| `get_card` | read | One card with its details and its latest 20 comments. |
| `create_card` | write | A new card in a column, with a description, priority, deadline, assignees and tags. |
| `move_card` | write | Moves a card to another column or position. |
| `update_card` | write | Changes the title, description, priority, deadline, assignees or tags, archives or restores. |
| `add_comment` | write | Comments on a card as the token's owner. |

There is no tool that deletes. Lists come 25 at a time (up to 100 with `limit`), with a `nextCursor` for the next page. Results are JSON, also as `structuredContent`, and cards come with a `url` to open them in Kanbun. Each tool is marked with MCP's hints: the reading tools as read-only, none as destructive.

Every change goes through the REST API's code, so it behaves exactly like the same change in the UI: it is in the card's history under the token's owner, watchers and assignees are notified, webhooks and chat notifications fire, and rules that run when a card enters a column run. Mistakes the assistant can fix (an id from another board, a missing title, no access) come back to it as a tool error with the reason.

## Limits

- Requests count against the token's REST API rate limit (`API_RATE_LIMIT`, 120 a minute by default); failed sign-ins against the same per-address limit.
- Requests from a web page on another site are refused (the `Origin` check), so a token pasted into a page can not be used from there.
- The body can be up to 1 MB.

## Protocol details

For client authors. The endpoint is stateless: every POST is answered on its own with `application/json`, there are no sessions (`Mcp-Session-Id` is never sent), no `GET` stream (405) and no requests from the server to the client.

- Protocol revision **2026-07-28**: requests carry `_meta` and the `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers, which must match the body (else 400 with `-32020`). `server/discover` is answered. An unknown method is 404 with `-32601`.
- Revisions **2025-11-25**, **2025-06-18** and **2025-03-26**: `initialize` is answered with the version the client asked for, notifications get 202, and a request without `MCP-Protocol-Version` is taken as 2025-03-26.
- Any other version gets 400 with `-32022` and the list of supported versions.
- Capabilities: `tools` only. `resources/list` and `prompts/list` answer with empty lists for clients that ask anyway.

The code is in `src/server/mcp/` and `src/lib/mcp.ts`.
