/**
 * Synthetic data for a fictional bicycle parts distributor.
 * No real company, customer or figure appears anywhere in this repository.
 */
export const DB = {
  stock: [
    { sku: "BRK-204", name: "Hydraulic brake caliper", sellable: 412, reserved: 88, warehouse: "North" },
    { sku: "CHN-118", name: "11-speed chain", sellable: 1_940, reserved: 210, warehouse: "North" },
    { sku: "WHL-700", name: "700c wheelset", sellable: 36, reserved: 30, warehouse: "South" },
    { sku: "SDL-045", name: "Carbon saddle", sellable: 0, reserved: 0, warehouse: "South" },
  ],
  orders: [
    { id: "SO-9012", customer: "Cumbre Cycles", date: "2026-07-18", units: 240, sku: "CHN-118", total_usd: 4_320 },
    { id: "SO-8871", customer: "Cumbre Cycles", date: "2026-06-02", units: 60, sku: "BRK-204", total_usd: 5_100 },
    { id: "SO-8804", customer: "Andes Bike Co", date: "2026-05-28", units: 12, sku: "WHL-700", total_usd: 7_680 },
  ],
  terms: [
    { customer: "Cumbre Cycles", terms_days: 45, credit_limit_usd: 25_000, overdue_usd: 0 },
    { customer: "Andes Bike Co", terms_days: 30, credit_limit_usd: 10_000, overdue_usd: 1_240 },
  ],
  shipments: [
    { tracking: "TRK-55210", status: "in transit", carrier: "Andes Freight", eta: "2026-08-04" },
    { tracking: "TRK-55198", status: "delivered", carrier: "Andes Freight", eta: "2026-07-21" },
  ],
} as const;
