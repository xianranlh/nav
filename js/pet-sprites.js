/* Sprite contract shared by the settings preview and the floating companion. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.window === root) root.SakuraPetSprites = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const ATLAS = Object.freeze({ url: 'assets/pet/pom-pom-v2.png', width: 1536, height: 2288, cellWidth: 192, cellHeight: 208, columns: 8, rows: 11 });
  // Display geometry is independent of the source resolution. Never resize the atlas to an old grid.
  const DISPLAY = Object.freeze({ width: 72, height: 78 });
  const ANIM = Object.freeze({
    idle: { row: 0, frames: 6, fps: 4 },
    runR: { row: 1, frames: 8, fps: 10 },
    runL: { row: 2, frames: 8, fps: 10 },
    wave: { row: 3, frames: 4, fps: 7 },
    jump: { row: 4, frames: 5, fps: 8, once: true },
    failed: { row: 5, frames: 8, fps: 7, once: true },
    waiting: { row: 6, frames: 6, fps: 5 },
    working: { row: 7, frames: 6, fps: 5 },
    review: { row: 8, frames: 6, fps: 5 },
  });
  const ALIASES = { walk: 'working', sit: 'waiting', sleep: 'idle', joy: 'jump', shy: 'failed' };
  const STATUS_META = Object.freeze({
    idle: { anim: 'idle', label: '待命' },
    thinking: { anim: 'working', label: '思考中' },
    working: { anim: 'working', label: '运行中' },
    syncing: { anim: 'working', label: '同步中' },
    waiting: { anim: 'waiting', label: '等待输入' },
    done: { anim: 'review', label: '待查看' },
    review: { anim: 'review', label: '检查中' },
    error: { anim: 'failed', label: '已阻塞' },
    offline: { anim: 'waiting', label: '网络离线' },
  });
  function animation(name) { return ANIM[name] ? name : ALIASES[name] || 'idle'; }
  // Clockwise from twelve o'clock, in screen coordinates.
  function direction(dx, dy, deadZone = 12) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.hypot(dx, dy) < deadZone) return null;
    return (Math.round(Math.atan2(dx, -dy) * 8 / Math.PI) + 16) % 16;
  }
  function lookCell(index) {
    const safe = ((Math.round(Number(index) || 0) % 16) + 16) % 16;
    return { row: 9 + Math.floor(safe / 8), column: safe % 8 };
  }
  function cell(name, frame = 0, look = null) {
    if (look !== null && animation(name) === 'idle') return lookCell(look);
    const a = ANIM[animation(name)];
    return { row: a.row, column: Math.max(0, Math.min(a.frames - 1, Math.floor(frame) || 0)) };
  }
  return { ATLAS, DISPLAY, ANIM, STATUS_META, animation, direction, lookCell, cell };
});
