"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const projectRoot = path.resolve(__dirname, "..");
const { APP_URL } = require("../desktop/main.cjs");
const target = process.argv[2];
const artifactNames = {
  mac: "Xianran-Nav.dmg",
  win: "Xianran-Nav-Setup.exe",
};

if (!artifactNames[target]) {
  console.error("用法：node scripts/build-desktop.cjs <mac|win>");
  process.exit(2);
}

function commandPath(name) {
  const result = spawnSync("bash", ["-lc", `command -v ${name}`], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

function withLipo(env) {
  if (process.platform === "darwin" || commandPath("lipo")) return env;
  const llvm = ["llvm-lipo", "llvm-lipo-18", "llvm-lipo-17", "llvm-lipo-16", "llvm-lipo-15", "llvm-lipo-14"]
    .map(commandPath)
    .find(Boolean);
  if (!llvm) throw new Error("构建 Universal Mac 应用需要 lipo 或 llvm-lipo");
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "xianran-lipo-"));
  fs.writeFileSync(path.join(bin, "lipo"), `#!/bin/sh\nexec ${JSON.stringify(llvm)} "$@"\n`, { mode: 0o755 });
  return { ...env, PATH: `${bin}${path.delimiter}${env.PATH || ""}` };
}

function run(command, args, env) {
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} 退出码：${result.status || 1}`);
}

function findMacApp(dir) {
  const found = [];
  function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name.endsWith(".app")) {
        found.push(full);
        continue;
      }
      walk(full);
    }
  }
  walk(dir);
  if (found.length !== 1) {
    throw new Error(`期望找到 1 个 .app，实际 ${found.length} 个：${found.join(", ") || dir}`);
  }
  return found[0];
}

function buildMac(env, tempRoot) {
  if (process.platform === "darwin") {
    const output = path.join(tempRoot, "output");
    run(process.execPath, [
      require.resolve("electron-builder/out/cli/cli.js"),
      "--config", "electron-builder.yml",
      "--mac", "dmg", "--universal",
      "--publish", "never",
      `--config.extraMetadata.navAppUrl=${APP_URL}`,
      `--config.directories.output=${output}`,
    ], env);
    return path.join(output, artifactNames.mac);
  }

  const apps = {};
  for (const arch of ["x64", "arm64"]) {
    const output = path.join(tempRoot, arch);
    run(process.execPath, [
      require.resolve("electron-builder/out/cli/cli.js"),
      "--config", "electron-builder.yml",
      "--mac", "dir", `--${arch}`,
      "--publish", "never",
      `--config.extraMetadata.navAppUrl=${APP_URL}`,
      `--config.directories.output=${output}`,
    ], env);
    apps[arch] = findMacApp(output);
  }

  const universalApp = path.join(tempRoot, "universal", path.basename(apps.x64));
  run(process.execPath, [
    path.join(projectRoot, "scripts", "make-universal-app.cjs"),
    apps.x64,
    apps.arm64,
    universalApp,
  ], env);

  const version = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8")).version;
  const dmg = path.join(tempRoot, artifactNames.mac);
  run(path.join(projectRoot, "scripts", "make-mac-dmg.sh"), [
    universalApp,
    dmg,
    `闲然导航 ${version}`,
  ], env);
  return dmg;
}

function buildWindows(env, tempRoot) {
  const output = path.join(tempRoot, "output");
  run(process.execPath, [
    require.resolve("electron-builder/out/cli/cli.js"),
    "--config", "electron-builder.yml",
    "--win", "nsis", "--x64",
    "--publish", "never",
    `--config.extraMetadata.navAppUrl=${APP_URL}`,
    `--config.directories.output=${output}`,
  ], env);
  return path.join(output, artifactNames.win);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `xianran-nav-${target}-`));
const destinationDir = path.join(projectRoot, "dist", "desktop");

try {
  const env = target === "mac"
    ? withLipo({ ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" })
    : process.env;
  const builtArtifact = target === "mac" ? buildMac(env, tempRoot) : buildWindows(env, tempRoot);
  if (!fs.existsSync(builtArtifact)) throw new Error(`构建成功但未找到安装包：${builtArtifact}`);
  fs.mkdirSync(destinationDir, { recursive: true });
  const finalArtifact = path.join(destinationDir, artifactNames[target]);
  fs.copyFileSync(builtArtifact, finalArtifact);
  console.log(`安装包已生成：${finalArtifact}`);
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
