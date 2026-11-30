import { describe, expect, it } from "vitest";
import {
  DEFAULT_PERMISSIONS,
  PRESETS,
  fullPermissions,
  generatePassword,
  passwordProblem,
  passwordStrength,
  permissionSummary,
  portalAddress,
  usernameProblem,
} from "./vehicle-portal-logic";

describe("vehicle portal logins: the rules of the form", () => {
  it("takes the usernames and passwords the server takes", () => {
    expect(usernameProblem("ab")).toBe("At least 3 characters.");
    expect(usernameProblem("transport.ho")).toBeNull();
    expect(usernameProblem("Transport HO")).toMatch(/Small letters/);
    expect(usernameProblem("a".repeat(41))).toBe("At most 40 characters.");
    expect(passwordProblem("short1")).toBe("At least 8 characters.");
    expect(passwordProblem("onlyletters")).toBe("Use letters and digits.");
    expect(passwordProblem("12345678")).toBe("Use letters and digits.");
    expect(passwordProblem("Vehicle2026")).toBeNull();
  });

  it("suggests passwords the server takes, and rates them", () => {
    for (let i = 0; i < 20; i++) expect(passwordProblem(generatePassword())).toBeNull();
    expect(generatePassword()).toHaveLength(12);
    expect(passwordStrength("").score).toBe(0);
    expect(passwordStrength("abc").label).toBe("Weak");
    expect(passwordStrength("Vehicle2026!x").score).toBe(4);
  });

  it("reads the permissions whole and says them in a few words", () => {
    expect(DEFAULT_PERMISSIONS).toMatchObject({ dashboard: "edit", settings: "view" });
    expect(fullPermissions({ dashboard: "edit" })).toMatchObject({ dashboard: "edit", fleet: "hidden" });
    expect(permissionSummary(PRESETS[0].permissions)).toBe("Full access");
    expect(permissionSummary(PRESETS[1].permissions)).toBe("View only");
    expect(permissionSummary(DEFAULT_PERMISSIONS)).toBe("6 edit · 1 view");
    expect(permissionSummary({})).toBe("No tab open");
    expect(portalAddress("https://hr.example.com/")).toBe("https://hr.example.com/vehicle-login");
  });
});
