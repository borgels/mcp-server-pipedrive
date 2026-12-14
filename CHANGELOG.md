# Changelog

## 0.6.0

- `pipedrive_pipeline_by_stage`: the open deals summed per pipeline and stage,
  in the pipeline order, with every stage (also those with 0 deals; won,
  lost and archived deals are not counted, as in Pipedrive's pipeline view):
  number of deals, value and weighted value (value times probability) in the
  user's default currency (Pipedrive's API has no company currency; it is the
  company's default unless the user changed it), and the totals. Input `pipelineId` and `ownerId`, both optional. Reads the user's
  company currency and time zone (`GET /api/v1/users/me`), the pipelines and
  stages (`GET /api/v2/pipelines`, `GET /api/v2/stages`) and the open deals
  (`GET /api/v2/deals?status=open`, 500 a page, at most 10,000; `complete`
  says whether all were read; the cursor is followed also after an empty
  page, a deal on two pages counts once, and a cursor the server will not
  send back, or one already followed, makes it false). Pipedrive gives no converted value per deal,
  so a deal in another currency, or without one, is counted in `notInCurrency`
  and left out of the amounts; a deal without a value (0) is counted in `withoutAmount`.
  Probability: the deal's own, else its stage's `deal_probability`. No deal
  title, owner, person or organization is returned.
- The answer has a fixed form (`outputSchema`, from `src/pipeline-form.ts`),
  the same in the HubSpot server, so a host can show one card for both.
  Gateway definitions and catalog entries carry `outputSchema` on the tools
  that have one, and so does the MCP server's tool list; its successful
  answers carry `structuredContent` too. Amounts are summed exactly (as
  integers) and rounded half away from
  zero to two decimals (0.575 is 0.58), and an amount of 10^15 or more is read
  as no amount. An answer that redaction would take out of its form (a value
  that matches the key) is withheld, on the gateway and the MCP server
  (`src/output-check.ts`).
- Pipelines and stages read over several pages are no longer reported
  complete when Pipedrive gives a cursor the server will not send back. A list
  answer without `data`, or with `success: false`, is an error, not an empty
  last page.

## 0.5.1

- Redaction of answers: only whole secrets and their encoded forms (as they
  are, URL-encoded, JSON-escaped) are removed from what goes back to the
  caller: results, their data, error texts and the values `resolveChange`
  gives for the host's log. Pipedrive's data is otherwise passed on as it
  came, and a result is withheld only when it still holds a whole secret.
  Pieces of a secret are redacted only in audit records, log lines and
  construction errors (`SecretRedactor.forRecords`).
- `SecretRedactor.addDerived`: a value derived from a secret and something
  that is not secret is matched whole only. The Basic credentials of OAuth
  access (base64 of the client id and secret) are added this way.
- When one secret contains another, the longer one is replaced first.
- New `test/gateway-whole-secret.test.ts`, with a case for each secret: the
  API token, the client secret, the refresh token and the one Pipedrive
  rotates to, the access token, the pseudonym key and the Basic credentials.

## 0.5.0

- Delete tools, annotated destructive (`riskLevel: 'destructive'`), each
  reading the record first and deleting only what has no history. Pipedrive
  marks the record deleted and removes it for good after 30 days.
  - `pipedrive_delete_deal`: refuses a deal that is won or lost (or whose
    status is not given), or that has any activity, note, e-mail or file.
  - `pipedrive_delete_person` and `pipedrive_delete_organization`: refuse one
    with any deal (for a person also `GET /api/v1/persons/{id}/deals`, and
    a person's `participant_open_deals_count` and
    `participant_closed_deals_count` from `GET /api/v1/persons/{id}` must
    both be given and 0), lead (`archived_status=all`),
    activity, note, e-mail or file, and an organization with persons.
  - `pipedrive_delete_activity`: refuses an activity that is done, or whose
    `attendees` are not given as an empty list.
  - A list that cannot be read (an error, an answer not shaped as documented)
    deletes nothing.
- `pipedrive_merge_persons` and `pipedrive_merge_organizations` (v1
  `PUT /{type}/{mergeId}/merge` with `merge_with_id = keepId`), annotated
  destructive: both records are read first; the same record twice or a
  deleted one is refused. A merge cannot be undone, and the duplicate's id is
  gone; the answer holds the duplicate's values as they were (`before`).
- Notes are not deleted by any tool: a note on a deal, person or organization
  is part of its history.
- The client's fixed list of writes gets `DELETE /api/v2/{deals|persons|
  organizations|activities}/{id}` and `PUT /api/v1/{persons|organizations}/
  {id}/merge`; `UpstreamClient.delete` is new, and the read-only view refuses
  it. Change actions `delete` and `merge`.

## 0.4.0

- Gateway error results carry failure metadata: when the upstream API
  answered with an HTTP error or a redirect (never followed), or the token
  endpoint refused a renewal (400 or 401), the result has
  `failure: { httpStatus, requestId? }`, so a host can count failures by
  status without reading their text. `requestId` is the vendor's own id from
  a response header (`REQUEST_ID_HEADERS`), kept only when it is a hex id of
  8 to 64 characters (one run of hex digits, or groups of four or more joined
  by single hyphens, as in a UUID) and does not hold the shape of a personal
  number. It is checked again after redaction, so an id that shared a piece
  with the key is dropped. Never the body, the vendor's error code or
  message. The same form as mcp-server-hubspot 0.3.0.

## 0.3.1

- Licensor and copyright holder corrected to Borgels Services ApS in `LICENSE`,
  `NOTICE` and `CONTRIBUTING.md`. The license is unchanged (FSL-1.1-ALv2).

## 0.3.0

- License changed from Apache-2.0 to the Functional Source License, Version 1.1,
  ALv2 Future License (FSL-1.1-ALv2). You may read, run, modify and use the code
  internally and contribute changes; offering it as a competing commercial
  product or service is not allowed. Each version becomes Apache-2.0 two years
  after its release. Versions released before 0.3.0 remain under Apache-2.0
  (see `NOTICE`).

## 0.2.0

- The gateway can use OAuth access for one user through an app registered in
  Pipedrive's Developer Hub, instead of an API token: `oauth` with the app's
  client id and secret, the user's refresh token and the user's company
  address (`api_domain`). The client renews the access token at
  `oauth.pipedrive.com/oauth/token` with HTTP Basic auth, keeps it for its
  lifetime (60 minutes), renews once and sends again on a 401, and sends it as
  a Bearer token only to `https://<company>.pipedrive.com`. A refused renewal
  is a 401 in the server's own words. A refresh token of the form
  `<id>:<id>:<secret>` has only its last part treated as secret, so the ids in
  ordinary answers are not withheld.
- The standalone server still takes an API token from the environment.

## 0.1.1

- An organization's address is read with every documented field (street,
  number, floor, area, region, postal code, country and the formatted
  address), so a change answers with the whole old address.
- A test shows that the pipeline list follows its own cursor.

## 0.1.0

First version for Pipedrive CRM, from the MCP server template (0.1.1), with
the gateway in the same form as mcp-server-hubspot 0.2.0.

- Access with one personal API token of a Pipedrive user, sent in the
  `x-api-token` header, never in a URL, and only to `api.pipedrive.com` over
  https without following redirects. Never exchanged or renewed.
- Reads (API v2 where it exists): the connection (user id, company, currency,
  time zone), users, pipelines with their stages, search and list of deals,
  persons and organizations (a fixed list of fields each, no custom fields),
  get one deal, person or organization, activities, and notes (API v1) as
  plain text.
- Writes, off unless enabled, each undoable in Pipedrive: create and change a
  deal, person, organization or activity, move a deal to another stage, mark
  a deal won or lost, mark an activity done, add a note and change its text.
  Each update answers with the old values. No delete, merge, bulk change,
  e-mail, invitation, or change to users, permissions, pipelines, stages,
  fields, filters, products or webhooks: the client refuses every other write
  before it is sent, and read tools can only send GET.
- The gateway takes the token from the host, admits it, and exposes the
  catalog with `upstream`, `broad`, `requiresConfirmation` and `change`, and
  `resolvePipedriveChange` for a host that logs a change before it is sent:
  ids, keys, dates and flags only, never a title, an amount, a name or a text.
- `test/live.test.ts` and the CI job `live` run reads and changes against a
  real test company when the secret `PIPEDRIVE_TEST_API_TOKEN` is set, and
  pass with a notice when it is not.
