import { main } from './import-facilities.mjs';
import { main as prefetchReferences } from './prefetch-facility-references.mjs';

function safeErrorMessage(error) {
  let message = error instanceof Error ? error.message : String(error);
  for (const name of ['DGIS_API_KEY', 'ACCESS_PIN', 'VITE_DGIS_MAPGL_KEY']) {
    const secret = process.env[name];
    if (secret) message = message.replaceAll(secret, '[redacted]');
  }
  return message;
}

try {
  const referencesOnly = process.env.GITHUB_ACTIONS === 'true'
    && process.env.GITHUB_REF_NAME === 'automation/2gis-references-prefetch';
  await (referencesOnly ? prefetchReferences() : main());
} catch (error) {
  const message = safeErrorMessage(error);
  if (process.env.GITHUB_ACTIONS) {
    const annotation = message
      .replaceAll('%', '%25')
      .replaceAll('\r', '%0D')
      .replaceAll('\n', '%0A');
    console.error(`::error::${annotation}`);
  }
  console.error(`Импорт 2GIS не выполнен: ${message}`);
  process.exitCode = 1;
}
