/**
 * iOS device discovery over USB, and readers for devicectl's JSON output
 * (jsonVersion 2, devicectl 397.28; shapes copied from the real iPhone 16 Pro).
 */
import type { DeviceInfo, DevicectlAvailability, IosListing } from "@nexus-mobile/event-engine";
import { iosCmd, type IosToolbox } from "./tools.ts";

const UDID_LINE = /^[0-9A-Fa-f-]{20,64}$/;

/** `idevice_id -l` prints one UDID per line (USB devices only; network devices need -n). */
export function parseUdids(stdout: string): string[] {
  return stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => UDID_LINE.test(l));
}

export interface DevicectlDevice {
  identifier: string;
  udid: string | null;
  pairingState: string | null;
  developerModeStatus: string | null;
  marketingName: string | null;
  productType: string | null;
  osVersion: string | null;
  transportType: string | null;
}

/** `devicectl list devices` JSON -> devices. */
export function parseDevicectlDevices(json: unknown): DevicectlDevice[] {
  const list = (json as { result?: { devices?: unknown } } | null)?.result?.devices;
  if (!Array.isArray(list)) return [];
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return list.flatMap((d) => {
    const x = d as Record<string, Record<string, unknown> | undefined> & { identifier?: unknown };
    if (typeof x.identifier !== "string") return [];
    return [{
      identifier: x.identifier,
      udid: str(x.hardwareProperties?.udid),
      pairingState: str(x.connectionProperties?.pairingState),
      developerModeStatus: str(x.deviceProperties?.developerModeStatus),
      marketingName: str(x.hardwareProperties?.marketingName),
      productType: str(x.hardwareProperties?.productType),
      osVersion: str(x.deviceProperties?.osVersionNumber),
      transportType: str(x.connectionProperties?.transportType),
    }];
  });
}

export interface InstalledApp {
  bundleId: string;
  name: string | null;
  version: string | null;
  bundleVersion: string | null;
  /** `file:///private/var/containers/Bundle/Application/<uuid>/X.app/` */
  url: string;
  builtByDeveloper: boolean | null;
}

/** `devicectl device info apps --include-all-apps` JSON -> apps. */
export function parseDevicectlApps(json: unknown): InstalledApp[] {
  const list = (json as { result?: { apps?: unknown } } | null)?.result?.apps;
  if (!Array.isArray(list)) return [];
  return list.flatMap((a) => {
    const x = a as Record<string, unknown>;
    if (typeof x.bundleIdentifier !== "string" || typeof x.url !== "string") return [];
    return [{
      bundleId: x.bundleIdentifier,
      name: typeof x.name === "string" ? x.name : null,
      version: typeof x.version === "string" ? x.version : null,
      bundleVersion: typeof x.bundleVersion === "string" ? x.bundleVersion : null,
      url: x.url,
      builtByDeveloper: typeof x.builtByDeveloper === "boolean" ? x.builtByDeveloper : null,
    }];
  });
}

/** `devicectl device info processes` JSON -> pid -> executable URL. */
export function parseDevicectlProcesses(json: unknown): Map<number, string> {
  const list = (json as { result?: { runningProcesses?: unknown } } | null)?.result?.runningProcesses;
  const out = new Map<number, string>();
  if (!Array.isArray(list)) return out;
  for (const p of list) {
    const x = p as Record<string, unknown>;
    if (typeof x.processIdentifier === "number" && typeof x.executable === "string") out.set(x.processIdentifier, x.executable);
  }
  return out;
}

/** The app whose bundle folder contains `executable` (both are file:// URLs as devicectl prints them). */
export function appForExecutable(executable: string, apps: readonly InstalledApp[]): InstalledApp | null {
  const norm = (u: string) => (u.endsWith("/") ? u : `${u}/`);
  return apps.find((a) => executable.startsWith(norm(a.url))) ?? null;
}

/**
 * The pid and executable of the process `devicectl device process launch`
 * started. Searched by key anywhere under `result`, because only the fields,
 * not their nesting, are documented by the spike (§3.3 Q1).
 */
export function parseLaunchResult(json: unknown): { pid: number | null; executable: string | null; pidPath: string | null } {
  let pid: number | null = null;
  let executable: string | null = null;
  let pidPath: string | null = null;
  const stack: Array<{ v: unknown; path: string }> = [{ v: (json as { result?: unknown } | null)?.result, path: "result" }];
  while (stack.length > 0 && (pid === null || executable === null)) {
    const { v, path } = stack.pop()!;
    if (v === null || typeof v !== "object") continue;
    for (const [k, x] of Object.entries(v)) {
      if (k === "processIdentifier" && typeof x === "number" && pid === null) {
        pid = x;
        pidPath = `${path}.${k}`;
      } else if (k === "executable" && typeof x === "string" && executable === null) executable = x;
      else if (typeof x === "object") stack.push({ v: x, path: `${path}.${k}` });
    }
  }
  return { pid, executable, pidPath };
}

export type Trust = NonNullable<DeviceInfo["ios"]>["trust"];

/** `idevicepair -u <udid> validate`: "SUCCESS: Validated pairing with device <udid>" (exit 0) when trusted. */
export function trustFrom(r: { stdout: string; stderr: string; code: number | null }): { trust: Trust; detail: string } {
  const detail = (r.stdout + r.stderr).trim().split(/\r?\n/).filter(Boolean).join(" ") || `exit ${r.code}`;
  if (r.code === 0 && r.stdout.trim().startsWith("SUCCESS")) return { trust: "trusted", detail };
  if (r.code === null) return { trust: "unknown", detail };
  return { trust: "not_trusted", detail };
}

export interface IosDeviceListing {
  ios: IosListing;
  devices: DeviceInfo[];
  /** devicectl data per UDID, for the capture. */
  devicectl: Map<string, DevicectlDevice>;
}

/** Cheap fingerprint for the 2 s WebSocket poll: the USB UDIDs and whether each is trusted. */
export async function iosSignature(tb: IosToolbox): Promise<string> {
  const ids = await tb.run("idevice_id", iosCmd.listUdids(), { timeoutMs: 5_000 });
  if (ids.code === null) return "ios:tools_missing";
  const udids = parseUdids(ids.stdout);
  const trust = await Promise.all(udids.map(async (u) => trustFrom(await tb.run("idevicepair", iosCmd.validatePairing(u), { timeoutMs: 5_000 })).trust));
  return `ios:${udids.map((u, i) => `${u}=${trust[i]}`).join(",")}`;
}

/** Re-locates the tools on each call, so installing them while the agent runs works. */
export async function listIosDevices(tb: IosToolbox): Promise<IosDeviceListing> {
  const tools = await tb.tools();
  const devicectlAvail: DevicectlAvailability = await tb.devicectlAvailability();
  const base = { tools, devicectl: devicectlAvail };
  if (!tools.ideviceId || !tools.idevicepair || !tools.idevicesyslog) {
    return {
      ios: {
        status: "tools_missing", ...base,
        message: "libimobiledevice was not found (idevice_id, idevicepair, idevicesyslog). Install it with: brew install libimobiledevice, or set NEXUS_MOBILE_IDEVICE_DIR.",
      },
      devices: [],
      devicectl: new Map(),
    };
  }
  const ids = await tb.run("idevice_id", iosCmd.listUdids(), { timeoutMs: 5_000 });
  if (ids.code !== 0) {
    return { ios: { status: "error", ...base, message: `idevice_id -l failed: ${(ids.stderr || ids.stdout).trim() || `exit ${ids.code}`}` }, devices: [], devicectl: new Map() };
  }
  const udids = parseUdids(ids.stdout);
  const byUdid = new Map<string, DevicectlDevice>();
  if (devicectlAvail.available && udids.length > 0) {
    const r = await tb.devicectl(iosCmd.listDevices(), { timeoutMs: 15_000 });
    for (const d of parseDevicectlDevices(r.json)) if (d.udid) byUdid.set(d.udid, d);
  }
  const devices: DeviceInfo[] = [];
  for (const udid of udids) {
    const { trust, detail } = trustFrom(await tb.run("idevicepair", iosCmd.validatePairing(udid), { timeoutMs: 5_000 }));
    const dc = byUdid.get(udid) ?? null;
    const info: DeviceInfo = {
      id: udid,
      platform: "ios",
      state: trust === "trusted" ? "connected" : trust === "not_trusted" ? "unauthorized" : "unknown",
      rawState: detail,
      ios: {
        trust, trustDetail: detail,
        developerMode: dc?.developerModeStatus === "enabled" ? "enabled" : dc?.developerModeStatus === "disabled" ? "disabled" : "unknown",
        devicectlId: dc?.identifier ?? null,
        pairingState: dc?.pairingState ?? null,
      },
    };
    if (trust === "trusted") {
      const [type, ver] = await Promise.all([
        tb.run("ideviceinfo", iosCmd.deviceInfoKey(udid, "ProductType"), { timeoutMs: 5_000 }),
        tb.run("ideviceinfo", iosCmd.deviceInfoKey(udid, "ProductVersion"), { timeoutMs: 5_000 }),
      ]);
      const productType = type.code === 0 ? type.stdout.trim() : "";
      const version = ver.code === 0 ? ver.stdout.trim() : "";
      if (dc?.marketingName || productType) info.model = dc?.marketingName ? `${dc.marketingName}${productType ? ` (${productType})` : ""}` : productType;
      if (version) info.osVersion = `iOS ${version}`;
    } else if (dc) {
      if (dc.marketingName) info.model = dc.marketingName;
      if (dc.osVersion) info.osVersion = `iOS ${dc.osVersion}`;
    }
    devices.push(info);
  }
  const message =
    devices.length === 0
      ? "No iPhone found over USB. Connect it with a cable, unlock it, and tap Trust if it asks."
      : devices.some((d) => d.state !== "connected")
        ? "An iPhone is not trusted: unlock it and tap Trust on “Trust This Computer?”."
        : undefined;
  return { ios: { status: devices.length === 0 ? "no_device" : "ok", ...base, ...(message ? { message } : {}) }, devices, devicectl: byUdid };
}
