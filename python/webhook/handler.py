import json
import hashlib
import hmac
import base64
import logging
import os
import time
import boto3

logger = logging.getLogger()
logger.setLevel(logging.INFO)

ssm = boto3.client("ssm")
sqs = boto3.client("sqs")

SINCH_WEBHOOK_SECRET_PARAM = os.environ["SINCH_WEBHOOK_SECRET_PARAM"]
QUEUE_URL = os.environ["QUEUE_URL"]
TIMESTAMP_TOLERANCE_SECONDS = 300  # 5 minutes

_webhook_secret = None


def get_webhook_secret():
    global _webhook_secret
    if _webhook_secret:
        return _webhook_secret
    _webhook_secret = ssm.get_parameter(
        Name=SINCH_WEBHOOK_SECRET_PARAM, WithDecryption=True
    )["Parameter"]["Value"]
    return _webhook_secret


def validate_timestamp(timestamp):
    try:
        ts = int(timestamp)
    except (ValueError, TypeError):
        return False
    return abs(time.time() - ts) <= TIMESTAMP_TOLERANCE_SECONDS


def validate_signature(body, signature, nonce, timestamp, secret):
    signed_data = body + "." + nonce + "." + timestamp
    expected = base64.b64encode(
        hmac.new(secret.encode(), signed_data.encode(), hashlib.sha256).digest()
    ).decode()
    return hmac.compare_digest(signature, expected)


def handler(event, context):
    body = event.get("body", "")
    headers = event.get("headers", {})

    signature = headers.get("x-sinch-webhook-signature")
    nonce = headers.get("x-sinch-webhook-signature-nonce")
    timestamp = headers.get("x-sinch-webhook-signature-timestamp")

    if not signature or not nonce or not timestamp:
        return {"statusCode": 401, "body": "Missing signature headers"}

    if not validate_timestamp(timestamp):
        logger.error("Webhook timestamp outside acceptable window")
        return {"statusCode": 401, "body": "Request expired"}

    secret = get_webhook_secret()

    if not validate_signature(body, signature, nonce, timestamp, secret):
        logger.error("Invalid webhook signature")
        return {"statusCode": 401, "body": "Invalid signature"}

    payload = json.loads(body)

    if payload.get("message", {}).get("direction") == "TO_APP":
        msg = payload["message"]
        raw_from = msg.get("channel_identity", {}).get("identity")
        from_number = f"+{raw_from}" if raw_from and not raw_from.startswith("+") else raw_from
        text = msg.get("contact_message", {}).get("text_message", {}).get("text")

        if from_number and text:
            sqs.send_message(
                QueueUrl=QUEUE_URL,
                MessageBody=json.dumps({
                    "from": from_number,
                    "text": text,
                    "messageId": msg["id"],
                    "conversationId": msg.get("conversation_id"),
                }),
            )

    return {"statusCode": 200, "body": "OK"}
