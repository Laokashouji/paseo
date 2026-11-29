import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateMessageDefaultsModule } from "./extract-message-defaults.mjs";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envelopeSource = resolve(packageRoot, "src/validation/ws-outbound-envelope.ts");
const source = resolve(packageRoot, "codegen/generated/ws-outbound.compile.ts");
const runtimeSchemaMetadata = resolve(
  packageRoot,
  "src/generated/validation/ws-outbound-schema-metadata.ts",
);
const output = resolve(packageRoot, "src/generated/validation/ws-outbound.aot.ts");
const outputDir = dirname(output);
const defaultsOutput = resolve(packageRoot, "src/generated/validation/message-defaults.ts");

// Split generated validators into bounded chunks so Metro / Babel transforms stay well below
// worker heap ceilings (each compiled .js chunk stays far below 2 MB).
const MAX_EXPORTS_PER_CHUNK = 20;
const MAX_CHUNK_SOURCE_BYTES = 550 * 1024;
const CHUNK_SOURCE_FILE_PATTERN = /^ws-outbound\.chunk-\d+\.aot\.ts$/;

const require = createRequire(import.meta.url);
const zodAotEntry = require.resolve("zod-aot");
const zodAotRoot = resolve(dirname(zodAotEntry), "..");
const emitterPath = resolve(zodAotRoot, "dist/cli/emitter.js");
const discriminatedUnionPath = resolve(
  zodAotRoot,
  "dist/core/codegen/schemas/discriminated-union.js",
);

async function ensureZodAotRuntimeImportExtensionPatch() {
  const emitter = await readFile(emitterPath, "utf8");
  if (emitter.includes('sourceRelPath.endsWith(".js")')) {
    return;
  }

  const before = 'let importPath = sourceRelPath.replace(/\\.[cm]?[jt]sx?$/, "");';
  const after =
    'let importPath = sourceRelPath.endsWith(".js")\n        ? sourceRelPath\n        : sourceRelPath.replace(/\\.[cm]?[jt]sx?$/, "");';
  if (!emitter.includes(before)) {
    throw new Error("zod-aot emitter shape changed; update the runtime import extension patch");
  }
  await writeFile(emitterPath, emitter.replace(before, after));
}

async function ensureZodAotDiscriminatedUnionOutputPatch() {
  let discriminatedUnionEmitter = await readFile(discriminatedUnionPath, "utf8");
  if (
    discriminatedUnionEmitter.includes(
      "const needsOutputPropagation = ir.options.some(hasMutation);",
    )
  ) {
    return;
  }

  const importBefore = 'import { escapeString } from "../context.js";';
  const importAfter = 'import { escapeString, hasMutation } from "../context.js";';
  const outputFlagBefore = "const discKey = escapeString(ir.discriminator);\n    let code = emit `";
  const outputFlagAfter =
    "const discKey = escapeString(ir.discriminator);\n    const needsOutputPropagation = ir.options.some(hasMutation);\n    let code = emit `";
  const propagationBefore =
    "        ${g.visit(option, { input: objVar, output: objVar })}\n        break;`;";
  const propagationAfter =
    '        ${g.visit(option, { input: objVar, output: objVar })}\n        ${needsOutputPropagation ? `${g.output}=${objVar};` : ""}\n        break;`;';

  if (
    !discriminatedUnionEmitter.includes(importBefore) ||
    !discriminatedUnionEmitter.includes(outputFlagBefore) ||
    !discriminatedUnionEmitter.includes(propagationBefore)
  ) {
    throw new Error("zod-aot discriminated-union emitter shape changed; update the output patch");
  }

  discriminatedUnionEmitter = discriminatedUnionEmitter
    .replace(importBefore, importAfter)
    .replace(outputFlagBefore, outputFlagAfter)
    .replace(propagationBefore, propagationAfter);
  await writeFile(discriminatedUnionPath, discriminatedUnionEmitter);
}

await Promise.all([
  ensureZodAotRuntimeImportExtensionPatch(),
  ensureZodAotDiscriminatedUnionOutputPatch(),
]);

const [
  { loadSourceFile },
  { discoverSchemas },
  { compileSchemas },
  { generateCompiledFileContent },
] = await Promise.all([
  import(pathToFileURL(resolve(zodAotRoot, "dist/loader.js")).href),
  import(pathToFileURL(resolve(zodAotRoot, "dist/discovery.js")).href),
  import(pathToFileURL(resolve(zodAotRoot, "dist/core/pipeline.js")).href),
  import(pathToFileURL(resolve(zodAotRoot, "dist/cli/emitter.js")).href),
]);

// One compiled validator per session message plus a tag-only envelope. zod-aot emits one function
// per compiled schema, so this keeps every generated function small enough for V8 to optimize cheaply.
const {
  sessionOutboundMessageOptions,
  sessionInboundMessageOptions,
  helloRejectedReasons,
  agentSnapshotPayloadSchema,
  legacySchemaTransformDefaults,
} = await loadSourceFile(envelopeSource, { cacheBust: true });
const sessionTags = sessionOutboundMessageOptions.map((option) => option.shape.type.value);
function sessionExport(index) {
  return `SessionOutboundMessage${index}`;
}
const envelopeImport = relative(dirname(source), envelopeSource)
  .replace(/\.ts$/, ".js")
  .split(sep)
  .join("/");
const metadataImport = relative(dirname(runtimeSchemaMetadata), envelopeSource)
  .replace(/\.ts$/, ".js")
  .split(sep)
  .join("/");

await mkdir(dirname(source), { recursive: true });
await writeFile(
  source,
  [
    "// AUTO-GENERATED by generate-validation-aot.mjs — DO NOT EDIT",
    'import { compile } from "zod-aot";',
    `import { WSOutboundEnvelopeSchema, sessionOutboundMessageOptions } from "${envelopeImport}";`,
    "export const WSOutboundEnvelope = compile(WSOutboundEnvelopeSchema);",
    ...sessionTags.map(
      (_, index) =>
        `export const ${sessionExport(index)} = compile(sessionOutboundMessageOptions[${index}]);`,
    ),
    "",
  ].join("\n"),
);
await mkdir(dirname(runtimeSchemaMetadata), { recursive: true });
await writeFile(
  runtimeSchemaMetadata,
  [
    "// AUTO-GENERATED by generate-validation-aot.mjs — DO NOT EDIT",
    `import { WSOutboundEnvelopeSchema, sessionOutboundMessageOptions } from "${metadataImport}";`,
    "export const WSOutboundEnvelope = { schema: WSOutboundEnvelopeSchema };",
    ...sessionTags.map(
      (_, index) =>
        `export const ${sessionExport(index)} = { schema: sessionOutboundMessageOptions[${index}] };`,
    ),
    "",
  ].join("\n"),
);

const schemas = await discoverSchemas(source, { cacheBust: true });
if (schemas.length !== sessionTags.length + 1) {
  throw new Error(
    `Expected ${sessionTags.length + 1} zod-aot compile() exports in ${relative(packageRoot, source)}, found ${schemas.length}`,
  );
}

const compiled = compileSchemas(schemas, { mode: "inline" });
const runtimeImportPath = relative(outputDir, runtimeSchemaMetadata)
  .replace(/\.[cm]?[jt]sx?$/, ".js")
  .split(sep)
  .join("/");

function estimateCompiledSchemaBytes(item) {
  return (
    Buffer.byteLength(item.codegenResult.code, "utf8") +
    Buffer.byteLength(item.codegenResult.functionDef, "utf8")
  );
}

function partitionCompiledSchemas(items) {
  const chunks = [];
  let current = [];
  let currentBytes = 0;

  for (const item of items) {
    const itemBytes = estimateCompiledSchemaBytes(item);
    if (
      current.length > 0 &&
      (current.length >= MAX_EXPORTS_PER_CHUNK || currentBytes + itemBytes > MAX_CHUNK_SOURCE_BYTES)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(item);
    currentBytes += itemBytes;
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

async function cleanStaleChunkFiles(dir, pattern) {
  let entries;
  try {
    entries = await readdir(dir);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
  await Promise.all(
    entries
      .filter((name) => pattern.test(name))
      .map((name) => rm(resolve(dir, name), { force: true })),
  );
}

await mkdir(outputDir, { recursive: true });
await cleanStaleChunkFiles(outputDir, CHUNK_SOURCE_FILE_PATTERN);

const chunks = partitionCompiledSchemas(compiled);
const chunkImports = [];

await Promise.all(
  chunks.map(async (chunk, index) => {
    const chunkStem = `ws-outbound.chunk-${String(index).padStart(2, "0")}.aot`;
    const chunkPath = resolve(outputDir, `${chunkStem}.ts`);
    const chunkContent = generateCompiledFileContent(chunk, runtimeImportPath, {
      zodCompat: false,
    }).replace(
      "// AUTO-GENERATED by zod-aot — DO NOT EDIT",
      "// @ts-nocheck\n// AUTO-GENERATED by zod-aot — DO NOT EDIT",
    );
    await writeFile(chunkPath, chunkContent);
    const exportedNames = chunk.map((item) => item.exportName).join(", ");
    chunkImports[index] = `import { ${exportedNames} } from "./${chunkStem}.js";`;
  }),
);

const entryContent = [
  "// @ts-nocheck",
  "// AUTO-GENERATED by generate-validation-aot.mjs — DO NOT EDIT",
  ...chunkImports,
  "",
  "export { WSOutboundEnvelope };",
  "",
  "export const SessionOutboundMessageValidators = {",
  ...sessionTags.map((tag, index) => `  ${JSON.stringify(tag)}: ${sessionExport(index)},`),
  "};",
  "",
].join("\n");

await writeFile(output, entryContent);

const generatedDefaults = generateMessageDefaultsModule({
  sessionOutboundMessageOptions,
  sessionInboundMessageOptions,
  helloRejectedReasons,
  agentSnapshotPayloadSchema,
  legacySchemaTransformDefaults,
});
await writeFile(defaultsOutput, generatedDefaults.content);

console.info(
  `generated ${relative(packageRoot, output)} (${chunks.length} chunks): envelope + ${sessionTags.length} session message validators; ${relative(packageRoot, defaultsOutput)}: ${generatedDefaults.outboundCount} outbound + ${generatedDefaults.inboundCount} inbound default tables`,
);
