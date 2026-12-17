#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Expo precompiled pods whose XCFrameworks link against @rpath/React.framework/React.
// ExpoModulesJSI ships its own SPM XCFramework independently and does not link React.framework.
const NON_REACT_PRECOMPILED_PODS = new Set(["ExpoModulesJSI"]);

// System Swift stdlib shims live in iOS's dyld shared cache under /usr/lib/swift/.
const SYSTEM_SWIFT_RPATH_RE = /^@rpath\/libswift[^/]+\.dylib$/;

const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_ESCAPE_RE, "");
}

function listDirs(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

function hasDirectXcframework(dirPath) {
  return listDirs(dirPath).some((name) => name.endsWith(".xcframework"));
}

/**
 * Parses `pod install` output + Pods/ layout to verify React Native Core and
 * Expo precompiled XCFrameworks agree on whether React.framework is prebuilt.
 *
 * Background: React Native's `rncore.rb` silently reverts to building React
 * statically from source if its Maven HTTP probe times out, while leaving
 * `RCT_USE_PREBUILT_RNCORE=1` in ENV. Expo's `precompiled_modules.rb` only
 * checks that ENV var, so precompiled Expo XCFrameworks (e.g. ExpoModulesWorklets)
 * still get embedded expecting `@rpath/React.framework/React`, crashing at launch.
 */
export function verifyPodsConsistency({ iosDir, podLogText = "" }) {
  const podsDir = path.join(iosDir, "Pods");
  const podfileLockPath = path.join(iosDir, "Podfile.lock");
  const cleanLog = stripAnsi(podLogText);

  const podfileLock = fs.existsSync(podfileLockPath)
    ? fs.readFileSync(podfileLockPath, "utf8")
    : "";

  const hasPrebuiltReactDir = fs.existsSync(
    path.join(podsDir, "React-Core-prebuilt", "React.xcframework"),
  );
  const hasPrebuiltReactInLock = /^\s*-\s+React-Core-prebuilt\b/m.test(podfileLock);
  const hasPrebuiltReactCore = hasPrebuiltReactDir || hasPrebuiltReactInLock;

  const precompiledPodSet = new Set();

  // 1. Inspect Pods/Expo* directories for precompiled .xcframework bundles.
  for (const podName of listDirs(podsDir)) {
    if (!podName.startsWith("Expo")) continue;
    if (NON_REACT_PRECOMPILED_PODS.has(podName)) continue;
    if (hasDirectXcframework(path.join(podsDir, podName))) {
      precompiledPodSet.add(podName);
    }
  }

  // 2. Also inspect pod install log summary lines (`[Expo-precompiled]   📦 <PodName>`).
  const precompiledLogRe = /\[Expo-precompiled\]\s+.*?\b(Expo[A-Za-z0-9_]+)\s+\([^)]+\)/g;
  for (const match of cleanLog.matchAll(precompiledLogRe)) {
    const podName = match[1];
    if (!NON_REACT_PRECOMPILED_PODS.has(podName)) {
      precompiledPodSet.add(podName);
    }
  }

  const reactRevertedToSource =
    /\[ReactNativeCore\]\s+No prebuilt artifacts found,\s*reverting to building from source/i.test(
      cleanLog,
    ) || /\[ReactNativeCore\]\s+Building from source:\s*true\b/i.test(cleanLog);

  const precompiledExpoPods = [...precompiledPodSet].sort();
  const mismatch =
    precompiledExpoPods.length > 0 && (!hasPrebuiltReactCore || reactRevertedToSource);

  if (mismatch) {
    const samplePods = precompiledExpoPods.slice(0, 6).join(", ");
    return {
      ok: false,
      reason: "prebuilt-react-mismatch",
      hasPrebuiltReactCore,
      hasPrebuiltReactDir,
      hasPrebuiltReactInLock,
      reactRevertedToSource,
      precompiledExpoPods,
      message:
        `Inconsistent precompiled pod graph: Expo precompiled XCFrameworks (${samplePods}` +
        `${precompiledExpoPods.length > 6 ? `, +${precompiledExpoPods.length - 6} more` : ""}) ` +
        `require @rpath/React.framework/React, but React-Core-prebuilt is missing or reverted to source ` +
        `(hasPrebuiltReactDir=${hasPrebuiltReactDir}, reactRevertedToSource=${reactRevertedToSource}). ` +
        `Refusing to archive an IPA that would crash on launch with DYLD Library missing.`,
    };
  }

  return {
    ok: true,
    hasPrebuiltReactCore,
    hasPrebuiltReactDir,
    hasPrebuiltReactInLock,
    reactRevertedToSource,
    precompiledExpoPods,
  };
}

/**
 * Parses `otool -l <mach-o>` output and returns required dylib dependencies
 * (`LC_LOAD_DYLIB` and `LC_REEXPORT_DYLIB`, excluding `LC_ID_DYLIB` and
 * `LC_LOAD_WEAK_DYLIB`) along with declared `LC_RPATH` search paths.
 */
export function parseOtoolLoadCommands(stdout) {
  const requiredDylibs = [];
  const rpaths = [];
  const seenDylibs = new Set();
  const seenRpaths = new Set();
  let currentCmd = null;

  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    if (/^Load command \d+/.test(line) || line.startsWith("Mach header")) {
      currentCmd = null;
      continue;
    }

    const cmdMatch = line.match(/^\s*cmd\s+(\S+)\s*$/);
    if (cmdMatch) {
      currentCmd = cmdMatch[1];
      continue;
    }

    if (currentCmd === "LC_LOAD_DYLIB" || currentCmd === "LC_REEXPORT_DYLIB") {
      const nameMatch = line.match(/^\s*name\s+(.+?)\s+\(offset\s+\d+\)\s*$/);
      if (nameMatch) {
        const dylib = nameMatch[1].trim();
        if (!seenDylibs.has(dylib)) {
          seenDylibs.add(dylib);
          requiredDylibs.push(dylib);
        }
      }
    } else if (currentCmd === "LC_RPATH") {
      const pathMatch = line.match(/^\s*path\s+(.+?)\s+\(offset\s+\d+\)\s*$/);
      if (pathMatch) {
        const rpath = pathMatch[1].trim();
        if (!seenRpaths.has(rpath)) {
          seenRpaths.add(rpath);
          rpaths.push(rpath);
        }
      }
    }
  }

  return { requiredDylibs, rpaths };
}

function readBundleExecutableFromInfoPlist(bundleDir) {
  const plistPath = path.join(bundleDir, "Info.plist");
  if (!fs.existsSync(plistPath)) return null;

  const raw = fs.readFileSync(plistPath);
  const text = raw.toString("utf8");
  if (text.includes("<plist")) {
    const match = text.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/);
    if (match?.[1]?.trim()) return match[1].trim();
  }

  if (fs.existsSync("/usr/libexec/PlistBuddy")) {
    try {
      const value = execFileSync(
        "/usr/libexec/PlistBuddy",
        ["-c", "Print :CFBundleExecutable", plistPath],
        { encoding: "utf8" },
      ).trim();
      if (value) return value;
    } catch {
      // Fall back to bundle basename below.
    }
  }

  return null;
}

function defaultRunOtool(binaryPath) {
  return execFileSync("otool", ["-l", binaryPath], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function expandRpathEntry(entry, { appBundlePath, binaryPath }) {
  if (entry === "@executable_path") return appBundlePath;
  if (entry.startsWith("@executable_path/")) {
    return path.resolve(appBundlePath, entry.slice("@executable_path/".length));
  }
  if (entry === "@loader_path") return path.dirname(binaryPath);
  if (entry.startsWith("@loader_path/")) {
    return path.resolve(path.dirname(binaryPath), entry.slice("@loader_path/".length));
  }
  return null;
}

function collectAppBinaries(appBundlePath, readExecutable) {
  const binaries = [];
  const mainExecName =
    readExecutable(appBundlePath) || path.basename(appBundlePath).replace(/\.app$/, "");
  const mainBinary = path.join(appBundlePath, mainExecName);
  if (!fs.existsSync(mainBinary)) {
    throw new Error(`Main app executable not found at ${mainBinary}`);
  }
  binaries.push(mainBinary);

  const frameworksDir = path.join(appBundlePath, "Frameworks");
  if (fs.existsSync(frameworksDir)) {
    for (const entry of fs.readdirSync(frameworksDir, { withFileTypes: true })) {
      const fullPath = path.join(frameworksDir, entry.name);
      if (entry.isDirectory() && entry.name.endsWith(".framework")) {
        const fwExecName = readExecutable(fullPath) || entry.name.slice(0, -".framework".length);
        const fwBinary = path.join(fullPath, fwExecName);
        if (fs.existsSync(fwBinary)) {
          binaries.push(fwBinary);
        }
      } else if (entry.isFile() && entry.name.endsWith(".dylib")) {
        binaries.push(fullPath);
      }
    }
  }

  return binaries;
}

function resolveDependencyCandidates(dep, effectiveRpaths, { appBundlePath, binaryPath }) {
  if (dep.startsWith("@rpath/")) {
    if (SYSTEM_SWIFT_RPATH_RE.test(dep)) return null;
    const relTarget = dep.slice("@rpath/".length);
    const candidates = effectiveRpaths
      .map((entry) => expandRpathEntry(entry, { appBundlePath, binaryPath }))
      .filter(Boolean)
      .map((baseDir) => path.join(baseDir, relTarget));
    return [...new Set(candidates)];
  }
  if (dep.startsWith("@executable_path/")) {
    return [path.resolve(appBundlePath, dep.slice("@executable_path/".length))];
  }
  if (dep.startsWith("@loader_path/")) {
    return [path.resolve(path.dirname(binaryPath), dep.slice("@loader_path/".length))];
  }
  return null;
}

/**
 * Verifies every required `@rpath/`, `@executable_path/`, and `@loader_path/`
 * dynamic library referenced by the main app executable and all embedded
 * frameworks/dylibs actually exists inside the `.app` bundle.
 */
export function verifyAppBundleRpaths({
  appBundlePath,
  runOtool = defaultRunOtool,
  readExecutable = readBundleExecutableFromInfoPlist,
}) {
  const resolvedAppBundle = path.resolve(appBundlePath);
  if (!fs.existsSync(resolvedAppBundle)) {
    throw new Error(`App bundle does not exist: ${resolvedAppBundle}`);
  }

  const binaries = collectAppBinaries(resolvedAppBundle, readExecutable);
  const missing = [];
  let checkedDependencies = 0;

  // Main app executable's LC_RPATH entries are inherited by dyld for all nested frameworks.
  const mainParsed = parseOtoolLoadCommands(runOtool(binaries[0]));
  const inheritedRpaths = [...mainParsed.rpaths, "@executable_path/Frameworks"];

  for (let i = 0; i < binaries.length; i += 1) {
    const binaryPath = binaries[i];
    const relBinary = path.relative(resolvedAppBundle, binaryPath);
    const parsed = i === 0 ? mainParsed : parseOtoolLoadCommands(runOtool(binaryPath));
    const effectiveRpaths = [...new Set([...parsed.rpaths, ...inheritedRpaths])];

    for (const dep of parsed.requiredDylibs) {
      const candidates = resolveDependencyCandidates(dep, effectiveRpaths, {
        appBundlePath: resolvedAppBundle,
        binaryPath,
      });
      if (!candidates) continue;
      checkedDependencies += 1;
      if (!candidates.some((candidate) => fs.existsSync(candidate))) {
        missing.push({
          binary: relBinary,
          dependency: dep,
          searchedPaths: candidates.map((p) => path.relative(resolvedAppBundle, p)),
        });
      }
    }
  }

  return {
    ok: missing.length === 0,
    checkedBinaries: binaries.length,
    checkedDependencies,
    missing,
  };
}

function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command: command ?? "", iosDir: "", podLog: "", appBundle: "" };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--ios-dir") opts.iosDir = rest[++i] ?? "";
    else if (arg === "--pod-log") opts.podLog = rest[++i] ?? "";
    else if (arg === "--app-bundle") opts.appBundle = rest[++i] ?? "";
    else if (arg === "-h" || arg === "--help") opts.command = "--help";
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function printUsage() {
  console.log(`Usage: node scripts/fork/verify-ios-bundle.mjs <command> [options]

Commands:
  verify-pods   --ios-dir <path> [--pod-log <path>]   Verify React-Core-prebuilt vs Expo precompiled XCFrameworks consistency
  verify-rpath  --app-bundle <Payload/App.app>        Verify all required @rpath/@executable_path/@loader_path dylibs exist in the app bundle`);
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.command || opts.command === "--help") {
    printUsage();
    return;
  }

  if (opts.command === "verify-pods") {
    if (!opts.iosDir) throw new Error("--ios-dir is required");
    const podLogText =
      opts.podLog && fs.existsSync(opts.podLog) ? fs.readFileSync(opts.podLog, "utf8") : "";
    const result = verifyPodsConsistency({ iosDir: opts.iosDir, podLogText });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) {
      console.error(`Error: ${result.message}`);
      process.exit(1);
    }
    return;
  }

  if (opts.command === "verify-rpath") {
    if (!opts.appBundle) throw new Error("--app-bundle is required");
    const result = verifyAppBundleRpaths({ appBundlePath: opts.appBundle });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) {
      for (const item of result.missing) {
        console.error(
          `Error: Missing required dynamic library ${item.dependency} referenced by ${item.binary} (searched: ${item.searchedPaths.join(", ")})`,
        );
      }
      process.exit(1);
    }
    return;
  }

  throw new Error(`Unknown command: ${opts.command}`);
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isExecutedDirectly()) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
