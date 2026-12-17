import { readFileSync } from "node:fs";
import { join } from "node:path";

import { callContext, estimate, normalizeUsage, resolveRates } from "./ai-usage.service";

type CatalogRule = {
  model: string;
  effectiveTo?: string;
  ratesPerMillion: Record<string, number>;
  pricingConfig: Parameters<typeof resolveRates>[1];
};

const catalog = JSON.parse(
  readFileSync(join(__dirname, "../../../../pricing/catalog.json"), "utf8"),
) as { models: CatalogRule[] };

function rule(model: string) {
  const found = catalog.models.find((entry) => entry.model === model && !entry.effectiveTo);
  if (!found) throw new Error(`No current catalog rule for ${model}`);
  return found;
}

/** Cost in micros of one model call, priced like AiUsageService does. */
function callCost(
  model: string,
  call: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  },
) {
  const { ratesPerMillion, pricingConfig } = rule(model);
  const dimensions = normalizeUsage({ cacheReadTokens: 0, cacheWriteTokens: 0, ...call });
  const context = callContext({ processingMode: "standard" }, pricingConfig, call.inputTokens);
  return estimate(dimensions, resolveRates(ratesPerMillion, pricingConfig, dimensions, context));
}

describe("AI usage pricing", () => {
  it("prices OpenAI input and cached input, not only output", () => {
    // 150k uncached input at $2, 50k cached at $0.10, 20k output at $10.
    expect(
      callCost("gpt-6.2-sol", {
        inputTokens: 200_000,
        cacheReadTokens: 50_000,
        outputTokens: 20_000,
      }),
    ).toBe(505_000);
  });

  it("applies long-context prices to a call above the threshold", () => {
    // 300k input at $4 and 10k output at $15 (GPT-6.2 Sol above 272k).
    expect(callCost("gpt-6.2-sol", { inputTokens: 300_000, outputTokens: 10_000 })).toBe(1_350_000);
    // Claude Haiku 5.5 above 100k: $0.50 input, $2.50 output.
    expect(callCost("claude-haiku-5-5", { inputTokens: 200_000, outputTokens: 100_000 })).toBe(
      350_000,
    );
    expect(callCost("claude-haiku-5-5", { inputTokens: 50_000, outputTokens: 100_000 })).toBe(
      55_000,
    );
  });

  it("prices Anthropic cache writes without a TTL as 5-minute writes", () => {
    // Claude Opus 5.5: 100k written to the cache at $5, 100k read at $0.20.
    expect(
      callCost("claude-opus-5-5", {
        inputTokens: 200_000,
        cacheWriteTokens: 100_000,
        cacheReadTokens: 100_000,
        outputTokens: 0,
      }),
    ).toBe(520_000);
  });

  it("keeps an explicit context tier", () => {
    expect(callContext({ contextTier: "long" }, { longContextThresholdTokens: 10 }, 0)).toEqual({
      contextTier: "long",
    });
    expect(callContext({}, {}, 1_000_000)).toEqual({ contextTier: "short" });
  });
});
