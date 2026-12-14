// pipeline_by_stage: the open deals summed per pipeline and stage, in the fixed form (outputSchema) shared with the
// other CRM servers. Every answer is checked against the form.
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { describe, expect, it } from 'vitest';
import { pipedriveGatewayTools, pipedriveToolCatalog } from '../src/gateway.js';
import { amountOf, PIPELINE_BY_STAGE_OUTPUT, pipelineByStage, probabilityOf, todayIn } from '../src/pipeline-form.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createServer } from '../src/server.js';
import { testClient, testGateway } from './helpers.js';

const TOKEN = 'tttt-gggg-wwww-vvvv-1';

function fits(data: unknown): { valid: boolean; errorMessage?: string } {
  return new AjvJsonSchemaValidator().getValidator(PIPELINE_BY_STAGE_OUTPUT as never)(data);
}

const PIPELINES = [
  { id: 2, name: 'Service', order_nr: 2, is_deleted: false },
  { id: 1, name: 'Salg', order_nr: 1, is_deleted: false },
  { id: 9, name: 'Gammel', order_nr: 0, is_deleted: true },
];

const STAGES = [
  { id: 13, name: 'Kontrakt sendt', order_nr: 3, pipeline_id: 1, deal_probability: 90, is_deleted: false },
  { id: 11, name: 'Møde booket', order_nr: 1, pipeline_id: 1, deal_probability: 20, is_deleted: false },
  { id: 12, name: 'Kvalificeret', order_nr: 2, pipeline_id: 1, deal_probability: null, is_deleted: false },
  { id: 14, name: 'Fjernet', order_nr: 4, pipeline_id: 1, deal_probability: 50, is_deleted: true },
  { id: 21, name: 'Ny', order_nr: 1, pipeline_id: 2, deal_probability: 50, is_deleted: false },
];

const deal = (id: number, fields: Record<string, unknown>) => ({ id, title: `Aftale ${id}`, status: 'open', owner_id: 7, ...fields });

/** A Pipedrive with the user, the pipelines, the stages and the open deals over `pages`; records the deal queries. */
function pipedrive(pages: Array<{ data?: unknown[]; next?: string; raw?: unknown }>, user: Record<string, unknown> = {}) {
  const queries: URLSearchParams[] = [];
  let page = 0;
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/v1/users/me') {
      return Response.json({ success: true, data: { id: 1, default_currency: 'DKK', timezone_name: 'Europe/Copenhagen', ...user } });
    }
    if (url.pathname === '/api/v2/pipelines') return Response.json({ success: true, data: PIPELINES, additional_data: { next_cursor: null } });
    if (url.pathname === '/api/v2/stages') return Response.json({ success: true, data: STAGES, additional_data: { next_cursor: null } });
    if (url.pathname === '/api/v2/deals') {
      queries.push(url.searchParams);
      const answer = pages[page] ?? { data: [] };
      page += 1;
      if (answer.raw !== undefined) return Response.json(answer.raw);
      return Response.json({ success: true, data: answer.data, additional_data: { next_cursor: answer.next ?? null } });
    }
    return Response.json({ success: false, error: 'no stub' }, { status: 404 });
  }) as typeof fetch;
  return { gw: testGateway({ apiToken: TOKEN, fetchImpl }), queries, fetchImpl };
}

describe('pipeline_by_stage', () => {
  it('declares the shared form on the gateway definition and in the catalog, and nowhere else', () => {
    expect(pipedriveGatewayTools.filter(tool => tool.outputSchema).map(tool => tool.name)).toEqual(['pipeline_by_stage']);
    expect(pipedriveToolCatalog.find(entry => entry.name === 'pipeline_by_stage')?.outputSchema).toEqual(PIPELINE_BY_STAGE_OUTPUT);
    const entry = pipedriveToolCatalog.find(tool => tool.name === 'pipeline_by_stage');
    expect(entry?.riskLevel).toBe('read');
    expect(entry?.broad).toBe(false);
  });

  it('sums the open deals per stage in the pipeline order, with every stage, in the company currency', async () => {
    const { gw, queries } = pipedrive([
      {
        next: 'NEXT1',
        data: [
          deal(1, { pipeline_id: 1, stage_id: 11, value: 1000, currency: 'DKK' }),
          deal(2, { pipeline_id: 1, stage_id: 11, value: 500.25, currency: 'DKK' }),
          deal(3, { pipeline_id: 1, stage_id: 13, value: 746, currency: 'DKK' }),
        ],
      },
      {
        data: [
          // EUR: counted, but not in the amounts (Pipedrive gives no converted value).
          deal(4, { pipeline_id: 1, stage_id: 13, value: 200, currency: 'EUR' }),
          // No value.
          deal(5, { pipeline_id: 2, stage_id: 21, value: 0, currency: 'DKK' }),
          // Its own probability.
          deal(6, { pipeline_id: 2, stage_id: 21, value: 400, currency: 'DKK', probability: 25 }),
          // Not open after all: left out.
          deal(7, { pipeline_id: 1, stage_id: 11, value: 99, currency: 'DKK', status: 'won' }),
        ],
      },
    ]);
    const result = await gw.callTool('pipeline_by_stage', {});
    expect(result.isError).toBeUndefined();
    const data = result.structuredContent as Record<string, unknown>;
    expect(fits(data)).toEqual(expect.objectContaining({ valid: true }));
    expect(data).toEqual({
      currency: 'DKK',
      asOf: todayIn('Europe/Copenhagen'),
      complete: true,
      notInCurrency: 1,
      totals: { dealCount: 6, amount: 2646.25, weightedAmount: 1071.45, withoutAmount: 1 },
      pipelines: [
        {
          id: '1',
          name: 'Salg',
          totals: { dealCount: 4, amount: 2246.25, weightedAmount: 971.45, withoutAmount: 0 },
          stages: [
            { id: '11', name: 'Møde booket', order: 1, probability: 0.2, dealCount: 2, amount: 1500.25, weightedAmount: 300.05 },
            { id: '12', name: 'Kvalificeret', order: 2, probability: null, dealCount: 0, amount: 0, weightedAmount: 0 },
            { id: '13', name: 'Kontrakt sendt', order: 3, probability: 0.9, dealCount: 2, amount: 746, weightedAmount: 671.4 },
          ],
        },
        {
          id: '2',
          name: 'Service',
          totals: { dealCount: 2, amount: 400, weightedAmount: 100, withoutAmount: 1 },
          stages: [{ id: '21', name: 'Ny', order: 1, probability: 0.5, dealCount: 2, amount: 400, weightedAmount: 100 }],
        },
      ],
    });
    expect(queries).toHaveLength(2);
    expect(queries[0]?.get('status')).toBe('open');
    expect(queries[0]?.get('limit')).toBe('500');
    expect(queries[0]?.has('cursor')).toBe(false);
    expect(queries[1]?.get('cursor')).toBe('NEXT1');
    // No deal title or other text from a deal is passed on.
    expect(JSON.stringify(result)).not.toContain('Aftale');
  });

  it('filters by pipeline and owner (ids as numbers or strings), and refuses a pipeline that is not there', async () => {
    const { gw, queries } = pipedrive([{ data: [] }]);
    const result = await gw.callTool('pipeline_by_stage', { pipelineId: '2', ownerId: 7 });
    const data = result.structuredContent as { pipelines: Array<{ id: string }>; complete: boolean };
    expect(fits(data).valid).toBe(true);
    expect(data.pipelines.map(pipeline => pipeline.id)).toEqual(['2']);
    expect(data.complete).toBe(true);
    expect(queries[0]?.get('pipeline_id')).toBe('2');
    expect(queries[0]?.get('owner_id')).toBe('7');

    const missing = await pipedrive([]).gw.callTool('pipeline_by_stage', { pipelineId: 9 });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('No pipeline with that id');
  });

  it('says it is not complete when there are more open deals than it reads', async () => {
    const rows = (page: number) => Array.from({ length: 500 }, (_, i) => deal(page * 500 + i + 1, { pipeline_id: 1, stage_id: 11, value: 10, currency: 'DKK' }));
    const pages = Array.from({ length: 30 }, (_, i) => ({ data: rows(i), next: `P${i + 1}` }));
    const { gw, queries } = pipedrive(pages);
    const result = await gw.callTool('pipeline_by_stage', {});
    const data = result.structuredContent as { complete: boolean; totals: { dealCount: number; amount: number } };
    expect(fits(data).valid).toBe(true);
    expect(queries).toHaveLength(20);
    expect(data.complete).toBe(false);
    expect(data.totals.dealCount).toBe(10_000);
    expect(data.totals.amount).toBe(100_000);
  });

  it('gives currency null when the company names none, and today in UTC without a known time zone', async () => {
    const { gw } = pipedrive([{ data: [deal(1, { pipeline_id: 1, stage_id: 12, value: 5, currency: 'DKK' })] }], {
      default_currency: null,
      timezone_name: 'Not/AZone',
    });
    const data = (await gw.callTool('pipeline_by_stage', {})).structuredContent as Record<string, unknown>;
    expect(fits(data).valid).toBe(true);
    expect(data.currency).toBeNull();
    expect(data.asOf).toBe(new Date().toISOString().slice(0, 10));
    // Without a currency to sum in, a deal with a value is not summed as if it had one.
    expect(data.totals).toEqual({ dealCount: 1, amount: 0, weightedAmount: 0, withoutAmount: 0 });
    expect(data.notInCurrency).toBe(1);
  });

  it('never takes a deal without a currency for the user\'s currency', async () => {
    const { gw } = pipedrive([{ data: [deal(1, { pipeline_id: 1, stage_id: 11, value: 100, currency: null }), deal(2, { pipeline_id: 1, stage_id: 11, value: 100, currency: '' })] }]);
    const data = (await gw.callTool('pipeline_by_stage', {})).structuredContent as Record<string, unknown>;
    expect(fits(data).valid).toBe(true);
    expect(data.notInCurrency).toBe(2);
    expect(data.totals).toEqual({ dealCount: 2, amount: 0, weightedAmount: 0, withoutAmount: 0 });
  });

  it('refuses an answer without data or one that says it failed, instead of reading it as the end', async () => {
    for (const page of [{ success: true }, { success: false, data: [] }]) {
      const result = await pipedrive([{ raw: page }]).gw.callTool('pipeline_by_stage', {});
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
    }
  });

  it('follows a cursor after an empty page, and is not complete when a cursor cannot be sent back', async () => {
    const { gw, queries } = pipedrive([
      { data: [], next: 'NEXT1' },
      { data: [deal(1, { pipeline_id: 1, stage_id: 11, value: 10, currency: 'DKK' })] },
    ]);
    const data = (await gw.callTool('pipeline_by_stage', {})).structuredContent as { complete: boolean; totals: { dealCount: number } };
    expect(queries).toHaveLength(2);
    expect(data.complete).toBe(true);
    expect(data.totals.dealCount).toBe(1);

    const odd = pipedrive([{ data: [deal(1, { pipeline_id: 1, stage_id: 11, value: 10, currency: 'DKK' })], next: 'not a cursor?' }]);
    const partial = (await odd.gw.callTool('pipeline_by_stage', {})).structuredContent as { complete: boolean };
    expect(odd.queries).toHaveLength(1);
    expect(partial.complete).toBe(false);

    const one = deal(1, { pipeline_id: 1, stage_id: 11, value: 10, currency: 'DKK' });
    const loop = pipedrive([{ data: [one], next: 'A' }, { data: [one], next: 'B' }, { data: [], next: 'A' }, { data: [] }]);
    const looped = (await loop.gw.callTool('pipeline_by_stage', {})).structuredContent as { complete: boolean; totals: { dealCount: number } };
    expect(looped.complete).toBe(false);
    expect(looped.totals.dealCount).toBe(1);
  });

  it('withholds an answer that redaction would take out of its form', async () => {
    for (const name of ['pipeline_by_stage', ' pipeline_by_stage ', 'pipedrive_pipeline_by_stage']) {
      const { fetchImpl } = pipedrive([{ data: [deal(1, { pipeline_id: 1, stage_id: 11, value: 87654321098765.4, currency: 'DKK' })] }]);
      const gw = testGateway({ apiToken: '87654321098765.4', fetchImpl });
      const result = await gw.callTool(name, {});
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain('87654321098765');
    }
  });

  it('rounds half a cent up', async () => {
    const { gw } = pipedrive([{ data: [deal(1, { pipeline_id: 1, stage_id: 11, value: 1.15, currency: 'DKK', probability: 50 })] }]);
    const data = (await gw.callTool('pipeline_by_stage', {})).structuredContent as { totals: { weightedAmount: number } };
    expect(data.totals.weightedAmount).toBe(0.58);
  });

  it('advertises the form and answers with structuredContent on the MCP server too', async () => {
    const { fetchImpl } = pipedrive([{ data: [deal(1, { pipeline_id: 1, stage_id: 11, value: 10, currency: 'DKK' })] }]);
    const server = createServer({ client: testClient({ apiToken: TOKEN, fetchImpl }) } as never);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcp = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), mcp.connect(clientTransport)]);
    const { tools } = await mcp.listTools();
    const listed = tools.find(tool => tool.name === 'pipedrive_pipeline_by_stage');
    expect(listed?.outputSchema?.required).toEqual(PIPELINE_BY_STAGE_OUTPUT.required);
    expect(tools.filter(tool => tool.outputSchema).map(tool => tool.name)).toEqual(['pipedrive_pipeline_by_stage']);
    const result = await mcp.callTool({ name: 'pipedrive_pipeline_by_stage', arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(fits(result.structuredContent).valid).toBe(true);
    expect((result.structuredContent as { totals: { amount: number } }).totals.amount).toBe(10);
  });
});

describe('the shared form', () => {
  it('reads probabilities as fractions or percentages and refuses what is not one', () => {
    expect(probabilityOf('0.2')).toBe(0.2);
    expect(probabilityOf(40, true)).toBe(0.4);
    expect(probabilityOf('abc')).toBeNull();
    expect(probabilityOf(1.5)).toBeNull();
    expect(probabilityOf(null)).toBeNull();
  });

  it('rounds half away from zero, and reads an amount no deal has as no amount', () => {
    const stage = { id: 's', name: 'S', probability: 0.5 };
    const one = (amount: number) =>
      pipelineByStage({
        currency: 'DKK',
        asOf: '2026-12-14',
        complete: true,
        pipelines: [{ id: 'p', name: 'P', stages: [stage] }],
        deals: [{ pipelineId: 'p', stageId: 's', amount: amountOf(amount), otherCurrency: false, probability: null }],
      });
    expect(one(-1.15).totals.weightedAmount).toBe(-0.58);
    expect(one(12345678901234.56).totals.amount).toBe(12345678901234.56);
    expect(one(0.004).totals.amount).toBe(0);
    // Summed exactly: 3 x 1.15 x 50 % is 1.725, and 1,000.15 x 30 % is 300.045, both rounded up.
    const sum = (amounts: number[], probability: number) =>
      pipelineByStage({
        currency: 'DKK',
        asOf: '2026-12-14',
        complete: true,
        pipelines: [{ id: 'p', name: 'P', stages: [{ id: 's', name: 'S', probability }] }],
        deals: amounts.map(amount => ({ pipelineId: 'p', stageId: 's', amount, otherCurrency: false, probability: null })),
      }).totals;
    expect(sum([1.15, 1.15, 1.15], 0.5)).toEqual({ dealCount: 3, amount: 3.45, weightedAmount: 1.73, withoutAmount: 0 });
    expect(sum([1000.15], 0.3).weightedAmount).toBe(300.05);
    expect(sum([0.1, 0.2], 1).amount).toBe(0.3);
    expect(sum([123456789012345.67], 1)).toEqual({ dealCount: 1, amount: 123456789012345.67, weightedAmount: 123456789012345.67, withoutAmount: 0 });
    expect(sum([-0.575], 1).amount).toBe(-0.58);
    expect(one(1.15).totals.weightedAmount).toBe(0.58);
    const huge = one(1e307);
    expect(fits(huge).valid).toBe(true);
    expect(huge.totals).toEqual({ dealCount: 1, amount: 0, weightedAmount: 0, withoutAmount: 1 });
  });

  it('fits the form also when there is nothing', () => {
    const empty = pipelineByStage({ currency: null, asOf: '2026-12-14', complete: true, pipelines: [], deals: [] });
    expect(fits(empty).valid).toBe(true);
    expect(empty.totals).toEqual({ dealCount: 0, amount: 0, weightedAmount: 0, withoutAmount: 0 });
  });
});
