import {env} from '~/env.server';

export const isProductionHost = (request: Request): boolean =>
  request.headers.get('host') === new URL(env.SITE_URL).host;

// No report-uri/report-to directive: a violation-reporting endpoint is
// adopter-owned infrastructure, intentionally out of scope for the template.
export const getContentSecurityPolicy = (nonce: string): string =>
  [
    `default-src 'self'`,
    `script-src 'self' 'report-sample' 'nonce-${nonce}'`,
    // 'unsafe-inline' is retained for React inline style= attributes and
    // framework-injected inline styles. Removing it is CSP hardening, out of scope here.
    `style-src 'self' 'unsafe-inline'`,
    `font-src 'self'`,
    `img-src 'self' data:`,
    `connect-src 'self'`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
    'upgrade-insecure-requests',
  ].join('; ');
