import crypto from 'node:crypto';

const secret = 'whsec_aiopen_r2_test';

const orderId = process.argv[2];
const amount = Number(process.argv[3]);

if (!orderId || !Number.isFinite(amount)) {
  console.error(
    'Usage: node src/scripts/test-webhook.js <ORDER_UUID> <AMOUNT_CENTS>',
  );
  process.exit(1);
}

const body = JSON.stringify({
  id: 'evt_test_001',
  type: 'payment.succeeded',
  data: {
    order_id: orderId,
    amount,
  },
});

// Current Unix timestamp in seconds.
const timestamp = Math.floor(Date.now() / 1000);

// Sign the exact raw JSON string.
const signature = crypto
  .createHmac('sha256', secret)
  .update(`${timestamp}.${body}`)
  .digest('hex');

async function main() {
  const response = await fetch(
    'http://localhost:3000/api/payments/webhook',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': `t=${timestamp},v1=${signature}`,
      },
      body,
    },
  );

  console.log('HTTP Status:', response.status);
  console.log('Response:', await response.json());
}

main().catch(console.error);
