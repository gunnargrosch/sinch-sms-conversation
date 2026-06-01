# sinch-sms-conversation

Two-way SMS conversations from AWS Lambda using the [Sinch Conversation API](https://developers.sinch.com/docs/conversation/). Supports both flows: your application sends first, or the customer initiates.

```mermaid
flowchart LR
    Customer([Customer])
    Company([Company])
    Sinch[[Sinch]]
    WH[WebhookFunction]
    IQ[(InboundQueue)]
    PR[ProcessorFunction]
    OQ[(OutboundQueue)]
    SN[SenderFunction]

    Customer -->|SMS| Sinch
    Sinch -->|POST| WH
    WH --> IQ
    IQ --> PR
    PR --> OQ
    Company --> OQ
    OQ --> SN
    SN -->|API call| Sinch
    Sinch -->|SMS| Customer
```

**WebhookFunction**: validates the HMAC signature and timestamp, enqueues the inbound message (including `conversationId`) to InboundMessageQueue, returns 200.

**ProcessorFunction**: reads from InboundMessageQueue, calls `handleInboundMessage` with the sender, text, and `conversationId`, and enqueues the reply to OutboundMessageQueue. Plug in your application logic here.

**SenderFunction**: triggered by OutboundMessageQueue. Sends the outbound SMS via Sinch. Calls `storeConversation` with the `messageId` and recipient number so you can correlate context when they reply.

## Implementations

| Directory | Language |
|---|---|
| `typescript/` | TypeScript (Node.js 22) |
| `python/` | Python 3.13 |

Each directory is self-contained with its own `template.yaml`. Pick one and deploy from that directory.

## Prerequisites

- [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html)
- Node.js 22+ (for TypeScript) or Python 3.13+ (for Python)
- A Sinch account with [Conversation API access](https://developers.sinch.com/docs/conversation/get-started/) and an SMS channel configured
- AWS credentials configured locally (`aws configure` or equivalent)

## Setup

### 1. Store credentials in SSM

```bash
aws ssm put-parameter --name /sinch/access-key --value "YOUR_ACCESS_KEY" --type SecureString
aws ssm put-parameter --name /sinch/access-key-secret --value "YOUR_ACCESS_KEY_SECRET" --type SecureString
aws ssm put-parameter \
  --name /sinch/conversation-webhook-secret \
  --value "your-webhook-secret-here" \
  --type SecureString
```

Find your access key and secret in the [Sinch dashboard](https://dashboard.sinch.com/settings/access-keys). The webhook secret is a value you choose; you'll use the same string when registering the webhook in step 3.

### 2. Deploy

```bash
cd typescript   # or: cd python
sam build
sam deploy --guided
```

`sam deploy --guided` will prompt for `SinchRegion`, `SinchProjectId`, `SinchAppId`, and `SinchSmsSender`. The deploy outputs `WebhookUrl` and `OutboundQueueUrl`.

### 3. Register the webhook

Get an OAuth 2.0 token:

```bash
curl https://auth.sinch.com/oauth2/token \
  -d grant_type=client_credentials \
  -u YOUR_ACCESS_KEY:YOUR_ACCESS_KEY_SECRET
```

Register the webhook using the `WebhookUrl` from the deploy outputs:

```bash
curl -X POST \
  "https://us.conversation.api.sinch.com/v1/projects/YOUR_PROJECT_ID/webhooks" \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "app_id": "YOUR_APP_ID",
    "target": "YOUR_WEBHOOK_URL",
    "target_type": "HTTP",
    "secret": "your-webhook-secret-here",
    "triggers": ["MESSAGE_INBOUND"]
  }'
```

The `secret` must match what you stored in SSM. Replace `us` with `eu` if your app is in the EU region.

### 4. Test

**Option A: Your application sends first**

Put a message on the outbound queue using the URL from the deploy outputs:

```bash
aws sqs send-message \
  --queue-url YOUR_OUTBOUND_QUEUE_URL \
  --message-body '{"to": "+15559876543", "message": "Your appointment is tomorrow at 2pm. Reply to confirm or reschedule."}'
```

`SenderFunction` picks it up, sends the SMS, and logs the `messageId` and recipient in `storeConversation`. When the customer replies, `handleInboundMessage` in the processor calls `getConversation` with their phone number to retrieve context about what was originally sent.

**Option B: Customer sends first**

Text your Sinch number. Tail the logs to see it flow through:

```bash
sam logs --stack-name sinch-sms-conversation --tail
```

## Customizing

Add your application logic to `handleInboundMessage` in the processor:

```typescript
async function handleInboundMessage(from: string, text: string, conversationId: string): Promise<string> {
  const context = await getConversation(from);
  // context contains what your application originally sent, if you stored it in storeConversation.
  // For customer-initiated messages, context will be null. Treat them as fresh inquiries.
  return `Thanks for your message! You said: "${text}"`;
}
```

## Why two queues?

The webhook must return 200 quickly or Sinch retries. With InboundMessageQueue in between, the webhook always succeeds immediately and the processor gets its own 60-second window. With OutboundMessageQueue in between, any code that needs to send a message (your processor, your application backend, a human agent's interface) puts `{ to, message }` on the queue. SenderFunction handles the Sinch API call in one place. If either function fails, SQS retries automatically. After three failures, the message lands in a dead-letter queue instead of looping forever.

## Resources

- [Sinch Conversation API callbacks](https://developers.sinch.com/docs/conversation/callbacks)
- [Webhooks API reference](https://developers.sinch.com/docs/conversation/api-reference/conversation/webhooks)
- [Sending SMS from AWS Lambda](https://dev.to/gunnargrosch/sending-sms-from-aws-lambda-1fk1)
- [SMS Delivery Receipts on AWS Lambda](https://dev.to/gunnargrosch/sms-delivery-receipts-on-aws-lambda-2e8m)
