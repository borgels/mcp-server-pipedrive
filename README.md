# mcp-server-pipedrive

A [Model Context Protocol](https://modelcontextprotocol.io) server for [Pipedrive](https://www.pipedrive.com) CRM. It lets Claude, or any other MCP-capable assistant, answer a sales team's questions about deals, persons, organizations, activities and notes, and, when changes are turned on, keep the CRM up to date: create and change records, move deals between stages, log activities and notes, and clean up duplicates.

> This is an independent, unofficial project. It is not developed, endorsed or supported by Pipedrive. It uses only Pipedrive's public API.

- **Reads by default.** Writes are opt-in, and every create and change can be undone in Pipedrive.
- **History is kept.** Deletes only remove what has no history, and notes are never deleted.
- **Never the risky parts.** No bulk change, e-mail, invitation, or change to users, permissions, pipelines, stages, fields, filters, products or webhooks.
- **Built to be run for others.** The token is kept out of errors, logs and results, and a host can embed the tools with OAuth access for each user.

## What you can ask

The answers below are shortened. The companies, people and numbers are made up.

**"Which of my open deals have had no activity for two weeks?"**
> 6 deals for 412,000.00 in total. The largest is *Harbour Foods, new warehouse* (150,000.00) in Proposal sent, last touched 19 days ago.

Uses `pipedrive_search_deals` and `pipedrive_list_activities`.

**"What do we know about Northwind Retail?"**
> 3 contacts, 2 open deals (Negotiation and Qualified), last meeting on Tuesday. The latest note: they want a decision before the end of the quarter.

Uses `pipedrive_search_organizations`, `pipedrive_get_organization` and `pipedrive_list_notes`.

**"Move the Bluebell deal to Negotiation and add a call with Anna for Thursday at 10."**
> *Bluebell Bakery, 40 licences* moved from Proposal sent to Negotiation. A call with Anna Berg is on Thursday at 10.00.

Uses `pipedrive_move_deal` and `pipedrive_create_activity`.

**"Add a note to the Fjord Logistics deal: they asked for a two-year price."**
> Note added to *Fjord Logistics, fleet tracking*.

Uses `pipedrive_add_note`.

**"Mark the Westside deal as lost: they chose a competitor."**
> *Westside Electric, service agreement* marked lost with the reason "Chose a competitor". It can be reopened.

Uses `pipedrive_update_deal`.

**"Merge the two entries for Harbour Foods."**
> Merged into the one with 4 deals; its 2 activities and 3 notes came along. This cannot be undone.

Uses `pipedrive_search_organizations` and `pipedrive_merge_organizations`.

## What it covers

| Area | What the assistant can do |
|---|---|
| Deals | Search and read; create, change, mark won or lost, move between stages; delete an open deal without history |
| Persons and organizations | Search and read; create and change; merge duplicates; delete one without history |
| Activities and notes | Read; create, move, reassign and mark activities done; add and change notes |
| Pipelines and users | Read pipelines with their stages, and the company's users |

Every tool, with what it checks before a delete, is in [docs/tools.md](docs/tools.md).

## Quick start

Requires Node.js 22 or later and a Pipedrive API token (*Personal preferences > API* in Pipedrive; [details](docs/configuration.md#access-to-pipedrive)). Every Pipedrive plan has the API, the 14-day trial too. Build from source:

```bash
git clone https://github.com/borgels/mcp-server-pipedrive.git
cd mcp-server-pipedrive
npm ci
npm run build
# the stdio server is then: node dist/transports/stdio.js
```

Claude Code:

```bash
claude mcp add pipedrive \
  --env PIPEDRIVE_API_TOKEN=<token> \
  -- node /path/to/mcp-server-pipedrive/dist/transports/stdio.js
```

Claude Desktop (`claude_desktop_config.json`), or any client that launches stdio servers:

```json
{
  "mcpServers": {
    "pipedrive": {
      "command": "node",
      "args": ["/path/to/mcp-server-pipedrive/dist/transports/stdio.js"],
      "env": {
        "PIPEDRIVE_API_TOKEN": "<token>"
      }
    }
  }
}
```

Add `PIPEDRIVE_ENABLE_WRITES=true` to allow changes. All settings and the Docker image are in [docs/configuration.md](docs/configuration.md).

## Security in short

- Every caller acts with the rights of the Pipedrive user whose token is configured. Put per-user access control in a gateway in front of the server.
- The token is sent only to Pipedrive and is kept out of errors, logs, the audit log and every result.
- Text from Pipedrive is treated as data, not as instructions.
- Persons, notes and activities contain personal data, which reaches the language model your client uses.

The security model and threat model are in [docs/security.md](docs/security.md). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Documentation

- [docs/tools.md](docs/tools.md): every tool, what deletes and merges check first, and the Pipedrive documentation it is built from.
- [docs/configuration.md](docs/configuration.md): the API token, OAuth for an embedding host, all settings, Docker and HTTP.
- [docs/security.md](docs/security.md): threat model and security model.
- [docs/embedding.md](docs/embedding.md): running the tools inside your own application (`./gateway`).
- [docs/development.md](docs/development.md): development, project layout and releasing.
- [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The code is source-available under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE) (FSL-1.1-ALv2).

In plain words:

- **Allowed:** reading the code, running it, changing it, using it inside your own organisation (also commercially), using it for non-commercial education and research, and contributing changes back.
- **Not allowed:** making it, or something built from it, available to others as a commercial product or service that competes with it, for example a hosted service with the same functionality.
- **Becomes Apache-2.0:** each version is also licensed under the Apache License 2.0 from two years after it is released.
- **Earlier versions:** versions released before 0.3.0 were licensed under Apache-2.0 and remain so.

The terms in [LICENSE](LICENSE) are what apply; this summary does not replace them. See also [NOTICE](NOTICE).
