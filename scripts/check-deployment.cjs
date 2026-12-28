// Compare exactly the public/server source trees copied by deploy/Dockerfile.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const files = [];
function add(local, remote) { files.push({ local, remote }); }
function walk(local, remote) {
  for (const item of fs.readdirSync(path.join(root, local), { withFileTypes: true })) {
    if (item.isDirectory()) walk(local + '/' + item.name, remote + '/' + item.name);
    else if (item.isFile()) add(local + '/' + item.name, remote + '/' + item.name);
  }
}
for (const file of ['index.html', 'pet.html', 'styles.css', 'manifest.json', 'sw.js']) add(file, '/usr/share/nginx/html/' + file);
for (const dir of ['js', 'styles', 'themes', 'assets']) walk(dir, '/usr/share/nginx/html/' + dir);
for (const file of ['index.js', 'database.js', 'data-routes.js', 'metadata.js', 'music-lx.js', 'music-gd.js', 'music-native.js', 'sso.js', 'package.json']) add('server/' + file, '/app/' + file);
for (const dir of ['ai', 'knowledge']) walk('server/' + dir, '/app/' + dir);
add('js/ai-image-api.js', '/js/ai-image-api.js');
add('deploy/nginx.conf.template', '/docker/nginx.conf.template');
add('deploy/docker-entrypoint.sh', '/docker/docker-entrypoint.sh');
const hash = content => crypto.createHash('sha256').update(content).digest('hex');
const program = `const fs=require('fs'),c=require('crypto');const files=JSON.parse(fs.readFileSync(0,'utf8'));process.stdout.write(JSON.stringify(files.map(p=>{try{return c.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}catch{return null}})));`;
try {
  const remote = JSON.parse(execFileSync('docker', ['exec', '-i', process.argv[2] || 'xianran-nav', 'node', '-e', program], {
    input: JSON.stringify(files.map(file => file.remote)), encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
  }));
  const mismatches = files.filter((file, index) => hash(fs.readFileSync(path.join(root, file.local))) !== remote[index]);
  for (const file of mismatches) console.log('DIFF ' + file.local);
  console.log(`Checked ${files.length} deployed files; ${mismatches.length} differences.`);
  process.exitCode = mismatches.length ? 1 : 0;
} catch (error) {
  console.error('Deployment check failed: ' + error.message);
  process.exitCode = 2;
}
