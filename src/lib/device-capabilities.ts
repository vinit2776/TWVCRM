/**
 * What a door device can do, decided in one place.
 *
 * Three switches on cosec_devices describe a door:
 *   supports_biometric  has a fingerprint scanner
 *   supports_card       cards are issued and asked for here (policy)
 *   supports_pin        has a keypad, so a PIN can be typed (hardware)
 * A missing or null value counts as true, so a device row from before these
 * columns existed behaves exactly as it always did.
 */

export interface DeviceCapabilityFlags {
  supports_biometric?: boolean | null;
  supports_card?: boolean | null;
  supports_pin?: boolean | null;
}

export interface DeviceCaps {
  fingerprint: boolean;
  card: boolean;
  pin: boolean;
}

export function deviceCaps(d: DeviceCapabilityFlags): DeviceCaps {
  return {
    fingerprint: d.supports_biometric !== false,
    card: d.supports_card !== false,
    pin: d.supports_pin !== false,
  };
}

/** The flag values each quick preset sets. */
export const READER_PRESETS = {
  biometric_nfc: { supports_biometric: true, supports_card: true, supports_pin: true },
  nfc_only: { supports_biometric: false, supports_card: true, supports_pin: true },
  biometric_only: { supports_biometric: true, supports_card: false, supports_pin: false },
} as const;

export type ReaderPreset = keyof typeof READER_PRESETS;

/** Which preset the flags equal, or null for any other combination. */
export function matchPreset(d: DeviceCapabilityFlags): ReaderPreset | null {
  const c = deviceCaps(d);
  for (const [name, p] of Object.entries(READER_PRESETS) as [ReaderPreset, (typeof READER_PRESETS)[ReaderPreset]][]) {
    if (c.fingerprint === p.supports_biometric && c.card === p.supports_card && c.pin === p.supports_pin) return name;
  }
  return null;
}

/** Short human label, for chips and headings. */
export function readerLabel(d: DeviceCapabilityFlags): string {
  const c = deviceCaps(d);
  const creds = [c.fingerprint && "Biometric", c.card && "NFC"].filter(Boolean).join(" + ");
  if (!creds) return c.pin ? "PIN only" : "No way in set up";
  if (c.fingerprint && !c.card && !c.pin) return "Biometric only";
  if (!c.fingerprint && c.card && c.pin) return "NFC card only";
  return `${creds}${c.pin ? "" : ", no keypad"}`;
}

/** True when nobody could be enrolled at this door as configured. */
export function hasNoCredentials(d: DeviceCapabilityFlags): boolean {
  const c = deviceCaps(d);
  return !c.fingerprint && !c.card && !c.pin;
}

/**
 * For a person provisioned on several doors: whether one PIN should be issued
 * at all, and which doors it will and will not work at. A PIN is shared by
 * every door the person is on, so it is only issued when at least one door has
 * a keypad.
 */
export function pinPlan<T extends DeviceCapabilityFlags & { label?: string | null }>(
  devices: T[]
): { issuePin: boolean; pinDoors: T[]; noPinDoors: T[] } {
  const pinDoors = devices.filter((d) => deviceCaps(d).pin);
  const noPinDoors = devices.filter((d) => !deviceCaps(d).pin);
  return { issuePin: pinDoors.length > 0, pinDoors, noPinDoors };
}

/**
 * The capability columns to write when saving a device. supports_card and
 * supports_pin are only included when the row already has them, or when a
 * switch was turned off, so saving an unchanged device never fails on a
 * database that has not had the migration applied yet.
 */
export function capabilityPayload(
  next: { supports_biometric: boolean; supports_card: boolean; supports_pin: boolean },
  existing?: DeviceCapabilityFlags | null
): Record<string, boolean> {
  const out: Record<string, boolean> = { supports_biometric: next.supports_biometric };
  const rowHasColumns = !!existing && existing.supports_card !== undefined && existing.supports_pin !== undefined;
  if (rowHasColumns || !next.supports_card || !next.supports_pin) {
    out.supports_card = next.supports_card;
    out.supports_pin = next.supports_pin;
  }
  return out;
}

/**
 * What to send a door when creating a person on it.
 *   pin                   push and store a PIN (only if the door has a keypad)
 *   selfEnrollmentEnable  self-enrollment starts at the keypad, so keypad doors only
 *   byPassFinger          lets the person in with another credential before the fingerprint
 *                         is enrolled; meaningless on a door with neither card nor keypad
 */
export function provisionFlags(d: DeviceCapabilityFlags): { pin: boolean; selfEnrollmentEnable: boolean; byPassFinger: boolean } {
  const c = deviceCaps(d);
  return { pin: c.pin, selfEnrollmentEnable: c.pin, byPassFinger: c.card || c.pin };
}
