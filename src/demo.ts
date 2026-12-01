import http from "node:http";
import type { AddressInfo } from "node:net";
import { OrderBillingIntegrator } from "./integrator.js";

function startServer(
  handler: http.RequestListener,
): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function main(): Promise<void> {
  const store = await startServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        orders: [
          {
            orderId: "ORD-1001",
            customerEmail: "buyer@example.com",
            currency: "BRL",
            totalCents: 12990,
            createdAt: "2026-12-01T18:00:00Z",
          },
          {
            orderId: "ORD-INVALID",
            customerEmail: "not-an-email",
            currency: "BRL",
            totalCents: -50,
            createdAt: "2026-12-01T18:01:00Z",
          },
        ],
      }),
    );
  });

  const billing = await startServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as {
        externalOrderId: string;
        amountCents: number;
      };
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          chargeId: `chg_${body.externalOrderId}`,
          status: "created",
          amountCents: body.amountCents,
        }),
      );
    });
  });

  try {
    const integrator = new OrderBillingIntegrator({
      storeApiBaseUrl: store.baseUrl,
      billingApiBaseUrl: billing.baseUrl,
      billingApiToken: "mock-demo-token",
    });

    const report = await integrator.syncPendingOrders();
    console.log(JSON.stringify(report, null, 2));
  } finally {
    store.server.close();
    billing.server.close();
  }
}

void main();
