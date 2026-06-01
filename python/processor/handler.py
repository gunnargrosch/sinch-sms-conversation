import json
import logging
import os
import boto3

logger = logging.getLogger()
logger.setLevel(logging.INFO)

sqs = boto3.client("sqs")

OUTBOUND_QUEUE_URL = os.environ["OUTBOUND_QUEUE_URL"]


def get_conversation(from_number):
    # Add your retrieval logic here, e.g. read from DynamoDB by 'from_number' (phone number)
    # to find what your application last sent to this customer.
    logger.info(json.dumps({"event": "get_conversation", "from_number": from_number}, ensure_ascii=False))
    return None


# Add your application logic here. The function signature and SQS wiring are done.
def handle_inbound_message(from_number, text, conversation_id):
    context = get_conversation(from_number)
    # context contains what your application originally sent, if you stored it in store_conversation.
    # For customer-initiated messages, context will be None. Treat them as fresh inquiries.
    return f'Thanks for your message! You said: "{text}"'


def handler(event, context):
    for record in event["Records"]:
        msg = json.loads(record["body"])
        try:
            reply = handle_inbound_message(msg["from"], msg["text"], msg.get("conversationId"))
            sqs.send_message(
                QueueUrl=OUTBOUND_QUEUE_URL,
                MessageBody=json.dumps({"to": msg["from"], "message": reply}),
            )
        except Exception as e:
            logger.error(f"Failed to process message from {msg['from']}: {e}")
            raise  # Let SQS retry
