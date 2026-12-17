import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";

import { type AiProvider, DEFAULT_MODELS } from "../autofix/agent";
import { DATABASE } from "../database/database.provider";
import type { DatabaseClient } from "../database/database.provider";
import { AuditService } from "../audit/audit.service";
import {
  aiModelPricingRules,
  aiUsageLedger,
  organizationAiPricingOverrides,
} from "../database/schema";

// Provider responses evolve quickly. Keep their metered units verbatim (for
// example cache_creation_input_tokens or web_search_requests) rather than
// forcing them through an incomplete universal enum.
export type UsageDimensions = Record<string, number>;
type Rates = Record<string, number>;
type BillingContext = Record<string, string | boolean | number | null | undefined>;
type PricingConfig = {
  baseRatesPerMillion?: Rates;
  /** Above this prompt length (input tokens of one call), the call uses the "long" contextTier. */
  longContextThresholdTokens?: number;
  derivedUsageRates?: Record<string, { from: string; multiplier: number }>;
  variants?: Array<{
    when: BillingContext;
    baseRatesPerMillion?: Rates;
    ratesPerMillion?: Rates;
  }>;
  modifiers?: Array<{
    when: BillingContext;
    multiplier: number;
    appliesTo: "all_token_usage" | string[];
  }>;
};

/** One model call. Long-context prices depend on the prompt length of each call. */
export type RequestUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

// Usage is normalized to Anthropic-style dimensions; OpenAI and Google rates use their own names.
const RATE_ALIASES: Record<string, string> = {
  input_tokens: "base_input_tokens",
  cached_input_tokens: "cache_read_input_tokens",
  cache_write_tokens: "cache_creation_input_tokens",
};

function canonicalRates(rates: Rates) {
  const result = { ...rates };
  for (const [alias, dimension] of Object.entries(RATE_ALIASES)) {
    if (result[dimension] === undefined && result[alias] !== undefined) {
      result[dimension] = result[alias];
    }
  }
  // Cache writes reported without a TTL are default 5-minute writes on Anthropic.
  if (
    result.cache_creation_input_tokens === undefined &&
    result.cache_write_5m_input_tokens !== undefined
  ) {
    result.cache_creation_input_tokens = result.cache_write_5m_input_tokens;
  }
  return result;
}

export function normalizeUsage(
  input: UsageDimensions & {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  },
) {
  const cacheRead = input.cache_read_input_tokens ?? input.cacheRead ?? input.cacheReadTokens ?? 0;
  const cacheWrite5m = input.cache_write_5m_input_tokens ?? input.cacheWrite5m ?? 0;
  const cacheWrite1h = input.cache_write_1h_input_tokens ?? input.cacheWrite1h ?? 0;
  const cacheWriteOther =
    input.cache_creation_input_tokens ?? input.cacheWriteOther ?? input.cacheWriteTokens ?? 0;
  const known = new Set([
    "inputTokens",
    "outputTokens",
    "cacheReadTokens",
    "cacheWriteTokens",
    "baseInput",
    "cacheWrite5m",
    "cacheWrite1h",
    "cacheRead",
    "cacheWriteOther",
    "output",
    "reasoning",
    "input_tokens",
    "output_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
    "cache_write_5m_input_tokens",
    "cache_write_1h_input_tokens",
  ]);
  return {
    ...Object.fromEntries(
      Object.entries(input).filter(
        ([key, value]) => !known.has(key) && typeof value === "number" && value >= 0,
      ),
    ),
    base_input_tokens:
      input.base_input_tokens ??
      input.baseInput ??
      Math.max(
        0,
        (input.input_tokens ?? input.inputTokens ?? 0) -
          cacheRead -
          cacheWrite5m -
          cacheWrite1h -
          cacheWriteOther,
      ),
    cache_write_5m_input_tokens: cacheWrite5m,
    cache_write_1h_input_tokens: cacheWrite1h,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheWriteOther,
    output_tokens: input.output_tokens ?? input.output ?? input.outputTokens ?? 0,
    reasoning_tokens: input.reasoning_tokens ?? input.reasoning ?? 0,
  };
}

export function estimate(d: UsageDimensions, rates: Rates) {
  const dollars = Object.entries(d).reduce(
    (sum, [dimension, tokens]) => sum + (tokens * (rates[dimension] ?? 0)) / 1_000_000,
    0,
  );
  return Math.round(dollars * 1_000_000);
}

function matches(context: BillingContext, when: BillingContext) {
  return Object.entries(when).every(([key, value]) => context[key] === value);
}

export function resolveRates(
  baseRates: Rates,
  config: PricingConfig,
  dimensions: UsageDimensions,
  context: BillingContext,
) {
  const variant = config.variants?.find((candidate) => matches(context, candidate.when));
  const rates: Rates = {
    ...baseRates,
    ...config.baseRatesPerMillion,
    ...variant?.baseRatesPerMillion,
    ...variant?.ratesPerMillion,
  };
  for (const [dimension, definition] of Object.entries(config.derivedUsageRates ?? {})) {
    rates[dimension] = (rates[definition.from] ?? 0) * definition.multiplier;
  }
  Object.assign(rates, canonicalRates(rates));
  for (const modifier of config.modifiers ?? []) {
    if (!matches(context, modifier.when)) continue;
    const dimensionsToModify =
      modifier.appliesTo === "all_token_usage"
        ? Object.keys(dimensions).filter((key) => key.endsWith("tokens"))
        : modifier.appliesTo;
    for (const dimension of dimensionsToModify) {
      if (rates[dimension] !== undefined) rates[dimension] *= modifier.multiplier;
    }
  }
  return rates;
}

function sumRequests(requests: RequestUsage[]): RequestUsage {
  return requests.reduce<RequestUsage>(
    (total, call) => ({
      inputTokens: total.inputTokens + call.inputTokens,
      outputTokens: total.outputTokens + call.outputTokens,
      cacheReadTokens: total.cacheReadTokens + call.cacheReadTokens,
      cacheWriteTokens: total.cacheWriteTokens + call.cacheWriteTokens,
    }),
    {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
  );
}

/** Usage dimensions of one call. Extra metered units (searches, ...) go with the first call only. */
function callUsage(extra: UsageDimensions | undefined, call: RequestUsage, index: number) {
  return normalizeUsage(index === 0 ? { ...extra, ...call } : { ...call });
}

/** Billing context of one call: "long" when its prompt is above the model's long-context threshold. */
export function callContext(
  context: BillingContext,
  config: PricingConfig,
  inputTokens: number,
): BillingContext {
  if (context.contextTier !== undefined) return context;
  const threshold = config.longContextThresholdTokens;
  const long = threshold !== undefined && inputTokens > threshold;
  return { ...context, contextTier: long ? "long" : "short" };
}

function legacyRates(provider: string, model: string | null): Rates | null {
  try {
    const catalog = JSON.parse(process.env.AI_PRICING_JSON ?? "{}") as Record<
      string,
      Record<string, number>
    >;
    const rates = catalog[`${provider}/${model ?? "default"}`] ?? catalog[`${provider}/default`];
    if (!rates) return null;
    return {
      base_input_tokens: rates.base_input_tokens ?? rates.baseInput ?? rates.input,
      output_tokens: rates.output_tokens ?? rates.output,
      cache_read_input_tokens: rates.cache_read_input_tokens ?? rates.cacheRead,
      cache_creation_input_tokens: rates.cache_creation_input_tokens ?? rates.cacheWrite,
      cache_write_5m_input_tokens: rates.cache_write_5m_input_tokens ?? rates.cacheWrite5m,
      cache_write_1h_input_tokens: rates.cache_write_1h_input_tokens ?? rates.cacheWrite1h,
      reasoning_tokens: rates.reasoning_tokens ?? rates.reasoning,
    };
  } catch {
    return null;
  }
}

@Injectable()
export class AiUsageService {
  constructor(
    @Inject(DATABASE) private readonly db: DatabaseClient,
    private readonly auditService: AuditService,
  ) {}

  async record(input: {
    organizationId: string;
    projectId?: string | null;
    issueId?: string | null;
    operation: "triage" | "autofix";
    provider: string;
    model: string | null;
    usage?: UsageDimensions;
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    /** The model calls behind these totals, so long-context prices apply to the right calls. */
    requests?: RequestUsage[];
    billingContext?: BillingContext;
  }) {
    const { model, dimensions, billingContext, pricing, rates, longRates, estimatedCostMicros } =
      await this.price(input);
    const inputTokens =
      (dimensions.base_input_tokens ?? 0) +
      (dimensions.cache_read_input_tokens ?? 0) +
      (dimensions.cache_write_5m_input_tokens ?? 0) +
      (dimensions.cache_write_1h_input_tokens ?? 0) +
      (dimensions.cache_creation_input_tokens ?? 0);
    const cacheWriteTokens =
      (dimensions.cache_write_5m_input_tokens ?? 0) +
      (dimensions.cache_write_1h_input_tokens ?? 0) +
      (dimensions.cache_creation_input_tokens ?? 0);
    await this.db.insert(aiUsageLedger).values({
      organizationId: input.organizationId,
      projectId: input.projectId ?? null,
      issueId: input.issueId ?? null,
      operation: input.operation,
      provider: input.provider,
      model,
      inputTokens,
      outputTokens: dimensions.output_tokens ?? 0,
      cacheReadTokens: dimensions.cache_read_input_tokens ?? 0,
      cacheWriteTokens,
      usageDimensions: dimensions,
      pricingRuleId: pricing?.id ?? null,
      pricingSnapshot: rates
        ? {
            ratesPerMillion: rates,
            ...(longRates ? { longContextRatesPerMillion: longRates } : {}),
            source: pricing ? "catalog" : "environment",
          }
        : null,
      billingContext,
      estimatedCostMicros,
    });
    return {
      inputTokens,
      outputTokens: dimensions.output_tokens ?? 0,
      cacheReadTokens: dimensions.cache_read_input_tokens ?? 0,
      cacheWriteTokens,
      dimensions,
      billingContext,
      estimatedCostMicros,
    };
  }

  private async price(input: {
    organizationId: string;
    provider: string;
    model: string | null;
    usage?: UsageDimensions;
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    requests?: RequestUsage[];
    billingContext?: BillingContext;
  }) {
    const tokenUsage: UsageDimensions = { ...input.usage };
    const totals = input.requests ? sumRequests(input.requests) : input;
    if (totals.inputTokens !== undefined) tokenUsage.inputTokens = totals.inputTokens;
    if (totals.outputTokens !== undefined) tokenUsage.outputTokens = totals.outputTokens;
    if (totals.cacheReadTokens !== undefined) tokenUsage.cacheReadTokens = totals.cacheReadTokens;
    if (totals.cacheWriteTokens !== undefined)
      tokenUsage.cacheWriteTokens = totals.cacheWriteTokens;
    const dimensions = normalizeUsage(tokenUsage);
    let billingContext = input.billingContext ?? { processingMode: "standard" };
    // No model configured means the provider default: price (and record) that model.
    const model = input.model ?? DEFAULT_MODELS[input.provider as AiProvider] ?? null;
    const pricing = await this.resolvePricing(
      input.organizationId,
      input.provider,
      model,
      billingContext,
    );
    if (!pricing) {
      const fallback = legacyRates(input.provider, model) ?? legacyRates(input.provider, null);
      const rates = fallback ? canonicalRates(fallback) : null;
      const estimatedCostMicros = rates ? estimate(dimensions, rates) : null;
      return {
        model,
        dimensions,
        billingContext,
        pricing,
        rates,
        longRates: null,
        estimatedCostMicros,
      };
    }

    // Without the individual calls, the totals are priced as one call.
    const calls: RequestUsage[] = input.requests ?? [
      {
        inputTokens: totals.inputTokens ?? 0,
        outputTokens: totals.outputTokens ?? 0,
        cacheReadTokens: totals.cacheReadTokens ?? 0,
        cacheWriteTokens: totals.cacheWriteTokens ?? 0,
      },
    ];
    let estimatedCostMicros = 0;
    let rates: Rates | null = null;
    let longRates: Rates | null = null;
    let longCalls = 0;
    for (const [index, call] of calls.entries()) {
      const callDimensions = callUsage(input.usage, call, index);
      const context = callContext(billingContext, pricing.config, call.inputTokens);
      const callRates = resolveRates(pricing.rates, pricing.config, callDimensions, context);
      estimatedCostMicros += estimate(callDimensions, callRates);
      if (context.contextTier === "long") {
        longCalls += 1;
        longRates ??= callRates;
      } else {
        rates ??= callRates;
      }
    }
    rates ??= resolveRates(
      pricing.rates,
      pricing.config,
      dimensions,
      callContext(billingContext, pricing.config, 0),
    );
    if (longCalls > 0) billingContext = { ...billingContext, longContextRequests: longCalls };
    return {
      model,
      dimensions,
      billingContext,
      pricing,
      rates,
      longRates,
      estimatedCostMicros,
    };
  }

  /** What this usage would cost, without recording it. Null when the model has no known price. */
  async estimateCostMicros(input: {
    organizationId: string;
    provider: string;
    model: string | null;
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    requests?: RequestUsage[];
  }): Promise<number | null> {
    return (await this.price(input)).estimatedCostMicros;
  }

  async summary(organizationId: string, days = 30) {
    const since = new Date(Date.now() - days * 86_400_000);
    // Sums are bigint: an int cast overflows past ~2.1 billion tokens or ~$2,147 in micros.
    const [totals] = await this.db
      .select({
        runs: sql<number>`count(*)::int`,
        inputTokens: sql<number>`coalesce(sum(${aiUsageLedger.inputTokens}), 0)::bigint`.mapWith(
          Number,
        ),
        outputTokens: sql<number>`coalesce(sum(${aiUsageLedger.outputTokens}), 0)::bigint`.mapWith(
          Number,
        ),
        cacheReadTokens:
          sql<number>`coalesce(sum(${aiUsageLedger.cacheReadTokens}), 0)::bigint`.mapWith(Number),
        cacheWriteTokens:
          sql<number>`coalesce(sum(${aiUsageLedger.cacheWriteTokens}), 0)::bigint`.mapWith(Number),
        estimatedCostMicros: sql<
          number | null
        >`sum(${aiUsageLedger.estimatedCostMicros})::bigint`.mapWith((value: string | null) =>
          value === null ? null : Number(value),
        ),
      })
      .from(aiUsageLedger)
      .where(
        and(eq(aiUsageLedger.organizationId, organizationId), gte(aiUsageLedger.createdAt, since)),
      );
    const recent = await this.db
      .select()
      .from(aiUsageLedger)
      .where(eq(aiUsageLedger.organizationId, organizationId))
      .orderBy(desc(aiUsageLedger.createdAt))
      .limit(20);
    return { days, totals, recent };
  }

  async listOverrides(organizationId: string) {
    return this.db
      .select()
      .from(organizationAiPricingOverrides)
      .where(eq(organizationAiPricingOverrides.organizationId, organizationId))
      .orderBy(desc(organizationAiPricingOverrides.updatedAt));
  }

  async replaceOverrides(input: {
    organizationId: string;
    actorUserId: string;
    overrides: Array<{
      provider: string;
      model: string;
      conditions?: BillingContext;
      ratesPerMillion: Rates;
      isActive?: boolean;
    }>;
  }) {
    for (const override of input.overrides) {
      if (
        !override.provider ||
        !override.model ||
        !override.ratesPerMillion ||
        Object.values(override.ratesPerMillion).some((rate) => typeof rate !== "number" || rate < 0)
      ) {
        throw new BadRequestException(
          "Each pricing override requires provider, model, and non-negative numeric rates",
        );
      }
    }
    await this.db.transaction(async (tx) => {
      await tx
        .delete(organizationAiPricingOverrides)
        .where(eq(organizationAiPricingOverrides.organizationId, input.organizationId));
      if (input.overrides.length) {
        await tx.insert(organizationAiPricingOverrides).values(
          input.overrides.map((override) => ({
            organizationId: input.organizationId,
            provider: override.provider,
            model: override.model,
            conditions: override.conditions ?? {},
            ratesPerMillion: override.ratesPerMillion,
            isActive: override.isActive ?? true,
            updatedByUserId: input.actorUserId,
          })),
        );
      }
    });
    await this.auditService.record({
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      action: "org.ai_pricing_overrides.updated",
      targetType: "organization_ai_pricing_overrides",
      payload: { count: input.overrides.length },
    });
    return this.listOverrides(input.organizationId);
  }

  private async resolvePricing(
    organizationId: string,
    provider: string,
    model: string | null,
    context: BillingContext,
  ) {
    const overrides = await this.db
      .select()
      .from(organizationAiPricingOverrides)
      .where(
        and(
          eq(organizationAiPricingOverrides.organizationId, organizationId),
          eq(organizationAiPricingOverrides.provider, provider),
          eq(organizationAiPricingOverrides.model, model ?? "default"),
          eq(organizationAiPricingOverrides.isActive, true),
        ),
      );
    const override = overrides
      .filter((candidate) => matches(context, candidate.conditions as BillingContext))
      .sort(
        (a, b) =>
          Object.keys(b.conditions as object).length - Object.keys(a.conditions as object).length,
      )[0];
    if (override)
      return {
        id: override.id,
        rates: override.ratesPerMillion as Rates,
        config: {} as PricingConfig,
      };
    const now = new Date();
    const rows = await this.db
      .select()
      .from(aiModelPricingRules)
      .where(
        and(
          eq(aiModelPricingRules.provider, provider),
          eq(aiModelPricingRules.model, model ?? "default"),
          lte(aiModelPricingRules.effectiveFrom, now),
          or(isNull(aiModelPricingRules.effectiveTo), gte(aiModelPricingRules.effectiveTo, now)),
        ),
      )
      // Every catalog sync adds its rules: on equal dates, the latest catalog wins.
      .orderBy(desc(aiModelPricingRules.effectiveFrom), desc(aiModelPricingRules.createdAt))
      .limit(1);
    const rule = rows[0];
    return rule
      ? {
          id: rule.id,
          rates: rule.ratesPerMillion as Rates,
          config: rule.pricingConfig as PricingConfig,
        }
      : null;
  }
}
