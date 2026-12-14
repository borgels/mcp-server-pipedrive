# Tools

- Read-only by default; writes are opt-in per instance, and every create and change can be undone in Pipedrive (a new record, a changed field, a moved deal, an activity marked done).
- Delete and merge tools, annotated destructive, delete only what has no history: an open deal, a person or an organization without deals, activities, notes, e-mails or files, and an activity that is not done and has no attendees. Pipedrive keeps a deleted record for 30 days. Two persons or two organizations can be merged (cannot be undone). Notes are never deleted: a note is history.
- No bulk change, e-mail, invitation, or change to users, permissions, pipelines, stages, fields, filters, products or webhooks, whatever the configuration.

Writes are turned on with `PIPEDRIVE_ENABLE_WRITES=true` or `policy.enableWrites` in the gateway ([configuration.md](configuration.md#access-control)).

## Tools

| Tool | Purpose |
|---|---|
| `pipedrive_check_connection` | Whether the token works: the user id, the company, its currency and time zone. |
| `pipedrive_list_users` | The company's users (owners of records): id, name, e-mail, active. |
| `pipedrive_list_pipelines` | The pipelines and their stages in order, with win probability. |
| `pipedrive_pipeline_by_stage` | The open deals summed per pipeline and stage: count, value and weighted value in the user's default currency (fixed answer form). |
| `pipedrive_search_deals` | Deals by text, or listed by pipeline, stage, status, owner, person, organization or last change. |
| `pipedrive_get_deal` | One deal. |
| `pipedrive_search_persons` | Persons by text (name, e-mail, phone), or listed by organization, owner or last change. |
| `pipedrive_get_person` | One person with e-mail addresses and phone numbers. |
| `pipedrive_search_organizations` | Organizations by text (name, address), or listed by owner or last change. |
| `pipedrive_get_organization` | One organization with its address. |
| `pipedrive_list_activities` | Activities by deal, person, organization, owner, done or last change. |
| `pipedrive_list_notes` | Notes on a deal, person or organization, newest first, as plain text. |
| `pipedrive_create_deal` *(write)* | Create a deal, linked to a person and/or an organization. |
| `pipedrive_update_deal` *(write)* | Change a deal, or mark it won, lost or open again; the answer holds the old values. |
| `pipedrive_move_deal` *(write)* | Move a deal to another stage; the answer holds the stage it was in. |
| `pipedrive_create_person` *(write)* | Create a person, optionally at an organization. |
| `pipedrive_update_person` *(write)* | Change a person; the answer holds the old values. |
| `pipedrive_create_organization` *(write)* | Create an organization. |
| `pipedrive_update_organization` *(write)* | Change an organization; the answer holds the old values. |
| `pipedrive_create_activity` *(write)* | Create an activity (call, meeting, task ...) on a deal, person or organization; nothing is sent to anyone. |
| `pipedrive_update_activity` *(write)* | Mark an activity done, move or reassign it; the answer holds the old values. |
| `pipedrive_add_note` *(write)* | Add a note to a deal, person or organization. |
| `pipedrive_update_note` *(write)* | Replace a note's text; the answer holds the old text. |
| `pipedrive_delete_deal` *(destructive)* | Delete an open deal (Pipedrive keeps it 30 days). Reads the deal, its activities, notes, e-mails and files first; refuses a won or lost deal, or one with any of them. |
| `pipedrive_delete_person` / `pipedrive_delete_organization` *(destructive)* | Delete a person or organization (kept 30 days). Reads its deals (for a person also its participant deal counts, which must be given and 0), leads, activities, notes, e-mails and files, and an organization's persons, first; refuses one with any of them. A list that cannot be read deletes nothing. |
| `pipedrive_delete_activity` *(destructive)* | Delete an activity (kept 30 days). Refuses one that is done, or whose `attendees` are not an empty list. |
| `pipedrive_merge_persons` / `pipedrive_merge_organizations` *(destructive)* | Merge a duplicate (`mergeId`) into the record kept (`keepId`, sent as `merge_with_id`); its deals, activities and notes move along. Reads both first; refuses the same record twice or a deleted one. Cannot be undone, and the duplicate's id is gone; the answer holds the duplicate's values (`before`). |

Every read gives on a fixed list of fields per record type (custom fields are left out: their keys mean nothing without the company's field settings); the write tools set only the fields in their input schema. Deals, persons, organizations, activities, pipelines and stages use API v2; notes and users exist only in API v1.

## Sources

Built from Pipedrive's public documentation (read 21.11.2026). The tests use answers shaped as documented; `test/live.test.ts` runs the tools against a real test company when `PIPEDRIVE_TEST_API_TOKEN` is set (in CI from the repository secret of that name; without it the job passes with a notice).

- API token, header and where to find it: <https://pipedrive.readme.io/docs/core-api-concepts-authentication>, <https://pipedrive.readme.io/docs/how-to-find-the-api-token>, <https://pipedrive.readme.io/docs/enabling-api-for-company-users>.
- OAuth: <https://pipedrive.readme.io/docs/marketplace-oauth-authorization>, <https://pipedrive.readme.io/docs/marketplace-oauth-api>, <https://pipedrive.readme.io/docs/marketplace-scopes-and-permissions-explanations>.
- API v2 and the migration from v1 (v1 deals, persons, organizations, activities, pipelines and stages are out of support from 01.08.2026): <https://pipedrive.readme.io/docs/pipedrive-api-v2-migration-guide>, <https://developers.pipedrive.com/changelog/post/deprecated-apiv1-endpoints-become-out-of-support>.
- Reference (deals, persons, organizations, activities, pipelines, stages, search, notes, users): <https://developers.pipedrive.com/docs/api/v1>.
- Paging and rate limits: <https://pipedrive.readme.io/docs/core-api-concepts-pagination>, <https://pipedrive.readme.io/docs/core-api-concepts-rate-limiting>.
- Private apps and the Developer Agreement (private apps for non-commercial use; commercial distribution is a Marketplace app subject to approval): <https://pipedrive.readme.io/docs/marketplace-registering-a-private-app>, <https://www.pipedrive.com/en/developer-agreement>.
