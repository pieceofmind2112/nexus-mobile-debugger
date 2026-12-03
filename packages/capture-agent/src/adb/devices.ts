import type { DeviceInfo } from "@ga4md/event-engine";
import { cmd, locateAdb, type Adb } from "./adb.ts";

export interface AdbDeviceLine {
  serial: string;
  rawState: string;
  state: DeviceInfo["state"];
  attrs: Record<string, string>;
}

/**
 * Parses `adb devices -l`. Real output from the Galaxy:
 *   List of devices attached
 *   R5CR206FTHB            device usb:34603008X product:o1quew model:SM_G991U1 device:o1q transport_id:1
 * The state word is `device` once authorized; adb prints `unauthorized` until
 * the RSA prompt is accepted and `offline` when the transport is not usable.
 */
export function parseAdbDevices(stdout: string): AdbDeviceLine[] {
  const out: AdbDeviceLine[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (line === "" || line.startsWith("List of devices") || line.startsWith("*")) continue;
    // State can be multi-word ("no permissions (…)"); attributes are key:value.
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const stateWords: string[] = [];
    const attrs: Record<string, string> = {};
    for (const p of parts.slice(1)) {
      const kv = /^([a-z_]+):(.*)$/.exec(p);
      if (kv && stateWords.length > 0) attrs[kv[1]] = kv[2];
      else if (Object.keys(attrs).length === 0) stateWords.push(p);
    }
    const rawState = stateWords.join(" ");
    out.push({ serial, rawState, state: mapState(rawState), attrs });
  }
  return out;
}

function mapState(raw: string): DeviceInfo["state"] {
  if (raw === "device") return "connected";
  if (raw === "unauthorized") return "unauthorized";
  if (raw === "offline") return "offline";
  return "unknown";
}

export type AdbAvailability =
  | { available: true; path: string; version: string }
  | { available: false; error: string };

export type DeviceListStatus = "adb_missing" | "adb_error" | "no_device" | "ok";

export interface DeviceListing {
  status: DeviceListStatus;
  adb: AdbAvailability;
  devices: DeviceInfo[];
  message?: string;
}

/** Re-locates adb on each call, so installing adb while the agent runs works. */
export async function listAndroidDevices(makeAdb: (path: string) => Adb, findAdb: () => string | null = () => locateAdb()): Promise<DeviceListing> {
  const path = findAdb();
  if (!path) {
    return {
      status: "adb_missing",
      adb: { available: false, error: "adb not found" },
      devices: [],
      message: "adb was not found. Install Android platform-tools (brew install --cask android-platform-tools) or set GA4MD_ADB to the adb path.",
    };
  }
  const adb = makeAdb(path);
  const ver = await adb.run(cmd.version(), { timeoutMs: 5_000 });
  const version = /Android Debug Bridge version (\S+)/.exec(ver.stdout)?.[1] ?? "unknown";
  const res = await adb.run(cmd.devices(), { timeoutMs: 10_000 });
  if (res.code !== 0) {
    return { status: "adb_error", adb: { available: true, path, version }, devices: [], message: `adb devices failed: ${res.stderr.trim() || `exit ${res.code}`}` };
  }
  const lines = parseAdbDevices(res.stdout);
  const devices: DeviceInfo[] = [];
  for (const l of lines) {
    const info: DeviceInfo = { id: l.serial, platform: "android", state: l.state, rawState: l.rawState };
    if (l.attrs.model) info.model = l.attrs.model;
    if (l.state === "connected") {
      const [model, os] = await Promise.all([
        adb.run(cmd.getprop(l.serial, "ro.product.model"), { timeoutMs: 5_000 }),
        adb.run(cmd.getprop(l.serial, "ro.build.version.release"), { timeoutMs: 5_000 }),
      ]);
      if (model.code === 0 && model.stdout.trim()) info.model = model.stdout.trim();
      if (os.code === 0 && os.stdout.trim()) info.osVersion = `Android ${os.stdout.trim()}`;
    }
    devices.push(info);
  }
  const message =
    devices.length === 0
      ? "No Android device found. Connect it over USB and enable USB debugging."
      : devices.some((d) => d.state === "unauthorized")
        ? "A device is unauthorized: unlock it and accept the 'Allow USB debugging?' prompt."
        : undefined;
  return { status: devices.length === 0 ? "no_device" : "ok", adb: { available: true, path, version }, devices, ...(message ? { message } : {}) };
}
