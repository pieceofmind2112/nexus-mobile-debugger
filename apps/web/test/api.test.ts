/** The REST client: validation, exact JSON where it matters, raw import bodies, 204s and errors. */
import { describe, expect, test } from "vitest";
import { ApiError, createApi } from "../src/lib/api.ts";
import { realEvents, realEvidence } from "./helpers.ts";

function fakeFetch(respond: (url: string, init: RequestInit) => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond(String(url), init ?? {});
  }) as typeof fetch;
  return { f, calls };
}

/** The event with its keys in reverse order: valid, but not the schema's key order. */
function reversedKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reversedKeys);
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversedKeys(x)]));
  return v;
}

describe("api client", () => {
  const e = realEvents()[4];

  test("event detail keeps the agent's JSON exactly (key order included) once it validates", async () => {
    const body = { event: reversedKeys(e), evidence: realEvidence(e) };
    const { f } = fakeFetch(() => Response.json(body));
    const r = await createApi("t", f).eventDetail(e.id);
    expect(JSON.stringify(r.event)).toBe(JSON.stringify(body.event));
    expect(JSON.stringify(r.event)).not.toBe(JSON.stringify(e));
  });

  test("other reads return the validated value; an invalid response is refused", async () => {
    const { f } = fakeFetch(() => Response.json({ event: { ...e, parameters: "nope" }, evidence: [] }));
    await expect(createApi("t", f).eventDetail(e.id)).rejects.toMatchObject({ code: "invalid_response" });
  });

  test("import sends the picked file's text unchanged, as JSON, with the token", async () => {
    const text = '{ "format" :"nexus-mobile.session",\n "x": 1 }';
    const { f, calls } = fakeFetch(() => Response.json({ error: { code: "invalid_export", message: "bad", details: { issues: ["a"] } } }, { status: 400 }));
    const err = await createApi("tok", f).importSession(text, true).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: "invalid_export", details: { issues: ["a"] } });
    expect(calls[0].url).toBe("/api/sessions/import?as=copy");
    expect(calls[0].init.body).toBe(text);
    expect(calls[0].init.headers).toMatchObject({ authorization: "Bearer tok", "content-type": "application/json" });
  });

  test("delete: 204 resolves; 409 carries the agent's code; ids are encoded into the path", async () => {
    const { f, calls } = fakeFetch((url) =>
      url.includes("busy") ? Response.json({ error: { code: "session_active", message: "stop first" } }, { status: 409 }) : new Response(null, { status: 204 }),
    );
    const api = createApi("t", f);
    await expect(api.deleteSession("ses_a/../b")).resolves.toBeUndefined();
    expect(calls[0].url).toBe("/api/sessions/ses_a%2F..%2Fb");
    expect(calls[0].init.method).toBe("DELETE");
    expect(calls[0].init.body).toBeUndefined();
    await expect(api.deleteSession("ses_busy")).rejects.toMatchObject({ status: 409, code: "session_active" });
  });
});
