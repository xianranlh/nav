/* Shared Pom-Pom renderer. State, dragging, interactions and gaze have explicit priorities. */
(() => {
  'use strict';
  if (!window.SakuraPetConfig || !window.SakuraPetEvents || !window.SakuraPetSprites) return;
  const { Config, SAVE_KEY, LEGACY_KEY: LEGACY_SAVE_KEY, V2_KEY } = window.SakuraPetConfig;
  const Status = window.SakuraPetEvents.bus;
  const Sprites = window.SakuraPetSprites;
  const { ANIM, STATUS_META, ATLAS, DISPLAY } = Sprites;
  const SHEET_URL = ATLAS.url;
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const rand = (min, max) => min + Math.random() * (max - min);
  const LINES = {
    greet: ['列车长帕姆，随时待命。', '今天也一起出发吧！'],
    pat: ['帕姆收到啦。', '嘿，帽子要戴好帕！'],
    idle: ['帕姆就在这里。'], thinking: ['让我认真想一想。'], working: ['正在处理，稍等一下帕。'],
    waiting: ['这里需要你做个决定。'], review: ['帕姆再检查一遍。'], done: ['完成啦，来看看结果吧。'],
    error: ['遇到问题了，一起看看原因吧。'], offline: ['网络断开了，帕姆等你回来。'],
    syncing: ['正在保存这次旅程。'], guard: ['帕姆就在这里值班。'], patrol: ['帕姆去巡逻一圈。'],
  };
  Status.meta = (status) => STATUS_META[status] || STATUS_META.idle;

  function ensureStyles() {
    if (document.getElementById('pet-engine-css')) return;
    const style = document.createElement('style');
    style.id = 'pet-engine-css';
    style.textContent = `.pe-sprite{position:absolute;background-repeat:no-repeat;cursor:pointer;pointer-events:auto;z-index:3;user-select:none;touch-action:manipulation;transform-origin:50% 92%;}.pe-sprite:focus-visible{outline:2px solid var(--ui-accent,#c39a58);outline-offset:3px;border-radius:16px}.pe-bubble{position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);width:max-content;max-width:min(240px,80vw);padding:8px 12px;border:1px solid var(--ui-border,#ccd4dd);border-radius:12px;background:var(--ui-surface,#fff);color:var(--ui-text,#20324c);font-family:inherit;font-size:13px;line-height:1.5;pointer-events:none;box-shadow:0 6px 20px #15273c18}.pe-bubble[hidden]{display:none!important}`;
    document.head.appendChild(style);
  }

  class PetActor {
    constructor(opts = {}) {
      this.container = opts.container;
      this.scale = opts.scale || 2;
      this.speed = opts.speed || 80;
      this.groundBottom = opts.groundBottom ?? 20;
      this.chatty = opts.chatty !== false;
      this.custom = opts.custom || null;
      this.statusDriven = !!opts.statusDriven;
      this.stationary = !!opts.stationary;
      this.activityMode = opts.activityMode === 'patrol' ? 'patrol' : 'guard';
      this.autonomous = opts.autonomous !== false && this.activityMode === 'patrol';
      this.onPetClick = opts.onPetClick;
      this.destroyed = false;
      this.paused = false;
      this.motion = opts.motion !== false;
      this.followPointer = opts.followPointer !== false;
      this.dragging = false;
      this._status = 'idle';
      this._reduced = matchMedia('(prefers-reduced-motion: reduce)');
      this._lifetime = new AbortController();
      this._bubbleTimer = this._emoteTimer = this._raf = 0;
      this.s = { x: 0, targetX: null, anim: 'idle', frame: 0, frameTimer: 0, stateTimer: 3, sleeping: false, busy: false, t: 0, facing: 1, look: null, lookTarget: null, lookTimer: 0 };
      ensureStyles();
      const el = this.el = document.createElement('div');
      el.className = 'pe-sprite';
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', '帕姆');
      el.tabIndex = 0;
      el.style.bottom = `${this.groundBottom}px`;
      this.bubbleEl = document.createElement('div');
      this.bubbleEl.className = 'pe-bubble';
      this.bubbleEl.hidden = true;
      el.appendChild(this.bubbleEl);
      this.container.appendChild(el);
      this.applyMode();
      this.s.x = Math.max(0, (this.container.clientWidth - this.w) / 2);
      const listen = (target, name, fn) => target.addEventListener(name, fn, { signal: this._lifetime.signal });
      listen(el, 'click', (event) => { event.stopPropagation(); this.onPetClick?.(this); });
      listen(el, 'keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); el.click(); }
      });
      if (opts.pointerTracking !== false) {
        listen(window, 'pointermove', (event) => { if (event.pointerType !== 'touch') this.lookAt(event.clientX, event.clientY); });
        listen(document, 'pointerleave', () => this.clearLook());
      }
      this._onVisibility = () => {
        cancelAnimationFrame(this._raf);
        this._raf = 0;
        if (!document.hidden && !this.destroyed && !this.paused && !this._reduced.matches && this.motion) {
          this._last = performance.now();
          this._raf = requestAnimationFrame((ts) => this._tick(ts));
        }
        this._render();
      };
      document.addEventListener("visibilitychange", this._onVisibility);
      this._reduced.addEventListener('change', this._onVisibility);
      this._resizeObserver = new ResizeObserver(() => {
        const b = this.bounds();
        this.s.x = this.stationary ? Math.max(0, (this.container.clientWidth - this.w) / 2) : Math.max(b.min, Math.min(b.max, this.s.x));
        if (this.s.targetX != null) this.s.targetX = Math.max(b.min, Math.min(b.max, this.s.targetX));
        this._render();
      });
      this._resizeObserver.observe(this.container);
      if (this.statusDriven) {
        this._statusUnsub = Status.on((p) => this.applyStatus(p.status, p.detail));
        this.applyStatus(Status.get().status);
      }
      this._onVisibility();
    }
    get w() { return DISPLAY.width * this.scale; }
    get h() { return DISPLAY.height * this.scale; }
    get sleeping() { return this.s.sleeping; }
    get animated() { return this.motion && !this._reduced.matches && !this.paused; }
    setPaused(value) { if (this.paused === !!value) return; this.paused = !!value; this._onVisibility(); }
    setMotion(value) { this.motion = value !== false; this.clearLook(); this._onVisibility(); }
    setFollowPointer(value) { this.followPointer = value !== false; if (!this.followPointer) this.clearLook(); }
    setActivityMode(mode) {
      this.activityMode = mode === 'patrol' ? 'patrol' : 'guard';
      this.autonomous = this.activityMode === 'patrol';
      this.s.targetX = null;
      this.applyStatus(this.statusDriven ? Status.get().status : 'idle');
    }
    applyMode() {
      this.el.classList.toggle('pe-custom', !!this.custom);
      this.el.style.width = `${this.w}px`;
      this.el.style.height = `${this.h}px`;
      this.el.style.backgroundImage = `url(${JSON.stringify(this.custom || SHEET_URL)})`;
      this.el.style.backgroundSize = this.custom ? 'contain' : `${this.w * ATLAS.columns}px ${this.h * ATLAS.rows}px`;
      this.el.style.backgroundPosition = this.custom ? 'center bottom' : '0 0';
      this.el.style.transform = '';
    }
    setCustom(url) { this.custom = url || null; this.applyMode(); this.clearLook(); this.setAnim(STATUS_META[this._status].anim, true); }
    setScale(scale) {
      if (!Number.isFinite(scale) || scale <= 0 || this.scale === scale) return;
      this.scale = scale; this.applyMode();
      const b = this.bounds();
      this.s.x = this.stationary ? Math.max(0, (this.container.clientWidth - this.w) / 2) : Math.max(b.min, Math.min(b.max, this.s.x));
      this._render();
    }
    applyStatus(status) {
      if (this.destroyed) return;
      const next = STATUS_META[status] ? status : 'idle';
      const unchanged = this._status === next && this.s.anim === STATUS_META[next].anim && !this._emoteTimer;
      this._status = next;
      if (this.dragging) return;
      if (unchanged) { this.s.busy = next !== 'idle'; return; }
      clearTimeout(this._emoteTimer);
      this._emoteTimer = 0;
      this.s.sleeping = false;
      this.s.busy = this._status !== 'idle';
      this.s.targetX = null;
      this.clearLook();
      this.setAnim(STATUS_META[this._status].anim, true);
    }
    bounds() {
      const width = this.container.clientWidth || this.w;
      return { min: 0, max: Math.max(0, width - this.w) };
    }
    setAnim(name, force = false) {
      name = Sprites.animation(name);
      if (!force && this.s.anim === name) return;
      this.s.anim = name; this.s.frame = 0; this.s.frameTimer = 0;
      if (name !== 'idle') this.clearLook();
      this._render();
    }
    lookAt(x, y) {
      if (!this.followPointer || this.custom || !this.animated || this.dragging || this.s.busy || this.s.sleeping || this.s.targetX != null || this.s.anim !== 'idle') return this.clearLook();
      const box = this.el.getBoundingClientRect();
      this.s.lookTarget = Sprites.direction(x - box.left - box.width / 2, y - box.top - box.height * 0.45);
      if (this.s.lookTarget === null) this.clearLook();
      else if (this.s.look === null) this.s.look = this.s.lookTarget;
      this._render();
    }
    clearLook() { this.s.look = null; this.s.lookTarget = null; }
    setDragged(dx) {
      this.dragging = true; this.s.targetX = null; this.clearLook();
      clearTimeout(this._emoteTimer); this._emoteTimer = 0;
      this.setAnim(dx < 0 ? 'runL' : 'runR');
    }
    endDrag() { this.dragging = false; this.applyStatus(this.statusDriven ? Status.get().status : 'idle'); }
    say(text, ms = 2600) {
      this.bubbleEl.textContent = text; this.bubbleEl.hidden = false;
      clearTimeout(this._bubbleTimer);
      this._bubbleTimer = setTimeout(() => { this.bubbleEl.hidden = true; }, ms);
    }
    // Existing callers can still request a pat; the generated sprite supplies the gesture.
    hearts() { this.emote('wave', 1.2); }
    emote(name, duration = 1.8) {
      if (this.destroyed || this.dragging || (this.statusDriven && ['waiting', 'error', 'offline'].includes(this._status))) return;
      clearTimeout(this._emoteTimer);
      this.s.targetX = null; this.s.busy = true;
      this.setAnim(name, true);
      this._emoteTimer = setTimeout(() => {
        this._emoteTimer = 0;
        this.applyStatus(this.statusDriven ? Status.get().status : 'idle');
        this.s.stateTimer = 3;
      }, duration * 1000);
    }
    runTo(x, sayIt = true) {
      if (!this.animated || this.s.sleeping || this.dragging || this.stationary || this.activityMode !== 'patrol' || this.s.busy) return;
      const b = this.bounds();
      this.s.targetX = Math.max(b.min, Math.min(b.max, x));
      if (sayIt && this.chatty) this.say('帕姆来啦。', 1400);
    }
    fallAsleep() { this.s.sleeping = true; this.s.targetX = null; this.setAnim('idle', true); }
    wakeUp() { this.s.sleeping = false; this.applyStatus(this.statusDriven ? Status.get().status : 'idle'); }
    decide() {
      this.s.stateTimer = rand(4, 8);
      if (this.activityMode === 'patrol' && !this.s.busy && !this.s.sleeping) this.runTo(rand(0, this.bounds().max), false);
    }
    _tick(ts) {
      if (this.destroyed || document.hidden || !this.animated) return;
      const dt = Math.min(0.1, Math.max(0, (ts - this._last) / 1000));
      this._last = ts;
      const s = this.s; s.t += dt;
      const a = ANIM[s.anim];
      s.frameTimer += dt;
      while (s.frameTimer >= 1 / a.fps) {
        s.frameTimer -= 1 / a.fps;
        s.frame = a.once ? Math.min(s.frame + 1, a.frames - 1) : (s.frame + 1) % a.frames;
      }
      if (s.look !== null && s.lookTarget !== null && s.look !== s.lookTarget) {
        s.lookTimer += dt;
        if (s.lookTimer >= 0.065) {
          const distance = (s.lookTarget - s.look + 16) % 16;
          s.look = (s.look + (distance > 8 ? -1 : 1) + 16) % 16; s.lookTimer = 0;
        }
      }
      if (!this.dragging && !s.busy && !s.sleeping && s.targetX !== null) {
        const delta = s.targetX - s.x;
        this.setAnim(delta < 0 ? 'runL' : 'runR');
        if (Math.abs(delta) <= this.speed * dt) {
          s.x = s.targetX; s.targetX = null; this.setAnim('idle'); s.stateTimer = rand(3, 6);
        } else s.x += Math.sign(delta) * this.speed * dt;
      } else if (this.autonomous && !s.busy && !s.sleeping && !this.dragging) {
        s.stateTimer -= dt; if (s.stateTimer <= 0) this.decide();
      }
      this._render();
      this._raf = requestAnimationFrame((next) => this._tick(next));
    }
    _render() {
      if (this.destroyed) return;
      const s = this.s;
      this.el.style.left = `${s.x}px`;
      this.el.dataset.anim = s.anim;
      if (!this.custom) {
        const selected = Sprites.cell(s.anim, this.animated ? s.frame : 0, this.animated ? s.look : null);
        this.el.dataset.row = String(selected.row); this.el.dataset.frame = String(selected.column);
        this.el.style.backgroundPosition = `${-selected.column * this.w}px ${-selected.row * this.h}px`;
        this.el.style.transform = '';
      } else {
        // Uploaded portraits stay intact: no mirroring, sideways rotation or fabricated limb motion.
        this.el.style.transform = this.animated ? `translateY(${Math.sin(s.t * 2) * 2}px)` : '';
      }
    }
    destroy() {
      this.destroyed = true; this._lifetime.abort(); this._resizeObserver.disconnect();
      this._reduced.removeEventListener('change', this._onVisibility);
      document.removeEventListener("visibilitychange", this._onVisibility);
      cancelAnimationFrame(this._raf); clearTimeout(this._bubbleTimer); clearTimeout(this._emoteTimer);
      this._statusUnsub?.(); this.el.remove();
    }
  }
  window.SakuraPet = { Config, PetActor, Status, ANIM, LINES, STATUS_META, pick, rand, SHEET_URL, SAVE_KEY, V2_KEY, LEGACY_SAVE_KEY };
})();
