import { NextResponse } from "next/server";
import { getSessionCookieOptions, PANEL_SESSION_COOKIE } from "@/lib/security";

export async function POST() {
  const res = NextResponse.json({ success: true });
  res.cookies.set(PANEL_SESSION_COOKIE, "", getSessionCookieOptions(0));
  return res;
}
