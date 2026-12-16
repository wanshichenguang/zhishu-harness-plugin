// src/runtime/studio.js
import { DatabaseSync } from "node:sqlite";
import { createHash as createHash3, randomUUID as randomUUID7 } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { dirname as dirname2, join as join2 } from "node:path";
import { parseDocument as parseDocument6 } from "yaml";
import { z as z22 } from "zod";
import { unzipSync as unzipSync2 } from "fflate";

// src/runtime/errors.ts
var PlatformError = class extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
  status;
  code;
};

// src/runtime/workflow-dsl.ts
import { createHash } from "node:crypto";

// src/chat-defaults.ts
function chatModelDefaults() {
  return {
    memory: { window: { enabled: true, size: 10 }, query_prompt_template: "{{#sys.query#}}" },
    prompt_template: [{ role: "user", text: "{{#context#}}" }],
    context: { enabled: true, variable_selector: ["sys", "query"] },
    vision: { enabled: true, configs: { variable_selector: ["sys", "files"], detail: "high" } }
  };
}

// src/runtime/workflow-dsl.ts
import { parseDocument, stringify } from "yaml";
import { z } from "zod";
var WORKFLOW_DSL_VERSION = "0.7.0";
var WorkflowDslError = class extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
  reason;
};
var record = z.record(z.string(), z.unknown());
var environmentVariable = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(255),
  value_type: z.enum(["string", "number", "secret"]),
  value: z.union([z.string(), z.number()]).optional()
}).loose();
var documentSchema = z.object({
  version: z.literal(WORKFLOW_DSL_VERSION),
  kind: z.literal("app"),
  app: z.object({ name: z.string().max(255).default(""), mode: z.string(), description: z.string().max(2e3).optional() }).loose(),
  workflow: z.object({
    graph: z.object({
      nodes: z.array(z.object({ id: z.string().min(1), data: record }).loose()).default([]),
      edges: z.array(record).default([])
    }).loose(),
    features: record.default({}),
    environment_variables: z.array(environmentVariable).default([]),
    conversation_variables: z.array(record).default([])
  }).loose(),
  dependencies: z.array(z.unknown()).optional(),
  dsh: z.object({ dependencies: z.unknown().optional() }).loose().optional()
}).loose();
function normalizeWorkflowDocument(input) {
  const parsed = documentSchema.safeParse(input);
  if (!parsed.success) throw new WorkflowDslError("WORKFLOW_DSL_INVALID", "The workflow DSL structure is invalid");
  const document = parsed.data;
  if (document.app.mode !== "workflow" && document.app.mode !== "advanced-chat") {
    throw new WorkflowDslError("WORKFLOW_DSL_UNSUPPORTED_MODE", `App mode ${document.app.mode} is not a workflow`);
  }
  if ("public_dependencies" in document.workflow) throw new WorkflowDslError("WORKFLOW_DSL_INVALID", "Use dsh.dependencies for workflow dependencies");
  for (const { data } of document.workflow.graph.nodes) {
    if (data.type === "code" && "execution" in data) throw new WorkflowDslError("WORKFLOW_DSL_INVALID", "Use data.dsh.execution for code placement");
    if (data.type === "code" && !z.object({ execution: z.enum(["local", "sandbox"]).optional() }).loose().optional().safeParse(data.dsh).success) {
      throw new WorkflowDslError("WORKFLOW_DSL_INVALID", "Code data.dsh.execution must be local or sandbox");
    }
    if (data.type === "start" && Array.isArray(data.variables) && data.variables.some((field) => typeof field === "object" && field !== null && "document_parser" in field)) {
      throw new WorkflowDslError("WORKFLOW_DSL_INVALID", "Use variable.dsh.document_parser for file inputs");
    }
  }
  return document;
}
function readWorkflowDsl(text) {
  const parsed = parseDocument(text, { uniqueKeys: true });
  if (parsed.errors.length) throw new WorkflowDslError("WORKFLOW_DSL_INVALID", "The workflow DSL is not valid YAML");
  const raw = record.safeParse(parsed.toJS({ maxAliasCount: 0 }));
  if (!raw.success) throw new WorkflowDslError("WORKFLOW_DSL_INVALID", "The workflow DSL must be a mapping");
  if (raw.data.version !== WORKFLOW_DSL_VERSION) throw new WorkflowDslError("WORKFLOW_DSL_INVALID", "Expected workflow DSL version " + WORKFLOW_DSL_VERSION);
  return { raw: raw.data, version: raw.data.version };
}
function blankWorkflowDocument(mode, name2) {
  const node2 = (id3, type, title2, x, data) => ({ id: id3, type: "custom", position: { x, y: 280 }, data: { type, title: title2, ...data } });
  const nodes = [node2("start", "start", "Start", 80, { variables: [] })];
  const edges = [];
  if (mode === "advanced-chat") {
    nodes.push(node2("llm", "llm", "LLM", 400, {
      model: { provider: "", name: "", mode: "chat", completion_params: { temperature: 0.7, max_tokens: 2e4 } },
      ...chatModelDefaults()
    }));
    nodes.push(node2("answer", "answer", "Answer", 720, { answer: "{{#llm.text#}}", variables: [] }));
    const edge = (source, target) => ({
      id: `${source}-source-${target}-target`,
      source,
      sourceHandle: "source",
      target,
      targetHandle: "target",
      type: "custom",
      data: { sourceType: source, targetType: target }
    });
    edges.push(edge("start", "llm"), edge("llm", "answer"));
  }
  const graph = { nodes, edges, viewport: { x: 0, y: 0, zoom: 1 } };
  return normalizeWorkflowDocument({
    version: WORKFLOW_DSL_VERSION,
    kind: "app",
    app: { name: name2, mode },
    workflow: { graph, features: mode === "advanced-chat" ? { file_upload: {
      enabled: true,
      allowed_file_types: ["image"],
      allowed_file_extensions: [],
      allowed_file_upload_methods: ["local_file"],
      number_limits: 3
    } } : {}, environment_variables: [], conversation_variables: [] }
  });
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== void 0).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}
function workflowDocumentHash(document) {
  return createHash("sha256").update(JSON.stringify(canonical(document))).digest("hex");
}
function extractWorkflowSecrets(document) {
  const secrets = /* @__PURE__ */ new Map();
  const stored = structuredClone(document);
  for (const variable of stored.workflow.environment_variables) {
    if (variable.value_type !== "secret") continue;
    if (typeof variable.value === "string" && variable.value) secrets.set(variable.name, variable.value);
    variable.value = "";
  }
  return { document: stored, secrets };
}
function exportWorkflowDsl(document, secrets) {
  const exported = structuredClone(document);
  for (const variable of exported.workflow.environment_variables) {
    if (variable.value_type === "secret") variable.value = secrets?.get(variable.name) ?? "";
  }
  return stringify(exported, { aliasDuplicateObjects: false });
}
function workflowEngineSource(document) {
  if (document.app.mode !== "advanced-chat") return stringify(document, { aliasDuplicateObjects: false });
  const engine = structuredClone(document);
  for (const node2 of engine.workflow.graph.nodes) {
    const data = node2.data;
    const memory = record.safeParse(data.memory);
    if (data.type === "llm" && memory.success && typeof memory.data.query_prompt_template === "string" && memory.data.query_prompt_template.trim() === "{{#sys.query#}}") {
      if (Array.isArray(data.prompt_template)) {
        const remaining = data.prompt_template.filter((value) => {
          const prompt = record.safeParse(value);
          return !prompt.success || prompt.data.role !== "user" || prompt.data.edition_type === "jinja2" || typeof prompt.data.text !== "string" || prompt.data.text.trim() !== "{{#sys.query#}}" && !(prompt.data.text.trim() === "{{#context#}}" && data.context?.enabled && data.context.variable_selector?.join(".") === "sys.query");
        });
        if (remaining.length) data.prompt_template = remaining;
      }
    }
  }
  return stringify(engine, { aliasDuplicateObjects: false });
}

// src/runtime/workflow-publication.ts
import { parseDocument as parseDocument2 } from "yaml";
import { z as z2 } from "zod";
var toolboxId = z2.uuid();
var graphSchema = z2.object({ app: z2.object({ name: z2.string().min(1) }), workflow: z2.object({ graph: z2.object({
  nodes: z2.array(z2.object({ data: z2.object({ type: z2.string() }).loose() }))
}) }) });
var workflowAppSchema = z2.object({
  id: z2.uuid().transform((value) => value),
  name: z2.string(),
  description: z2.string(),
  workflow_id: toolboxId,
  current_version_id: z2.uuid().transform((value) => value),
  version: z2.object({ id: z2.uuid().transform((value) => value), number: z2.number().int().positive() }),
  web_url: z2.url().nullable()
});
function* publicationNodes(graph, prefix = ["workflow", "graph"]) {
  for (const [index, { data }] of graph.nodes.entries()) {
    const path = [...prefix, "nodes", index, "data"];
    yield { data, path };
    if (data.graph && Array.isArray(data.graph.nodes)) {
      yield* publicationNodes(data.graph, [...path, "graph"]);
    }
  }
}
function platformWorkflowSource(source, hosted = true) {
  const document = parseDocument2(source, { uniqueKeys: true });
  const graph = graphSchema.parse(document.toJS({ maxAliasCount: 0 }));
  if (document.hasIn(["dsh", "dependencies"])) document.deleteIn(["dsh", "dependencies"]);
  for (const { data, path } of publicationNodes(graph.workflow.graph)) {
    if (data.type === "code" && hosted) {
      document.setIn([...path, "dsh", "execution"], "sandbox");
    } else if (data.type === "dsh-agent") {
      document.deleteIn([...path, "skill_assets"]);
      if (hosted) document.setIn([...path, "execution"], { environment: "sandbox", sandbox: "platform" });
      document.setIn([...path, "approval"], "allow");
      document.setIn([...path, "ask_user"], false);
    }
  }
  return document.toString();
}
async function collectWorkflowPublication(id3, source, load, prepare, platform = true, privateCopy = platform) {
  const resources = /* @__PURE__ */ new Map();
  const skills = /* @__PURE__ */ new Map();
  const active = /* @__PURE__ */ new Set();
  const visit = async (workflowId, content) => {
    if (active.has(workflowId)) {
      throw new PlatformError(422, "Published workflows cannot recursively reference themselves", "WORKFLOW_PUBLIC_RESOURCE_REQUIRED");
    }
    active.add(workflowId);
    try {
      const prepared2 = await prepare(workflowId, platformWorkflowSource(content, platform));
      const graph = graphSchema.parse(parseDocument2(prepared2).toJS({ maxAliasCount: 0 }));
      for (const { data } of publicationNodes(graph.workflow.graph)) {
        if (data.type !== "dsh-agent") continue;
        const selected = z2.object({
          resources: z2.object({
            skill: z2.array(z2.string()),
            tool: z2.array(toolboxId),
            mcp: z2.array(toolboxId),
            workflow: z2.array(toolboxId),
            prompt: z2.array(toolboxId)
          }),
          skill_assets: z2.record(z2.string(), z2.object({
            id: z2.uuid(),
            workflow_id: toolboxId,
            source_version_id: z2.number().int().positive().nullable().optional(),
            sha256: z2.string().regex(/^[a-f0-9]{64}$/)
          })).default({})
        }).parse(data);
        for (const key of selected.resources.skill) {
          const asset = selected.skill_assets[key];
          if (!asset || asset.workflow_id !== workflowId) {
            throw new PlatformError(
              422,
              "Upload each selected skill into its workflow before publishing",
              "WORKFLOW_PUBLIC_RESOURCE_REQUIRED"
            );
          }
          if (!asset.source_version_id) {
            throw new PlatformError(
              422,
              `Skill ${key} is private; select an approved public version before publishing`,
              "WORKFLOW_PUBLIC_RESOURCE_REQUIRED"
            );
          }
          skills.set(asset.id, {
            key,
            workflow_id: workflowId,
            asset_id: asset.id,
            sha256: asset.sha256,
            source_version_id: asset.source_version_id
          });
        }
        for (const kind of ["tool", "mcp", "workflow", "prompt"]) for (const resourceId of kind === "prompt" ? [...selected.resources.prompt, ...z2.array(toolboxId).parse(data.prompt_sources ?? [])] : selected.resources[kind]) {
          if (active.has(resourceId)) {
            throw new PlatformError(422, "Published workflows cannot recursively reference themselves", "WORKFLOW_PUBLIC_RESOURCE_REQUIRED");
          }
          if (resources.has(resourceId)) continue;
          const record3 = await load(resourceId);
          if (record3.kind !== kind) {
            throw new PlatformError(422, `Selected ${kind} resource is unavailable`, "WORKFLOW_PUBLIC_RESOURCE_REQUIRED");
          }
          if (kind === "workflow" && record3.studio && platform) {
            if (active.size >= 5) throw new PlatformError(422, "\u5B50\u5DE5\u4F5C\u6D41\u5D4C\u5957\u8D85\u8FC7\u9650\u5236");
            resources.set(resourceId, {
              id: resourceId,
              kind,
              studio: true,
              name: record3.name,
              content: await visit(resourceId, record3.content)
            });
            continue;
          }
          if (!record3.resource || !record3.resource.id || !record3.resource.sha256 || record3.resource.state !== "published" && !privateCopy || record3.modified) {
            throw new PlatformError(
              422,
              `Resource ${record3.name} is private or modified; select an approved public version before publishing`,
              "WORKFLOW_PUBLIC_RESOURCE_REQUIRED"
            );
          }
          if (record3.settings?.credentialRef) {
            throw new PlatformError(422, `Resource ${record3.name} uses a personal credential`, "WORKFLOW_PUBLIC_RESOURCE_REQUIRED");
          }
          let body = record3.content;
          if (kind === "workflow") body = await visit(resourceId, body);
          const settings = record3.settings;
          if (kind === "mcp" && !settings) {
            throw new PlatformError(422, "Configure each selected MCP before publishing", "WORKFLOW_PUBLIC_RESOURCE_REQUIRED");
          }
          resources.set(resourceId, {
            source_version_id: Number(record3.resource.id),
            source_sha256: record3.resource.sha256,
            id: resourceId,
            kind,
            name: record3.name,
            content: body,
            ...settings ? { settings } : {}
          });
        }
      }
      return prepared2;
    } finally {
      active.delete(workflowId);
    }
  };
  const prepared = await visit(id3, source);
  return { workflow_id: id3, source: prepared, resources: [...resources.values()], skills: [...skills.values()] };
}
function sharedWorkflowSource(snapshot) {
  const document = parseDocument2(snapshot.source, { uniqueKeys: true });
  const { source: _source, ...manifest2 } = snapshot;
  document.setIn(["dsh", "dependencies"], manifest2);
  return document.toString();
}
function remapSharedWorkflow(source, ids) {
  const document = parseDocument2(source, { uniqueKeys: true });
  const graph = graphSchema.parse(document.toJS({ maxAliasCount: 0 }));
  const remap = (id3) => ids.get(id3) ?? id3;
  for (const { data, path } of publicationNodes(graph.workflow.graph)) {
    if (data.type === "workflow-call" && typeof data.workflow_id === "string") {
      document.setIn([...path, "workflow_id"], remap(data.workflow_id));
    }
    if (data.type !== "dsh-agent") continue;
    const selected = z2.record(z2.string(), z2.array(z2.string())).parse(data.resources);
    for (const [kind, values] of Object.entries(selected)) {
      document.setIn([...path, "resources", kind], values.map(remap));
    }
    document.setIn([...path, "prompt_sources"], z2.array(z2.string()).parse(data.prompt_sources ?? []).map(remap));
    document.deleteIn([...path, "skill_assets"]);
  }
  const raw = document.getIn(["dsh", "dependencies"]);
  if (raw !== void 0) {
    const manifest2 = z2.object({
      workflow_id: z2.string(),
      resources: z2.array(z2.object({ id: z2.string(), kind: z2.string(), content: z2.string() }).loose()),
      skills: z2.array(z2.object({ key: z2.string(), workflow_id: z2.string() }).loose())
    }).parse(
      document.toJS({ maxAliasCount: 0 }).dsh.dependencies
    );
    document.setIn(["dsh", "dependencies"], {
      ...manifest2,
      workflow_id: remap(manifest2.workflow_id),
      resources: manifest2.resources.map((resource2) => ({
        ...resource2,
        id: remap(resource2.id),
        content: resource2.kind === "workflow" ? remapSharedWorkflow(resource2.content, ids) : resource2.content
      })),
      skills: manifest2.skills.map((skill) => ({ ...skill, key: remap(skill.key), workflow_id: remap(skill.workflow_id) }))
    });
  }
  return document.toString();
}

// src/runtime/hosted.js
import { randomUUID as randomUUID2 } from "node:crypto";
import { z as z4 } from "zod";

// src/runtime/publication-install.js
import { randomUUID } from "node:crypto";
import { parse } from "yaml";
import { z as z3 } from "zod";
var version = z3.number().int().positive().safe();
var dependencies = z3.object({
  workflow_id: z3.uuid(),
  resources: z3.array(z3.object({
    id: z3.uuid(),
    kind: z3.enum(["tool", "mcp", "prompt", "workflow"]),
    source_version_id: version,
    source_sha256: z3.string().regex(/^[a-f0-9]{64}$/),
    content: z3.string()
  })).max(100),
  skills: z3.array(z3.object({ key: z3.uuid(), source_version_id: version })).max(100)
});
async function installDependencies(source, db, pull, ids = /* @__PURE__ */ new Map()) {
  const manifest2 = parse(source, { maxAliasCount: 0 }).dsh?.dependencies;
  if (!manifest2) return { source, rows: [] };
  const { resources, skills } = dependencies.parse(manifest2);
  const refs = [...resources, ...skills.map((s) => ({ ...s, id: s.key, kind: "skill" }))];
  const rows = [], versions = /* @__PURE__ */ new Map();
  for (const item of refs) {
    const version2 = String(item.source_version_id);
    const family = "dependency:" + version2;
    const previous = versions.get(version2) ?? db.prepare("SELECT id,info FROM installed WHERE family=?").get(family);
    const existing = previous && JSON.parse(previous.info);
    if (!existing) {
      const { info: info2, content } = await pull(version2);
      const row = { id: randomUUID(), family, info: JSON.stringify({ ...info2, workflowOnly: true }), content: item.kind === "workflow" ? item.content : content };
      rows.push(row);
      versions.set(version2, row);
    }
    const resource2 = previous ?? versions.get(version2);
    const info = existing ?? JSON.parse(resource2.info);
    if (info.kind !== item.kind || item.source_sha256 && item.source_sha256 !== info.sha256 || ids.has(item.id) && ids.get(item.id) !== resource2.id) {
      throw new PlatformError(422, "\u5DE5\u4F5C\u6D41\u4F9D\u8D56\u7248\u672C\u4E0D\u5339\u914D\uFF0C\u8BF7\u91CD\u65B0\u62C9\u53D6\u6A21\u677F");
    }
    ids.set(item.id, resource2.id);
  }
  for (const row of rows) {
    if (JSON.parse(row.info).kind === "workflow") row.content = remapSharedWorkflow(row.content, ids);
  }
  return { source: remapSharedWorkflow(source, ids), rows, ids };
}

// src/runtime/hosted.js
var id = z4.uuid();
var conflict = (message) => {
  throw new PlatformError(409, message);
};
function editorSources(local, draft, db) {
  const sources = {};
  function visit(row) {
    if (Object.hasOwn(sources, row.id)) return;
    const doc = structuredClone(row.document);
    if (doc.dsh) delete doc.dsh.dependencies;
    sources[row.id] = exportWorkflowDsl(doc);
    for (const { data } of publicationNodes(doc.workflow.graph)) {
      if (data.type === "workflow-call" && data.workflow_id) visit(draft(data.workflow_id));
      if (data.type === "dsh-agent") for (const key of data.resources.workflow) {
        if (db.prepare("SELECT 1 FROM drafts WHERE id=?").get(key)) visit(draft(key));
      }
    }
  }
  visit(local);
  return sources;
}
function hostedWorkflows({ db, request: request2, pull, cleanDocument: cleanDocument2, create, draft }) {
  db.exec("CREATE TABLE IF NOT EXISTS hosted_links (draft TEXT PRIMARY KEY, app TEXT, version TEXT, hash TEXT)");
  db.exec("CREATE TABLE IF NOT EXISTS template_numbers (draft TEXT PRIMARY KEY, next_patch INTEGER)");
  db.exec("CREATE TABLE IF NOT EXISTS restored_children (parent TEXT, original TEXT, local TEXT, PRIMARY KEY(parent,original))");
  const current = (key) => db.prepare("SELECT hash FROM drafts WHERE id=?").get(key)?.hash;
  const link = (key) => db.prepare("SELECT * FROM hosted_links WHERE draft=?").get(key);
  function bind(key, app, version2, hash) {
    db.prepare("INSERT OR REPLACE INTO hosted_links VALUES(?,?,?,?)").run(key, id.parse(app), id.parse(version2), hash);
  }
  const path = (args) => "/workflow-apps/" + id.parse(args.app) + "/versions";
  async function history(args, signal) {
    return request2(path(args) + (args.before ? "?before=" + z4.number().int().positive().parse(args.before) : ""), "GET", null, signal);
  }
  async function restore(args, signal) {
    const key = id.parse(args.workflow), mode = z4.enum(["edit", "pull", "copy"]).parse(args.mode);
    const prior = current(key);
    if (mode === "edit" && prior) return draft(key);
    if (mode === "pull" && prior !== args.hash) conflict("\u8349\u7A3F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5237\u65B0\u540E\u786E\u8BA4");
    const version2 = id.parse(args.version);
    const remote = await request2(path(args) + "/" + version2, "GET", null, signal);
    if (remote.id !== version2 || remote.workflow_id !== key || remote.current_version_id !== args.current)
      conflict("\u7EBF\u4E0A\u7248\u672C\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5237\u65B0\u5DE5\u4F5C\u6D41\u5217\u8868");
    const snapshot = remote.snapshot;
    const children = /* @__PURE__ */ new Map(), ids = /* @__PURE__ */ new Map();
    const root = mode === "copy" ? randomUUID2() : key;
    const sources = snapshot.editor_sources ?? {};
    const addChild = (old, source2) => {
      if (old === snapshot.workflow_id || children.has(old)) return;
      const local = randomUUID2();
      ids.set(id.parse(old), local);
      children.set(local, source2);
    };
    for (const [key2, source2] of Object.entries(sources)) addChild(key2, source2);
    for (const row of snapshot.resources) if (row.studio) addChild(row.id, row.content);
    const source = sharedWorkflowSource({
      ...snapshot,
      source: sources[snapshot.workflow_id] ?? snapshot.source,
      resources: snapshot.resources.filter((row) => !row.studio),
      skills: snapshot.skills ?? []
    });
    const dependencies2 = await installDependencies(source, db, (v) => pull(v, true), ids);
    function read(source2, name2) {
      const doc2 = readWorkflowDsl(source2).raw;
      if (doc2.dsh) delete doc2.dsh.dependencies;
      doc2.app.name = (doc2.app.name || name2).slice(0, 120);
      return cleanDocument2(doc2);
    }
    const childDocs = /* @__PURE__ */ new Map();
    const links = [];
    for (const [old, child] of [...ids].reverse()) {
      if (!children.has(child)) continue;
      const restored = read(remapSharedWorkflow(children.get(child), ids), "Chatbot");
      const hash = workflowDocumentHash(restored);
      const existing = db.prepare("SELECT d.id FROM drafts d JOIN restored_children c ON d.id=c.local WHERE c.parent=? AND c.original=? AND d.hash=?").get(root, old, hash);
      if (existing) ids.set(old, existing.id);
      else {
        childDocs.set(child, restored);
        links.push([root, old, child]);
      }
    }
    const doc = read(remapSharedWorkflow(sources[snapshot.workflow_id] ?? snapshot.source, ids), args.name || "Chatbot");
    if (mode === "copy") doc.app.name = doc.app.name.slice(0, 115) + " \xB7 \u526F\u672C";
    signal?.throwIfAborted();
    db.exec("BEGIN IMMEDIATE");
    try {
      if (mode !== "copy" && prior !== current(key)) conflict("\u672C\u5730\u8349\u7A3F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u62C9\u53D6");
      for (const row of dependencies2.rows)
        db.prepare("INSERT INTO installed VALUES(?,?,?,?)").run(row.id, row.family, row.info, row.content);
      for (const [child, body] of childDocs) create(body, child);
      for (const link2 of links) db.prepare("INSERT OR REPLACE INTO restored_children VALUES(?,?,?)").run(...link2);
      if (mode !== "copy" && prior) {
        db.prepare("INSERT INTO versions SELECT ?,id,hash,doc,?,NULL FROM drafts WHERE id=?").run(randomUUID2(), Date.now(), key);
        db.prepare("UPDATE drafts SET name=?,hash=?,doc=?,updated=? WHERE id=?").run(doc.app.name, workflowDocumentHash(doc), JSON.stringify(doc), Date.now(), key);
      } else create(doc, root);
      const selected = draft(root);
      if (mode !== "copy") {
        bind(key, args.app, args.current, version2 === args.current ? selected.hash : null);
        db.prepare("INSERT OR REPLACE INTO template_numbers VALUES(?,?)").run(key, z4.number().int().nonnegative().default(0).parse(remote.next_patch));
      }
      db.exec("COMMIT");
      if (mode !== "copy") selected.hostedVersion = args.current;
      return selected;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return { history, restore, link, bind };
}

// src/runtime/dependencies.js
import { createHash as createHash2 } from "node:crypto";
import { parseDocument as parseDocument3 } from "yaml";
import { z as z5 } from "zod";
var digest = (value) => createHash2("sha256").update(JSON.stringify(value)).digest("hex");
var kinds = ["skill", "tool", "mcp", "prompt", "workflow"];
var fail = (message) => {
  throw new PlatformError(422, message, "WORKFLOW_PUBLIC_RESOURCE_REQUIRED");
};
function checkPublic(value, configuration = false) {
  if (configuration && typeof value === "string" && /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(value))
    fail("\u8BF7\u5148\u79FB\u9664\u4E2A\u4EBA\u51ED\u636E\u6216\u8D26\u53F7\u5F15\u7528");
  if (!value || typeof value !== "object") return;
  for (const [key, field] of Object.entries(value)) {
    if (field && ["credential_ref", "credentialRef", "account_id"].includes(key)) fail("\u8BF7\u5148\u79FB\u9664\u4E2A\u4EBA\u51ED\u636E\u6216\u8D26\u53F7\u5F15\u7528");
    checkPublic(field, configuration || key === "headers" || key === "authentication");
  }
}
function publicationPlan(root, access, { resource: resource2, childSnapshot, localStore, configure, attachSkills }, share = false) {
  const market = access === "market";
  const cloud = access === "cloud";
  const sharing = market || share;
  const records = /* @__PURE__ */ new Map();
  const stack = /* @__PURE__ */ new Set();
  const items = [];
  const links = /* @__PURE__ */ new Map();
  const infoFor = (key, { kind, name: name2, resource: info }) => ({ id: key, kind, name: name2, slug: info.slug, version: info.version });
  function scan(workflow) {
    if (stack.size >= 5) fail("\u5B50\u5DE5\u4F5C\u6D41\u5D4C\u5957\u8D85\u8FC7\u9650\u5236");
    stack.add(workflow.id);
    const children = /* @__PURE__ */ new Set();
    links.set(workflow.id, children);
    const doc = parseDocument3(workflow.content).toJS({ maxAliasCount: 0 });
    for (const { data } of publicationNodes(doc.workflow.graph)) {
      checkPublic(data);
      if (data.type !== "dsh-agent") continue;
      for (const kind of kinds) {
        const ids = z5.array(z5.uuid()).parse(data.resources[kind]);
        if (kind === "prompt") ids.push(...z5.array(z5.uuid()).parse(data.prompt_sources ?? []));
        for (const key of ids) {
          if (stack.has(key)) fail("\u65E0\u6CD5\u53D1\u5E03\u5FAA\u73AF\u5F15\u7528\u7684\u5DE5\u4F5C\u6D41");
          children.add(key);
          if (records.has(key)) {
            if (records.get(key).kind !== kind) fail("\u8D44\u6E90\u7C7B\u578B\u4E0D\u5339\u914D");
            continue;
          }
          let row = resource2(key);
          if (row.kind !== kind) fail("\u8D44\u6E90\u7C7B\u578B\u4E0D\u5339\u914D");
          if (kind === "workflow") {
            scan(row);
            if (row.studio && (sharing || cloud)) {
              const fingerprint = digest([key, row.content, [...links.get(key)].map((id3) => {
                const dep = records.get(id3);
                return [id3, dep.resource.slug, dep.resource.version, dep.content];
              })]);
              row = childSnapshot(row, "workflow-" + fingerprint.slice(0, 24));
              row.templateChild = share;
            }
          }
          const info = row.resource;
          if (kind === "mcp" || kind === "tool") {
            const definition2 = JSON.parse(row.content);
            checkPublic(definition2, true);
            const servers = Object.values(definition2.mcpServers ?? {});
            if (info.headerNames?.length || servers.some((s) => s.transport === "sse" || Object.keys(s.headers ?? {}).length))
              fail(row.name + " \u4F7F\u7528\u672C\u673A\u8BA4\u8BC1\u6216 SSE\uFF0C\u4EC5\u652F\u6301\u672C\u5730\u8FD0\u884C");
            if (kind === "tool" && Object.keys(definition2.request.headers ?? {}).some((name2) => /auth|cookie|token|secret|credential|api[-_]key/i.test(name2)))
              fail(row.name + " \u542B\u6709\u4E2A\u4EBA\u8BA4\u8BC1\u8BF7\u6C42\u5934\uFF0C\u8BF7\u5148\u79FB\u9664");
          }
          if (!row.studio && (sharing ? info.state !== "published" : !info.id)) {
            if (!info.own) fail(row.name + " \u5C1A\u672A\u516C\u5F00\uFF0C\u8BF7\u9009\u62E9\u5DF2\u53D1\u5E03\u7248\u672C");
            items.push(infoFor(key, row));
          }
          records.set(key, row);
        }
      }
    }
    stack.delete(workflow.id);
  }
  scan(root);
  const template = (share || cloud) && localStore.template(root, digest([root, [...records].map(([key, row]) => [key, row.resource.slug, row.resource.version, row.content, row.resource.zip])]));
  const confirmation = digest([access, root, [...records], template]);
  const preview2 = { market: sharing, cloud, share, name: root.name, items, confirmation };
  if (template) preview2.template = infoFor(root.id, template);
  async function snapshot(row, hosted) {
    return collectWorkflowPublication(
      row.id,
      row.content,
      async (key) => {
        const selected = records.get(key);
        return hosted && selected.templateChild ? { ...selected, studio: true } : selected;
      },
      (workflowId, source) => attachSkills(workflowId, source, (key) => records.get(key)),
      hosted,
      hosted || cloud
    );
  }
  async function upload(row, privateOnly = false) {
    const info = row.resource;
    const content = row.kind === "workflow" ? sharedWorkflowSource(await snapshot(row, false)) : row.content;
    const key = row.create ? await localStore.create(info, row.content, info.templateFingerprint) : row.local ?? row.id;
    const state = await localStore.submit(key, false, { source: row.content, content, version: info.version, zip: info.zip }, privateOnly);
    const saved = resource2(key);
    if (saved.content !== row.content || saved.resource.version !== info.version) fail("\u8D44\u6E90\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4");
    row.resource = saved.resource;
    return state;
  }
  async function dependencies2(templateOnly) {
    const pending = [];
    for (const item of items) {
      const row = records.get(item.id);
      if (Boolean(row.templateChild) !== templateOnly) continue;
      if (row.kind === "workflow" && [...links.get(row.id)].some((id3) => records.get(id3).resource.state !== "published")) continue;
      if (await upload(row) !== "published") pending.push(item.name);
    }
    if (pending.length) fail("\u4F9D\u8D56\u8D44\u6E90\u5BA1\u6838\u4E2D\uFF0C\u901A\u8FC7\u540E\u8BF7\u91CD\u65B0\u53D1\u5E03\u5DE5\u4F5C\u6D41\uFF1A" + pending.join("\u3001"));
  }
  return {
    preview: preview2,
    async execute(approved, beforeUpload) {
      if ((share || cloud || items.length || approved !== void 0) && approved !== confirmation) fail("\u5DE5\u4F5C\u6D41\u6216\u4F9D\u8D56\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4");
      if (beforeUpload) await beforeUpload();
      for (const row of records.values()) if (row.kind === "mcp") await configure(row);
      if (!market) {
        for (const item of items) {
          const row = records.get(item.id);
          if (!row.templateChild && !row.resource.id) await upload(row, true);
        }
        if (cloud) return { version: template.resource.version, state: await upload(template, true) };
        return snapshot(root, true);
      }
      await dependencies2(false);
      if (market && share) {
        await dependencies2(true);
        return { version: template.resource.version, state: await upload(template) };
      }
      return upload(root);
    },
    async publishTemplate() {
      const { version: version2 } = template.resource;
      try {
        await dependencies2(false);
        await dependencies2(true);
        const state = await upload(template);
        return { state, version: version2 };
      } catch (error) {
        return { state: "failed", version: version2, error: "\u5DE5\u4F5C\u6D41\u5DF2\u6258\u7BA1\uFF0C\u6A21\u677F\u672A\u53D1\u5E03\u3002\u8BF7\u4ECE\u5DE5\u4F5C\u5BA4\u91CD\u65B0\u53D1\u5E03\u5E76\u52FE\u9009\u5206\u4EAB\u6A21\u677F\u3002" + error.message };
      }
    }
  };
}

// src/runtime/workflow-graph.ts
import { parseDocument as parseDocument4 } from "yaml";
import { Script } from "node:vm";
import { z as z11 } from "zod";

// src/runtime/workflow-failure.ts
import { z as z6 } from "zod";
var workflowRetrySchema = z6.object({
  retry_enabled: z6.boolean(),
  max_retries: z6.number().int().min(0).max(10),
  retry_interval: z6.number().int().min(0).max(6e4)
}).strict().refine(
  (value) => !value.retry_enabled || value.max_retries > 0,
  "Enabled retries require at least one retry"
);
var WorkflowNodeFailure = class extends Error {
  /**
   * @param message - recorded failure explanation.
   * @param retryable - whether explicit node retry settings may repeat this operation.
   */
  constructor(message, retryable) {
    super(message);
    this.retryable = retryable;
    this.name = "WorkflowNodeFailure";
  }
  retryable;
};
var WorkflowOutputLimitError = class extends Error {
};

// src/runtime/workflow-agent.ts
import { z as z8 } from "zod";

// src/runtime/workflow-context.ts
import { z as z7 } from "zod";
var workflowContextSchema = z7.object({
  safetyRatio: z7.number().min(0).max(0.25).default(0.05),
  turns: z7.number().int().min(1).max(500).optional(),
  enabled: z7.boolean().default(false),
  thresholdRatio: z7.number().min(0.1).max(0.95).default(0.8),
  retainRatio: z7.number().min(0.01).max(0.5).default(0.16),
  maxSummaryTokens: z7.number().int().min(128).max(32768).default(4096),
  thresholdTokens: z7.number().int().positive().optional(),
  outputReserveTokens: z7.number().int().positive().optional()
}).strict().prefault({});

// src/runtime/workflow-agent.ts
var agentNodeSchema = z8.object({
  context: workflowContextSchema,
  instructions: z8.string().max(64e3).optional(),
  task: z8.string().trim().min(1).max(64e3),
  model: z8.object({ provider: z8.string().min(1), name: z8.string().min(1), completion_params: z8.object({
    temperature: z8.number().min(0).max(2).optional(),
    max_tokens: z8.number().int().positive().optional(),
    reasoning_effort: z8.string().optional()
  }).optional() }),
  max_steps: z8.number().int().min(1).max(100),
  timeout_seconds: z8.number().int().min(1).max(3600),
  approval: z8.enum(["ask", "allow"]),
  ask_user: z8.boolean().optional(),
  execution: z8.object({ environment: z8.enum(["sandbox", "local"]), sandbox: z8.enum(["platform", "configured"]).optional() }),
  resources: z8.object({
    skill: z8.array(z8.string()).max(100),
    tool: z8.array(z8.string()).max(100),
    mcp: z8.array(z8.string()).max(100),
    prompt: z8.array(z8.string()).max(0),
    workflow: z8.array(z8.string()).max(100),
    // Platform knowledge bases searched with each one's own settings, through the knowledge_search tool.
    knowledge: z8.array(z8.string().regex(/^\d{1,18}$/)).max(50).optional()
  }),
  skill_assets: z8.record(z8.string(), z8.object({
    id: z8.uuid(),
    sha256: z8.string().regex(/^[a-f0-9]{64}$/),
    workflow_id: z8.uuid()
  })).optional()
}).loose().superRefine((node2, ctx) => {
  if (node2.mode) ctx.addIssue({ code: "custom", message: "Workflow Agents do not use chat modes; remove mode" });
  if (node2.execution.environment === "sandbox" && node2.execution.sandbox !== "platform") ctx.addIssue({ code: "custom", message: "Only platform sandbox is available" });
});

// src/runtime/workflow-node-registry.ts
import { z as z9 } from "zod";
var fields = (names) => () => names;
var none = () => [];
var selector = z9.array(z9.string()).min(2);
var mappings = (value) => z9.array(z9.object({ value_selector: selector }).loose()).parse(value ?? []).map((item) => item.value_selector);
var REFERENCE = /\{\{#([A-Za-z0-9_-]{1,50}(?:\.[A-Za-z0-9_]{1,30}){1,10})#\}\}/g;
function workflowTextReferences(...texts) {
  return texts.filter((text) => typeof text === "string").flatMap((text) => [...text.matchAll(REFERENCE)].map((match) => match[1].split(".")));
}
function declaredWorkflowOutputs(data) {
  return z9.array(z9.object({ variable: z9.string() })).parse(data.variables).map((field) => field.variable);
}
var anywhere = () => "any";
var environment = (data) => z9.object({ environment: z9.enum(["local", "sandbox"]) }).loose().parse(data.execution).environment === "local" ? "local" : "platform";
function workflowCodeEnvironment(data) {
  if ("execution" in data) throw new Error("Use data.dsh.execution for code placement");
  return z9.object({ execution: z9.enum(["local", "sandbox"]).default("local") }).loose().parse(data.dsh ?? {}).execution;
}
var conditions = (value) => z9.array(z9.object({ variable_selector: selector }).loose()).parse(value ?? []).map((item) => item.variable_selector);
var native = (outputs, references = none) => ({ services: [], recoverable: false, outputs, references, placement: anywhere });
function workflowVision(data) {
  const vision2 = z9.object({
    enabled: z9.boolean(),
    configs: z9.object({ variable_selector: z9.array(z9.string()).nullish() }).loose().nullish()
  }).loose().optional().parse(data.vision);
  return vision2?.enabled ? vision2.configs?.variable_selector ?? [] : void 0;
}
var workflowNodes = {
  "start": native(declaredWorkflowOutputs),
  "end": native(none, (data) => mappings(data.outputs)),
  // Dify's Answer node of chatflows: a template whose text is the reply.
  "answer": native(fields(["answer", "files"]), (data) => workflowTextReferences(data.answer)),
  "template-transform": native(fields(["output"]), (data) => mappings(data.variables)),
  "if-else": native(fields(["result", "selected_case_id"]), (data) => z9.array(z9.object({ conditions: z9.unknown() }).loose()).parse(data.cases).flatMap((item) => conditions(item.conditions))),
  "iteration": native(fields(["output"]), (data) => [z9.array(z9.string()).parse(data.iterator_selector)]),
  "iteration-start": native(none),
  "loop": native((data) => z9.array(z9.object({ label: z9.string() }).loose()).parse(data.loop_variables ?? []).map((item) => item.label), (data) => [
    ...z9.array(z9.object({ value_type: z9.string(), value: z9.unknown() }).loose()).parse(data.loop_variables ?? []).flatMap((item) => item.value_type === "variable" ? [selector.parse(item.value)] : []),
    ...conditions(data.break_conditions)
  ]),
  "loop-start": native(none),
  "loop-end": native(none),
  "variable-aggregator": native((data) => {
    const advanced = z9.object({ group_enabled: z9.boolean(), groups: z9.array(z9.object({ group_name: z9.string() }).loose()) }).loose().optional().parse(data.advanced_settings);
    return advanced?.group_enabled ? advanced.groups.map((group) => group.group_name) : ["output"];
  }, (data) => {
    const advanced = z9.object({ group_enabled: z9.boolean(), groups: z9.array(z9.object({ variables: z9.array(selector) }).loose()) }).loose().optional().parse(data.advanced_settings);
    return advanced?.group_enabled ? advanced.groups.flatMap((group) => group.variables) : z9.array(selector).parse(data.variables ?? []);
  }),
  "assigner": native(none, (data) => z9.array(z9.object({ variable_selector: selector, input_type: z9.string(), value: z9.unknown() }).loose()).parse(data.items).flatMap((item) => [item.variable_selector, ...item.input_type === "variable" ? [selector.parse(item.value)] : []])),
  "code": {
    services: ["code"],
    recoverable: true,
    placement: (data) => workflowCodeEnvironment(data) === "sandbox" ? "platform" : "local",
    outputs: (data) => Object.keys(z9.record(z9.string(), z9.unknown()).parse(data.outputs)),
    references: (data) => mappings(data.variables)
  },
  "llm": {
    services: ["llm"],
    recoverable: true,
    placement: anywhere,
    outputs: (data) => ["text", "reasoning_content", "usage", ...data.structured_output_enabled === true ? ["structured_output"] : []],
    references: (data) => {
      const prompts = z9.union([
        z9.array(z9.object({ text: z9.string().optional(), jinja2_text: z9.string().nullish() }).loose()),
        z9.object({ text: z9.string().optional() }).loose()
      ]).parse(data.prompt_template);
      const context = z9.object({ enabled: z9.boolean(), variable_selector: z9.array(z9.string()).nullish() }).loose().optional().parse(data.context);
      const memory = z9.object({ query_prompt_template: z9.string().nullish() }).loose().nullish().parse(data.memory);
      return [
        ...workflowTextReferences(...[prompts].flat().map((prompt) => prompt.text), memory?.query_prompt_template),
        ...mappings(z9.object({ jinja2_variables: z9.unknown() }).loose().optional().parse(data.prompt_config)?.jinja2_variables),
        ...context?.enabled && context.variable_selector?.length ? [context.variable_selector] : [],
        ...workflowVision(data)?.length ? [workflowVision(data)] : []
      ];
    }
  },
  // Dify's document extractor; the Host extracts text the way pre-V36 trial runs parsed documents.
  "document-extractor": {
    services: ["document"],
    recoverable: true,
    placement: anywhere,
    outputs: fields(["text"]),
    references: (data) => [selector.parse(data.variable_selector)]
  },
  // Dify's knowledge retrieval over the run account's platform knowledge bases; manual metadata values may reference variables.
  "knowledge-retrieval": {
    services: ["knowledge"],
    recoverable: true,
    placement: anywhere,
    outputs: fields(["result"]),
    references: (data) => {
      const query = z9.array(z9.string()).optional().parse(data.query_variable_selector) ?? [];
      const values = z9.object({ conditions: z9.array(z9.object({ value: z9.unknown() }).loose()).nullish() }).loose().nullish().parse(data.metadata_filtering_conditions)?.conditions?.flatMap((item) => [item.value].flat()) ?? [];
      return [...query.length ? [selector.parse(query)] : [], ...workflowTextReferences(...values.filter((value) => typeof value === "string"))];
    }
  },
  "http-request": {
    services: ["http"],
    recoverable: true,
    placement: anywhere,
    outputs: fields(["body", "status_code", "headers", "files"]),
    references: (data) => {
      const field = z9.object({ value: z9.string().optional(), file: z9.array(z9.string()).optional() }).loose();
      const body = z9.object({ data: z9.union([z9.string(), z9.array(field)]) }).loose().optional().parse(data.body);
      const items = typeof body?.data === "string" ? [{ value: body.data }] : body?.data ?? [];
      const key = z9.object({ config: z9.object({ api_key: z9.string() }).loose().nullish() }).loose().optional().parse(data.authorization)?.config?.api_key;
      return [
        ...workflowTextReferences(data.url, data.headers, data.params, key, ...items.map((item) => item.value)),
        ...items.flatMap((item) => item.file?.length ? [item.file] : [])
      ];
    }
  },
  "dsh-agent": {
    services: ["agent"],
    recoverable: true,
    outputs: fields(["text"]),
    references: (data) => mappings(data.variables),
    // An Agent without skills runs only model calls, which need no execution environment.
    placement: (data) => z9.object({ skill: z9.array(z9.string()) }).loose().parse(data.resources).skill.length ? environment(data) : "any"
  }
};
function workflowNode(type) {
  return Object.hasOwn(workflowNodes, type) ? workflowNodes[type] : void 0;
}

// src/runtime/workflow-files.ts
import { extname } from "node:path";
import { z as z10 } from "zod";
var WORKFLOW_FILE_KINDS = {
  image: ["jpg", "jpeg", "png", "gif", "webp", "svg"],
  document: ["txt", "md", "mdx", "markdown", "pdf", "html", "xlsx", "xls", "doc", "docx", "csv", "eml", "msg", "pptx", "ppt", "xml", "epub"],
  audio: ["mp3", "m4a", "wav", "amr", "mpga"],
  video: ["mp4", "mov", "mpeg", "webm"]
};
function workflowFileExtension(name2) {
  return extname(name2).slice(1).toLowerCase();
}
function workflowFileKind(name2) {
  const extension = workflowFileExtension(name2);
  for (const [kind, extensions] of Object.entries(WORKFLOW_FILE_KINDS)) {
    if (extensions.includes(extension)) return kind;
  }
  return "custom";
}
var workflowFileSettings = z10.object({
  type: z10.enum(["file", "file-list"]),
  allowed_file_types: z10.array(z10.enum(["image", "document", "audio", "video", "custom"])).optional(),
  allowed_file_extensions: z10.array(z10.string()).optional(),
  max_length: z10.number().int().positive().optional()
}).loose();
function checkWorkflowFiles(settings, names) {
  const limit2 = settings.type === "file" ? 1 : settings.max_length ?? Number.POSITIVE_INFINITY;
  if (names.length > limit2) throw new Error(`At most ${limit2} file${limit2 === 1 ? "" : "s"} can be given here`);
  const kinds2 = settings.allowed_file_types;
  if (!kinds2?.length) return;
  const extensions = (settings.allowed_file_extensions ?? []).map((item) => item.replace(/^\./, "").toLowerCase());
  for (const name2 of names) {
    const kind = workflowFileKind(name2);
    if (kinds2.includes(kind) && kind !== "custom") continue;
    if (kinds2.includes("custom") && extensions.includes(workflowFileExtension(name2))) continue;
    throw new Error(`This input does not accept ${name2}`);
  }
}

// src/runtime/workflow-graph.ts
var node = z11.object({
  id: z11.string().min(1),
  data: z11.object({ type: z11.string(), title: z11.string().max(200).optional() }).loose()
}).loose();
var VALUE_TYPES = ["string", "number", "boolean", "object", "array[string]", "array[number]", "array[object]", "array[boolean]"];
var conversationVariable = z11.object({
  name: z11.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(255),
  value_type: z11.enum(VALUE_TYPES),
  value: z11.json().optional()
}).loose();
var schema = z11.object({
  kind: z11.literal("app"),
  version: z11.literal("0.7.0"),
  app: z11.object({ mode: z11.enum(["workflow", "advanced-chat"]) }),
  workflow: z11.object({
    conversation_variables: z11.array(conversationVariable).max(100).optional(),
    graph: z11.object({
      nodes: z11.array(node).min(2).max(100),
      edges: z11.array(z11.object({ source: z11.string(), target: z11.string(), sourceHandle: z11.string().nullish() }).loose()).max(100)
    })
  })
});
function bindAgentText(item) {
  const data = item.data;
  if (data.type !== "dsh-agent") return;
  const bindings = z11.array(z11.object({ variable: z11.string(), value_selector: z11.array(z11.string()) }).loose()).parse(data.variables ?? []);
  const selectors2 = new Set(bindings.map((binding) => binding.value_selector.join(".")));
  for (const selector2 of workflowTextReferences(data.task, data.instructions)) {
    const path = selector2.join(".");
    if (selectors2.has(path)) continue;
    bindings.push({ variable: path, value_selector: [...selector2] });
    selectors2.add(path);
  }
  data.variables = bindings;
}
function outputFields(producer) {
  if (!producer) throw new Error("Unknown output node");
  return workflowNode(producer.type)?.outputs(producer) ?? declaredWorkflowOutputs(producer);
}
function ownerOf(item) {
  const owner2 = item?.data.iteration_id ?? item?.data.loop_id;
  return typeof owner2 === "string" ? owner2 : void 0;
}
var CONTAINERS = { "iteration": "iteration-start", "loop": "loop-start" };
var COMPARISONS = z11.enum([
  "contains",
  "not contains",
  "start with",
  "end with",
  "is",
  "is not",
  "empty",
  "not empty",
  "in",
  "not in",
  "all of",
  "=",
  "\u2260",
  ">",
  "<",
  "\u2265",
  "\u2264",
  "null",
  "not null",
  "exists",
  "not exists"
]);
var conditionSchema = z11.array(z11.object({
  variable_selector: z11.array(z11.string()).min(2),
  comparison_operator: COMPARISONS,
  value: z11.union([z11.string(), z11.array(z11.string()), z11.boolean(), z11.number(), z11.null()]).optional()
}).loose());
var WRITE_MODES = z11.enum(["over-write", "clear", "append", "extend", "set", "+=", "-=", "*=", "/=", "remove-first", "remove-last"]);
var HTTP_METHODS = z11.enum(["get", "post", "put", "patch", "delete", "head"]);
function activationProof(routes) {
  const interned = /* @__PURE__ */ new Map();
  const intern = (key, value) => {
    let result = interned.get(key);
    if (!result) {
      result = { ...value, id: interned.size };
      interned.set(key, result);
    }
    return result;
  };
  const always = intern("always", { kind: "always", terms: [] });
  const combine = (kind, inputs) => {
    let terms = [...new Map(inputs.flatMap((input) => input.kind === kind ? input.terms : [input]).map((term) => [term.id, term])).values()];
    if (kind === "all") terms = terms.filter((term) => term !== always);
    else if (terms.includes(always)) return always;
    if (!terms.length) return always;
    if (kind === "any") {
      const groups = /* @__PURE__ */ new Map();
      for (const term of terms) {
        const factors = term.kind === "all" ? term.terms : [term];
        for (const factor of factors) if (factor.kind === "route") {
          const base = factors.filter((item) => item !== factor);
          const key = JSON.stringify([factor.decision, base.map((item) => item.id).sort((a, b) => a - b)]);
          const group = groups.get(key) ?? { base, decision: factor.decision, members: /* @__PURE__ */ new Map() };
          group.members.set(factor.route, term);
          groups.set(key, group);
        }
      }
      for (const group of groups.values()) if (routes.get(group.decision)?.every((route) => group.members.has(route))) {
        const members = new Set(group.members.values());
        return combine("any", [...terms.filter((term) => !members.has(term)), combine("all", group.base)]);
      }
    }
    if (terms.length === 1) return terms[0];
    terms.sort((a, b) => a.id - b.id);
    return intern(`${kind}:${terms.map((term) => term.id).join(",")}`, { kind, terms });
  };
  const proofs = /* @__PURE__ */ new Map();
  const implies = (source, target) => {
    if (source === target || target === always) return true;
    const key = `${source.id}:${target.id}`, known = proofs.get(key);
    if (known !== void 0) return known;
    const result = source.kind === "any" ? source.terms.every((term) => implies(term, target)) : target.kind === "all" ? target.terms.every((term) => implies(source, term)) : source.kind === "all" && source.terms.some((term) => implies(term, target)) || target.kind === "any" && target.terms.some((term) => implies(source, term));
    proofs.set(key, result);
    return result;
  };
  return {
    always,
    implies,
    merge: (terms) => combine("any", terms),
    branch: (source, decision, route) => combine("all", [
      source,
      intern(JSON.stringify([decision, route]), { kind: "route", terms: [], decision, route })
    ])
  };
}
function workflowGraph(content, inputs, allowLocal, purpose = "run", limits = { iterationItems: 1e3, iterationDepth: 3, parallelism: 4 }) {
  const document = parseDocument4(z11.string().max(2 * 1024 * 1024).parse(content), { uniqueKeys: true });
  if (document.errors.length) throw new Error("Invalid workflow YAML");
  const parsed = schema.parse(document.toJS({ maxAliasCount: 0 }));
  const saved = parsed.workflow.graph, chat = parsed.app.mode === "advanced-chat";
  const savedIds = new Set(saved.nodes.map((item) => item.id));
  if (savedIds.size !== saved.nodes.length) throw new Error("Duplicate node identifiers");
  if (saved.edges.some((edge) => !savedIds.has(edge.source) || !savedIds.has(edge.target))) {
    throw new Error("Connection references a missing node");
  }
  const active = new Set(saved.nodes.filter((item) => item.data.type === "start" && !ownerOf(item)).map((item) => item.id));
  for (const id3 of active) {
    for (const edge of saved.edges) if (edge.source === id3) active.add(edge.target);
    for (const child of saved.nodes) if (ownerOf(child) === id3 && Object.values(CONTAINERS).includes(child.data.type)) active.add(child.id);
  }
  const graph = {
    nodes: saved.nodes.filter((item) => active.has(item.id)),
    edges: saved.edges.filter((edge) => active.has(edge.source) && active.has(edge.target))
  };
  const conversation = new Set((parsed.workflow.conversation_variables ?? []).map((item) => item.name));
  const errors = [];
  if (conversation.size !== (parsed.workflow.conversation_variables ?? []).length) errors.push("Duplicate conversation variable names");
  const byId = new Map(graph.nodes.map((item) => [item.id, item]));
  const nested = graph.nodes.filter((item) => ownerOf(item) !== void 0);
  const topLevel = graph.nodes.filter((item) => ownerOf(item) === void 0 && !Object.values(CONTAINERS).includes(item.data.type));
  const starts = topLevel.filter((item) => item.data.type === "start"), ends = topLevel.filter((item) => item.data.type === "end");
  if (chat) {
    if (starts.length !== 1 || !graph.nodes.some((item) => item.data.type === "answer")) errors.push("A chatflow requires one start and at least one answer");
  } else if (starts.length !== 1 || ends.length !== 1) errors.push("Exactly one start and one end are required");
  if (new Set(graph.edges.map((edge) => JSON.stringify([edge.source, edge.sourceHandle ?? "source", edge.target]))).size !== graph.edges.length) errors.push("Duplicate connections");
  const incoming = (id3) => graph.edges.filter((edge) => edge.target === id3);
  const outgoing = (id3) => graph.edges.filter((edge) => edge.source === id3);
  const guaranteed = /* @__PURE__ */ new Map();
  const upstream = /* @__PURE__ */ new Map();
  const fieldRoutes = /* @__PURE__ */ new Map();
  const validateScope = (nodes, entry, ancestors, inheritedFields = /* @__PURE__ */ new Map(), single = true) => {
    const localIds = new Set(nodes.map((item) => item.id));
    const localIncoming = (id3) => incoming(id3).filter((edge) => localIds.has(edge.source));
    const localOutgoing = (id3) => outgoing(id3).filter((edge) => localIds.has(edge.target));
    const pending = nodes.filter((item) => !localIncoming(item.id).length).map((item) => item.id);
    const degrees = new Map(nodes.map((item) => [item.id, localIncoming(item.id).length]));
    const order = [];
    const routeChoices = new Map(nodes.filter((item) => item.data.type === "if-else" || item.data.error_strategy === "fail-branch").map((item) => {
      const cases = z11.array(z11.object({ case_id: z11.string() })).safeParse(item.data.cases);
      return [item.id, item.data.error_strategy === "fail-branch" ? ["source", "fail-branch"] : cases.success ? [...cases.data.map((value) => value.case_id), "false"] : []];
    }));
    const proof = activationProof(routeChoices);
    const activations = /* @__PURE__ */ new Map();
    const predecessors = /* @__PURE__ */ new Map();
    while (pending.length) {
      const id3 = pending.shift();
      order.push(id3);
      const edges = localIncoming(id3);
      const before = new Set(edges.flatMap((edge) => [...predecessors.get(edge.source) ?? [], edge.source]));
      const activation = edges.length ? proof.merge(edges.map((edge) => {
        const source = activations.get(edge.source) ?? proof.always;
        return routeChoices.has(edge.source) ? proof.branch(source, edge.source, edge.sourceHandle ?? "source") : source;
      })) : proof.always;
      activations.set(id3, activation);
      predecessors.set(id3, before);
      upstream.set(id3, /* @__PURE__ */ new Set([...ancestors, ...before]));
      guaranteed.set(id3, /* @__PURE__ */ new Set([...ancestors, id3, ...[...before].filter((source) => proof.implies(activation, activations.get(source) ?? proof.always))]));
      const available = new Map(inheritedFields);
      for (const producer of nodes.filter((item) => item.data.error_strategy === "fail-branch")) {
        const active2 = activations.get(producer.id);
        if (!active2) continue;
        available.set(producer.id, new Set(["source", "fail-branch"].filter((route) => proof.implies(activation, proof.branch(active2, producer.id, route)))));
      }
      fieldRoutes.set(id3, available);
      for (const edge of localOutgoing(id3)) {
        const remaining = (degrees.get(edge.target) ?? 0) - 1;
        degrees.set(edge.target, remaining);
        if (!remaining) pending.push(edge.target);
      }
    }
    if (order.length !== nodes.length) errors.push("Graph contains a cycle");
    const terminals = nodes.filter((item) => !localOutgoing(item.id).length);
    if (single && terminals.length !== 1) errors.push("Each graph requires one common output node");
    for (const item of nodes) {
      if (item.id === entry ? localIncoming(item.id).length : !localIncoming(item.id).length) errors.push(`${item.id}: invalid incoming connections`);
      const edges = localOutgoing(item.id);
      if (item.data.type === "if-else") {
        const cases = z11.array(z11.object({ case_id: z11.string() })).safeParse(item.data.cases);
        const handles = cases.success ? [...cases.data.map((value) => value.case_id), "false"] : [];
        if (new Set(handles).size !== handles.length || edges.length !== handles.length || handles.some((handle) => edges.filter((edge) => edge.sourceHandle === handle).length !== 1)) {
          errors.push(`${item.id}: each condition case and false route requires exactly one connection`);
        }
      } else if (item.data.error_strategy === "fail-branch") {
        if (!["source", "fail-branch"].every((handle) => edges.some((edge) => (edge.sourceHandle ?? "source") === handle)) || edges.some((edge) => !["source", "fail-branch"].includes(edge.sourceHandle ?? "source"))) {
          errors.push(`${item.id}: connect both success and failure routes`);
        }
      } else if (edges.some((edge) => (edge.sourceHandle ?? "source") !== "source")) {
        errors.push(`${item.id}: remove connections for disabled error routes`);
      } else if ((item.data.type === "end" || item.data.type === "loop-end") && edges.length) {
        errors.push(`${item.id}: ${item.data.type === "end" ? "end" : "loop end"} nodes cannot have outgoing connections`);
      }
    }
    return terminals.length === 1 ? terminals[0] : void 0;
  };
  validateScope(topLevel, starts[0]?.id, /* @__PURE__ */ new Set(), /* @__PURE__ */ new Map(), !chat);
  for (const edge of graph.edges) {
    if (ownerOf(byId.get(edge.source)) !== ownerOf(byId.get(edge.target))) errors.push("Connections cannot cross a container boundary");
  }
  const owners = /* @__PURE__ */ new Map();
  for (const item of graph.nodes) {
    const chain = /* @__PURE__ */ new Set();
    let owner2 = ownerOf(item);
    while (owner2 !== void 0) {
      if (chain.has(owner2) || owner2 === item.id) {
        errors.push(`${item.id}: cyclic container ownership`);
        break;
      }
      chain.add(owner2);
      const parent = byId.get(owner2);
      if (!parent || !(parent.data.type in CONTAINERS)) {
        errors.push(`${item.id}: unknown container owner`);
        break;
      }
      owner2 = ownerOf(parent);
    }
    owners.set(item.id, chain);
    if (chain.size + (item.data.type in CONTAINERS ? 1 : 0) > limits.iterationDepth) errors.push(`${item.id}: container nesting exceeds limit`);
  }
  const loopLabels = (id3) => z11.array(z11.object({ label: z11.string() }).loose()).catch([]).parse(byId.get(id3)?.data.loop_variables ?? []).map((item) => item.label);
  const containerFields = (id3) => byId.get(id3)?.data.type === "iteration" ? ["item", "index", "total"] : loopLabels(id3);
  const containers = graph.nodes.filter((item) => item.data.type in CONTAINERS).sort((a, b) => (owners.get(a.id)?.size ?? 0) - (owners.get(b.id)?.size ?? 0));
  for (const container of containers) {
    const children = nested.filter((item) => ownerOf(item) === container.id);
    for (const child of children) if (["start", "end"].includes(child.data.type)) errors.push(`${child.id}: unsupported container child`);
    const iteration = container.data.type === "iteration";
    const terminal = validateScope(
      children,
      typeof container.data.start_node_id === "string" ? container.data.start_node_id : void 0,
      new Set(guaranteed.get(container.id)),
      fieldRoutes.get(container.id),
      iteration
    );
    const output = z11.array(z11.string()).safeParse(container.data.output_selector);
    if (iteration && terminal && output.success) {
      const producer = output.data[0];
      if (!guaranteed.get(terminal.id)?.has(producer)) errors.push(`${container.id}: iteration output must run on every branch`);
      if (byId.get(producer)?.data.error_strategy === "fail-branch" && !fieldRoutes.get(terminal.id)?.get(producer)?.has("source")) errors.push(`${container.id}: iteration output requires a guaranteed success route`);
    }
  }
  const reference2 = (item, selector2) => {
    const [source = "", field = ""] = selector2;
    if (source === "conversation") {
      if (!chat) throw new Error("Conversation variables are available in chatflows");
      if (!conversation.has(field)) throw new Error(`Unknown conversation variable: ${field}`);
      return;
    }
    if (source === "sys" || source === "env") return;
    if (owners.get(item.id)?.has(source) && containerFields(source).includes(field)) return;
    const producer = byId.get(source);
    if (item.data.type === "loop" && (source === item.id ? loopLabels(item.id).includes(field) : ownerOf(producer) === item.id && outputFields(producer?.data).includes(field))) return;
    const reachable = item.data.type === "variable-aggregator" ? upstream : guaranteed;
    if (source === item.id || !reachable.get(item.id)?.has(source)) throw new Error(`Reference ${selector2.join(".")} must point to an upstream node`);
    const routes = fieldRoutes.get(item.id)?.get(source);
    const fields2 = producer?.data.error_strategy === "fail-branch" ? [...routes?.has("source") ? outputFields(producer.data) : [], ...routes?.has("fail-branch") ? ["error_message", "error_type"] : []] : outputFields(producer?.data);
    if (!fields2.includes(field)) throw new Error(`Unknown upstream output: ${selector2.join(".")}`);
  };
  const namedMappings = (value) => {
    const mappings3 = z11.array(z11.object({ variable: z11.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/) }).loose()).parse(value ?? []);
    if (new Set(mappings3.map((item) => item.variable)).size !== mappings3.length) throw new Error("Duplicate variable names");
    return mappings3;
  };
  const childStart = (item, container) => {
    const label = container === "loop" ? "Loop" : "Iteration";
    const owner2 = byId.get(ownerOf(item) ?? "");
    if (owner2?.data.type !== container || owner2.data.start_node_id !== item.id) throw new Error(`${label} start must belong to its ${container}`);
    if (incoming(item.id).length || outgoing(item.id).length !== 1) throw new Error(`${label} start requires one child successor`);
  };
  for (const item of graph.nodes) {
    try {
      const data = item.data;
      const definition2 = workflowNode(data.type);
      if (purpose === "run" && !definition2) throw new Error(`Unsupported node type: ${data.type}`);
      if (data.retry_config !== void 0) workflowRetrySchema.parse(data.retry_config);
      const strategy = data.error_strategy === "none" ? void 0 : data.error_strategy ?? void 0;
      if (strategy !== void 0) {
        z11.enum(["fail-branch", "default-value"]).parse(strategy);
        if (strategy === "default-value") z11.array(z11.object({ key: z11.string(), type: z11.string(), value: z11.unknown() })).min(1).parse(data.default_value);
      }
      if ((data.retry_config || strategy) && !definition2?.recoverable) throw new Error("Retry and error routes require a code, HTTP, LLM or Agent node");
      if (["dsh-agent", "llm"].includes(data.type) && !agentNodeSchema.shape.model.safeParse(data.model).success) {
        throw new Error("Select a model for this node before saving or running");
      }
      switch (data.type) {
        case "start": {
          const fields2 = z11.array(z11.object({
            variable: z11.string().min(1),
            type: z11.enum(["text-input", "paragraph", "select", "number", "checkbox", "array", "file", "file-list", "json_object"]),
            required: z11.boolean().optional(),
            document_parser: z11.never().optional(),
            dsh: z11.object({ document_parser: z11.enum(["anydoc", "mineru", "none"]).optional() }).loose().optional()
          }).loose()).parse(data.variables);
          if (new Set(fields2.map((field) => field.variable)).size !== fields2.length) throw new Error("Duplicate input names");
          for (const field of fields2) {
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(field.variable)) throw new Error("Invalid input name");
            if (purpose === "save") continue;
            const value = inputs[field.variable];
            if ((value === void 0 || value === null) && !field.required) continue;
            if (field.type === "file-list" || field.type === "file") {
              const file = z11.object({ name: z11.string(), size: z11.number().int().min(0), path: z11.string().startsWith("attachments/") }).loose();
              const files = field.type === "file" ? value === void 0 || value === null ? [] : [file.parse(value)] : z11.array(file).parse(value ?? []);
              if (field.required && !files.length) throw new Error(`Files are required: ${field.variable}`);
              checkWorkflowFiles(workflowFileSettings.parse(field), files.map((item2) => item2.name));
            } else if (field.type === "json_object") z11.record(z11.string(), z11.json()).parse(value);
            else if (field.type === "number") z11.number().parse(value);
            else if (field.type === "checkbox") z11.boolean().parse(value);
            else if (field.type === "array") z11.array(z11.json()).max(limits.iterationItems).parse(value);
            else z11.string().parse(value);
          }
          continue;
        }
        case "iteration-start":
          childStart(item, "iteration");
          continue;
        case "loop-start":
          childStart(item, "loop");
          continue;
        case "iteration": {
          const config = z11.object({
            start_node_id: z11.string().min(1),
            iterator_selector: z11.array(z11.string()).min(2),
            output_selector: z11.array(z11.string()).min(2),
            is_parallel: z11.boolean().optional(),
            parallel_nums: z11.number().int().positive().optional(),
            flatten_output: z11.boolean().optional(),
            error_handle_mode: z11.enum(["terminated", "remove-abnormal-output"]).optional()
          }).parse(data);
          if (config.is_parallel && (config.parallel_nums === void 0 || config.parallel_nums > limits.parallelism)) {
            throw new Error("Parallel iteration concurrency must be explicit and within the configured limit");
          }
          const [inputId = "", inputField = ""] = config.iterator_selector;
          if (config.iterator_selector.length !== 2 || inputId === item.id || !guaranteed.get(item.id)?.has(inputId)) throw new Error("Iteration input must reference an upstream node");
          const child = byId.get(config.start_node_id);
          if (child?.data.type !== "iteration-start" || child.data.iteration_id !== item.id) throw new Error("Iteration start node is missing");
          const output = byId.get(config.output_selector[0]);
          if (output?.data.iteration_id !== item.id) throw new Error("Iteration output must reference a child node");
          if (!outputFields(output.data).includes(config.output_selector[1])) throw new Error("Unknown iteration output");
          const input = byId.get(inputId);
          if (input?.data.error_strategy === "fail-branch" && !fieldRoutes.get(item.id)?.get(input.id)?.has("source")) {
            throw new Error("Iteration input requires a guaranteed success route");
          }
          if (!(owners.get(item.id)?.has(inputId) ? containerFields(inputId) : outputFields(input?.data)).includes(inputField)) throw new Error("Unknown iteration input");
          if (config.output_selector.length !== 2) throw new Error("Iteration output selector must name one field");
          continue;
        }
        case "loop": {
          const config = z11.object({
            start_node_id: z11.string().min(1),
            loop_count: z11.number().int().min(1).max(limits.iterationItems),
            logical_operator: z11.enum(["and", "or"]).optional(),
            break_conditions: conditionSchema.optional(),
            error_handle_mode: z11.enum(["terminated", "continue-on-error"]).optional(),
            loop_variables: z11.array(z11.object({
              label: z11.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
              var_type: z11.enum(VALUE_TYPES),
              value_type: z11.enum(["variable", "constant"]),
              value: z11.unknown()
            }).loose()).optional()
          }).parse(data);
          const child = byId.get(config.start_node_id);
          if (child?.data.type !== "loop-start" || child.data.loop_id !== item.id) throw new Error("Loop start node is missing");
          const labels = (config.loop_variables ?? []).map((variable) => variable.label);
          if (new Set(labels).size !== labels.length) throw new Error("Duplicate loop variable names");
          break;
        }
        case "loop-end":
          if (![...owners.get(item.id) ?? []].some((owner2) => byId.get(owner2)?.data.type === "loop")) throw new Error("Loop end must be inside a loop");
          break;
        case "if-else":
          z11.array(z11.object({ case_id: z11.string().min(1), logical_operator: z11.enum(["and", "or"]), conditions: conditionSchema })).min(1).parse(data.cases);
          break;
        case "variable-aggregator": {
          const config = z11.object({
            output_type: z11.string(),
            variables: z11.array(z11.array(z11.string()).min(2)),
            advanced_settings: z11.object({ group_enabled: z11.boolean(), groups: z11.array(z11.object({
              group_name: z11.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
              output_type: z11.string(),
              variables: z11.array(z11.array(z11.string()).min(2)).min(1)
            }).loose()) }).loose().nullish()
          }).loose().parse(data);
          if (config.advanced_settings?.group_enabled) {
            const names = config.advanced_settings.groups.map((group) => group.group_name);
            if (!names.length || new Set(names).size !== names.length) throw new Error("Variable groups need distinct names");
          } else if (!config.variables.length) throw new Error("Choose at least one variable to aggregate");
          break;
        }
        case "assigner":
          for (const assignment of z11.array(z11.object({
            variable_selector: z11.array(z11.string()).min(2),
            input_type: z11.enum(["variable", "constant"]),
            operation: WRITE_MODES,
            value: z11.unknown()
          }).loose()).min(1).parse(data.items)) {
            const [target = "", label = ""] = assignment.variable_selector;
            if (chat && target === "conversation") continue;
            if (!owners.get(item.id)?.has(target) || byId.get(target)?.data.type !== "loop" || !loopLabels(target).includes(label)) {
              throw new Error(chat ? "Variable assigners write conversation variables or the variables of an enclosing loop" : "Variable assigners write the variables of an enclosing loop");
            }
          }
          break;
        case "end":
          if (chat) throw new Error("End nodes belong to workflows; a chatflow replies through Answer nodes");
          if (!namedMappings(data.outputs).length) throw new Error("Declare at least one output");
          break;
        case "answer":
          if (!chat) throw new Error("Answer nodes belong to chatflows");
          if (!z11.string().parse(data.answer).trim()) throw new Error("Write the answer");
          break;
        case "template-transform":
          z11.string().min(1).parse(data.template);
          namedMappings(data.variables);
          break;
        case "code": {
          z11.enum(["python3", "javascript"]).parse(data.code_language);
          const code = z11.string().min(1).parse(data.code);
          if (data.code_language === "javascript") new Script(code);
          namedMappings(data.variables);
          if (workflowCodeEnvironment(data) === "local" && purpose === "run" && !allowLocal) throw new Error("Local code requires explicit confirmation");
          if (!Object.keys(z11.record(z11.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z11.unknown()).parse(data.outputs)).length) throw new Error("Declare at least one code output");
          z11.record(z11.string(), z11.object({ type: z11.enum(VALUE_TYPES) }).loose()).parse(data.outputs);
          break;
        }
        case "llm":
          z11.union([z11.array(z11.object({
            role: z11.enum(["system", "user", "assistant"]),
            text: z11.string(),
            edition_type: z11.enum(["basic", "jinja2"]).optional()
          }).loose()).min(1), z11.object({ text: z11.string() }).loose()]).parse(data.prompt_template);
          if (data.memory && !chat) throw new Error("Conversation memory is available in chatflows");
          z11.object({
            window: z11.object({ enabled: z11.boolean(), size: z11.number().int().min(1).max(500).nullish() }).loose(),
            query_prompt_template: z11.string().nullish()
          }).loose().nullish().parse(data.memory);
          {
            const vision2 = workflowVision(data);
            if (vision2 && vision2.length < 2) throw new Error("Choose the file variable the model sees");
          }
          if (data.structured_output_enabled === true) {
            z11.object({ schema: z11.object({ type: z11.literal("object"), properties: z11.record(z11.string(), z11.unknown()) }).loose() }).loose().parse(data.structured_output);
          }
          break;
        case "http-request": {
          z11.string().transform((method) => method.toLowerCase()).pipe(HTTP_METHODS).parse(data.method);
          z11.string().min(1).parse(data.url);
          const body = z11.object({
            type: z11.enum(["none", "form-data", "x-www-form-urlencoded", "raw-text", "json", "binary"]),
            data: z11.union([z11.string(), z11.array(z11.object({ type: z11.enum(["text", "file"]).optional() }).loose())]).optional()
          }).loose().optional().parse(data.body);
          if (body?.type === "binary" || Array.isArray(body?.data) && body.data.some((field) => field.type === "file")) {
            throw new Error("Sending files arrives with workflow files");
          }
          const authorization = z11.object({ type: z11.enum(["no-auth", "api-key"]), config: z11.object({
            type: z11.enum(["basic", "bearer", "custom"]),
            api_key: z11.string(),
            header: z11.string().nullish()
          }).loose().nullish() }).loose().optional().parse(data.authorization);
          if (authorization?.type === "api-key" && !authorization.config?.api_key) throw new Error("Enter the API key, preferably as a secret environment variable");
          if (data.ssl_verify === false) throw new Error("Certificate verification cannot be disabled");
          break;
        }
        case "document-extractor":
          z11.array(z11.string()).min(2).parse(data.variable_selector);
          break;
        case "knowledge-retrieval":
          if (purpose === "run") {
            z11.array(z11.string()).min(2, "Knowledge retrieval needs a query variable").parse(data.query_variable_selector ?? []);
            z11.array(z11.string().regex(/^\d{1,18}$/, "Choose platform knowledge bases for knowledge retrieval")).min(1, "Choose platform knowledge bases for knowledge retrieval").max(50).parse(data.dataset_ids ?? []);
          }
          break;
        case "dsh-agent": {
          namedMappings(data.variables);
          if (purpose === "save") {
            agentNodeSchema.shape.task.parse(data.task);
            agentNodeSchema.shape.model.parse(data.model);
            agentNodeSchema.shape.max_steps.parse(data.max_steps);
            agentNodeSchema.shape.timeout_seconds.parse(data.timeout_seconds);
            agentNodeSchema.shape.approval.parse(data.approval);
          }
          const agent = purpose === "run" ? agentNodeSchema.parse(data) : void 0;
          if (agent && agent.execution.environment === "local" && agent.resources.skill.length > 0 && !allowLocal) throw new Error("Local Agent requires explicit confirmation");
          if (agent && agent.execution.environment === "sandbox" && agent.resources.skill.some((key) => !agent.skill_assets?.[key])) throw new Error("Upload selected remote skills before running");
          break;
        }
      }
      if (data.type === "dsh-agent") bindAgentText(item);
      for (const selector2 of definition2?.references(data) ?? []) reference2(item, selector2);
    } catch (error) {
      errors.push(`${item.data.title || item.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (errors.length) throw new PlatformError(422, errors.join("\n"), "WORKFLOW_INVALID");
  return graph;
}
var NOT_SINGLE_STEP = /* @__PURE__ */ new Set(["start", "end", "answer", "iteration", "iteration-start", "loop", "loop-start", "loop-end"]);
function workflowNodeGraph(content, nodeId, allowLocal) {
  const document = parseDocument4(z11.string().max(2 * 1024 * 1024).parse(content), { uniqueKeys: true });
  if (document.errors.length) throw new Error("Invalid workflow YAML");
  const item = schema.parse(document.toJS({ maxAliasCount: 0 })).workflow.graph.nodes.find((candidate) => candidate.id === nodeId);
  if (!item) throw new PlatformError(404, "The node is not in this workflow", "WORKFLOW_INVALID");
  const definition2 = workflowNode(item.data.type);
  if (!definition2 || NOT_SINGLE_STEP.has(item.data.type)) {
    throw new PlatformError(422, `${item.data.type} nodes run only as part of the whole workflow`, "WORKFLOW_INVALID");
  }
  if (definition2.placement(item.data) === "local" && !allowLocal) throw new PlatformError(422, "Local execution requires explicit confirmation", "WORKFLOW_INVALID");
  bindAgentText(item);
  return { nodes: [item], edges: [] };
}

// src/runtime/debug.js
import { randomUUID as randomUUID5 } from "node:crypto";
import { z as z19 } from "zod";

// src/runtime/http.js
import Ajv from "ajv";
import { z as z12 } from "zod";
var strings = z12.record(z12.string(), z12.string()).default({});
var definition = z12.strictObject({
  name: z12.string().min(1).max(120),
  description: z12.string().max(4e3),
  input_schema: z12.object({ type: z12.literal("object") }).loose(),
  request: z12.strictObject({
    url: z12.url(),
    method: z12.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]),
    headers: strings,
    query: strings,
    body: z12.json().optional()
  })
});
var placeholder = /\{\{([a-zA-Z_]\w*)\}\}/g;
function destination(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("\u9884\u89C8\u4EC5\u652F\u6301\u4E0D\u542B\u767B\u5F55\u4FE1\u606F\u7684 HTTPS \u5730\u5740");
  return url;
}
async function request(url, method, headers, body, signal, timeoutMs, limit2) {
  for (const [key, value] of headers) {
    if (/auth|cookie|token|secret|credential|api[-_]key|^(host|content-length|connection|transfer-encoding)$/i.test(key) || value.includes("${")) throw new Error("\u8BE5\u8BF7\u6C42\u5934\u4E0D\u80FD\u7528\u4E8E\u5DE5\u4F5C\u6D41\u9884\u89C8\uFF1A" + key);
  }
  const response = await fetch(url, {
    method,
    headers,
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    redirect: "error",
    credentials: "omit"
  });
  const chunks = [];
  let size = 0;
  if (response.body) for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit2) throw new Error("HTTP \u54CD\u5E94\u8FC7\u957F");
    chunks.push(chunk);
  }
  return {
    status: response.status,
    bytes: Buffer.concat(chunks),
    headers: [...response.headers].filter(([name2]) => name2 !== "set-cookie")
  };
}
async function httpNode(payload, signal, approve, limit2) {
  const url = destination(payload.url);
  const headers = new Headers(payload.headers);
  if (!payload.ssl_verify) throw new Error("\u9884\u89C8\u9700\u8981\u542F\u7528\u8BC1\u4E66\u6821\u9A8C");
  if (!await approve(payload.method + " " + url.origin, { path: url.pathname, query: [...url.searchParams.keys()] }, signal)) {
    throw new Error("\u5DF2\u62D2\u7EDD HTTP \u8BF7\u6C42");
  }
  const timeout = payload.timeout?.length ? Math.min(9e4, Math.max(1, ...payload.timeout) * 1e3) : 3e4;
  const body = payload.body ? Buffer.from(payload.body, "base64") : void 0;
  const result = await request(url, payload.method, headers, body, signal, timeout, limit2);
  return { status: result.status, headers: result.headers, body: result.bytes.toString("base64") };
}
function bindHttp(record3, name2, signal, limit2) {
  if (record3.kind !== "tool") throw new Error("\u8BF7\u9009\u62E9\u5DF2\u5B89\u88C5\u7684 HTTP \u5DE5\u5177");
  const spec = definition.parse(JSON.parse(record3.content));
  const options = spec.request;
  const base = destination(options.url);
  if (base.search || base.origin.includes("{{")) throw new Error("HTTP \u6A21\u677F\u4E0D\u80FD\u4FEE\u6539\u670D\u52A1\u5730\u5740\uFF0C\u67E5\u8BE2\u53C2\u6570\u8BF7\u4F7F\u7528 query");
  const validate = new Ajv({ strict: false, ownProperties: true }).compile(spec.input_schema);
  return {
    definition: { name: name2, description: spec.name + ": " + spec.description, parameters: spec.input_schema },
    label: spec.name + " \xB7 " + options.method + " " + base.origin,
    async call(args) {
      if (!validate(args)) throw new Error("HTTP \u5DE5\u5177\u53C2\u6570\u4E0D\u5339\u914D\uFF1A" + validate.errors[0].message);
      function get(key) {
        if (!Object.hasOwn(args, key)) throw new Error("\u7F3A\u5C11\u53C2\u6570\uFF1A" + key);
        return args[key];
      }
      function render2(text, path = false) {
        return text.replace(placeholder, (_, key) => {
          const value = get(key);
          if (value !== null && typeof value === "object") throw new Error("\u8BF7\u4F20\u5165\u6807\u91CF\u53C2\u6570\uFF1A" + key);
          if (path && (value === "." || value === "..")) throw new Error("\u65E0\u6548\u8DEF\u5F84\u53C2\u6570");
          return path ? encodeURIComponent(String(value)) : String(value);
        });
      }
      function substitute2(value) {
        if (typeof value === "string") {
          const match = /^\{\{([a-zA-Z_]\w*)\}\}$/.exec(value);
          return match ? get(match[1]) : render2(value);
        }
        if (Array.isArray(value)) return value.map(substitute2);
        if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute2(v)]));
        return value;
      }
      const url = destination(render2(options.url, true));
      if (url.origin !== base.origin) throw new Error("HTTP \u8BF7\u6C42\u5730\u5740\u53D1\u751F\u53D8\u5316");
      for (const [k, v] of Object.entries(options.query)) {
        const key = /^\{\{([a-zA-Z_]\w*)\}\}$/.exec(v)?.[1];
        if (key && Object.hasOwn(spec.input_schema.properties ?? {}, key) && !Object.hasOwn(args, key)) continue;
        url.searchParams.set(k, render2(v));
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(options.headers)) headers.set(k, render2(v));
      const body = JSON.stringify(substitute2(options.body));
      if (body && !headers.has("content-type")) headers.set("Content-Type", "application/json");
      const result = await request(url, options.method, headers, body, signal, 3e4, limit2);
      return { structuredContent: { status: result.status, body: result.bytes.toString("utf8") } };
    }
  };
}

// src/runtime/workflow-native-engine.ts
import { randomUUID as randomUUID3 } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

// src/runtime/workflow-native-nodes.ts
import { isDeepStrictEqual } from "node:util";
import { z as z14 } from "zod";

// src/runtime/workflow-native-nodes-host.ts
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";

// src/runtime/workflow-native-nodes-values.ts
import { z as z13 } from "zod";
var recordSchema = z13.record(z13.string(), z13.json());
function nodeRecord(value) {
  return recordSchema.parse(value);
}
function nodeRecords(value) {
  return recordSchema.array().parse(value ?? []);
}
function selection(value) {
  return z13.array(z13.string()).parse(value);
}
function display(value) {
  return value == null ? "" : typeof value === "string" ? value : JSON.stringify(value);
}
var reference = /\{\{#([\w-]+(?:\.[\w-]+)+)#\}\}/g;
function substitute(value, read) {
  return String(value ?? "").replace(reference, (_token, path) => {
    const selected = read(path.split("."));
    return path === "sys.files" && Array.isArray(selected) && !selected.length ? "" : display(selected);
  });
}
function dynamic(value, read) {
  if (Array.isArray(value)) return value.map((v) => dynamic(v, read));
  if (typeof value !== "string") return value;
  const m = /^\{\{#([\w-]+(?:\.[\w-]+)+)#\}\}$/.exec(value.trim());
  return m ? read(m[1].split(".")) ?? null : substitute(value, read);
}
function mapped(value, read) {
  return Object.fromEntries(nodeRecords(value).map((item) => [String(item.variable), read(selection(item.value_selector)) ?? null]));
}

// src/runtime/workflow-native-nodes-host.ts
var templateModule = createRequire(import.meta.url).resolve("@huggingface/jinja");
var render = `
const {parentPort, workerData} = require('node:worker_threads')
try {
  const {Template, Interpreter} = require(workerData.module)
  const evaluate = Interpreter.prototype.evaluate
  Interpreter.prototype.evaluate = function(node, env) {
    if (node?.type === 'BinaryExpression' && node.operator.value === '*') {
      const left = this.evaluate(node.left, env), right = this.evaluate(node.right, env)
      const string = typeof left.value === 'string' ? left.value : right.value
      const count = typeof left.value === 'string' ? right.value : left.value
      if (typeof string === 'string' && Number.isSafeInteger(count)) {
        if (Buffer.byteLength(string) * Math.max(count, 0) > workerData.limit) {
          const error = Error('Template output exceeds limit'); error.overLimit = true; throw error
        }
        return evaluate.call(this, {type:'StringLiteral', value:string.repeat(Math.max(count, 0))}, env)
      }
      if (typeof left.value === 'number' && typeof right.value === 'number') {
        const product = left.value * right.value
        if (!Number.isFinite(product)) throw Error('Non-finite template arithmetic')
        return evaluate.call(this, {type: Number.isInteger(product) ? 'IntegerLiteral' : 'FloatLiteral', value: product}, env)
      }
    }
    const result = evaluate.call(this, node, env)
    if (typeof result?.value === 'number' && !Number.isFinite(result.value)) throw Error('Non-finite template arithmetic')
    return result
  }
  const output = new Template(workerData.template).render(workerData.inputs)
  if (Buffer.byteLength(output) > workerData.limit) parentPort.postMessage({overLimit:true})
  else parentPort.postMessage({output})
} catch (error) { parentPort.postMessage({error: error.message, overLimit: error.overLimit === true}) }`;
async function renderTemplate(template, inputs, ctx) {
  ctx.signal.throwIfAborted();
  if (template === '{{ "" }}') return "";
  const plain2 = /\{\{\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\}\}/g;
  if (!/\{[%#{]/.test(template.replace(plain2, ""))) {
    let bytes = Buffer.byteLength(template.replace(plain2, ""));
    const output = template.replace(plain2, (_marker, path) => {
      let value = inputs;
      for (const part of path.split(".")) {
        if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, part)) throw new Error(`Undefined template variable: ${path}`);
        value = value[part];
      }
      const rendered = display(value);
      bytes += Buffer.byteLength(rendered);
      if (bytes > ctx.outputBytes) throw new WorkflowOutputLimitError("Template output exceeds limit");
      return rendered;
    });
    if (Buffer.byteLength(output) > ctx.outputBytes) throw new WorkflowOutputLimitError("Template output exceeds limit");
    return output;
  }
  return new Promise((resolve2, reject) => {
    const worker = new Worker(render, {
      eval: true,
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 64 },
      workerData: { module: templateModule, template, inputs, limit: ctx.outputBytes }
    });
    const abort = () => {
      void worker.terminate();
      reject(ctx.signal.reason);
    };
    worker.once("message", (message) => {
      if (message.output !== void 0) resolve2(message.output);
      else if (message.overLimit) reject(new WorkflowOutputLimitError("Template output exceeds limit"));
      else reject(new Error(message.error));
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      ctx.signal.removeEventListener("abort", abort);
      if (code) reject(new Error(`Template worker exited with code ${code}`));
    });
    ctx.signal.addEventListener("abort", abort, { once: true });
    if (ctx.signal.aborted) abort();
  });
}
async function modelNode(nodeId, d, ctx) {
  const model3 = nodeRecord(d.model), parameters = nodeRecord(model3.completion_params ?? {});
  const promptConfig = nodeRecord(d.prompt_config ?? {}), context = nodeRecord(d.context ?? {});
  const source = context.enabled ? ctx.read(selection(context.variable_selector)) : null;
  const entries = Array.isArray(source) ? source : [];
  const knowledge = entries.length ? entries.map((item) => typeof item === "object" && item && !Array.isArray(item) ? display(item.content) : display(item)).join("\n") : display(source);
  if (entries.length) {
    const resources = entries.flatMap((item) => item && typeof item === "object" && !Array.isArray(item) ? [{ ...nodeRecord(item.metadata ?? {}), content: item.content ?? "", title: item.title ?? "" }] : []);
    if (resources.length) await ctx.event("RetrieverResources", { node_id: nodeId, resources });
  }
  const prompts = nodeRecords(Array.isArray(d.prompt_template) ? d.prompt_template : [d.prompt_template]);
  const messages = [];
  for (const prompt of prompts) {
    const text = prompt.edition_type === "jinja2" ? await renderTemplate(String(prompt.jinja2_text || prompt.text || ""), mapped(promptConfig.jinja2_variables, ctx.read), ctx) : substitute(prompt.text, ctx.read).replaceAll("{{#context#}}", () => knowledge);
    messages.push({ role: prompt.role ?? "user", content: text });
  }
  if (ctx.conversation && d.memory) {
    const memory = nodeRecord(d.memory), window = nodeRecord(memory.window ?? {});
    const turns = ctx.conversation.history.slice(-Number(window.size ?? 10));
    const history = turns.flatMap((turn) => [{ role: "user", content: turn.query }, { role: "assistant", content: turn.answer }]);
    if (ctx.conversation.summary) history.unshift({ role: "user", content: "Summary of the earlier conversation:\n" + ctx.conversation.summary }, { role: "assistant", content: "Understood." });
    const first = messages.findIndex((m) => m.role !== "system");
    messages.splice(first < 0 ? messages.length : first, 0, ...history);
    const query = memory.query_prompt_template ? substitute(memory.query_prompt_template, ctx.read) : display(ctx.read(["sys", "query"]));
    const last = messages.at(-1);
    if (query && !(last?.role === "user" && last.content === query)) messages.push({ role: "user", content: query });
  }
  const vision2 = workflowVision(d);
  if (vision2) {
    const referenced = ctx.read(vision2), files = Array.isArray(referenced) ? referenced : referenced ? [referenced] : [];
    let user = messages.findLast((message) => message.role === "user");
    if (!user) {
      user = { role: "user", content: "" };
      messages.push(user);
    }
    user.content = [{ type: "text", data: display(user.content) }, ...files.map((file) => {
      const upload = nodeRecord(file);
      return { type: "image", url: "dsh-file:" + String(upload.path) };
    })];
  }
  const stop = Array.isArray(parameters.stop) ? parameters.stop : [];
  let response = "", tail = "", thinking = false;
  const separated = d.reasoning_format === "separated";
  const fields2 = { text: { value: "", trailing: "" }, reasoning_content: { value: "", trailing: "" } };
  function accept(part) {
    const field = thinking ? "reasoning_content" : "text";
    const selected = fields2[field];
    const value = (selected.value ? selected.trailing + part : part.trimStart()).trimEnd();
    selected.trailing = (selected.trailing + part).match(/\s*$/)?.[0] ?? "";
    if (value) {
      selected.value += value;
      ctx.publicText(value, field);
    }
  }
  function consume(part, final = false) {
    tail += part;
    while (tail) {
      const tag = thinking ? "</think>" : "<think>", boundary = tail.toLowerCase().indexOf(tag);
      if (boundary >= 0) {
        accept(tail.slice(0, boundary));
        tail = tail.slice(boundary + tag.length);
        thinking = !thinking;
      } else {
        let keep = 0;
        if (!final) {
          for (let n = 1; n < tag.length; n++) if (tail.toLowerCase().endsWith(tag.slice(0, n))) keep = n;
        }
        accept(keep ? tail.slice(0, -keep) : tail);
        tail = keep ? tail.slice(-keep) : "";
        break;
      }
    }
  }
  const result = nodeRecord(await ctx.call("llm", {
    model: { provider: String(model3.provider), name: String(model3.name) },
    messages,
    parameters,
    stop,
    json_schema: d.structured_output_enabled ? nodeRecord(d.structured_output).schema ?? null : null
  }, (text) => {
    if (separated) consume(text);
    else {
      response += text;
      ctx.publicText(text);
    }
  }));
  if (separated) consume("", true);
  return {
    inputs: { model_provider: model3.provider ?? "", model_name: model3.name ?? "" },
    outputs: {
      text: separated ? fields2.text.value : response,
      reasoning_content: fields2.reasoning_content.value,
      usage: result.usage ?? {},
      ...result.structured_output ? { structured_output: result.structured_output } : {}
    },
    processData: {
      model_provider: model3.provider ?? "",
      model_name: model3.name ?? "",
      model_mode: model3.mode ?? "chat",
      prompts: messages
    }
  };
}
function pairs(value, ctx) {
  return String(value ?? "").split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const sep = line.indexOf(":");
    if (sep < 1) throw new Error("HTTP header or parameter requires a name and value");
    return [line.slice(0, sep).trim(), substitute(line.slice(sep + 1).trim(), ctx.read)];
  });
}
async function httpNode2(d, ctx) {
  const url = new URL(substitute(d.url, ctx.read)), headers = new Headers(pairs(d.headers, ctx));
  for (const [key, value] of pairs(d.params, ctx)) url.searchParams.append(key, value);
  const auth = nodeRecord(d.authorization ?? {});
  if (auth.type === "api-key") {
    const config = nodeRecord(auth.config), token = substitute(config.api_key, ctx.read);
    headers.set(String(config.header || "Authorization"), config.type === "bearer" ? "Bearer " + token : config.type === "basic" ? "Basic " + token : token);
  }
  const method = String(d.method).toUpperCase(), bodyConfig = nodeRecord(d.body ?? {});
  let body = Buffer.alloc(0);
  if (bodyConfig.type && bodyConfig.type !== "none") {
    const fields2 = typeof bodyConfig.data === "string" ? [{ value: bodyConfig.data }] : nodeRecords(bodyConfig.data);
    if (bodyConfig.type === "form-data") {
      const form = new FormData();
      for (const f of fields2) form.append(String(f.key ?? ""), substitute(f.value, ctx.read));
      const encoded = new Response(form);
      body = Buffer.from(await encoded.arrayBuffer());
      headers.set("Content-Type", encoded.headers.get("Content-Type"));
    } else if (bodyConfig.type === "x-www-form-urlencoded") {
      body = Buffer.from(new URLSearchParams(fields2.map((f) => [String(f.key ?? ""), substitute(f.value, ctx.read)])).toString());
      headers.set("Content-Type", "application/x-www-form-urlencoded");
    } else {
      const source = substitute(fields2[0]?.value, ctx.read);
      body = Buffer.from(bodyConfig.type === "json" ? JSON.stringify(JSON.parse(source)) : source);
      if (bodyConfig.type === "json") headers.set("Content-Type", "application/json");
    }
  }
  const timeouts = Object.values(nodeRecord(d.timeout ?? {})).filter((v) => typeof v === "number");
  const result = nodeRecord(await ctx.call("http", {
    url: url.href,
    method,
    headers: [...headers],
    body: body.toString("base64"),
    timeout: timeouts.length ? timeouts : null,
    ssl_verify: d.ssl_verify !== false
  }));
  const status = Number(result.status);
  if (status >= 400) throw new WorkflowNodeFailure(`HTTP request failed with status code ${status}`, status !== 401 && status !== 403 && ["GET", "HEAD"].includes(method));
  const safe = [...headers.keys()].map((k) => `${k.replace(/(^|-)[a-z]/g, (c) => c.toUpperCase())}: ******`).join("\r\n");
  const privateQuery = [...url.searchParams.keys()].some((key) => /authorization|api[-_]?key|token|secret|password/i.test(key));
  const target = String(d.url).includes("{{#env.") || String(d.params ?? "").includes("{{#env.") || privateQuery ? "[redacted]" : url.pathname + url.search;
  return {
    outputs: {
      status_code: status,
      body: Buffer.from(String(result.body), "base64").toString("utf8"),
      headers: Object.fromEntries(result.headers),
      files: []
    },
    processData: { request: `${method} ${target} HTTP/1.1\r
${safe}\r
` }
  };
}

// src/runtime/workflow-native-nodes.ts
function contains(haystack, needle) {
  return typeof haystack === "string" ? haystack.includes(display(needle)) : Array.isArray(haystack) ? haystack.some((item) => isDeepStrictEqual(item, needle)) : haystack !== null && typeof haystack === "object" && Object.hasOwn(haystack, String(needle));
}
function matches(item, read) {
  const actual = read(selection(item.variable_selector));
  let expected = dynamic(item.value ?? null, read);
  if (typeof actual === "boolean" && typeof expected === "string") {
    const parsed = JSON.parse(expected);
    if (typeof parsed !== "boolean" && typeof parsed !== "number") throw new Error("Invalid boolean condition value");
    expected = Boolean(parsed);
  }
  const empty = !actual || typeof actual === "object" && Object.keys(actual).length === 0;
  switch (item.comparison_operator) {
    case "empty":
      return empty;
    case "not empty":
      return !empty;
    case "null":
      return actual == null;
    case "not null":
      return actual != null;
    case "exists":
      return actual != null;
    case "not exists":
      return actual == null;
    case "contains":
      return contains(actual, expected);
    case "not contains":
      return !contains(actual, expected);
    case "in":
      return contains(expected, actual);
    case "not in":
      return !contains(expected, actual);
    case "all of":
      return Array.isArray(expected) && expected.every((value) => contains(actual, value));
    case "start with":
      return typeof actual === "string" && actual.startsWith(display(expected));
    case "end with":
      return typeof actual === "string" && actual.endsWith(display(expected));
    case "is":
      return isDeepStrictEqual(actual, expected);
    case "is not":
      return actual != null && !isDeepStrictEqual(actual, expected);
    case "=":
      return Number(actual) === Number(expected);
    case "\u2260":
      return Number(actual) !== Number(expected);
    case ">":
      return Number(actual) > Number(expected);
    case "\u2265":
      return Number(actual) >= Number(expected);
    case "<":
      return Number(actual) < Number(expected);
    case "\u2264":
      return Number(actual) <= Number(expected);
    default:
      throw new Error("Unsupported workflow comparison");
  }
}
function nativeConditions(conditions3, logic, read) {
  const group = nodeRecords(conditions3);
  return logic === "or" ? group.some((item) => matches(item, read)) : group.every((item) => matches(item, read));
}
function assign(item, ctx) {
  const selector2 = selection(item.variable_selector), old = ctx.read(selector2);
  const value = item.input_type === "variable" ? ctx.read(selection(item.value)) : item.value;
  const array = () => {
    if (!Array.isArray(old)) throw new Error("Expected an array assignment target");
    return old;
  };
  let next;
  switch (item.operation) {
    case "clear":
      next = Array.isArray(old) ? [] : typeof old === "number" ? 0 : typeof old === "boolean" ? false : typeof old === "string" ? "" : {};
      break;
    case "append":
      next = [...array(), value ?? null];
      break;
    case "extend":
      if (!Array.isArray(value)) throw new Error("Expected an array to extend");
      next = [...array(), ...value];
      break;
    case "remove-first":
      next = array().slice(1);
      break;
    case "remove-last":
      next = array().slice(0, -1);
      break;
    case "set":
    case "over-write":
      next = typeof old === "number" ? Number(value) : typeof old === "boolean" && typeof value === "string" ? value === "true" : (Array.isArray(old) || old !== null && typeof old === "object") && typeof value === "string" ? z14.json().parse(JSON.parse(value)) : value ?? null;
      break;
    case "+=":
      next = Number(old) + Number(value);
      break;
    case "-=":
      next = Number(old) - Number(value);
      break;
    case "*=":
      next = Number(old) * Number(value);
      break;
    case "/=":
      next = Number(old) / Number(value);
      break;
    default:
      throw new Error("Unsupported variable assignment");
  }
  if (typeof next === "number" && !Number.isFinite(next)) throw new Error("Invalid numeric assignment");
  ctx.write(selector2, next);
}
async function executeNativeNode(node2, ctx) {
  ctx.signal.throwIfAborted();
  const d = node2.data, read = ctx.read;
  switch (d.type) {
    case "start": {
      const defaults = nodeRecords(d.variables).map((f) => [String(f.variable), f.type === "array" || f.type === "file-list" ? [] : f.type === "number" || f.type === "file" ? null : ""]);
      return { outputs: { ...Object.fromEntries(defaults), ...ctx.inputs } };
    }
    case "loop-start":
    case "iteration-start":
    case "loop-end":
      return { outputs: {} };
    case "end":
      return { outputs: mapped(d.outputs, read) };
    case "answer": {
      const files = [];
      const answer = String(d.answer).replace(reference, (_token, path) => {
        const value = read(path.split(".")), candidates = Array.isArray(value) ? value : [value];
        const uploads = candidates.filter((file) => !!file && typeof file === "object" && !Array.isArray(file) && typeof file.name === "string" && typeof file.path === "string" && typeof file.size === "number" && file.path.startsWith("attachments/"));
        if (uploads.length || path === "sys.files") {
          files.push(...uploads);
          return uploads.map((file) => `${String(file.mime_type ?? "").startsWith("image/") ? "!" : ""}[${String(file.name)}](dsh-file:${String(file.path)})`).join("\n");
        }
        if (Array.isArray(value)) return value.map((item) => "- " + display(item)).join("\n");
        return display(value);
      });
      return { outputs: { answer, files } };
    }
    case "template-transform": {
      const inputs = mapped(d.variables, read);
      return { inputs, outputs: { output: await renderTemplate(String(d.template), inputs, ctx) } };
    }
    case "if-else": {
      const found = nodeRecords(d.cases).find((c) => nativeConditions(c.conditions, c.logical_operator, read));
      const route = found ? String(found.case_id) : "false";
      return { outputs: { result: !!found, selected_case_id: found?.case_id ?? null }, route };
    }
    case "assigner":
      for (const i of nodeRecords(d.items)) assign(i, ctx);
      return { outputs: {} };
    case "variable-aggregator": {
      const first = (selectors2) => z14.array(z14.array(z14.string())).parse(selectors2).map((s) => read(s)).find((v) => v != null);
      const advanced = nodeRecord(d.advanced_settings ?? {});
      if (advanced.group_enabled) return { outputs: Object.fromEntries(nodeRecords(advanced.groups).map((g) => [String(g.group_name), { output: first(g.variables) ?? null }])) };
      return { outputs: { output: first(d.variables) ?? null } };
    }
    case "llm":
      return modelNode(node2.id, d, ctx);
    case "http-request":
      return httpNode2(d, ctx);
    case "code": {
      const inputs = mapped(d.variables, read);
      const outputs = nodeRecord(await ctx.call("code", { language: String(d.code_language), code: String(d.code), inputs }));
      for (const [key, rule] of Object.entries(nodeRecord(d.outputs))) {
        const type = String(nodeRecord(rule).type), value = outputs[key];
        const valid = (v, t) => t === "object" ? v !== null && typeof v === "object" && !Array.isArray(v) : typeof v === t;
        const array = /^array\[(\w+)\]$/.exec(type);
        if (!(array ? Array.isArray(value) && value.every((v) => valid(v, array[1])) : valid(value, type))) {
          throw new WorkflowNodeFailure(`Invalid code output: ${key}`, true);
        }
      }
      return { inputs, outputs };
    }
    case "dsh-agent": {
      const inputs = mapped(d.variables, read);
      return { inputs, outputs: nodeRecord(await ctx.call("agent", { inputs }, (text) => ctx.publicText(text))) };
    }
    case "document-extractor": {
      const raw = read(selection(d.variable_selector)), files = Array.isArray(raw) ? raw : [raw];
      const result = nodeRecord(await ctx.call("document", { files: files.map((v) => nodeRecord(v)), parser: String(d.parser ?? "anydoc") }));
      const texts = z14.array(z14.string()).parse(result.texts);
      return { inputs: { variable_selector: raw ?? null }, outputs: { text: Array.isArray(raw) ? texts : texts[0] ?? "" } };
    }
    case "knowledge-retrieval": {
      const query = display(read(selection(d.query_variable_selector)));
      if (!query.trim()) throw new Error("The query is empty");
      const filter = nodeRecord(d.metadata_filtering_conditions ?? {});
      const result = nodeRecord(await ctx.call("knowledge", {
        query,
        dataset_ids: z14.array(z14.string()).parse(d.dataset_ids ?? []),
        config: nodeRecord(d.multiple_retrieval_config ?? {}),
        metadata_filtering_mode: String(d.metadata_filtering_mode ?? "disabled"),
        metadata_filtering_conditions: { logical_operator: filter.logical_operator ?? "and", conditions: nodeRecords(filter.conditions).map((i) => ({ ...i, value: dynamic(i.value ?? null, read) })) },
        metadata_model: nodeRecord(d.metadata_model_config ?? {}).name ?? null
      }));
      return { inputs: { query }, outputs: { result: result.result ?? [] } };
    }
    default:
      throw new Error(`Unsupported workflow node: ${d.type}`);
  }
}

// src/runtime/workflow-native-engine.ts
var owner = (node2) => node2.data.iteration_id ?? node2.data.loop_id;
var dict = () => /* @__PURE__ */ Object.create(null);
var Variables = class {
  constructor(parent) {
    this.parent = parent;
  }
  parent;
  values = /* @__PURE__ */ new Map();
  set(id3, fields2) {
    this.values.set(id3, fields2);
  }
  get(id3) {
    return this.values.get(id3) ?? this.parent?.get(id3);
  }
  read([id3, ...path]) {
    if (id3 === void 0) return;
    let value = this.get(id3);
    for (const key of path) {
      if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) return;
      value = value[key];
    }
    return value;
  }
  write([id3, key], value) {
    if (!id3 || !key) throw new Error("A variable selector requires a node and field");
    const fields2 = this.get(id3) ?? dict();
    Object.defineProperty(fields2, key, { value, configurable: true, enumerable: true, writable: true });
    if (!this.get(id3)) this.set(id3, fields2);
  }
};
var Slots = class {
  constructor(free) {
    this.free = free;
  }
  free;
  waiting = [];
  async enter() {
    if (this.free > 0) {
      this.free--;
      return;
    }
    await new Promise((resolve2) => this.waiting.push(resolve2));
  }
  leave() {
    const next = this.waiting.shift();
    if (next) next();
    else this.free++;
  }
};
async function runNativeGraph(graph, options) {
  options.signal.throwIfAborted();
  const root = new Variables();
  root.set("env", Object.fromEntries((options.environment ?? []).map((v) => [v.name, v.value])));
  root.set("sys", { files: options.files ?? [], ...options.system });
  root.set("conversation", Object.fromEntries((options.conversation?.variables ?? []).map((v) => [v.name, v.value])));
  for (const { selector: selector2, value } of options.pool ?? []) root.write(selector2, value);
  const slots = new Slots(options.parallelism);
  const byId = new Map(graph.nodes.map((node2) => [node2.id, node2]));
  const groups = /* @__PURE__ */ new Map();
  const incoming = /* @__PURE__ */ new Map();
  const outgoing = /* @__PURE__ */ new Map();
  for (const node2 of graph.nodes) {
    const parent = options.node ? void 0 : owner(node2);
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push(node2);
  }
  for (const edge of graph.edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) throw new Error("Connection references a missing node");
    if (!incoming.has(edge.target)) incoming.set(edge.target, []);
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, []);
    incoming.get(edge.target).push(edge);
    outgoing.get(edge.source).push(edge);
  }
  let outputs = {};
  let totalTextBytes = 0;
  const streamed = /* @__PURE__ */ new Map();
  const responses = (groups.get(void 0) ?? []).filter((n) => ["answer", "end"].includes(n.data.type));
  const render2 = (node2, text) => {
    if (!text) return;
    totalTextBytes += Buffer.byteLength(text);
    if (totalTextBytes > options.outputBytes) throw new WorkflowOutputLimitError("Workflow run exceeds the configured output budget");
    options.publicText?.(text);
    if (node2.data.type === "answer") return event("AnswerChunk", { text });
  };
  const streamTarget = (node2, field) => {
    const edges = outgoing.get(node2.id);
    if (owner(node2) || !edges || edges.length !== 1 || node2.data.error_strategy && node2.data.error_strategy !== "none") return;
    const response = byId.get(edges[0].target);
    if (!response || owner(response) || incoming.get(response.id)?.length !== 1) return;
    if (response.data.type === "answer") {
      const marker = "{{#" + node2.id + "." + field + "#}}";
      const template = String(response.data.answer);
      const index = template.indexOf(marker);
      if (index >= 0) {
        const prefix = template.slice(0, index);
        if (!prefix.includes("{{#")) return { response, prefix };
      }
    } else if (response.data.type === "end" && responses.length === 1) {
      const selected = response.data.outputs;
      if (selected.length === 1 && selected[0]?.value_selector.join(".") === node2.id + "." + field) return { response, prefix: "" };
    }
  };
  const rootAbort = new AbortController();
  const signal = AbortSignal.any([options.signal, rootAbort.signal]);
  let eventTail = Promise.resolve();
  const event = (name2, data) => {
    eventTail = eventTail.then(() => options.event(name2, data));
    return eventTail;
  };
  const execution = async (node2, vars, path, nodeSignal) => {
    if (node2.data.type === "iteration-start" || node2.data.type === "loop-start") return "source";
    const executionId = randomUUID3();
    const last = path.at(-1);
    const identity = {
      id: executionId,
      node_id: node2.id,
      node_title: node2.data.title ?? node2.id,
      ...last ? { iteration: { ...last, path } } : {}
    };
    const isContainer = node2.data.type === "iteration" || node2.data.type === "loop";
    if (!isContainer) await slots.enter();
    try {
      nodeSignal.throwIfAborted();
      await event("NodeRunStartedEvent", identity);
      const retry = node2.data.retry_config ? workflowRetrySchema.parse(node2.data.retry_config) : void 0;
      for (let attempt = 0; ; attempt++) {
        let exposed = false;
        const ctx = {
          inputs: options.inputs,
          executionId,
          attempt,
          signal: nodeSignal,
          outputBytes: options.outputBytes,
          ...options.workspace !== void 0 ? { workspace: options.workspace } : {},
          ...options.files ? { files: options.files } : {},
          ...options.conversation ? { conversation: options.conversation } : {},
          read: (selector2) => {
            const value = vars.read(selector2);
            options.observeInput?.(executionId, selector2.join("."), value);
            return value;
          },
          write: (selector2, value) => {
            vars.write(selector2, value);
            if (selector2[0] === "conversation" && selector2[1]) {
              options.conversation?.update?.(selector2[1], value);
              void event("ConversationVariableUpdated", { name: selector2[1], value });
            }
          },
          call: async (service, payload, onChunk) => {
            try {
              return await options.call(node2.id, executionId, service, payload, onChunk, nodeSignal);
            } catch (error) {
              if (!(error instanceof WorkflowNodeFailure)) rootAbort.abort(error);
              throw error;
            }
          },
          publicText: (text, field = "text") => {
            const target = streamTarget(node2, field);
            if (!target || !text) return;
            exposed = true;
            const previous = streamed.get(target.response.id);
            const fragment = previous === void 0 ? target.prefix + text : text;
            streamed.set(target.response.id, (previous ?? "") + fragment);
            void render2(target.response, fragment)?.catch(() => {
            });
          },
          event
        };
        let result;
        try {
          result = isContainer ? await container(node2, vars, path, nodeSignal) : await executeNativeNode(node2, ctx);
        } catch (error) {
          if (error instanceof WorkflowOutputLimitError) rootAbort.abort(error);
          nodeSignal.throwIfAborted();
          const message = error instanceof Error ? error.message : String(error);
          const failure = { ...identity, error: message, node_run_result: { outputs: {} } };
          if (error instanceof WorkflowNodeFailure && error.retryable && !exposed && retry?.retry_enabled && attempt < retry.max_retries) {
            await event("NodeRunRetryEvent", { ...failure, retry_index: attempt + 1 });
            await delay(retry.retry_interval, void 0, { signal: nodeSignal });
            continue;
          }
          if (error instanceof WorkflowNodeFailure && ["fail-branch", "default-value"].includes(String(node2.data.error_strategy))) {
            const fallback = node2.data.error_strategy === "fail-branch" ? { error_message: message, error_type: error.name } : Object.fromEntries(node2.data.default_value.map((v) => [v.key, v.value]));
            vars.set(node2.id, fallback);
            await event("NodeRunExceptionEvent", { ...failure, node_run_result: { outputs: fallback } });
            return node2.data.error_strategy === "fail-branch" ? "fail-branch" : "source";
          }
          await event("NodeRunFailedEvent", failure);
          throw error;
        }
        nodeSignal.throwIfAborted();
        vars.set(node2.id, result.outputs);
        if (options.node) outputs = result.outputs;
        if (node2.data.type === "end" || node2.data.type === "answer") {
          if (node2.data.type === "end") outputs = result.outputs;
          const response = node2.data.type === "answer" ? result.outputs.answer : Object.values(result.outputs).map((v) => typeof v === "string" ? v : JSON.stringify(v)).join("\n");
          if (typeof response === "string") {
            const seen = streamed.get(node2.id) ?? "";
            if (response.startsWith(seen)) await render2(node2, response.slice(seen.length));
            else if (seen.includes("<think>")) {
              const visibleText = seen.replace(/<think>[\s\S]*?<\/think>\n?/g, "");
              if (response.startsWith(visibleText)) await render2(node2, response.slice(visibleText.length));
            }
            if (node2.data.type === "answer") outputs = { answer: String(outputs.answer ?? "") + response };
          }
        }
        await event("NodeRunSucceededEvent", { ...identity, node_run_result: {
          outputs: result.outputs,
          ...result.inputs ? { inputs: result.inputs } : {},
          ...result.processData ? { process_data: result.processData } : {}
        } });
        return result.route ?? "source";
      }
    } finally {
      if (!isContainer) slots.leave();
    }
  };
  async function scope(parent, vars, path, runSignal) {
    const nodes = groups.get(parent) ?? [];
    const member = new Set(nodes.map((n) => n.id));
    const abort = new AbortController();
    const localSignal = AbortSignal.any([runSignal, abort.signal]);
    const decisions = /* @__PURE__ */ new Map();
    const visiting = /* @__PURE__ */ new Set();
    const reached = /* @__PURE__ */ new Set();
    const schedule = (node2) => {
      const previous = decisions.get(node2.id);
      if (previous) return previous;
      if (visiting.has(node2.id)) throw new Error("Workflow contains a cycle");
      visiting.add(node2.id);
      const edges = (incoming.get(node2.id) ?? []).filter((e) => member.has(e.source));
      const upstream = edges.map((edge) => schedule(byId.get(edge.source)));
      visiting.delete(node2.id);
      const running = Promise.all(upstream).then(async (routes) => {
        if (edges.length && !edges.some((edge, i) => routes[i] === (edge.sourceHandle ?? "source"))) return null;
        localSignal.throwIfAborted();
        reached.add(node2.id);
        return execution(node2, vars, path, localSignal);
      }).catch((error) => {
        abort.abort(error);
        throw error;
      });
      decisions.set(node2.id, running);
      return running;
    };
    await Promise.allSettled(nodes.map(schedule));
    localSignal.throwIfAborted();
    return reached;
  }
  async function container(node2, parent, path, runSignal) {
    const data = node2.data;
    if (data.type === "iteration") {
      const items = parent.read(data.iterator_selector);
      if (!Array.isArray(items) || items.length > options.iterationItems) throw new Error("Iteration input exceeds the item limit or is not an array");
      const result = /* @__PURE__ */ new Map();
      const abort = new AbortController();
      const itemSignal = AbortSignal.any([runSignal, abort.signal]);
      let next = 0;
      const work = async () => {
        while (next < items.length) {
          itemSignal.throwIfAborted();
          const index = next++;
          const vars = new Variables(parent);
          vars.set(node2.id, { index, item: items[index], total: items.length, length: items.length });
          try {
            await scope(node2.id, vars, [...path, { nodeId: node2.id, index }], itemSignal);
            result.set(index, vars.read(data.output_selector) ?? null);
          } catch (error) {
            itemSignal.throwIfAborted();
            if (data.error_handle_mode !== "remove-abnormal-output") {
              abort.abort(error);
              throw error;
            }
          }
        }
      };
      const count = Math.min(items.length, data.is_parallel ? Number(data.parallel_nums) : 1);
      await Promise.allSettled(Array.from({ length: count }, work));
      itemSignal.throwIfAborted();
      const values = Array.from({ length: items.length }, (_, i) => i).filter((i) => result.has(i)).map((i) => result.get(i));
      return { outputs: { output: data.flatten_output !== false && values.every(Array.isArray) ? values.flat(1) : values } };
    }
    const variables = new Variables(parent);
    const fields2 = dict();
    for (const v of data.loop_variables ?? []) {
      fields2[v.label] = v.value_type === "constant" ? v.value : parent.read(v.value) ?? null;
    }
    variables.set(node2.id, fields2);
    const conditions3 = data.break_conditions ?? [];
    for (let index = 0; index < Number(data.loop_count); index++) {
      const round = new Variables(variables);
      try {
        const reached = await scope(node2.id, round, [...path, { nodeId: node2.id, index }], runSignal);
        if ([...reached].some((id3) => byId.get(id3)?.data.type === "loop-end")) break;
        if (conditions3.length && nativeConditions(conditions3, data.logical_operator, (selector2) => round.read(selector2))) break;
      } catch (error) {
        runSignal.throwIfAborted();
        if (data.error_handle_mode !== "continue-on-error") throw error;
      }
    }
    return { outputs: fields2 };
  }
  try {
    await scope(void 0, root, [], signal);
    await event("GraphRunSucceededEvent", { outputs });
    return outputs;
  } finally {
    rootAbort.abort();
  }
}

// src/runtime/workflow-knowledge.ts
import { z as z15 } from "zod";
var multipleConfig = z15.object({
  top_k: z15.number().int().min(1).max(20).nullish(),
  score_threshold: z15.number().min(0).max(1).nullish(),
  reranking_enable: z15.boolean().nullish(),
  reranking_mode: z15.enum(["reranking_model", "weighted_score"]).nullish(),
  reranking_model: z15.object({ provider: z15.string().nullish(), model: z15.string().max(200).nullish() }).loose().nullish(),
  weights: z15.object({ vector_setting: z15.object({ vector_weight: z15.number().min(0).max(1) }).loose().nullish() }).loose().nullish()
}).loose();
var condition = z15.object({
  name: z15.string().min(1).max(60),
  comparison_operator: z15.string().min(1).max(20),
  value: z15.union([z15.string().max(1e3), z15.number(), z15.array(z15.union([z15.string().max(1e3), z15.number()])).max(50), z15.null()]).optional()
});
var knowledgeCallSchema = z15.object({
  scope: z15.enum(["auto", "wiki", "original"]).optional(),
  query: z15.string().min(1).max(2e3),
  dataset_ids: z15.array(z15.string()).max(50),
  config: multipleConfig.default({}),
  metadata_filtering_mode: z15.enum(["disabled", "automatic", "manual"]).default("disabled"),
  metadata_filtering_conditions: z15.object({
    logical_operator: z15.enum(["and", "or"]).default("and"),
    conditions: z15.array(condition).max(20).default([])
  }).nullish(),
  metadata_model: z15.string().max(200).nullish(),
  source: z15.enum(["workflow", "agent"]).default("workflow")
});
function knowledgeSearchBody(input) {
  const parsed = knowledgeCallSchema.safeParse(input);
  if (!parsed.success) throw new WorkflowNodeFailure(`Invalid knowledge retrieval settings: ${z15.prettifyError(parsed.error)}`, false);
  const call = parsed.data;
  const ids = call.dataset_ids.filter((id3) => /^\d{1,18}$/.test(id3)).map(Number);
  if (!ids.length) throw new WorkflowNodeFailure("Choose platform knowledge bases for knowledge retrieval", false);
  const config = call.config;
  const rerank = config.reranking_enable === true && config.reranking_mode !== "weighted_score";
  const weight = config.weights?.vector_setting?.vector_weight;
  const conditions3 = call.metadata_filtering_conditions?.conditions ?? [];
  return {
    query: call.query,
    collection_ids: [...new Set(ids)],
    source: call.source,
    ...call.scope ? { scope: call.scope } : {},
    ...config.top_k ? { top_k: config.top_k } : {},
    ...typeof config.score_threshold === "number" ? { score_threshold: config.score_threshold } : {},
    ...typeof config.reranking_enable === "boolean" || config.reranking_mode ? { rerank } : {},
    ...rerank && config.reranking_model?.model ? { rerank_model: config.reranking_model.model } : {},
    ...!rerank && config.reranking_mode === "weighted_score" && weight !== void 0 ? { vector_weight: weight } : {},
    metadata_filtering_mode: call.metadata_filtering_mode === "manual" && !conditions3.length ? "disabled" : call.metadata_filtering_mode,
    ...call.metadata_filtering_mode === "manual" && conditions3.length ? { metadata_filtering_conditions: {
      logical_operator: call.metadata_filtering_conditions?.logical_operator ?? "and",
      conditions: conditions3.map((item) => ({ ...item, value: item.value ?? null }))
    } } : {},
    ...call.metadata_filtering_mode === "automatic" && call.metadata_model ? { metadata_model: call.metadata_model } : {}
  };
}
async function searchKnowledge(input, request2, outputBytes2, signal) {
  const body = knowledgeSearchBody(input);
  if (!request2) throw new WorkflowNodeFailure("Sign in to the platform to retrieve knowledge", false);
  let response;
  try {
    response = await request2("/knowledge/search", "POST", body, signal);
  } catch (error) {
    signal.throwIfAborted();
    throw new WorkflowNodeFailure(`Knowledge retrieval failed: ${error instanceof Error ? error.message : String(error)}`, true);
  }
  const items = z15.object({ items: z15.array(z15.json()) }).loose().parse(response).items;
  if (Buffer.byteLength(JSON.stringify(items)) > outputBytes2) throw new WorkflowNodeFailure("Retrieved chunks exceed the workflow output limit; lower Top K", false);
  return items;
}
var resource = z15.object({
  dataset_id: z15.coerce.string().nullish(),
  dataset_name: z15.string().nullish(),
  document_id: z15.coerce.string().nullish(),
  document_name: z15.string().nullish(),
  segment_id: z15.coerce.string().nullish(),
  segment_position: z15.number().nullish(),
  score: z15.number().nullish(),
  content: z15.string().nullish()
}).loose();

// src/runtime/mcp.js
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { z as z16 } from "zod";
async function resolveMcp(record3, grant, request2, signal) {
  if (record3.kind !== "mcp") throw new Error("\u8BF7\u9009\u62E9\u5DF2\u5B89\u88C5\u7684 MCP");
  const entries = Object.entries(JSON.parse(record3.content).mcpServers);
  if (entries.length !== 1) throw new Error("\u6BCF\u4E2A MCP \u8D44\u6E90\u9700\u8981\u6307\u5B9A\u4E00\u4E2A\u670D\u52A1");
  const [serverName, server] = entries[0];
  if (Object.keys(server.headers ?? {}).length) throw new Error("\u5DE5\u4F5C\u6D41\u4E0D\u652F\u6301\u5E26\u4E2A\u4EBA\u51ED\u636E\u7684 MCP");
  const settings = { serverName, headerName: "", credentialRef: "", timeoutMs: 3e4 };
  if (server.authentication === "platform") {
    const id3 = z16.string().regex(/^platform:\/\/[a-z][a-z0-9-]*$/).parse(server.url).slice(11);
    const registry = await request2("/mcp", "GET", null, signal);
    if (!registry.some((item) => item.id === id3)) throw new Error("\u8BE5 MCP \u672A\u5728\u5F53\u524D\u5E73\u53F0\u767B\u8BB0");
    return { ...settings, url: grant.base + "/" + id3 + "/mcp/", platformIdentity: true };
  }
  const url = new URL(server.url);
  if (server.authentication || url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) || url.username || url.password || url.hash || url.search) throw new Error("\u4E0D\u652F\u6301\u8BE5 MCP \u8FDE\u63A5\u65B9\u5F0F");
  return {
    ...settings,
    url: server.url,
    platformIdentity: false,
    timeoutMs: z16.number().int().min(1e3).max(12e4).parse(server.timeoutMs ?? 3e4),
    transport: z16.enum(["sse", "streamable-http"]).parse(server.transport ?? "streamable-http")
  };
}
function headerValues(rows) {
  const headers = new Headers();
  for (const { name: name2, value } of z16.array(z16.object({ name: z16.string().trim().min(1).max(100), value: z16.string().min(1).max(8192) })).max(16).parse(rows)) {
    if (!/^[a-z0-9_-]+$/i.test(name2) || /^(host|content-length|content-type|accept|connection|transfer-encoding|origin|proxy-.*|mcp-.*)$/i.test(name2) || headers.has(name2)) throw Error("\u8BF7\u6C42\u5934\u540D\u79F0\u65E0\u6548\u6216\u91CD\u590D");
    headers.set(name2, value);
  }
  return Object.fromEntries(headers);
}
async function discover(record3, grant, request2, signal) {
  return withMcp(["test"], () => record3, grant, request2, signal, (tools) => [...tools.values()].map((x) => ({ ...x.definition, name: x.label.split(" \xB7 ").at(-1) })));
}
async function withMcp(keys, load, grant, request2, signal, invoke) {
  const clients = [], tools = /* @__PURE__ */ new Map();
  try {
    for (const key of new Set(keys)) {
      const record3 = load(key);
      const config = await resolveMcp(record3, grant, request2, signal);
      if (!config.platformIdentity && !record3.resource?.own && !record3.tested && !record3.localApproved) throw Error("\u8BF7\u5148\u5728\u672C\u5730\u8D44\u6E90\u8BE6\u60C5\u4E2D\u6D4B\u8BD5\u5E76\u786E\u8BA4\u6B64 MCP \u670D\u52A1");
      const privateHeaders = record3.readHeaders ? await record3.readHeaders() : {};
      const Transport = config.transport === "sse" ? SSEClientTransport : StreamableHTTPClientTransport;
      const client = new Client({ name: "zhishu", version: "1.0.0" });
      clients.push(client);
      const transport = new Transport(new URL(config.url), {
        fetch: (url, init) => {
          if (config.platformIdentity ? String(url) !== config.url : new URL(url).origin !== new URL(config.url).origin) throw new Error("MCP \u5730\u5740\u4E0D\u5339\u914D");
          const headers = new Headers(init?.headers);
          if (config.platformIdentity) headers.set("Authorization", "Bearer " + grant.token);
          else for (const [name2, value] of Object.entries(privateHeaders)) headers.set(name2, value);
          const combined = [signal, init?.signal, AbortSignal.timeout(config.timeoutMs)].filter(Boolean);
          return fetch(url, { ...init, headers, redirect: "error", signal: AbortSignal.any(combined) });
        }
      });
      await client.connect(transport, { signal, timeout: config.timeoutMs });
      const options = { signal, timeout: config.timeoutMs };
      let cursor;
      do {
        const page = await client.listTools(cursor ? { cursor } : {}, options);
        for (const tool of page.tools) {
          const name2 = "mcp_" + clients.length + "_" + tool.name;
          if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name2) || tools.has(name2)) throw new Error("\u5E73\u53F0 MCP \u5DE5\u5177\u540D\u79F0\u65E0\u6548\u6216\u91CD\u590D");
          tools.set(name2, {
            definition: { name: name2, description: tool.description ?? tool.name, parameters: tool.inputSchema },
            label: config.serverName + " \xB7 " + tool.name,
            call: (args) => client.callTool({ name: tool.name, arguments: args }, void 0, options)
          });
        }
        if (tools.size > 1e3 || page.nextCursor && page.nextCursor === cursor) throw Error("MCP \u5DE5\u5177\u5217\u8868\u8D85\u51FA\u9650\u5236");
        cursor = page.nextCursor;
        signal.throwIfAborted();
      } while (cursor);
    }
    return await invoke(tools);
  } finally {
    await Promise.allSettled(clients.map((client) => client.close()));
  }
}

// src/runtime/workspace.js
import { z as z18 } from "zod";

// src/runtime/sandbox-transport.ts
import { randomUUID as randomUUID4 } from "node:crypto";
import { setTimeout as delay2 } from "node:timers/promises";
import { z as z17 } from "zod";
var contextSchema = z17.object({
  id: z17.uuid(),
  revision: z17.number().int(),
  pending: z17.boolean(),
  desired_state: z17.string(),
  observed_state: z17.string(),
  policy: z17.object({ command_seconds: z17.number().int().positive() })
});
var taskSchema = z17.object({
  id: z17.uuid(),
  state: z17.enum(["queued", "running", "finished", "cancelled", "unknown"]),
  uncertain: z17.boolean(),
  result: z17.unknown()
});
var SandboxUncertainError = class extends Error {
};
var SandboxTransport = class {
  /**
   * @param call - captured account HTTP operation.
   * @param conversation - durable Agent conversation identity for filesystem and subprocess operations.
   * @param pollMs - configured polling interval.
   * @param cleanupMs - bound for cancellation confirmation after caller cancellation.
   */
  constructor(call, conversation, pollMs, cleanupMs) {
    this.call = call;
    this.conversation = conversation;
    this.pollMs = pollMs;
    this.cleanupMs = cleanupMs;
  }
  call;
  conversation;
  pollMs;
  cleanupMs;
  context;
  tail = Promise.resolve();
  /**
   * Serialize one file or command operation with the conversation's existing tasks.
   * @param body - validated provider operation, without a request key.
   * @param signal - caller/account lifetime.
   * @returns confirmed task result; unknown outcomes reject and are never replayed.
   */
  execute(body, signal) {
    const pending = this.tail.then(() => this.perform(body, signal));
    this.tail = pending.catch(() => {
    });
    return pending;
  }
  /** Remove the workspace owned exclusively by this preview. */
  async release() {
    await this.tail;
    if (!this.context) return;
    await this.call(
      `/sandboxes/${this.context.id}/state`,
      AbortSignal.timeout(this.cleanupMs),
      { revision: this.context.revision, desired_state: "deleted" }
    );
    this.context = void 0;
  }
  async acquire(signal) {
    if (this.context?.observed_state === "running" && !this.context.pending && this.context.desired_state === "running") return this.context;
    while (true) {
      const context = contextSchema.parse(await this.call("/sandboxes/acquire", signal, { conversation_id: this.conversation }));
      this.context = context;
      if (context.observed_state === "error" || context.desired_state === "deleted") throw new Error("Sandbox allocation failed");
      if (!context.pending) {
        if (context.desired_state === "running" && context.observed_state === "running") return context;
        if (context.desired_state === "stopped" && context.observed_state === "stopped") {
          try {
            await this.call(`/sandboxes/${context.id}/state`, signal, { revision: context.revision, desired_state: "running" });
          } catch (error) {
            if (!(error instanceof PlatformError) || !["SANDBOX_REVISION", "SANDBOX_BUSY"].includes(error.code ?? "")) throw error;
          }
        }
      }
      await delay2(this.pollMs, void 0, { signal });
    }
  }
  async perform(body, signal) {
    signal.throwIfAborted();
    const context = await this.acquire(signal);
    const base = `/sandboxes/${context.id}/tasks`;
    const requestKey = randomUUID4();
    const payload = {
      ...body,
      request_key: requestKey,
      ...body.kind === "command" ? { timeout_seconds: context.policy.command_seconds } : {}
    };
    let task;
    try {
      task = taskSchema.parse(await this.call(base, signal, payload));
      while (task.state === "queued" || task.state === "running") {
        await delay2(this.pollMs, void 0, { signal });
        task = taskSchema.parse(await this.call(`${base}/${task.id}`, signal));
      }
    } catch (error) {
      const cleanup = AbortSignal.timeout(this.cleanupMs);
      try {
        if (!task) {
          const found = await this.call(`${base}?request_key=${requestKey}`, cleanup);
          if (found !== null) task = taskSchema.parse(found);
        }
        if (task && (task.state === "queued" || task.state === "running")) {
          await this.call(`${base}/${task.id}/cancel`, cleanup, {});
          do {
            await delay2(this.pollMs, void 0, { signal: cleanup });
            task = taskSchema.parse(await this.call(`${base}/${task.id}`, cleanup));
          } while (task.state === "queued" || task.state === "running");
        }
      } catch (cleanupError) {
        throw new SandboxUncertainError(
          `Sandbox result is uncertain (${context.id}, ${requestKey}); execution was not retried`,
          { cause: new AggregateError([error, cleanupError]) }
        );
      }
      if (!task && !(error instanceof PlatformError)) {
        throw new SandboxUncertainError(`Sandbox submission is uncertain (${context.id}, ${requestKey}); execution was not retried`, { cause: error });
      }
      if (signal.aborted && body.kind === "command" && task && !task.uncertain) {
        if (task.state === "finished") return task.result;
        if (task.state === "cancelled") return {
          exit_code: null,
          timed_out: false,
          cancelled: true,
          truncated: false,
          stdout: "",
          stderr: ""
        };
      }
      throw error;
    }
    if (task.uncertain || task.state === "unknown") throw new SandboxUncertainError(`Sandbox result is uncertain (${context.id}, ${requestKey}); execution was not retried`);
    if (task.state === "cancelled") throw new Error("Sandbox task cancelled");
    return task.result;
  }
};
function fileResult(value) {
  const result = z17.object({ file: z17.record(z17.string(), z17.unknown()) }).parse(value).file;
  if (typeof result.error === "string") throw new PlatformError(409, String(result.message), `SANDBOX_FILE_${result.error}`);
  return result;
}
var commandResultSchema = z17.object({
  exit_code: z17.number().int().nullable(),
  timed_out: z17.boolean(),
  cancelled: z17.boolean(),
  truncated: z17.boolean(),
  stdout: z17.base64(),
  stderr: z17.base64()
});

// src/runtime/workspace.js
var assetSchema = z18.object({
  id: z18.uuid(),
  workflow_id: z18.uuid(),
  sha256: z18.string(),
  files: z18.array(z18.object({ path: z18.string().min(1).max(240), data: z18.base64() })).max(100)
});
function previewWorkspace(request2, runId) {
  const transport = new SandboxTransport((path, signal, body) => request2(path, body ? "POST" : "GET", body, signal), "zhishu-preview:" + runId, 150, 1e4);
  const staged = /* @__PURE__ */ new Map();
  function stage(ref, signal) {
    if (!staged.has(ref.id)) staged.set(ref.id, upload(ref, signal));
    return staged.get(ref.id);
  }
  async function upload(ref, signal) {
    const path = "/workflows/" + z18.uuid().parse(ref.workflow_id) + "/skills/" + z18.uuid().parse(ref.id);
    const asset = assetSchema.parse(await request2(path, "GET", null, signal));
    if (asset.id !== ref.id || asset.workflow_id !== ref.workflow_id || asset.sha256 !== ref.sha256) {
      throw new Error("\u6280\u80FD\u5FEB\u7167\u4E0E\u5DE5\u4F5C\u6D41\u7248\u672C\u4E0D\u4E00\u81F4");
    }
    for (const file of asset.files) {
      if (file.path.includes("\\") || file.path.split("/").some((part) => !part || part === "." || part === "..")) {
        throw new Error("\u6280\u80FD\u6587\u4EF6\u8DEF\u5F84\u65E0\u6548");
      }
      fileResult(await transport.execute({
        kind: "file",
        action: "write",
        path: "/workspace/skills/" + ref.id + "/" + file.path,
        data: file.data,
        max_bytes: 2097152,
        expected_sha256: null
      }, signal));
    }
  }
  return {
    release: () => transport.release(),
    bind(refs, tools, signal) {
      if (!refs.length) return;
      function add(name2, description, key, execute) {
        const parameters = { type: "object", properties: { [key]: { type: "string" } }, required: [key], additionalProperties: false };
        tools.set(name2, { definition: { name: name2, description, parameters }, label: name2, async call(args) {
          const value = z18.string().trim().min(1).max(16e3).parse(args[key]);
          for (const ref of refs) await stage(ref, signal);
          return { structuredContent: await execute(value) };
        } });
      }
      add("read_file", "Read a UTF-8 file in the platform task workspace.", "path", async (value) => {
        const path = value.startsWith("/") ? value : "/workspace/" + value;
        if (!path.startsWith("/workspace/") || path.split("/").includes("..")) throw new Error("\u6587\u4EF6\u8D85\u51FA\u5DE5\u4F5C\u76EE\u5F55");
        const file = fileResult(await transport.execute({ kind: "file", action: "read", path, max_bytes: 2097152 }, signal));
        return { text: Buffer.from(z18.base64().parse(file.data), "base64").toString("utf8") };
      });
      add("run_command", "Run one foreground command in the remote platform sandbox, cwd /workspace.", "command", async (command) => {
        const result = commandResultSchema.parse(await transport.execute({
          kind: "command",
          argv: ["bash", "-c", command],
          cwd: "/workspace"
        }, signal));
        if (result.cancelled || result.timed_out || result.truncated) throw new Error("\u6C99\u76D2\u6267\u884C\u88AB\u53D6\u6D88\u3001\u8D85\u65F6\u6216\u7ED3\u679C\u8FC7\u957F");
        return {
          exitCode: result.exit_code,
          stdout: Buffer.from(result.stdout, "base64").toString("utf8"),
          stderr: Buffer.from(result.stderr, "base64").toString("utf8")
        };
      });
    }
  };
}

// src/runtime/debug.js
var outputBytes = 2 * 1024 * 1024;
async function model(grant, payload, signal, chunk, images) {
  if (payload.model.provider !== "platform") throw new Error("\u8BF7\u9009\u62E9\u667A\u67A2\u5E73\u53F0\u6A21\u578B");
  const prepared = await grant.adapter.prepareCall("zhishu", payload.model.name, signal);
  const messages = payload.messages.map(({ role, content }) => {
    if (typeof content === "string") return { role, content: [{ type: "text", text: content }] };
    const parts = content.map((part) => {
      if (part.type === "text") return { type: "text", text: part.data };
      const file = images.get(part.url);
      if (!file) throw new Error("\u56FE\u7247\u9644\u4EF6\u4E0D\u53EF\u7528\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9");
      return { type: "workflow-image", url: "data:" + file.mediaType + ";base64," + file.data };
    });
    if (parts.some((p) => p.type === "workflow-image") && !grant.catalog.find((row) => row.id === payload.model.name)?.input?.includes("image")) {
      throw new Error("\u5F53\u524D\u6A21\u578B\u4E0D\u652F\u6301\u56FE\u7247\uFF0C\u8BF7\u9009\u62E9\u89C6\u89C9\u6A21\u578B\u6216\u79FB\u9664\u56FE\u7247");
    }
    return { role, content: parts };
  });
  const parameters = payload.parameters ?? {};
  const stream = prepared.stream({
    model: payload.model.name,
    messages,
    signal,
    temperature: parameters.temperature,
    maxTokens: parameters.max_tokens,
    reasoningEffort: parameters.reasoning_effort,
    stop: payload.stop?.length ? payload.stop : void 0
  });
  let text = "", usage = {};
  for await (const item of stream) {
    if (item.type === "text-delta") {
      text += item.text;
      if (text.length > outputBytes) throw new Error("\u6A21\u578B\u8F93\u51FA\u8FC7\u957F");
      chunk?.(item.text);
    }
    if (item.type === "usage") usage = item.usage;
  }
  return { text, usage, ...payload.json_schema ? { structured_output: JSON.parse(text) } : {} };
}
async function previewAgent(node2, inputs, grant, request2, resource2, abort, chunk, workspace, nested, history, trace) {
  const { tool, mcp, workflow } = node2.resources;
  if (node2.model.provider !== "platform") throw new Error("\u8BF7\u9009\u62E9\u667A\u67A2\u5E73\u53F0\u6A21\u578B");
  const signal = AbortSignal.any([abort, AbortSignal.timeout(node2.timeout_seconds * 1e3)]);
  return withMcp(mcp, resource2, grant, request2, signal, (available) => {
    for (const [i, key] of tool.entries()) {
      const name2 = "http_tool_" + (i + 1);
      available.set(name2, bindHttp(resource2(key), name2, signal, outputBytes));
    }
    for (const [i, key] of workflow.entries()) {
      const record3 = resource2(key);
      if (record3.kind !== "workflow") throw new Error("\u8BF7\u9009\u62E9\u5DF2\u5B89\u88C5\u7684\u5B50\u5DE5\u4F5C\u6D41");
      const doc = normalizeWorkflowDocument(readWorkflowDsl(record3.content).raw);
      const fields2 = doc.workflow.graph.nodes.find((n) => n.data.type === "start")?.data.variables ?? [];
      const properties = Object.fromEntries(fields2.map((field) => [field.variable, {
        type: field.type === "number" ? "number" : field.type === "checkbox" ? "boolean" : "string",
        description: field.label ?? field.variable,
        ...field.type === "select" ? { enum: field.options } : {}
      }]));
      const required = fields2.filter((field) => field.required).map((field) => field.variable);
      if (doc.app.mode === "advanced-chat") {
        properties["sys.query"] = { type: "string", description: "User question" };
        required.push("sys.query");
      }
      const name2 = "workflow_" + (i + 1);
      available.set(name2, {
        label: record3.name,
        definition: {
          name: name2,
          description: record3.name + ": " + (doc.app.description ?? ""),
          parameters: { type: "object", properties, required, additionalProperties: false }
        },
        call: async (args) => ({ structuredContent: await nested(key, doc, args, signal) })
      });
    }
    workspace.bind(node2.resources.skill.map((key) => node2.skill_assets[key]), available, signal);
    return agentLoop(node2, inputs, grant, request2, resource2, signal, chunk, available, history, trace);
  });
}
async function agentLoop(node2, inputs, grant, request2, resource2, signal, chunk, available, history, trace) {
  const { skill, knowledge = [] } = node2.resources;
  const render2 = (text) => text.replace(/\{\{#([^#]+)#\}\}/g, (_, reference2) => {
    const mapping = node2.variables?.find((item) => item.value_selector.join(".") === reference2);
    if (!mapping || inputs[mapping.variable] === void 0) throw new Error("\u7F3A\u5C11\u8F93\u5165\u53D8\u91CF\uFF1A" + reference2);
    const value = inputs[mapping.variable];
    return typeof value === "string" ? value : JSON.stringify(value);
  });
  const tools = [...available.values()].map((tool) => tool.definition);
  if (knowledge.length) tools.push({
    name: "knowledge_search",
    description: "Search the selected knowledge bases.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false }
  });
  const instructions = skill.map((key) => {
    const item = resource2(key);
    if (item.kind !== "skill") throw new Error("\u8BF7\u9009\u62E9\u5DF2\u5B89\u88C5\u7684\u6280\u80FD");
    return "Skill directory: /workspace/skills/" + node2.skill_assets[key].id + "\n" + item.content;
  });
  const system = [render2(node2.instructions ?? ""), ...instructions].filter(Boolean).join("\n\n");
  const messages = [{ role: "user", content: [{ type: "text", text: render2(node2.task) + "\n" + JSON.stringify(inputs) }] }];
  if (node2.context.turns) messages.unshift(...history.slice(-node2.context.turns).flatMap((turn) => [
    { role: "user", content: [{ type: "text", text: turn.query }] },
    { role: "assistant", content: [{ type: "text", text: turn.answer }] }
  ]));
  const params = node2.model.completion_params ?? {};
  const prepared = await grant.adapter.prepareCall("zhishu", node2.model.name, signal);
  const steps = [];
  trace.system = system;
  trace.tools = tools;
  trace.rounds = [];
  for (let step = 0; step < node2.max_steps; step++) {
    signal.throwIfAborted();
    let text = "", reasoning = "";
    const calls = [];
    const round = { started: Date.now(), messageCount: messages.length, calls: [] };
    trace.messages = messages;
    trace.rounds.push(round);
    try {
      for await (const item of prepared.stream({
        model: node2.model.name,
        system,
        messages,
        tools,
        signal,
        temperature: params.temperature,
        maxTokens: params.max_tokens,
        reasoningEffort: params.reasoning_effort
      })) {
        if (item.type === "text-delta") {
          text += item.text;
          chunk?.(item.text);
        }
        if (item.type === "reasoning-delta") reasoning += item.text;
        if (item.type === "usage") round.usage = item.usage;
        if (item.type === "tool-call-delta") calls.push({ type: "tool-call", name: item.name, id: item.id, arguments: item.argumentsDelta });
        if (text.length + reasoning.length > outputBytes || calls.length > 16) throw new Error("Agent \u8F93\u51FA\u8FC7\u957F");
      }
    } finally {
      round.elapsed = Date.now() - round.started;
      round.text = text;
    }
    if (!calls.length) {
      return { text, steps };
    }
    messages.push({ role: "assistant", content: [
      ...reasoning ? [{ type: "reasoning", text: reasoning }] : [],
      { type: "text", text },
      ...calls
    ] });
    for (const call of calls) {
      let result;
      const invoked = { id: call.id, name: call.name, arguments: call.arguments, started: Date.now() };
      round.calls.push(invoked);
      try {
        const args = z19.record(z19.string(), z19.json()).parse(JSON.parse(call.arguments));
        const target = available.get(call.name);
        if (target) {
          signal.throwIfAborted();
          const reply = await target.call(args);
          result = reply.isError ? { error: reply.content } : reply.structuredContent ?? reply.content;
          if (Buffer.byteLength(JSON.stringify(result)) > outputBytes) throw new Error("\u5DE5\u5177\u7ED3\u679C\u8FC7\u957F");
        } else if (knowledge.length && call.name === "knowledge_search") {
          const { query } = z19.strictObject({ query: z19.string().trim().min(1).max(2e3) }).parse(args);
          result = await searchKnowledge({ query, dataset_ids: knowledge, source: "agent" }, request2, outputBytes, signal);
        } else throw new Error("Agent \u8BF7\u6C42\u4E86\u672A\u914D\u7F6E\u7684\u5DE5\u5177");
      } catch (error) {
        invoked.error = String(error.message).slice(0, 350);
        invoked.elapsed = Date.now() - invoked.started;
        signal.throwIfAborted();
        if (error instanceof SandboxUncertainError) throw error;
        result = { error: String(error.message).slice(0, 350) };
      }
      invoked.elapsed = Date.now() - invoked.started;
      invoked.result = result;
      steps.push({ name: call.name, arguments: call.arguments, result });
      messages.push({ role: "tool", toolCallId: call.id, content: [{ type: "text", text: JSON.stringify(result) }] });
      if (Buffer.byteLength(JSON.stringify(messages)) > outputBytes) throw new Error("Agent \u4E0A\u4E0B\u6587\u8FC7\u957F");
    }
  }
  throw new Error("Agent \u8FBE\u5230\u6700\u5927\u6B65\u6570");
}
async function debugGraph(local, args, grant, request2, runs, resource2, attachSkills, record3) {
  const started = Date.now();
  const inputs = z19.record(z19.string(), z19.json()).parse(args.inputs);
  const history = z19.array(z19.object({ query: z19.string(), answer: z19.string() })).max(100).parse(args.history ?? []);
  const uploads = z19.array(z19.object({ name: z19.string().max(200), data: z19.base64(), mediaType: z19.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]) })).max(10).parse(args.files ?? []);
  if (uploads.reduce((sum, file) => sum + file.data.length, 0) > 14 * 1024 * 1024) throw new Error("\u56FE\u7247\u603B\u5927\u5C0F\u8D85\u8FC7\u9650\u5236");
  const images = /* @__PURE__ */ new Map();
  const files = uploads.map((file, index) => {
    const path = "/preview/" + index;
    images.set("dsh-file:" + path, file);
    return { path, name: file.name, type: "image", mime_type: file.mediaType, size: Buffer.byteLength(file.data, "base64") };
  });
  const source = await attachSkills(local.id, platformWorkflowSource(workflowEngineSource(local.document)));
  const graph = args.node ? workflowNodeGraph(source, args.node, false) : workflowGraph(source, inputs, false);
  const active = [...runs.values()].filter((entry) => entry.result.state === "running");
  if (active.length >= 4) throw new Error("\u5DF2\u6709\u56DB\u4E2A\u9884\u89C8\u4EFB\u52A1\u8FD0\u884C\u4E2D");
  for (const [id4, entry] of runs) {
    if (runs.size < 8) break;
    if (entry.result.state !== "running") runs.delete(id4);
  }
  const pool = z19.array(z19.object({ selector: z19.array(z19.string()).min(2), value: z19.json() })).parse(args.pool ?? []);
  const id3 = randomUUID5();
  const conversation = args.node ? id3 : z19.uuid().parse(args.conversation ?? id3);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, grant.controller.signal, AbortSignal.timeout(3e5)]);
  const events = [];
  const requests = /* @__PURE__ */ new Map();
  const values = /* @__PURE__ */ new Map();
  const result = { state: "running" };
  const workspace = previewWorkspace(request2, id3);
  const approvals = /* @__PURE__ */ new Map();
  const listeners = /* @__PURE__ */ new Set();
  const notify = () => {
    for (const send of listeners) send();
  };
  runs.set(id3, { controller, result, events, approvals, listeners });
  function approve(label, args2, lifetime) {
    lifetime.throwIfAborted();
    const key = randomUUID5();
    return new Promise((resolve2, reject) => {
      const cancel = () => {
        approvals.delete(key);
        reject(lifetime.reason);
      };
      lifetime.addEventListener("abort", cancel, { once: true });
      approvals.set(key, { id: key, command: label + "\n" + JSON.stringify(args2, null, 2), decide(allowed) {
        lifetime.removeEventListener("abort", cancel);
        approvals.delete(key);
        resolve2(allowed);
      } });
      notify();
    });
  }
  let size = 0;
  const event = (name2, data) => {
    size += Buffer.byteLength(JSON.stringify(data));
    if (size > 8 * 1024 * 1024 || events.length >= 12e3) {
      controller.abort();
      throw new Error("\u8FD0\u884C\u8BB0\u5F55\u8D85\u8FC7\u9650\u5236");
    }
    events.push({ name: name2, data, time: Date.now() });
    notify();
  };
  let children = 0;
  function execute(graph2, workflow, inputs2, chain, signal2) {
    const root = chain.length === 1;
    const nested = async (key, doc, values2, lifetime) => {
      lifetime.throwIfAborted();
      if (chain.includes(key)) throw new Error("\u5B50\u5DE5\u4F5C\u6D41\u5B58\u5728\u5FAA\u73AF\u5F15\u7528");
      if (chain.length >= 5 || ++children > 32) throw new Error("\u5B50\u5DE5\u4F5C\u6D41\u8D85\u8FC7\u9884\u89C8\u9650\u5236");
      const yaml = await attachSkills(key, platformWorkflowSource(workflowEngineSource(doc)));
      lifetime.throwIfAborted();
      return execute(workflowGraph(yaml, values2, false), doc.workflow, values2, [...chain, key], lifetime);
    };
    return runNativeGraph(graph2, {
      observeInput(execution, key, value) {
        if (!values.has(execution)) values.set(execution, /* @__PURE__ */ Object.create(null));
        values.get(execution)[key] = value ?? null;
      },
      inputs: inputs2,
      signal: signal2,
      node: root ? args.node : void 0,
      pool: root ? pool : [],
      outputBytes,
      parallelism: 4,
      iterationItems: 1e3,
      event: root ? event : (name2, data) => {
        if (name2.startsWith("NodeRun")) event(name2, { ...data, node_id: chain.slice(1).join("/") + "/" + data.node_id });
      },
      system: { query: inputs2["sys.query"] ?? "", conversation_id: conversation, workflow_id: chain.at(-1), workflow_run_id: id3, user_id: grant.user.id },
      environment: workflow.environment_variables,
      files: root ? files : [],
      conversation: { variables: workflow.conversation_variables, history: root && !args.node ? history : [] },
      async call(nodeId, executionId, service, payload, chunk, childSignal) {
        const attempts = requests.get(executionId) ?? [];
        requests.set(executionId, attempts);
        const trace = { service, started: Date.now() };
        if (service === "llm") Object.assign(trace, { model: payload.model, parameters: payload.parameters, messages: payload.messages });
        else if (service === "agent") Object.assign(trace, { inputs: payload.inputs, model: graph2.nodes.find((row) => row.id === nodeId)?.data.model });
        else if (service === "code") trace.inputs = payload.inputs;
        attempts.push(trace);
        try {
          const abort = childSignal ?? signal2;
          if (service === "http") return await httpNode(payload, abort, approve, outputBytes);
          if (service === "knowledge") {
            trace.inputs = payload;
            return { result: await searchKnowledge(payload, request2, outputBytes, abort) };
          }
          if (service === "code") return (await request2("/code/execute", "POST", payload, abort)).outputs;
          if (service === "llm") return await model(grant, payload, abort, chunk, images);
          if (service === "agent") {
            const data = agentNodeSchema.parse(graph2.nodes.find((row) => row.id === nodeId).data);
            return await previewAgent(data, payload.inputs, grant, request2, resource2, abort, chunk, workspace, nested, root && !args.node ? history : [], trace);
          }
          throw new Error("\u8BF7\u4F7F\u7528\u5E73\u53F0\u8FD0\u884C\u6B64\u8282\u70B9\uFF1A" + service);
        } catch (e) {
          trace.error = e.message;
          throw e;
        } finally {
          trace.elapsed = Date.now() - trace.started;
        }
      }
    });
  }
  void execute(graph, local.document.workflow, inputs, [local.id], signal).finally(async () => {
    try {
      await workspace.release();
    } catch {
      result.warning = "\u672A\u80FD\u786E\u8BA4\u6C99\u76D2\u91CA\u653E\uFF0C\u8BF7\u67E5\u770B\u5E73\u53F0\u6C99\u76D2\u72B6\u6001";
    }
  }).then((outputs) => {
    signal.throwIfAborted();
    Object.assign(result, { state: "succeeded", outputs });
  }).catch((error) => {
    Object.assign(result, {
      state: controller.signal.aborted ? "cancelled" : "failed",
      error: signal.aborted ? controller.signal.aborted ? "" : "\u8FD0\u884C\u8D85\u65F6" : String(error.message).slice(0, 500)
    });
  }).finally(() => {
    try {
      const steps = /* @__PURE__ */ new Map();
      for (const { name: name2, data, time } of events) {
        if (!name2.startsWith("NodeRun") || !data.id) continue;
        const start = steps.get(data.id)?.start ?? time;
        const attempts = requests.get(data.id);
        steps.set(data.id, {
          ...data,
          attempts,
          values: values.get(data.id),
          title: data.node_title,
          start,
          elapsed: time - start,
          error: data.error ?? (name2 === "NodeRunStartedEvent" ? result.error : void 0),
          state: name2 === "NodeRunSucceededEvent" ? "succeeded" : name2 === "NodeRunStartedEvent" ? result.state : name2 === "NodeRunExceptionEvent" ? "exception" : "failed"
        });
      }
      const log = {
        id: id3,
        conversation_id: conversation,
        created_at: started,
        finished_at: Date.now(),
        state: result.state,
        error: result.error,
        inputs,
        outputs: result.outputs,
        steps: [...steps.values()],
        version_id: local.hash,
        files,
        pool,
        history,
        node: args.node,
        warning: result.warning
      };
      record3(local.id, id3, started, JSON.stringify(log, (key, value) => /password|secret|authorization|base64|cookie|api[_-]?key|(^|_)token$|accessToken|refreshToken/i.test(key) ? "\u2026" : value));
    } catch {
      result.warning = "\u672C\u6B21\u8FD0\u884C\u65E5\u5FD7\u672A\u4FDD\u5B58";
    }
    notify();
  });
  return id3;
}

// src/editor/specs.ts
var REFERENCE2 = /\{\{#([A-Za-z0-9_-]{1,50}(?:\.[A-Za-z0-9_]{1,30}){1,10})#\}\}/g;
var NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
var record2 = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
var list = (value) => Array.isArray(value) ? value : [];
var string = (value) => typeof value === "string" ? value : "";
var selectorOf = (value) => {
  const items = list(value);
  return items.length >= 2 && items.every((item) => typeof item === "string") ? items : void 0;
};
var selectors = (values) => values.flatMap((value) => {
  const selector2 = selectorOf(value);
  return selector2 ? [selector2] : [];
});
var mappings2 = (value) => selectors(list(value).map((item) => record2(item).value_selector));
var conditions2 = (value) => selectors(list(value).map((item) => record2(item).variable_selector));
function textReferences(...texts) {
  return texts.flatMap((text) => typeof text === "string" ? [...text.matchAll(REFERENCE2)].map((match) => match[1].split(".")) : []);
}
var START_TYPES = {
  "text-input": "string",
  "paragraph": "string",
  "select": "string",
  "number": "number",
  "checkbox": "boolean",
  "array": "array[any]",
  "file": "file",
  "file-list": "array[file]",
  "json_object": "object"
};
var VALUE_TYPES2 = /* @__PURE__ */ new Set(["string", "number", "boolean", "object", "array[string]", "array[number]", "array[object]", "array[boolean]"]);
var varType = (value, fallback = "any") => typeof value === "string" && (VALUE_TYPES2.has(value) || value === "any" || value === "array[any]" || value === "array[file]" || value === "file" || value === "secret") ? value : fallback;
var named = (names) => () => names.map(([name2, type]) => ({ name: name2, type }));
var nothing = () => [];
var declared = (data) => list(data.variables).map((item) => record2(item));
var duplicates = (names) => new Set(names).size !== names.length;
var nameIssues = (names) => [
  ...names.some((name2) => !NAME.test(name2)) ? ["name-invalid"] : [],
  ...duplicates(names) ? ["name-duplicate"] : []
];
var schemaFields = (schema2) => Object.entries(record2(record2(schema2).properties)).map(([name2, field]) => {
  const type = string(record2(field).type);
  const items = string(record2(record2(field).items).type);
  const children = type === "object" ? schemaFields(field) : [];
  return {
    name: name2,
    type: type === "array" ? varType(`array[${items}]`, "array[any]") : varType(type === "integer" ? "number" : type),
    ...children.length ? { children } : {}
  };
});
var model2 = (data) => string(record2(data.model).provider) && string(record2(data.model).name);
var memoryWindow = (data) => {
  const window = record2(record2(data.memory).window);
  return window.enabled !== true || Number.isInteger(window.size) && window.size >= 1 && window.size <= 500;
};
var vision = (data) => record2(data.vision).enabled === true ? selectorOf(record2(record2(data.vision).configs).variable_selector) ?? null : void 0;
var nodeSpecs = {
  "start": {
    type: "start",
    classification: "start",
    sort: 0,
    singleton: true,
    recoverable: false,
    defaults: () => ({ variables: [] }),
    outputs: (data) => declared(data).map((item) => ({ name: string(item.variable), type: START_TYPES[string(item.type)] ?? "string" })),
    references: nothing,
    validate: (data) => nameIssues(declared(data).map((item) => string(item.variable)))
  },
  "answer": {
    type: "answer",
    classification: "start",
    sort: 1,
    mode: "chat",
    recoverable: false,
    defaults: () => ({ answer: "", variables: [] }),
    outputs: nothing,
    references: (data) => [...textReferences(data.answer), ...mappings2(data.outputs)],
    validate: (data) => [
      ...string(data.answer).trim() ? [] : ["answer-required"],
      ...nameIssues(["answer", ...list(data.outputs).map((o) => string(record2(o).variable))]),
      ...mappings2(data.outputs).length === list(data.outputs).length ? [] : ["variables-required"]
    ]
  },
  "end": {
    type: "end",
    classification: "start",
    sort: 2,
    mode: "workflow",
    terminal: true,
    recoverable: false,
    defaults: () => ({ outputs: [] }),
    outputs: nothing,
    references: (data) => mappings2(data.outputs),
    validate: (data) => [
      ...list(data.outputs).length ? [] : ["outputs-required"],
      ...nameIssues(list(data.outputs).map((item) => string(record2(item).variable)))
    ]
  },
  "llm": {
    type: "llm",
    classification: "transform",
    sort: 1,
    recoverable: true,
    defaults: () => ({
      model: { provider: "", name: "", mode: "chat", completion_params: { temperature: 0.7, max_tokens: 2e4 } },
      prompt_template: [{ role: "system", text: "" }],
      context: { enabled: false, variable_selector: [] },
      vision: { enabled: false }
    }),
    outputs: (data) => [
      { name: "text", type: "string" },
      { name: "reasoning_content", type: "string" },
      { name: "usage", type: "object" },
      ...data.structured_output_enabled === true ? [{ name: "structured_output", type: "object", children: schemaFields(record2(data.structured_output).schema) }] : []
    ],
    references: (data) => {
      const context = record2(data.context);
      return [
        ...textReferences(...[data.prompt_template].flat().map((prompt) => record2(prompt).text)),
        ...mappings2(record2(data.prompt_config).jinja2_variables),
        ...context.enabled === true && selectorOf(context.variable_selector) ? [selectorOf(context.variable_selector)] : [],
        ...vision(data) ? [vision(data)] : [],
        ...textReferences(record2(data.memory).query_prompt_template)
      ];
    },
    validate: (data) => [
      ...model2(data) ? [] : ["model-required"],
      ...[data.prompt_template].flat().some((prompt) => string(record2(prompt).text).trim()) ? [] : ["prompt-required"],
      ...vision(data) === null ? ["vision-required"] : [],
      ...memoryWindow(data) ? [] : ["memory-window-invalid"]
    ]
  },
  "if-else": {
    type: "if-else",
    classification: "logic",
    sort: 1,
    recoverable: false,
    defaults: () => ({ cases: [{ case_id: "true", logical_operator: "and", conditions: [] }] }),
    outputs: nothing,
    references: (data) => list(data.cases).flatMap((item) => conditions2(record2(item).conditions)),
    validate: (data) => list(data.cases).every((item) => list(record2(item).conditions).length && list(record2(item).conditions).every((condition2) => selectorOf(record2(condition2).variable_selector) && string(record2(condition2).comparison_operator))) ? [] : ["condition-required"]
  },
  "iteration": {
    type: "iteration",
    classification: "logic",
    sort: 2,
    container: { entry: "iteration-start" },
    recoverable: false,
    defaults: () => ({
      start_node_id: "",
      iterator_selector: [],
      output_selector: [],
      is_parallel: false,
      parallel_nums: 10,
      error_handle_mode: "terminated",
      flatten_output: true
    }),
    outputs: (data) => [{ name: "output", type: varType(data.output_type, "array[any]") }],
    references: (data) => selectorOf(data.iterator_selector) ? [selectorOf(data.iterator_selector)] : [],
    validate: (data) => [
      ...selectorOf(data.iterator_selector) ? [] : ["iterator-required"],
      ...selectorOf(data.output_selector) ? [] : ["iteration-output-required"]
    ]
  },
  "loop": {
    type: "loop",
    classification: "logic",
    sort: 3,
    container: { entry: "loop-start" },
    recoverable: false,
    defaults: () => ({
      start_node_id: "",
      loop_count: 10,
      logical_operator: "and",
      break_conditions: [],
      loop_variables: [],
      error_handle_mode: "terminated"
    }),
    outputs: (data) => list(data.loop_variables).map((item) => ({ name: string(record2(item).label), type: varType(record2(item).var_type) })),
    references: (data) => [
      ...selectors(list(data.loop_variables).flatMap((item) => record2(item).value_type === "variable" ? [record2(item).value] : [])),
      ...conditions2(data.break_conditions)
    ],
    validate: (data) => [
      ...Number.isInteger(data.loop_count) && data.loop_count >= 1 ? [] : ["loop-count-invalid"],
      ...nameIssues(list(data.loop_variables).map((item) => string(record2(item).label)))
    ]
  },
  "loop-end": {
    type: "loop-end",
    classification: "logic",
    sort: 4,
    loopOnly: true,
    terminal: true,
    recoverable: false,
    defaults: () => ({}),
    outputs: nothing,
    references: nothing,
    validate: nothing
  },
  "code": {
    type: "code",
    classification: "transform",
    sort: 1.5,
    recoverable: true,
    defaults: () => ({
      code_language: "python3",
      code: 'def main(arg1: str) -> dict:\n    return {"result": arg1}\n',
      variables: [{ variable: "arg1", value_selector: [] }],
      outputs: { result: { type: "string", children: null } },
      dsh: { execution: "local" }
    }),
    outputs: (data) => Object.entries(record2(data.outputs)).map(([name2, output]) => ({ name: name2, type: varType(record2(output).type) })),
    references: (data) => mappings2(data.variables),
    validate: (data) => [
      ...string(data.code).trim() ? [] : ["code-required"],
      ...Object.keys(record2(data.outputs)).length ? [] : ["outputs-required"],
      ...nameIssues([...declared(data).map((item) => string(item.variable)), ...Object.keys(record2(data.outputs))])
    ]
  },
  "workflow-call": {
    type: "workflow-call",
    classification: "agent",
    sort: 2,
    recoverable: false,
    defaults: () => ({ workflow_id: "", inputs: [], outputs: [] }),
    outputs: (data) => list(data.outputs).map((o) => ({ name: string(record2(o).name), type: varType(record2(o).type) })),
    references: (data) => mappings2(data.inputs),
    validate: (data) => !string(data.workflow_id) ? ["template-required"] : list(data.inputs).some((v) => record2(v).required && !selectorOf(record2(v).value_selector)) ? ["variables-required"] : []
  },
  "template-transform": {
    type: "template-transform",
    classification: "transform",
    sort: 2,
    recoverable: false,
    defaults: () => ({ template: "{{ arg1 }}", variables: [{ variable: "arg1", value_selector: [] }] }),
    outputs: named([["output", "string"]]),
    references: (data) => mappings2(data.variables),
    validate: (data) => [
      ...string(data.template).trim() ? [] : ["template-required"],
      ...nameIssues(declared(data).map((item) => string(item.variable)))
    ]
  },
  "variable-aggregator": {
    type: "variable-aggregator",
    classification: "transform",
    sort: 3,
    recoverable: false,
    defaults: () => ({ output_type: "any", variables: [] }),
    outputs: (data) => {
      const advanced = record2(data.advanced_settings);
      return advanced.group_enabled === true ? list(advanced.groups).map((group) => ({
        name: string(record2(group).group_name),
        type: "object",
        children: [{ name: "output", type: varType(record2(group).output_type) }]
      })) : [{ name: "output", type: varType(data.output_type) }];
    },
    references: (data) => {
      const advanced = record2(data.advanced_settings);
      return advanced.group_enabled === true ? list(advanced.groups).flatMap((group) => selectors(list(record2(group).variables))) : selectors(list(data.variables));
    },
    validate: (data) => {
      const advanced = record2(data.advanced_settings);
      if (advanced.group_enabled !== true) return list(data.variables).length ? [] : ["variables-required"];
      const groups = list(advanced.groups).map((group) => record2(group));
      return [
        ...groups.length && groups.every((group) => list(group.variables).length) ? [] : ["variables-required"],
        ...nameIssues(groups.map((group) => string(group.group_name)))
      ];
    }
  },
  // Every knowledge base keeps its own search method; an empty `multiple_retrieval_config` keeps their Top K and rerank too.
  "knowledge-retrieval": {
    type: "knowledge-retrieval",
    classification: "question-understand",
    sort: 1,
    recoverable: true,
    defaults: () => ({
      query_variable_selector: [],
      dataset_ids: [],
      retrieval_mode: "multiple",
      multiple_retrieval_config: {},
      metadata_filtering_mode: "disabled",
      metadata_filtering_conditions: { logical_operator: "and", conditions: [] }
    }),
    outputs: () => [{ name: "result", type: "array[object]", children: [
      { name: "content", type: "string" },
      { name: "title", type: "string" },
      { name: "metadata", type: "object" }
    ] }],
    references: (data) => [
      ...selectors([data.query_variable_selector]),
      ...textReferences(...list(record2(data.metadata_filtering_conditions).conditions).flatMap((item) => [record2(item).value].flat()))
    ],
    // Imported Dify documents carry their own dataset ids; only platform knowledge bases run.
    validate: (data) => [
      ...selectorOf(data.query_variable_selector) ? [] : ["query-required"],
      ...list(data.dataset_ids).length && list(data.dataset_ids).every((id3) => typeof id3 === "string" && /^\d{1,18}$/.test(id3)) ? [] : ["dataset-required"]
    ]
  },
  "document-extractor": {
    type: "document-extractor",
    classification: "transform",
    sort: 4,
    recoverable: true,
    defaults: () => ({ variable_selector: [], is_array_file: false, parser: "anydoc" }),
    outputs: (data) => [{ name: "text", type: data.is_array_file === true ? "array[string]" : "string" }],
    references: (data) => selectorOf(data.variable_selector) ? [selectorOf(data.variable_selector)] : [],
    validate: (data) => selectorOf(data.variable_selector) ? [] : ["file-required"]
  },
  "assigner": {
    type: "assigner",
    classification: "transform",
    sort: 5,
    recoverable: false,
    defaults: () => ({ version: "2", items: [] }),
    outputs: nothing,
    references: (data) => list(data.items).flatMap((item) => {
      const entry = record2(item);
      return selectors([entry.variable_selector, ...entry.input_type === "variable" ? [entry.value] : []]);
    }),
    validate: (data) => list(data.items).length && list(data.items).every((item) => selectorOf(record2(item).variable_selector)) ? [] : ["assignments-required"]
  },
  "http-request": {
    type: "http-request",
    classification: "utilities",
    sort: 1,
    recoverable: true,
    defaults: () => ({
      method: "get",
      url: "",
      authorization: { type: "no-auth", config: null },
      headers: "",
      params: "",
      body: { type: "none", data: [] },
      timeout: { max_connect_timeout: 0, max_read_timeout: 0, max_write_timeout: 0 },
      retry_config: { retry_enabled: true, max_retries: 3, retry_interval: 100 }
    }),
    outputs: named([["body", "string"], ["status_code", "number"], ["headers", "object"], ["files", "array[file]"]]),
    references: (data) => {
      const body = record2(data.body);
      const items = typeof body.data === "string" ? [{ value: body.data }] : list(body.data).map((item) => record2(item));
      return [...textReferences(
        data.url,
        data.headers,
        data.params,
        record2(record2(data.authorization).config).api_key,
        ...items.map((item) => item.value)
      ), ...selectors(items.map((item) => item.file))];
    },
    validate: (data) => {
      const authorization = record2(data.authorization);
      return [
        ...string(data.url).trim() ? [] : ["url-required"],
        ...authorization.type === "api-key" && !string(record2(authorization.config).api_key) ? ["api-key-required"] : []
      ];
    }
  },
  "dsh-agent": {
    type: "dsh-agent",
    classification: "agent",
    sort: 1,
    recoverable: true,
    defaults: () => ({
      model: { provider: "", name: "", completion_params: { temperature: 0.7, max_tokens: 2e4 } },
      context: { enabled: false, turns: 10 },
      instructions: "",
      task: "{{#sys.query#}}",
      variables: [],
      max_steps: 20,
      timeout_seconds: 3600,
      execution: { environment: "sandbox", sandbox: "platform" },
      resources: { skill: [], tool: [], mcp: [], prompt: [], workflow: [] }
    }),
    outputs: named([["text", "string"]]),
    references: (data) => [...mappings2(data.variables), ...textReferences(data.task, data.instructions)],
    validate: (data) => [
      ...model2(data) ? [] : ["model-required"],
      ...string(data.task).trim() ? [] : ["task-required"],
      ...nameIssues(declared(data).map((item) => string(item.variable)))
    ]
  }
};
function nodeSpec(type) {
  return Object.hasOwn(nodeSpecs, type) ? nodeSpecs[type] : void 0;
}

// src/editor/graph.ts
var NODE_WIDTH = 240;
var X_OFFSET = 60;
var INSERT_SHIFT = NODE_WIDTH + X_OFFSET;
function ownerOf2(node2) {
  const owner2 = node2?.data.iteration_id ?? node2?.data.loop_id;
  return typeof owner2 === "string" ? owner2 : void 0;
}
function downstream(graph, id3) {
  const found = /* @__PURE__ */ new Set([id3]);
  for (const current of found) for (const item of graph.edges) if (item.source === current) found.add(item.target);
  return found;
}

// src/editor/variables.ts
var SYSTEM_VARIABLES = [
  { name: "user_id", type: "string" },
  { name: "app_id", type: "string" },
  { name: "workflow_id", type: "string" },
  { name: "workflow_run_id", type: "string" },
  { name: "timestamp", type: "number" },
  { name: "files", type: "array[file]" }
];
var CHAT_SYSTEM_VARIABLES = [
  { name: "query", type: "string" },
  { name: "files", type: "array[file]" },
  { name: "conversation_id", type: "string" },
  { name: "dialogue_count", type: "number" },
  { name: "user_id", type: "string" },
  { name: "app_id", type: "string" },
  { name: "workflow_id", type: "string" },
  { name: "workflow_run_id", type: "string" }
];
function isChat(scope) {
  return !Array.isArray(scope);
}
var elementType = (type) => {
  const match = type?.match(/^array\[(.+)\]$/);
  return match ? match[1] : "any";
};
function upstreamNodes(graph, id3) {
  const byId = new Map(graph.nodes.map((node2) => [node2.id, node2]));
  const found = [];
  const seen = /* @__PURE__ */ new Set([id3]);
  let frontier = [id3];
  while (frontier.length) {
    const next = [];
    for (const current of frontier) for (const item of graph.edges) {
      if (item.target !== current || seen.has(item.source)) continue;
      seen.add(item.source);
      next.push(item.source);
      const node2 = byId.get(item.source);
      if (node2) found.push(node2);
    }
    frontier = next;
  }
  const owner2 = byId.get(ownerOf2(byId.get(id3)) ?? "");
  return owner2 ? [...found, ...upstreamNodes(graph, owner2.id)] : found;
}
function availableVariables(graph, id3, scope) {
  const environment2 = isChat(scope) ? scope.environment : scope;
  const byId = new Map(graph.nodes.map((node2) => [node2.id, node2]));
  const groups = [];
  for (let owner2 = byId.get(ownerOf2(byId.get(id3)) ?? ""); owner2; owner2 = byId.get(ownerOf2(owner2) ?? "")) {
    const variables = owner2.data.type === "iteration" ? [{ name: "item", type: elementType(iteratorType(graph, owner2)) }, { name: "index", type: "number" }] : nodeSpecs.loop.outputs(owner2.data);
    groups.push({ source: owner2.id, title: owner2.data.title, kind: "container", variables });
  }
  for (const node2 of upstreamNodes(graph, id3)) {
    const variables = nodeSpec(node2.data.type)?.outputs(node2.data) ?? [];
    const failure = node2.data.error_strategy === "fail-branch" ? [{ name: "error_message", type: "string" }, { name: "error_type", type: "string" }] : [];
    if (variables.length || failure.length) groups.push({ source: node2.id, title: node2.data.title, kind: "node", variables: [...variables, ...failure] });
  }
  if (isChat(scope) && scope.conversation.length) {
    groups.push({
      source: "conversation",
      title: "CONVERSATION",
      kind: "conversation",
      variables: scope.conversation.map((variable) => ({ name: variable.name, type: variable.value_type }))
    });
  }
  if (environment2.length) {
    groups.push({
      source: "env",
      title: "ENVIRONMENT",
      kind: "environment",
      variables: environment2.map((variable) => ({ name: variable.name, type: variable.value_type }))
    });
  }
  groups.push({ source: "sys", title: "SYSTEM", kind: "system", variables: isChat(scope) ? CHAT_SYSTEM_VARIABLES : SYSTEM_VARIABLES });
  return groups;
}
function iteratorType(graph, iteration) {
  const selector2 = Array.isArray(iteration.data.iterator_selector) ? iteration.data.iterator_selector : [];
  return selector2.length >= 2 ? selectorType(availableVariables(graph, iteration.id, []), selector2) ?? "array[any]" : "array[any]";
}
function selectorType(groups, selector2) {
  const group = groups.find((item) => item.source === selector2[0]);
  let variables = group?.variables, type;
  for (const name2 of selector2.slice(1)) {
    const found = variables?.find((item) => item.name === name2);
    if (!found) return type === "object" || type === "any" ? "any" : void 0;
    type = found.type;
    variables = found.children;
  }
  return type;
}

// src/runtime/children.js
function childSchema(doc) {
  const graph = doc.workflow.graph;
  const start = graph.nodes.find((n) => n.data.type === "start");
  if (!start) throw Error("\u7F3A\u5C11\u5F00\u59CB\u8282\u70B9");
  const reachable = downstream(graph, start.id);
  const active = graph.nodes.filter((n) => reachable.has(n.id));
  const ends = active.filter((n) => ["end", "answer"].includes(n.data.type));
  if (ends.length !== 1 || doc.workflow.environment_variables?.length || doc.workflow.conversation_variables?.length || active.some((n) => ["iteration", "loop"].includes(n.data.type))) throw Error("\u9700\u8981\u5355\u4E2A\u56DE\u590D\u6216\u7ED3\u675F\u8282\u70B9\uFF0C\u4E14\u4E0D\u542B\u5FAA\u73AF\u548C\u72EC\u7ACB\u53D8\u91CF");
  const end = ends[0];
  const groups = availableVariables(graph, end.id, { environment: [], conversation: [] });
  const inputs = nodeSpec("start").outputs(start.data).map(({ name: name2, type }, i) => {
    const field = start.data.variables[i];
    return { name: name2, type, label: field.label || name2, required: !!field.required };
  });
  const outputs = (end.data.outputs ?? []).map(({ variable: name2, value_selector }) => {
    const type = selectorType(groups, value_selector);
    if (!type) throw Error("\u8F93\u51FA\u53D8\u91CF\u4E0D\u53EF\u7528\uFF1A" + name2);
    return { name: name2, type };
  });
  if (end.data.type === "answer") {
    if (!end.data.answer?.trim()) throw Error("\u7F3A\u5C11\u56DE\u590D\u5185\u5BB9");
    const refs = active.flatMap((n) => nodeSpec(n.data.type)?.references(n.data) ?? []);
    if (refs.some(([id3, key]) => id3 === "sys" && key === "query") || active.some((n) => n.data.type === "llm" && n.data.memory))
      inputs.unshift({ name: "sys.query", label: "sys.query", type: "string", required: true });
    if (refs.some(([id3, key]) => id3 === "sys" && key === "files"))
      inputs.push({ name: "sys.files", label: "sys.files", type: "array[file]", required: false });
    outputs.unshift({ name: "answer", type: "string" });
  }
  if (!outputs.length || outputs.some((o) => !/^[a-zA-Z_]\w{0,29}$/.test(o.name)) || new Set(outputs.map((o) => o.name)).size !== outputs.length)
    throw Error("\u8BF7\u68C0\u67E5\u8F93\u51FA\u540D\u79F0\uFF0C\u4E0D\u80FD\u7559\u7A7A\u3001\u91CD\u540D\u6216\u4E0E answer \u51B2\u7A81");
  return { inputs, outputs };
}
function rewrite(value, map, field) {
  if (Array.isArray(value)) {
    if ((field?.endsWith("selector") || field === "variables") && value.length >= 2 && value.every((v) => typeof v === "string")) return map(value);
    return value.map((item) => rewrite(item, map, field));
  }
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewrite(v, map, k)]));
  if (typeof value === "string") return value.replace(/\{\{#([\w-]+(?:\.[\w-]+)+)#\}\}/g, (_, path) => "{{#" + map(path.split(".")).join(".") + "#}}");
  return value;
}
function expandCalls(doc, load, chain, budget = { left: 100 }) {
  const graph = doc.workflow.graph;
  if (!graph.nodes.some((n) => n.data.type === "workflow-call")) return doc;
  const active = downstream(graph, graph.nodes.find((n) => n.data.type === "start")?.id);
  const nodes = [], edges = graph.edges.filter((e) => active.has(e.source)).map((edge) => ({ ...edge }));
  const calls = /* @__PURE__ */ new Set();
  for (const call of graph.nodes) {
    if (call.data.type !== "workflow-call") {
      nodes.push(call);
      continue;
    }
    if (!active.has(call.id)) continue;
    const key = call.data.workflow_id;
    if (!key) throw new Error("\u8BF7\u5148\u9009\u62E9\u5B50\u5DE5\u4F5C\u6D41");
    if (chain.includes(key) || chain.length >= 5) throw new Error("\u5DE5\u4F5C\u6D41\u5B58\u5728\u5FAA\u73AF\u5F15\u7528\u6216\u8D85\u8FC7\u4E94\u5C42");
    if (call.parentId) throw new Error("\u8BF7\u5C06\u8C03\u7528\u5DE5\u4F5C\u6D41\u8282\u70B9\u653E\u5728\u4E3B\u753B\u5E03");
    const source = load(key);
    const { inputs, outputs } = childSchema(source);
    const fields2 = call.data.inputs ?? [];
    const results = call.data.outputs ?? [];
    if (results.length !== outputs.length || outputs.some((o) => !results.some((r) => r.name === o.name && r.type === o.type)) || fields2.length !== inputs.length || inputs.some((input) => !fields2.some((f) => f.name === input.name && f.type === input.type && f.required === input.required)))
      throw Error(source.app.name + "\uFF1A\u8F93\u5165\u6216\u8F93\u51FA\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u7ED1\u5B9A\u5DE5\u4F5C\u6D41");
    const available = availableVariables(graph, call.id, { environment: doc.workflow.environment_variables ?? [], conversation: doc.workflow.conversation_variables ?? [] });
    const bindings = /* @__PURE__ */ new Map();
    for (const input of inputs) {
      const selected = fields2.find((f) => f.name === input.name)?.value_selector;
      if (!selected?.length) {
        if (input.required) throw Error(source.app.name + "\uFF1A\u8BF7\u7ED1\u5B9A " + input.label);
        continue;
      }
      const type = selectorType(available, selected);
      if (!type || !(type === input.type || type === "any" || input.type === "any" || input.type === "array[any]" && type.startsWith("array[")))
        throw Error(source.app.name + "\uFF1A\u8F93\u5165\u7C7B\u578B\u4E0D\u5339\u914D " + input.label);
      bindings.set(input.name, selected);
    }
    const child = expandCalls(source, load, [...chain, key], budget);
    const g = child.workflow.graph;
    const start = g.nodes.find((n) => n.data.type === "start");
    const live = downstream(g, start.id);
    budget.left -= source.workflow.graph.nodes.length;
    if (budget.left < 0) throw new Error("\u5B50\u5DE5\u4F5C\u6D41\u5C55\u5F00\u540E\u8282\u70B9\u8FC7\u591A");
    const reply = g.nodes.find((n) => live.has(n.id) && ["answer", "end"].includes(n.data.type));
    const prefix = call.id + "_";
    const ids = new Map(g.nodes.map((n, i) => [n.id, prefix + i]));
    for (const input of inputs) if (!bindings.has(input.name) && !input.name.startsWith("sys.")) {
      bindings.set(input.name, [ids.get(start.id), "output"]);
    }
    const remap = ([id3, field, ...rest]) => {
      const name2 = id3 === start.id ? field : id3 === "sys" ? "sys." + field : null;
      if (name2 && bindings.has(name2)) return [...bindings.get(name2), ...rest];
      return [ids.get(id3) ?? id3, field, ...rest];
    };
    calls.add(call.id);
    for (const edge of edges) if (edge.target === call.id) edge.target = ids.get(start.id);
    for (const edge of g.edges) if (live.has(edge.source)) edges.push({ ...edge, id: prefix + edge.id, source: ids.get(edge.source), target: ids.get(edge.target) });
    for (const n of g.nodes) {
      if (!live.has(n.id)) continue;
      let data = rewrite(n.data, remap);
      if (n === start) {
        data = { type: "template-transform", template: '{{ "" }}', variables: [] };
      }
      if (n === reply) {
        const named2 = data.outputs ?? [];
        const variables = [];
        const template = (data.answer ?? '{{ "" }}').replace(/\{\{#([\w-]+(?:\.[\w-]+)+)#\}\}/g, (_, path) => {
          const variable = "answer" + variables.length;
          variables.push({ variable, value_selector: path.split(".") });
          return "{{ " + variable + " }}";
        });
        data = { type: "template-transform", template, variables };
        const groups = outputs.map(({ name: name2, type }) => ({
          group_name: name2,
          output_type: type,
          variables: [n.data.type === "answer" && name2 === "answer" ? [ids.get(reply.id), "output"] : named2.find((o) => o.variable === name2).value_selector]
        }));
        nodes.push({ ...call, data: {
          title: call.data.title,
          type: "variable-aggregator",
          variables: [],
          output_type: "any",
          advanced_settings: { group_enabled: true, groups }
        } });
        edges.push({ id: prefix + "return", source: ids.get(reply.id), target: call.id, sourceHandle: "source", targetHandle: "target" });
      }
      data.title = child.app.name + " \xB7 " + n.data.title;
      nodes.push({ ...n, id: ids.get(n.id), data });
    }
  }
  if (nodes.length > 100 || new Set(nodes.map((n) => n.id)).size !== nodes.length) throw new Error("\u5B50\u5DE5\u4F5C\u6D41\u5C55\u5F00\u540E\u8282\u70B9\u8FC7\u591A\u6216\u6807\u8BC6\u91CD\u590D");
  const unwrap = ([id3, key, ...rest]) => calls.has(id3) ? [id3, key, "output", ...rest] : [id3, key, ...rest];
  const expanded = nodes.map((n) => ({ ...n, data: rewrite(n.data, unwrap) }));
  return { ...doc, workflow: { ...doc.workflow, graph: { ...graph, nodes: expanded, edges } } };
}

// src/runtime/resources.js
import { z as z20 } from "zod";
import { unzipSync } from "fflate";
import { parseDocument as parseDocument5 } from "yaml";
import { randomUUID as randomUUID6 } from "node:crypto";
function fail2(message) {
  throw new PlatformError(422, message);
}
var meta = z20.object({
  kind: z20.enum(["skill", "mcp", "tool", "prompt", "workflow"]),
  slug: z20.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/),
  name: z20.string().trim().min(1).max(120),
  description: z20.string().max(2e3),
  version: z20.string().regex(/^\d+\.\d+\.\d+$/)
});
function manifest(zip) {
  const bytes = Buffer.from(z20.string().max(28e5).base64().parse(zip), "base64");
  let found = false;
  const files = unzipSync(bytes, { filter: (entry) => {
    if (!/(^|\/)SKILL\.md$/i.test(entry.name)) return false;
    if (found || entry.originalSize > 5e5) fail2("\u6280\u80FD\u5305\u5E94\u5305\u542B\u4E00\u4EFD\u4E0D\u8D85\u8FC7 500 KB \u7684 SKILL.md");
    found = true;
    return true;
  } });
  if (!found) fail2("ZIP \u4E2D\u6CA1\u6709 SKILL.md");
  const content = new TextDecoder("utf-8", { fatal: true }).decode(Object.values(files)[0]).replaceAll("\r\n", "\n");
  const header = content.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!header) fail2("SKILL.md \u7F3A\u5C11\u540D\u79F0\u548C\u63CF\u8FF0");
  const parsed = parseDocument5(header[1]).toJS({ maxAliasCount: 0 });
  return { content, slug: z20.string().min(1).parse(parsed?.name), description: z20.string().trim().min(1).max(2e3).parse(parsed?.description) };
}
function localResources({ db, grant, request: request2, resource: resource2, bindSkill, storeHeaders, workflow }) {
  const busy = /* @__PURE__ */ new Set();
  function archive(key) {
    db.prepare("INSERT OR REPLACE INTO resource_versions SELECT id,json_extract(info,'$.version'),info,content,? FROM installed WHERE id=?").run(Date.now(), key);
  }
  function history(key) {
    return db.prepare("SELECT version,created,json_extract(info,'$.state') AS state FROM resource_versions WHERE local=? ORDER BY created DESC").all(key).filter((r) => r.version !== resource2(key).resource.version);
  }
  return {
    busy,
    archive,
    history,
    restore(key, version2) {
      if (busy.has(key)) fail2("\u8D44\u6E90\u6B63\u5728\u66F4\u65B0");
      const row = db.prepare("SELECT * FROM resource_versions WHERE local=? AND version=?").get(key, z20.string().parse(version2));
      if (!row) fail2("\u627E\u4E0D\u5230\u6B64\u7248\u672C");
      const info = JSON.parse(row.info);
      archive(key);
      bindSkill(key, info, row.content);
      db.prepare("UPDATE installed SET info=?,content=? WHERE id=?").run(row.info, row.content, key);
      return true;
    },
    async withdraw(key) {
      const info = resource2(key).resource;
      if (!info.own || !info.id || busy.has(key)) fail2("\u8D44\u6E90\u4E0D\u53EF\u64A4\u56DE");
      busy.add(key);
      try {
        const { revision } = await request2("/resources/" + info.id, "GET");
        await request2("/resources/" + info.id + "/unshare", "POST", { revision });
        info.state = "withdrawn";
        db.prepare("UPDATE installed SET info=? WHERE id=?").run(JSON.stringify(info), key);
        return true;
      } finally {
        busy.delete(key);
      }
    },
    inspect(zip) {
      const { slug, description } = manifest(zip);
      return { slug, description };
    },
    template(root, fingerprint) {
      const slug = "studio-" + root.id;
      const current = db.prepare("SELECT id FROM installed WHERE family=?").get("local:" + slug);
      const floor = db.prepare("SELECT next_patch FROM template_numbers WHERE draft=?").get(root.id)?.next_patch ?? 0;
      let number = 0;
      if (current) {
        const row = resource2(current.id);
        if (row.resource.draftId !== root.id || !row.resource.templateFingerprint) fail2("\u6A21\u677F\u6807\u8BC6\u5DF2\u88AB\u5360\u7528\uFF0C\u8BF7\u68C0\u67E5\u672C\u5730\u5DE5\u4F5C\u6D41\u8D44\u6E90");
        if (row.resource.templateFingerprint === fingerprint) return { ...row, id: root.id, local: current.id };
        const versions = [row.resource.version, ...history(current.id).map((r) => r.version)];
        number = Math.max(...versions.map((v) => Number(v.split(".")[2]))) + 1;
      }
      return { ...root, create: true, resource: {
        local: current?.id,
        kind: "workflow",
        name: root.name,
        slug,
        description: root.description,
        version: "1.0." + Math.max(number, floor),
        draftId: root.id,
        own: true,
        state: "local",
        templateFingerprint: fingerprint
      } };
    },
    async create(args, capturedWorkflow, templateFingerprint) {
      const info = meta.parse(args);
      const family = "local:" + info.slug;
      const prior = db.prepare("SELECT id,info FROM installed WHERE family=?").get(family);
      if (prior?.id !== args.local) fail2("\u8BF7\u8F93\u5165\u539F\u8D44\u6E90\u6807\u8BC6\uFF0C\u6216\u4ECE\u5DF2\u6709\u8D44\u6E90\u521B\u5EFA\u65B0\u7248\u672C");
      const key = prior?.id ?? randomUUID6();
      if (prior) {
        const previous = JSON.parse(prior.info);
        if (busy.has(key) || previous.kind !== info.kind || previous.version === info.version || history(key).some((r) => r.version === info.version)) fail2("\u7248\u672C\u53F7\u5DF2\u5B58\u5728\u6216\u7C7B\u578B\u4E0D\u5339\u914D");
      }
      info.own = true;
      info.state = "local";
      let content;
      info.created = Date.now();
      if (info.kind === "skill") {
        const skill = manifest(args.zip);
        if (skill.slug !== info.slug) fail2("\u6280\u80FD\u6807\u8BC6\u9700\u4E0E SKILL.md \u4E2D\u7684 name \u4E00\u81F4");
        content = skill.content;
        info.zip = args.zip;
        bindSkill(key, info, content);
      } else if (info.kind === "workflow") {
        info.draftId = args.draftId;
        if (templateFingerprint) info.templateFingerprint = templateFingerprint;
        content = capturedWorkflow ?? workflow(args.draftId);
      } else {
        content = z20.string().trim().min(1).max(2e6).parse(args.content);
        const item = { kind: info.kind, content };
        if (info.kind === "tool") bindHttp(item, info.slug, grant.controller.signal, 2e5);
        if (info.kind === "mcp") {
          const config = await resolveMcp(item, grant, request2, grant.controller.signal);
          if (config.platformIdentity) fail2("\u5185\u7F6E\u670D\u52A1\u8BF7\u4ECE\u5E02\u573A\u5B89\u88C5");
          info.transport = config.transport;
          info.tools = args.tools ?? void 0;
          info.toolCount = info.tools?.length;
          if (args.headers?.length) info.headerNames = await storeHeaders(key, content, args.headers, info.version);
        }
        if (info.kind === "tool" && args.schema) info.schema = z20.string().max(2e6).parse(args.schema);
      }
      grant.controller.signal.throwIfAborted();
      if (prior) {
        archive(key);
        db.prepare("UPDATE installed SET info=?,content=? WHERE id=?").run(JSON.stringify(info), content, key);
      } else db.prepare("INSERT INTO installed VALUES(?,?,?,?)").run(key, family, JSON.stringify(info), content);
      return key;
    },
    async submit(key, inspectOnly = false, publication, privateOnly = false) {
      const row = resource2(key), info = row.resource;
      if (!info?.own || busy.has(key)) fail2("\u8D44\u6E90\u4E0D\u53EF\u91CD\u590D\u63D0\u4EA4");
      if (publication && (publication.version !== info.version || publication.source !== row.content || publication.zip !== info.zip || info.headerNames?.length)) fail2("\u4F9D\u8D56\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4");
      if (!inspectOnly && info.kind === "workflow" && !publication) fail2("\u8BF7\u5148\u786E\u8BA4\u5DE5\u4F5C\u6D41\u4F9D\u8D56");
      if (inspectOnly && !info.id) fail2("\u5C1A\u672A\u63D0\u4EA4\u8FC7\u6B64\u8D44\u6E90");
      busy.add(key);
      const save = () => db.prepare("UPDATE installed SET info=? WHERE id=?").run(JSON.stringify(info), key);
      try {
        const { kind, name: name2, slug, description, version: version2 } = info;
        const result = info.id ? await request2("/resources/" + info.id, "GET") : await request2(
          "/resources?reuse=true",
          "POST",
          { kind, name: name2, slug, description, version: version2, ...kind === "skill" ? { zip_base64: info.zip } : { content: publication?.content ?? row.content } }
        );
        if (publication && info.id && (String(result.id) !== info.id || result.sha256 !== info.sha256))
          fail2("\u5E73\u53F0\u8D44\u6E90\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u7248\u672C\u540E\u91CD\u65B0\u53D1\u5E03");
        info.id = z20.string().regex(/^\d+$/).parse(String(result.id));
        info.state = result.state;
        info.revision = result.revision;
        info.sha256 = result.sha256;
        info.resource_id = result.resource_id;
        save();
        if (!privateOnly && !inspectOnly && ["ready", "withdrawn", "rejected", "pending"].includes(info.state)) {
          const submitted = await request2("/resources/" + info.id + "/submit", "POST", { revision: info.revision });
          info.state = submitted == null ? "pending" : z20.enum(["pending", "published"]).parse(submitted.state);
          info.revision = submitted?.revision ?? info.revision + 1;
          save();
        }
        return info.state;
      } finally {
        busy.delete(key);
      }
    }
  };
}

// src/runtime/skill-browser.js
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parse as parse2 } from "yaml";
import { z as z21 } from "zod";
var main = "SKILL.md";
var limit = 512 * 1024;
var unavailable = () => new PlatformError(422, "\u6280\u80FD\u6587\u4EF6\u4E0D\u53EF\u7528\uFF0C\u53EF\u80FD\u5DF2\u5220\u9664\u3001\u5305\u542B\u654F\u611F\u4FE1\u606F\u3001\u4E0D\u662F\u6587\u672C\u6216\u8D85\u8FC7 512 KiB");
var session = z21.string().min(1).max(256).nullish();
var name = z21.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
var hidden = /^(?:\.|node_modules$|__pycache__$)|(?:^|[._-])(?:credentials?|secrets?|passwords?|tokens?|api[_-]?key|private[_-]?key|id_rsa|id_ed25519)(?:[._-]|$)|\.(?:key|pem|p12|pfx|jks|kdbx|sqlite|db)$/i;
function visible(part) {
  return !hidden.test(part) && !/[\\:\x00-\x1f]|[. ]$/.test(part);
}
function plain(text) {
  if (Buffer.byteLength(text) > limit || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) throw unavailable();
  return text;
}
async function readText(path, signal, registeredEntry = false) {
  signal.throwIfAborted();
  const stat = await lstat(path);
  if (!stat.isFile() || !registeredEntry && stat.nlink !== 1 || stat.size > limit) throw unavailable();
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await handle.stat();
    if (stat.dev !== current.dev || stat.ino !== current.ino || current.size > limit) throw unavailable();
    const bytes = Buffer.alloc(current.size);
    const { bytesRead } = await handle.read(bytes);
    signal.throwIfAborted();
    if (bytesRead !== current.size) throw unavailable();
    return plain(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } finally {
    await handle.close();
  }
}
async function preview(path, requested, signal, inline, registered = false) {
  if (!isAbsolute(path) || !visible(basename(path))) throw unavailable();
  if (inline === void 0 && !(await lstat(path)).isFile()) throw unavailable();
  if (!(await lstat(dirname(path))).isDirectory()) throw unavailable();
  const root = await realpath(dirname(path));
  const files = /* @__PURE__ */ new Map([[main, basename(path)]]);
  let remaining = 1e3;
  async function walk(prefix, depth) {
    for (const item of await readdir(join(root, prefix), { withFileTypes: true })) {
      signal.throwIfAborted();
      if (--remaining < 0 || depth > 16) throw new PlatformError(422, "\u6280\u80FD\u76EE\u5F55\u8FC7\u5927\uFF0C\u65E0\u6CD5\u9884\u89C8");
      if (!visible(item.name)) continue;
      const file2 = prefix + item.name;
      if (item.isDirectory()) await walk(file2 + "/", depth + 1);
      else if (item.isFile() && file2 !== basename(path)) files.set(file2, file2);
    }
  }
  if (basename(path).toLowerCase() === "skill.md") await walk("", 0);
  const file = requested || main;
  const child = files.get(file);
  if (!child) throw unavailable();
  const inventory = [main, ...[...files.keys()].slice(1).sort()];
  if (file === main && inline !== void 0) return { files: inventory, file, content: plain(inline) };
  const selected = join(root, child);
  if (relative(selected, await realpath(selected)) !== "") throw unavailable();
  return { files: inventory, file, content: await readText(selected, signal, registered && file === main) };
}
async function supplement(rows, root, source, signal) {
  let entries;
  try {
    if (!(await lstat(root)).isDirectory()) return;
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) return;
    throw error;
  }
  for (const item of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    signal.throwIfAborted();
    if (!visible(item.name)) continue;
    const path = join(root, item.name, item.isDirectory() ? main : "");
    if (!item.isDirectory() && !(item.isFile() && item.name.endsWith(".md"))) continue;
    let data;
    try {
      const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(await readText(path, signal));
      if (!header) continue;
      data = parse2(header[1], { maxAliasCount: 0, logLevel: "error" });
    } catch {
      signal.throwIfAborted();
      continue;
    }
    if (!name.safeParse(data?.name).success || rows.has(data.name) || typeof data.description !== "string" || !data.description.trim() || /^(false|no|off|0)$/i.test(String(data["user-invocable"]))) continue;
    rows.set(data.name, {
      name: data.name,
      description: data.description,
      source,
      path,
      discoveredOnly: true,
      modelInvocable: false,
      whenToUse: typeof data.whenToUse === "string" ? data.whenToUse : void 0
    });
  }
}
async function catalog(ctx, sessionId, signal, selected) {
  const presets = ctx.get?.("agentPresets");
  const agent = sessionId ? ctx.agents.get(sessionId) : void 0;
  const registry = (agent && presets?.serviceFor?.(agent, "skills")) ?? ctx.skills;
  let cwd = agent?.session.header.cwd;
  let preset;
  if (sessionId && !agent) {
    const query = ctx.get?.("sessionQuery");
    if (query) {
      const observation = await query.observeSession(sessionId, { signal });
      try {
        cwd = observation.header.cwd;
        preset = observation.projections?.values.agentPreset;
      } finally {
        observation[Symbol.dispose]();
      }
    }
  }
  const lookup = { signal, cwd, scope: agent ?? (sessionId ? await presets?.standingKeyFor?.(preset ?? void 0) : void 0) };
  const rows = /* @__PURE__ */ new Map();
  for (const skill of await registry.list(lookup)) {
    const { name: name2, description, source, path, invocation, whenToUse } = skill;
    rows.set(name2, invocation?.userInvocable === false ? null : {
      name: name2,
      description,
      source,
      path,
      whenToUse,
      modelInvocable: invocation?.modelInvocable !== false
    });
  }
  if (!rows.has(selected)) await supplement(rows, resolve(process.env.DSH_HOME?.trim() || join(homedir(), ".dsh"), "skills"), "user-dsh", signal);
  if (!rows.has(selected)) await supplement(rows, resolve(process.env.DSH_AGENTS_HOME?.trim() || join(homedir(), ".agents"), "skills"), "user-agents", signal);
  signal.throwIfAborted();
  return { rows, lookup, registry };
}
async function globalSkills(ctx, args, signal) {
  const { rows } = await catalog(ctx, session.parse(args.sessionId), signal);
  return [...rows.values()].filter(Boolean);
}
async function skillPreview(ctx, installed, args, signal) {
  const file = z21.string().max(1024).optional().parse(args.file) || main;
  try {
    if (args.id !== void 0) {
      const entry = installed.get(z21.uuid().parse(args.id));
      if (!entry || args.name !== void 0) throw unavailable();
      return await preview(entry.path, file, signal);
    }
    const key = name.parse(args.name);
    const { rows, lookup, registry } = await catalog(ctx, session.parse(args.sessionId), signal, key);
    const row = rows.get(key);
    if (!row) throw unavailable();
    if (row.discoveredOnly) return await preview(row.path, file, signal);
    const skill = await registry.get(key, lookup);
    if (!skill || skill.invocation?.userInvocable === false) throw unavailable();
    if (skill.path) return await preview(skill.path, file, signal, void 0, true);
    if (skill.resourceBase?.kind === "directory") return await preview(join(skill.resourceBase.path, main), file, signal, skill.content);
    if (file !== main) throw unavailable();
    return { files: [main], file, content: plain(skill.content) };
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof PlatformError ? error : unavailable();
  }
}

// src/model-defaults.ts
function modelDefaults(maxTokens) {
  return { temperature: 0.7, max_tokens: Math.min(maxTokens || 2e4, 2e4) };
}

// src/app-icon.js
function appIcon(value) {
  const icon = typeof value?.icon === "string" ? { type: value.icon_type ?? "emoji", value: value.icon, background: value.icon_background } : value?.icon ?? value;
  if (icon?.type === "image" && typeof icon.value === "string" && icon.value.length <= 2048 && /^https?:\/\//i.test(icon.value)) {
    return { type: "image", value: icon.value };
  }
  if (icon?.type === "emoji" && typeof icon.value === "string" && icon.value.trim() && icon.value.length <= 32) {
    return { type: "emoji", value: icon.value, background: /^#[0-9a-f]{6}$/i.test(icon.background) ? icon.background : "#FFEAD5" };
  }
  return { type: "emoji", value: "\u{1F916}", background: "#FFEAD5" };
}

// src/runtime/studio.js
function fail3(message) {
  throw new PlatformError(422, message);
}
var id2 = z22.uuid();
var title = z22.string().trim().min(1).max(120);
var decimal = z22.string().regex(/^[1-9]\d{0,17}$/);
var cleanDocument = (value) => {
  const { document, secrets } = extractWorkflowSecrets(normalizeWorkflowDocument(value));
  if (secrets.size) fail3("\u8BF7\u79FB\u9664\u660E\u6587\u5BC6\u94A5\u540E\u518D\u4FDD\u5B58\u6216\u5BFC\u5165");
  for (const { data } of document.workflow.graph.nodes) {
    if (data.type !== "dsh-agent") continue;
    delete data.approval;
    delete data.ask_user;
  }
  return document;
};
function verifiedPayload(record3) {
  const payload = z22.strictObject({ content: z22.string().max(8e6), zip_base64: z22.string().max(28e5).optional() }).parse(record3.payload);
  const canonical2 = "{" + Object.keys(payload).sort().map((k) => JSON.stringify(k) + ": " + JSON.stringify(payload[k])).join(", ") + "}";
  if (createHash3("sha256").update(canonical2).digest("hex") !== record3.sha256) fail3("\u8D44\u6E90\u6458\u8981\u6821\u9A8C\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5");
  if (record3.kind === "skill" !== Boolean(payload.zip_base64)) fail3("\u8D44\u6E90\u7C7B\u578B\u4E0E\u6587\u4EF6\u683C\u5F0F\u4E0D\u5339\u914D");
  return payload;
}
function unpackSkill(location, info, content) {
  const seen = /* @__PURE__ */ new Set();
  let total = 0;
  const files = unzipSync2(Buffer.from(info.zip, "base64"), { filter(entry) {
    const name2 = entry.name.replace(/\/$/, "");
    const key = name2.toLowerCase();
    total += entry.originalSize;
    if (seen.size >= 100 || total > 10485760 || entry.originalSize > 2097152 || name2.length > 240 || seen.has(key) || name2.split("/").some((p) => !p || /[. ]$|[\\:\0]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) fail3("\u6280\u80FD\u538B\u7F29\u5305\u683C\u5F0F\u65E0\u6548");
    seen.add(key);
    return !entry.name.endsWith("/");
  } });
  const roots = Object.keys(files).filter((name2) => /(^|\/)skill\.md$/i.test(name2));
  if (roots.length !== 1) fail3("\u672A\u627E\u5230\u552F\u4E00\u7684 SKILL.md");
  const prefix = roots[0].slice(0, -8);
  if (prefix && prefix !== info.slug + "/" || Object.keys(files).some((name2) => !name2.startsWith(prefix)) || new TextDecoder("utf-8", { fatal: true }).decode(files[roots[0]]).replaceAll("\r\n", "\n") !== content) fail3("\u6280\u80FD\u5305\u5185\u5BB9\u4E0D\u5339\u914D");
  const root = mkdtempSync(join2(location, "skill-"));
  const dispose = () => rmSync(root, { recursive: true, force: true });
  try {
    for (const [name2, bytes] of Object.entries(files)) {
      const path = join2(root, name2.slice(prefix.length));
      mkdirSync(dirname2(path), { recursive: true });
      writeFileSync(path, bytes, { flag: "wx" });
    }
    return { root, path: join2(root, roots[0].slice(prefix.length)), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
function openStudio(ctx, grant, expire) {
  const root = join2(process.env.DSH_HOME?.trim() || join2(homedir2(), ".dsh"), "zhishu");
  const directory = (base) => join2(root, createHash3("sha256").update(base + ":" + grant.user.id).digest("hex"));
  const location = directory(grant.base);
  const moved = grant.base === "https://175.178.235.165:18080/api/v1/client";
  if (moved && !existsSync(location)) {
    const previous = directory("https://103.47.80.86:18080/api/v1/client");
    if (existsSync(join2(previous, "studio.sqlite"))) renameSync(previous, location);
  }
  mkdirSync(location, { recursive: true, mode: 448 });
  const db = new DatabaseSync(join2(location, "studio.sqlite"));
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, name TEXT, hash TEXT, doc TEXT, updated INTEGER);
    CREATE TABLE IF NOT EXISTS versions(id TEXT PRIMARY KEY, draft TEXT, hash TEXT, doc TEXT, created INTEGER, url TEXT);
    CREATE TABLE IF NOT EXISTS installed(id TEXT PRIMARY KEY, family TEXT UNIQUE, info TEXT, content TEXT);
    CREATE TABLE IF NOT EXISTS resource_versions(local TEXT,version TEXT,info TEXT,content TEXT,created INTEGER,PRIMARY KEY(local,version));
    CREATE TABLE IF NOT EXISTS previews(id TEXT PRIMARY KEY, draft TEXT, started INTEGER, body TEXT);
    CREATE INDEX IF NOT EXISTS preview_history ON previews(draft, started DESC);
  `);
  const runs = /* @__PURE__ */ new Map(), skills = /* @__PURE__ */ new Map();
  const check = () => grant.controller.signal.throwIfAborted();
  function draft(key) {
    const row = db.prepare("SELECT * FROM drafts WHERE id=?").get(id2.parse(key));
    if (!row) fail3("\u8349\u7A3F\u4E0D\u5B58\u5728");
    return { id: row.id, hash: row.hash, document: JSON.parse(row.doc), name: row.name };
  }
  function record3(key, run, started, body) {
    if (grant.controller.signal.aborted || !db.prepare("SELECT 1 FROM drafts WHERE id=?").get(key)) return;
    db.prepare("INSERT INTO previews VALUES(?,?,?,?)").run(run, key, started, body);
    db.prepare("DELETE FROM previews WHERE id IN (SELECT id FROM previews WHERE draft=? ORDER BY started DESC LIMIT -1 OFFSET 50)").run(key);
  }
  function create(document, key = randomUUID7()) {
    db.prepare("INSERT INTO drafts VALUES(?,?,?,?,?)").run(
      key,
      title.parse(document.app.name),
      workflowDocumentHash(document),
      JSON.stringify(document),
      Date.now()
    );
    return draft(key);
  }
  const credentialKey = (key, content, version2) => "zhishu-plugin/mcp/" + createHash3("sha256").update(location + key + version2 + content).digest("hex");
  async function storeHeaders(key, content, rows, version2) {
    const headers = headerValues(rows);
    const ref = credentialKey(key, content, version2);
    if (!rows.length) await ctx.credentials.deleteRecord(ref);
    else await ctx.credentials.modifyRecord(ref, async () => ({ kind: "grant", payload: { headers } }));
    return Object.keys(headers);
  }
  function resource2(key) {
    const child = db.prepare("SELECT name,doc FROM drafts WHERE id=?").get(id2.parse(key));
    if (child) return { id: key, kind: "workflow", name: child.name, content: exportWorkflowDsl(executable({ id: key, document: JSON.parse(child.doc) })), studio: true };
    const row = db.prepare("SELECT * FROM installed WHERE id=?").get(id2.parse(key));
    if (!row) fail3("\u8D44\u6E90\u5C1A\u672A\u5B89\u88C5");
    const info = JSON.parse(row.info);
    return {
      id: row.id,
      kind: info.kind,
      name: info.name,
      resource: info,
      content: row.content,
      localApproved: info.localApproved,
      readHeaders: async () => info.headerNames?.length ? (await ctx.credentials.readRecord(credentialKey(key, row.content, info.version)))?.payload?.headers ?? fail3("\u8BF7\u91CD\u65B0\u914D\u7F6E\u8BA4\u8BC1\u8BF7\u6C42\u5934") : {}
    };
  }
  function bindSkill(key, info, content) {
    if (info.kind !== "skill" || info.workflowOnly) return;
    const name2 = "zs-" + info.slug.replaceAll("_", "-");
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name2) || name2.length > 64) fail3("\u6280\u80FD\u540D\u79F0\u4E0D\u7B26\u5408 Harness \u89C4\u8303");
    const files = unpackSkill(location, info, content);
    try {
      skills.get(key)?.dispose();
      skills.delete(key);
      const unregister = ctx.skills.register({
        name: name2,
        description: info.description || info.name,
        path: files.path,
        resourceBase: { kind: "directory", path: files.root },
        content: content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ""),
        source: "runtime"
      });
      skills.set(key, { path: files.path, dispose() {
        unregister();
        files.dispose();
      } });
    } catch (error) {
      files.dispose();
      throw error;
    }
  }
  const loadIssues = /* @__PURE__ */ new Map();
  for (const row of db.prepare("SELECT * FROM installed").all()) {
    try {
      bindSkill(row.id, JSON.parse(row.info), row.content);
    } catch (error) {
      loadIssues.set(row.id, error.message);
    }
  }
  async function request2(path, method, body, signal = grant.controller.signal) {
    const result = await fetch(grant.base + path, {
      method,
      redirect: "error",
      signal: AbortSignal.any([signal, grant.controller.signal, AbortSignal.timeout(9e4)]),
      headers: { Authorization: "Bearer " + grant.token, "Content-Type": "application/json" },
      body: body == null ? void 0 : JSON.stringify(body)
    });
    if (result.status === 401) {
      await expire(grant);
      throw new PlatformError(401, "\u8BF7\u91CD\u65B0\u767B\u5F55");
    }
    const data = await result.json();
    check();
    if (!result.ok || data.code !== 0) throw new PlatformError(
      result.ok ? 422 : result.status,
      String(data.message || "\u5E73\u53F0\u8BF7\u6C42\u5931\u8D25").slice(0, 300),
      data.data?.reason
    );
    return data.data;
  }
  function executable(local) {
    const doc = expandCalls(structuredClone(local.document), (key) => draft(key).document, [local.id]);
    for (const { data } of doc.workflow.graph.nodes) {
      if (!["llm", "dsh-agent"].includes(data.type) || !data.model) continue;
      const model3 = grant.catalog.find((m) => m.id === data.model.name);
      data.model.completion_params = { ...modelDefaults(model3?.maxTokens), ...data.model.completion_params };
    }
    return doc;
  }
  const localStore = localResources({ db, grant, request: request2, resource: resource2, bindSkill, storeHeaders, workflow(key) {
    const doc = draft(key);
    const source = exportWorkflowDsl(executable(doc));
    workflowGraph(platformWorkflowSource(source), {}, false, "save");
    return source;
  } });
  async function pull(key, cloud = false) {
    const record4 = await request2("/resources/" + decimal.parse(key) + "/pull", "POST", {});
    const info = z22.object({
      id: decimal,
      resource_id: decimal,
      slug: z22.string(),
      name: title,
      kind: z22.enum(["workflow", "tool", "mcp", "prompt", "skill"]),
      state: cloud ? z22.enum(["ready", "published", "pending", "withdrawn", "rejected"]) : z22.literal("published"),
      description: z22.string(),
      sha256: z22.string().regex(/^[a-f0-9]{64}$/),
      version: z22.string()
    }).parse(record4);
    if (cloud && String(record4.owner_id) === String(grant.user.id)) info.own = true;
    if (info.id !== key) fail3("\u5E73\u53F0\u8FD4\u56DE\u7684\u7248\u672C\u4E0D\u5339\u914D");
    const { content, zip_base64 } = verifiedPayload(record4);
    if (zip_base64) info.zip = zip_base64;
    return { info, content };
  }
  const hosted = hostedWorkflows({ db, request: request2, pull, cleanDocument, create, draft });
  async function install(key, cloud = false) {
    const { info, content } = await pull(key, cloud);
    if (cloud && !info.own) fail3("\u53EA\u80FD\u6062\u590D\u81EA\u5DF1\u7684\u4E91\u7AEF\u7248\u672C");
    const dependencies2 = info.kind === "workflow" ? await installDependencies(content, db, (v) => pull(v, cloud)) : null;
    const family = cloud ? dependencies2 ? "restored:" + key : "local:" + info.slug : info.resource_id;
    const prior = db.prepare("SELECT id,info FROM installed WHERE family=?").get(family);
    const local = prior?.id ?? randomUUID7();
    if (cloud && prior) {
      const active = JSON.parse(prior.info);
      if (active.kind !== info.kind || active.version === info.version && active.sha256 !== info.sha256)
        fail3("\u672C\u5730\u5DF2\u6709\u540C\u540D\u7248\u672C\u4E14\u5185\u5BB9\u4E0D\u540C\uFF0C\u8BF7\u5148\u53E6\u5B58\u7248\u672C");
      if (active.id === key && !dependencies2) return local;
      if (localStore.history(local).some((v) => v.version === info.version) && !dependencies2)
        return localStore.restore(local, info.version);
    }
    if (localStore.busy.has(local)) fail3("\u8D44\u6E90\u6B63\u5728\u66F4\u65B0");
    const doc = dependencies2 && cleanDocument(readWorkflowDsl(dependencies2.source).raw);
    db.exec("BEGIN IMMEDIATE");
    try {
      if (dependencies2) {
        for (const row of dependencies2.rows)
          db.prepare("INSERT INTO installed VALUES(?,?,?,?)").run(row.id, row.family, row.info, row.content);
        info.draftId = create(doc).id;
      }
      localStore.archive(local);
      bindSkill(local, info, content);
      db.prepare("INSERT OR REPLACE INTO installed VALUES(?,?,?,?)").run(local, family, JSON.stringify(info), dependencies2?.source ?? content);
      db.exec("COMMIT");
      loadIssues.delete(local);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return local;
  }
  function localReferences(key, knowledge = false) {
    const names = /* @__PURE__ */ new Set();
    function scan(doc, name2) {
      for (const { data } of publicationNodes(doc.workflow.graph)) {
        const refs = knowledge ? [...data.dataset_ids ?? [], ...data.resources?.knowledge ?? []] : [data.workflow_id, ...Object.values(data.resources ?? {}).flat(), ...data.prompt_sources ?? []];
        if (refs.includes(key)) names.add(name2);
      }
    }
    for (const row of db.prepare("SELECT name,doc FROM drafts").all()) scan(JSON.parse(row.doc), row.name);
    for (const row of db.prepare("SELECT DISTINCT d.name,v.doc FROM versions v JOIN drafts d ON d.id=v.draft").all())
      scan(JSON.parse(row.doc), row.name + "\uFF08\u5386\u53F2\u7248\u672C\uFF09");
    for (const row of db.prepare("SELECT info,content FROM installed WHERE json_extract(info,'$.kind')='workflow'").all()) {
      const info = JSON.parse(row.info);
      scan(readWorkflowDsl(row.content).raw, info.name + "\uFF08\u6A21\u677F\uFF09");
    }
    return [...names];
  }
  function checkUnused(key) {
    const names = localReferences(key);
    if (names.length) fail3("\u8BF7\u5148\u89E3\u9664\u5F15\u7528\uFF1A" + names.join("\u3001"));
  }
  function syncVersion(vid, state) {
    for (const table of ["installed", "resource_versions"]) {
      const update = state === "deleted" ? "json_set(json_remove(info,'$.id','$.resource_id','$.sha256','$.revision'),'$.state','local')" : "json_set(info,'$.state',?)";
      db.prepare(`UPDATE ${table} SET info=${update} WHERE json_extract(info,'$.id')=? AND json_extract(info,'$.own')=1`).run(...state === "deleted" ? [vid] : [state, vid]);
    }
  }
  async function attachSkills(workflowId, source, load = resource2) {
    const doc = parseDocument6(source);
    const { workflow } = doc.toJS({ maxAliasCount: 0 });
    const bound = /* @__PURE__ */ new Map();
    for (const { data, path } of publicationNodes(workflow.graph)) {
      if (data.type !== "dsh-agent") continue;
      const assets = {};
      for (const key of data.resources.skill) {
        if (!bound.has(key)) {
          const record4 = load(key);
          if (record4.kind !== "skill") fail3("\u8BF7\u91CD\u65B0\u9009\u62E9\u6280\u80FD");
          const version2 = Number(record4.resource.id);
          if (!Number.isSafeInteger(version2)) fail3("\u65E0\u6548\u7684\u6280\u80FD\u7248\u672C");
          const asset = z22.object({
            id: id2,
            sha256: z22.string().regex(/^[0-9a-f]{64}$/),
            workflow_id: z22.literal(workflowId),
            source_version_id: z22.coerce.number().pipe(z22.literal(version2))
          }).parse(await request2("/workflows/" + workflowId + "/skills", "POST", { source_version_id: version2 }));
          bound.set(key, asset);
        }
        assets[key] = bound.get(key);
      }
      doc.setIn([...path, "skill_assets"], assets);
    }
    return bound.size ? doc.toString() : source;
  }
  function childSnapshot(child, slug) {
    const existing = db.prepare("SELECT id FROM installed WHERE family=?").get("local:" + slug);
    if (existing) {
      const saved = resource2(existing.id);
      if (saved.content !== child.content || saved.resource?.draftId !== child.id) fail3("\u5B50\u5DE5\u4F5C\u6D41\u5FEB\u7167\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4");
      return { ...saved, id: child.id, local: existing.id };
    }
    return { ...child, studio: false, create: true, resource: {
      kind: "workflow",
      name: child.name,
      slug,
      description: "",
      version: "1.0.0",
      draftId: child.id,
      own: true,
      state: "local"
    } };
  }
  async function configure(record4) {
    const config = await resolveMcp(record4, grant, request2, grant.controller.signal);
    if (record4.resource.headerNames?.length || config.transport === "sse") fail3("\u542B\u672C\u673A\u8BA4\u8BC1\u6216 SSE \u7684 MCP \u4EC5\u652F\u6301\u672C\u5730\u8FD0\u884C");
    const { transport, ...settings } = config;
    record4.settings = settings;
  }
  const publicationContext = { resource: resource2, childSnapshot, localStore, configure, attachSkills };
  function marketPlan(key) {
    const row = resource2(key);
    if (!row.resource?.own || row.kind !== "workflow") fail3("\u8BF7\u5148\u521B\u5EFA\u672C\u5730\u5DE5\u4F5C\u6D41\u5FEB\u7167");
    return publicationPlan(row, "market", publicationContext);
  }
  function preparePublication(args) {
    const local = draft(args.id);
    if (local.hash !== args.hash) fail3("\u8349\u7A3F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u52A0\u8F7D");
    const compiled = executable(local);
    const source = exportWorkflowDsl(compiled);
    workflowGraph(platformWorkflowSource(workflowEngineSource(compiled)), {}, false, "save");
    const access = z22.enum(["local", "owner", "signed-in", "market", "cloud"]).parse(args.access);
    const share = access === "market" || z22.boolean().default(false).parse(args.share);
    if (share && ["local", "cloud"].includes(access)) fail3("\u4EC5\u5E73\u53F0\u6258\u7BA1\u7684\u5DE5\u4F5C\u6D41\u53EF\u4EE5\u540C\u65F6\u5206\u4EAB\u6A21\u677F");
    if (["owner", "signed-in"].includes(access) && local.document.app.mode !== "advanced-chat") fail3("\u5E73\u53F0\u6258\u7BA1\u4EC5\u652F\u6301\u5BF9\u8BDD\u5DE5\u4F5C\u6D41");
    const plan = access === "local" ? null : publicationPlan({
      id: local.id,
      kind: "workflow",
      name: local.name,
      description: local.document.app.description || "",
      content: source
    }, access, publicationContext, share);
    return { local, access, plan };
  }
  async function publish(args) {
    const { local, access, plan } = preparePublication(args);
    const hosting = ["owner", "signed-in"].includes(access);
    let existing, sources;
    const snapshot = await plan?.execute(args.confirmation, hosting ? async () => {
      const listing = await request2("/workflow-apps", "GET");
      existing = listing.items.find((row) => row.workflow_id === local.id);
      const base = hosted.link(local.id);
      if (base && existing && (existing.id !== base.app || existing.current_version_id !== base.version))
        fail3("\u7EBF\u4E0A\u7248\u672C\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u5728\u5DF2\u6258\u7BA1\u5DE5\u4F5C\u6D41\u4E2D\u62C9\u53D6\u6700\u65B0\u7248\u672C\uFF0C\u6216\u5148\u53E6\u5B58\u4E3A\u526F\u672C");
      if (existing && !base && existing.local_version_id && !db.prepare("SELECT 1 FROM versions WHERE draft=? AND id=?").get(local.id, existing.local_version_id))
        fail3("\u672A\u627E\u5230\u5BF9\u5E94\u7684\u672C\u5730\u53D1\u5E03\u8BB0\u5F55\uFF0C\u8BF7\u5148\u62C9\u53D6\u7EBF\u4E0A\u7248\u672C");
      if (existing && args.current && existing.current_version_id !== args.current)
        fail3("\u7EBF\u4E0A\u7248\u672C\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0");
      if (!existing && args.current) fail3("\u539F\u6258\u7BA1\u5E94\u7528\u5DF2\u4E0B\u7EBF\uFF0C\u8BF7\u5237\u65B0");
      sources = editorSources(local, draft, db);
    } : void 0);
    check();
    if (access === "market" || access === "cloud") return { template: snapshot };
    const version2 = randomUUID7();
    const saveVersion = (url2) => db.prepare("INSERT INTO versions VALUES(?,?,?,?,?,?)").run(version2, local.id, local.hash, JSON.stringify(local.document), Date.now(), url2);
    if (!snapshot) {
      saveVersion(null);
      return { version: version2 };
    }
    if (draft(local.id).hash !== local.hash) fail3("\u5DE5\u4F5C\u6D41\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4");
    const body = {
      snapshot: { ...snapshot, editor_sources: sources, icon: appIcon(local.document.app), local_version_id: version2, document_hash: local.hash },
      ...existing ? { expected_version_id: existing.current_version_id } : { access }
    };
    const published = existing ? await request2("/workflow-apps/" + id2.parse(existing.id) + "/versions", "POST", body) : await request2("/workflow-apps", "POST", { ...body, name: local.name, description: local.document.app.description || "" });
    const url = published.web_url ?? existing?.web_url ?? null;
    const appId = existing?.id ?? published.id;
    const current = existing ? published.id : published.current_version_id ?? published.version?.id;
    saveVersion(url);
    if (appId && current) hosted.bind(local.id, appId, current, local.hash);
    const result = { version: version2, url, state: published.review_state, current, access: existing?.access ?? access };
    if (plan.preview.share) result.template = await plan.publishTemplate();
    return result;
  }
  return {
    async operate(input, signal) {
      check();
      switch (input.action) {
        case "collections": {
          const page = z22.number().int().min(1).max(1e4).default(1).parse(input.page);
          const result = await request2("/knowledge/collections?page_size=50&page=" + page, "GET", null, signal);
          return { page, total: result.total, items: result.items.map(({ id: id3, name: name2, document_count }) => ({ id: id3, name: name2, document_count })) };
        }
        case "wiki": {
          const id3 = decimal.parse(input.collection_id);
          const page = z22.number().int().min(1).max(1e4).default(1).parse(input.page);
          const topic = z22.string().max(80).default("").parse(input.topic);
          const params = new URLSearchParams({ topic, offset: String((page - 1) * 30) });
          const data = await request2("/knowledge/collections/" + id3 + "/wiki?" + params, "GET", null, signal);
          return { ...data, page, sources: data.sources?.map(({ content, ...source }) => source) };
        }
        case "hosted": {
          const result = await request2("/workflow-apps", "GET", null, signal);
          return result.items.map(({ id: id3, name: name2, description, web_url }) => ({ id: id3, name: name2, description, web_url }));
        }
        case "search":
          return searchKnowledge({
            query: input.query,
            source: "agent",
            scope: input.scope,
            dataset_ids: z22.array(decimal).min(1).max(10).parse(input.collection_ids)
          }, request2, 2e5, signal);
        case "workflows":
          return db.prepare("SELECT id,name FROM drafts ORDER BY updated DESC LIMIT 100").all();
        case "read":
          return exportWorkflowDsl(draft(input.id).document);
        case "template":
          return exportWorkflowDsl(blankWorkflowDocument("advanced-chat", "Chatbot"));
        case "models":
          return grant.catalog.map(({ id: id3, name: name2, reasoning, reasoningAliases, maxTokens }) => ({ id: id3, name: name2, provider: "platform", reasoning, reasoningAliases, maxTokens }));
        case "interface": {
          const child = draft(input.id);
          const { inputs, outputs } = childSchema(child.document);
          return {
            type: "workflow-call",
            title: child.name,
            workflow_id: child.id,
            outputs,
            inputs: inputs.map((field) => ({ ...field, value_selector: field.name.startsWith("sys.") ? field.name.split(".") : [] }))
          };
        }
        case "resources":
          return db.prepare("SELECT id,info FROM installed ORDER BY rowid DESC LIMIT 100").all().map((row) => {
            const { name: name2, kind, version: version2, state, draftId, own } = JSON.parse(row.info);
            return { id: row.id, name: name2, kind, version: version2, state, draftId, source: own ? "local" : "market" };
          });
        case "create": {
          const doc = cleanDocument(readWorkflowDsl(z22.string().min(1).max(2e5).parse(input.source)).raw);
          const compiled = expandCalls(doc, (key) => draft(key).document, []);
          workflowGraph(platformWorkflowSource(workflowEngineSource(compiled)), {}, false, "save");
          const { id: id3, name: name2 } = create(doc);
          return { id: id3, name: name2, state: "draft" };
        }
        default:
          fail3("\u65E0\u6548\u7684\u667A\u67A2\u64CD\u4F5C");
      }
    },
    close() {
      for (const run of runs.values()) run.controller.abort();
      for (const skill of skills.values()) skill.dispose();
      db.close();
    },
    async invoke(args, signal) {
      check();
      switch (args.action) {
        case "plugins":
          return db.prepare("SELECT id,name,doc FROM drafts WHERE id<>? ORDER BY updated DESC").all(id2.parse(args.id)).flatMap(({ id: id3, name: name2, doc }) => {
            try {
              return [{ id: id3, name: name2, ...childSchema(JSON.parse(doc)) }];
            } catch (error) {
              return [{ id: id3, name: name2, issue: error.message }];
            }
          });
        case "list":
          return {
            drafts: db.prepare("SELECT d.id,d.name,d.updated,d.hash,h.hash AS hostedHash,h.version AS hostedVersion,json_extract(d.doc,'$.app') AS app FROM drafts d LEFT JOIN hosted_links h ON h.draft=d.id ORDER BY d.updated DESC").all().map(({ app, ...row }) => ({ ...row, icon: appIcon(JSON.parse(app)) })),
            models: grant.catalog.map(({ id: id3, name: name2, maxTokens, reasoning, reasoningAliases }) => ({ id: id3, name: name2, maxTokens, reasoning, reasoningAliases })),
            installed: db.prepare("SELECT id,info FROM installed").all().map((row) => {
              const { zip, schema: schema2, tools, ...info } = JSON.parse(row.info);
              return { ...info, local: row.id, issue: loadIssues.get(row.id) };
            })
          };
        case "create": {
          const doc = blankWorkflowDocument("advanced-chat", title.parse(args.name));
          const template = z22.enum(["basicChat", "agentChat", "knowledgeChat", "blankChat", "webChat", "docChat"]).default("basicChat").parse(args.template);
          doc.app.description = z22.string().trim().max(400).default("").parse(args.description);
          const icon = appIcon(args.icon);
          Object.assign(doc.app, { icon_type: icon.type, icon: icon.value, icon_background: icon.background });
          const model3 = doc.workflow.graph.nodes.find((node2) => node2.id === "llm").data.model;
          model3.provider = "platform";
          model3.name = grant.catalog[0]?.id ?? "";
          const graph = doc.workflow.graph;
          const [, llm, answer] = graph.nodes;
          if (template === "agentChat") {
            llm.id = "agent";
            llm.data = {
              type: "dsh-agent",
              title: "Agent",
              model: model3,
              context: { enabled: false, turns: 10 },
              instructions: "\u4F60\u662F\u4E00\u4E2A\u4E50\u4E8E\u52A9\u4EBA\u7684\u52A9\u624B\u3002\u56DE\u7B54\u7B80\u6D01\u51C6\u786E\uFF1B\u9700\u8981\u65F6\u518D\u4F7F\u7528\u53EF\u7528\u5DE5\u5177\uFF0C\u4E0D\u8981\u81C6\u9020\u5DE5\u5177\u7ED3\u679C\u3002",
              task: "{{#sys.query#}}",
              max_steps: 20,
              timeout_seconds: 3600,
              resources: { skill: [], tool: [], mcp: [], prompt: [], workflow: [] },
              execution: { environment: "sandbox", sandbox: "platform" }
            };
            answer.data.answer = "{{#agent.text#}}";
          } else if (template === "knowledgeChat") {
            graph.nodes.splice(1, 0, { id: "retrieval", type: "custom", position: { x: 400, y: 280 }, data: {
              type: "knowledge-retrieval",
              title: "\u77E5\u8BC6\u68C0\u7D22",
              query_variable_selector: ["sys", "query"],
              dataset_ids: [],
              retrieval_mode: "multiple",
              multiple_retrieval_config: {},
              metadata_filtering_mode: "disabled"
            } });
            llm.data.context.variable_selector = ["retrieval", "result"];
            llm.data.prompt_template = [{ role: "system", text: "\u8BF7\u6839\u636E\u4EE5\u4E0B\u77E5\u8BC6\u5E93\u5185\u5BB9\u56DE\u7B54\u7528\u6237\u95EE\u9898\uFF0C\u65E0\u6CD5\u786E\u8BA4\u65F6\u8BF4\u660E\u539F\u56E0\u3002\n{{#context#}}" }];
            llm.position.x += 320;
            answer.position.x += 320;
          } else if (template === "docChat" || template === "webChat") {
            const file = template === "docChat";
            graph.nodes[0].data.variables = [{ variable: file ? "document" : "url", label: file ? "\u6587\u6863" : "\u7F51\u5740", type: file ? "file" : "text-input", required: true }];
            graph.nodes.splice(1, 0, { id: file ? "extract" : "fetch", type: "custom", position: { x: 400, y: 280 }, data: file ? { type: "document-extractor", title: "\u63D0\u53D6\u6587\u672C", variable_selector: ["start", "document"], is_array_file: false, parser: "anydoc" } : {
              type: "http-request",
              title: "\u6293\u53D6\u7F51\u9875",
              method: "get",
              url: "{{#start.url#}}",
              authorization: { type: "no-auth", config: null },
              headers: "",
              params: "",
              body: { type: "none", data: [] },
              timeout: { max_connect_timeout: 0, max_read_timeout: 0, max_write_timeout: 0 }
            } });
            llm.data.title = file ? "\u603B\u7ED3" : "\u6574\u7406\u6210\u6458\u8981";
            llm.data.context = { enabled: false, variable_selector: [] };
            llm.data.prompt_template = [{ role: "system", text: file ? "\u8BF7\u628A\u4E0B\u9762\u7684\u6587\u6863\u6574\u7406\u6210\u6458\u8981\uFF1A\u5148\u7ED9\u51FA\u4E09\u5230\u4E94\u6761\u8981\u70B9\uFF0C\u518D\u7ED9\u51FA\u4E0D\u8D85\u8FC7\u4E00\u767E\u5B57\u7684\u7ED3\u8BBA\u3002\u4FDD\u7559\u5173\u952E\u6570\u5B57\u4E0E\u4E13\u6709\u540D\u8BCD\uFF0C\u4E0D\u8981\u7F16\u9020\u539F\u6587\u6CA1\u6709\u7684\u5185\u5BB9\u3002\n\n\u6587\u6863\u5185\u5BB9\uFF1A\n{{#extract.text#}}" : "\u8BF7\u628A\u4E0B\u9762\u7684\u7F51\u9875\u5185\u5BB9\u6574\u7406\u6210\u4E00\u4EFD\u4E2D\u6587\u6458\u8981\uFF1A\u5148\u7528\u4E00\u53E5\u8BDD\u8BF4\u660E\u9875\u9762\u4E3B\u9898\uFF0C\u518D\u5217\u51FA\u4E09\u5230\u4E94\u6761\u8981\u70B9\u3002\u9875\u9762\u91CC\u6CA1\u6709\u7684\u4FE1\u606F\u4E0D\u8981\u8865\u5145\u3002\n\n\u7F51\u9875\u5185\u5BB9\uFF1A\n{{#fetch.body#}}" }];
            llm.position.x += 320;
            answer.position.x += 320;
          } else if (template === "blankChat") graph.nodes.splice(1);
          graph.viewport.zoom = graph.nodes.length > 3 ? 0.7 : 1;
          graph.edges = graph.nodes.slice(1).map((target, i) => {
            const source = graph.nodes[i];
            return {
              ...graph.edges[0],
              id: source.id + "-" + target.id,
              source: source.id,
              target: target.id,
              data: { sourceType: source.data.type, targetType: target.data.type }
            };
          });
          return create(doc);
        }
        case "import":
          return create(cleanDocument(readWorkflowDsl(z22.string().max(8e6).parse(args.source)).raw));
        case "export":
          return exportWorkflowDsl(draft(args.id).document);
        case "hostHistory":
          return hosted.history(args, signal);
        case "hostRestore":
          return hosted.restore(args, signal);
        case "copyDraft": {
          const row = draft(args.id);
          row.document.app.name = row.name.slice(0, 115) + " \xB7 \u526F\u672C";
          return create(row.document);
        }
        case "open":
          return { ...draft(args.id), hostedVersion: hosted.link(args.id)?.version };
        case "save": {
          const doc = cleanDocument(args.document);
          const hash = workflowDocumentHash(doc);
          const result = db.prepare("UPDATE drafts SET doc=?,name=?,updated=?,hash=? WHERE id=? AND hash=?").run(JSON.stringify(doc), title.parse(doc.app.name), Date.now(), hash, id2.parse(args.id), z22.string().parse(args.hash));
          if (!result.changes) throw new PlatformError(409, "\u8349\u7A3F\u5DF2\u88AB\u5176\u4ED6\u7A97\u53E3\u4FEE\u6539\uFF0C\u8BF7\u91CD\u65B0\u52A0\u8F7D");
          return { hash };
        }
        case "remove": {
          const local = draft(args.id);
          if (local.hash !== args.hash) fail3("\u8349\u7A3F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u52A0\u8F7D");
          checkUnused(local.id);
          db.prepare("DELETE FROM restored_children WHERE local=?").run(local.id);
          db.prepare("DELETE FROM template_numbers WHERE draft=?").run(local.id);
          db.prepare("DELETE FROM hosted_links WHERE draft=?").run(local.id);
          db.prepare("DELETE FROM drafts WHERE id=?").run(local.id);
          db.prepare("DELETE FROM versions WHERE draft=?").run(local.id);
          db.prepare("DELETE FROM previews WHERE draft=?").run(local.id);
          return true;
        }
        case "versions":
          return db.prepare("SELECT id,created,url FROM versions WHERE draft=? ORDER BY created DESC").all(id2.parse(args.id)).map((row) => moved && row.url?.startsWith("https://103.47.80.86:18080/") ? { ...row, url: row.url.replace("https://103.47.80.86:18080/", "https://175.178.235.165:18080/") } : row);
        case "version": {
          const row = db.prepare("SELECT doc FROM versions WHERE draft=? AND id=?").get(id2.parse(args.id), id2.parse(args.version));
          if (!row) fail3("\u7248\u672C\u4E0D\u5B58\u5728");
          return JSON.parse(row.doc);
        }
        case "publicationDependencies":
          return args.access === void 0 ? marketPlan(id2.parse(args.id)).preview : preparePublication(args).plan?.preview;
        case "publish":
          return publish(args);
        case "mcpTest": {
          const item = args.id ? resource2(id2.parse(args.id)) : { kind: "mcp", content: z22.string().max(1e4).parse(args.content) };
          if (item.kind !== "mcp") fail3("\u8BF7\u9009\u62E9 MCP");
          if (args.headers) {
            const values = headerValues(args.headers);
            item.readHeaders = async () => values;
          }
          const tools = await discover({ ...item, tested: true }, grant, request2, AbortSignal.any([signal ?? grant.controller.signal, grant.controller.signal]));
          if (args.id) {
            const key = item.id;
            if (resource2(key).content !== item.content || resource2(key).resource.version !== item.resource.version) fail3("\u8D44\u6E90\u5DF2\u66F4\u6539");
            const names = args.headers ? await storeHeaders(key, item.content, args.headers, item.resource.version) : item.resource.headerNames ?? [];
            db.prepare("UPDATE installed SET info=json_set(info,'$.headerNames',json(?),'$.localApproved',json('true'),'$.toolCount',?,'$.tools',json(?)) WHERE id=? AND content=?").run(JSON.stringify(names), tools.length, JSON.stringify(tools), key, item.content);
          }
          return tools;
        }
        case "globalSkills":
          return globalSkills(ctx, args, signal ?? grant.controller.signal);
        case "skillPreview":
          return skillPreview(ctx, skills, args, signal ?? grant.controller.signal);
        case "resourceTools":
          return resource2(id2.parse(args.id)).resource?.tools ?? null;
        case "resourceSource": {
          const item = resource2(id2.parse(args.id));
          return item.resource?.schema ?? item.content;
        }
        case "resourceHistory":
          return localStore.history(id2.parse(args.id));
        case "resourceRestore":
          return localStore.restore(id2.parse(args.id), args.version);
        case "withdrawResource":
          return localStore.withdraw(id2.parse(args.id));
        case "localCreate":
          return localStore.create(args);
        case "skillInfo":
          return localStore.inspect(args.zip);
        case "submitResource": {
          const key = id2.parse(args.id);
          return resource2(key).kind === "workflow" ? marketPlan(key).execute(args.confirmation) : localStore.submit(key);
        }
        case "reviewStatus":
          return localStore.submit(id2.parse(args.id), true);
        case "localReferences": {
          if (!args.knowledge) return localReferences(id2.parse(args.id));
          const key = decimal.parse(args.id);
          const remote = await request2("/knowledge/collections/" + key + "/references", "GET", null, signal);
          return [...localReferences(key, true), ...remote.items];
        }
        case "cloudUpload": {
          const key = id2.parse(args.id);
          if (resource2(key).kind === "workflow") fail3("\u8BF7\u4ECE\u5DE5\u4F5C\u6D41\u8349\u7A3F\u4E0A\u4F20");
          return localStore.submit(key, false, void 0, true);
        }
        case "cloudList": {
          const kind = z22.enum(["skill", "mcp", "tool", "prompt", "workflow"]).parse(args.kind);
          const query = new URLSearchParams({
            mine: "true",
            owner_id: String(grant.user.id),
            kind,
            page: String(z22.number().int().positive().parse(args.page)),
            q: z22.string().max(120).parse(args.query)
          });
          const result = await request2("/resources?" + query, "GET", null, signal);
          const items = result.items.filter((row) => String(row.owner_id) === String(grant.user.id));
          const states = JSON.stringify(Object.fromEntries(items.map((row) => [row.id, row.state])));
          for (const table of ["installed", "resource_versions"]) {
            db.prepare(`UPDATE ${table} SET info=json_set(info,'$.state',s.value)
              FROM json_each(?) AS s WHERE s.key=json_extract(info,'$.id')
              AND json_extract(info,'$.own')=1 AND json_extract(info,'$.state') IS NOT s.value`).run(states);
          }
          return { ...result, items };
        }
        case "cloudRestore":
          return install(decimal.parse(args.id), true);
        case "cloudReferences":
          return request2("/resources/" + decimal.parse(args.id) + "/references", "GET", null, signal);
        case "cloudSharePlan":
          return request2("/resources/" + decimal.parse(args.id) + "/share-plan", "GET", null, signal);
        case "cloudChange": {
          const vid = decimal.parse(args.id);
          const revision = z22.number().int().positive().parse(args.revision);
          const op = z22.enum(["unshare", "submit", "delete"]).parse(args.operation);
          const path = "/resources/" + vid;
          if (op === "delete") {
            await request2(path + "?revision=" + revision, "DELETE");
            syncVersion(vid, "deleted");
          } else {
            const reply = await request2(path + "/" + op, "POST", { revision });
            syncVersion(vid, op === "unshare" ? "withdrawn" : reply.state);
            if (op === "submit") return reply.state;
          }
          return true;
        }
        case "hostChange": {
          const path = "/workflow-apps/" + id2.parse(args.id);
          const revision = z22.number().int().positive().parse(args.revision);
          const operation = z22.enum(["enable", "pause", "remove", "owner", "signed-in"]).parse(args.operation);
          if (operation === "remove") return request2(path, "DELETE", { revision });
          if (["owner", "signed-in"].includes(operation)) return request2(path + "/access", "PUT", { revision, access: operation });
          return request2(path + "/availability", "POST", { revision, enabled: operation === "enable" });
        }
        case "install":
          return install(args.id);
        case "resource":
          return resource2(args.id).content;
        case "uninstall": {
          const key = id2.parse(args.id);
          checkUnused(key);
          if (localStore.busy.has(key)) fail3("\u8D44\u6E90\u6B63\u5728\u63D0\u4EA4");
          const snapshots = db.prepare("SELECT info,content FROM installed WHERE id=? UNION ALL SELECT info,content FROM resource_versions WHERE local=?").all(key, key);
          for (const snap of snapshots) if (JSON.parse(snap.info).headerNames?.length) await ctx.credentials.deleteRecord(credentialKey(key, snap.content, JSON.parse(snap.info).version));
          db.prepare("DELETE FROM resource_versions WHERE local=?").run(key);
          skills.get(key)?.dispose();
          skills.delete(key);
          loadIssues.delete(key);
          db.prepare("DELETE FROM installed WHERE id=?").run(key);
          return true;
        }
        case "logs":
          return db.prepare(`SELECT id, started AS created_at,
          json_extract(body,'$.conversation_id') AS conversation_id, json_extract(body,'$.state') AS state,
          json_extract(body,'$.finished_at') AS finished_at, json_extract(body,'$.node') AS node,
          substr(json_extract(body,'$.error'),1,1200) AS error,
          substr(coalesce(json_extract(body,'$.inputs."sys.query"'), json_extract(body,'$.inputs.query'),
            json_extract(body,'$.inputs')),1,1200) AS question,
          substr(coalesce(json_extract(body,'$.outputs.answer'), json_extract(body,'$.outputs')),1,1200) AS answer
          FROM previews WHERE draft=? ORDER BY started DESC`).all(id2.parse(args.id));
        case "trace": {
          const row = db.prepare("SELECT body FROM previews WHERE draft=? AND id=?").get(id2.parse(args.id), id2.parse(args.run));
          if (!row) fail3("\u8FD0\u884C\u65E5\u5FD7\u5DF2\u8FC7\u671F");
          return JSON.parse(row.body);
        }
        case "debug": {
          const local = draft(args.id);
          if (local.hash !== args.hash) fail3("\u8349\u7A3F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u52A0\u8F7D");
          local.document = executable(local);
          return debugGraph(local, args, grant, request2, runs, resource2, attachSkills, record3);
        }
        case "stream": {
          const run = runs.get(id2.parse(args.run));
          if (!run) fail3("\u8FD0\u884C\u8BB0\u5F55\u5DF2\u8FC7\u671F");
          let offset = 0, unsubscribe;
          const encoder = new TextEncoder();
          return new Response(new ReadableStream({
            start(controller) {
              const close = () => {
                unsubscribe();
                controller.close();
              };
              const send = () => {
                const events = run.events.slice(offset);
                offset += events.length;
                const approvals = [...run.approvals.values()].map(({ id: id3, command }) => ({ id: id3, command }));
                controller.enqueue(encoder.encode("data: " + JSON.stringify({ ...run.result, events, approvals }) + "\n\n"));
                if (run.result.state !== "running") close();
              };
              unsubscribe = () => {
                run.listeners.delete(send);
                signal.removeEventListener("abort", close);
              };
              signal.addEventListener("abort", close, { once: true });
              run.listeners.add(send);
              send();
            },
            cancel() {
              unsubscribe();
            }
          }), { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" } });
        }
        case "decide": {
          const pending = runs.get(id2.parse(args.run))?.approvals.get(id2.parse(args.approval));
          if (!pending) throw new PlatformError(409, "\u5BA1\u6279\u5DF2\u5904\u7406\u6216\u5931\u6548");
          pending.decide(z22.boolean().parse(args.allowed));
          return true;
        }
        case "stop":
          runs.get(id2.parse(args.run))?.controller.abort();
          return true;
        default:
          fail3("\u64CD\u4F5C\u4E0D\u5B58\u5728");
      }
    }
  };
}
function mountStudio(ctx, capture, expire) {
  ctx.effect(() => ctx.tools.register({
    name: "zhishu_platform",
    description: "Use the signed-in Zhishu account. Browse collections and wiki citations, search documents, list local drafts, resources or hosted apps, read a draft or its callable interface, get model settings and templates, or create a NEW draft. Never publishes.",
    parameters: { type: "object", additionalProperties: false, required: ["action"], properties: {
      action: { type: "string", enum: ["collections", "wiki", "search", "workflows", "hosted", "read", "interface", "resources", "template", "models", "create"] },
      scope: { type: "string", enum: ["auto", "wiki", "original"] },
      collection_id: { type: "string" },
      topic: { type: "string" },
      page: { type: "integer" },
      collection_ids: { type: "array", items: { type: "string" } },
      query: { type: "string" },
      id: { type: "string", description: "Draft ID for read or interface" },
      source: { type: "string", description: "Complete YAML for create" }
    } },
    output: { schema: { type: "string" }, render: (_, text) => [{ type: "text", text }] },
    async execute(input, exec) {
      const grant = await capture();
      if (!grant?.studio) fail3("\u8BF7\u5148\u5728\u667A\u67A2\u7684\u300C\u5E73\u53F0\u8D26\u53F7\u300D\u767B\u5F55");
      const data = await grant.studio.operate(z22.object({ action: z22.string() }).loose().parse(input), exec.signal);
      grant.controller.signal.throwIfAborted();
      const text = typeof data === "string" ? data : JSON.stringify(data);
      if (text.length > 2e5) fail3("\u5185\u5BB9\u8FC7\u957F\uFF0C\u8BF7\u5728\u667A\u67A2\u9762\u677F\u4E2D\u67E5\u770B");
      return text;
    }
  }));
  ctx.effect(() => ctx.connection.fetch.register({
    path: "/api/zhishu/studio",
    methods: ["POST"],
    requestBody: "buffered",
    async fetch(request2) {
      if (request2.headers.get("content-type") !== "application/json") return new Response(null, { status: 415 });
      const grant = await capture();
      if (!grant?.studio) return new Response(null, { status: 401 });
      try {
        const result = await grant.studio.invoke(await request2.json(), request2.signal);
        grant.controller.signal.throwIfAborted();
        if (result instanceof Response) return result;
        return Response.json(result, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        const message = error instanceof z22.ZodError ? error.issues[0]?.message : error.message;
        return Response.json({ message: String(message).slice(0, 350) }, { status: error instanceof PlatformError ? error.status : 422 });
      }
    }
  }));
  return { open: (grant) => openStudio(ctx, grant, expire) };
}
export {
  mountStudio
};
