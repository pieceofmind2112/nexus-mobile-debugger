/**
 * Milestone 5 redaction additions: the user_id rule, iOS gmp_app_ids keeping
 * their platform word, and the iOS NSDictionary form of ga_session_id. The
 * line shapes are the ones in the real fixtures; the identifier values here
 * are made up.
 */
import { describe, expect, test } from "vitest";
import { createRedactor } from "../src/redact.ts";

describe("redaction (Milestone 5 rules)", () => {
  test("an iOS gmp_app_id stays an iOS one; Android stays Android", () => {
    const r = createRedactor();
    expect(r.text("app 1:123456789012:ios:abcdef0123456789 and 1:123456789012:android:0123456789abcdef")).toBe(
      "app 1:000000000001:ios:0000000000000001 and 1:000000000002:android:0000000000000002",
    );
    expect(r.counts.gmp_app_id).toBe(2);
  });

  test("the iOS ga_session_id (_sid) form is replaced, consistently", () => {
    const r = createRedactor();
    const a = r.text("    ga_session_id (_sid) = 1796322111;");
    const b = r.text("    ga_session_id (_sid) = 1796322111;");
    expect(a).toBe("    ga_session_id (_sid) = 1000000001;");
    expect(b).toBe(a);
    expect(r.text("    ga_session_number (_sno) = 12;")).toBe("    ga_session_number (_sno) = 12;");
  });

  test("user_id: non-UUID values are replaced on iOS and Android; empty and already-redacted values are left", () => {
    const r = createRedactor();
    expect(r.text("    user_id = member-8812;")).toBe("    user_id = REDACTED-USER-1;");
    expect(r.text("Bundle[{user_id=member-8812, _o=app}]")).toBe("Bundle[{user_id=REDACTED-USER-1, _o=app}]");
    expect(r.text("    user_id = ;")).toBe("    user_id = ;");
    // A UUID is handled by the uuid rule first, and its replacement is not counted twice.
    expect(r.text("    user_id = 3F2504E0-4F89-41D3-9A0C-0305E82C3301;")).toBe("    user_id = 00000000-0000-4000-8000-000000000001;");
    expect(r.counts).toMatchObject({ user_id: 2, uuid: 1 });
    expect(r.userId("member-8812")).toBe("REDACTED-USER-1");
  });

  test("an iPhone UDID is replaced when registered as the device serial", () => {
    const r = createRedactor();
    r.addSerial("00008140-000A11B22C33D44E");
    expect(r.text("idevicesyslog -u 00008140-000A11B22C33D44E")).toBe("idevicesyslog -u REDACTED-DEVICE-1");
  });
});
