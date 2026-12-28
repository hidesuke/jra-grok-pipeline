import { describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { memoryEnv } from "./helpers.ts";

const TEAM = "https://example.cloudflareaccess.com";
const AUD = "test-aud";
const KID = "test-kid";

function b64url(bytes: ArrayBuffer | Uint8Array | string): string {
  const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (const byte of raw) bin += String.fromCharCode(byte);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function makeKeys() {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return { pair, jwk: { ...jwk, kid: KID, alg: "RS256", use: "sig" } };
}

async function signJwt(
  privateKey: CryptoKey,
  payload: Record<string, unknown>,
  header: Record<string, unknown> = { alg: "RS256", kid: KID },
): Promise<string> {
  const encodedHeader = b64url(JSON.stringify(header));
  const encodedPayload = b64url(JSON.stringify(payload));
  const data = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, data);
  return `${encodedHeader}.${encodedPayload}.${b64url(signature)}`;
}

function installCerts(jwk: JsonWebKey & { kid?: string }) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${TEAM}/cdn-cgi/access/certs`) {
      return Response.json({ keys: [jwk] });
    }
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

describe("Access JWT 検証", () => {
  it("正しいサービストークンなら /meetings を通す", async () => {
    const { pair, jwk } = await makeKeys();
    const restore = installCerts(jwk);
    const env = memoryEnv();
    const now = Math.floor(Date.now() / 1000);
    const jwt = await signJwt(pair.privateKey, {
      aud: AUD,
      iss: TEAM,
      exp: now + 600,
      common_name: "dummy-service-token",
    });
    try {
      const response = await worker.fetch(
        new Request("https://example.test/meetings?date=2026-12-27", {
          headers: { "Cf-Access-Jwt-Assertion": jwt },
        }),
        env,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ date: "2026-12-27", meeting: true });
    } finally {
      restore();
    }
  });

  it("email がある JWT は通す", async () => {
    const { pair, jwk } = await makeKeys();
    const restore = installCerts(jwk);
    const env = memoryEnv();
    const now = Math.floor(Date.now() / 1000);
    const jwt = await signJwt(pair.privateKey, {
      aud: [AUD],
      iss: `${TEAM}/`,
      exp: now + 600,
      email: "tester@example.test",
    });
    try {
      const response = await worker.fetch(
        new Request("https://example.test/meetings?date=2026-12-28", {
          headers: { "Cf-Access-Jwt-Assertion": jwt },
        }),
        env,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ date: "2026-12-28", meeting: false });
    } finally {
      restore();
    }
  });

  it("期限切れ、AUD 違い、署名違いは 401", async () => {
    const { pair, jwk } = await makeKeys();
    const other = await makeKeys();
    const restore = installCerts(jwk);
    const env = memoryEnv();
    const now = Math.floor(Date.now() / 1000);
    const expired = await signJwt(pair.privateKey, {
      aud: AUD,
      iss: TEAM,
      exp: now - 10,
      common_name: "dummy-service-token",
    });
    const wrongAud = await signJwt(pair.privateKey, {
      aud: "other-aud",
      iss: TEAM,
      exp: now + 600,
      common_name: "dummy-service-token",
    });
    const badSig = await signJwt(other.pair.privateKey, {
      aud: AUD,
      iss: TEAM,
      exp: now + 600,
      common_name: "dummy-service-token",
    });
    try {
      for (const jwt of [expired, wrongAud, badSig, "not-a-jwt"]) {
        const response = await worker.fetch(
          new Request("https://example.test/races?date=2026-12-27", {
            headers: { "Cf-Access-Jwt-Assertion": jwt },
          }),
          env,
        );
        expect(response.status).toBe(401);
      }
    } finally {
      restore();
    }
  });

  it("許可リストに無い common_name は 401", async () => {
    const { pair, jwk } = await makeKeys();
    const restore = installCerts(jwk);
    const env = memoryEnv({ CF_ACCESS_ALLOWED_SERVICE_TOKENS: "allowed-token" });
    const now = Math.floor(Date.now() / 1000);
    const jwt = await signJwt(pair.privateKey, {
      aud: AUD,
      iss: TEAM,
      exp: now + 600,
      common_name: "other-token",
    });
    try {
      const response = await worker.fetch(
        new Request("https://example.test/jobs?date=2026-12-27", {
          headers: { "Cf-Access-Jwt-Assertion": jwt },
        }),
        env,
      );
      expect(response.status).toBe(401);
    } finally {
      restore();
    }
  });

  it("Access の設定が無いときは 503", async () => {
    const env = memoryEnv({ CF_ACCESS_TEAM_DOMAIN: "", CF_ACCESS_AUD: "" });
    const response = await worker.fetch(new Request("https://example.test/races?date=2026-12-27"), env);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "access_not_configured" });
  });
});
