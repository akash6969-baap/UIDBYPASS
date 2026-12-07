import { NextRequest, NextResponse } from "next/server";
import { dbConnect } from "@/lib/mongodb";
import Reseller, { IReseller } from "@/models/Reseller";
import { getPanelSession, hashPassword, isPasswordHashed } from "@/lib/security";

async function requireAdmin() {
  const session = await getPanelSession();
  if (!session) {
    return { error: NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 }) };
  }
  if (session.role !== "ADMIN") {
    return { error: NextResponse.json({ success: false, error: "Forbidden: Admin access required" }, { status: 403 }) };
  }
  return { session };
}

function sanitizeResellerDoc(r: IReseller) {
  return {
    username: r.username,
    credits: r.credits,
    totalWhitelisted: r.totalWhitelisted,
    createdAt: r.createdAt,
  };
}

export async function GET() {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;

  const db = await dbConnect();
  if (!db) {
    return NextResponse.json({ success: false, error: "Database offline" }, { status: 500 });
  }

  try {
    const docs = await Reseller.find({}).select("username credits totalWhitelisted createdAt").lean();
    const formatted = docs.map((doc) => sanitizeResellerDoc(doc as unknown as IReseller));
    return NextResponse.json({ success: true, data: formatted });
  } catch (err) {
    console.error("MongoDB fetch error for resellers:", err);
    return NextResponse.json({ success: false, error: "Failed to fetch resellers" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const action = body.action;
    const listToSync = Array.isArray(body) ? body : body.resellers || (body.username ? [body] : []);

    const db = await dbConnect();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database offline" }, { status: 500 });
    }

    if (action === "DELETE" && body.username) {
      await Reseller.deleteMany({ username: String(body.username).trim() });
      return NextResponse.json({
        success: true,
        message: `Reseller ${body.username} permanently deleted from MongoDB Cluster.`,
      });
    }

    if (action === "SYNC" || Array.isArray(body) || body.resellers || listToSync.length > 0) {
      const activeUsernames = listToSync
        .map((item: { username?: string }) => (item.username ? item.username.trim() : ""))
        .filter(Boolean);

      await Reseller.deleteMany({ username: { $nin: activeUsernames } });

      for (const item of listToSync) {
        if (!item.username) continue;
        const username = String(item.username).trim();
        const existing = await Reseller.findOne({ username }).lean();

        const updateFields: Record<string, unknown> = {
          username,
          credits: Math.max(0, Number(item.credits ?? 100)),
          totalWhitelisted: Math.max(0, Number(item.totalWhitelisted ?? 0)),
          createdAt: item.createdAt || new Date().toLocaleDateString(),
        };

        // Only update password when explicitly provided; always hash before storing
        if (typeof item.password === "string" && item.password.length > 0) {
          updateFields.password = isPasswordHashed(item.password)
            ? item.password
            : hashPassword(item.password);
        } else if (existing?.password) {
          updateFields.password = existing.password;
        }

        await Reseller.findOneAndUpdate(
          { username },
          { $set: updateFields },
          { upsert: true, new: true }
        );
      }

      const fresh = await Reseller.find({}).select("username credits totalWhitelisted createdAt").lean();
      return NextResponse.json({
        success: true,
        message: "Resellers synchronized to MongoDB Cluster",
        data: fresh.map((d) => sanitizeResellerDoc(d as unknown as IReseller)),
      });
    }

    return NextResponse.json({ success: false, error: "No resellers provided for sync" }, { status: 400 });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Failed to sync resellers";
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(req.url);
    const username = searchParams.get("username");
    if (!username) {
      return NextResponse.json({ success: false, error: "Missing username parameter" }, { status: 400 });
    }
    const db = await dbConnect();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database offline" }, { status: 500 });
    }
    await Reseller.deleteMany({ username: username.trim() });
    return NextResponse.json({
      success: true,
      message: `Reseller ${username} permanently deleted from MongoDB.`,
    });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Failed to delete reseller";
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500 });
  }
}
