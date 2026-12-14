/*
 * pipeline_by_stage: the open deals summed per pipeline and stage, in a fixed form (outputSchema) that is the same in
 * every CRM server of this family (HubSpot, Pipedrive), so a host can show one card for all of them. This file is
 * shared word for word between those servers; only the reading of the system's API differs.
 *
 * Amounts are numbers in one currency (the company's, or where the system has none, the user's default), rounded to
 * two decimals, half away from zero. A deal whose amount is in another currency,
 * with no amount in the company currency beside it, is counted in dealCount and notInCurrency, never in a sum. A deal
 * without an amount (none, or 0) is counted in dealCount and withoutAmount. The weighted amount is each deal's amount
 * times its probability (the deal's own when the system gives one, else its stage's); it is null where a counted
 * amount has no probability. Won and lost stages are left out; every open stage is listed in its pipeline's order,
 * also with 0 deals. Ids are strings. Nothing here reads the system or keeps anything.
 */

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

/** An open stage of a pipeline, in the pipeline's order. */
export interface FormStage {
  readonly id: string;
  readonly name: string | null;
  /** The stage's win probability, 0..1, or null when the system gives none. */
  readonly probability: number | null;
}

/** A pipeline with its open stages in order. */
export interface FormPipeline {
  readonly id: string;
  readonly name: string | null;
  readonly stages: readonly FormStage[];
}

/** One open deal, as the system's reader made it. */
export interface FormDeal {
  readonly pipelineId: string | null;
  readonly stageId: string | null;
  /** The amount in the company currency; null when the deal has none (or 0) or it is only in another currency. */
  readonly amount: number | null;
  /** True when the deal has an amount, but only in another currency. */
  readonly otherCurrency: boolean;
  /** The deal's own probability, 0..1, when the system gives one; else null (the stage's is used). */
  readonly probability: number | null;
}

export interface PipelineTotals {
  dealCount: number;
  amount: number;
  weightedAmount: number | null;
  withoutAmount: number;
}

export interface PipelineByStage {
  currency: string | null;
  asOf: string;
  complete: boolean;
  notInCurrency: number;
  totals: PipelineTotals;
  pipelines: Array<{
    id: string;
    name: string | null;
    totals: PipelineTotals;
    stages: Array<{
      id: string;
      name: string | null;
      order: number;
      probability: number | null;
      dealCount: number;
      amount: number;
      weightedAmount: number | null;
    }>;
  }>;
}

/**
 * Money is summed exactly, as integers: an amount in millionths (AMOUNT_SCALE), a weighted amount in amount units times
 * probability units (probabilities have at most four decimals), so 3 x 1.15 x 50 % is 1.725 and not 1.72499999…
 * Each number is read from its shortest decimal form (what String gives), so a binary 0.57499999… that reads 0.575 is
 * 0.575. Rounded to cents only at the end, half away from zero as on paper: 0.575 is 0.58 and -0.575 is -0.58.
 */
const AMOUNT_DECIMALS = 6;
const PROBABILITY_DECIMALS = 4;

/** A number as an integer of 10^-decimals units, half away from zero beyond them. */
function units(value: number, decimals: number): bigint {
  if (!Number.isFinite(value) || value === 0) return 0n;
  const text = Math.abs(value).toString();
  // Below 1e-6 String writes an exponent: less than any unit kept here.
  if (text.includes('e')) return 0n;
  const [whole = '0', fraction = ''] = text.split('.');
  let result = BigInt(`${whole}${fraction.slice(0, decimals).padEnd(decimals, '0')}`);
  if (fraction.length > decimals && fraction.charCodeAt(decimals) >= 53 /* '5' */) result += 1n;
  return value < 0 ? -result : result;
}

/** An integer of 10^-decimals units as a number of cents, half away from zero. */
function cents(value: bigint, decimals: number): number {
  const step = 10n ** BigInt(decimals - 2);
  const size = value < 0n ? -value : value;
  let whole = size / step;
  if ((size % step) * 2n >= step) whole += 1n;
  // Through the decimal text, so cents beyond Number.MAX_SAFE_INTEGER still give the nearest number to the amount.
  const text = `${whole / 100n}.${String(whole % 100n).padStart(2, '0')}`;
  return (value < 0n ? -Number(text) : Number(text)) + 0;
}

/** Larger than any real deal; an amount beyond it is read as no amount, so no sum can overflow to Infinity. */
const MAX_AMOUNT = 1e15;

/** A probability as 0..1, from a fraction or (percent: true) a percentage; anything else is null. */
export function probabilityOf(value: unknown, percent = false): number | null {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) return null;
  const fraction = percent ? number / 100 : number;
  return fraction >= 0 && fraction <= 1 ? Math.round(fraction * 10_000) / 10_000 : null;
}

/** An amount as a finite number below MAX_AMOUNT in size, or null. */
export function amountOf(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && Math.abs(number) < MAX_AMOUNT ? number : null;
}

/** Today (YYYY-MM-DD) in the account's time zone; UTC when it gives none or one that is not known. */
export function todayIn(timeZone: string | null | undefined, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

class Sum {
  dealCount = 0;
  amount = 0n;
  weighted = 0n;
  weightKnown = true;
  withoutAmount = 0;

  add(deal: FormDeal, stageProbability: number | null): void {
    this.dealCount += 1;
    if (deal.otherCurrency) return;
    if (deal.amount === null || deal.amount === 0) {
      this.withoutAmount += 1;
      return;
    }
    const amount = units(deal.amount, AMOUNT_DECIMALS);
    this.amount += amount;
    const probability = deal.probability ?? stageProbability;
    if (probability === null) this.weightKnown = false;
    else this.weighted += amount * units(probability, PROBABILITY_DECIMALS);
  }

  totals(): PipelineTotals {
    return {
      dealCount: this.dealCount,
      amount: cents(this.amount, AMOUNT_DECIMALS),
      weightedAmount: this.weightKnown ? cents(this.weighted, AMOUNT_DECIMALS + PROBABILITY_DECIMALS) : null,
      withoutAmount: this.withoutAmount,
    };
  }
}

/** The answer: the open deals summed per pipeline and stage. `pipelines` are the ones to show, in order. */
export function pipelineByStage(given: {
  currency: string | null;
  asOf: string;
  complete: boolean;
  pipelines: readonly FormPipeline[];
  deals: readonly FormDeal[];
}): PipelineByStage {
  const all = new Sum();
  const byPipeline = new Map(given.pipelines.map(pipeline => [pipeline.id, new Sum()]));
  const byStage = new Map<string, Sum>();
  const stageOf = new Map<string, FormStage>();
  for (const pipeline of given.pipelines) {
    for (const stage of pipeline.stages) {
      byStage.set(`${pipeline.id}\u0000${stage.id}`, new Sum());
      stageOf.set(`${pipeline.id}\u0000${stage.id}`, stage);
    }
  }
  let notInCurrency = 0;
  for (const deal of given.deals) {
    if (deal.otherCurrency) notInCurrency += 1;
    const key = `${deal.pipelineId ?? ''}\u0000${deal.stageId ?? ''}`;
    const stageProbability = stageOf.get(key)?.probability ?? null;
    all.add(deal, stageProbability);
    if (deal.pipelineId !== null) byPipeline.get(deal.pipelineId)?.add(deal, stageProbability);
    byStage.get(key)?.add(deal, stageProbability);
  }
  return {
    currency: given.currency,
    asOf: given.asOf,
    complete: given.complete,
    notInCurrency,
    totals: all.totals(),
    pipelines: given.pipelines.map(pipeline => ({
      id: pipeline.id,
      name: pipeline.name,
      totals: (byPipeline.get(pipeline.id) as Sum).totals(),
      stages: pipeline.stages.map((stage, index) => {
        const sum = (byStage.get(`${pipeline.id}\u0000${stage.id}`) as Sum).totals();
        return {
          id: stage.id,
          name: stage.name,
          order: index + 1,
          probability: stage.probability,
          dealCount: sum.dealCount,
          amount: sum.amount,
          weightedAmount: sum.weightedAmount,
        };
      }),
    })),
  };
}

// ---------------------------------------------------------------------------
// The fixed form (outputSchema)

const count = { type: 'integer', minimum: 0 } satisfies JsonObject;
const amount = { type: 'number', description: 'In the currency named by currency, rounded to two decimals.' } satisfies JsonObject;
const weightedAmount = {
  type: ['number', 'null'],
  description: "Each deal's amount times its probability (the deal's own, else its stage's), rounded to two decimals; null when a counted amount has no probability.",
} satisfies JsonObject;
const nullableName = { type: ['string', 'null'] } satisfies JsonObject;

const totalsOutput = {
  type: 'object',
  properties: {
    dealCount: { ...count, description: 'Open deals, also those without an amount or in another currency.' },
    amount,
    weightedAmount,
    withoutAmount: { ...count, description: 'Open deals without an amount (none, or 0).' },
  },
  required: ['dealCount', 'amount', 'weightedAmount', 'withoutAmount'],
  additionalProperties: false,
} satisfies JsonObject;

/** The form of pipeline_by_stage's answer: the same in every server that has the tool. */
export const PIPELINE_BY_STAGE_OUTPUT = {
  type: 'object',
  properties: {
    currency: { type: ['string', 'null'], pattern: '^[A-Z]{3}$', description: "ISO 4217 code of the currency the amounts are in: the company currency where the system has one, else the user's default currency (Pipedrive); null when the system gives none." },
    asOf: { type: 'string', pattern: String.raw`^\d{4}-\d{2}-\d{2}$`, description: "Today in the account's time zone." },
    complete: { type: 'boolean', description: 'False when not every open deal was read; the sums then cover only those read.' },
    notInCurrency: { ...count, description: 'Open deals left out of the amounts because their amount is only in another currency; still in dealCount.' },
    totals: totalsOutput,
    pipelines: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: nullableName,
          totals: totalsOutput,
          stages: {
            type: 'array',
            description: 'The open stages in the pipeline order, also those with 0 deals; won and lost stages are not listed.',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                name: nullableName,
                order: { type: 'integer', minimum: 1, description: 'The position in the pipeline, from 1.' },
                probability: { type: ['number', 'null'], minimum: 0, maximum: 1, description: "The stage's win probability, 0..1." },
                dealCount: count,
                amount,
                weightedAmount,
              },
              required: ['id', 'name', 'order', 'probability', 'dealCount', 'amount', 'weightedAmount'],
              additionalProperties: false,
            },
          },
        },
        required: ['id', 'name', 'totals', 'stages'],
        additionalProperties: false,
      },
    },
  },
  required: ['currency', 'asOf', 'complete', 'notInCurrency', 'totals', 'pipelines'],
  additionalProperties: false,
} satisfies JsonObject;
