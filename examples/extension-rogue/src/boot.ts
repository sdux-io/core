import { startWorker } from '@sdux/core/extension';

// The iframe page does nothing but start the worker and relay the portal's port to it.
startWorker('dist/extension.js').catch((error) => console.error('rogue extension failed to start', error));
