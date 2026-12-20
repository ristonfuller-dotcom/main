import { describe, expect, it } from "vitest";
import { hostedMarker, isLoopbackHost, localModeRefusal } from "@/lib/local/hosting";

describe("no-password sign-in stays on this computer", () => {
  it("lets the PC copy start with no hosting variables", () => {
    expect(localModeRefusal({ PM_LOCAL: "1" })).toBeNull();
    expect(hostedMarker({})).toBeNull();
  });

  it("refuses the PC copy on Railway (or any host) without PM_ONLINE=1", () => {
    expect(localModeRefusal({ PM_LOCAL: "1", RAILWAY_ENVIRONMENT_NAME: "production" })).toMatch(/PM_ONLINE=1/);
    expect(localModeRefusal({ PM_LOCAL: "1", RENDER: "true" })).toMatch(/RENDER/);
    expect(localModeRefusal({ PM_LOCAL: "1", FLY_APP_NAME: "jm", PM_ONLINE: "0" })).toMatch(/PM_ONLINE/);
  });

  it("lets the online version (passwords) run on Railway", () => {
    expect(localModeRefusal({ PM_LOCAL: "1", PM_ONLINE: "1", RAILWAY_PROJECT_ID: "x" })).toBeNull();
  });

  it("never runs the built-in database on Vercel", () => {
    expect(localModeRefusal({ PM_LOCAL: "1", PM_ONLINE: "1", VERCEL: "1" })).toMatch(/Vercel/);
  });

  it("ignores everything when local mode is off", () => {
    expect(localModeRefusal({ RAILWAY_PROJECT_ID: "x" })).toBeNull();
  });

  it("only counts addresses that reach this computer as local", () => {
    for (const h of ["localhost", "localhost:3000", "127.0.0.1:3000", "jm.localhost:3123", "[::1]:3000", "127.1.2.3"]) {
      expect(isLoopbackHost(h), h).toBe(true);
    }
    for (const h of [null, "", "jobs.example.com", "192.168.1.20:3000", "localhost.evil.com", "127.0.0.1.nip.io", "10.0.0.5"]) {
      expect(isLoopbackHost(h), String(h)).toBe(false);
    }
  });
});
