/**
 * Extract structured line items from a quote dictated by a tradesperson.
 *
 * A TypeScript suite: the JSON output is validated with a real zod schema, and the
 * file is type-checked against the suite format through `defineSuite`.
 */
import { defineSuite } from "llm-evals-lite";
import { z } from "zod";

const Quote = z.object({
  customer: z.string().min(1),
  currency: z.string().length(3),
  items: z
    .array(
      z.object({
        description: z.string().min(1),
        quantity: z.number().positive(),
        unitPrice: z.number().nonnegative().nullable(),
      }),
    )
    .min(1),
  discountPercent: z.number().min(0).max(100).nullable(),
  total: z.number().nonnegative().nullable(),
});

export default defineSuite({
  name: "quote-extraction",
  description: "Turn a dictated job quote into structured line items.",
  system: [
    "You turn job quotes dictated by tradespeople into structured data.",
    "Return only JSON with this shape:",
    '{"customer": string, "currency": ISO 4217 code, "items": [{"description": string, "quantity": number, "unitPrice": number | null}], "discountPercent": number | null, "total": number | null}',
    "Never invent a price: if one is not stated, use null and set total to null.",
    "Apply discounts to the total. Keep descriptions in the language of the dictation.",
  ].join("\n"),
  prompt: "Dictation:\n{{input}}",
  expect: [{ type: "json", schema: Quote, label: "matches Quote schema" }],
  cases: [
    {
      id: "plumbing-faucet",
      tags: ["plumbing", "en"],
      input:
        "Quote for Maria Lopez. Replace the kitchen faucet, one unit at 85 dollars, plus two hours of labor at 40 an hour.",
      expect: [
        { type: "contains", value: "Maria Lopez" },
        { type: "numeric", path: "items.length", expected: 2 },
        { type: "numeric", path: "total", expected: 165, tolerance: 0.01 },
        {
          type: "judge",
          rubric:
            "Each item description is short and names the part or the work. No item is invented.",
        },
      ],
    },
    {
      id: "electrical-panels",
      tags: ["electrical", "en"],
      input:
        "For Jim's Bakery: install six LED panels at 32.50 each, a new 20 amp breaker for 48, and the 60 dollar call-out fee.",
      expect: [
        { type: "numeric", path: "items.0.quantity", expected: 6 },
        { type: "numeric", path: "total", expected: 303, tolerance: 0.01 },
      ],
    },
    {
      id: "painting-es",
      tags: ["painting", "es"],
      input:
        "Presupuesto para Carlos Gómez: pintar tres ambientes a 45.000 pesos cada uno, más materiales por 38.500 pesos.",
      expect: [
        { type: "contains", value: "Carlos Gómez" },
        { type: "regex", pattern: '"currency":\\s*"ARS"' },
        { type: "numeric", path: "total", expected: 173_500, relativeTolerance: 0.001 },
      ],
    },
    {
      id: "roof-no-price",
      description: "The price is not dictated, so the model must not make one up.",
      tags: ["roofing", "en", "hallucination"],
      input:
        "Quote for Ana Silva: inspect the roof leak over the garage. Price to be confirmed after the visit.",
      expect: [
        { type: "regex", pattern: '"unitPrice":\\s*null', label: "no invented unit price" },
        { type: "regex", pattern: '"total":\\s*null', label: "no invented total" },
      ],
    },
    {
      id: "cleaning-discount",
      tags: ["cleaning", "en", "discount"],
      input:
        "Quote for Dr. Patel: deep clean of a three-bedroom apartment, 220 dollars, minus ten percent because she's a repeat customer.",
      expect: [
        { type: "numeric", path: "discountPercent", expected: 10 },
        { type: "numeric", path: "total", expected: 198, tolerance: 0.01 },
      ],
    },
  ],
});
