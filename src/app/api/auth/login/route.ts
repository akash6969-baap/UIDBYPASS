import { NextRequest, NextResponse } from "next/server";
import { dbConnect } from "@/lib/mongodb";
import Reseller from "@/models/Reseller";
import {
  checkRateLimit,
  getClientIp,
  getSessionCookieOptions,
  hasConfiguredAdminCredentials,
  hashPassword,
  PANEL_SESSION_COOKIE,
  signToken,
  verifyAdminCredentials,
  verifyPassword,
} from "@/lib/security";

const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const rate = checkRateLimit(`login:${ip}`, 15, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, error: `Too many login attempts. Retry in ${rate.retryAfterSec}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const loginType = body.loginType === "RESELLER" ? "RESELLER" : "ADMIN";
    const identifier = String(body.identifier || body.email || body.username || "").trim();
    const password = String(body.password || "");

    if (!identifier || !password) {
      return NextResponse.json(
        {
          success: false,
          error: loginType === "ADMIN" ? "Email and Password are required." : "Username and Password are required.",
        },
        { status: 400 }
      );
    }

    if (loginType === "ADMIN") {
      if (!hasConfiguredAdminCredentials()) {
        return NextResponse.json(
          {
            success: false,
            error: "Admin credentials are not configured on the server (.env).",
          },
          { status: 503 }
        );
      }

      if (!verifyAdminCredentials(identifier, password)) {
        return NextResponse.json(
          { success: false, error: "Invalid admin credentials." },
          { status: 401 }
        );
      }

      const token = signToken({ role: "ADMIN", username: "ADMIN" }, SESSION_TTL_SECONDS);
      const res = NextResponse.json({
        success: true,
        user: {
          role: "ADMIN",
          username: "ADMIN",
        },
      });
      res.cookies.set(PANEL_SESSION_COOKIE, token, getSessionCookieOptions(SESSION_TTL_SECONDS));
      return res;
    }

    // RESELLER LOGIN (Verified against MongoDB with scrypt password hashing)
    const db = await dbConnect();
    if (!db) {
      return NextResponse.json(
        { success: false, error: "Database offline. Reseller authentication unavailable." },
        { status: 503 }
      );
    }

    const reseller = await Reseller.findOne({ username: identifier });
    if (!reseller) {
      return NextResponse.json(
        { success: false, error: "Invalid reseller credentials." },
        { status: 401 }
      );
    }

    const check = verifyPassword(password, reseller.password);
    if (!check.valid) {
      return NextResponse.json(
        { success: false, error: "Invalid reseller credentials." },
        { status: 401 }
      );
    }

    // Transparently upgrade any legacy plaintext password to scrypt hash
    if (check.needsRehash) {
      reseller.password = hashPassword(password);
      await reseller.save().catch(() => {});
    }

    const token = signToken(
      { role: "RESELLER", username: reseller.username },
      SESSION_TTL_SECONDS
    );

    const res = NextResponse.json({
      success: true,
      user: {
        role: "RESELLER",
        username: reseller.username,
        credits: reseller.credits,
        totalWhitelisted: reseller.totalWhitelisted,
      },
    });
    res.cookies.set(PANEL_SESSION_COOKIE, token, getSessionCookieOptions(SESSION_TTL_SECONDS));
    return res;
  } catch (error: unknown) {
    console.error("Auth login error:", error);
    return NextResponse.json(
      { success: false, error: "Authentication request failed." },
      { status: 500 }
    );
  }
}
