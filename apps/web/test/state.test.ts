import { describe, expect, test } from "vitest";
import { applyMessage, applyMessages, applySync, chooseSession, initialState, type AppState } from "../src/app/state.ts";
import { displayedIds } from "../src/features/live-events/stream.ts";
import { captureInfo, listing, SERIAL, status } from "./fixtures-state.ts";
import { msg, PKG, realEvents, typedVersion } from "./helpers.ts";

const a = realEvents("ses_a", "evt_a");
const b = realEvents("ses_b", "evt_b");

function live(): AppState {
  return applySync(initialState({ packageName: PKG }), {
    devices: listing(),
    capture: status([captureInfo()]),
    sessionId: "ses_a",
    page: { events: [], limit: 1000, offset: 0, order: "desc", total: 0 },
  });
}

describe("applying agent data", () => {
  test("sync selects the connected device and the active capture's session", () => {
    const s = live();
    expect(s.selectedDeviceId).toBe(SERIAL);
    expect(chooseSession(s, null)).toBe("ses_a");
    expect(s.stream.sessionId).toBe("ses_a");
  });

  test("with no capture running, the stream keeps its session, else falls back to the latest stored one", () => {
    const idle = { ...initialState(), devices: listing(), capture: status() };
    expect(chooseSession(idle, "ses_latest")).toBe("ses_latest");
    expect(chooseSession({ ...idle, stream: { ...idle.stream, sessionId: "ses_a" } }, "ses_latest")).toBe("ses_a");
  });

  test("a new capture on the followed device switches the stream, even if its first event beats capture.status", () => {
    let s = applyMessages(live(), a.slice(0, 3).map((e) => msg({ type: "event.created", payload: e })));
    expect(s.stream.byId.size).toBe(3);
    s = applyMessage(s, msg({ type: "event.created", payload: b[0] }));
    expect(s.stream.sessionId).toBe("ses_b");
    expect([...s.stream.byId.keys()]).toEqual([b[0].id]);
    s = applyMessage(s, msg({ type: "capture.status", payload: status([captureInfo({ sessionId: "ses_b" })]) }));
    expect(s.stream.sessionId).toBe("ses_b");
  });

  test("events from another device do not hijack the stream", () => {
    const other = { ...b[0], device: { id: "OTHER" } };
    const s = applyMessage(live(), msg({ type: "event.created", payload: other }));
    expect(s.stream.sessionId).toBe("ses_a");
    expect(s.stream.byId.size).toBe(0);
  });

  test("parser warnings are kept for the displayed session only, without duplicates", () => {
    const w = { id: "diag_1", sessionId: "ses_a", source: "agent" as const, code: "device_disconnected", severity: "warning" as const, message: "gone", rawRecordIds: [], at: "x" };
    let s = applyMessage(live(), msg({ type: "parser.warning", payload: w }));
    s = applyMessage(s, msg({ type: "parser.warning", payload: w }));
    s = applyMessage(s, msg({ type: "parser.warning", payload: { ...w, id: "diag_2", sessionId: "ses_other" } }));
    expect(s.warnings.map((x) => x.id)).toEqual(["diag_1"]);
  });

  test("batched application equals one-by-one application", () => {
    const ms = [
      ...a.slice(0, 10).map((e) => msg({ type: "event.created", payload: e })),
      msg({ type: "event.updated", payload: typedVersion(a[2]) }),
      msg({ type: "event.created", payload: a[2] }),
      msg({ type: "capture.status", payload: status([captureInfo({ counts: { ...captureInfo().counts, events: 10 } })]) }),
      ...a.slice(10).map((e) => msg({ type: "event.created", payload: e })),
      msg({ type: "event.created", payload: b[0] }),
      ...b.slice(1, 4).map((e) => msg({ type: "event.created", payload: e })),
    ];
    const batched = applyMessages(live(), ms);
    const single = ms.reduce(applyMessage, live());
    expect(displayedIds(batched.stream)).toEqual(displayedIds(single.stream));
    expect([...batched.stream.byId.values()]).toEqual([...single.stream.byId.values()]);
    expect(batched.stream.sessionId).toBe("ses_b");
  });

  test("reconnect: REST snapshot then the buffered messages gives every persisted event exactly once", () => {
    // The page saw events 0-9 live, then lost its socket. Meanwhile 10-21 were stored.
    const before = applyMessages(live(), a.slice(0, 10).map((e) => msg({ type: "event.created", payload: e })));
    // On reconnect: messages for 20-25 arrive while REST returns 0-21 (newest first).
    const buffered = a.slice(20).map((e) => msg({ type: "event.created", payload: e }));
    const page = { events: a.slice(0, 22).reverse(), limit: 1000, offset: 0, order: "desc" as const, total: 22 };
    const after = applyMessages(applySync(before, { devices: listing(), capture: status([captureInfo()]), sessionId: "ses_a", page }), buffered);
    expect(displayedIds(after.stream)).toEqual([...a].reverse().map((e) => e.id));
    expect(after.stream.byId.size).toBe(26);
  });
});
