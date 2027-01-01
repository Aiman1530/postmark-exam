import { randomBytes } from "node:crypto";
import { hostname } from "node:os";

export const INSTANCE_ID = process.env.INSTANCE_ID || hostname();

const SECRET_KEYS = new Set([
  "password",
  "passphrase",
  "token",
  "accesstoken",
  "refreshtoken",
  "refresh_token",
  "access_token",
  "authorization",
  "secret",
  "jwt",
  "jwt_secret",
  "cookie",
]);

export function redactSecrets(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
  }
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSecrets(v);
      }
    }
    return out;
  }
  return value;
}

export function getJwtSecret(): string {
  const env = process.env.JWT_SECRET;
  if (process.env.DATABASE_URL && (!env || env.length < 32)) {
    throw new Error("Set a shared JWT_SECRET of at least 32 characters");
  }
  return env || FALLBACK_SECRET;
}

const FALLBACK_SECRET = randomBytes(48).toString("hex");

export const AUTH_ISSUER = "postmark";
export const AUTH_AUDIENCE = "console";
export const ACCESS_TOKEN_TTL_SEC = Number(process.env.ACCESS_TOKEN_TTL_SEC || 900); // 15m
export const REFRESH_TOKEN_TTL_SEC = Number(
  process.env.REFRESH_TOKEN_TTL_SEC || 86400 * 7,
); // 7d

export const CACHE_TTL_HEAD_SEC = 20;
export const CACHE_TTL_VERSION_SEC = 120;
export const CACHE_KEY_PREFIX = "postmark:v2";
export const STREAM_DISPATCH = "postmark:dispatch";
export const STREAM_DLQ = "postmark:dispatch:dlq";
export const PRESS_GROUP = "press";
export const MAX_DELIVERY_RETRIES = 5;
export const CLAIM_IDLE_MS = 10_000;
export const JOB_LEASE_MS = 15_000;

export function parseTraceparent(header?: string): string {
  if (header && /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(header)) {
    return header.split("-")[1];
  }
  return randomBytes(16).toString("hex");
}

export function buildTraceparent(traceId: string): string {
  const spanId = randomBytes(8).toString("hex");
  return `00-${traceId}-${spanId}-01`;
}
