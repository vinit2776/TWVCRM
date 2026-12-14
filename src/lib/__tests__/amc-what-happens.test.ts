import { describe, expect, it } from "vitest";
import { ACTION_ORDER, AMC_ACTIONS } from "@/lib/procurement/amc-what-happens";

describe("AMC what-happens text", () => {
  it("covers every action with no empty field", () => {
    expect(ACTION_ORDER.length).toBe(Object.keys(AMC_ACTIONS).length);
    for (const k of ACTION_ORDER) {
      for (const v of Object.values(AMC_ACTIONS[k])) expect(String(v).trim().length).toBeGreaterThan(0);
    }
  });
});
