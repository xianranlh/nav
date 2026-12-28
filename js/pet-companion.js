/* Companion geometry: the old dock anchor, plus floor/edge placement. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PetCompanion = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const NARROW = 700;
  const CELL = { w: 72, h: 78 };
  const ENGINE = 2;
  const SPEECH_MS = 180000;
  const clamp = (n, min, max) => Math.max(min, Math.min(max, Number.isFinite(+n) ? +n : min));

  function bounds(width, height, dockWidth, dockHeight) {
    return { left: 8, right: Math.max(8, width - dockWidth - 8), bottom: Math.min(80, Math.max(8, height - dockHeight - 8)), top: Math.max(8, height - dockHeight - 16) };
  }
  function position(anchor, b) {
    return { x: b.left + (b.right - b.left) * clamp(anchor?.xRatio ?? 1, 0, 1), bottom: b.bottom + Math.max(0, b.top - b.bottom) * clamp(anchor?.yRatio ?? 0, 0, 1) };
  }
  function anchor(x, bottom, b) {
    return { xRatio: clamp((x - b.left) / Math.max(1, b.right - b.left), 0, 1), yRatio: clamp((bottom - b.bottom) / Math.max(1, b.top - b.bottom), 0, 1) };
  }
  function reduce(state, action) {
    switch (action.type) {
      case 'toggle': return state.blocked || state.collapsed ? state : { ...state, open: !state.open };
      case 'close': return { ...state, open: false };
      case 'collapse': return { ...state, open: false, collapsed: true };
      case 'restore': return { ...state, collapsed: false };
      case 'block': return { ...state, blocked: !!action.value, open: action.value ? false : state.open };
      case 'rest': return { ...state, resting: !state.resting };
      case 'away': return { ...state, open: false, away: true, tucked: false, dozing: false };
      case 'emerge': return { ...state, away: false };
      case 'tuck': return state.away || state.open ? state : { ...state, tucked: true, dozing: true };
      case 'wake': return { ...state, tucked: false, dozing: false };
      case 'doze': return state.away || state.tucked ? state : { ...state, dozing: true };
      default: return state;
    }
  }

  function userScale(config) {
    const n = Number(config?.scale);
    if (Number.isFinite(n) && n > 0) return clamp(n, 0.5, 1.5);
    return { sm: 0.75, md: 1, lg: 1.25 }[config?.homeScale] || 1;
  }
  function figure(scale) {
    const engine = clamp(Number(scale) || 1, 0.5, 1.5) * ENGINE;
    return { w: CELL.w * engine, h: CELL.h * engine, engine };
  }
  function layoutOf(width) { return width < NARROW ? 'narrow' : 'wide'; }
  function timers(narrow) { return { tuck: narrow ? 3 : 15, doze: narrow ? 23 : 35, pat: 3, speech: SPEECH_MS / 1000, press: 0.42 }; }
  function viewOf(width, height, options = {}) {
    const narrow = width < NARROW;
    const keyboard = !!(options.keyboard && narrow);
    return { w: width, h: height, narrow, keyboard, floor: keyboard ? 8 : narrow ? 76 : 48 };
  }
  function validSpot(spot) {
    return !!spot && (spot.place === 'floor' || spot.place === 'side' || spot.place === 'free') && (spot.edge === 'left' || spot.edge === 'right') && Number.isFinite(+spot.at) && spot.at >= 0 && spot.at <= 1;
  }
  function cleanPlacement(raw) {
    const out = {};
    if (validSpot(raw?.wide)) out.wide = { place: raw.wide.place, edge: raw.wide.edge, at: clamp(raw.wide.at, 0, 1), ...(raw.wide.place === 'free' ? { y: clamp(raw.wide.y, 0, 1) } : {}) };
    if (validSpot(raw?.narrow)) out.narrow = { place: raw.narrow.place, edge: raw.narrow.edge, at: clamp(raw.narrow.at, 0, 1), ...(raw.narrow.place === 'free' ? { y: clamp(raw.narrow.y, 0, 1) } : {}) };
    return out;
  }
  function anchorToSpot(anchorPoint) {
    const x = clamp(anchorPoint?.xRatio ?? 0.88, 0, 1);
    const y = clamp(anchorPoint?.yRatio ?? 0.08, 0, 1);
    if (y > 0.45 && (x < 0.2 || x > 0.8)) return { place: 'side', edge: x < 0.5 ? 'left' : 'right', at: clamp(1 - y, 0.08, 0.86) };
    return { place: 'floor', edge: x < 0.5 ? 'left' : 'right', at: x };
  }
  function homeSpot() { return { place: 'floor', edge: 'right', at: 0.88 }; }
  function isHome(spot) { return !!spot && spot.place === 'floor' && spot.edge === 'right' && Math.abs(spot.at - 0.88) < 0.08; }
  function spotFor(config, layout) {
    const placement = cleanPlacement(config?.placement);
    if (validSpot(placement[layout])) return placement[layout];
    if (!placement.wide && !placement.narrow && config?.anchor) return anchorToSpot(config.anchor);
    return homeSpot();
  }
  function anchorFromSpot(spot) {
    if (!validSpot(spot)) return { xRatio: 0.88, yRatio: 0.08 };
    if (spot.place === 'side') return { xRatio: spot.edge === 'left' ? 0.06 : 0.88, yRatio: clamp(1 - spot.at, 0, 1) };
    if (spot.place === 'free') return { xRatio: clamp(spot.at, 0, 1), yRatio: clamp(spot.y, 0, 1) };
    return { xRatio: clamp(spot.at, 0, 1), yRatio: 0.08 };
  }
  function pose(spot, view, fig) {
    const edge = spot.edge === 'left' ? 'left' : 'right';
    if (spot.place === 'free') return { left: clamp(spot.at * view.w - fig.w / 2, 8, Math.max(8, view.w - fig.w - 8)), bottom: clamp(spot.y * view.h, view.floor, Math.max(view.floor, view.h - fig.h - 8)), mode: 'free', edge };
    if (spot.place === 'side') {
      const y = clamp(spot.at, 0.08, 0.86) * view.h;
      const bottom = clamp(view.h - y - fig.h * 0.45, view.floor, Math.max(view.floor, view.h - fig.h - 8));
      const left = edge === 'left' ? 8 : Math.max(8, view.w - fig.w - 8);
      return { left, bottom, mode: 'side', edge };
    }
    const left = clamp(spot.at * view.w - fig.w / 2, 8, Math.max(8, view.w - fig.w - 8));
    return { left, bottom: view.floor, mode: 'floor', edge: left + fig.w / 2 < view.w / 2 ? 'left' : 'right' };
  }
  function dragPose(clientX, clientY, view, fig) {
    return {
      left: clamp(clientX - fig.w / 2, -fig.w * 0.35, view.w - fig.w * 0.65),
      bottom: clamp(view.h - clientY - fig.h * 0.2, view.floor, Math.max(view.floor, view.h - fig.h - 8)),
    };
  }
  function release(clientX, clientY, view, fig, fromSide) {
    const edge = Math.max(28, fig.w * 0.42);
    if (clientX <= edge) return { place: 'side', edge: 'left', at: clamp(clientY / Math.max(1, view.h), 0.08, 0.86), fall: false };
    if (clientX >= view.w - edge) return { place: 'side', edge: 'right', at: clamp(clientY / Math.max(1, view.h), 0.08, 0.86), fall: false };
    const placed = dragPose(clientX, clientY, view, fig);
    return { place: 'free', edge: clientX < view.w / 2 ? 'left' : 'right', at: clamp((placed.left + fig.w / 2) / view.w, 0, 1), y: clamp(placed.bottom / view.h, 0, 1), fall: false };
  }
  function onHead(offsetY, height) { return offsetY >= 0 && offsetY <= height * 0.32; }
  function hopTarget(at, edge) {
    const next = clamp(at + (edge === 'left' ? 1 : -1) * 0.12, 0.08, 0.92);
    return { place: 'floor', edge: next < 0.5 ? 'left' : 'right', at: next };
  }
  function idlePlan(input) {
    if (!input || input.away || input.menu || input.busy || input.reduced || input.dragging) return 'none';
    const t = timers(!!input.narrow);
    if (input.spot?.place === 'side') return input.idle >= t.doze ? 'doze' : 'none';
    if (isHome(input.spot) && input.idle >= t.tuck) return 'tuck';
    if (input.idle >= t.doze) return 'doze';
    return 'none';
  }
  function speechOk({ enabled, text, now, memory, force }) {
    if (!text) return false;
    if (force) return true;
    if (!enabled) return false;
    const last = memory?.[text] || 0;
    return !last || now - last >= SPEECH_MS;
  }

  return {
    bounds, position, anchor, reduce, NARROW, SPEECH_MS,
    userScale, figure, layoutOf, timers, viewOf, validSpot, cleanPlacement,
    anchorToSpot, homeSpot, isHome, spotFor, anchorFromSpot, pose, dragPose,
    release, onHead, hopTarget, idlePlan, speechOk,
  };
});
