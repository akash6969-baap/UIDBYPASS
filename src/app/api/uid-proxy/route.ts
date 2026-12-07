import { NextResponse } from "next/server";

/**
 * Legacy open proxy has been disabled to prevent SSRF and upstream API key exposure.
 * Use authenticated `/api/panel/uids`, `/api/free-portal/*`, or `/api/v1/uids/*` endpoints instead.
 */
export async function POST() {
  return NextResponse.json(
    {
      success: false,
      error: "Legacy open proxy disabled for security. Use authenticated endpoints.",
    },
    { status: 410 }
  );
}
