import { describe, it, expect } from "vitest";
import { createHash } from "crypto";
import { buildDigestAuth } from "../cosec";

const md5 = (v: string) => createHash("md5").update(v).digest("hex");
const challenge =
  'Digest realm="Authenticate Yourself", domain="127.0.1.1", qop="auth", nonce="abc123", opaque="op456", algorithm="MD5", stale="FALSE"';
const url = "http://1.2.3.4:10600/device.cgi/device-basic-config?action=get&format=xml";

describe("buildDigestAuth", () => {
  it("builds a valid RFC 7616 MD5/auth response", () => {
    const h = buildDigestAuth(challenge, "secret", "GET", url)!;
    const cnonce = h.match(/cnonce="([^"]+)"/)![1];
    const ha1 = md5("admin:Authenticate Yourself:secret");
    const ha2 = md5("GET:/device.cgi/device-basic-config?action=get&format=xml");
    expect(h).toContain(`response="${md5(`${ha1}:abc123:00000001:${cnonce}:auth:${ha2}`)}"`);
    expect(h).toContain('opaque="op456"');
    expect(h).toContain('uri="/device.cgi/device-basic-config?action=get&format=xml"');
  });

  it("returns null for a non-Digest challenge", () => {
    expect(buildDigestAuth('Basic realm="x"', "p", "GET", url)).toBeNull();
    expect(buildDigestAuth("", "p", "GET", url)).toBeNull();
  });
});
