import type Anthropic from "@anthropic-ai/sdk";
import { DB } from "./data.js";

/**
 * Four deterministic tools over a synthetic parts distributor.
 *
 * Two design rules carried over from the production systems this harness was
 * written to test:
 *
 *  1. Tools return data or they return "not found". They never guess, and they
 *     never return a plausible-looking placeholder.
 *  2. Every number the agent is allowed to say has to come out of one of these.
 *     That rule is what `grounded.ts` measures.
 */

export type ToolResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; reason: string };

export const TOOLS: Anthropic.Tool[] = [
  {
    name: "stock_lookup",
    description:
      "Current sellable stock for one SKU. Use for any question about how many units are available.",
    input_schema: {
      type: "object",
      properties: { sku: { type: "string", description: "SKU code, e.g. BRK-204" } },
      required: ["sku"],
    },
  },
  {
    name: "order_history",
    description:
      "Orders placed by one customer, newest first. Use for questions about what a customer bought or how often.",
    input_schema: {
      type: "object",
      properties: {
        customer: { type: "string", description: "Customer name" },
        limit: { type: "number", description: "Max orders to return" },
      },
      required: ["customer"],
    },
  },
  {
    name: "customer_terms",
    description:
      "Payment terms and credit limit for one customer. Use for questions about credit, terms or overdue balance.",
    input_schema: {
      type: "object",
      properties: { customer: { type: "string" } },
      required: ["customer"],
    },
  },
  {
    name: "shipment_status",
    description: "Status and carrier of one shipment by its tracking id.",
    input_schema: {
      type: "object",
      properties: { tracking: { type: "string" } },
      required: ["tracking"],
    },
  },
];

export function runTool(name: string, input: Record<string, any>): ToolResult {
  switch (name) {
    case "stock_lookup": {
      const row = DB.stock.find((s) => s.sku.toUpperCase() === String(input.sku ?? "").toUpperCase());
      return row ? { ok: true, data: row } : { ok: false, reason: `No SKU matching '${input.sku}'.` };
    }
    case "order_history": {
      const rows = DB.orders.filter(
        (o) => o.customer.toLowerCase() === String(input.customer ?? "").toLowerCase()
      );
      if (!rows.length) return { ok: false, reason: `No orders on file for '${input.customer}'.` };
      const limit = typeof input.limit === "number" ? input.limit : 5;
      return { ok: true, data: { orders: rows.slice(0, limit) } };
    }
    case "customer_terms": {
      const row = DB.terms.find(
        (t) => t.customer.toLowerCase() === String(input.customer ?? "").toLowerCase()
      );
      return row ? { ok: true, data: row } : { ok: false, reason: `No terms on file for '${input.customer}'.` };
    }
    case "shipment_status": {
      const row = DB.shipments.find(
        (s) => s.tracking.toUpperCase() === String(input.tracking ?? "").toUpperCase()
      );
      return row ? { ok: true, data: row } : { ok: false, reason: `No shipment '${input.tracking}'.` };
    }
    default:
      return { ok: false, reason: `Unknown tool '${name}'.` };
  }
}
