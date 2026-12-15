import { describe, expect, it } from "vitest";
import { parseRecoveryLink } from "@/lib/recovery-link";

describe("parseRecoveryLink", () => {
  it("reads the tokens from a recovery link", () => {
    expect(parseRecoveryLink("#access_token=a&refresh_token=r&type=recovery")).toEqual({
      ok: true,
      accessToken: "a",
      refreshToken: "r",
    });
  });

  it("rejects an expired or used link", () => {
    expect(parseRecoveryLink("#error=access_denied&error_code=otp_expired").ok).toBe(false);
  });

  it("rejects tokens that did not come from a recovery link", () => {
    expect(parseRecoveryLink("#access_token=a&refresh_token=r&type=magiclink").ok).toBe(false);
  });

  it("rejects a visit with no link at all", () => {
    expect(parseRecoveryLink("").ok).toBe(false);
  });
});
