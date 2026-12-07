import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  getClientApiKeysAsync,
  saveClientApiKeysAsync,
  deleteClientApiKeyAsync,
  generateStandardApiKey,
  ClientApiKeyRecord,
} from "@/lib/apiKeysStore";
import { getPanelSession } from "@/lib/security";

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

export async function GET() {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;

  try {
    const keys = await getClientApiKeysAsync();
    return NextResponse.json({ success: true, data: keys }, { status: 200 });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Failed to fetch keys";
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const { action, keys: inputKeys, key, id, clientName, credits } = body;

    if (action === "CREATE") {
      const cleanName = String(clientName || "").trim();
      if (!cleanName) {
        return NextResponse.json({ success: false, error: "Client name is required" }, { status: 400 });
      }
      const existing = await getClientApiKeysAsync();
      const newRecord: ClientApiKeyRecord = {
        id: crypto.randomBytes(6).toString("hex"),
        clientName: cleanName,
        key: generateStandardApiKey(cleanName),
        credits: Math.max(0, parseInt(String(credits ?? 500), 10) || 500),
        status: "ACTIVE",
        createdAt: new Date().toLocaleDateString(),
      };
      const updated = [newRecord, ...existing];
      await saveClientApiKeysAsync(updated);
      return NextResponse.json({ success: true, message: "API Key generated", data: newRecord, keys: updated });
    }

    if (action === "DELETE") {
      const target = key || id;
      if (target) {
        await deleteClientApiKeyAsync(String(target));
        return NextResponse.json({ success: true, message: `Key ${target} deleted from MongoDB Cluster.` });
      }
    }

    if (action === "SYNC" && Array.isArray(inputKeys)) {
      await saveClientApiKeysAsync(inputKeys);
      return NextResponse.json({ success: true, message: "Keys synced successfully to MongoDB Cluster", data: inputKeys });
    }

    if (Array.isArray(body)) {
      await saveClientApiKeysAsync(body);
      return NextResponse.json({ success: true, message: "Keys saved to MongoDB Cluster", data: body });
    }

    const currentKeys = await getClientApiKeysAsync();
    return NextResponse.json({ success: true, data: currentKeys });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Failed to update keys";
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(req.url);
    const key = searchParams.get("key") || searchParams.get("id");
    if (!key) {
      return NextResponse.json({ success: false, error: "Missing key or id parameter" }, { status: 400 });
    }
    await deleteClientApiKeyAsync(key);
    return NextResponse.json({ success: true, message: `Key ${key} permanently deleted from MongoDB.` });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Failed to delete key";
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500 });
  }
}
