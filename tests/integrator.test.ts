import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { OrderBillingIntegrator } from "../src/integrator.js";

const openServers: http.Server[] = [];

function startMockServer(handler: http.RequestListener): Promise<string> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    openServers.push(server);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8")) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});

describe("OrderBillingIntegrator", () => {
  it("syncs valid orders with Idempotency-Key and Bearer token", async () => {
    const capturedHeaders: Array<{ auth?: string; idempotency?: string }> = [];

    const storeUrl = await startMockServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          orders: [
            {
              orderId: "ORD-1",
              customerEmail: "alice@example.com",
              currency: "USD",
              totalCents: 2500,
              createdAt: "2026-12-01T10:00:00Z",
            },
          ],
        }),
      );
    });

    const billingUrl = await startMockServer(async (req, res) => {
      capturedHeaders.push({
        auth: req.headers.authorization,
        idempotency: req.headers["idempotency-key"] as string | undefined,
      });
      const body = await readJsonBody(req);
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          chargeId: `chg_${String(body.externalOrderId)}`,
          status: "created",
          amountCents: body.amountCents,
        }),
      );
    });

    const integrator = new OrderBillingIntegrator({
      storeApiBaseUrl: storeUrl,
      billingApiBaseUrl: billingUrl,
      billingApiToken: "test-token",
      retryPolicy: { baseDelayMs: 5 },
    });

    const report = await integrator.syncPendingOrders();
    expect(report.totalReceived).toBe(1);
    expect(report.failed).toHaveLength(0);
    expect(report.succeeded).toEqual([
      { orderId: "ORD-1", chargeId: "chg_ORD-1", billingStatus: "created", attempts: 1 },
    ]);
    expect(capturedHeaders).toEqual([
      { auth: "Bearer test-token", idempotency: "order:ORD-1" },
    ]);
  });

  it("retries transient 503 and 429 responses and succeeds", async () => {
    let billingCalls = 0;

    const storeUrl = await startMockServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          orders: [
            {
              orderId: "ORD-RETRY",
              customerEmail: "bob@example.com",
              currency: "BRL",
              totalCents: 9900,
              createdAt: "2026-12-01T11:00:00Z",
            },
          ],
        }),
      );
    });

    const billingUrl = await startMockServer(async (req, res) => {
      billingCalls += 1;
      await readJsonBody(req);
      if (billingCalls === 1) {
        res.writeHead(503, { "Content-Type": "text/plain" });
        res.end("service temporarily unavailable");
        return;
      }
      if (billingCalls === 2) {
        res.writeHead(429, { "Content-Type": "text/plain", "Retry-After": "0" });
        res.end("rate limited");
        return;
      }
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ chargeId: "chg_retry", status: "created", amountCents: 9900 }));
    });

    const integrator = new OrderBillingIntegrator({
      storeApiBaseUrl: storeUrl,
      billingApiBaseUrl: billingUrl,
      billingApiToken: "test-token",
      retryPolicy: { maxAttempts: 3, baseDelayMs: 5 },
    });

    const report = await integrator.syncPendingOrders();
    expect(billingCalls).toBe(3);
    expect(report.succeeded[0]?.attempts).toBe(3);
    expect(report.failed).toHaveLength(0);
  });

  it("does not retry permanent 422 errors from billing API", async () => {
    let billingCalls = 0;

    const storeUrl = await startMockServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          orders: [
            {
              orderId: "ORD-422",
              customerEmail: "carol@example.com",
              currency: "EUR",
              totalCents: 1500,
              createdAt: "2026-12-01T12:00:00Z",
            },
          ],
        }),
      );
    });

    const billingUrl = await startMockServer(async (req, res) => {
      billingCalls += 1;
      await readJsonBody(req);
      res.writeHead(422, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "currency disabled" }));
    });

    const integrator = new OrderBillingIntegrator({
      storeApiBaseUrl: storeUrl,
      billingApiBaseUrl: billingUrl,
      billingApiToken: "test-token",
      retryPolicy: { maxAttempts: 3, baseDelayMs: 5 },
    });

    const report = await integrator.syncPendingOrders();
    expect(billingCalls).toBe(1);
    expect(report.succeeded).toHaveLength(0);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]).toMatchObject({
      orderId: "ORD-422",
      code: "HTTP_422",
      retryable: false,
    });
  });

  it("retries after real timeout and fails gracefully when exhausted", async () => {
    let billingCalls = 0;

    const storeUrl = await startMockServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          orders: [
            {
              orderId: "ORD-SLOW",
              customerEmail: "dave@example.com",
              currency: "USD",
              totalCents: 3000,
              createdAt: "2026-12-01T13:00:00Z",
            },
          ],
        }),
      );
    });

    const billingUrl = await startMockServer((_req, res) => {
      billingCalls += 1;
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ chargeId: "late", status: "created", amountCents: 3000 }));
        }
      }, 200);
    });

    const integrator = new OrderBillingIntegrator({
      storeApiBaseUrl: storeUrl,
      billingApiBaseUrl: billingUrl,
      billingApiToken: "test-token",
      retryPolicy: { maxAttempts: 2, baseDelayMs: 5, timeoutMs: 40 },
    });

    const report = await integrator.syncPendingOrders();
    expect(billingCalls).toBe(2);
    expect(report.failed[0]).toMatchObject({
      orderId: "ORD-SLOW",
      code: "TIMEOUT",
      retryable: true,
    });
  });

  it("isolates invalid orders and invalid billing responses inside a batch", async () => {
    const storeUrl = await startMockServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          orders: [
            {
              orderId: "ORD-BAD-INPUT",
              customerEmail: "invalid-email",
              currency: "BRL",
              totalCents: -10,
              createdAt: "2026-12-01T14:00:00Z",
            },
            {
              orderId: "ORD-BAD-BILLING-RESP",
              customerEmail: "erin@example.com",
              currency: "BRL",
              totalCents: 5000,
              createdAt: "2026-12-01T14:01:00Z",
            },
            {
              orderId: "ORD-GOOD",
              customerEmail: "frank@example.com",
              currency: "BRL",
              totalCents: 7500,
              createdAt: "2026-12-01T14:02:00Z",
            },
          ],
        }),
      );
    });

    const billingUrl = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req);
      if (body.externalOrderId === "ORD-BAD-BILLING-RESP") {
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ unexpected: true }));
        return;
      }
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          chargeId: "chg_good",
          status: "already_exists",
          amountCents: 7500,
        }),
      );
    });

    const integrator = new OrderBillingIntegrator({
      storeApiBaseUrl: storeUrl,
      billingApiBaseUrl: billingUrl,
      billingApiToken: "test-token",
      retryPolicy: { baseDelayMs: 5 },
    });

    const report = await integrator.syncPendingOrders();
    expect(report.totalReceived).toBe(3);
    expect(report.succeeded).toEqual([
      { orderId: "ORD-GOOD", chargeId: "chg_good", billingStatus: "already_exists", attempts: 1 },
    ]);
    expect(report.failed.map((f) => [f.orderId, f.code])).toEqual([
      ["ORD-BAD-INPUT", "VALIDATION_ERROR"],
      ["ORD-BAD-BILLING-RESP", "VALIDATION_ERROR"],
    ]);
  });
});
