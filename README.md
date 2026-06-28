# XentFi Blockchain Network Event Monitor & Slack/Discord Bot

A DevOps notifier bot: toggles on-chain monitoring for operational wallets,
registers a XentFi webhook subscription, and forwards formatted alerts to
Slack and/or Discord — including a "security threshold crossed" escalation
for large deposits.

## XentFi endpoints used

- `POST /v1/addresses/{addressId}/monitoring/{blockchainId}/enable`
- `POST /v1/addresses/{addressId}/monitoring/{blockchainId}/disable`
- `POST /v1/webhooks`
- `GET /v1/webhooks`
- `GET /v1/webhook-events`

## Setup

```bash
npm install
cp .env.example .env   # set SLACK_WEBHOOK_URL and/or DISCORD_WEBHOOK_URL
npm run dev
```

Then point your XentFi webhook configuration (or the `callbackUrl` you pass
to `/v1/monitors`) at:

```
POST https://<your-deployed-host>/v1/webhooks/inbound
```

## API

### Enable monitoring + webhook for an address/chain
```
POST /v1/monitors
{
  "addressId": "addr_123",
  "blockchainId": "base-mainnet-id",
  "network": "mainnet",
  "callbackUrl": "https://your-host/v1/webhooks/inbound",
  "name": "ops-wallet-monitor"
}
```

### Disable monitoring
```
DELETE /v1/monitors/:addressId/:blockchainId
```

### List active monitors
```
GET /v1/monitors
```

### Inbound webhook receiver (called by XentFi, not by you)
```
POST /v1/webhooks/inbound
```
Verifies the `x-xentfi-signature` HMAC header when
`XENTFI_WEBHOOK_SIGNING_SECRET` is set, then relays an alert to your
configured Slack/Discord channels. Deposits at or above `ALERT_THRESHOLD_USD`
trigger an additional "security threshold crossed" alert.

## Notes

- At least one of `SLACK_WEBHOOK_URL` / `DISCORD_WEBHOOK_URL` must be set or
  alerts are only logged to stdout.
- Local monitor registry persists to `data/chain-monitors.json`.
