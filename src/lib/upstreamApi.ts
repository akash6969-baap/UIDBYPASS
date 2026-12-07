import { dbConnect } from "@/lib/mongodb";
import { getUpstreamConfig } from "@/lib/security";
import WhitelistedUid from "@/models/WhitelistedUid";

export interface NormalizedUidItem {
  uid: string;
  days: number;
  name: string;
  createdBy: string;
  createdAt: string;
  expiresAt?: string;
}

function computeDaysFromExpiry(rawExpiry: unknown): number | null {
  if (!rawExpiry) return null;
  const ts =
    typeof rawExpiry === "number"
      ? rawExpiry > 1e12
        ? rawExpiry
        : rawExpiry * 1000
      : new Date(String(rawExpiry)).getTime();
  if (isNaN(ts)) return null;
  const diffMs = ts - Date.now();
  return Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
}

function normalizeUpstreamRecord(raw: Record<string, unknown>, fallbackUid?: string): NormalizedUidItem {
  const uid = String(
    raw.account_id || raw.uid || raw.identifier || raw.id || fallbackUid || "Unknown"
  ).trim();

  const rawDays =
    raw.for_days ?? raw.days ?? raw.days_left ?? raw.remaining_days ?? raw.duration;
  let days = typeof rawDays === "number" ? rawDays : parseInt(String(rawDays ?? ""), 10);
  if (isNaN(days) || days <= 0) {
    days = computeDaysFromExpiry(raw.expires_at || raw.expiresAt || raw.expiry) ?? 30;
  }

  const rawCreated = raw.added_at || raw.created_at || raw.createdAt;
  const createdAt = rawCreated
    ? new Date(String(rawCreated)).toLocaleDateString()
    : new Date().toLocaleDateString();

  const expiresAtRaw = raw.expiry_date || raw.expires_at || raw.expiresAt || raw.expiry;

  return {
    uid,
    days,
    name: String(raw.name || raw.comment || raw.note || `UID_${uid}`),
    createdBy: String(raw.creator || raw.createdBy || "System"),
    createdAt,
    expiresAt: expiresAtRaw ? String(expiresAtRaw) : undefined,
  };
}

function isSelfGateway(baseUrl: string): boolean {
  return /\/api\/v1\/uids\/?$/i.test(baseUrl);
}

/**
 * Calls upstream `POST /add` (supports both Mani uid-api and Fear/Bypass /api/v1/uids gateway).
 */
export async function upstreamAddUid(params: {
  uid: string;
  days: number;
  name?: string;
  createdBy?: string;
}): Promise<{ ok: boolean; status: number; error?: string; data?: unknown }> {
  const upstream = getUpstreamConfig();
  if (!upstream) {
    return { ok: false, status: 503, error: "Upstream API key is not configured on the server (.env)." };
  }

  const selfGateway = isSelfGateway(upstream.baseUrl);
  const response = await fetch(`${upstream.baseUrl}/add`, {
    method: "POST",
    headers: selfGateway
      ? { "Content-Type": "application/json", "X-AUTH-KEY": upstream.apiKey }
      : { "Content-Type": "application/json", "X-API-KEY": upstream.apiKey },
    body: JSON.stringify(
      selfGateway
        ? { uid: params.uid, days: params.days, name: params.name || "Client" }
        : { account_id: params.uid, for_days: params.days }
    ),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false || data.status === false) {
    return {
      ok: false,
      status: response.status >= 400 ? response.status : 400,
      error: data.error || data.message || "Upstream API failed to add UID.",
      data,
    };
  }

  // Persist local metadata (name, createdBy) in MongoDB if available
  const db = await dbConnect();
  if (db) {
    await WhitelistedUid.findOneAndUpdate(
      { uid: params.uid },
      {
        $set: {
          uid: params.uid,
          days: params.days,
          name: params.name || "Client",
          createdBy: params.createdBy || "SYSTEM",
          createdAt: new Date().toLocaleDateString(),
        },
      },
      { upsert: true }
    ).catch(() => {});
  }

  return { ok: true, status: 200, data };
}

/**
 * Calls upstream `POST /remove` with `{ account_id }` using `X-API-KEY`.
 */
export async function upstreamRemoveUid(uid: string): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  data?: unknown;
}> {
  const upstream = getUpstreamConfig();
  if (!upstream) {
    return { ok: false, status: 503, error: "Upstream API key is not configured on the server (.env)." };
  }

  const selfGateway = isSelfGateway(upstream.baseUrl);
  const response = await fetch(`${upstream.baseUrl}/remove`, {
    method: "POST",
    headers: selfGateway
      ? { "Content-Type": "application/json", "X-AUTH-KEY": upstream.apiKey }
      : { "Content-Type": "application/json", "X-API-KEY": upstream.apiKey },
    body: JSON.stringify(selfGateway ? { uid } : { account_id: uid }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false || data.status === false) {
    return {
      ok: false,
      status: response.status >= 400 ? response.status : 400,
      error: data.error || data.message || "Upstream API failed to remove UID.",
      data,
    };
  }

  const db = await dbConnect();
  if (db) {
    await WhitelistedUid.deleteMany({ uid }).catch(() => {});
  }

  return { ok: true, status: 200, data };
}

/**
 * Calls upstream `GET /info?account_id=<uid>` using `X-API-KEY`.
 */
export async function upstreamCheckUid(uid: string): Promise<{
  ok: boolean;
  status: number;
  found: boolean;
  item: NormalizedUidItem | null;
  error?: string;
}> {
  const upstream = getUpstreamConfig();
  if (!upstream) {
    return {
      ok: false,
      status: 503,
      found: false,
      item: null,
      error: "Verification service is not configured on the server.",
    };
  }

  const selfGateway = isSelfGateway(upstream.baseUrl);
  const checkUrl = selfGateway
    ? `${upstream.baseUrl}/list?uid=${encodeURIComponent(uid)}`
    : `${upstream.baseUrl}/info?account_id=${encodeURIComponent(uid)}`;

  const response = await fetch(checkUrl, {
    method: "GET",
    headers: selfGateway
      ? { "Content-Type": "application/json", "X-AUTH-KEY": upstream.apiKey }
      : { "Content-Type": "application/json", "X-API-KEY": upstream.apiKey },
    cache: "no-store",
  });

  const json = await response.json().catch(() => ({}));

  if (
    response.status === 404 ||
    json.success === false ||
    json.status === false ||
    (selfGateway && json.found === false)
  ) {
    return { ok: true, status: 200, found: false, item: null };
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      found: false,
      item: null,
      error: json.error || json.message || "Unable to verify UID with upstream API.",
    };
  }

  const payload =
    json.data && typeof json.data === "object" && !Array.isArray(json.data)
      ? (json.data as Record<string, unknown>)
      : (json as Record<string, unknown>);

  const normalized = normalizeUpstreamRecord(payload, uid);

  // Enrich with local MongoDB metadata if present
  const db = await dbConnect();
  if (db) {
    const meta = await WhitelistedUid.findOne({ uid }).lean().catch(() => null);
    if (meta) {
      normalized.name = meta.name || normalized.name;
      normalized.createdBy = meta.createdBy || normalized.createdBy;
      if (meta.createdAt) normalized.createdAt = meta.createdAt;
    }
  }

  return { ok: true, status: 200, found: true, item: normalized };
}

/**
 * Calls upstream `GET /list` using `X-API-KEY` and normalizes array or map payloads.
 */
export async function upstreamListUids(): Promise<{
  ok: boolean;
  status: number;
  data: NormalizedUidItem[];
  error?: string;
}> {
  const upstream = getUpstreamConfig();
  if (!upstream) {
    return {
      ok: false,
      status: 503,
      data: [],
      error: "Upstream API key is not configured on the server (.env).",
    };
  }

  const selfGateway = isSelfGateway(upstream.baseUrl);
  const response = await fetch(`${upstream.baseUrl}/list`, {
    method: "GET",
    headers: selfGateway
      ? { "Content-Type": "application/json", "X-AUTH-KEY": upstream.apiKey }
      : { "Content-Type": "application/json", "X-API-KEY": upstream.apiKey },
    cache: "no-store",
  });

  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      data: [],
      error: json.error || json.message || "Failed to fetch UIDs from upstream.",
    };
  }

  let items: NormalizedUidItem[] = [];
  const rawData = json.data !== undefined ? json.data : json;

  if (Array.isArray(rawData)) {
    items = rawData.map((entry) =>
      normalizeUpstreamRecord((entry || {}) as Record<string, unknown>)
    );
  } else if (rawData && typeof rawData === "object") {
    const obj = rawData as Record<string, unknown>;
    if (Array.isArray(obj.uids)) {
      items = obj.uids.map((entry) =>
        normalizeUpstreamRecord((entry || {}) as Record<string, unknown>)
      );
    } else {
      items = Object.entries(obj).map(([key, val]) => {
        if (val && typeof val === "object") {
          return normalizeUpstreamRecord(val as Record<string, unknown>, key);
        }
        return {
          uid: key,
          days: typeof val === "number" ? val : parseInt(String(val), 10) || 30,
          name: `UID_${key}`,
          createdBy: "System",
          createdAt: new Date().toLocaleDateString(),
        };
      });
    }
  }

  // Merge local MongoDB metadata (name, createdBy) and fallback records when upstream /list is empty
  const db = await dbConnect();
  if (db) {
    const localDocs = await WhitelistedUid.find({}).lean().catch(() => []);
    const metaByUid = new Map(localDocs.map((d) => [d.uid, d]));
    const seenUids = new Set<string>();

    items = items.map((item) => {
      seenUids.add(item.uid);
      const meta = metaByUid.get(item.uid);
      if (!meta) return item;
      return {
        ...item,
        name: meta.name || item.name,
        createdBy: meta.createdBy || item.createdBy,
        createdAt: meta.createdAt || item.createdAt,
      };
    });

    // Include locally tracked UIDs if upstream /list returned empty or omitted them
    for (const doc of localDocs) {
      if (!seenUids.has(doc.uid)) {
        items.push({
          uid: doc.uid,
          days: doc.days,
          name: doc.name || `UID_${doc.uid}`,
          createdBy: doc.createdBy || "System",
          createdAt: doc.createdAt || new Date().toLocaleDateString(),
        });
      }
    }
  }

  return { ok: true, status: 200, data: items };
}
