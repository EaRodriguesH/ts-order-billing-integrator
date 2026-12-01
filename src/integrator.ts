import { PayloadValidationError, IntegrationError } from "./errors.js";
import { fetchJsonWithRetry, type RetryPolicy } from "./httpClient.js";
import {
  BillingChargeRequestSchema,
  BillingChargeResponseSchema,
  StoreOrderSchema,
  StoreOrdersEnvelopeSchema,
  type BillingChargeResponse,
  type StoreOrder,
} from "./schemas.js";

export interface IntegratorConfig {
  storeApiBaseUrl: string;
  billingApiBaseUrl: string;
  billingApiToken: string;
  retryPolicy?: Partial<RetryPolicy>;
}

export interface SyncSuccessItem {
  orderId: string;
  chargeId: string;
  billingStatus: BillingChargeResponse["status"];
  attempts: number;
}

export interface SyncFailureItem {
  orderId: string;
  code: string;
  message: string;
  retryable: boolean;
}

export interface SyncBatchReport {
  totalReceived: number;
  succeeded: SyncSuccessItem[];
  failed: SyncFailureItem[];
}

export class OrderBillingIntegrator {
  private readonly storeBaseUrl: string;
  private readonly billingBaseUrl: string;
  private readonly billingToken: string;
  private readonly retryPolicy?: Partial<RetryPolicy>;

  constructor(config: IntegratorConfig) {
    this.storeBaseUrl = config.storeApiBaseUrl.replace(/\/+$/, "");
    this.billingBaseUrl = config.billingApiBaseUrl.replace(/\/+$/, "");
    this.billingToken = config.billingApiToken;
    this.retryPolicy = config.retryPolicy;
  }

  async syncPendingOrders(): Promise<SyncBatchReport> {
    const storeResp = await fetchJsonWithRetry(
      `${this.storeBaseUrl}/orders?status=pending`,
      { method: "GET", headers: { Accept: "application/json" } },
      this.retryPolicy,
    );

    const envelope = StoreOrdersEnvelopeSchema.safeParse(storeResp.data);
    if (!envelope.success) {
      throw new PayloadValidationError(
        `Invalid store orders envelope: ${envelope.error.issues[0]?.message ?? "unknown"}`,
      );
    }

    const report: SyncBatchReport = {
      totalReceived: envelope.data.orders.length,
      succeeded: [],
      failed: [],
    };

    for (const rawOrder of envelope.data.orders) {
      const parsedOrder = StoreOrderSchema.safeParse(rawOrder);
      if (!parsedOrder.success) {
        const candidateId =
          typeof rawOrder === "object" &&
          rawOrder !== null &&
          "orderId" in rawOrder &&
          typeof (rawOrder as Record<string, unknown>).orderId === "string"
            ? (rawOrder as Record<string, string>).orderId
            : "unknown";

        report.failed.push({
          orderId: candidateId,
          code: "VALIDATION_ERROR",
          message: parsedOrder.error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; "),
          retryable: false,
        });
        continue;
      }

      await this.sendSingleCharge(parsedOrder.data, report);
    }

    return report;
  }

  private async sendSingleCharge(order: StoreOrder, report: SyncBatchReport): Promise<void> {
    const chargePayload = BillingChargeRequestSchema.parse({
      externalOrderId: order.orderId,
      customerEmail: order.customerEmail,
      currency: order.currency,
      amountCents: order.totalCents,
    });

    try {
      const result = await fetchJsonWithRetry(
        `${this.billingBaseUrl}/charges`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${this.billingToken}`,
            "Idempotency-Key": `order:${order.orderId}`,
          },
          body: JSON.stringify(chargePayload),
        },
        this.retryPolicy,
      );

      const parsedBilling = BillingChargeResponseSchema.safeParse(result.data);
      if (!parsedBilling.success) {
        throw new PayloadValidationError(
          `Invalid billing response for ${order.orderId}: ${parsedBilling.error.issues[0]?.message ?? "unknown"}`,
        );
      }

      report.succeeded.push({
        orderId: order.orderId,
        chargeId: parsedBilling.data.chargeId,
        billingStatus: parsedBilling.data.status,
        attempts: result.attempts,
      });
    } catch (err) {
      if (err instanceof IntegrationError) {
        report.failed.push({
          orderId: order.orderId,
          code: err.code,
          message: err.message,
          retryable: err.retryable,
        });
        return;
      }

      report.failed.push({
        orderId: order.orderId,
        code: "UNKNOWN_ERROR",
        message: err instanceof Error ? err.message : String(err),
        retryable: false,
      });
    }
  }
}
