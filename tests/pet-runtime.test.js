const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const Sprites = require('../js/pet-sprites.js');
const { PetStatusBus } = require('../js/pet-events.js');
const { Config, normalizeV3 } = require('../js/pet-config.js');

function fixture(options = {}) {
  let now = 1000, next = 1;
  const frames = new Map(), timers = new Map();
  class Element extends EventTarget {
    constructor() { super(); this.style = {}; this.dataset = {}; this.attributes = {}; this.children = []; this.clientWidth = 600; this.classList = { toggle() {} }; }
    appendChild(el) { this.children.push(el); el.parent = this; }
    setAttribute(k, v) { this.attributes[k] = v; }
    getBoundingClientRect() { return { left: 100, top: 100, width: 144, height: 156 }; }
    remove() { this.parent.children = this.parent.children.filter(el => el !== this); }
  }
  const document = Object.assign(new EventTarget(), { hidden: false, head: new Element(), createElement: () => new Element(), getElementById: () => null });
  const reduced = Object.assign(new EventTarget(), { matches: false });
  const timeout = (fn, ms) => { const id = next++; timers.set(id, { fn, due: now + ms }); return id; };
  const bus = new PetStatusBus({ now: () => now, setTimer: timeout, clearTimer: id => timers.delete(id) });
  const win = new EventTarget();
  const context = { window: win, document, AbortController, matchMedia: () => reduced, ResizeObserver: class { observe() {} disconnect() {} }, performance: { now: () => now },
    setTimeout: timeout, clearTimeout: id => timers.delete(id), requestAnimationFrame: fn => { const id = next++; frames.set(id, fn); return id; }, cancelAnimationFrame: id => frames.delete(id) };
  win.SakuraPetSprites = Sprites; win.SakuraPetEvents = { bus }; win.SakuraPetConfig = { Config };
  vm.runInNewContext(fs.readFileSync('js/pet-engine.js', 'utf8'), context);
  const container = new Element();
  const actor = new win.SakuraPet.PetActor({ container, statusDriven: true, ...options });
  function advance(ms) {
    for (let elapsed = 0; elapsed < ms; elapsed += 50) {
      now += 50;
      for (const [id, timer] of [...timers]) if (timer.due <= now) { timers.delete(id); timer.fn(); }
      const pending = [...frames]; frames.clear(); pending.forEach(([, fn]) => fn(now));
    }
  }
  return { actor, bus, reduced, document, container, frames, timers, advance };
}

test('ships the approved right-run repair with its original high resolution grid', () => {
  const image = fs.readFileSync('assets/pet/pom-pom-v2.png');
  assert.equal(crypto.createHash('sha256').update(image).digest('hex'), 'd2f305ec35be494ab2ca4a8c63b8cadd617b369287b80cbd3867f2974e245f22');
  assert.equal(image.readUInt32BE(16), 1536);
  assert.equal(image.readUInt32BE(20), 2288);
  assert.deepEqual([Sprites.direction(0,-100), Sprites.direction(100,0), Sprites.direction(0,100), Sprites.direction(-100,0)], [0,4,8,12]);
  assert.equal(Sprites.direction(1,1), null);
  assert.equal(new Set(Array.from({length:16}, (_, i) => JSON.stringify(Sprites.lookCell(i)))).size, 16);
});

test('work uses its own frames; a drag temporarily overrides work and respects direction', () => {
  const f = fixture(), a = f.actor;
  f.bus.handle('nav:ai:start'); f.advance(450);
  assert.equal(a.el.dataset.row, '7'); assert.notEqual(a.el.dataset.frame, '0');
  const frame = a.s.frame;
  f.bus.handle('nav:sync:start');
  assert.equal(a.s.frame, frame, 'lower priority events must not restart the current animation');
  a.setDragged(15); assert.equal(a.el.dataset.row, '1'); f.advance(300); assert.notEqual(a.el.dataset.frame, '0');
  a.setDragged(-15); assert.equal(a.el.dataset.row, '2');
  f.bus.handle('nav:ai:needs-input'); assert.equal(a.el.dataset.row, '2');
  a.endDrag(); assert.equal(a.el.dataset.row, '6');
  a.emote('jump'); assert.equal(a.el.dataset.row, '6', 'waiting for input takes priority over a click');
  a.setCustom('/api/media/file/pet/custom.png'); a.setCustom(null); assert.equal(a.el.dataset.row, '6');
  a.destroy();
});

test('gaze only takes over while idle, interpolates across wraparound and stops with reduced motion', () => {
  const f = fixture(), a = f.actor;
  a.lookAt(400,170); assert.equal(a.el.dataset.row, '9'); assert.equal(a.el.dataset.frame, '4');
  a.s.look = 15; a.s.lookTarget = 0; f.advance(100); assert.equal(a.s.look, 0);
  f.bus.handle('nav:ai:start'); a.lookAt(400,170); assert.equal(a.el.dataset.row, '7');
  f.advance(400); f.reduced.matches = true; f.reduced.dispatchEvent(new Event('change'));
  assert.equal(a.el.dataset.frame, '0'); assert.equal(f.frames.size, 0);
  f.reduced.matches = false; f.reduced.dispatchEvent(new Event('change')); assert.equal(f.frames.size, 1);
  f.document.hidden = true; f.document.dispatchEvent(new Event('visibilitychange')); assert.equal(f.frames.size, 0);
  a.destroy();
});

test('preview can replace greeting, one-shot jump holds landing, and cleanup stops all work', () => {
  const f = fixture({ statusDriven: false }), a = f.actor;
  a.emote('wave', 1); f.advance(200); a.emote('jump', 3.2); f.advance(1500);
  assert.equal(a.el.dataset.row, '4'); assert.equal(a.el.dataset.frame, '4');
  assert.equal(f.bus.get().status, 'idle', 'preview must never publish fabricated task state');
  f.advance(2000); assert.equal(a.el.dataset.row, '0');
  a.say('hello'); a.destroy();
  assert.equal(f.frames.size, 0); assert.equal(f.timers.size, 0); assert.equal(f.container.children.length, 0);
});

test('task priority is needs input, blocked, unread ready, running; acknowledgement preserves active work', () => {
  const bus = new PetStatusBus({ setTimer: () => 0, clearTimer() {} });
  let updates = 0; bus.on(() => updates++);
  bus.set('working', 'run', { source: 'run' });
  bus.set('done', 'ready', { source: 'ready' }); assert.equal(bus.get().status, 'done');
  bus.set('error', 'blocked', { source: 'blocked' }); assert.equal(bus.get().status, 'error');
  bus.set('waiting', 'input', { source: 'input' }); assert.equal(bus.get().status, 'waiting');
  bus.set('working', 'another', { source: 'other' }); assert.equal(updates, 5);
  assert.equal(bus.acknowledge('input'), false); assert.equal(bus.acknowledge('run'), false);
  bus.clear('input'); assert.equal(bus.get().status, 'error');
  bus.acknowledge('blocked'); assert.equal(bus.get().status, 'done');
  bus.acknowledge('ready'); assert.equal(bus.get().status, 'working');
  assert.equal(bus.getActivities().some(item => item.source === 'ready'), false);
});

test('new preferences and free placement survive persistence without replacing a custom portrait', () => {
  const values = new Map(), storage = { getItem: key => values.get(key), setItem: (key,val) => values.set(key,val), removeItem: key => values.delete(key) };
  const config = normalizeV3({ schemaVersion:3, name:'小樱', skin:{kind:'custom',url:'/api/media/file/pet/mine.png',mediaFilename:'mine.png'}, displayMode:'mini', followPointer:false, motion:false, placement:{wide:{place:'free',edge:'left',at:.25,y:.6}}, homeWidget:true });
  Config.save(config, storage);
  const loaded = Config.load(storage);
  assert.equal(loaded.name, '小樱'); assert.equal(loaded.skin.url, '/api/media/file/pet/mine.png');
  assert.equal(loaded.displayMode, 'mini'); assert.equal(loaded.followPointer, false); assert.equal(loaded.motion, false);
  assert.deepEqual(loaded.placement.wide, { place:'free', edge:'left', at:.25, y:.6 });
  assert.equal(normalizeV3({ name:'小樱' }).name, '帕姆');
});

test('quick chat opens chat mode, transfers text to the real composer, and preserves existing drafts', () => {
  const source = fs.readFileSync('js/ui/ai-chat.ui.js', 'utf8');
  const start = source.indexOf('    window.addEventListener("nav:ai:compose"');
  const snippet = source.slice(start, source.indexOf('\n    });', start) + 8);
  function compose({ draft = '', busy = false, attachments = [], restoredDraft = '' } = {}) {
    let handler, sends = 0, selectedMode = '', inputEvents = 0;
    const input = { value: draft, dispatchEvent() { inputEvents++; } };
    const open = () => { if (restoredDraft) input.value = restoredDraft; };
    vm.runInNewContext(snippet, { window: { addEventListener(name, fn) { handler = fn; }, AIWorkspace: { open(mode) { selectedMode = mode; open(); } } }, open, input, Event, panel: { dataset: { sessionBusy: String(busy) } }, abortCtrl: null, attachments, send() { sends++; } });
    const detail = { text: '帮我整理今天的任务', accepted: false }; handler({ detail });
    return { detail, input, sends, selectedMode, inputEvents };
  }
  const accepted = compose();
  assert.equal(accepted.selectedMode, 'chat'); assert.equal(accepted.detail.accepted, true);
  assert.equal(accepted.sends, 1); assert.equal(accepted.inputEvents, 1); assert.equal(accepted.input.value, '帮我整理今天的任务');
  for (const options of [{ draft:'未发送的草稿' }, { restoredDraft:'恢复的草稿' }, { busy:true }, { attachments:[{}] }]) {
    const result = compose(options); assert.equal(result.detail.accepted, false); assert.equal(result.sends, 0); assert.ok(result.detail.error);
    if (options.draft || options.restoredDraft) assert.equal(result.input.value, options.draft || options.restoredDraft);
  }
});

test('expired short work no longer appears as running in the tray', () => {
  const f = fixture();
  f.bus.handle('nav:knowledge:search'); assert.equal(f.bus.getActivities()[0].status, 'working');
  f.advance(3500); assert.equal(f.bus.get().status, 'idle'); assert.equal(f.bus.getActivities().length, 0);
  f.actor.destroy();
});
