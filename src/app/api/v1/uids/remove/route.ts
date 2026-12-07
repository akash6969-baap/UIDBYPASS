import { NextRequest, NextResponse } from "next/server";
import { authenticateApiKey, extractApiKeyHeader } from "@/lib/apiKeysStore";
import { checkRateLimit, getClientIp, sanitizeUid } from "@/lib/security";
import { upstreamRemoveUid } from "@/lib/upstreamApi";

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const rate = checkRateLimit(`v1_remove:${ip}`, 30, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: `Rate limit exceeded. Retry in ${rate.retryAfterSec}s.` },
        { status: 429 }
      );
    }

    const authHeader = extractApiKeyHeader(req);
    const auth = await authenticateApiKey(authHeader, 0);
    if (!auth.success) {
      return NextResponse.json(
        { success: false, error: auth.error || "Unauthorized" },
        { status: auth.statusCode || 403 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const cleanUid = sanitizeUid(body.uid ?? body.account_id);
    if (!cleanUid) {
      return NextResponse.json(
        { success: false, error: "Missing or invalid parameter: uid" },
        { status: 400 }
      );
    }

    const result = await upstreamRemoveUid(cleanUid);
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error || "Failed to revoke UID", data: result.data },
        { status: result.status >= 400 ? result.status : 400 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: `UID ${cleanUid} revoked successfully.`,
        data: result.data,
      },
      { status: 200 }
    );
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Failed to revoke UID";
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500 });
  }
}
