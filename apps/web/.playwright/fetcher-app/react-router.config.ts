import type {Config} from '@react-router/dev/config';

export default {
  // The spec names one per worker, so no build empties a folder being served.
  buildDirectory: `../output/fetcher-app/${process.env.FETCHER_APP_WORKER ?? '0'}`,
} satisfies Config;
