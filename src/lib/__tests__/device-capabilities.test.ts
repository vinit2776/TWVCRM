import { describe, it, expect } from "vitest";
import { deviceCaps, matchPreset, readerLabel, hasNoCredentials, pinPlan, capabilityPayload, provisionFlags, READER_PRESETS } from "../device-capabilities";

describe("deviceCaps", () => {
  it("treats missing and null flags as true, so older device rows behave as before", () => {
    expect(deviceCaps({})).toEqual({ fingerprint: true, card: true, pin: true });
    expect(deviceCaps({ supports_biometric: null, supports_card: null, supports_pin: null }))
      .toEqual({ fingerprint: true, card: true, pin: true });
  });

  it("reads false as off", () => {
    expect(deviceCaps({ supports_biometric: false, supports_card: true, supports_pin: false }))
      .toEqual({ fingerprint: false, card: true, pin: false });
  });
});

describe("presets", () => {
  it("matches each preset to its own flags", () => {
    for (const [name, flags] of Object.entries(READER_PRESETS)) {
      expect(matchPreset(flags)).toBe(name);
    }
  });

  it("today's two device types map to the first two presets", () => {
    expect(matchPreset({ supports_biometric: true })).toBe("biometric_nfc");
    expect(matchPreset({ supports_biometric: false })).toBe("nfc_only");
  });

  it("returns null for a combination that is not a preset (biometric + card, no keypad)", () => {
    expect(matchPreset({ supports_biometric: true, supports_card: true, supports_pin: false })).toBeNull();
  });
});

describe("readerLabel", () => {
  it("names the combinations", () => {
    expect(readerLabel({})).toBe("Biometric + NFC");
    expect(readerLabel({ supports_biometric: false })).toBe("NFC card only");
    expect(readerLabel(READER_PRESETS.biometric_only)).toBe("Biometric only");
    expect(readerLabel({ supports_biometric: true, supports_card: true, supports_pin: false })).toBe("Biometric + NFC, no keypad");
    expect(readerLabel({ supports_biometric: false, supports_card: false, supports_pin: true })).toBe("PIN only");
    expect(readerLabel({ supports_biometric: false, supports_card: false, supports_pin: false })).toBe("No way in set up");
  });
});

describe("hasNoCredentials", () => {
  it("is true only when all three are off", () => {
    expect(hasNoCredentials({ supports_biometric: false, supports_card: false, supports_pin: false })).toBe(true);
    expect(hasNoCredentials(READER_PRESETS.biometric_only)).toBe(false);
  });
});

describe("pinPlan", () => {
  const keypad = { label: "LGF Front" };
  const noKeypad = { label: "Main Entrance", supports_pin: false };

  it("issues a PIN when at least one door has a keypad and lists both groups", () => {
    const p = pinPlan([keypad, noKeypad]);
    expect(p.issuePin).toBe(true);
    expect(p.pinDoors.map((d) => d.label)).toEqual(["LGF Front"]);
    expect(p.noPinDoors.map((d) => d.label)).toEqual(["Main Entrance"]);
  });

  it("issues no PIN for a person who is only on a door with no keypad", () => {
    expect(pinPlan([noKeypad])).toMatchObject({ issuePin: false, pinDoors: [] });
  });

  it("issues no PIN when there are no doors", () => {
    expect(pinPlan([]).issuePin).toBe(false);
  });
});

describe("capabilityPayload", () => {
  const allOn = { supports_biometric: true, supports_card: true, supports_pin: true };

  it("omits the new columns when saving an unchanged all-on device from a row that does not have them yet", () => {
    expect(capabilityPayload(allOn, { supports_biometric: true })).toEqual({ supports_biometric: true });
    expect(capabilityPayload(allOn, null)).toEqual({ supports_biometric: true });
  });

  it("includes them once the row has them", () => {
    expect(capabilityPayload(allOn, { supports_biometric: true, supports_card: true, supports_pin: true }))
      .toEqual({ supports_biometric: true, supports_card: true, supports_pin: true });
  });

  it("includes them when a switch is turned off, even if the row does not have them yet", () => {
    expect(capabilityPayload({ supports_biometric: true, supports_card: false, supports_pin: false }, { supports_biometric: true }))
      .toEqual({ supports_biometric: true, supports_card: false, supports_pin: false });
  });
});

describe("provisionFlags", () => {
  it("keeps today's behaviour for the two existing door types", () => {
    expect(provisionFlags({})).toEqual({ pin: true, selfEnrollmentEnable: true, byPassFinger: true });
    expect(provisionFlags({ supports_biometric: false })).toEqual({ pin: true, selfEnrollmentEnable: true, byPassFinger: true });
  });

  it("sends no PIN, no self-enrollment and no finger bypass to a biometric-only door", () => {
    expect(provisionFlags(READER_PRESETS.biometric_only)).toEqual({ pin: false, selfEnrollmentEnable: false, byPassFinger: false });
  });

  it("lets a card bypass the finger on a door with a card but no keypad", () => {
    expect(provisionFlags({ supports_biometric: true, supports_card: true, supports_pin: false }))
      .toEqual({ pin: false, selfEnrollmentEnable: false, byPassFinger: true });
  });
});
