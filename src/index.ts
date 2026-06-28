/**
 * XentFi Blockchain Network Event Monitor & Slack/Discord Bot
 * --------------------------------------------------------------------------
 * A DevOps notifier: lets an operator toggle on-chain monitoring for
 * specific addresses/chains, registers a XentFi webhook subscription for
 * those addresses, and receives webhook callbacks which it forwards as
 * formatted alerts to Slack and/or Discord via incoming webhook URLs.
 *
 * Endpoints used: POST/DELETE monitoring/{blockchainId}/enable|disable,
 *                 POST /v1/webhooks, GET /v1/webhooks, GET /v1/webhook-events
 */
import "dotenv/config";
import express, { Request, Response, NextFunction } from "express";
import axios from "axios";
import crypto from "crypto";
import { createXentFiClientFromEnv, XentFiApiError } from "./xentfiClient";
import { JsonStore } from "./jsonStore";

interface MonitorRegistration {
  addressId: string;
  blockchainId: string;
  webhookId?: string;
  enabledAt: string;
}

const app = express();
// Keep raw body around for webhook signature verification.
app.use(
  express.json({
    verify: (req: any, buf) => {
      req.rawBody = buf;
    },
  })
);

const client = createXentFiClientFromEnv();
const monitors = new JsonStore<MonitorRegistration>("chain-monitors.json");
const PORT = Number(process.env.PORT || 3008);

const SLACK_WEBHOOK_URL = process.env.SLACK_WEBHOOK_URL;
const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
const WEBHOOK_SIGNING_SECRET = process.env.XENTFI_WEBHOOK_SIGNING_SECRET;

function asyncHandler(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
}

async function notifyChannels(text: string) {
  const tasks: Promise<unknown>[] = [];
  if (SLACK_WEBHOOK_URL) {
    tasks.push(axios.post(SLACK_WEBHOOK_URL, { text }));
  }
  if (DISCORD_WEBHOOK_URL) {
    tasks.push(axios.post(DISCORD_WEBHOOK_URL, { content: text }));
  }
  if (tasks.length === 0) {
    console.warn("No SLACK_WEBHOOK_URL or DISCORD_WEBHOOK_URL configured — alert not delivered:", text);
    return;
  }
  await Promise.allSettled(tasks);
}

/**
 * Enable monitoring for an address on a given blockchain, and register a
 * XentFi webhook subscription so events are pushed to this service.
 *
 * Body: { addressId, blockchainId, network, callbackUrl, name? }
 */
app.post(
  "/v1/monitors",
  asyncHandler(async (req, res) => {
    const { addressId, blockchainId, network, callbackUrl, name } = req.body;
    if (!addressId || !blockchainId || !network) {
      return void res
        .status(400)
        .json({ error: "addressId, blockchainId and network are required" });
    }

    await client.enableAddressMonitoring(addressId, blockchainId);

    const webhook = await client.createWebhook({
      addresses: [addressId],
      network,
      name: name || `monitor-${addressId}`,
      url: callbackUrl,
    });
    const webhookData = webhook.data ?? webhook;

    const registration: MonitorRegistration = {
      addressId,
      blockchainId,
      webhookId: webhookData.id ?? webhookData.subscriptionId,
      enabledAt: new Date().toISOString(),
    };
    monitors.set(`${addressId}:${blockchainId}`, registration);

    await notifyChannels(
      `:satellite: Monitoring enabled for address \`${addressId}\` on chain \`${blockchainId}\`.`
    );

    res.status(201).json({ data: registration });
  })
);

/** Disable monitoring for an address/chain pair. */
app.delete(
  "/v1/monitors/:addressId/:blockchainId",
  asyncHandler(async (req, res) => {
    const { addressId, blockchainId } = req.params;
    await client.disableAddressMonitoring(addressId, blockchainId);
    monitors.delete(`${addressId}:${blockchainId}`);

    await notifyChannels(
      `:no_entry_sign: Monitoring disabled for address \`${addressId}\` on chain \`${blockchainId}\`.`
    );

    res.json({ data: { addressId, blockchainId, disabled: true } });
  })
);

app.get("/v1/monitors", (_req, res) => {
  res.json({ data: Object.values(monitors.all()) });
});

/**
 * Webhook receiver: XentFi calls this with on-chain events for monitored
 * addresses. Verifies an HMAC signature (if a signing secret is configured)
 * and relays a formatted alert to Slack/Discord. Also flags anomalies such
 * as deposits over a configurable security threshold.
 */
app.post(
  "/v1/webhooks/inbound",
  asyncHandler(async (req: any, res) => {
    if (WEBHOOK_SIGNING_SECRET) {
      const signature = req.headers["x-xentfi-signature"];
      const expected = crypto
        .createHmac("sha256", WEBHOOK_SIGNING_SECRET)
        .update(req.rawBody ?? Buffer.from(JSON.stringify(req.body)))
        .digest("hex");
      if (signature !== expected) {
        return void res.status(401).json({ error: "Invalid webhook signature" });
      }
    }

    const event = req.body;
    const value = Number(event?.value ?? event?.data?.value ?? 0);
    const threshold = Number(process.env.ALERT_THRESHOLD_USD || 10000);

    const summary = `:bell: XentFi event \`${event.type ?? "unknown"}\` on address \`${
      event.addressId ?? event.to ?? "?"
    }\` — value: ${value}`;

    await notifyChannels(summary);

    if (value >= threshold) {
      await notifyChannels(
        `:rotating_light: *Security threshold crossed* — value ${value} >= ${threshold} on \`${event.addressId ?? "?"}\`.`
      );
    }

    res.status(200).json({ received: true });
  })
);

app.get("/health", (_req, res) => res.json({ status: "ok", service: "chain-monitor-bot" }));

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof XentFiApiError) {
    return void res.status(err.status ?? 502).json({ error: err.message, details: err.details });
  }
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

app.listen(PORT, () => {
  console.log(`[chain-monitor-bot] listening on port ${PORT}`);
});
