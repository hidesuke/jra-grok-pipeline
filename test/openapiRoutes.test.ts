import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

function implementedRoutes(source: string): string[] {
  const start = source.indexOf("async function handleFetch");
  const end = source.indexOf("/** 手動実行の対象レース");
  const body = source.slice(start, end);
  const routes = new Set<string>();

  const babaLatest = body.slice(body.indexOf('path === "/baba/latest"'), body.indexOf('path === "/baba"'));
  if (babaLatest.includes('req.method === "OPTIONS"')) routes.add("OPTIONS /baba/latest");
  if (babaLatest.includes('req.method !== "GET"') && babaLatest.includes('req.method !== "HEAD"')) {
    routes.add("GET /baba/latest");
    routes.add("HEAD /baba/latest");
  }

  const baba = body.slice(body.indexOf('if (path === "/baba")'), body.indexOf("if (!isBabaPath(path))"));
  if (baba.includes('req.method !== "GET"') && baba.includes('req.method !== "HEAD"')) {
    routes.add("GET /baba");
    routes.add("HEAD /baba");
  }

  const pathMethod = /path === "(\/[^"]+)" && (?:req\.method === "([A-Z]+)"|\(([^)]+)\))/g;
  for (const match of body.matchAll(pathMethod)) {
    const path = match[1];
    if (path === "/baba" || path === "/baba/latest") continue;
    if (match[2]) {
      routes.add(`${match[2]} ${path}`);
      continue;
    }
    for (const method of match[3]?.matchAll(/req\.method === "([A-Z]+)"/g) ?? []) {
      routes.add(`${method[1]} ${path}`);
    }
  }

  return [...routes].sort();
}

function documentedRoutes(openapi: unknown): string[] {
  if (!openapi || typeof openapi !== "object") return [];
  const paths = (openapi as { paths?: Record<string, Record<string, unknown>> }).paths ?? {};
  const routes: string[] = [];
  for (const [path, item] of Object.entries(paths)) {
    for (const method of HTTP_METHODS) {
      if (item[method]) routes.push(`${method.toUpperCase()} ${path}`);
    }
  }
  return routes.sort();
}

describe("OpenAPI とルーティング", () => {
  it("src のパスとメソッドが docs/openapi.yaml にすべてある", () => {
    const source = readFileSync(new URL("../src/index.ts", import.meta.url).pathname, "utf8");
    const openapi = parse(readFileSync(new URL("../docs/openapi.yaml", import.meta.url).pathname, "utf8"));
    const implemented = implementedRoutes(source);
    const documented = new Set(documentedRoutes(openapi));

    expect(implemented.length).toBeGreaterThan(0);
    expect(implemented.filter((route) => !documented.has(route))).toEqual([]);
  });
});
