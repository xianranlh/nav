const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawn } = require("node:child_process");
const { createRequire } = require("node:module");

const ROOT = path.resolve(__dirname, "..");

const REMOVED_PET_FILES = [
  "pet.html",
  "js/pet-config.js",
  "js/pet-events.js",
  "js/pet-sprites.js",
  "js/pet-engine.js",
  "js/pet-companion.js",
  "js/pet-widget.js",
  "js/pet.js",
  "styles/pet.css",
  "styles/pet-studio.css",
  "styles/pet-widget.css",
  "assets/pet/pom-pom-portrait.png",
  "assets/pet/pom-pom-v2.png",
  "assets/pet/xiaoying-portrait.png",
  "assets/pet/xiaoying-sheet.png",
  "tests/pet.test.js",
  "tests/pet-companion.test.js",
  "tests/pet-runtime.test.js",
  "docs/pom-pom-refactor.md",
  "docs/superpowers/plans/2026-09-05-pet-knowledge-redesign.md",
];

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.ok) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error("server healthz timed out");
}

test("all 20 pet-only files and assets/pet directory have been removed", () => {
  for (const rel of REMOVED_PET_FILES) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `${rel} should not exist`);
  }
  assert.equal(fs.existsSync(path.join(ROOT, "assets/pet")), false, "assets/pet directory should be removed");
});

test("deployment, manifest, server, and frontend modules contain no pet feature references", () => {
  const dockerfile = fs.readFileSync(path.join(ROOT, "deploy/Dockerfile"), "utf8");
  const checkDeploy = fs.readFileSync(path.join(ROOT, "scripts/check-deployment.cjs"), "utf8");
  const manifestRaw = fs.readFileSync(path.join(ROOT, "scripts/source-manifest.json"), "utf8");
  const manifest = JSON.parse(manifestRaw);
  const serverSrc = fs.readFileSync(path.join(ROOT, "server/index.js"), "utf8");
  const remoteSrc = fs.readFileSync(path.join(ROOT, "js/sakura-remote.js"), "utf8");
  const appSrc = fs.readFileSync(path.join(ROOT, "js/app.js"), "utf8");
  const knowledgeUiSrc = fs.readFileSync(path.join(ROOT, "js/ui/knowledge.ui.js"), "utf8");
  const iconsSrc = fs.readFileSync(path.join(ROOT, "js/astral-icons.js"), "utf8");
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");

  assert.doesNotMatch(dockerfile, /\bpet\.html\b/);
  assert.doesNotMatch(checkDeploy, /\bpet\.html\b/);

  assert.ok(Array.isArray(manifest));
  for (const rel of REMOVED_PET_FILES) {
    assert.equal(manifest.includes(rel), false, `source-manifest.json should not include ${rel}`);
  }
  assert.equal(manifest.includes("tests/pet-removal.test.js"), true);
  assert.equal(manifest.includes("tests/workspace-layout.test.js"), true);
  assert.deepEqual(manifest, [...manifest].sort(), "source-manifest.json should stay sorted");

  assert.doesNotMatch(serverSrc, /\bpetMediaAuth\b|\buploadPet\b|\bdetectPetImage\b/);
  assert.doesNotMatch(serverSrc, /\/api\/media\/pet\b|\/api\/media\/file\/pet\b|\/pet\.html\b/);
  assert.doesNotMatch(serverSrc, /["']pet["']|petFiles/);

  assert.doesNotMatch(remoteSrc, /\bemitPetEvent\b|\bacceptPetConfig\b|SakuraPetEvents|sakura-pet-cmd|sakura_pet_v/);
  assert.doesNotMatch(appSrc, /SakuraPet/);
  assert.doesNotMatch(knowledgeUiSrc, /SakuraPetEvents|nav:knowledge:/);
  assert.doesNotMatch(iconsSrc, /\bpet\s*:/);
  assert.doesNotMatch(readme, /\/api\/media\/\{[^}]*pet|桌宠|宠物/);
});

test("js/sync.js omits pet from collect() and silently ignores legacy pet payloads on apply()", () => {
  const entries = new Map();
  const storage = {
    getItem: (key) => (entries.has(key) ? entries.get(key) : null),
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: (key) => entries.delete(key),
  };
  storage.setItem("sakura_nav_v1", JSON.stringify({ groups: [{ id: "g1", name: "常用", links: [] }] }));
  storage.setItem("sakura_nav_settings_v1", JSON.stringify({ theme: "dark", siteTitle: "我的导航" }));
  storage.setItem("sakura_pet_v3", JSON.stringify({ schemaVersion: 3, enabled: true, preset: "pom-pom" }));
  storage.setItem("sakura_pet_v2", JSON.stringify({ enabled: true, role: "xiaoying" }));

  const context = { window: {}, localStorage: storage, Blob };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "js/sync.js"), "utf8"), context);
  const { SyncUtils } = context.window;

  const localBundle = SyncUtils.collect(false);
  const cloudBundle = SyncUtils.collect(true);
  assert.equal("pet" in localBundle, false, "local collect() must not include pet");
  assert.equal("pet" in cloudBundle, false, "cloud collect() must not include pet");

  entries.clear();
  const legacyBackup = {
    schema: "sakura-nav@2",
    savedAt: 1700000000000,
    nav: { groups: [{ id: "restored-1", name: "工作台", links: [{ id: "l1", name: "Example", url: "https://example.com" }] }] },
    settings: { visualTheme: "paper", siteTitle: "恢复测试" },
    pet: { schemaVersion: 3, enabled: true, mode: "patrol", updatedAt: 1700000000000 },
  };
  assert.doesNotThrow(() => SyncUtils.apply(legacyBackup));
  assert.deepEqual(JSON.parse(storage.getItem("sakura_nav_v1")), legacyBackup.nav);
  assert.deepEqual(JSON.parse(storage.getItem("sakura_nav_settings_v1")), legacyBackup.settings);
  assert.equal(storage.getItem("sakura_pet_v3"), null, "apply() must not write sakura_pet_v3");
  assert.equal(storage.getItem("sakura_pet_v2"), null, "apply() must not write sakura_pet_v2");

  // Also check legacy v2 pet payload shape
  const legacyV2Backup = {
    schema: "sakura-nav@2",
    nav: { groups: [{ id: "restored-2", name: "收藏", links: [] }] },
    settings: { visualTheme: "sakura" },
    pet: { enabled: true, size: "md" },
  };
  assert.doesNotThrow(() => SyncUtils.apply(legacyV2Backup));
  assert.deepEqual(JSON.parse(storage.getItem("sakura_nav_v1")), legacyV2Backup.nav);
  assert.deepEqual(JSON.parse(storage.getItem("sakura_nav_settings_v1")), legacyV2Backup.settings);
  assert.equal(storage.getItem("sakura_pet_v3"), null);
  assert.equal(storage.getItem("sakura_pet_v2"), null);
});

test("server removes active pet routes while backup export excludes media/pet and import skips legacy media/pet entries", async (t) => {
  const serverRequire = createRequire(path.join(ROOT, "server", "package.json"));
  const AdmZip = serverRequire("adm-zip");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nav-pet-removal-"));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const apiKey = crypto.randomUUID();
  const adminPassword = crypto.randomUUID();
  const authHeaders = { Authorization: `Bearer ${apiKey}` };

  const child = spawn(process.execPath, [path.join(ROOT, "server/index.js")], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      BIND_HOST: "127.0.0.1",
      DATA_DIR: dataDir,
      SERVE_STATIC: "1",
      STATIC_ROOT: ROOT,
      INITIAL_ADMIN_USERNAME: "pettest",
      INITIAL_ADMIN_PASSWORD: adminPassword,
      SAKURA_API_KEY: apiKey,
      OBSIDIAN_ENABLED: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  t.after(async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill("SIGKILL"); } catch (_) {}
          resolve();
        }, 3000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await waitForHealth(baseUrl, child);

  // Removed static and media routes
  const petPageRes = await fetch(`${baseUrl}/pet.html`);
  assert.equal(petPageRes.status, 404);

  const postPetRes = await fetch(`${baseUrl}/api/media/pet`, { method: "POST", headers: authHeaders });
  assert.equal(postPetRes.status, 404);

  const getPetRes = await fetch(`${baseUrl}/api/media/file/pet/sample.png`, { headers: authHeaders });
  assert.equal(getPetRes.status, 404);

  const delPetRes = await fetch(`${baseUrl}/api/media/file/pet/sample.png`, { method: "DELETE", headers: authHeaders });
  assert.equal(delPetRes.status, 400);

  // Inventory and storage stats omit pet
  const invRes = await fetch(`${baseUrl}/api/inventory`, { headers: authHeaders });
  assert.equal(invRes.status, 200);
  const inv = await invRes.json();
  assert.equal("pet" in inv.media, false);

  const statsRes = await fetch(`${baseUrl}/api/storage-stats`, { headers: authHeaders });
  assert.equal(statsRes.status, 200);
  const stats = await statsRes.json();
  assert.equal("petFiles" in stats.disk, false);

  // Seed one active bg file and one stale disk media/pet file; export must exclude media/pet/*
  fs.mkdirSync(path.join(dataDir, "media", "bg"), { recursive: true });
  fs.mkdirSync(path.join(dataDir, "media", "pet"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "media", "bg", "keep.png"), Buffer.from("bg-bytes"));
  fs.writeFileSync(path.join(dataDir, "media", "pet", "stale.png"), Buffer.from("stale-pet-bytes"));

  const exportRes = await fetch(`${baseUrl}/api/export`, { headers: authHeaders });
  assert.equal(exportRes.status, 200);
  const exportBuf = Buffer.from(await exportRes.arrayBuffer());
  const exportedZip = new AdmZip(exportBuf);
  const exportedNames = exportedZip.getEntries().map((e) => e.entryName);
  assert.equal(exportedNames.includes("media/bg/keep.png"), true);
  assert.equal(exportedNames.some((name) => name.startsWith("media/pet/")), false);
  const exportedManifest = JSON.parse(exportedZip.readAsText("manifest.json"));
  assert.equal(exportedManifest.includes.some((item) => item.includes("media/pet")), false);

  // Build a legacy backup ZIP containing media/pet/* + media/bg/* and verify import succeeds cleanly
  const legacyZip = new AdmZip(exportBuf);
  legacyZip.addFile("media/bg/restored.png", Buffer.from("restored-bg"));
  legacyZip.addFile("media/pet/legacy-avatar.png", Buffer.from("legacy-pet-avatar"));
  const legacyZipBuf = legacyZip.toBuffer();

  // Remove stale disk pet file first so we can verify import does not recreate it
  fs.rmSync(path.join(dataDir, "media", "pet"), { recursive: true, force: true });

  const form = new FormData();
  form.append("file", new Blob([legacyZipBuf], { type: "application/zip" }), "legacy-backup.zip");
  const importRes = await fetch(`${baseUrl}/api/import`, {
    method: "POST",
    headers: authHeaders,
    body: form,
  });
  assert.equal(importRes.status, 200);
  const importJson = await importRes.json();
  assert.equal(importJson.ok, true);
  assert.equal("pet" in importJson.restored, false);
  assert.equal(importJson.restored.bg, 2);
  assert.equal(fs.existsSync(path.join(dataDir, "media", "bg", "restored.png")), true);
  assert.equal(fs.existsSync(path.join(dataDir, "media", "pet", "legacy-avatar.png")), false);
});
