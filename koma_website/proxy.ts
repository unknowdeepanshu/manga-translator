import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

// Next.js 16 renamed Middleware to Proxy (see node_modules/next/dist/docs/app/getting-started/proxy.md).
export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    "/account/:path*",
    "/api/checkout",
    "/api/checkout/:path*",
    "/api/billing/:path*",
    "/api/account/:path*",
  ],
};
