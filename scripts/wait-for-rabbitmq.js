import amqp from 'amqplib';

const url = process.env.RABBITMQ_URL || 'amqp://localhost:5672';
const readPositiveInteger = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const timeoutMs = readPositiveInteger(
  process.env.RABBITMQ_WAIT_TIMEOUT_MS,
  60000,
);
const intervalMs = readPositiveInteger(
  process.env.RABBITMQ_WAIT_INTERVAL_MS,
  1000,
);
const deadline = Date.now() + timeoutMs;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForRabbitMQ() {
  let lastError;

  let remaining = deadline - Date.now();
  while (remaining > 0) {
    try {
      const connection = await amqp.connect(url, { timeout: remaining });
      await connection.close();
      console.log(`[rabbitmq] Ready at ${url}`);
      return;
    } catch (err) {
      lastError = err;
      console.log(`[rabbitmq] Waiting for ${url}...`);
      await sleep(Math.max(0, Math.min(intervalMs, deadline - Date.now())));
    }
    remaining = deadline - Date.now();
  }

  console.error(
    `[rabbitmq] Timed out waiting for ${url} after ${timeoutMs}ms.`,
  );
  if (lastError) {
    console.error(lastError);
  }
  process.exit(1);
}

void waitForRabbitMQ();
