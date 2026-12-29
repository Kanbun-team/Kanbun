# Assistants (MCP)

Kanbun can act as an MCP server: an assistant that speaks the [Model Context Protocol](https://modelcontextprotocol.io) can find, read, create, move and change cards and comment on them, through the same permissions as the [REST API](API.md).

- It signs in with a **personal access token** (Settings, API tokens), or with **OAuth** for apps that only connect that way, such as claude.ai and ChatGPT connectors: you sign in to Kanbun, see which app asks, and allow read or read and write. The assistant can do what the token or the app was allowed and nothing more: with **read** access it only gets the reading tools, and on a board where you are an observer it can read and comment, nothing else.
- It is **off** until an admin turns it on.
- Kanbun itself has no AI feature and sends board data nowhere by itself. The endpoint only answers the requests an assistant sends, as the token's owner.

## Turning it on

Set this in the environment and restart:

```
MCP_ENABLED=1
```

Without it, `/api/mcp`, the OAuth endpoints and their metadata answer 404. When it is on, Settings, API tokens shows the address to give an assistant, `https://<your Kanbun>/api/mcp` (built from `NEXTAUTH_URL`).

`NEXTAUTH_URL` must be the address people and assistants reach Kanbun at, over https, at the root of its domain: it is the OAuth issuer and the resource tokens are issued for.

## Connecting an assistant

Create a token in Settings, API tokens. Pick **Read only** if the assistant should only look, **Read and write** if it should change cards. Give it an expiry, and revoke it when you stop using the assistant.

The endpoint uses the Streamable HTTP transport with the token in the `Authorization` header. For example, in Claude Code:

```
claude mcp add --transport http kanbun https://kanbun.example.com/api/mcp \
  --header "Authorization: Bearer kbn_..."
```

Other clients take the same two things: the address and the `Authorization: Bearer kbn_...` header.

## Connecting with OAuth

Apps that can not send a header of your choosing (claude.ai, ChatGPT and other hosted assistants, and desktop or editor clients that prefer it) only need the address, `https://<your Kanbun>/api/mcp`. In claude.ai, for example: Settings, Connectors, **Add custom connector**, paste the address, then **Connect**.

1. The app finds Kanbun's sign-in from the address and opens Kanbun in the browser. If you are not signed in, you sign in first, with a password, two-factor code or single sign-on as usual.
2. Kanbun shows the app's name, its address (or "Registered itself, not verified" for an app that registered on the spot), the site it sends you back to, and a warning when that is a program on a computer. You pick **Read only** or **Read and write** (only when the app asked for write) and press **Allow**, or **Cancel**.
3. The app gets a token that lasts an hour and renews itself while you keep it connected.

Every app you allowed is listed in Settings, **Connected apps**, with its access, when you connected it and when it was last used. **Disconnect** ends its access at once; it can only come back if you allow it again. Connecting and disconnecting are in the audit log (`oauth.connect`, `oauth.disconnect`). Deactivating a user ends their apps' access too.

Anyone who can sign in can connect an app for themselves; there is no admin approval step and no list of allowed apps. An app only ever gets what its user allowed, and only the MCP endpoint: OAuth tokens do not work on the REST API.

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

- Requests count against the token's REST API rate limit (`API_RATE_LIMIT`, 120 a minute by default; per connected app for OAuth); failed sign-ins against the same per-address limit. The OAuth token, registration and revocation endpoints take 60 requests a minute per address, and 20 registrations an hour.
- Requests from a web page on another site are refused (the `Origin` check), so a token pasted into a page can not be used from there.
- The body can be up to 1 MB.

## Protocol details

For client authors. The endpoint is stateless: every POST is answered on its own with `application/json`, there are no sessions (`Mcp-Session-Id` is never sent), no `GET` stream (405) and no requests from the server to the client.

- Protocol revision **2026-07-28**: requests carry `_meta` and the `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers, which must match the body (else 400 with `-32020`). `server/discover` is answered. An unknown method is 404 with `-32601`.
- Revisions **2025-11-25**, **2025-06-18** and **2025-03-26**: `initialize` is answered with the version the client asked for, notifications get 202, and a request without `MCP-Protocol-Version` is taken as 2025-03-26.
- Any other version gets 400 with `-32022` and the list of supported versions.
- Capabilities: `tools` only. `resources/list` and `prompts/list` answer with empty lists for clients that ask anyway.

### OAuth

Kanbun is an OAuth 2.1 authorization server for its own MCP endpoint, as the MCP authorization specification describes.

- `GET /.well-known/oauth-protected-resource/api/mcp` (and without the path): RFC 9728 metadata, `resource` is `<NEXTAUTH_URL>/api/mcp`, scopes `read` and `write`. A 401 from `/api/mcp` points at it in `WWW-Authenticate: Bearer resource_metadata="...", scope="read write"`.
- `GET /.well-known/oauth-authorization-server`: RFC 8414 metadata with the issuer `NEXTAUTH_URL`.
- `GET /oauth/authorize`: authorization code flow, `response_type=code` with PKCE `S256` only, `state` returned, `iss` added to every redirect back (RFC 9207). Problems with the client or the redirect URI are shown on the page; the rest go back as `error=`.
- `POST /api/oauth/token`: `authorization_code` and `refresh_token`, form or JSON body, public clients only (`token_endpoint_auth_method` `none`). The optional `resource` parameter (RFC 8707) must name the MCP endpoint. Access tokens (`kba_...`) last an hour, refresh tokens (`kbr_...`) 30 days and are replaced on every use; using a code or refresh token a second time ends every token of that connection.
- Clients: a **Client ID Metadata Document** (the `client_id` is an https URL whose JSON names the client and its `redirect_uris`; fetched with the same address checks as webhooks, cached for an hour) or **dynamic client registration** at `POST /api/oauth/register` (RFC 7591, deprecated in MCP but still widely used). Redirect URIs must be https, `http://localhost`, `http://127.0.0.1` or `http://[::1]` (any port), or an app's own scheme.
- `POST /api/oauth/revoke`: RFC 7009, revoking a token ends the connection's tokens.
- A token with `read` that calls a write tool gets 403 with `error="insufficient_scope"`, so the app can ask for more.
- Only hashes of codes and tokens are stored. Expired ones are deleted every hour.

The code is in `src/server/mcp/`, `src/server/oauth*.ts`, `src/app/oauth/`, `src/lib/mcp.ts` and `src/lib/oauth.ts`.
