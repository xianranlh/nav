"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const MACHO_MAGICS = new Set([0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe]);

function sha256(file) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

function isArchSnapshot(name) {
  return /^v8_context_snapshot\.(x86_64|arm64)\.bin$/.test(name);
}

function isMachO(file) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(4);
    if (fs.readSync(fd, buf, 0, 4, 0) < 4) return false;
    return MACHO_MAGICS.has(buf.readUInt32BE(0));
  } finally {
    fs.closeSync(fd);
  }
}

function lipo(x64File, arm64File, outputFile) {
  const temp = path.join(os.tmpdir(), `lipo-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  const result = spawnSync("lipo", [x64File, arm64File, "-create", "-output", temp], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`lipo 无法合并：${outputFile}`);
  }
  fs.renameSync(temp, outputFile);
  fs.chmodSync(outputFile, fs.statSync(x64File).mode);
}

function merge(relative, x64Root, arm64Root, outRoot) {
  const x64Path = path.join(x64Root, relative);
  const arm64Path = path.join(arm64Root, relative);
  const outPath = path.join(outRoot, relative);
  const x64Stat = fs.lstatSync(x64Path);
  const arm64Stat = fs.lstatSync(arm64Path);

  if (x64Stat.isSymbolicLink() || arm64Stat.isSymbolicLink()) {
    const x64Target = x64Stat.isSymbolicLink() ? fs.readlinkSync(x64Path) : null;
    const arm64Target = arm64Stat.isSymbolicLink() ? fs.readlinkSync(arm64Path) : null;
    if (x64Target !== arm64Target) {
      throw new Error(`符号链接不一致：${relative || "."}\n  x64: ${x64Target}\n  arm64: ${arm64Target}`);
    }
    return;
  }

  if (x64Stat.isDirectory()) {
    if (!arm64Stat.isDirectory()) throw new Error(`目录类型不一致：${relative}`);
    const x64Names = new Set(fs.readdirSync(x64Path));
    const arm64Names = new Set(fs.readdirSync(arm64Path));
    for (const name of new Set([...x64Names, ...arm64Names])) {
      const child = path.join(relative, name);
      if (x64Names.has(name) && arm64Names.has(name)) {
        merge(child, x64Root, arm64Root, outRoot);
        continue;
      }
      if (!isArchSnapshot(name)) {
        throw new Error(`只存在于 ${x64Names.has(name) ? "x64" : "arm64"}：${child}`);
      }
      if (arm64Names.has(name)) {
        fs.cpSync(path.join(arm64Path, name), path.join(outPath, name), {
          recursive: true,
          verbatimSymlinks: true,
        });
      }
    }
    return;
  }

  if (!x64Stat.isFile() || !arm64Stat.isFile()) {
    throw new Error(`无法合并的文件类型：${relative}`);
  }
  if (sha256(x64Path) === sha256(arm64Path)) return;
  if (!isMachO(x64Path) || !isMachO(arm64Path)) {
    throw new Error(`非 Mach-O 文件内容不一致：${relative}`);
  }
  lipo(x64Path, arm64Path, outPath);
}

function makeUniversalApp(x64App, arm64App, outApp) {
  if (fs.existsSync(outApp)) fs.rmSync(outApp, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(outApp), { recursive: true });
  fs.cpSync(x64App, outApp, { recursive: true, verbatimSymlinks: true });
  merge("", x64App, arm64App, outApp);
}

if (require.main === module) {
  const [x64App, arm64App, outApp] = process.argv.slice(2);
  if (!x64App || !arm64App || !outApp) {
    console.error("用法：node scripts/make-universal-app.cjs <x64.app> <arm64.app> <universal.app>");
    process.exit(2);
  }
  makeUniversalApp(path.resolve(x64App), path.resolve(arm64App), path.resolve(outApp));
  console.log(`Universal 应用已生成：${path.resolve(outApp)}`);
}

module.exports = { isMachO, makeUniversalApp };
