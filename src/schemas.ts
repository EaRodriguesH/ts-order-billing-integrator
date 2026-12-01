import { z } from "zod";

export const StoreOrderSchema = z.object({
  orderId: z.string().min(1).max(64),
  customerEmail: z.string().email(),
  currency: z.enum(["BRL", "USD", "EUR"]),
  totalCents: z.number().int().positive().max(100_000_000),
  createdAt: z.string().datetime(),
});

export type StoreOrder = z.infer<typeof StoreOrderSchema>;

export const StoreOrdersEnvelopeSchema = z.object({
  orders: z.array(z.unknown()),
});

export const BillingChargeRequestSchema = z.object({
  externalOrderId: z.string().min(1),
  customerEmail: z.string().email(),
  currency: z.enum(["BRL", "USD", "EUR"]),
  amountCents: z.number().int().positive(),
});

export type BillingChargeRequest = z.infer<typeof BillingChargeRequestSchema>;

export const BillingChargeResponseSchema = z.object({
  chargeId: z.string().min(1),
  status: z.enum(["created", "already_exists"]),
  amountCents: z.number().int().positive(),
});

export type BillingChargeResponse = z.infer<typeof BillingChargeResponseSchema>;
