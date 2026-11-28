import type { RequestHandler } from 'express';
import { PublicError } from './errors.ts';

const LOOPBACK_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Hostname part of a Host header ("[::1]:3001" → "[::1]"), lowercased. */
export function hostnameOf(host: string | undefined): string | null {
  if (!host) return null;
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end > 0 ? h.slice(0, end + 1) : null;
  }
  return h.split(':')[0] || null;
}

/**
 * Reject requests whose Host is not a loopback name. Binding to 127.0.0.1 is
 * not enough on its own: DNS rebinding lets a web page reach a local server
 * under an attacker-controlled hostname and read personal records.
 */
export function hostGuard(extraHostnames: readonly string[] = []): RequestHandler {
  const allowed = new Set([...LOOPBACK_HOSTNAMES, ...extraHostnames.map((h) => h.toLowerCase())]);
  return (req, _res, next) => {
    const hostname = hostnameOf(req.get('host'));
    if (!hostname || !allowed.has(hostname)) return next(new PublicError(403, 'host_not_allowed', 'Host not allowed'));
    next();
  };
}

/**
 * Protect state-changing requests from other websites (CSRF):
 * - the body must be declared application/json, which a plain HTML form cannot send;
 * - an Origin header, when present, must be an allowed origin;
 * - Sec-Fetch-Site: cross-site is refused.
 * Requests without Origin (curl, scripts on this machine) are allowed.
 */
export function mutationGuard(allowedOrigins: ReadonlySet<string>): RequestHandler {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    if (req.get('sec-fetch-site') === 'cross-site') return next(new PublicError(403, 'cross_site_request', 'Cross-site requests are not allowed'));
    const origin = req.get('origin');
    if (origin !== undefined && !allowedOrigins.has(origin)) return next(new PublicError(403, 'origin_not_allowed', 'Origin not allowed'));
    if (!req.is('application/json')) return next(new PublicError(415, 'json_required', 'Content-Type must be application/json'));
    next();
  };
}
