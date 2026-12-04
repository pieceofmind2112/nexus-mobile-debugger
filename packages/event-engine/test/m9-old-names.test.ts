/**
 * Milestone 9: the Milestone 7 names that Milestone 8 still accepted
 * are gone. Only the `nexus-mobile` names are read. The old names are built
 * from parts so the leftover scan (capture-agent/test/m9-old-names.test.ts)
 * never matches a test. Every home directory here is scratch space.
 */
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { AGENT_HEALTH_NAME, checkRuleSet, defaultRuleSet, pickWsProtocol, RULES_FORMAT } from "../src/protocol.ts";
import { DATA_DIR_NAME, locateDataDir } from "../src/data-dir.ts";
import { ENV_NAMES, envValue } from "../src/env.ts";
import { extractTokenMeta, injectTokenMeta } from "../src/token-meta.ts";

const OLD = ["ga4", "md"].join("");
const OLD_ENV = `${OLD.toUpperCase()}_`;
const OLD_DIR = `.${["ga4", "mobile", "debugger"].join("-")}`;
const scratchHome = () => mkdtempSync(join(tmpdir(), "nexus-mobile-m9-home-"));

describe("environment variables: NEXUS_MOBILE_* only", () => {
  test("the new name is read", () => {
    expect(envValue({ NEXUS_MOBILE_PORT: "4180", [`${OLD_ENV}PORT`]: "4190" }, "PORT")).toBe("4180");
  });

  test("an old-prefix variable alone has no effect, for every variable the tools read", () => {
    for (const n of ENV_NAMES) expect(envValue({ [`${OLD_ENV}${n}`]: "x", PATH: "/bin" }, n)).toBeUndefined();
  });

  test("an empty new value still counts as set", () => {
    expect(envValue({ NEXUS_MOBILE_PORT: "", [`${OLD_ENV}PORT`]: "4190" }, "PORT")).toBe("");
  });

  test("neither set: undefined", () => {
    expect(envValue({ PATH: "/bin" }, "ADB")).toBeUndefined();
  });
});

describe("data directory location (read-only)", () => {
  test("NEXUS_MOBILE_DATA_DIR, else ~/.nexus-mobile; the old variable is ignored", () => {
    const home = scratchHome();
    expect(DATA_DIR_NAME).toBe(".nexus-mobile");
    expect(locateDataDir({ NEXUS_MOBILE_DATA_DIR: "/a" }, home)).toEqual({ dir: "/a", source: "env" });
    expect(locateDataDir({ [`${OLD_ENV}DATA_DIR`]: "/b" }, home)).toEqual({ dir: join(home, ".nexus-mobile"), source: "default" });
    expect(locateDataDir({ NEXUS_MOBILE_DATA_DIR: "" }, home)).toEqual({ dir: join(home, ".nexus-mobile"), source: "default" });
  });

  test("a home holding only the Milestone 7 directory: ~/.nexus-mobile is the one (nothing created by locating it)", () => {
    const home = scratchHome();
    mkdirSync(join(home, OLD_DIR));
    expect(locateDataDir({}, home)).toEqual({ dir: join(home, ".nexus-mobile"), source: "default" });
  });
});

describe("token meta tag", () => {
  test("the tag is filled and read", () => {
    const html = injectTokenMeta('<meta name="nexus-mobile-agent-token" content="" />', "abc_DEF-1");
    expect(html).toBe('<meta name="nexus-mobile-agent-token" content="abc_DEF-1" />');
    expect(extractTokenMeta(html)).toBe("abc_DEF-1");
  });

  test("the Milestone 7 tag is neither read nor filled", () => {
    const old = `<meta name="${OLD}-agent-token" content="abc_DEF-1" />`;
    expect(extractTokenMeta(old)).toBeNull();
    expect(() => injectTokenMeta(`<meta name="${OLD}-agent-token" content="" />`, "t")).toThrow(/no <meta name="nexus-mobile-agent-token"> placeholder/);
  });

  test("no placeholder is an error", () => {
    expect(() => injectTokenMeta("<head></head>", "t")).toThrow(/no <meta name="nexus-mobile-agent-token"> placeholder/);
  });
});

describe("protocol names", () => {
  test("subprotocols: only the nexus-mobile pair; the old pair and mixed pairs are no pair", () => {
    expect(pickWsProtocol(["nexus-mobile.v1", "nexus-mobile.token.t1"])).toEqual({ protocol: "nexus-mobile.v1", token: "t1" });
    expect(pickWsProtocol([" nexus-mobile.v1", " nexus-mobile.token.t2"])).toEqual({ protocol: "nexus-mobile.v1", token: "t2" });
    expect(pickWsProtocol([`${OLD}.v1`, `${OLD}.token.t1`])).toBeNull();
    expect(pickWsProtocol(["nexus-mobile.v1", `${OLD}.token.t1`])).toBeNull();
    expect(pickWsProtocol([`${OLD}.v1`, "nexus-mobile.token.t1"])).toBeNull();
    expect(pickWsProtocol(["nexus-mobile.v1"])).toBeNull();
    expect(pickWsProtocol([`${OLD}.v1`, `${OLD}.token.t1`, "nexus-mobile.v1", "nexus-mobile.token.t2"])).toEqual({ protocol: "nexus-mobile.v1", token: "t2" });
  });

  test("health name", () => {
    expect(AGENT_HEALTH_NAME).toBe("nexus-mobile-agent");
  });

  test("rule files: only nexus-mobile.rules; the Milestone 7 id is not_a_rule_set", () => {
    expect(RULES_FORMAT).toBe("nexus-mobile.rules");
    expect(defaultRuleSet("com.example.app").format).toBe("nexus-mobile.rules");
    const c = checkRuleSet(defaultRuleSet("com.example.app"));
    expect(c.ok && c.value.format).toBe("nexus-mobile.rules");
    for (const format of [`${OLD}.rules`, "other.rules"]) {
      expect(checkRuleSet({ ...defaultRuleSet("com.example.app"), format })).toMatchObject({ ok: false, code: "not_a_rule_set" });
    }
  });
});
