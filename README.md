# Stateless Google Calendar MCP Proxy

This is a heavily streamlined, stateless implementation of the Google Calendar Model Context Protocol (MCP) server, designed exclusively for headless integration with orchestrators like n8n.

By aggressively adhering to the "ponytail rule" (lazy senior dev: extreme simplicity, YAGNI, no speculative complexity), all stateful components—such as SQLite databases, embedded web interfaces, complex local multi-tenancy mappings, and internal token refreshing background jobs—have been stripped out.

Instead, this server acts as a thin, highly reliable proxy between the MCP standard and the Google Calendar API, leveraging an external Baserow database as the single source of truth for Google OAuth credentials.

## Architecture

* **Stateless by Design:** This application does not persist any local state.
* **HTTP/SSE Transport:** This server implements the standard MCP `SSEServerTransport`. It listens on a specified port (default `3000`) for Server-Sent Events (SSE) connections at `/sse` and POST message payloads at `/messages`.
* **Application Layer Authentication:** Multi-tenancy is handled at the tool schema level. Every tool exposed to the LLM requires a `dentist_id` parameter (the Baserow row ID of the target calendar/resource, retained for backwards compatibility).
* **Baserow Auth Engine:** Before a tool accesses Google Calendar, the handler intercepts the `dentist_id` argument, securely pulls the calendar/resource's encrypted Google OAuth credentials directly from Baserow via the REST API, decrypts them in-memory, instantiates a headless Google `OAuth2Client`, and performs the requested operation.
* **Global App Credentials:** The Google Cloud application credentials (`client_id` and `client_secret`) are shared globally and stored in environment variables, keeping the Baserow table lean.
* **LLM Token Efficiency:** Agent-facing read tools (`find-available-slots` and `search-events`) return compact payloads with strict result caps and tightened schemas. Tool registration order is deterministic across restarts to preserve LLM prompt-prefix caching.

## Setup Guide

### 1. Prerequisites

You need a **Baserow Database** configured with a table containing the following fields for per-calendar/resource Google OAuth credentials:
- `GCal_access_token` (Base64 AES-256-CBC encrypted; `GCal_ access_token` also supported)
- `GCal_refresh_token` (Base64 AES-256-CBC encrypted; `GCal_ refresh_token` also supported)
- `expiry_date` (milliseconds or seconds Unix timestamp)
- `GCal_Auth_Status` (Optional, object containing a value, e.g., `'Revoked'`)

### 2. Configuration

Create a `.env` file in the root of the project with your connection and encryption details:

```env
# Baserow Setup (Default profile)
BASEROW_URL=https://api.baserow.io
BASEROW_DATABASE_TOKEN=your_secure_database_token
BASEROW_TABLE_ID=your_table_id_here

# Optional Secondary Profile Overrides (?profile=pwa)
# PWA_CALENDARS_TABLE_ID=your_calendars_table_id
# PWA_TENANTS_TABLE_ID=your_tenants_table_id
# PWA_SERVICES_TABLE_ID=your_services_table_id
# PWA_BASEROW_DATABASE_TOKEN=optional_separate_token

# Encryption
MASTER_ENCRYPTION_KEY=your_32_byte_aes_256_key_here

# Google Cloud Global App Credentials
GOOGLE_CLIENT_ID=your_global_google_app_client_id
GOOGLE_CLIENT_SECRET=your_global_google_app_client_secret

# Server Port
PORT=3000
```

### 3. Installation & Execution

#### Option A: Local Node.js
```bash
# Install dependencies
npm ci

# Type-check the codebase
npm run typecheck

# Build the project
npm run build

# Run the smoke test suite (scripts/smoke-test.mjs)
npm test

# Start the server
npm start
```

#### Option B: Docker / Portainer Deployment

* Do not hardcode secrets into the `docker-compose.yml`.
* Use the Portainer "Environment variables" UI to store sensitive keys securely.
* Provide the following template for the stack configuration, demonstrating the `${VAR_NAME}` mapping technique:

```yaml
version: '3.8'

services:
  gcal-mcp:
    build: https://github.com/adibaLLC/GCal-mcp.git
    container_name: gcal-mcp
    restart: unless-stopped
    expose:
      - "3000"
    environment:
      # Hardcoded non-sensitive settings:
      - PORT=3000
      - BASEROW_URL=https://api.baserow.io
      - BASEROW_TABLE_ID=your_table_id
      # Secrets securely mapped from Portainer UI fields:
      - BASEROW_DATABASE_TOKEN=${BASEROW_API_TOKEN}
      - MASTER_ENCRYPTION_KEY=${MASTER_ENCRYPTION_KEY}
      - GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID}
      - GOOGLE_CLIENT_SECRET=${GOOGLE_CLIENT_SECRET}
    networks:
      proxy:
        aliases:
          - gcal-mcp

networks:
  proxy:
    external: true
```

### 4. Integration with n8n (Multi-Profile SSE Routing)

To use this server in your n8n workflow, configure your MCP node as follows:

1. **Connection URL:**
   * **Default profile:** `http://localhost:3000/sse`
   * **Secondary profile:** `http://localhost:3000/sse?profile=pwa`
2. **Tool Execution:** When the LLM calls a calendar tool (like `create-event` or `find-available-slots`), it passes the Baserow calendar/resource row ID as `dentist_id`. The active SSE session profile automatically binds the configured Baserow tables, parent link field, and token without exposing table IDs in tool schemas.
3. **`find-available-slots` Overrides:** `Opening_Time`, `Closing_Time`, and `Slot_Duration` are read from the calendar/resource row first and fall back to the linked parent tenant/organization row.
4. **AI Agent Token Savings:** On n8n AI Agent tool nodes (`mcpClientTool`), use **Tools to Include → Selected** (`find-available-slots`, `search-events`) to minimize per-call tool-schema tokens while keeping all CRUD tools available on the same SSE endpoint for deterministic sub-workflows.

## Tools Available

This MCP server exposes the following 13 Google Calendar tools. Note that every tool requires a `dentist_id` parameter (the Baserow row ID for the target calendar/resource).

* `list-calendars`: Fetch calendars the authenticated user has access to.
* `list-events`: Fetch events from one or more calendars.
* `search-events`: Free-text search using Google Calendar partial fields, returning compact `{ id, summary, start, end }` entries formatted in local wall time (`YYYY-MM-DDTHH:MM:00`, or `YYYY-MM-DD` for all-day events). `maxResults` defaults to `10` with a hard cap of `20`.
* `get-event`: Retrieve a specific event by ID.
* `list-colors`: List available calendar and event color IDs.
* `create-event`: Insert a new event.
* `create-events`: Bulk insert multiple events.
* `update-event`: Patch an existing event.
* `delete-event`: Remove an event.
* `get-freebusy`: Check free/busy availability.
* `get-current-time`: Helpful for LLMs to understand the relative local time.
* `respond-to-event`: Accept, decline, or mark tentative for invitations.
* `find-available-slots`: Scans forward from `target_time` (default `30` days) across the first 2 available days, honoring configured working hours, optional service duration overrides, buffer time, and free/busy blocks. Returns compact local wall-time strings (`YYYY-MM-DDTHH:MM:00 (DDD)`) capped at `24` slots via even sampling (always preserving the first, last, and closest slot to `target_time`), along with `slots_found`, `timezone`, and `duration_used`.

## Developer Note (Ponytail Architecture)
If you are extending this server:
1. Do not add state.
2. Do not add caching layers for tokens; let Baserow handle the data persistence. If performance becomes an issue, implement caching *at the n8n layer*.
3. Keep handlers simple. Extract data from `this.getClient()`, use `googleapis`, format the response, and return.
4. Schema sanitization & verification: `additionalProperties` and `$schema` are automatically stripped from tool schemas in `server.ts` for Google Gemini function-calling compatibility. Run `npm test` to verify response compaction, slot sampling, and deterministic `tools/list` output.
