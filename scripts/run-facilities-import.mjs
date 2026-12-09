import { main } from './import-facilities.mjs';
import { main as prefetchReferences } from './prefetch-facility-references.mjs';
import { main as diagnosePlaces } from './diagnose-facility-places.mjs';

function safeErrorMessage(error) {
  let message = error instanceof Error ? error.message : String(error);
  for (const name of ['DGIS_API_KEY', 'ACCESS_PIN', 'VITE_DGIS_MAPGL_KEY']) {
    const secret = process.env[name];
    if (secret) message = message.replaceAll(secret, '[redacted]');
  }
  return message;
}

const originalConsoleError = console.error;

function annotationText(message) {
  return message
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A');
}

function writeError(message) {
  if (process.env.GITHUB_ACTIONS) {
    originalConsoleError(`::error::${annotationText(message)}`);
  } else {
    originalConsoleError(message);
  }
}

if (process.env.GITHUB_ACTIONS) {
  console.error = (...args) => {
    const message = args.map((value) => (
      value instanceof Error ? value.stack ?? value.message : String(value)
    )).join(' ');
    writeError(safeErrorMessage(message));
  };
}

try {
  const referencesOnly = process.env.GITHUB_ACTIONS === 'true'
    && process.env.GITHUB_REF_NAME === 'automation/2gis-references-prefetch';
  const placesDiagnostic = process.env.GITHUB_ACTIONS === 'true'
    && process.env.GITHUB_REF_NAME === 'automation/2gis-import-48294381322'
    && process.env.MAX_REQUESTS === '1';
  await (placesDiagnostic ? diagnosePlaces() : referencesOnly ? prefetchReferences() : main());
} catch (error) {
  const message = safeErrorMessage(error);
  writeError(message);
  originalConsoleError(`Импорт 2GIS не выполнен: ${message}`);
  process.exitCode = 1;
}
