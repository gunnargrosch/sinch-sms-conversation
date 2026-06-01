import { SQSEvent } from "aws-lambda";
import { SSMClient, GetParameterCommand } from "@aws-sdk/client-ssm";

const ssm = new SSMClient({});
const SINCH_REGION = process.env.SINCH_REGION || "us";
const SINCH_PROJECT_ID = process.env.SINCH_PROJECT_ID!;
const SINCH_APP_ID = process.env.SINCH_APP_ID!;
const SINCH_SMS_SENDER = process.env.SINCH_SMS_SENDER!;
const SINCH_ACCESS_KEY_PARAM = process.env.SINCH_ACCESS_KEY_PARAM!;
const SINCH_ACCESS_KEY_SECRET_PARAM = process.env.SINCH_ACCESS_KEY_SECRET_PARAM!;

// Cached at module level. Reused across warm invocations.
let credentials: { accessKey: string; accessKeySecret: string } | null = null;
let cachedToken: { value: string; expiresAt: number } | null = null;

async function getCredentials() {
  if (credentials) return credentials;
  const [keyRes, secretRes] = await Promise.all([
    ssm.send(new GetParameterCommand({ Name: SINCH_ACCESS_KEY_PARAM, WithDecryption: true })),
    ssm.send(new GetParameterCommand({ Name: SINCH_ACCESS_KEY_SECRET_PARAM, WithDecryption: true })),
  ]);
  credentials = {
    accessKey: keyRes.Parameter!.Value!,
    accessKeySecret: secretRes.Parameter!.Value!,
  };
  return credentials;
}

async function getAccessToken(): Promise<string> {
  const now = Date.now();
  if (cachedToken && now < cachedToken.expiresAt) return cachedToken.value;
  const { accessKey, accessKeySecret } = await getCredentials();
  const encoded = Buffer.from(`${accessKey}:${accessKeySecret}`).toString("base64");
  const response = await fetch("https://auth.sinch.com/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${encoded}` },
    body: "grant_type=client_credentials",
  });
  if (!response.ok) throw new Error(`Token request failed: ${await response.text()}`);
  const data = await response.json() as { access_token: string; expires_in: number };
  cachedToken = { value: data.access_token, expiresAt: now + (data.expires_in - 60) * 1000 };
  return cachedToken.value;
}

const E164_REGEX = /^\+[1-9]\d{1,14}$/;

async function storeConversation(messageId: string, to: string, message: string): Promise<void> {
  // Add your storage logic here, e.g. write to DynamoDB keyed by 'to' (phone number)
  // so you can look up what was sent when the customer replies.
  console.log("storeConversation", { messageId, to, message });
}

export const handler = async (event: SQSEvent): Promise<void> => {
  for (const record of event.Records) {
    const { to, message } = JSON.parse(record.body);

    if (!E164_REGEX.test(to)) {
      throw new Error(`Invalid phone number format. Expected E.164 (e.g. +15551234567), got: ${to}`);
    }

    const token = await getAccessToken();
    const response = await fetch(
      `https://${SINCH_REGION}.conversation.api.sinch.com/v1/projects/${SINCH_PROJECT_ID}/messages:send`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          app_id: SINCH_APP_ID,
          recipient: { identified_by: { channel_identities: [{ channel: "SMS", identity: to }] } },
          message: { text_message: { text: message } },
          channel_properties: { SMS_SENDER: SINCH_SMS_SENDER },
        }),
      }
    );

    if (!response.ok) throw new Error(`Sinch API error ${response.status}: ${await response.text()}`);

    const data = await response.json() as { message_id: string; accepted_time: string };
    await storeConversation(data.message_id, to, message);
  }
};
