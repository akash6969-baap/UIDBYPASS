import { NextResponse } from "next/server";
import { dbConnect } from "@/lib/mongodb";
import Reseller from "@/models/Reseller";
import { getPanelSession } from "@/lib/security";

export async function GET() {
  const session = await getPanelSession();
  if (!session) {
    return NextResponse.json({ authenticated: false }, { status: 200 });
  }

  if (session.role === "ADMIN") {
    return NextResponse.json({
      authenticated: true,
      user: {
        role: "ADMIN",
        username: "ADMIN",
      },
    });
  }

  // Reseller: fetch current credits/stats safely (never return password)
  const db = await dbConnect();
  if (db) {
    const reseller = await Reseller.findOne({ username: session.username })
      .select("username credits totalWhitelisted createdAt")
      .lean();
    if (reseller) {
      return NextResponse.json({
        authenticated: true,
        user: {
          role: "RESELLER",
          username: reseller.username,
          credits: reseller.credits,
          totalWhitelisted: reseller.totalWhitelisted,
        },
      });
    }
  }

  return NextResponse.json({
    authenticated: true,
    user: {
      role: "RESELLER",
      username: session.username,
      credits: 0,
      totalWhitelisted: 0,
    },
  });
}
