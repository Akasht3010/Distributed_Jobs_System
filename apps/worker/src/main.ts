import { startJobConsumer } from './consumers/job-consumer.js';

const stop = await startJobConsumer();
console.info(JSON.stringify({ level: 'info', message: 'Job worker is consuming jobs.v1' }));
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    void stop().finally(() => { process.exitCode = 0; });
  });
}
