export interface AccessEnv {
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  CF_ACCESS_ALLOWED_SERVICE_TOKENS?: string;
}

function splitList(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function b64urlToBytes(input: string): Uint8Array {
  const pad = "=".repeat((4 - (input.length % 4)) % 4);
  const b64 = (input + pad).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function configuredAuds(env: AccessEnv): string[] {
  return splitList(env.CF_ACCESS_AUD);
}

function audMatches(payloadAud: string | string[] | undefined, allowed: string[]): boolean {
  if (!payloadAud || allowed.length === 0) return false;
  const presented = Array.isArray(payloadAud) ? payloadAud : [payloadAud];
  return allowed.some((aud) => presented.includes(aud));
}

function getAccessJwt(req: Request): string | null {
  const header = req.headers.get("Cf-Access-Jwt-Assertion");
  return header?.trim() || null;
}

interface AccessIdentity {
  email?: string;
  commonName?: string;
}

async function verifyAccessJwt(token: string, env: AccessEnv): Promise<AccessIdentity | null> {
  const team = env.CF_ACCESS_TEAM_DOMAIN?.replace(/\/$/, "");
  const allowedAuds = configuredAuds(env);
  if (!team || allowedAuds.length === 0) return null;

  const parts = token.split(".");
  if (parts.length !== 3) return null;

  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string | string[];
    email?: string;
    exp?: number;
    nbf?: number;
    iss?: string;
    common_name?: string;
  };
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0]))) as { alg?: string; kid?: string };
    payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1]))) as typeof payload;
  } catch {
    return null;
  }

  if (header.alg !== "RS256") return null;
  const now = Date.now();
  if (typeof payload.exp === "number" && payload.exp * 1000 < now) return null;
  if (typeof payload.nbf === "number" && payload.nbf * 1000 > now + 60_000) return null;
  if (!audMatches(payload.aud, allowedAuds)) return null;
  if (!payload.iss || payload.iss.replace(/\/$/, "") !== team) return null;

  const certsRes = await fetch(`${team}/cdn-cgi/access/certs`);
  if (!certsRes.ok) return null;
  const certs = (await certsRes.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
  const jwk = certs.keys?.find((key) => key.kid === header.kid);
  if (!jwk) return null;

  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) return null;
  return {
    email: typeof payload.email === "string" ? payload.email : undefined,
    commonName: typeof payload.common_name === "string" ? payload.common_name : undefined,
  };
}

function serviceTokenAllowed(identity: AccessIdentity, env: AccessEnv): boolean {
  const allowed = splitList(env.CF_ACCESS_ALLOWED_SERVICE_TOKENS);
  if (allowed.length === 0) return Boolean(identity.commonName?.trim());
  const name = identity.commonName?.trim().toLowerCase() ?? "";
  return allowed.some((item) => item.toLowerCase() === name);
}

/**
 * /baba 系以外の入口。Access の JWT が無い、または検証に失敗したら拒否する。
 * サービストークンは email が無く common_name がある JWT として扱う。
 */
export async function authorizeAccess(req: Request, env: AccessEnv): Promise<Response | null> {
  if (!env.CF_ACCESS_TEAM_DOMAIN?.trim() || configuredAuds(env).length === 0) {
    return Response.json(
      { error: "access_not_configured", message: "CF_ACCESS_TEAM_DOMAIN と CF_ACCESS_AUD を設定してください" },
      { status: 503 },
    );
  }
  const jwt = getAccessJwt(req);
  if (!jwt) {
    return new Response("Unauthorized\n", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  }
  const identity = await verifyAccessJwt(jwt, env);
  if (!identity) {
    return new Response("Unauthorized\n", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  }
  if (identity.email) return null;
  if (serviceTokenAllowed(identity, env)) return null;
  return new Response("Unauthorized\n", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
}
