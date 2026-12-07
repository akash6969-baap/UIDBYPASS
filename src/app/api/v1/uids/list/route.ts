import { NextRequest, NextResponse } from "next/server";
import { authenticateApiKey, extractApiKeyHeader } from "@/lib/apiKeysStore";
import { checkRateLimit, getClientIp, sanitizeUid } from "@/lib/security";
import { upstreamCheckUid, upstreamListUids } from "@/lib/upstreamApi";

export async function GET(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const rate = checkRateLimit(`v1_list:${ip}`, 60, 60_000);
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

    const { searchParams } = new URL(req.url);
    const queryUid = searchParams.get("uid") || searchParams.get("account_id");
    if (queryUid) {
      const cleanUid = sanitizeUid(queryUid);
      if (!cleanUid) {
        return NextResponse.json({ success: false, error: "Invalid uid parameter" }, { status: 400 });
      }
      const checkRes = await upstreamCheckUid(cleanUid);
      if (!checkRes.ok) {
        return NextResponse.json(
          { success: false, error: checkRes.error || "Failed to check UID" },
          { status: checkRes.status }
        );
      }
      return NextResponse.json({
        success: true,
        found: checkRes.found,
        data: checkRes.item,
      });
    }

    const result = await upstreamListUids();
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error || "Failed to fetch whitelisted UIDs list" },
        { status: result.status }
      );
    }

    return NextResponse.json(
      {
        success: true,
        total: result.data.length,
        data: result.data,
      },
      { status: 200 }
    );
  } catch (error: unknown) {
    const errorMessage =
      error instanceof Error ? error.message : "Failed to fetch whitelisted UIDs list";
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500 });
  }
}
