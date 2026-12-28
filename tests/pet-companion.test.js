const test = require('node:test');
const assert = require('node:assert/strict');
const { bounds, position, anchor, reduce } = require('../js/pet-companion.js');
test('opening a tool closes interaction without losing a collapsed or resting preference', () => {
  let state = { open: false, collapsed: false, blocked: false, resting: false };
  state = reduce(state, { type: 'rest' });
  state = reduce(state, { type: 'toggle' });
  assert.equal(state.open, true);
  state = reduce(state, { type: 'block', value: true });
  assert.equal(state.open, false);
  assert.equal(reduce(state, { type: 'toggle' }).open, false);
  state = reduce(state, { type: 'collapse' });
  state = reduce(state, { type: 'block', value: false });
  assert.equal(state.collapsed, true);
  assert.equal(state.resting, true);
  state = reduce(state, { type: 'restore' });
  assert.equal(state.open, false);
  assert.equal(state.collapsed, false);
});
test('saved positions round-trip and clamp on smaller screens and extreme drags', () => {
  for (const [w,h,dw,dh] of [[1440,900,210,68],[390,844,196,64],[320,480,236,76],[800,240,210,68]]) {
    const b = bounds(w,h,dw,dh);
    for (const saved of [{xRatio:0,yRatio:0},{xRatio:1,yRatio:1},{xRatio:.25,yRatio:.75},{xRatio:5,yRatio:-2}]) {
      const p = position(saved,b);
      assert.ok(p.x >= 8 && p.x + dw <= w - 8);
      assert.ok(p.bottom >= 8 && p.bottom + dh <= h - 8);
      const round = position(anchor(p.x,p.bottom,b),b);
      assert.ok(Math.abs(round.x-p.x)<.001 && Math.abs(round.bottom-p.bottom)<.001);
    }
    assert.deepEqual(anchor(-999,99999,b),{xRatio:0,yRatio:1});
  }
});
test('floor pet placement keeps wide and narrow spots, edge drops and speech cooldown', () => {
  const { release, pose, viewOf, figure, spotFor, anchorToSpot, idlePlan, speechOk, hopTarget, userScale, isHome, homeSpot } = require('../js/pet-companion.js');
  const wide = viewOf(1440, 900);
  const narrow = viewOf(390, 800);
  const fig = figure(1);
  assert.equal(wide.floor, 48);
  assert.equal(narrow.floor, 76);
  assert.equal(viewOf(390, 800, { keyboard: true }).floor, 8);
  assert.equal(userScale({ scale: 2 }), 1.5);
  assert.equal(userScale({ homeScale: 'sm' }), 0.75);
  assert.equal(anchorToSpot({ xRatio: 0.88, yRatio: 0.08 }).place, 'floor');
  assert.equal(anchorToSpot({ xRatio: 0.06, yRatio: 0.88 }).place, 'side');
  const saved = { placement: { wide: { place: 'side', edge: 'left', at: 0.4 } }, anchor: { xRatio: 0.2, yRatio: 0.1 } };
  assert.equal(spotFor(saved, 'wide').edge, 'left');
  assert.equal(spotFor(saved, 'narrow').place, 'floor');
  assert.ok(isHome(homeSpot()));
  const edge = release(10, 200, wide, fig, false);
  assert.equal(edge.place, 'side');
  assert.equal(edge.edge, 'left');
  const air = release(700, 200, wide, fig, true);
  assert.equal(air.place, 'free');
  assert.equal(air.fall, false);
  const stood = pose({ place: 'floor', edge: 'right', at: 0.88 }, wide, fig);
  assert.equal(stood.bottom, wide.floor);
  assert.ok(stood.left > wide.w / 2);
  const hidden = pose({ place: 'side', edge: 'right', at: 0.5 }, wide, fig);
  assert.ok(hidden.left >= 8 && hidden.left + fig.w <= wide.w - 8);
  assert.ok(pose(air, wide, fig).bottom > wide.floor);
  assert.equal(idlePlan({ spot: homeSpot(), idle: 14, narrow: false }), 'none');
  assert.equal(idlePlan({ spot: homeSpot(), idle: 15, narrow: false }), 'tuck');
  assert.equal(idlePlan({ spot: homeSpot(), idle: 1, narrow: true }), 'none');
  assert.equal(idlePlan({ spot: homeSpot(), idle: 3, narrow: true }), 'tuck');
  assert.equal(idlePlan({ spot: { place: 'floor', edge: 'left', at: 0.2 }, idle: 35, narrow: false }), 'doze');
  assert.equal(idlePlan({ spot: homeSpot(), idle: 40, narrow: false, busy: true }), 'none');
  assert.equal(hopTarget(0.88, 'right').at < 0.88, true);
  const memory = {};
  assert.equal(speechOk({ enabled: true, text: '你好', now: 1000, memory }), true);
  memory['你好'] = 1000;
  assert.equal(speechOk({ enabled: true, text: '你好', now: 1000 + 179000, memory }), false);
  assert.equal(speechOk({ enabled: false, text: '断了', now: 1000, memory, force: true }), true);
  assert.equal(speechOk({ enabled: false, text: '你好', now: 999999, memory }), false);
});
test('remote companion updates refresh local cache without triggering another save or accepting stale settings', () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const source = fs.readFileSync('js/sakura-remote.js', 'utf8');
  const method = source.slice(source.indexOf('    acceptPetConfig(config) {'), source.indexOf('    _getBrowserLocalItem:'));
  const mem = new Map([['sakura_pet_v3', JSON.stringify({schemaVersion:3,homeScale:'md',updatedAt:100})]]);
  const api = vm.runInNewContext('({' + method + '})', { mem, storageMode:'remote' });
  assert.equal(api.acceptPetConfig({schemaVersion:3,homeScale:'lg',updatedAt:200}),true);
  assert.equal(JSON.parse(mem.get('sakura_pet_v3')).homeScale,'lg');
  assert.equal(api.acceptPetConfig({schemaVersion:3,homeScale:'sm',updatedAt:50}),false);
  assert.equal(JSON.parse(mem.get('sakura_pet_v3')).homeScale,'lg');
  assert.equal(api.acceptPetConfig({schemaVersion:2,updatedAt:300}),false);
});
