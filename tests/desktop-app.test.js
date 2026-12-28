const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.NAV_APP_URL = "https://nav.example.com/";
const { APP_URL, isSafeExternalUrl, isTrustedAppUrl, macMenuTemplate } = require("../desktop/main.cjs");
const { makeUniversalApp } = require("../scripts/make-universal-app.cjs");

test("desktop shell only treats the configured HTTPS origin as trusted", () => {
  assert.equal(APP_URL, "https://nav.example.com/");
  assert.equal(isTrustedAppUrl("https://nav.example.com/"), true);
  assert.equal(isTrustedAppUrl("https://nav.example.com/settings?from=desktop"), true);
  assert.equal(isTrustedAppUrl("http://nav.example.com/"), false);
  assert.equal(isTrustedAppUrl("https://nav.example.com.evil.example/"), false);
  assert.equal(isTrustedAppUrl("javascript:alert(1)"), false);
});

test("desktop shell only opens safe web links in the system browser", () => {
  assert.equal(isSafeExternalUrl("https://github.com/xianranlh/nav"), true);
  assert.equal(isSafeExternalUrl("http://192.168.1.10/"), true);
  assert.equal(isSafeExternalUrl("https://nav.example.com/"), false);
  assert.equal(isSafeExternalUrl("file:///etc/passwd"), false);
  assert.equal(isSafeExternalUrl("mailto:test@example.com"), false);
});

test("mac app menu keeps editing, reload, and window commands", () => {
  const menu = macMenuTemplate();
  assert.deepEqual(menu.map((item) => item.label), ["闲然导航", "编辑", "显示", "窗口"]);
  const roles = menu.flatMap((item) => item.submenu.map((entry) => entry.role).filter(Boolean));
  for (const role of ["about", "hide", "quit", "undo", "redo", "cut", "copy", "paste", "selectAll", "reload", "forceReload", "togglefullscreen", "minimize", "close"]) {
    assert.ok(roles.includes(role), role);
  }
});

test("universal merge keeps both architecture snapshots", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "xianran-universal-"));
  try {
    const x64 = path.join(root, "x64.app");
    const arm64 = path.join(root, "arm64.app");
    const out = path.join(root, "闲然导航.app");
    for (const [app, snapshot] of [
      [x64, "v8_context_snapshot.x86_64.bin"],
      [arm64, "v8_context_snapshot.arm64.bin"],
    ]) {
      const resources = path.join(app, "Contents", "Resources");
      fs.mkdirSync(resources, { recursive: true });
      fs.writeFileSync(path.join(resources, snapshot), snapshot);
      fs.writeFileSync(path.join(app, "Contents", "Info.plist"), "same");
      fs.symlinkSync("Resources/Info.plist", path.join(app, "Contents", "Link"));
    }
    makeUniversalApp(x64, arm64, out);
    assert.equal(fs.readFileSync(path.join(out, "Contents", "Resources", "v8_context_snapshot.x86_64.bin"), "utf8"), "v8_context_snapshot.x86_64.bin");
    assert.equal(fs.readFileSync(path.join(out, "Contents", "Resources", "v8_context_snapshot.arm64.bin"), "utf8"), "v8_context_snapshot.arm64.bin");
    assert.equal(fs.readlinkSync(path.join(out, "Contents", "Link")), "Resources/Info.plist");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("desktop packaging produces stable EXE and DMG asset names", () => {
  const config = fs.readFileSync("electron-builder.yml", "utf8");
  const workflow = fs.readFileSync(".github/workflows/desktop-release.yml", "utf8");
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));

  assert.equal(pkg.main, "desktop/main.cjs");
  assert.match(config, /target: nsis/);
  assert.match(config, /artifactName: Xianran-Nav-Setup\.exe/);
  assert.match(config, /target: dmg/);
  assert.match(config, /artifactName: Xianran-Nav\.dmg/);
  assert.match(workflow, /windows-latest/);
  assert.match(workflow, /macos-latest/);
  assert.match(workflow, /release_tag/);
  assert.match(workflow, /gh release upload/);
  assert.ok(fs.existsSync("scripts/build-desktop.cjs"));
  const build = fs.readFileSync("scripts/build-desktop.cjs", "utf8");
  assert.match(build, /Xianran-Nav\.dmg/);
  assert.match(build, /platform === "darwin"/);
  assert.match(build, /make-universal-app\.cjs/);
  assert.ok(fs.existsSync("scripts/make-mac-dmg.sh"));
  assert.ok(fs.existsSync("scripts/make-universal-app.cjs"));
});

test("website install entry links to the native desktop releases", () => {
  const index = fs.readFileSync("index.html", "utf8");
  const install = fs.readFileSync("js/install.js", "utf8");

  assert.match(index, /Xianran-Nav-Setup\.exe/);
  assert.match(index, /Xianran-Nav\.dmg/);
  assert.match(index, /id="btn-install-pwa"/);
  assert.match(install, /beforeinstallprompt/);
  assert.match(install, /function isElectronApp/);
});
