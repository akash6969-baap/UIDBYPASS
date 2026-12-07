import { NextRequest, NextResponse } from "next/server";
import {
  authenticateApiKey,
  extractApiKeyHeader,
  refundApiKeyCredit,
} from "@/lib/apiKeysStore";
import { checkRateLimit, getClientIp, sanitizeUid } from "@/lib/security";
import { upstreamAddUid } from "@/lib/upstreamApi";

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const rate = checkRateLimit(`v1_add:${ip}`, 60, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: `Rate limit exceeded. Retry in ${rate.retryAfterSec}s.` },
        { status: 429 }
      );
    }

    const authHeader = extractApiKeyHeader(req);
    const body = await req.json().catch(() => ({}));
    const cleanUid = sanitizeUid(body.uid ?? body.account_id);
    if (!cleanUid) {
      return NextResponse.json(
        { success: false, error: "Missing or invalid parameter: uid (3-64 alphanumeric chars)" },
        { status: 400 }
      );
    }

    const parsedDays = parseInt(String(body.days ?? body.for_days ?? 30), 10);
    if (isNaN(parsedDays) || parsedDays < 1 || parsedDays > 3650) {
      return NextResponse.json(
        { success: false, error: "Invalid days parameter (must be 1..3650)" },
        { status: 400 }
      );
    }

    const creditCheck = await authenticateApiKey(authHeader, parsedDays);
    if (!creditCheck.success) {
      return NextResponse.json(
        {
          success: false,
          error:
            creditCheck.error ||
            `Authentication failed or insufficient credits to whitelist for ${parsedDays} days.`,
        },
        { status: creditCheck.statusCode || 403 }
      );
    }

    const clientName = String(body.name || creditCheck.clientName || "API_User")
      .trim()
      .slice(0, 64);

    const result = await upstreamAddUid({
      uid: cleanUid,
      days: parsedDays,
      name: clientName,
      createdBy: creditCheck.clientName || "API_User",
    });

    if (!result.ok) {
      if (authHeader && creditCheck.deductedAmount && creditCheck.deductedAmount > 0) {
        await refundApiKeyCredit(authHeader, creditCheck.deductedAmount);
      }

      return NextResponse.json(
        {
          success: false,
          error: result.error || "Upstream Gateway failed to provision UID",
          data: result.data,
        },
        { status: result.status >= 400 ? result.status : 400 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: `UID ${cleanUid} provisioned successfully for ${parsedDays} days.`,
        credits_remaining: creditCheck.remainingCredits,
        data: result.data,
      },
      { status: 200 }
    );
  } catch (error: unknown) {
    const errorMessage =
      error instanceof Error ? error.message : "Failed to process API request";
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500 });
  }
}
