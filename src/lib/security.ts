import crypto from "node:crypto";
import { cookies } from "next/headers";

export const PANEL_SESSION_COOKIE = "bp_session";

export interface PanelSessionPayload {
  role: "ADMIN" | "RESELLER";
  username: string;
  exp: number;
}

// Ephemeral fallback only when SESSION_SECRET is not configured in env.
// Never a predictable hardcoded string.
declare global {
  var bpEphemeralSessionSecret: string | undefined;
}

function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  if (!global.bpEphemeralSessionSecret) {
    if (process.env.NODE_ENV === "production") {
      console.warn(
        "⚠️ SESSION_SECRET is not set in production. Sessions will invalidate across cold starts."
      );
    }
    global.bpEphemeralSessionSecret = crypto.randomBytes(32).toString("hex");
  }
  return global.bpEphemeralSessionSecret;
}

/**
 * Constant-time string comparison to mitigate timing attacks.
 */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // Perform dummy comparison to keep timing uniform
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Signs a JSON payload using HMAC-SHA256 with an expiration timestamp.
 */
export function signToken<T extends { exp: number }>(payload: Omit<T, "exp">, ttlSeconds: number): string {
  const fullPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encodedPayload = Buffer.from(JSON.stringify(fullPayload), "utf8").toString("base64url");
  const signature = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");
  return `${encodedPayload}.${signature}`;
}

/**
 * Verifies an HMAC-SHA256 signed token and ensures it has not expired.
 */
export function verifyToken<T extends { exp: number }>(token: string | undefined | null): T | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [encodedPayload, providedSignature] = parts;
  if (!encodedPayload || !providedSignature) return null;

  const expectedSignature = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");

  if (!safeEqual(providedSignature, expectedSignature)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as T;
    if (!parsed || typeof parsed.exp !== "number") return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Reads and verifies the current panel (Admin / Reseller) session from HttpOnly cookie.
 */
export async function getPanelSession(): Promise<PanelSessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(PANEL_SESSION_COOKIE)?.value;
  const payload = verifyToken<PanelSessionPayload>(token);
  if (!payload) return null;
  if (payload.role !== "ADMIN" && payload.role !== "RESELLER") return null;
  if (!payload.username) return null;
  return payload;
}

/**
 * Standard cookie attributes for HttpOnly session cookies.
 */
export function getSessionCookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

/**
 * Hashes a password with a per-user random salt using Node crypto.scryptSync.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

/**
 * Verifies a password against a stored scrypt hash (or legacy plaintext for seamless migration).
 */
export function verifyPassword(
  plainPassword: string,
  storedPassword: string | undefined | null
): { valid: boolean; needsRehash: boolean } {
  if (!storedPassword || !plainPassword) {
    return { valid: false, needsRehash: false };
  }

  if (storedPassword.startsWith("scrypt$")) {
    const parts = storedPassword.split("$");
    if (parts.length !== 3) return { valid: false, needsRehash: false };
    const [, salt, hashHex] = parts;
    if (!salt || !hashHex) return { valid: false, needsRehash: false };
    const derived = crypto.scryptSync(plainPassword, salt, 64);
    const storedBuf = Buffer.from(hashHex, "hex");
    if (derived.length !== storedBuf.length) {
      return { valid: false, needsRehash: false };
    }
    return { valid: crypto.timingSafeEqual(derived, storedBuf), needsRehash: false };
  }

  // Legacy plaintext compatibility: match safely and signal caller to upgrade to scrypt hash
  const valid = safeEqual(plainPassword, storedPassword);
  return { valid, needsRehash: valid };
}

export function isPasswordHashed(storedPassword: string | undefined | null): boolean {
  return Boolean(storedPassword && storedPassword.startsWith("scrypt$"));
}

/**
 * Loads configured Admin credentials strictly from environment variables.
 * Supports:
 *  - ADMIN_ACCOUNTS='[{"email":"...","password":"..."}]'
 *  - ADMIN_EMAIL & ADMIN_PASSWORD (and optional ADMIN_EMAIL_2 & ADMIN_PASSWORD_2)
 */
export function verifyAdminCredentials(identifier: string, password: string): boolean {
  const cleanId = identifier.trim().toLowerCase();
  if (!cleanId || !password) return false;

  const accounts: Array<{ email: string; password: string }> = [];

  if (process.env.ADMIN_ACCOUNTS) {
    try {
      const parsed = JSON.parse(process.env.ADMIN_ACCOUNTS);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item.email === "string" && typeof item.password === "string") {
            accounts.push({ email: item.email.trim().toLowerCase(), password: item.password });
          }
        }
      }
    } catch {
      console.error("Invalid ADMIN_ACCOUNTS JSON format in environment.");
    }
  }

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    accounts.push({
      email: process.env.ADMIN_EMAIL.trim().toLowerCase(),
      password: process.env.ADMIN_PASSWORD,
    });
  }

  if (process.env.ADMIN_EMAIL_2 && process.env.ADMIN_PASSWORD_2) {
    accounts.push({
      email: process.env.ADMIN_EMAIL_2.trim().toLowerCase(),
      password: process.env.ADMIN_PASSWORD_2,
    });
  }

  if (accounts.length === 0) {
    return false;
  }

  let matched = false;
  for (const acc of accounts) {
    if (safeEqual(cleanId, acc.email) && safeEqual(password, acc.password)) {
      matched = true;
    }
  }
  return matched;
}

/**
 * Checks whether at least one admin account is configured in env.
 */
export function hasConfiguredAdminCredentials(): boolean {
  return Boolean(
    process.env.ADMIN_ACCOUNTS ||
      (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD)
  );
}

/**
 * Reads upstream UID API configuration strictly from server environment variables.
 */
export function getUpstreamConfig(): { baseUrl: string; apiKey: string } | null {
  const baseUrl = (
    process.env.UPSTREAM_API_BASE_URL || "https://auth.mani272api.xyz/api/v1/uid-api"
  )
    .trim()
    .replace(/\/+$/, "");
  const apiKey =
    process.env.UPSTREAM_API_KEY?.trim() || process.env.MANI_API_KEY?.trim() || "";
  if (!apiKey) {
    return null;
  }
  return { baseUrl, apiKey };
}

/**
 * Validates and sanitizes a Game UID string.
 */
export function sanitizeUid(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const clean = String(raw).trim();
  if (!/^[a-zA-Z0-9_-]{3,64}$/.test(clean)) return null;
  return clean;
}

/**
 * Extracts client IP address for rate limiting.
 */
export function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

// Simple sliding-window in-memory rate limiter (per serverless instance)
interface RateBucket {
  count: number;
  resetAt: number;
}

declare global {
  var bpRateLimits: Map<string, RateBucket> | undefined;
}

export function checkRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  if (!global.bpRateLimits) {
    global.bpRateLimits = new Map<string, RateBucket>();
  }
  const store = global.bpRateLimits;
  const now = Date.now();
  const current = store.get(bucketKey);

  if (!current || current.resetAt <= now) {
    store.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (current.count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }

  current.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}
