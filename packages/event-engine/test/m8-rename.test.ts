/**
 * Milestone 8: the identifiers renamed from ga4md to nexus-mobile, and the
 * legacy-ga4md shims that keep the old names working for this release.
 * Every home directory here is scratch space.
 */
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { checkRuleSet, defaultRuleSet, pickWsProtocol, isAgentHealthName, RULES_FORMAT } from "../src/protocol.ts";
import { locateDataDir } from "../src/data-dir.ts";
import { envValue, legacyEnvNotice, legacyEnvUses, withCurrentEnvNames } from "../src/env.ts";
import { extractTokenMeta, injectTokenMeta } from "../src/token-meta.ts";

const scratchHome = () => mkdtempSync(join(tmpdir(), "nexus-mobile-m8-home-"));

describe("environment variables", () => {
  test("the new name wins over the old one; the old one is not reported then", () => {
    const env = { NEXUS_MOBILE_PORT: "4180", GA4MD_PORT: "4190" };
    expect(envValue(env, "PORT")).toBe("4180");
    expect(legacyEnvUses(env)).toEqual([]);
  });

  test("only the old name: its value is used, and it is reported by name, never by value", () => {
    const env = { GA4MD_PORT: "4190", GA4MD_DATA_DIR: "/secret/path", PATH: "/bin" };
    expect(envValue(env, "PORT")).toBe("4190");
    expect(envValue(env, "DATA_DIR")).toBe("/secret/path");
    const uses = legacyEnvUses(env);
    expect(uses).toEqual([
      { name: "GA4MD_PORT", use: "NEXUS_MOBILE_PORT" },
      { name: "GA4MD_DATA_DIR", use: "NEXUS_MOBILE_DATA_DIR" },
    ]);
    const notice = legacyEnvNotice(uses)!;
    expect(notice).toMatch(/^config\.legacy_env: GA4MD_PORT, GA4MD_DATA_DIR are old names; use NEXUS_MOBILE_PORT, NEXUS_MOBILE_DATA_DIR\./);
    expect(notice).not.toContain("4190");
    expect(notice).not.toContain("/secret/path");
  });

  test("neither name set: undefined, nothing reported", () => {
    expect(envValue({ PATH: "/bin" }, "ADB")).toBeUndefined();
    expect(legacyEnvUses({ PATH: "/bin" })).toEqual([]);
    expect(legacyEnvNotice([])).toBeNull();
  });

  test("an empty new value still counts as set (as `??` did before)", () => {
    expect(envValue({ NEXUS_MOBILE_PORT: "", GA4MD_PORT: "4190" }, "PORT")).toBe("");
  });

  test("every variable the tools read is covered", () => {
    for (const n of ["PORT", "DATA_DIR", "DEVELOPER_DIR", "IDEVICE_DIR", "ADB", "NODE", "LOG_CONSOLE", "LOG_LEVEL", "ALLOWED_ORIGINS", "WEB_DIST"] as const) {
      expect(envValue({ [`GA4MD_${n}`]: "x" }, n)).toBe("x");
    }
  });

  test("a child's environment has every variable under its new name and no old name", () => {
    const out = withCurrentEnvNames({ PATH: "/bin", GA4MD_PORT: "4190", NEXUS_MOBILE_ADB: "/a", GA4MD_ADB: "/old", GA4MD_UNRELATED: "kept" });
    expect(out).toEqual({ PATH: "/bin", NEXUS_MOBILE_PORT: "4190", NEXUS_MOBILE_ADB: "/a", GA4MD_UNRELATED: "kept" });
    expect(legacyEnvUses(out)).toEqual([]);
  });
});

describe("data directory location (read-only)", () => {
  test("NEXUS_MOBILE_DATA_DIR, then GA4MD_DATA_DIR, then the default", () => {
    const home = scratchHome();
    expect(locateDataDir({ NEXUS_MOBILE_DATA_DIR: "/a", GA4MD_DATA_DIR: "/b" }, home)).toMatchObject({ dir: "/a", source: "env" });
    expect(locateDataDir({ GA4MD_DATA_DIR: "/b" }, home)).toMatchObject({ dir: "/b", source: "legacy_env" });
    expect(locateDataDir({}, home)).toMatchObject({ dir: join(home, ".nexus-mobile"), source: "default", legacyLeftOver: false });
  });

  test("only the old directory: it is the one in use until the agent adopts it", () => {
    const home = scratchHome();
    mkdirSync(join(home, ".ga4-mobile-debugger"));
    expect(locateDataDir({}, home)).toEqual({
      dir: join(home, ".ga4-mobile-debugger"), source: "legacy_default",
      target: join(home, ".nexus-mobile"), legacyDir: join(home, ".ga4-mobile-debugger"), legacyLeftOver: false,
    });
  });

  test("both present: the new one is used and the old one is reported as left over", () => {
    const home = scratchHome();
    mkdirSync(join(home, ".ga4-mobile-debugger"));
    mkdirSync(join(home, ".nexus-mobile"));
    expect(locateDataDir({}, home)).toMatchObject({ dir: join(home, ".nexus-mobile"), source: "default", legacyLeftOver: true });
  });

  test("an old path that is a symlink is still found (the agent then refuses it)", () => {
    const home = scratchHome();
    symlinkSync(scratchHome(), join(home, ".ga4-mobile-debugger"));
    expect(locateDataDir({}, home)).toMatchObject({ source: "legacy_default" });
  });
});

describe("token meta tag", () => {
  test("the new tag is filled and read", () => {
    const html = injectTokenMeta('<meta name="nexus-mobile-agent-token" content="" />', "abc_DEF-1");
    expect(html).toBe('<meta name="nexus-mobile-agent-token" content="abc_DEF-1" />');
    expect(extractTokenMeta(html)).toBe("abc_DEF-1");
  });

  test("a page or UI build from before the upgrade (old tag) is still filled and read", () => {
    const html = injectTokenMeta('<meta name="ga4md-agent-token" content="" />', "abc_DEF-1");
    expect(html).toBe('<meta name="ga4md-agent-token" content="abc_DEF-1" />');
    expect(extractTokenMeta(html)).toBe("abc_DEF-1");
  });

  test("no placeholder is still an error", () => {
    expect(() => injectTokenMeta("<head></head>", "t")).toThrow(/no <meta name="nexus-mobile-agent-token"> placeholder/);
  });
});

describe("protocol names", () => {
  test("subprotocol pairs: the new one, the Milestone 7 one, never mixed", () => {
    expect(pickWsProtocol(["nexus-mobile.v1", "nexus-mobile.token.t1"])).toEqual({ protocol: "nexus-mobile.v1", token: "t1" });
    expect(pickWsProtocol(["ga4md.v1", "ga4md.token.t1"])).toEqual({ protocol: "ga4md.v1", token: "t1" });
    expect(pickWsProtocol(["nexus-mobile.v1", "ga4md.token.t1"])).toBeNull();
    expect(pickWsProtocol(["ga4md.v1", "nexus-mobile.token.t1"])).toBeNull();
    expect(pickWsProtocol(["nexus-mobile.v1"])).toBeNull();
    expect(pickWsProtocol([" ga4md.v1", " ga4md.token.t1", " nexus-mobile.v1", " nexus-mobile.token.t2"])).toEqual({ protocol: "nexus-mobile.v1", token: "t2" });
  });

  test("health names: both are an agent, anything else is not", () => {
    expect(isAgentHealthName("nexus-mobile-agent")).toBe(true);
    expect(isAgentHealthName("ga4-mobile-debugger-agent")).toBe(true);
    expect(isAgentHealthName("something-else")).toBe(false);
    expect(isAgentHealthName(undefined)).toBe(false);
  });

  test("rule files: ga4md.rules is read as nexus-mobile.rules; new rule sets carry the new id", () => {
    expect(RULES_FORMAT).toBe("nexus-mobile.rules");
    expect(defaultRuleSet("com.example.app").format).toBe("nexus-mobile.rules");
    for (const format of ["ga4md.rules", "nexus-mobile.rules"]) {
      const c = checkRuleSet({ ...defaultRuleSet("com.example.app"), format });
      expect(c.ok && c.value.format).toBe("nexus-mobile.rules");
    }
    expect(checkRuleSet({ ...defaultRuleSet("com.example.app"), format: "other.rules" })).toMatchObject({ ok: false, code: "not_a_rule_set" });
  });
});
