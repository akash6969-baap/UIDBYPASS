import crypto from "node:crypto";
import { dbConnect } from "@/lib/mongodb";
import ApiKey, { IApiKey } from "@/models/ApiKey";
import { safeEqual } from "@/lib/security";

export interface ClientApiKeyRecord {
  id: string;
  clientName: string;
  key: string;
  credits: number;
  status: "ACTIVE" | "REVOKED";
  createdAt: string;
}

/**
 * Reads all registered client API keys from MongoDB Cluster.
 */
export async function getClientApiKeysAsync(): Promise<ClientApiKeyRecord[]> {
  const db = await dbConnect();
  if (!db) return [];

  try {
    const docs = await ApiKey.find({}).lean();
    return docs.map((doc) => {
      const k = doc as unknown as IApiKey;
      return {
        id: k.id || String(k._id),
        clientName: k.clientName,
        key: k.key,
        credits: k.credits,
        status: k.status as "ACTIVE" | "REVOKED",
        createdAt: k.createdAt || new Date().toLocaleDateString(),
      };
    });
  } catch (err) {
    console.error("Error fetching keys from MongoDB:", err);
    return [];
  }
}

/**
 * Saves/updates client API keys directly to MongoDB Cluster.
 */
export async function saveClientApiKeysAsync(keys: ClientApiKeyRecord[]): Promise<void> {
  const db = await dbConnect();
  if (!db) return;

  try {
    const activeKeys = keys.map((k) => (k.key ? k.key.trim() : "")).filter(Boolean);
    const activeIds = keys.map((k) => (k.id ? String(k.id).trim() : "")).filter(Boolean);

    await ApiKey.deleteMany({
      $and: [{ key: { $nin: activeKeys } }, { id: { $nin: activeIds } }],
    });

    for (const k of keys) {
      if (!k.key) continue;
      await ApiKey.findOneAndUpdate(
        { key: k.key.trim() },
        {
          $set: {
            id: k.id,
            clientName: String(k.clientName || "Client").trim(),
            key: k.key.trim(),
            credits: Math.max(0, Number(k.credits) || 0),
            status: k.status === "REVOKED" ? "REVOKED" : "ACTIVE",
            createdAt: k.createdAt || new Date().toLocaleDateString(),
          },
        },
        { upsert: true, new: true }
      );
    }
  } catch (err) {
    console.error("Error syncing keys to MongoDB:", err);
  }
}

/**
 * Permanently deletes a single client API key from MongoDB Cluster.
 */
export async function deleteClientApiKeyAsync(keyOrId: string): Promise<boolean> {
  const db = await dbConnect();
  if (!db) return false;

  try {
    const clean = keyOrId.trim();
    const result = await ApiKey.deleteMany({
      $or: [{ key: clean }, { id: clean }],
    });
    return result.deletedCount > 0;
  } catch (err) {
    console.error("Error deleting API key from MongoDB:", err);
    return false;
  }
}

/**
 * Generates a cryptographically random production API key.
 */
export function generateStandardApiKey(clientName: string): string {
  const cleanName =
    clientName
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "_")
      .slice(0, 12) || "CLIENT";
  const randomHex = crypto.randomBytes(12).toString("hex").toUpperCase();
  return `KEY-${cleanName}-${randomHex}`;
}

export interface ApiKeyAuthResult {
  success: boolean;
  statusCode?: number;
  error?: string;
  isMaster?: boolean;
  remainingCredits?: number;
  clientName?: string;
  deductedAmount?: number;
}

/**
 * Extracts API key from X-AUTH-KEY, x-api-key, or Bearer Authorization header.
 */
export function extractApiKeyHeader(req: Request): string | null {
  const raw =
    req.headers.get("X-AUTH-KEY") ||
    req.headers.get("x-api-key") ||
    req.headers.get("authorization");
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith("bearer ")) {
    return trimmed.slice(7).trim() || null;
  }
  return trimmed || null;
}

/**
 * Validates incoming X-AUTH-KEY strictly against GATEWAY_MASTER_KEY or MongoDB ApiKey
 * with atomic credit deduction (no prefix bypasses or hardcoded master keys).
 */
export async function authenticateApiKey(
  authKey: string | null,
  deductAmount: number = 0
): Promise<ApiKeyAuthResult> {
  if (!authKey) {
    return { success: false, statusCode: 401, error: "Missing X-AUTH-KEY header" };
  }

  const cleanKey = authKey.trim();

  // Check strictly configured Gateway Master Key (if configured in env)
  const masterKey = process.env.GATEWAY_MASTER_KEY?.trim();
  if (masterKey && safeEqual(cleanKey, masterKey)) {
    return {
      success: true,
      isMaster: true,
      remainingCredits: 999999,
      clientName: "Master Gateway",
      deductedAmount: 0,
    };
  }

  const db = await dbConnect();
  if (!db) {
    return {
      success: false,
      statusCode: 503,
      error: "Database connection offline. Please try again later.",
    };
  }

  try {
    if (deductAmount > 0) {
      // Atomic check-and-deduct prevents race conditions
      const updated = await ApiKey.findOneAndUpdate(
        {
          key: cleanKey,
          status: "ACTIVE",
          credits: { $gte: deductAmount },
        },
        { $inc: { credits: -deductAmount } },
        { new: true }
      );

      if (updated) {
        return {
          success: true,
          isMaster: false,
          remainingCredits: updated.credits,
          clientName: updated.clientName,
          deductedAmount: deductAmount,
        };
      }

      // Determine exact failure reason
      const existing = await ApiKey.findOne({ key: cleanKey }).lean();
      if (!existing) {
        return { success: false, statusCode: 403, error: "Invalid API Key. Authorization denied." };
      }
      if (existing.status !== "ACTIVE") {
        return { success: false, statusCode: 403, error: "API Key is REVOKED or disabled." };
      }
      return {
        success: false,
        statusCode: 403,
        error: `Insufficient API Credits. Current Balance: ${existing.credits} CR, Required: ${deductAmount} CR.`,
      };
    }

    // Read-only verification (for /list or /remove)
    const keyDoc = await ApiKey.findOne({ key: cleanKey }).lean();
    if (!keyDoc) {
      return { success: false, statusCode: 403, error: "Invalid API Key. Authorization denied." };
    }
    if (keyDoc.status !== "ACTIVE") {
      return { success: false, statusCode: 403, error: "API Key is REVOKED or disabled." };
    }

    return {
      success: true,
      isMaster: false,
      remainingCredits: keyDoc.credits,
      clientName: keyDoc.clientName,
      deductedAmount: 0,
    };
  } catch (mongoErr) {
    console.error("MongoDB verification error:", mongoErr);
    return { success: false, statusCode: 500, error: "Internal Database Verification Error." };
  }
}

/**
 * Refunds previously deducted credits if an upstream operation fails.
 */
export async function refundApiKeyCredit(authKey: string, amount: number): Promise<void> {
  if (!authKey || amount <= 0) return;
  const db = await dbConnect();
  if (!db) return;

  try {
    await ApiKey.updateOne({ key: authKey.trim() }, { $inc: { credits: amount } });
  } catch (err) {
    console.error("Failed to refund API key credit:", err);
  }
}

/**
 * Backward-compatible alias for validateAndDeductCredit.
 */
export async function validateAndDeductCredit(
  authKey: string,
  deductAmount: number = 1
): Promise<{ success: boolean; error?: string; remainingCredits?: number; clientName?: string }> {
  const res = await authenticateApiKey(authKey, deductAmount);
  return {
    success: res.success,
    error: res.error,
    remainingCredits: res.remainingCredits,
    clientName: res.clientName,
  };
}
