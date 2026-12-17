import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  parseOtoolLoadCommands,
  verifyAppBundleRpaths,
  verifyPodsConsistency,
} from "./verify-ios-bundle.mjs";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "paseo-verify-ios-"));
}

function writeFile(filePath, content = "") {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function writeInfoPlist(bundleDir, executableName) {
  writeFile(
    path.join(bundleDir, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>${executableName}</string>
</dict>
</plist>
`,
  );
}

describe("verify-ios-bundle.mjs", () => {
  describe("verifyPodsConsistency", () => {
    it("fails when precompiled Expo XCFrameworks are installed but ReactNativeCore reverted to source", () => {
      const tmp = makeTempDir();
      try {
        fs.mkdirSync(
          path.join(tmp, "Pods", "ExpoModulesWorklets", "ExpoModulesWorklets.xcframework"),
          { recursive: true },
        );
        fs.mkdirSync(path.join(tmp, "Pods", "ExpoModulesCore", "ExpoModulesCore.xcframework"), {
          recursive: true,
        });
        writeFile(
          path.join(tmp, "Podfile.lock"),
          "PODS:\n  - ExpoModulesCore (57.0.23)\n  - ExpoModulesWorklets (57.0.23)\n",
        );

        const result = verifyPodsConsistency({
          iosDir: tmp,
          podLogText:
            "\x1B[32m[ReactNativeCore] \x1B[0mNo prebuilt artifacts found, reverting to building from source.\n" +
            "\x1B[32m[ReactNativeCore] \x1B[0mBuilding from source: true\n" +
            "\x1B[34m[Expo-precompiled] \x1B[0m  📦 \x1B[32mExpoModulesWorklets\x1B[0m (57.0.23)\n",
        });

        assert.equal(result.ok, false);
        assert.equal(result.reason, "prebuilt-react-mismatch");
        assert.equal(result.hasPrebuiltReactCore, false);
        assert.equal(result.reactRevertedToSource, true);
        assert.deepEqual(result.precompiledExpoPods, ["ExpoModulesCore", "ExpoModulesWorklets"]);
        assert.match(result.message, /ExpoModulesWorklets/);
        assert.match(result.message, /@rpath\/React\.framework\/React/);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    it("passes when both React-Core-prebuilt and precompiled Expo XCFrameworks are present", () => {
      const tmp = makeTempDir();
      try {
        fs.mkdirSync(path.join(tmp, "Pods", "React-Core-prebuilt", "React.xcframework"), {
          recursive: true,
        });
        fs.mkdirSync(
          path.join(tmp, "Pods", "ExpoModulesWorklets", "ExpoModulesWorklets.xcframework"),
          { recursive: true },
        );
        writeFile(
          path.join(tmp, "Podfile.lock"),
          "PODS:\n  - React-Core-prebuilt (0.86.3)\n  - ExpoModulesWorklets (57.0.23)\n",
        );

        const result = verifyPodsConsistency({
          iosDir: tmp,
          podLogText:
            "[ReactNativeCore] Building from source: false\n" +
            "[Expo-precompiled]   📦 ExpoModulesWorklets (57.0.23)\n",
        });

        assert.equal(result.ok, true);
        assert.equal(result.hasPrebuiltReactCore, true);
        assert.equal(result.reactRevertedToSource, false);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    it("passes when both React and Expo are built from source (no precompiled Expo XCFrameworks)", () => {
      const tmp = makeTempDir();
      try {
        // ExpoModulesJSI ships its own SPM XCFramework and does not link React.framework.
        fs.mkdirSync(path.join(tmp, "Pods", "ExpoModulesJSI", "ExpoModulesJSI.xcframework"), {
          recursive: true,
        });
        writeFile(path.join(tmp, "Podfile.lock"), "PODS:\n  - ExpoModulesCore (57.0.23)\n");

        const result = verifyPodsConsistency({
          iosDir: tmp,
          podLogText: "[ReactNativeCore] Building from source: true\n",
        });

        assert.equal(result.ok, true);
        assert.deepEqual(result.precompiledExpoPods, []);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });
  });

  describe("parseOtoolLoadCommands", () => {
    it("extracts required LC_LOAD_DYLIB, LC_REEXPORT_DYLIB, and LC_RPATH while ignoring ID and weak loads", () => {
      const sample = `
Load command 3
          cmd LC_ID_DYLIB
      cmdsize 72
         name @rpath/ExpoModulesWorklets.framework/ExpoModulesWorklets (offset 24)
Load command 12
          cmd LC_LOAD_DYLIB
      cmdsize 64
         name @rpath/React.framework/React (offset 24)
Load command 13
          cmd LC_REEXPORT_DYLIB
      cmdsize 64
         name @rpath/ExpoModulesCore.framework/ExpoModulesCore (offset 24)
Load command 14
          cmd LC_LOAD_WEAK_DYLIB
      cmdsize 64
         name @rpath/OptionalKit.framework/OptionalKit (offset 24)
Load command 15
          cmd LC_RPATH
      cmdsize 40
         path @executable_path/Frameworks (offset 12)
`;
      const parsed = parseOtoolLoadCommands(sample);
      assert.deepEqual(parsed.requiredDylibs, [
        "@rpath/React.framework/React",
        "@rpath/ExpoModulesCore.framework/ExpoModulesCore",
      ]);
      assert.deepEqual(parsed.rpaths, ["@executable_path/Frameworks"]);
    });
  });

  describe("verifyAppBundleRpaths", () => {
    it("catches missing @rpath/React.framework/React referenced by ExpoModulesWorklets", () => {
      const tmp = makeTempDir();
      try {
        const appDir = path.join(tmp, "PaseoFork.app");
        writeInfoPlist(appDir, "PaseoFork");
        writeFile(path.join(appDir, "PaseoFork"), "bin");

        const workletsDir = path.join(appDir, "Frameworks", "ExpoModulesWorklets.framework");
        writeInfoPlist(workletsDir, "ExpoModulesWorklets");
        writeFile(path.join(workletsDir, "ExpoModulesWorklets"), "bin");

        const otoolOutputs = new Map([
          [
            path.join(appDir, "PaseoFork"),
            `Load command 1\n  cmd LC_RPATH\n  path @executable_path/Frameworks (offset 12)\nLoad command 2\n  cmd LC_LOAD_DYLIB\n  name @rpath/ExpoModulesWorklets.framework/ExpoModulesWorklets (offset 24)\n`,
          ],
          [
            path.join(workletsDir, "ExpoModulesWorklets"),
            `Load command 1\n  cmd LC_ID_DYLIB\n  name @rpath/ExpoModulesWorklets.framework/ExpoModulesWorklets (offset 24)\nLoad command 2\n  cmd LC_LOAD_DYLIB\n  name @rpath/React.framework/React (offset 24)\nLoad command 3\n  cmd LC_LOAD_DYLIB\n  name @rpath/libswiftCore.dylib (offset 24)\n`,
          ],
        ]);

        const result = verifyAppBundleRpaths({
          appBundlePath: appDir,
          runOtool: (bin) => otoolOutputs.get(bin) ?? "",
        });

        assert.equal(result.ok, false);
        assert.equal(result.checkedBinaries, 2);
        assert.equal(result.missing.length, 1);
        assert.equal(
          result.missing[0].binary,
          "Frameworks/ExpoModulesWorklets.framework/ExpoModulesWorklets",
        );
        assert.equal(result.missing[0].dependency, "@rpath/React.framework/React");
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    it("passes when every required @rpath framework is present inside Frameworks/", () => {
      const tmp = makeTempDir();
      try {
        const appDir = path.join(tmp, "PaseoFork.app");
        writeInfoPlist(appDir, "PaseoFork");
        writeFile(path.join(appDir, "PaseoFork"), "bin");

        const workletsDir = path.join(appDir, "Frameworks", "ExpoModulesWorklets.framework");
        writeInfoPlist(workletsDir, "ExpoModulesWorklets");
        writeFile(path.join(workletsDir, "ExpoModulesWorklets"), "bin");

        const reactDir = path.join(appDir, "Frameworks", "React.framework");
        writeInfoPlist(reactDir, "React");
        writeFile(path.join(reactDir, "React"), "bin");

        const otoolOutputs = new Map([
          [
            path.join(appDir, "PaseoFork"),
            `Load command 1\n  cmd LC_RPATH\n  path @executable_path/Frameworks (offset 12)\nLoad command 2\n  cmd LC_LOAD_DYLIB\n  name @rpath/ExpoModulesWorklets.framework/ExpoModulesWorklets (offset 24)\n`,
          ],
          [
            path.join(workletsDir, "ExpoModulesWorklets"),
            `Load command 1\n  cmd LC_LOAD_DYLIB\n  name @rpath/React.framework/React (offset 24)\n`,
          ],
          [
            path.join(reactDir, "React"),
            `Load command 1\n  cmd LC_LOAD_DYLIB\n  name /usr/lib/libSystem.B.dylib (offset 24)\n`,
          ],
        ]);

        const result = verifyAppBundleRpaths({
          appBundlePath: appDir,
          runOtool: (bin) => otoolOutputs.get(bin) ?? "",
        });

        assert.equal(result.ok, true);
        assert.equal(result.checkedBinaries, 3);
        assert.equal(result.checkedDependencies, 2);
        assert.deepEqual(result.missing, []);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });
  });
});
