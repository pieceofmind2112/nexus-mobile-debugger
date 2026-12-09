/**
 * The Bundle ID / App package dropdown. It was a native <datalist>, which the
 * browser filters by the field's value; the field is pre-filled with the last
 * app, so the dropdown never offered any other recent app. It also offered
 * Android packages for an iPhone and bundle IDs for an Android phone.
 */
import { describe, expect, test } from "vitest";
import { appSuggestions } from "../src/features/devices/app-suggestions.ts";

const recent = ["com.chickfila.play", "com.example.shop", "com.example.ios-app", "com.example.my_app"];

describe("appSuggestions", () => {
  test("opened from the toggle, every recent app is offered whatever the field holds", () => {
    expect(appSuggestions(recent, "android", null)).toEqual(["com.chickfila.play", "com.example.shop", "com.example.my_app"]);
  });

  test("while typing, only apps containing the text are offered (case ignored)", () => {
    expect(appSuggestions(recent, "android", "EXAMPLE")).toEqual(["com.example.shop", "com.example.my_app"]);
    expect(appSuggestions(recent, "android", "nothing")).toEqual([]);
  });

  test("an empty or blank query offers everything", () => {
    expect(appSuggestions(recent, "android", "  ")).toEqual(appSuggestions(recent, "android", null));
  });

  test("only apps valid for the platform: no `_` for an iPhone, no `-` for Android", () => {
    expect(appSuggestions(recent, "ios", null)).toEqual(["com.chickfila.play", "com.example.shop", "com.example.ios-app"]);
    expect(appSuggestions(recent, "android", null)).not.toContain("com.example.ios-app");
  });

  test("duplicates and blanks are dropped, order is kept", () => {
    expect(appSuggestions([" com.a.b", "com.a.b", "", "com.c.d"], "android", null)).toEqual(["com.a.b", "com.c.d"]);
  });
});
