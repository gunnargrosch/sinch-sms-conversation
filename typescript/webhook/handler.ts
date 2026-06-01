import { createHmac, timingSafeEqual } from "crypto";
import { SSMClient, GetParameterCommand } from "@aws-sdk/client-ssm";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";

const ssm = new SSMClient({});
const sqs = new SQSClient({});
const SINCH_WEBHOOK_SECRET_PARAM = process.env.SINCH_WEBHOOK_SECRET_PARAM!;
const QUEUE_URL = process.env.QUEUE_URL!;
const TIMESTAMP_TOLERANCE_SECONDS = 300; // 5 minutes

let webhookSecret: string | null = null;

async function getWebhookSecret(): Promise<string> {
  if (webhookSecret) return webhookSecret;
  const res = await ssm.send(
    new GetParameterCommand({ Name: SINCH_WEBHOOK_SECRET_PARAM, WithDecryption: true })
  );
  webhookSecret = res.Parameter!.Value!;
  return webhookSecret;
}

function validateTimestamp(timestamp: string): boolean {
  const ts = parseInt(timestamp, 10);
  if (isNaN(ts)) return false;
  return Math.abs(Math.floor(Date.now() / 1000) - ts) <= TIMESTAMP_TOLERANCE_SECONDS;
}

function validateSignature(
  body: string, signature: string, nonce: string, timestamp: string, secret: string
): boolean {
  const signedData = body + "." + nonce + "." + timestamp;
  const expected = createHmac("sha256", secret).update(signedData).digest("base64");
  return signature.length === expected.length &&
    timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

export const handler = async (event: { headers: Record<string, string>; body: string }) => {
  const body = event.body;
  const signature = event.headers["x-sinch-webhook-signature"];
  const nonce = event.headers["x-sinch-webhook-signature-nonce"];
  const timestamp = event.headers["x-sinch-webhook-signature-timestamp"];

  if (!signature || !nonce || !timestamp) {
    return { statusCode: 401, body: "Missing signature headers" };
  }

  if (!validateTimestamp(timestamp)) {
    console.error("Webhook timestamp outside acceptable window");
    return { statusCode: 401, body: "Request expired" };
  }

  const secret = await getWebhookSecret();

  if (!validateSignature(body, signature, nonce, timestamp, secret)) {
    console.error("Invalid webhook signature");
    return { statusCode: 401, body: "Invalid signature" };
  }

  const payload = JSON.parse(body);

  if (payload.message && payload.message.direction === "TO_APP") {
    const rawFrom = payload.message.channel_identity?.identity;
    const from = rawFrom && !rawFrom.startsWith('+') ? `+${rawFrom}` : rawFrom;
    const text = payload.message.contact_message?.text_message?.text;

    if (from && text) {
      await sqs.send(new SendMessageCommand({
        QueueUrl: QUEUE_URL,
        MessageBody: JSON.stringify({
          from,
          text,
          messageId: payload.message.id,
          conversationId: payload.message.conversation_id,
        }),
      }));
    }
  }

  return { statusCode: 200, body: "OK" };
};
