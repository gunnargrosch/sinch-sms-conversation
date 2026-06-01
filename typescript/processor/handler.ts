import { SQSEvent } from "aws-lambda";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({});
const OUTBOUND_QUEUE_URL = process.env.OUTBOUND_QUEUE_URL!;

async function getConversation(from: string): Promise<Record<string, string> | null> {
  // Add your retrieval logic here, e.g. read from DynamoDB by 'from' (phone number)
  // to find what your application last sent to this customer.
  console.log("getConversation", { from });
  return null;
}

// Add your application logic here. The function signature and SQS wiring are done.
async function handleInboundMessage(from: string, text: string, conversationId: string): Promise<string> {
  const context = await getConversation(from);
  // context contains what your application originally sent, if you stored it in storeConversation.
  // For customer-initiated messages, context will be null. Treat them as fresh inquiries.
  return `Thanks for your message! You said: "${text}"`;
}

export const handler = async (event: SQSEvent) => {
  for (const record of event.Records) {
    const { from, text, conversationId } = JSON.parse(record.body);
    try {
      const reply = await handleInboundMessage(from, text, conversationId);
      await sqs.send(new SendMessageCommand({
        QueueUrl: OUTBOUND_QUEUE_URL,
        MessageBody: JSON.stringify({ to: from, message: reply }),
      }));
    } catch (err) {
      console.error(`Failed to process message from ${from}:`, err);
      throw err; // Let SQS retry
    }
  }
};
