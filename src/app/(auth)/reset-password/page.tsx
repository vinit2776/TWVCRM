"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { parseRecoveryLink, type RecoveryLink } from "@/lib/recovery-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";

const MIN_PASSWORD_LENGTH = 6;

export default function ResetPasswordPage() {
  const [link, setLink] = useState<RecoveryLink | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const read = useRef(false);

  useEffect(() => {
    // Read once: the tokens are removed from the address bar straight away.
    if (read.current) return;
    read.current = true;
    setLink(parseRecoveryLink(window.location.hash));
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!link?.ok) return;
    setError("");

    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }

    setLoading(true);
    const supabase = createClient();
    const { error: sessionError } = await supabase.auth.setSession({
      access_token: link.accessToken,
      refresh_token: link.refreshToken,
    });
    if (sessionError) {
      setLink({ ok: false });
      setLoading(false);
      return;
    }

    const { error: updateError } = await supabase.auth.updateUser({ password });
    if (updateError) {
      setError(updateError.message);
      setLoading(false);
      return;
    }

    fetch("/api/auth/password-reset-audit", { method: "POST", keepalive: true }).catch(() => {});
    setDone(true);
  }

  if (!link) return null;

  if (done) {
    return (
      <Card>
        <CardContent className="pt-6 text-center space-y-4">
          <h2 className="text-lg font-semibold">Password changed</h2>
          <p className="text-sm text-muted-foreground">You are now signed in with your new password.</p>
          {/* A full page load, so the middleware sees the new session. */}
          <Button onClick={() => window.location.assign("/dashboard")}>Continue</Button>
        </CardContent>
      </Card>
    );
  }

  if (!link.ok) {
    return (
      <Card>
        <CardContent className="pt-6 text-center space-y-4">
          <h2 className="text-lg font-semibold">This link no longer works</h2>
          <p className="text-sm text-muted-foreground">
            A reset link can be used once and expires after a while. Request a new one.
          </p>
          <Link href="/forgot-password">
            <Button>Send a new link</Button>
          </Link>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl text-center">Set a New Password</CardTitle>
      </CardHeader>
      <form onSubmit={handleSubmit}>
        <CardContent className="space-y-4">
          {error && (
            <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</div>
          )}
          <div className="space-y-2">
            <Label htmlFor="password">New password</Label>
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirm">Confirm new password</Label>
            <Input
              id="confirm"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
            />
          </div>
        </CardContent>
        <CardFooter className="flex flex-col gap-3">
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? "Saving..." : "Save New Password"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
