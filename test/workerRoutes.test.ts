import { describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import { memoryEnv } from "./helpers.ts";

const TEAM = "https://example.cloudflareaccess.com";
const KID = "route-kid";

function b64url(bytes: ArrayBuffer | Uint8Array | string): string {
  const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (const byte of raw) bin += String.fromCharCode(byte);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function signedRequestAuth(): Promise<{ jwt: string; jwk: JsonWebKey & { kid: string } }> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const header = b64url(JSON.stringify({ alg: "RS256", kid: KID }));
  const now = Math.floor(Date.now() / 1000);
  const payload = b64url(
    JSON.stringify({
      aud: "test-aud",
      iss: TEAM,
      exp: now + 600,
      email: "tester@example.test",
    }),
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    pair.privateKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  const jwk = { ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey), kid: KID, alg: "RS256" };
  return { jwt: `${header}.${payload}.${b64url(signature)}`, jwk };
}

describe("入口の分岐", () => {
  it("JWT が無い /grok-enabled は 401", async () => {
    const response = await worker.fetch(new Request("https://example.test/grok-enabled"), memoryEnv());
    expect(response.status).toBe(401);
  });

  it("未知のパスは 404", async () => {
    const { jwt, jwk } = await signedRequestAuth();
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === `${TEAM}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    try {
      const response = await worker.fetch(
        new Request("https://example.test/no-such", { headers: { "Cf-Access-Jwt-Assertion": jwt } }),
        memoryEnv(),
      );
      expect(response.status).toBe(404);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("PUT /grok-enabled と POST /kick が動く", async () => {
    const env = memoryEnv({
      GROK_DATA_WEBHOOK_URL: "https://example.test/data",
      GROK_DATA_WEBHOOK_KEY: "data-key",
    });
    const { jwt, jwk } = await signedRequestAuth();
    const original = globalThis.fetch;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${TEAM}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
      if (url.includes("/data")) return new Response(null, { status: 204 });
      return new Response("unexpected", { status: 500 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const headers = { "Cf-Access-Jwt-Assertion": jwt, "content-type": "application/json" };
      const updated = await worker.fetch(
        new Request("https://example.test/grok-enabled", {
          method: "PUT",
          headers,
          body: JSON.stringify({ grok_enabled: true }),
        }),
        env,
      );
      expect(updated.status).toBe(200);
      expect(await updated.json()).toEqual({ grok_enabled: true });

      const kick = await worker.fetch(
        new Request("https://example.test/kick", {
          method: "POST",
          headers,
          body: JSON.stringify({ date: "2027-01-04" }),
        }),
        env,
      );
      expect(kick.status).toBe(200);
      expect(await kick.json()).toMatchObject({ ok: true, date: "2027-01-04", source: "kick" });
    } finally {
      globalThis.fetch = original;
    }
  });
});
