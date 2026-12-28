#!/usr/bin/env node
/**
 * docs/openapi.yaml から JavaScript を使わない静的 HTML を生成する。
 * 同じ入力なら同じバイト列を出す。生成日時は入れない。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { marked, Renderer } from "marked";
import { parse } from "yaml";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SPEC_PATH = join(ROOT, "docs/openapi.yaml");
const OUT_PATH = join(ROOT, "docs/api.html");
const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const MAX_SCHEMA_DEPTH = 4;

const markdownRenderer = new Renderer();
markdownRenderer.html = (token) => {
  const text = typeof token === "string" ? token : token?.text ?? "";
  return escapeHtml(text);
};

export function renderApiHtml(spec) {
  if (!spec || typeof spec !== "object") {
    throw new Error("OpenAPI 文書を読めませんでした");
  }

  const info = spec.info ?? {};
  const title = String(info.title ?? "API");
  const version = info.version != null ? String(info.version) : "";
  const summary = info.summary != null ? String(info.summary) : "";
  const operations = collectOperations(spec.paths, "path");
  const webhooks = collectOperations(spec.webhooks, "webhook");

  const parts = [];
  parts.push("<!DOCTYPE html>");
  parts.push('<html lang="ja">');
  parts.push("<head>");
  parts.push('<meta charset="utf-8">');
  parts.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
  parts.push(`<title>${escapeHtml(title)}${version ? ` ${escapeHtml(version)}` : ""}</title>`);
  parts.push("<style>");
  parts.push(CSS);
  parts.push("</style>");
  parts.push("</head>");
  parts.push("<body>");
  parts.push('<a class="skip" href="#content">本文へ</a>');
  parts.push('<header class="hero">');
  parts.push(`<h1>${escapeHtml(title)}</h1>`);
  if (version) parts.push(`<p class="version">版 ${escapeHtml(version)}</p>`);
  if (summary) parts.push(`<p class="summary">${escapeHtml(summary)}</p>`);
  if (info.description) parts.push(`<div class="md">${renderMarkdown(info.description)}</div>`);
  parts.push(renderServers(spec.servers));
  parts.push("</header>");

  parts.push('<nav class="toc" aria-label="目次">');
  parts.push("<h2>目次</h2>");
  parts.push("<ul>");
  parts.push('<li><a href="#auth">認証方式</a></li>');
  if (operations.length) {
    parts.push("<li>エンドポイント<ul>");
    for (const op of operations) {
      parts.push(
        `<li><a href="#${escapeHtml(op.id)}"><span class="badge badge-${escapeHtml(op.method)}">${escapeHtml(op.method.toUpperCase())}</span> <code>${escapeHtml(op.path)}</code></a></li>`,
      );
    }
    parts.push("</ul></li>");
  }
  if (webhooks.length) {
    parts.push("<li>Webhook<ul>");
    for (const op of webhooks) {
      parts.push(
        `<li><a href="#${escapeHtml(op.id)}"><span class="badge badge-${escapeHtml(op.method)}">${escapeHtml(op.method.toUpperCase())}</span> <code>${escapeHtml(op.path)}</code></a></li>`,
      );
    }
    parts.push("</ul></li>");
  }
  parts.push("</ul>");
  parts.push("</nav>");

  parts.push('<main id="content">');
  parts.push(renderSecuritySchemes(spec));
  if (operations.length) {
    parts.push("<section>");
    parts.push("<h2>エンドポイント</h2>");
    for (const op of operations) parts.push(renderOperation(spec, op));
    parts.push("</section>");
  }
  if (webhooks.length) {
    parts.push("<section>");
    parts.push("<h2>Webhook</h2>");
    for (const op of webhooks) parts.push(renderOperation(spec, op));
    parts.push("</section>");
  }
  parts.push("</main>");
  parts.push("</body>");
  parts.push("</html>");
  return `${parts.filter((part) => part !== "").join("\n")}\n`;
}

export function buildApiHtml({ specPath = SPEC_PATH, outPath = OUT_PATH, write = true } = {}) {
  const spec = parse(readFileSync(specPath, "utf8"));
  const html = renderApiHtml(spec);
  if (write) writeFileSync(outPath, html);
  return html;
}

function collectOperations(map, kind) {
  if (!map || typeof map !== "object") return [];
  const operations = [];
  for (const [path, item] of Object.entries(map)) {
    if (!item || typeof item !== "object") continue;
    const methods = Object.keys(item).filter((key) => HTTP_METHODS.includes(key));
    for (const method of methods) {
      const operation = item[method];
      if (!operation || typeof operation !== "object") continue;
      operations.push({
        kind,
        path,
        method,
        pathItem: item,
        operation,
        id: operationId(kind, method, path),
      });
    }
  }
  return operations;
}

function operationId(kind, method, path) {
  const slug = `${kind}-${method}-${path}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || `${kind}-${method}`;
}

function renderServers(servers) {
  if (!Array.isArray(servers) || servers.length === 0) return "";
  const rows = servers.map((server) => {
    const url = escapeHtml(server?.url ?? "");
    const description = server?.description ? renderInlineMarkdown(server.description) : "";
    return `<tr><td><code>${url}</code></td><td>${description}</td></tr>`;
  });
  return [
    "<h2>サーバー</h2>",
    '<div class="table-wrap"><table>',
    "<thead><tr><th>URL</th><th>説明</th></tr></thead>",
    `<tbody>${rows.join("")}</tbody>`,
    "</table></div>",
  ].join("\n");
}

function renderSecuritySchemes(spec) {
  const schemes = spec.components?.securitySchemes;
  const parts = ['<section id="auth">', "<h2>認証方式</h2>"];
  parts.push(renderSecurityRequirement(spec, spec.security, "この API の既定"));
  if (!schemes || typeof schemes !== "object" || Object.keys(schemes).length === 0) {
    parts.push("<p>securitySchemes はありません。</p>");
    parts.push("</section>");
    return parts.join("\n");
  }

  const rows = Object.entries(schemes).map(([name, raw]) => {
    const scheme = resolveMaybeRef(spec, raw) ?? {};
    const type = scheme.type ?? "";
    const place = [scheme.in, scheme.name, scheme.scheme].filter(Boolean).join(" / ");
    const description = scheme.description ? renderMarkdown(scheme.description) : "";
    return `<tr><td><code>${escapeHtml(name)}</code></td><td>${escapeHtml(String(type))}</td><td>${escapeHtml(place)}</td><td>${description}</td></tr>`;
  });

  parts.push('<div class="table-wrap"><table>');
  parts.push("<thead><tr><th>名前</th><th>種類</th><th>場所</th><th>説明</th></tr></thead>");
  parts.push(`<tbody>${rows.join("")}</tbody>`);
  parts.push("</table></div>");
  parts.push("</section>");
  return parts.join("\n");
}

function renderOperation(spec, op) {
  const { operation, pathItem } = op;
  const parts = [`<article class="op" id="${escapeHtml(op.id)}">`];
  parts.push('<header class="op-head">');
  parts.push(
    `<h3><span class="badge badge-${escapeHtml(op.method)}">${escapeHtml(op.method.toUpperCase())}</span> <code>${escapeHtml(op.path)}</code></h3>`,
  );
  if (operation.summary) parts.push(`<p class="op-summary">${escapeHtml(String(operation.summary))}</p>`);
  parts.push("</header>");
  if (operation.description) parts.push(`<div class="md">${renderMarkdown(operation.description)}</div>`);
  if (Array.isArray(operation.tags) && operation.tags.length) {
    parts.push(`<p class="tags">タグ: ${operation.tags.map((tag) => `<code>${escapeHtml(String(tag))}</code>`).join(" ")}</p>`);
  }

  const security = Object.prototype.hasOwnProperty.call(operation, "security")
    ? operation.security
    : spec.security;
  parts.push(renderSecurityRequirement(spec, security, "認証"));

  const parameters = mergeParameters(spec, pathItem.parameters, operation.parameters);
  parts.push(renderParameters(spec, parameters));
  parts.push(renderRequestBody(spec, operation.requestBody));
  parts.push(renderResponses(spec, operation.responses));
  parts.push("</article>");
  return parts.join("\n");
}

function renderSecurityRequirement(spec, security, heading) {
  if (security == null) return `<p class="auth"><strong>${escapeHtml(heading)}:</strong> 記載なし</p>`;
  if (!Array.isArray(security) || security.length === 0) {
    return `<p class="auth"><strong>${escapeHtml(heading)}:</strong> なし</p>`;
  }
  const alternatives = security.map((requirement) => {
    if (!requirement || typeof requirement !== "object" || Object.keys(requirement).length === 0) {
      return "なし";
    }
    return Object.keys(requirement)
      .map((name) => `<code>${escapeHtml(name)}</code>`)
      .join(" かつ ");
  });
  return `<p class="auth"><strong>${escapeHtml(heading)}:</strong> ${alternatives.join(" 、または ")}</p>`;
}

function mergeParameters(spec, pathParams, opParams) {
  const merged = [];
  const seen = new Set();
  for (const list of [pathParams, opParams]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const param = resolveMaybeRef(spec, raw);
      if (!param || typeof param !== "object") continue;
      const key = `${param.in ?? ""}:${param.name ?? ""}`;
      if (seen.has(key)) {
        const index = merged.findIndex((item) => `${item.in ?? ""}:${item.name ?? ""}` === key);
        if (index >= 0) merged[index] = param;
        continue;
      }
      seen.add(key);
      merged.push(param);
    }
  }
  return merged;
}

function renderParameters(spec, parameters) {
  if (!parameters.length) return "";
  const rows = parameters.map((param) => {
    const required = param.required ? '<span class="req">必須</span>' : "任意";
    const type = schemaTypeLabel(spec, param.schema, 0, new Set());
    const description = [
      param.description ? renderMarkdown(param.description) : "",
      schemaNotes(spec, param.schema),
    ]
      .filter(Boolean)
      .join("");
    return `<tr><td><code>${escapeHtml(String(param.name ?? ""))}</code></td><td>${escapeHtml(String(param.in ?? ""))}</td><td>${required}</td><td>${type}</td><td>${description}</td></tr>`;
  });
  return [
    "<h4>パラメータ</h4>",
    '<div class="table-wrap"><table>',
    "<thead><tr><th>名前</th><th>場所</th><th>必須</th><th>型</th><th>説明</th></tr></thead>",
    `<tbody>${rows.join("")}</tbody>`,
    "</table></div>",
  ].join("\n");
}

function renderRequestBody(spec, requestBody) {
  const body = resolveMaybeRef(spec, requestBody);
  if (!body || typeof body !== "object") return "";
  const parts = ["<h4>リクエスト本文</h4>"];
  parts.push(`<p>${body.required ? '<span class="req">必須</span>' : "任意"}</p>`);
  if (body.description) parts.push(`<div class="md">${renderMarkdown(body.description)}</div>`);
  parts.push(renderContent(spec, body.content, "本文"));
  return parts.join("\n");
}

function renderResponses(spec, responses) {
  if (!responses || typeof responses !== "object") return "";
  const parts = ["<h4>応答</h4>"];
  for (const [status, raw] of Object.entries(responses)) {
    const response = resolveMaybeRef(spec, raw) ?? {};
    const summary = collapseWhitespace(response.description) || "応答";
    parts.push("<details>");
    parts.push(`<summary><code>${escapeHtml(status)}</code> ${renderInlineMarkdown(summary)}</summary>`);
    if (response.description) parts.push(`<div class="md">${renderMarkdown(response.description)}</div>`);
    if (response.headers && typeof response.headers === "object") {
      parts.push(renderHeaders(spec, response.headers));
    }
    parts.push(renderContent(spec, response.content, "本文"));
    parts.push("</details>");
  }
  return parts.join("\n");
}

function renderHeaders(spec, headers) {
  const rows = Object.entries(headers).map(([name, raw]) => {
    const header = resolveMaybeRef(spec, raw) ?? {};
    const type = schemaTypeLabel(spec, header.schema, 0, new Set());
    const description = header.description ? renderMarkdown(header.description) : "";
    return `<tr><td><code>${escapeHtml(name)}</code></td><td>${type}</td><td>${description}</td></tr>`;
  });
  return [
    "<h5>ヘッダー</h5>",
    '<div class="table-wrap"><table>',
    "<thead><tr><th>名前</th><th>型</th><th>説明</th></tr></thead>",
    `<tbody>${rows.join("")}</tbody>`,
    "</table></div>",
  ].join("\n");
}

function renderContent(spec, content, heading) {
  if (!content || typeof content !== "object") return "";
  const parts = [];
  for (const [mediaType, media] of Object.entries(content)) {
    parts.push(`<h5>${escapeHtml(heading)} <code>${escapeHtml(mediaType)}</code></h5>`);
    if (media?.schema !== undefined) {
      parts.push(renderSchemaBlock(spec, media.schema, 0, new Set()));
    }
    if (media?.example !== undefined) {
      parts.push(renderExample("例", media.example));
    }
    if (media?.examples && typeof media.examples === "object") {
      for (const [name, raw] of Object.entries(media.examples)) {
        const example = resolveMaybeRef(spec, raw) ?? {};
        const label = example.summary ? `${name}: ${example.summary}` : name;
        if (example.value !== undefined) parts.push(renderExample(label, example.value));
      }
    }
  }
  return parts.join("\n");
}

function renderExample(label, value) {
  return [
    "<details>",
    `<summary>${escapeHtml(label)}</summary>`,
    `<pre>${escapeHtml(stableStringify(value))}</pre>`,
    "</details>",
  ].join("\n");
}

function renderSchemaBlock(spec, schema, depth, seen) {
  if (depth > MAX_SCHEMA_DEPTH) {
    if (schema && typeof schema === "object" && schema.$ref) {
      return `<p>スキーマ <code>${escapeHtml(refName(schema.$ref))}</code>（深さの上限のため名前だけ）</p>`;
    }
    return "<p>深さの上限のため展開しない</p>";
  }
  if (schema === true || schema == null) {
    return "<p>任意の値</p>";
  }
  if (schema === false) {
    return "<p>値を許さない</p>";
  }
  if (typeof schema !== "object") {
    return "<p>任意の値</p>";
  }

  const resolved = dereference(spec, schema, seen);
  if (resolved.cut) {
    return `<p>スキーマ <code>${escapeHtml(resolved.name)}</code></p>`;
  }

  const current = resolved.schema;
  const nextSeen = resolved.seen;
  const parts = [];
  if (resolved.name) {
    parts.push(`<p>スキーマ <code>${escapeHtml(resolved.name)}</code></p>`);
  }
  if (current.description && depth === 0) {
    parts.push(`<div class="md">${renderMarkdown(current.description)}</div>`);
  }

  if (Array.isArray(current.oneOf) || Array.isArray(current.anyOf) || Array.isArray(current.allOf)) {
    parts.push(renderComposition(spec, current, depth, nextSeen));
  }

  const typeLabel = schemaTypeLabel(spec, current, depth, nextSeen);
  if (!current.properties && !current.items && !current.oneOf && !current.anyOf && !current.allOf) {
    parts.push(`<p>型: ${typeLabel}</p>`);
    const notes = schemaNotes(spec, current);
    if (notes) parts.push(notes);
  }

  if (current.properties && typeof current.properties === "object") {
    parts.push(renderPropertyTable(spec, current, depth, nextSeen));
  } else if (isObjectSchema(current) && current.additionalProperties !== undefined) {
    parts.push(renderAdditionalProperties(spec, current, depth, nextSeen));
  }

  if (current.items !== undefined || current.prefixItems) {
    parts.push(renderArrayItems(spec, current, depth, nextSeen));
  }

  return parts.join("\n");
}

function renderComposition(spec, schema, depth, seen) {
  const parts = [];
  for (const key of ["oneOf", "anyOf", "allOf"]) {
    if (!Array.isArray(schema[key])) continue;
    const label = key === "oneOf" ? "いずれか" : key === "anyOf" ? "いずれか（複数可）" : "すべて";
    parts.push(`<p>${escapeHtml(key)}（${label}）</p>`);
    schema[key].forEach((entry, index) => {
      parts.push(`<div class="compose"><p>候補 ${index + 1}</p>`);
      parts.push(renderSchemaBlock(spec, entry, depth + 1, seen));
      parts.push("</div>");
    });
  }
  return parts.join("\n");
}

function renderPropertyTable(spec, schema, depth, seen) {
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const rows = [];
  for (const [name, raw] of Object.entries(schema.properties)) {
    rows.push(renderPropertyRow(spec, name, raw, required.has(name), depth, seen));
  }
  const parts = [
    '<div class="table-wrap"><table class="schema">',
    "<thead><tr><th>項目</th><th>型</th><th>説明</th></tr></thead>",
    `<tbody>${rows.join("")}</tbody>`,
    "</table></div>",
  ];
  if (schema.additionalProperties !== undefined) {
    parts.push(renderAdditionalProperties(spec, schema, depth, seen));
  }
  return parts.join("\n");
}

function renderPropertyRow(spec, name, raw, required, depth, seen) {
  const req = required ? ' <span class="req">必須</span>' : "";
  if (raw === true || raw == null || typeof raw !== "object") {
    return `<tr><td><code>${escapeHtml(name)}</code>${req}</td><td>任意の値</td><td></td></tr>`;
  }
  if (raw === false) {
    return `<tr><td><code>${escapeHtml(name)}</code>${req}</td><td>値を許さない</td><td></td></tr>`;
  }

  const nextDepth = depth + 1;
  const resolved = dereference(spec, raw, seen);
  const type = schemaTypeLabel(spec, raw, nextDepth, seen);
  const descriptionParts = [];
  const description = raw.description ?? resolved.schema?.description;
  if (description) descriptionParts.push(renderMarkdown(description));
  if (!resolved.cut) {
    const notes = schemaNotes(spec, resolved.schema);
    if (notes) descriptionParts.push(notes);
    if (nextDepth > MAX_SCHEMA_DEPTH) {
      if (hasNestedShape(resolved.schema)) {
        descriptionParts.push("<p>深さの上限のため展開しない</p>");
      }
    } else {
      const nested = nestedSchemaHtml(spec, resolved.schema, nextDepth, resolved.seen);
      if (nested) descriptionParts.push(nested);
    }
  } else if (resolved.reason === "cycle") {
    descriptionParts.push("<p>循環参照のため名前だけ</p>");
  } else {
    descriptionParts.push("<p>深さの上限のため名前だけ</p>");
  }

  return `<tr><td><code>${escapeHtml(name)}</code>${req}</td><td>${type}</td><td>${descriptionParts.join("")}</td></tr>`;
}

function nestedSchemaHtml(spec, schema, depth, seen) {
  if (!schema || typeof schema !== "object") return "";
  if (depth > MAX_SCHEMA_DEPTH) return "";
  const parts = [];
  if (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf) || Array.isArray(schema.allOf)) {
    parts.push(renderComposition(spec, schema, depth, seen));
  }
  if (schema.properties && typeof schema.properties === "object") {
    parts.push(renderPropertyTable(spec, schema, depth, seen));
  } else if (schema.additionalProperties !== undefined && isObjectSchema(schema)) {
    parts.push(renderAdditionalProperties(spec, schema, depth, seen));
  }
  if (schema.items !== undefined || schema.prefixItems) {
    parts.push(renderArrayItems(spec, schema, depth, seen));
  }
  return parts.join("");
}

function renderAdditionalProperties(spec, schema, depth, seen) {
  const extra = schema.additionalProperties;
  if (extra === true) return "<p>追加の項目: 任意の値</p>";
  if (extra === false) return "<p>追加の項目: 許さない</p>";
  if (extra == null) return "";
  return `<div class="compose"><p>追加の項目</p>${renderSchemaBlock(spec, extra, depth + 1, seen)}</div>`;
}

function renderArrayItems(spec, schema, depth, seen) {
  const parts = [];
  if (Array.isArray(schema.prefixItems)) {
    schema.prefixItems.forEach((item, index) => {
      parts.push(`<div class="compose"><p>要素 ${index}</p>${renderSchemaBlock(spec, item, depth + 1, seen)}</div>`);
    });
  }
  if (schema.items === true) {
    parts.push("<p>配列の要素: 任意の値</p>");
  } else if (schema.items === false) {
    parts.push("<p>配列の要素: 許さない</p>");
  } else if (schema.items !== undefined && hasNestedShape(schema.items)) {
    parts.push(`<div class="compose"><p>配列の要素</p>${renderSchemaBlock(spec, schema.items, depth + 1, seen)}</div>`);
  } else if (schema.items !== undefined) {
    const itemNotes = schemaNotes(spec, schema.items);
    if (itemNotes) parts.push(itemNotes);
  }
  return parts.join("\n");
}

function schemaTypeLabel(spec, schema, depth, seen) {
  if (schema === true || schema == null) return "任意の値";
  if (schema === false) return "値を許さない";
  if (typeof schema !== "object") return "任意の値";

  if (schema.$ref) {
    const name = refName(schema.$ref);
    if (seen.has(schema.$ref) || depth > MAX_SCHEMA_DEPTH) {
      return `<code>${escapeHtml(name)}</code>`;
    }
    const resolved = dereference(spec, schema, seen);
    if (resolved.cut) return `<code>${escapeHtml(resolved.name)}</code>`;
    const inner = schemaTypeLabel(spec, resolved.schema, depth, resolved.seen);
    return inner && inner !== "任意の値"
      ? `<code>${escapeHtml(name)}</code> ${inner}`
      : `<code>${escapeHtml(name)}</code>`;
  }

  if (Array.isArray(schema.oneOf)) return "oneOf";
  if (Array.isArray(schema.anyOf)) return "anyOf";
  if (Array.isArray(schema.allOf)) return "allOf";

  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  let label = types.length ? types.map((type) => escapeHtml(String(type))).join(" | ") : "";
  if (schema.enum) {
    const values = schema.enum.map((value) => `<code>${escapeHtml(formatScalar(value))}</code>`).join(", ");
    label = label ? `${label} enum` : "enum";
    label += ` (${values})`;
  }
  if (schema.const !== undefined) {
    label = label ? `${label} const` : "const";
    label += ` <code>${escapeHtml(formatScalar(schema.const))}</code>`;
  }
  if ((schema.items !== undefined || schema.prefixItems) && !types.includes("array")) {
    label = label ? `${label} array` : "array";
  }
  if (schema.items !== undefined) {
    const itemLabel = schemaTypeLabel(spec, schema.items, depth + 1, seen);
    label = `${label || "array"} of ${itemLabel}`;
  }
  if (!label && (schema.properties || schema.additionalProperties !== undefined)) label = "object";
  return label || "任意の値";
}

function schemaNotes(spec, schema) {
  if (!schema || typeof schema !== "object") return "";
  const resolved = schema.$ref ? dereference(spec, schema, new Set()).schema ?? schema : schema;
  const notes = [];
  if (resolved.pattern) notes.push(`pattern <code>${escapeHtml(String(resolved.pattern))}</code>`);
  if (resolved.format) notes.push(`format <code>${escapeHtml(String(resolved.format))}</code>`);
  if (resolved.minimum !== undefined) notes.push(`minimum ${escapeHtml(String(resolved.minimum))}`);
  if (resolved.maximum !== undefined) notes.push(`maximum ${escapeHtml(String(resolved.maximum))}`);
  if (resolved.minLength !== undefined) notes.push(`minLength ${escapeHtml(String(resolved.minLength))}`);
  if (resolved.maxLength !== undefined) notes.push(`maxLength ${escapeHtml(String(resolved.maxLength))}`);
  if (resolved.minItems !== undefined) notes.push(`minItems ${escapeHtml(String(resolved.minItems))}`);
  if (resolved.maxItems !== undefined) notes.push(`maxItems ${escapeHtml(String(resolved.maxItems))}`);
  if (resolved.default !== undefined) notes.push(`default <code>${escapeHtml(formatScalar(resolved.default))}</code>`);
  if (!notes.length) return "";
  return `<p class="notes">${notes.join(" · ")}</p>`;
}

function dereference(spec, schema, seen) {
  if (!schema || typeof schema !== "object" || !schema.$ref) {
    return { schema, seen, cut: false, name: "" };
  }
  const ref = schema.$ref;
  const name = refName(ref);
  if (seen.has(ref)) {
    return { schema, seen, cut: true, name, reason: "cycle" };
  }
  const target = resolveRef(spec, ref);
  const nextSeen = new Set(seen);
  nextSeen.add(ref);
  const merged = target && typeof target === "object" ? { ...target, ...omitRef(schema) } : schema;
  return { schema: merged, seen: nextSeen, cut: false, name };
}

function resolveMaybeRef(spec, value) {
  if (!value || typeof value !== "object" || !value.$ref) return value;
  const target = resolveRef(spec, value.$ref);
  if (!target || typeof target !== "object") return value;
  return { ...target, ...omitRef(value) };
}

function resolveRef(spec, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) {
    throw new Error(`解決できない $ref です: ${ref}`);
  }
  const parts = ref
    .slice(2)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
  let current = spec;
  for (const part of parts) {
    if (!current || typeof current !== "object" || !(part in current)) {
      throw new Error(`解決できない $ref です: ${ref}`);
    }
    current = current[part];
  }
  return current;
}

function omitRef(schema) {
  const { $ref, ...rest } = schema;
  return rest;
}

function refName(ref) {
  const parts = String(ref).split("/");
  return parts[parts.length - 1] || String(ref);
}

function hasNestedShape(schema) {
  if (schema === true || schema === false || schema == null || typeof schema !== "object") return false;
  if (schema.$ref) return true;
  if (schema.properties || schema.items !== undefined || schema.prefixItems) return true;
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) return true;
  return Boolean(schema.oneOf || schema.anyOf || schema.allOf);
}

function isObjectSchema(schema) {
  if (!schema || typeof schema !== "object") return false;
  if (schema.type === "object") return true;
  if (Array.isArray(schema.type) && schema.type.includes("object")) return true;
  return Boolean(schema.properties);
}

function renderMarkdown(text) {
  const html = marked.parse(String(text), {
    async: false,
    gfm: true,
    breaks: false,
    renderer: markdownRenderer,
  });
  return wrapTables(html);
}

function renderInlineMarkdown(text) {
  return marked.parseInline(String(text), {
    async: false,
    gfm: true,
    renderer: markdownRenderer,
  });
}

function wrapTables(html) {
  return String(html).replaceAll("<table>", '<div class="table-wrap"><table>').replaceAll("</table>", "</table></div>");
}

function collapseWhitespace(text) {
  if (!text) return "";
  return String(text).trim().replace(/\s+/g, " ");
}

function formatScalar(value) {
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function stableStringify(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
html { background: #fff; }
body {
  margin: 0 auto;
  max-width: 960px;
  padding: 16px;
  background: #fff;
  color: #1a1a1a;
  font-family: "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", YuGothic, Meiryo, sans-serif;
  line-height: 1.65;
  font-size: 16px;
  overflow-wrap: anywhere;
}
a { color: #0b57d0; }
.skip { position: absolute; left: -999px; }
.skip:focus { left: 16px; top: 8px; background: #fff; padding: 4px 8px; }
.hero, .toc, .op, #auth { margin-bottom: 24px; }
h1, h2, h3, h4, h5 { line-height: 1.3; }
h1 { font-size: 1.6rem; margin: 0 0 8px; }
h2 { font-size: 1.3rem; border-bottom: 1px solid #ddd; padding-bottom: 4px; }
h3 { font-size: 1.1rem; margin: 0; }
.version, .summary, .op-summary, .tags, .auth { margin: 6px 0; }
.toc { background: #fff; border: 1px solid #ddd; padding: 12px 16px; }
.toc ul { padding-left: 1.2em; }
.toc a { text-decoration: none; }
.op { border: 1px solid #ddd; padding: 12px; background: #fff; }
.badge {
  display: inline-block;
  min-width: 4.2em;
  padding: 1px 6px;
  border-radius: 4px;
  color: #fff;
  font-size: 0.8rem;
  font-weight: 700;
  text-align: center;
  letter-spacing: 0.02em;
}
.badge-get { background: #0b6bcb; }
.badge-post { background: #0f7b3a; }
.badge-put { background: #b45309; }
.badge-patch { background: #0f766e; }
.badge-delete { background: #b42318; }
.badge-head { background: #4b5563; }
.badge-options { background: #6d28d9; }
.badge-trace { background: #334155; }
.req { color: #b42318; font-weight: 700; font-size: 0.85em; }
.table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; margin: 8px 0 16px; }
table { border-collapse: collapse; width: 100%; min-width: 480px; background: #fff; }
th, td { border: 1px solid #ccc; padding: 6px 8px; vertical-align: top; text-align: left; }
th { background: #f5f5f5; }
table.schema table { min-width: 360px; }
.compose { margin: 8px 0; padding-left: 8px; border-left: 3px solid #ddd; }
details { margin: 8px 0; border: 1px solid #ddd; padding: 8px; background: #fff; }
summary { cursor: pointer; font-weight: 700; }
pre, code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
code { overflow-wrap: anywhere; word-break: break-word; }
pre { overflow-x: auto; background: #f7f7f7; padding: 8px; }
.op, .toc, .hero, #auth, main { max-width: 100%; }
.md :first-child { margin-top: 0; }
.md :last-child { margin-bottom: 0; }
.notes { color: #333; font-size: 0.92em; }
@media (max-width: 640px) {
  body { padding: 12px; font-size: 15px; }
  h1 { font-size: 1.35rem; }
}
`.trim();

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isDirectRun()) {
  const html = buildApiHtml({ write: !process.argv.includes("--stdout") });
  if (process.argv.includes("--stdout")) process.stdout.write(html);
}
