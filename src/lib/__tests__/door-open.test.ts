import { describe, it, expect } from "vitest";
import {
  canOpenDoorAt, opensAllLocations, isGrantedRole, canReadDoorLog, canManageDoorGrants, reasonProblem, DOOR_OPEN_REASONS,
} from "../door-open";

describe("canOpenDoorAt", () => {
  it("lets admin, manager, IT manager and IT technician open any location with no grants", () => {
    for (const role of ["admin", "manager", "it_manager", "it_technician"]) {
      expect(canOpenDoorAt(role, [], "L1")).toBe(true);
      expect(canOpenDoorAt(role, [], null)).toBe(true);
    }
  });

  it("limits a floor manager to the locations ticked for them", () => {
    expect(canOpenDoorAt("floor_manager", ["L1", "L2"], "L1")).toBe(true);
    expect(canOpenDoorAt("floor_manager", ["L1", "L2"], "L3")).toBe(false);
  });

  it("gives a floor manager with no grants nothing", () => {
    expect(canOpenDoorAt("floor_manager", [], "L1")).toBe(false);
  });

  it("refuses a floor manager a door that has no location", () => {
    expect(canOpenDoorAt("floor_manager", ["L1"], null)).toBe(false);
  });

  it("refuses every other role, even with a grant list", () => {
    for (const role of ["sales_rep", "accounts", "fms", "office_admin", "coordinator", "viewer", null, undefined]) {
      expect(canOpenDoorAt(role, ["L1"], "L1")).toBe(false);
    }
  });
});

describe("role helpers", () => {
  it("separates the all-location roles from the granted role", () => {
    expect(opensAllLocations("it_technician")).toBe(true);
    expect(opensAllLocations("floor_manager")).toBe(false);
    expect(isGrantedRole("floor_manager")).toBe(true);
    expect(isGrantedRole("admin")).toBe(false);
  });

  it("lets only admin decide who can open doors", () => {
    expect(canManageDoorGrants("admin")).toBe(true);
    for (const r of ["manager", "it_manager", "floor_manager", null]) expect(canManageDoorGrants(r)).toBe(false);
  });

  it("lets admin, manager and IT read the log, not floor managers", () => {
    for (const r of ["admin", "manager", "it_manager", "it_technician"]) expect(canReadDoorLog(r)).toBe(true);
    expect(canReadDoorLog("floor_manager")).toBe(false);
  });
});

describe("reasonProblem", () => {
  it("requires a reason", () => {
    expect(reasonProblem(null, "")).toMatch(/Choose why/);
    expect(reasonProblem("nonsense", "x")).toMatch(/Choose why/);
  });

  it("accepts every listed reason except Other without a note", () => {
    for (const r of DOOR_OPEN_REASONS) {
      if (r.code !== "other") expect(reasonProblem(r.code, "")).toBeNull();
    }
  });

  it("requires a written note for Other", () => {
    expect(reasonProblem("other", "")).toMatch(/Write the reason/);
    expect(reasonProblem("other", "  ")).toMatch(/Write the reason/);
    expect(reasonProblem("other", "Checking the lock after repair")).toBeNull();
  });
});
