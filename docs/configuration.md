# Configuration

Access to Pipedrive, every setting, Docker and HTTP.

- One personal API token per server instance, sent only to `api.pipedrive.com` in the `x-api-token` header; or, embedded through `./gateway`, OAuth access for one user through a registered app, sent only to that user's company address. The server does no per-user authorization itself (see [Security model](security.md#security-model)).

## Access to Pipedrive

The server takes one **personal API token**: in Pipedrive, the user opens *Personal preferences > API* (or <https://app.pipedrive.com/settings/api>) and copies the token. It belongs to that user in that company and carries the user's permissions; there are no scopes to choose. It does not expire, but it stops working when the user generates a new one or leaves the company. A company admin can turn API access off for a permission set, and then the menu is missing.

The token goes in the `x-api-token` header, as Pipedrive's documentation asks, and only to `api.pipedrive.com` (Pipedrive finds the company from the token, so no company address is needed).

The standalone server uses the API token. An embedding host can instead give each gateway OAuth access for one user through an app registered in Pipedrive's Developer Hub (see [Embedding](embedding.md#embedding-gateway)): the app's client id and secret, the user's refresh token and the user's company address (`api_domain` from the token answer). The client renews the access token at `oauth.pipedrive.com` with HTTP Basic auth (an access token lives 60 minutes; the refresh token stays the same and lasts 60 days from its last use) and sends it as `Authorization: Bearer` only to `https://<company>.pipedrive.com`. Under Pipedrive's Developer Agreement, an app distributed commercially is a Marketplace app and needs Pipedrive's approval, even when unlisted; see [Sources](tools.md#sources).

## Configuration

Configuration is read from the environment (see `.env.example`). Invalid numbers, booleans, URLs and unknown tool names stop the server at startup. Booleans accept `true`/`false`, `1`/`0`, `yes`/`no` and `on`/`off`.

### Upstream API

| Variable | Default | Description |
|---|---|---|
| `PIPEDRIVE_API_TOKEN` | – | **Required.** The personal API token of a Pipedrive user. |
| `PIPEDRIVE_BASE_URL` | `https://api.pipedrive.com` | Base URL of the API. Only `https://api.pipedrive.com` is accepted; no other host can be configured. |
| `PIPEDRIVE_TIMEOUT_MS` | `30000` | Timeout per request attempt. |
| `PIPEDRIVE_MAX_CONCURRENCY` | `4` | Maximum concurrent upstream requests. |
| `PIPEDRIVE_MAX_RESPONSE_BYTES` | `10485760` | Largest response body read (at most 100 MB). |

### Access control

| Variable | Default | Description |
|---|---|---|
| `PIPEDRIVE_ENABLE_WRITES` | `false` | Enable the write tools. |
| `PIPEDRIVE_DISABLED_TOOLS` | – | Comma-separated tool names to disable, with or without the `pipedrive_` prefix. |
| `PIPEDRIVE_AUDIT_LOG` | – | Path of a JSONL audit log: one record per tool call start, finish and error, with record ids, internal keys, dates and paging in clear text, no free text or search (not even hashed), duration, status and the caller passed by an embedding host. Write tools refuse to run if the log cannot be written. |

### HTTP transport

| Variable | Default | Description |
|---|---|---|
| `MCP_HTTP_TOKEN` | – | Bearer token, at least 32 printable ASCII characters (also on loopback). Required unless bound to loopback. |
| `MCP_HTTP_HOST` or `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Bind address; `MCP_HTTP_HOST` takes precedence. |
| `PORT` | `3000` | Listen port. |
| `MCP_ALLOWED_ORIGINS` | localhost origins | Comma-separated browser origins allowed to call the server. |
| `MCP_ALLOW_ANY_ORIGIN` | `false` | Allow any origin; requires a token. |
| `MCP_ALLOWED_HOSTS` | loopback names on a loopback bind | Comma-separated accepted `Host` header names. |
| `MCP_MAX_BODY_BYTES` | `10485760` | Maximum request body. |
| `MCP_AUTH_FAILURE_LIMIT`, `MCP_AUTH_FAILURE_WINDOW_MS` | `20`, `60000` | Failed-authentication limit per client address; `0` disables it. |
| `MCP_HTTP_ALLOW_UNAUTHENTICATED` | `false` | Permit a non-loopback bind without a token. Only for isolated networks. |

## Docker and HTTP

Images are published to `ghcr.io/borgels/mcp-server-pipedrive`: `latest` and the commit SHA from `main`, and `vX.Y.Z` for release tags. The container serves streamable HTTP at `/mcp` on port 3000, plus an unauthenticated `GET /healthz`.

```bash
TOKEN=$(openssl rand -hex 32); echo "$TOKEN"
docker run -d --name pipedrive-mcp -p 127.0.0.1:3000:3000 \
  -e PIPEDRIVE_API_TOKEN=<API token> \
  -e MCP_HTTP_TOKEN="$TOKEN" \
  ghcr.io/borgels/mcp-server-pipedrive:latest

claude mcp add --transport http pipedrive http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $TOKEN"
```

To keep an audit log in the container, mount a writable directory and point `PIPEDRIVE_AUDIT_LOG` into it (e.g. `-v pipedrive-audit:/audit -e PIPEDRIVE_AUDIT_LOG=/audit/audit.jsonl`); the image runs as the `node` user and `/app` is not writable.

Clients send `Authorization: Bearer <MCP_HTTP_TOKEN>`. The server will not start on a non-loopback address without a token of at least 32 characters. It does not terminate TLS; run it behind a reverse proxy or gateway that does.
