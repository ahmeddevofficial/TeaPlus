import { runProviderMethod } from './providerRuntime.mjs';

process.on('message', async (message) => {
  if (message?.type !== 'run') return;
  try {
    const result = await runProviderMethod(message.payload);
    const serialized = JSON.stringify(result ?? null);
    if (serialized.length > 2 * 1024 * 1024) throw new Error('Provider result is too large.');
    process.send({ type: 'result', success: true, result: JSON.parse(serialized) }, () => process.exit(0));
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    process.send({ type: 'result', success: false, error: text.slice(0, 2_000) }, () => process.exit(1));
  }
});
