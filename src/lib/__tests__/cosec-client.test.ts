import { describe, it, expect, vi, afterEach } from "vitest";
import { parseUserDetails, getUserDetailsByRefId, pingDevice, employeeRefIdCandidates } from "../cosec";

const device = { ip: "1.2.3.4", port: 10600, password: "secret" };
const digestChallenge =
  'Digest realm="Authenticate Yourself", qop="auth", nonce="abc123", opaque="op456", algorithm="MD5"';

afterEach(() => vi.unstubAllGlobals());

describe("parseUserDetails", () => {
  it("reads a user record", () => {
    const xml =
      "<user-id>E123</user-id><name> Priya </name><card1>04A37C19</card1><user-pin>4821</user-pin><user-active>1</user-active>";
    expect(parseUserDetails(xml)).toEqual({
      cosecUserId: "E123", name: "Priya", nfcCard: "04A37C19", hasPin: true, isActive: true, fingerCount: null,
    });
  });

  it("treats card 0 and an empty pin as none, and active 0 as inactive", () => {
    const xml = "<user-id>E1</user-id><card1>0</card1><user-pin></user-pin><user-active>0</user-active>";
    expect(parseUserDetails(xml)).toMatchObject({ nfcCard: null, hasPin: false, isActive: false });
  });

  it("reads the enrolled finger count when the device reports one", () => {
    expect(parseUserDetails("<user-id>E1</user-id><no-of-finger>2</no-of-finger>")?.fingerCount).toBe(2);
    expect(parseUserDetails("<user-id>E1</user-id><no-of-finger>0</no-of-finger>")?.fingerCount).toBe(0);
  });

  it("returns null for response code 13 and for a missing user id", () => {
    expect(parseUserDetails("<Response-Code>13</Response-Code>")).toBeNull();
    expect(parseUserDetails("<name>x</name>")).toBeNull();
  });
});

describe("Digest-only device", () => {
  it("probes without credentials, then answers the challenge with Digest", async () => {
    const calls: (string | undefined)[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      calls.push(auth);
      if (!auth?.startsWith("Digest ")) {
        return new Response("", { status: 401, headers: { "WWW-Authenticate": digestChallenge } });
      }
      return new Response("<name>Gate</name><app>1</app>", { status: 200 });
    }));

    const res = await pingDevice({ ...device, port: 10601 });
    expect(res.ok).toBe(true);
    expect(calls[0]).toBeUndefined();
    expect(calls[1]).toMatch(/^Digest username="admin"/);
  });

  it("surfaces a rejected login as an error from getUserDetailsByRefId, not as 'not found'", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response("", { status: 401, headers: { "WWW-Authenticate": digestChallenge } })));
    await expect(getUserDetailsByRefId({ ...device, port: 10602 }, 50001)).rejects.toThrow("COSEC HTTP 401");
  });
});

describe("employeeRefIdCandidates", () => {
  it("returns distinct IDs inside 50001-89999, starting at the id's hash", () => {
    const ids = employeeRefIdCandidates("8a3f2c1e-0000-4000-8000-000000000000");
    expect(ids).toHaveLength(10);
    expect(new Set(ids).size).toBe(10);
    expect(ids.every((n) => n >= 50001 && n <= 89999)).toBe(true);
  });

  it("wraps around at the top of the range instead of exceeding it", () => {
    const ids = employeeRefIdCandidates("ffffffff-0000-4000-8000-000000000000", 50000);
    expect(ids.every((n) => n >= 50001 && n <= 89999)).toBe(true);
  });
});

import { deviceSafeName, provisionUser, deviceHasUser } from "../cosec";

describe("deviceSafeName", () => {
  it("drops punctuation a door rejects, keeps a readable 15 character name", () => {
    expect(deviceSafeName("SAKTHIVEL.N")).toBe("SAKTHIVEL N");
    expect(deviceSafeName("Priya  Dharshini-Raman")).toBe("Priya Dharshini");
    expect(deviceSafeName("...")).toBe("User");
  });
});

describe("provisionUser against firmware that answers errors with HTTP 200", () => {
  const dev = { ip: "5.6.7.8", port: 10600, password: "x" };
  function stub(replies: string[]) {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      return new Response(replies[Math.min(urls.length - 1, replies.length - 1)], { status: 200 });
    }));
    return urls;
  }
  const base = { cosecUserId: "M1", cosecRefId: 9, name: "SAKTHIVEL.N", userActive: false };

  it("sends a door-safe name", async () => {
    const urls = stub(["Response-Code=0"]);
    await provisionUser(dev, base);
    expect(urls[0]).toContain("name=SAKTHIVEL%20N");
  });

  it("treats Request Failed as an error instead of success", async () => {
    stub(['Request Failed: Invalid Command "user-pin=1234"']);
    await expect(provisionUser(dev, { ...base, pin: "1234" })).rejects.toThrow(/rejected the request/);
  });

  it("retries without a setting the firmware does not have", async () => {
    const urls = stub(['Request Failed: Invalid Command "self-enrollment-enable=0"', "Response-Code=0"]);
    await provisionUser(dev, { ...base, selfEnrollmentEnable: false });
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("self-enrollment-enable=0");
    expect(urls[1]).not.toContain("self-enrollment-enable");
  });

  it("retries without user-group 0 when the door has no such setting", async () => {
    const urls = stub(['Request Failed: Invalid Command "user-group=0"', "Response-Code=0"]);
    await provisionUser(dev, { ...base, userGroup: 0 });
    expect(urls).toHaveLength(2);
    expect(urls[1]).not.toContain("user-group");
  });

  it("does not silently drop a real user group", async () => {
    const urls = stub(['Request Failed: Invalid Command "user-group=5"']);
    await expect(provisionUser(dev, { ...base, userGroup: 5 })).rejects.toThrow(/rejected the request/);
    expect(urls).toHaveLength(1);
  });
});

describe("deviceHasUser", () => {
  const dev = { ip: "5.6.7.9", port: 10600, password: "x" };
  it("is false for code 13 and true when the door returns the user", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<COSEC_API><Response-Code>13</Response-Code></COSEC_API>", { status: 200 })));
    expect(await deviceHasUser(dev, "M1")).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<COSEC_API><user-id>M1</user-id><name>A</name></COSEC_API>", { status: 200 })));
    expect(await deviceHasUser(dev, "M1")).toBe(true);
  });
});
