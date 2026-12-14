import { z } from 'zod/v4';
import { nestedFailuresAsStatus } from '../errors.js';
import { encodePathParam } from '../path-params.js';
import type { QueryValue, UpstreamClient } from './client.js';
import { startOfDay } from './values.js';
import { amountOf, pipelineByStage, probabilityOf, todayIn, type FormDeal, type FormPipeline } from '../pipeline-form.js';

/**
 * Calls to the Pipedrive API, after Pipedrive's developer documentation
 * (https://developers.pipedrive.com/docs/api/v1, the v2 reference and the
 * migration guide https://pipedrive.readme.io/docs/pipedrive-api-v2-migration-guide):
 *
 * - Deals, persons, organizations, activities, pipelines and stages through
 *   API v2: `GET /api/v2/{type}` (cursor paging, `additional_data.next_cursor`),
 *   `GET /api/v2/{type}/{id}`, `GET /api/v2/{type}/search?term=`, `POST` to
 *   create and `PATCH` to change. Every answer is
 *   `{ success, data, additional_data? }`.
 * - Notes and users exist only in API v1: `GET /api/v1/notes` (offset paging,
 *   `additional_data.pagination`), `POST /api/v1/notes`, `PUT /api/v1/notes/{id}`,
 *   `GET /api/v1/users` and `GET /api/v1/users/me`.
 * - A note's content is HTML; it is written from plain text (escaped) and
 *   given back as plain text.
 * - A deal is moved in its pipeline by changing `stage_id` (PATCH); the stage
 *   decides the pipeline.
 *
 * Every answer is parsed with a schema: a present field must have its
 * documented type, and a record must have the id that was asked for. Only a
 * fixed list of fields per record type is given on. Custom fields are left
 * out: their keys are hashes that mean nothing without the company's field
 * settings, which this server does not read.
 */

type Json = Record<string, unknown>;

/** An answer that is not shaped as documented: our own text, nothing of the answer. */
export class UnexpectedAnswerError extends Error {
  constructor() {
    super('Pipedrive answered without the expected data. Nothing in the answer was used.');
    this.name = 'UnexpectedAnswerError';
  }
}

export const V1 = '/api/v1';
export const V2 = '/api/v2';

/** Record types read and written through API v2. */
export type RecordType = 'deals' | 'persons' | 'organizations' | 'activities';

/** What a note or an activity can be on. */
export const TARGET_KINDS = ['deal', 'person', 'organization'] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

/** A deal's status. */
export const DEAL_STATUSES = ['open', 'won', 'lost'] as const;

// ---------------------------------------------------------------------------
// Schemas

const id = z.number().int().positive();
const text = (max: number) => z.string().max(max);
const opt = <S extends z.ZodType>(schema: S) => schema.nullable().optional();
const contact = z.object({ value: opt(text(500)), primary: opt(z.boolean()), label: opt(text(100)) });

const deal = z.object({
  id,
  title: opt(text(1000)),
  value: opt(z.number()),
  currency: opt(text(10)),
  status: opt(text(20)),
  pipeline_id: opt(id),
  stage_id: opt(id),
  owner_id: opt(id),
  person_id: opt(id),
  org_id: opt(id),
  expected_close_date: opt(text(40)),
  probability: opt(z.number()),
  lost_reason: opt(text(1000)),
  add_time: opt(text(40)),
  update_time: opt(text(40)),
  stage_change_time: opt(text(40)),
  won_time: opt(text(40)),
  lost_time: opt(text(40)),
  close_time: opt(text(40)),
  label_ids: opt(z.array(id).max(1000)),
  is_deleted: opt(z.boolean()),
});

const person = z.object({
  id,
  name: opt(text(1000)),
  first_name: opt(text(500)),
  last_name: opt(text(500)),
  owner_id: opt(id),
  org_id: opt(id),
  emails: opt(z.array(contact).max(100)),
  phones: opt(z.array(contact).max(100)),
  job_title: opt(text(500)),
  add_time: opt(text(40)),
  update_time: opt(text(40)),
  label_ids: opt(z.array(id).max(1000)),
  is_deleted: opt(z.boolean()),
});

/** Every documented field of an organization's address (API v2 `address`). */
export const ADDRESS_FIELDS = [
  'value',
  'street_number',
  'route',
  'subpremise',
  'sublocality',
  'locality',
  'admin_area_level_1',
  'admin_area_level_2',
  'country',
  'postal_code',
  'formatted_address',
] as const;

const address = z.object(Object.fromEntries(ADDRESS_FIELDS.map(field => [field, opt(text(2000))])) as Record<
  (typeof ADDRESS_FIELDS)[number],
  z.ZodOptional<z.ZodNullable<z.ZodString>>
>);

const organization = z.object({
  id,
  name: opt(text(1000)),
  owner_id: opt(id),
  address: opt(address),
  add_time: opt(text(40)),
  update_time: opt(text(40)),
  label_ids: opt(z.array(id).max(1000)),
  is_deleted: opt(z.boolean()),
});

const activity = z.object({
  id,
  subject: opt(text(1000)),
  type: opt(text(100)),
  owner_id: opt(id),
  deal_id: opt(id),
  person_id: opt(id),
  org_id: opt(id),
  due_date: opt(text(20)),
  due_time: opt(text(20)),
  duration: opt(text(20)),
  busy: opt(z.boolean()),
  done: opt(z.boolean()),
  marked_as_done_time: opt(text(40)),
  priority: opt(z.number()),
  note: opt(text(100_000)),
  participants: opt(z.array(z.object({ person_id: opt(id), primary: opt(z.boolean()) })).max(1000)),
  /** People invited to the activity (API v2); only whether there are any is used, never who. */
  attendees: opt(z.array(z.unknown()).max(10_000)),
  add_time: opt(text(40)),
  update_time: opt(text(40)),
  is_deleted: opt(z.boolean()),
});

const note = z.object({
  id,
  content: opt(text(200_000)),
  deal_id: opt(id),
  person_id: opt(id),
  org_id: opt(id),
  user_id: opt(id),
  add_time: opt(text(40)),
  update_time: opt(text(40)),
});

const SCHEMAS = { deals: deal, persons: person, organizations: organization, activities: activity } as const;

const v2List = <S extends z.ZodType>(row: S) =>
  z.object({
    success: opt(z.boolean()),
    data: opt(z.array(row).max(1000)),
    additional_data: opt(z.object({ next_cursor: opt(text(1000)) })),
  });

const v2One = <S extends z.ZodType>(row: S) => z.object({ success: opt(z.boolean()), data: row });

const searchItem = z.object({
  id,
  title: opt(text(1000)),
  name: opt(text(1000)),
  value: opt(z.number()),
  currency: opt(text(10)),
  status: opt(text(20)),
  owner: opt(z.object({ id: opt(id) })),
  stage: opt(z.object({ id: opt(id), name: opt(text(500)) })),
  person: opt(z.object({ id: opt(id), name: opt(text(1000)) })),
  organization: opt(z.object({ id: opt(id), name: opt(text(1000)) })),
  emails: opt(z.array(z.union([text(500), contact])).max(100)),
  phones: opt(z.array(z.union([text(500), contact])).max(100)),
  address: opt(z.union([text(2000), address])),
});

const searchAnswer = z.object({
  success: opt(z.boolean()),
  data: z.object({ items: z.array(z.object({ result_score: opt(z.number()), item: searchItem })).max(1000) }),
  additional_data: opt(z.object({ next_cursor: opt(text(1000)) })),
});

const v1Pagination = z.object({
  pagination: opt(z.object({ start: opt(z.number()), limit: opt(z.number()), more_items_in_collection: opt(z.boolean()), next_start: opt(z.number()) })),
});

const notesAnswer = z.object({ success: opt(z.boolean()), data: opt(z.array(note).max(1000)), additional_data: opt(v1Pagination) });

const me = z.object({
  success: opt(z.boolean()),
  data: z.object({
    id,
    company_id: opt(id),
    company_name: opt(text(500)),
    company_domain: opt(text(200)),
    default_currency: opt(text(10)),
    timezone_name: opt(text(100)),
    locale: opt(text(20)),
    is_admin: opt(z.union([z.boolean(), z.number()])),
  }),
});

const users = z.object({
  success: opt(z.boolean()),
  data: opt(
    z
      .array(
        z.object({
          id,
          name: opt(text(500)),
          email: opt(text(320)),
          active_flag: opt(z.boolean()),
          is_admin: opt(z.union([z.boolean(), z.number()])),
        }),
      )
      .max(10_000),
  ),
});

const pipeline = z.object({ id, name: opt(text(500)), order_nr: opt(z.number()), is_deleted: opt(z.boolean()) });
const stage = z.object({
  id,
  name: opt(text(500)),
  order_nr: opt(z.number()),
  pipeline_id: opt(id),
  deal_probability: opt(z.number()),
  is_deleted: opt(z.boolean()),
});

// ---------------------------------------------------------------------------
// Helpers

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const result = schema.safeParse(nestedFailuresAsStatus(body));
  if (!result.success) throw new UnexpectedAnswerError();
  return result.data as z.infer<S>;
}

/** A cursor as Pipedrive gives it (base64-like); anything else is not passed on. */
export const CURSOR_PATTERN = /^[A-Za-z0-9_=+/.-]{1,500}$/;

function nextCursor(value: string | null | undefined): string | null {
  return typeof value === 'string' && CURSOR_PATTERN.test(value) ? value : null;
}

/** The HTML Pipedrive keeps a note in, from plain text: escaped, line breaks as <br>. */
export function noteHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\r?\n/g, '<br>');
}

/**
 * The plain text of HTML Pipedrive keeps (a note, an activity's note): line
 * breaks and paragraphs as new lines, other tags left out, the common escapes
 * undone. The inverse of noteHtml for a text it wrote.
 */
export function noteText(html: string): string {
  let out = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6])\s*>/gi, '\n');
  // Tags removed until none is left, so a tag split around another cannot remain.
  for (let previous = ''; previous !== out; ) {
    previous = out;
    out = out.replace(/<[^>]*>/g, '');
  }
  return out
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n+$/, '');
}

function compact(entries: Array<[string, unknown]>): Json {
  const out: Json = {};
  for (const [key, value] of entries) if (value !== undefined) out[key] = value;
  return out;
}

const contacts = (list: Array<z.infer<typeof contact>> | null | undefined) =>
  list?.filter(entry => typeof entry.value === 'string' && entry.value !== '').map(entry => compact([
    ['value', entry.value],
    ['primary', entry.primary ?? undefined],
    ['label', entry.label ?? undefined],
  ]));

/** One record with the fixed fields of its type; absent fields left out. */
export function shape(type: RecordType, row: Json): Json {
  switch (type) {
    case 'deals': {
      const r = row as z.infer<typeof deal>;
      return compact([
        ['id', r.id],
        ['title', r.title],
        ['value', r.value],
        ['currency', r.currency],
        ['status', r.status],
        ['pipeline_id', r.pipeline_id],
        ['stage_id', r.stage_id],
        ['owner_id', r.owner_id],
        ['person_id', r.person_id],
        ['org_id', r.org_id],
        ['expected_close_date', r.expected_close_date],
        ['probability', r.probability],
        ['lost_reason', r.lost_reason],
        ['add_time', r.add_time],
        ['update_time', r.update_time],
        ['stage_change_time', r.stage_change_time],
        ['won_time', r.won_time],
        ['lost_time', r.lost_time],
        ['close_time', r.close_time],
        ['label_ids', r.label_ids],
      ]);
    }
    case 'persons': {
      const r = row as z.infer<typeof person>;
      return compact([
        ['id', r.id],
        ['name', r.name],
        ['first_name', r.first_name],
        ['last_name', r.last_name],
        ['org_id', r.org_id],
        ['owner_id', r.owner_id],
        ['emails', contacts(r.emails)],
        ['phones', contacts(r.phones)],
        ['job_title', r.job_title],
        ['add_time', r.add_time],
        ['update_time', r.update_time],
        ['label_ids', r.label_ids],
      ]);
    }
    case 'organizations': {
      const r = row as z.infer<typeof organization>;
      return compact([
        ['id', r.id],
        ['name', r.name],
        ['owner_id', r.owner_id],
        ['address', r.address ? compact(ADDRESS_FIELDS.map(field => [field, r.address?.[field] ?? undefined])) : r.address],
        ['add_time', r.add_time],
        ['update_time', r.update_time],
        ['label_ids', r.label_ids],
      ]);
    }
    case 'activities': {
      const r = row as z.infer<typeof activity>;
      return compact([
        ['id', r.id],
        ['subject', r.subject],
        ['type', r.type],
        ['done', r.done],
        ['due_date', r.due_date],
        ['due_time', r.due_time],
        ['duration', r.duration],
        ['owner_id', r.owner_id],
        ['deal_id', r.deal_id],
        ['person_id', r.person_id],
        ['org_id', r.org_id],
        ['participants', r.participants?.filter(entry => typeof entry.person_id === 'number').map(entry => entry.person_id)],
        ['priority', r.priority],
        ['busy', r.busy],
        ['note', typeof r.note === 'string' ? noteText(r.note) : r.note],
        ['marked_as_done_time', r.marked_as_done_time],
        ['add_time', r.add_time],
        ['update_time', r.update_time],
      ]);
    }
  }
}

function shapeNote(row: z.infer<typeof note>): Json {
  return compact([
    ['id', row.id],
    ['content', typeof row.content === 'string' ? noteText(row.content) : row.content],
    ['deal_id', row.deal_id],
    ['person_id', row.person_id],
    ['org_id', row.org_id],
    ['user_id', row.user_id],
    ['add_time', row.add_time],
    ['update_time', row.update_time],
  ]);
}

function recordPath(type: RecordType, recordId?: number): string {
  const base = `${V2}/${type}`;
  return recordId === undefined ? base : `${base}/${encodePathParam(String(recordId), 'id')}`;
}

// ---------------------------------------------------------------------------
// Connection, users, pipelines

/** Who the token belongs to and the company (GET /api/v1/users/me). Nothing personal beyond the user id. */
export async function checkConnection(client: UpstreamClient): Promise<Json> {
  const answer = parse(me, await client.get(`${V1}/users/me`));
  const user = answer.data;
  return {
    connected: true,
    userId: user.id,
    companyId: user.company_id ?? null,
    companyName: user.company_name ?? null,
    companyDomain: user.company_domain ?? null,
    defaultCurrency: user.default_currency ?? null,
    timezone: user.timezone_name ?? null,
    locale: user.locale ?? null,
    isAdmin: user.is_admin === undefined || user.is_admin === null ? null : Boolean(user.is_admin),
  };
}

/** The company's users (GET /api/v1/users): id, name, e-mail, active. Owners of records are users. */
export async function listUsers(client: UpstreamClient, input: { activeOnly?: boolean }): Promise<Json> {
  const answer = parse(users, await client.get(`${V1}/users`));
  const rows = (answer.data ?? []).filter(user => input.activeOnly === false || user.active_flag !== false);
  return {
    users: rows.map(user => ({
      id: user.id,
      name: user.name ?? null,
      email: user.email ?? null,
      active: user.active_flag ?? null,
      isAdmin: user.is_admin === undefined || user.is_admin === null ? null : Boolean(user.is_admin),
    })),
  };
}

/** At most this many pages of pipelines and of stages are read (500 each); more is said in the answer. */
const MAX_PAGES = 5;

/** Every page of a v2 list, up to MAX_PAGES; `complete` is false when there was more. */
/** The rows of a list answer; an answer that says it failed, or has no data at all, is not an empty page. */
function rowsOf<T>(answer: { success?: boolean | null; data?: T[] | null }): T[] {
  if (answer.success === false || answer.data === undefined) throw new UnexpectedAnswerError();
  return answer.data ?? [];
}

async function allPages<S extends z.ZodType>(client: UpstreamClient, path: string, row: S): Promise<{ rows: Array<z.infer<S>>; complete: boolean }> {
  const rows: Array<z.infer<S>> = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = parse(v2List(row), await client.get(path, { limit: 500, cursor }));
    rows.push(...(rowsOf(answer) as Array<z.infer<S>>));
    const raw = answer.additional_data?.next_cursor;
    cursor = nextCursor(raw);
    // A cursor this server will not send back is not the end: what follows it was not read.
    if (cursor === null) return { rows, complete: raw === null || raw === undefined || raw === '' };
  }
  return { rows, complete: false };
}

/** The pipelines with their stages in order (GET /api/v2/pipelines and /api/v2/stages, every page). */
export async function listPipelines(client: UpstreamClient): Promise<Json> {
  const pipelines = await allPages(client, `${V2}/pipelines`, pipeline);
  const stagePages = await allPages(client, `${V2}/stages`, stage);
  const stages = stagePages.rows;
  const order = (entry: { order_nr?: number | null }) => entry.order_nr ?? 0;
  return {
    ...(pipelines.complete && stagePages.complete ? {} : { incomplete: true, note: 'More pipelines or stages than one answer holds; not all are shown.' }),
    pipelines: pipelines.rows
      .filter(entry => !entry.is_deleted)
      .sort((a, b) => order(a) - order(b))
      .map(entry => ({
        id: entry.id,
        name: entry.name ?? null,
        stages: stages
          .filter(row => row.pipeline_id === entry.id && !row.is_deleted)
          .sort((a, b) => order(a) - order(b))
          .map(row => ({ id: row.id, name: row.name ?? null, probability: row.deal_probability ?? null })),
      })),
  };
}

/** At most this many open deals are read (20 pages of 500). */
export const PIPELINE_MAX_DEALS = 10_000;
/** Deals per page (Pipedrive's most on /api/v2/deals). */
const PIPELINE_PAGE = 500;

/**
 * pipeline_by_stage (src/pipeline-form.ts): the open deals summed per pipeline and stage. Reads the company's default
 * currency and time zone (GET /api/v1/users/me), the pipelines and stages (GET /api/v2/pipelines and /api/v2/stages,
 * every page) and the open deals (GET /api/v2/deals?status=open, 500 a page, at most 10,000). A deal's value counts in
 * that currency when the deal has it; Pipedrive gives no converted value per deal, so a deal in another currency, or
 * without one, is counted only in notInCurrency. Probabilities are percentages in Pipedrive: the deal's
 * own when set, else its stage's deal_probability. The currency is the user's default currency (users/me), the one
 * Pipedrive itself sums the pipeline in for that user; Pipedrive has no company currency in its API. Archived deals are
 * not read: like Pipedrive's pipeline view, /api/v2/deals leaves them out. Only ids, names of pipelines and stages,
 * values and probabilities are passed on: no deal title, owner, person or organization.
 */
export async function pipelineByStageOf(client: UpstreamClient, input: { pipelineId?: number; ownerId?: number }): Promise<Json> {
  const user = parse(me, await client.get(`${V1}/users/me`)).data;
  const pipelinePages = await allPages(client, `${V2}/pipelines`, pipeline);
  const stagePages = await allPages(client, `${V2}/stages`, stage);
  const order = (entry: { order_nr?: number | null }) => entry.order_nr ?? 0;
  const listed = pipelinePages.rows
    .filter(entry => !entry.is_deleted && (input.pipelineId === undefined || entry.id === input.pipelineId))
    .sort((a, b) => order(a) - order(b));
  if (input.pipelineId !== undefined && listed.length === 0) {
    if (!pipelinePages.complete) throw new Error('More pipelines than one answer holds, and that one was not among them. Nothing was summed.');
    throw new Error('No pipeline with that id. Nothing was read: take the id from list_pipelines.');
  }
  const formPipelines: FormPipeline[] = listed.map(entry => ({
    id: String(entry.id),
    name: entry.name ?? null,
    stages: stagePages.rows
      .filter(row => row.pipeline_id === entry.id && !row.is_deleted)
      .sort((a, b) => order(a) - order(b))
      .map(row => ({ id: String(row.id), name: row.name ?? null, probability: probabilityOf(row.deal_probability, true) })),
  }));

  const code = user.default_currency ?? null;
  const currency = typeof code === 'string' && /^[A-Z]{3}$/.test(code) ? code : null;
  const deals: FormDeal[] = [];
  const seen = new Set<number>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  let more = false;
  let unreadCursor = false;
  // At most 20 pages, also when a page comes back short or empty.
  for (let pageNo = 0; pageNo < PIPELINE_MAX_DEALS / PIPELINE_PAGE; pageNo += 1) {
    const page = parse(
      v2List(deal),
      await client.get(`${V2}/deals`, {
        status: 'open',
        pipeline_id: input.pipelineId,
        owner_id: input.ownerId,
        limit: PIPELINE_PAGE,
        cursor,
      }),
    );
    const rows = rowsOf(page);
    for (const row of rows) {
      // A deal that comes back on a later page too is counted once.
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      // Open only, as asked: a deal that says otherwise or is deleted is not counted.
      if ((row.status ?? 'open') !== 'open' || row.is_deleted) continue;
      if (input.pipelineId !== undefined && row.pipeline_id !== input.pipelineId) continue;
      const value = amountOf(row.value);
      const dealCurrency = row.currency ?? null;
      // A deal always has a currency in Pipedrive: one that is missing or unknown is not taken for the user's.
      const inCurrency = currency !== null && dealCurrency === currency;
      deals.push({
        pipelineId: row.pipeline_id === null || row.pipeline_id === undefined ? null : String(row.pipeline_id),
        stageId: row.stage_id === null || row.stage_id === undefined ? null : String(row.stage_id),
        amount: inCurrency ? value : null,
        otherCurrency: !inCurrency && value !== null && value !== 0,
        probability: probabilityOf(row.probability, true),
      });
    }
    // Pipedrive's cursor is the only end marker: an empty page with a cursor is followed, and a cursor this server will
    // not send back, or one already followed, means the rest was not read.
    const raw = page.additional_data?.next_cursor;
    cursor = nextCursor(raw);
    unreadCursor = (cursor === null && raw !== null && raw !== undefined && raw !== '') || (cursor !== null && cursors.has(cursor));
    if (unreadCursor) break;
    more = cursor !== null;
    if (!more) break;
    cursors.add(cursor as string);
  }
  return {
    ...pipelineByStage({
      currency,
      asOf: todayIn(user.timezone_name),
      complete: !more && !unreadCursor && pipelinePages.complete && stagePages.complete,
      pipelines: formPipelines,
      deals,
    }),
  };
}

// ---------------------------------------------------------------------------
// Records

export interface ListInput {
  query?: string;
  ownerId?: number;
  personId?: number;
  orgId?: number;
  dealId?: number;
  pipelineId?: number;
  stageId?: number;
  status?: string;
  done?: boolean;
  updatedSince?: string;
  limit?: number;
  cursor?: string;
}

/** The search fields of each type, as Pipedrive names them (`fields` on /search). */
const SEARCH_FIELDS: Readonly<Record<Exclude<RecordType, 'activities'>, string>> = {
  deals: 'title',
  persons: 'name,email,phone',
  organizations: 'name,address',
};

/**
 * Records of one type: with `query`, Pipedrive's search
 * (GET /api/v2/{type}/search, best match first, a short form of each match);
 * without, the list (GET /api/v2/{type}) with exact filters, the most recently
 * changed first.
 */
export async function listRecords(client: UpstreamClient, type: RecordType, input: ListInput): Promise<Json> {
  if (input.query !== undefined && type !== 'activities') return searchRecords(client, type, input);
  const query: Record<string, QueryValue> = {
    owner_id: input.ownerId,
    person_id: input.personId,
    org_id: input.orgId,
    updated_since: input.updatedSince === undefined ? undefined : startOfDay(input.updatedSince),
    limit: input.limit ?? 20,
    cursor: input.cursor,
    sort_by: 'update_time',
    sort_direction: 'desc',
  };
  if (type === 'deals') {
    query.pipeline_id = input.pipelineId;
    query.stage_id = input.stageId;
    query.status = input.status;
  }
  if (type === 'activities') {
    query.deal_id = input.dealId;
    query.done = input.done;
  }
  const answer = parse(v2List(SCHEMAS[type]), await client.get(recordPath(type), query));
  return {
    results: (answer.data ?? []).map(row => shape(type, row as Json)),
    next: nextCursor(answer.additional_data?.next_cursor),
  };
}

function flatContacts(list: Array<string | z.infer<typeof contact>> | null | undefined): string[] | undefined {
  return list
    ?.map(entry => (typeof entry === 'string' ? entry : entry.value ?? ''))
    .filter(value => value !== '');
}

async function searchRecords(client: UpstreamClient, type: Exclude<RecordType, 'activities'>, input: ListInput): Promise<Json> {
  const query: Record<string, QueryValue> = {
    term: input.query,
    fields: SEARCH_FIELDS[type],
    limit: Math.min(input.limit ?? 20, 100),
    cursor: input.cursor,
  };
  if (type === 'deals') {
    query.person_id = input.personId;
    query.organization_id = input.orgId;
    query.status = input.status;
  }
  if (type === 'persons') query.organization_id = input.orgId;
  const answer = parse(searchAnswer, await client.get(`${recordPath(type)}/search`, query));
  return {
    results: answer.data.items.map(({ item }) =>
      compact([
        ['id', item.id],
        ['title', item.title ?? undefined],
        ['name', item.name ?? undefined],
        ['value', item.value ?? undefined],
        ['currency', item.currency ?? undefined],
        ['status', item.status ?? undefined],
        ['owner_id', item.owner?.id ?? undefined],
        ['stage_id', item.stage?.id ?? undefined],
        ['person_id', item.person?.id ?? undefined],
        ['org_id', item.organization?.id ?? undefined],
        ['emails', flatContacts(item.emails)],
        ['phones', flatContacts(item.phones)],
        ['address', typeof item.address === 'string' ? item.address : (item.address?.value ?? undefined)],
      ]),
    ),
    next: nextCursor(answer.additional_data?.next_cursor),
    note: 'Search matches in short form; get the record for all its fields.',
  };
}

async function readRecord(client: UpstreamClient, type: RecordType, recordId: number): Promise<Json> {
  const answer = parse(v2One(SCHEMAS[type]), await client.get(recordPath(type, recordId)));
  if (answer.data.id !== recordId) throw new UnexpectedAnswerError();
  return answer.data as Json;
}

/** One record with the fixed fields of its type (GET /api/v2/{type}/{id}). */
export async function getRecord(client: UpstreamClient, type: RecordType, recordId: number): Promise<Json> {
  return shape(type, await readRecord(client, type, recordId));
}

/** Notes, newest first (GET /api/v1/notes), on one deal, person or organization, or across the company. */
export async function listNotes(
  client: UpstreamClient,
  input: { dealId?: number; personId?: number; orgId?: number; limit?: number; start?: number },
): Promise<Json> {
  const answer = parse(
    notesAnswer,
    await client.get(`${V1}/notes`, {
      deal_id: input.dealId,
      person_id: input.personId,
      org_id: input.orgId,
      start: input.start ?? 0,
      limit: input.limit ?? 20,
      sort: 'add_time DESC',
    }),
  );
  const pagination = answer.additional_data?.pagination;
  const nextStart = pagination?.more_items_in_collection && typeof pagination.next_start === 'number' ? pagination.next_start : null;
  return { results: (answer.data ?? []).map(shapeNote), nextStart };
}

// ---------------------------------------------------------------------------
// Writes

/** Said when a write went through but the answer could not be read. */
export const ANSWER_UNREADABLE =
  'The change was made in Pipedrive, but its answer could not be read. Do not repeat the change; read the record again later.';

/** The tool's input field and Pipedrive's field, per type: the only fields a write sends. */
export const WRITE_FIELDS: Readonly<Record<RecordType, ReadonlyArray<readonly [string, string]>>> = {
  deals: [
    ['title', 'title'],
    ['value', 'value'],
    ['currency', 'currency'],
    ['personId', 'person_id'],
    ['orgId', 'org_id'],
    ['pipelineId', 'pipeline_id'],
    ['stageId', 'stage_id'],
    ['ownerId', 'owner_id'],
    ['expectedCloseDate', 'expected_close_date'],
    ['probability', 'probability'],
    ['status', 'status'],
    ['lostReason', 'lost_reason'],
  ],
  persons: [
    ['name', 'name'],
    ['email', 'emails'],
    ['phone', 'phones'],
    ['orgId', 'org_id'],
    ['ownerId', 'owner_id'],
    ['jobTitle', 'job_title'],
  ],
  organizations: [
    ['name', 'name'],
    ['address', 'address'],
    ['ownerId', 'owner_id'],
  ],
  activities: [
    ['subject', 'subject'],
    ['type', 'type'],
    ['dueDate', 'due_date'],
    ['dueTime', 'due_time'],
    ['duration', 'duration'],
    ['dealId', 'deal_id'],
    ['personId', 'participants'],
    ['orgId', 'org_id'],
    ['ownerId', 'owner_id'],
    ['note', 'note'],
    ['done', 'done'],
  ],
};

/** A field value as Pipedrive takes it. null clears a field. */
function fieldValue(field: string, value: unknown): unknown {
  if (value === null) return field === 'emails' || field === 'phones' || field === 'participants' ? [] : null;
  switch (field) {
    case 'emails':
    case 'phones':
      return [{ value, primary: true, label: 'work' }];
    case 'address':
      return { value };
    case 'participants':
      return [{ person_id: value, primary: true }];
    case 'note':
      return noteHtml(String(value));
    default:
      return value;
  }
}

function body(type: RecordType, input: Json): { body: Json; given: string[] } {
  const out: Json = {};
  const given: string[] = [];
  for (const [field, upstream] of WRITE_FIELDS[type]) {
    if (input[field] === undefined) continue;
    out[upstream] = fieldValue(upstream, input[field]);
    given.push(field);
  }
  return { body: out, given };
}

/**
 * The value a field had, in full as Pipedrive gave it: every e-mail address and phone number with its label and
 * primary mark, the whole address, every participant. A user can restore it in Pipedrive from this; a field the tool
 * sets as one value (an e-mail, a phone, an address line, the primary participant) is given as more than one value
 * here when it had more.
 */
function previousValue(upstream: string, before: Json): unknown {
  if (upstream === 'emails' || upstream === 'phones') {
    const list = Array.isArray(before[upstream]) ? (before[upstream] as Array<z.infer<typeof contact>>) : [];
    return contacts(list) ?? [];
  }
  if (upstream === 'participants') {
    const list = Array.isArray(before.participants) ? (before.participants as Array<{ person_id?: number | null; primary?: boolean | null }>) : [];
    return list.filter(entry => typeof entry.person_id === 'number').map(entry => compact([['person_id', entry.person_id], ['primary', entry.primary ?? undefined]]));
  }
  if (upstream === 'note') return typeof before.note === 'string' ? noteText(before.note) : (before.note ?? null);
  return before[upstream] ?? null;
}

/** Create a deal, person, organization or activity (POST /api/v2/{type}); the answer is the new record. */
export async function createRecord(client: UpstreamClient, type: RecordType, input: Json): Promise<Json> {
  const { body: payload } = body(type, input);
  const raw = await client.post(recordPath(type), payload);
  // The record exists from here on: an answer that cannot be read must not look like a failure, or a retry makes a
  // duplicate.
  const created = v2One(SCHEMAS[type]).safeParse(nestedFailuresAsStatus(raw));
  if (!created.success) return { created: true, id: null, record: null, note: ANSWER_UNREADABLE };
  return { created: true, id: created.data.data.id, record: shape(type, created.data.data as Json) };
}

/**
 * Change fields of a record (PATCH /api/v2/{type}/{id}). The record is read
 * first; the answer holds the changed fields as they were, so the change can
 * be undone, and the record as it is now.
 */
export async function updateRecord(client: UpstreamClient, type: RecordType, recordId: number, input: Json): Promise<Json> {
  const { body: payload, given } = body(type, input);
  if (given.length === 0) throw new Error('Nothing to change: give at least one field.');
  const before = await readRecord(client, type, recordId);
  const previous: Json = {};
  for (const [field, upstream] of WRITE_FIELDS[type]) {
    if (input[field] === undefined) continue;
    previous[field] = previousValue(upstream, before);
  }
  const raw = await client.patch(recordPath(type, recordId), payload);
  const after = v2One(SCHEMAS[type]).safeParse(nestedFailuresAsStatus(raw));
  if (!after.success || after.data.data.id !== recordId) {
    return { updated: true, id: recordId, changed: given, before: previous, record: null, note: ANSWER_UNREADABLE };
  }
  return { updated: true, id: recordId, changed: given, before: previous, record: shape(type, after.data.data as Json) };
}

/** The field a note's target sets. */
const NOTE_TARGET: Readonly<Record<TargetKind, string>> = { deal: 'deal_id', person: 'person_id', organization: 'org_id' };

/** Add a note to a deal, person or organization (POST /api/v1/notes). The text is kept as escaped HTML. */
export async function addNote(client: UpstreamClient, input: { on: TargetKind; recordId: number; content: string }): Promise<Json> {
  const raw = await client.post(`${V1}/notes`, { content: noteHtml(input.content), [NOTE_TARGET[input.on]]: input.recordId });
  const created = v2One(note).safeParse(nestedFailuresAsStatus(raw));
  if (!created.success) return { created: true, noteId: null, note: ANSWER_UNREADABLE };
  return { created: true, noteId: created.data.data.id, on: input.on, recordId: input.recordId };
}

/** Change a note's text (PUT /api/v1/notes/{id}). The answer holds the text as it was. */
export async function updateNote(client: UpstreamClient, input: { noteId: number; content: string }): Promise<Json> {
  const path = `${V1}/notes/${encodePathParam(String(input.noteId), 'id')}`;
  const before = parse(v2One(note), await client.get(path));
  if (before.data.id !== input.noteId) throw new UnexpectedAnswerError();
  const raw = await client.put(path, { content: noteHtml(input.content) });
  const after = v2One(note).safeParse(nestedFailuresAsStatus(raw));
  const previous = { content: typeof before.data.content === 'string' ? noteText(before.data.content) : null };
  if (!after.success) return { updated: true, id: input.noteId, before: previous, record: null, note: ANSWER_UNREADABLE };
  return { updated: true, id: input.noteId, before: previous, record: shapeNote(after.data.data) };
}

// ---------------------------------------------------------------------------
// Deletes and merges. Each reads the record first and refuses one with history; a check that cannot be made deletes
// nothing. Pipedrive marks a deleted deal, person, organization or activity as deleted and removes it for good after
// 30 days (a user can restore it until then). A merge cannot be undone. Notes are never deleted here: a note on a
// deal, person or organization is part of its history.

/** Said when a delete went through but the answer could not be read. */
export const DELETE_ANSWER_UNREADABLE =
  'Pipedrive took the deletion, but its answer could not be read. Do not repeat it; read the record again later.';

const deleteAnswer = z.object({ success: opt(z.boolean()), data: z.union([z.object({ id }), z.literal(true)]) });

/** Whether a v2 list of `type` filtered by `query` has at least one record (one row is read). */
async function hasAny(client: UpstreamClient, type: RecordType, query: Record<string, QueryValue>): Promise<boolean> {
  const answer = parse(v2List(z.object({ id })), await client.get(recordPath(type), { ...query, limit: 1 }));
  return (answer.data ?? []).length > 0;
}

const SINGULAR: Readonly<Record<RecordType, string>> = { deals: 'deal', persons: 'person', organizations: 'organization', activities: 'activity' };

/** A v1 list answer: only whether it has entries is used. */
const v1Any = z.object({ success: opt(z.boolean()), data: opt(z.array(z.unknown()).max(1000)) });

/** The deal counts of a person in API v1 (GET /api/v1/persons/{id}); only the participant counts are used. */
const personCounts = z.object({
  success: opt(z.boolean()),
  data: z.object({ id, participant_open_deals_count: opt(z.number().int().min(0)), participant_closed_deals_count: opt(z.number().int().min(0)) }),
});

/** The v2 list filter that names a record of each kind. */
const FILTER: Readonly<Record<Exclude<RecordType, 'activities'>, string>> = { deals: 'deal_id', persons: 'person_id', organizations: 'org_id' };

/**
 * What a deal, person or organization has that is history, one row read of
 * each list. A list that cannot be read (an error, an answer not shaped as
 * documented) throws, so nothing is deleted.
 *
 * - Deals: for a person, `GET /api/v2/deals?person_id=` (the deal's person),
 *   `GET /api/v1/persons/{id}/deals?status=all_not_deleted` ("Lists deals
 *   associated with a person", API v1 reference, Persons) and, for the deals
 *   where the person is a participant, the person's own
 *   `participant_open_deals_count` and `participant_closed_deals_count` from
 *   `GET /api/v1/persons/{id}` (API v1 reference, Persons, "Get details of a
 *   person"): both must be given and 0, or nothing is deleted. For an
 *   organization, `GET /api/v2/deals?org_id=` and
 *   `GET /api/v1/organizations/{id}/deals?status=all_not_deleted` ("Lists
 *   deals associated with an organization").
 * - Leads: `GET /api/v1/leads?person_id=` or `?organization_id=` with
 *   `archived_status=all` (API v1 reference, Leads: "Get all leads"; a lead
 *   must be linked to a person or an organization).
 * - Persons of an organization: `GET /api/v1/organizations/{id}/persons`
 *   ("Lists persons associated with an organization").
 * - Activities, notes, mail messages and files of the record.
 */
async function historyOf(client: UpstreamClient, type: Exclude<RecordType, 'activities'>, recordId: number): Promise<string | undefined> {
  const filter = { [FILTER[type]]: recordId };
  const v1Has = async (path: string, query: Record<string, QueryValue> = {}) =>
    (parse(v1Any, await client.get(path, { ...query, start: 0, limit: 1 })).data ?? []).length > 0;
  const own = `${V1}/${type}/${encodePathParam(String(recordId), 'id')}`;
  if (type === 'persons') {
    const counts = parse(personCounts, await client.get(own));
    if (counts.data.id !== recordId) throw new UnexpectedAnswerError();
    const open = counts.data.participant_open_deals_count;
    const closed = counts.data.participant_closed_deals_count;
    if (typeof open !== 'number' || typeof closed !== 'number') throw new UnexpectedAnswerError();
    if (open > 0 || closed > 0) return 'deals as a participant';
  }
  if (type !== 'deals') {
    if (await hasAny(client, 'deals', filter)) return 'deals';
    if (await v1Has(`${own}/deals`, { status: 'all_not_deleted' })) return 'deals';
    const leadFilter = type === 'persons' ? { person_id: recordId } : { organization_id: recordId };
    if (await v1Has(`${V1}/leads`, { ...leadFilter, archived_status: 'all' })) return 'leads';
  }
  if (type === 'organizations' && (await v1Has(`${own}/persons`))) return 'persons';
  if (await hasAny(client, 'activities', filter)) return 'activities';
  if (await v1Has(`${V1}/notes`, filter)) return 'notes';
  if (await v1Has(`${own}/mailMessages`)) return 'e-mails';
  if (await v1Has(`${own}/files`)) return 'files';
  return undefined;
}

/**
 * Delete a deal, person, organization or activity without history
 * (DELETE /api/v2/{type}/{id}): Pipedrive marks it deleted and removes it for
 * good after 30 days. Read first; refused, without sending anything:
 *
 * - a record that is already deleted;
 * - a deal that is won or lost;
 * - a deal, person or organization with any activity, note, e-mail or file,
 *   and a person or organization with any deal;
 * - an activity that is done (it records something that took place), or
 *   whose attendees are not given as an empty list (an invitation may have
 *   been sent).
 *
 * A check that cannot be made (a field missing, a list that cannot be read)
 * deletes nothing.
 */
export async function deleteRecord(client: UpstreamClient, type: RecordType, recordId: number): Promise<Json> {
  const current = await readRecord(client, type, recordId);
  const what = SINGULAR[type];
  if (current.is_deleted === true) throw new Error(`Refused: the ${what} is already deleted. Nothing was deleted.`);
  if (type === 'deals') {
    if (typeof current.status !== 'string') throw new UnexpectedAnswerError();
    if (current.status !== 'open') throw new Error('Refused: the deal is won or lost, so it has history. Nothing was deleted.');
  }
  if (type === 'activities') {
    if (typeof current.done !== 'boolean' || !Array.isArray(current.attendees)) throw new UnexpectedAnswerError();
    if (current.done) throw new Error('Refused: the activity is done and records something that took place. Nothing was deleted.');
    if (current.attendees.length > 0) {
      throw new Error('Refused: the activity has attendees, who may have been sent an invitation. Nothing was deleted.');
    }
  } else {
    const history = await historyOf(client, type, recordId);
    if (history !== undefined) throw new Error(`Refused: the ${what} has ${history}, so it has history. Nothing was deleted.`);
  }
  const raw = await client.delete(recordPath(type, recordId));
  const answer = deleteAnswer.safeParse(nestedFailuresAsStatus(raw));
  if (!answer.success || (answer.data.data !== true && answer.data.data.id !== recordId)) {
    return { deleted: true, id: recordId, note: DELETE_ANSWER_UNREADABLE };
  }
  return { deleted: true, id: recordId, restorableForDays: 30 };
}

/** Said when a merge went through but the answer could not be read. */
export const MERGE_ANSWER_UNREADABLE =
  'Pipedrive took the merge, but its answer could not be read. Do not repeat it; read the record kept again later.';

/**
 * Merge two persons or two organizations (PUT /api/v1/{type}/{mergeId}/merge
 * with merge_with_id = keepId): the duplicate (mergeId) is merged into the
 * record kept (keepId), whose values win where the two differ, and the
 * duplicate is gone. Deals, activities and notes move to the record kept.
 * Cannot be undone. Both records are read first; refused, without sending
 * anything, when they are the same or either is deleted.
 */
export async function mergeRecords(
  client: UpstreamClient,
  type: 'persons' | 'organizations',
  input: { keepId: number; mergeId: number },
): Promise<Json> {
  const what = SINGULAR[type];
  if (input.keepId === input.mergeId) throw new Error(`Refused: give two different ${type}. Nothing was merged.`);
  const keep = await readRecord(client, type, input.keepId);
  const duplicate = await readRecord(client, type, input.mergeId);
  if (keep.is_deleted === true || duplicate.is_deleted === true) {
    throw new Error(`Refused: a deleted ${what} is not merged. Nothing was merged.`);
  }
  // The duplicate's values as they were, so a wrong merge can be put right by hand.
  const before = shape(type, duplicate);
  const raw = await client.put(`${V1}/${type}/${encodePathParam(String(input.mergeId), 'id')}/merge`, { merge_with_id: input.keepId });
  const answer = v2One(z.object({ id })).safeParse(nestedFailuresAsStatus(raw));
  if (!answer.success) return { merged: true, keptId: input.keepId, mergedId: input.mergeId, before, note: MERGE_ANSWER_UNREADABLE };
  return { merged: true, keptId: answer.data.data.id, mergedId: input.mergeId, before };
}
