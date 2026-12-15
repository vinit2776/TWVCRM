import { createServerClient } from "@supabase/ssr";
import { hasStaffAccess, INACTIVE_REASON } from "@/lib/account-access";
import { NextResponse, type NextRequest } from "next/server";

export async function updateSession(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // ── Fast-path: skip auth check for routes that never need it ─────────────
  // auth.getUser() is a network call to Supabase Auth. API routes and most
  // public pages handle their own auth or don't need it at all. Skipping
  // the check here eliminates hundreds of unnecessary round-trips per day.
  const isApiRoute = pathname.startsWith("/api");
  const isPublicRoute =
    pathname === "/" ||
    pathname.startsWith("/enquire") ||
    pathname.startsWith("/meta") ||
    pathname.startsWith("/walkin") ||
    pathname.startsWith("/feedback") ||
    pathname.startsWith("/pay") ||
    pathname.startsWith("/noc") ||
    pathname.startsWith("/verify") ||
    pathname === "/offline" ||
    pathname.startsWith("/asset") ||
    // Arrives with the reset link's tokens in the URL fragment, which the server
    // never sees, and must also open for someone already signed in.
    pathname === "/reset-password";

  if (isApiRoute || isPublicRoute) {
    // Still need to return the supabaseResponse so cookie mutations propagate
    // (even if we skip the getUser call the SSR client may set refresh tokens).
    return NextResponse.next({ request });
  }

  // ── Auth check: only for dashboard pages and auth routes ─────────────────
  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const isAuthRoute =
    pathname.startsWith("/login") ||
    pathname.startsWith("/forgot-password");

  // If user is not signed in and trying to access a protected page → login
  if (!user && !isAuthRoute) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    // Remember the page asked for, so a shared link still lands there after sign-in.
    url.search = "";
    url.searchParams.set("next", `${pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(url);
  }

  // If user is signed in and hitting an auth page → dashboard
  if (user && isAuthRoute) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }

  // A login is not staff until an admin activates it: self-created logins get
  // an inactive row (migration 00798) and a deactivated colleague has one too.
  if (user && !isAuthRoute) {
    const { data: row, error } = await supabase
      .from("users")
      .select("is_active")
      .eq("auth_id", user.id)
      .maybeSingle();
    // A failed read (error) is treated as "unknown", not "no access".
    if (!hasStaffAccess(error ? undefined : row)) {
      await supabase.auth.signOut();
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      url.search = "";
      url.searchParams.set("reason", INACTIVE_REASON);
      const res = NextResponse.redirect(url);
      supabaseResponse.cookies.getAll().forEach((c) => res.cookies.set(c));
      return res;
    }
  }

  return supabaseResponse;
}
