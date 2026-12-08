import { NextRequest, NextResponse } from "next/server";
import { dbConnect } from "@/lib/mongodb";
import Reseller from "@/models/Reseller";
import { getPanelSession, sanitizeUid } from "@/lib/security";
import { upstreamAddUid, upstreamListUids, upstreamRemoveUid } from "@/lib/upstreamApi";

export async function GET() {
  const session = await getPanelSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await upstreamListUids();
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error || "Failed to fetch UIDs from upstream." },
        { status: result.status }
      );
    }

    const visibleList =
      session.role === "ADMIN"
        ? result.data
        : result.data.filter(
            (item) => item.createdBy === session.username || item.name === session.username
          );

    const safeHealth =
      session.role === "ADMIN"
        ? result.upstreamHealth
        : {
            online: result.upstreamHealth.online,
            latencyMs: result.upstreamHealth.latencyMs,
            checkedAt: result.upstreamHealth.checkedAt,
          };

    return NextResponse.json(
      { success: true, data: visibleList, upstreamHealth: safeHealth },
      { status: 200 }
    );
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Failed to communicate with upstream API";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const session = await getPanelSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const cleanUid = sanitizeUid(body.uid);
    if (!cleanUid) {
      return NextResponse.json(
        { success: false, error: "Invalid UID format (3-64 alphanumeric characters)." },
        { status: 400 }
      );
    }

    const parsedDays = parseInt(String(body.days ?? 30), 10);
    if (isNaN(parsedDays) || parsedDays < 1 || parsedDays > 3650) {
      return NextResponse.json(
        { success: false, error: "Days must be an integer between 1 and 3650." },
        { status: 400 }
      );
    }

    const clientName = String(body.name || session.username || "Client").trim().slice(0, 64);

    let deductedFromReseller = false;
    let updatedCredits: number | undefined;
    let updatedTotalWhitelisted: number | undefined;

    if (session.role === "RESELLER") {
      const db = await dbConnect();
      if (!db) {
        return NextResponse.json(
          { success: false, error: "Database offline. Cannot verify reseller credits." },
          { status: 503 }
        );
      }

      const updatedReseller = await Reseller.findOneAndUpdate(
        { username: session.username, credits: { $gte: parsedDays } },
        { $inc: { credits: -parsedDays, totalWhitelisted: 1 } },
        { new: true }
      );

      if (!updatedReseller) {
        return NextResponse.json(
          { success: false, error: `Insufficient credits. Required: ${parsedDays}.` },
          { status: 403 }
        );
      }

      deductedFromReseller = true;
      updatedCredits = updatedReseller.credits;
      updatedTotalWhitelisted = updatedReseller.totalWhitelisted;
    }

    const result = await upstreamAddUid({
      uid: cleanUid,
      days: parsedDays,
      name: clientName,
      createdBy: session.username,
    });

    if (!result.ok) {
      if (deductedFromReseller) {
        await Reseller.updateOne(
          { username: session.username },
          { $inc: { credits: parsedDays, totalWhitelisted: -1 } }
        ).catch(() => {});
      }

      return NextResponse.json(
        { success: false, error: result.error || "Upstream API failed to provision UID." },
        { status: result.status }
      );
    }

    return NextResponse.json({
      success: true,
      message: `UID ${cleanUid} provisioned for ${parsedDays} days.`,
      data: result.data,
      resellerStats:
        session.role === "RESELLER"
          ? { credits: updatedCredits, totalWhitelisted: updatedTotalWhitelisted }
          : undefined,
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Failed to add UID";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const session = await getPanelSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  if (session.role !== "ADMIN") {
    return NextResponse.json(
      { success: false, error: "Forbidden: Only Admin can revoke UIDs." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json().catch(() => ({}));
    const cleanUid = sanitizeUid(body.uid);
    if (!cleanUid) {
      return NextResponse.json({ success: false, error: "Valid UID is required." }, { status: 400 });
    }

    const result = await upstreamRemoveUid(cleanUid);
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error || "Upstream API failed to revoke UID." },
        { status: result.status }
      );
    }

    return NextResponse.json({
      success: true,
      message: `UID ${cleanUid} revoked successfully.`,
      data: result.data,
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Failed to revoke UID";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
