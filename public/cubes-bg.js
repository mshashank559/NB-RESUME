// Isometric cubes grid background for the login screen.
// Adapted from Aceternity UI's "BackgroundCubesGrid" (isometric variant)
// to vanilla canvas so it works without React/Tailwind in this project.
// Hovered cube sinks underground smoothly, then rises back on pointer leave.

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const mixRgb = (a, b, t) => ({
  r: Math.round(a.r + (b.r - a.r) * t),
  g: Math.round(a.g + (b.g - a.g) * t),
  b: Math.round(a.b + (b.b - a.b) * t),
});
const rgb = (c) => `rgb(${c.r},${c.g},${c.b})`;

export function mountCubesGrid(canvas, options = {}) {
  if (!canvas) return () => {};
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};

  const reduceMotion = !!(
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );

  let width = 0;
  let height = 0;
  let dpr = 1;
  let tileW = 136;
  let tileH = 68;
  let originX = 0;
  let originY = 0;
  let sideH = 110;
  let sinkDist = 37;
  let cubes = [];
  let cubeMap = new Map();
  let hovered = null;
  let pointerX = 0;
  let pointerY = 0;
  let pointerInside = false;
  let raf = 0;
  let lastTime = 0;
  let dirty = true;
  let destroyed = false;

  // Palette tuned to the existing login background (#0b1170 -> #03040f)
  const TOP_EDGE = { r: 15, g: 21, b: 82 };
  const TOP_CENTER = { r: 34, g: 48, b: 164 };
  const LEFT_EDGE = { r: 8, g: 11, b: 46 };
  const LEFT_CENTER = { r: 15, g: 21, b: 98 };
  const RIGHT_EDGE = { r: 5, g: 7, b: 28 };
  const RIGHT_CENTER = { r: 9, g: 13, b: 60 };

  const makeCube = (i, j, cx, cy, hw, hh, light) => {
    const t = clamp(light, 0, 1);
    const l2 = t * t;
    const top = mixRgb(TOP_EDGE, TOP_CENTER, 0.25 + l2 * 0.75);
    const left = mixRgb(LEFT_EDGE, LEFT_CENTER, 0.2 + l2 * 0.8);
    const right = mixRgb(RIGHT_EDGE, RIGHT_CENTER, 0.2 + l2 * 0.8);
    return {
      i,
      j,
      cx,
      cy,
      hw,
      hh,
      depth: i + j,
      sink: 0,
      vel: 0,
      topFill: rgb(top),
      leftFill: rgb(left),
      rightFill: rgb(right),
      topDark: rgb(mixRgb(top, LEFT_EDGE, 0.30)),
      leftDark: rgb(mixRgb(left, RIGHT_EDGE, 0.55)),
      rightDark: rgb(mixRgb(right, RIGHT_EDGE, 0.42)),
    };
  };

  function rebuild() {
    const w = Math.max(1, Math.round(canvas.clientWidth || canvas.parentElement?.clientWidth || window.innerWidth));
    const h = Math.max(1, Math.round(canvas.clientHeight || canvas.parentElement?.clientHeight || window.innerHeight));
    if (w === width && h === height && cubes.length) return;

    width = w;
    height = h;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cell = options.cellSize || (w < 520 ? 84 : w < 900 ? 106 : 136);
    tileW = cell;
    tileH = cell / 2;
    const halfW = tileW / 2;
    const halfH = tileH / 2;
    sideH = tileH * 1.75;
    sinkDist = tileH * 0.28;

    originX = w * 0.5;
    originY = h * 0.48;
    const hx = w * 0.36;
    const hy = h * 0.46;
    const maxDist = Math.hypot(Math.max(hx, w - hx), Math.max(hy, h - hy)) || 1;

    const gapScale = 1 - (options.gap ?? 0.048);
    const hw = halfW * gapScale;
    const hh = halfH * gapScale;
    const range = Math.ceil(w / tileW + h / tileH) + 4;

    const list = [];
    const map = new Map();
    for (let i = -range; i <= range; i++) {
      for (let j = -range; j <= range; j++) {
        const cx = originX + (i - j) * halfW;
        const cy = originY + (i + j) * halfH;
        if (cx < -tileW || cx > w + tileW || cy < -tileH * 2 || cy > h + tileH * 2) continue;
        const dist = Math.hypot(cx - hx, cy - hy) / maxDist;
        const light = 1 - Math.min(1, dist);
        const cube = makeCube(i, j, cx, cy, hw, hh, light);
        list.push(cube);
        map.set(`${i},${j}`, cube);
      }
    }
    list.sort((a, b) => a.depth - b.depth || a.i - b.i);
    cubes = list;
    cubeMap = map;
    dirty = true;
    updateHovered();
  }

  function setHovered(next) {
    if (hovered === next) return;
    hovered = next;
    dirty = true;
  }

  function updateHovered() {
    if (!pointerInside) {
      setHovered(null);
      return;
    }
    const fullHw = tileW / 2;
    const fullHh = tileH / 2;
    let found = null;
    for (let k = 0; k < cubes.length; k++) {
      const c = cubes[k];
      const dx = Math.abs(pointerX - c.cx) / fullHw;
      const dy = Math.abs(pointerY - c.cy) / fullHh;
      if (dx + dy <= 1.02) {
        found = c;
        break;
      }
    }
    setHovered(found);
  }

  function onPointerMove(e) {
    if (destroyed) return;
    const target = e.target;
    if (target && target.closest && target.closest('.lp')) {
      pointerInside = false;
      setHovered(null);
      return;
    }
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) {
      pointerInside = false;
      setHovered(null);
      return;
    }
    pointerX = x;
    pointerY = y;
    pointerInside = true;
    updateHovered();
  }

  function onPointerLeave() {
    pointerInside = false;
    setHovered(null);
  }

  function onWindowBlur() {
    pointerInside = false;
    setHovered(null);
  }

  function drawCube(c) {
    const cx = c.cx;
    const cy = c.cy;
    const hw = c.hw;
    const hh = c.hh;
    const sunk = clamp(c.sink, 0, 1);

    if (sunk <= 0.001) {
      // At rest every top face sits flush in the grid, hiding the sides.
      ctx.beginPath();
      ctx.moveTo(cx - hw, cy);
      ctx.lineTo(cx, cy - hh);
      ctx.lineTo(cx + hw, cy);
      ctx.lineTo(cx, cy + hh);
      ctx.closePath();
      ctx.fillStyle = c.topFill;
      ctx.fill();

      // Soft edge highlight so the grid reads as individual cubes
      ctx.strokeStyle = 'rgba(126, 146, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.stroke();
      return;
    }

    // Pressed cube: it drops down inside its own tile, showing the dark walls
    // of the opening above it and its recessed top face below.
    const drop = sunk * sinkDist;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx - hw, cy);
    ctx.lineTo(cx, cy - hh);
    ctx.lineTo(cx + hw, cy);
    ctx.lineTo(cx, cy + hh);
    ctx.closePath();
    ctx.clip();

    // Dark opening / inner walls
    ctx.fillStyle = c.leftDark;
    ctx.fillRect(cx - hw - 1, cy - hh - 1, hw * 2 + 2, hh * 2 + 2);

    // Right inner wall (slightly lighter than the left back wall)
    ctx.beginPath();
    ctx.moveTo(cx, cy - hh);
    ctx.lineTo(cx + hw, cy);
    ctx.lineTo(cx + hw, cy + drop);
    ctx.lineTo(cx, cy - hh + drop);
    ctx.closePath();
    ctx.fillStyle = c.rightDark;
    ctx.fill();

    // Recessed top face
    ctx.beginPath();
    ctx.moveTo(cx - hw, cy + drop);
    ctx.lineTo(cx, cy - hh + drop);
    ctx.lineTo(cx + hw, cy + drop);
    ctx.lineTo(cx, cy + hh + drop);
    ctx.closePath();
    ctx.fillStyle = c.topDark;
    ctx.fill();
    ctx.strokeStyle = `rgba(126, 146, 255, ${0.12 + 0.3 * sunk})`;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.restore();

    // Glow rim around the pressed tile
    ctx.beginPath();
    ctx.moveTo(cx - hw, cy);
    ctx.lineTo(cx, cy - hh);
    ctx.lineTo(cx + hw, cy);
    ctx.lineTo(cx, cy + hh);
    ctx.closePath();
    ctx.strokeStyle = `rgba(103, 126, 255, ${0.3 * sunk})`;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    for (let k = 0; k < cubes.length; k++) drawCube(cubes[k]);
  }

  function frame(now) {
    if (destroyed) return;
    if (!canvas.isConnected) {
      destroy();
      return;
    }
    if (!lastTime) lastTime = now;
    const dt = Math.min(Math.max((now - lastTime) / 1000, 0), 0.05);
    lastTime = now;

    let moving = false;
    if (reduceMotion) {
      for (let k = 0; k < cubes.length; k++) {
        const c = cubes[k];
        const target = c === hovered ? 1 : 0;
        if (c.sink !== target) {
          c.sink = target;
          dirty = true;
        }
      }
    } else {
      const stiffness = 190;
      const damping = Math.exp(-16 * dt);
      for (let k = 0; k < cubes.length; k++) {
        const c = cubes[k];
        const target = c === hovered ? 1 : 0;
        if (
          Math.abs(c.sink - target) > 0.0004 ||
          Math.abs(c.vel) > 0.0004
        ) {
          c.vel += (target - c.sink) * stiffness * dt;
          c.vel *= damping;
          c.sink += c.vel * dt;
          // keep spring stable on long frames
          c.sink = clamp(c.sink, -0.15, 1.15);
          moving = true;
        } else {
          c.sink = target;
          c.vel = 0;
        }
      }
    }

    if (moving || dirty) {
      draw();
      dirty = false;
    }
    raf = requestAnimationFrame(frame);
  }

  function resize() {
    const prevW = width;
    const prevH = height;
    rebuild();
    if (width !== prevW || height !== prevH) {
      draw();
      dirty = false;
    }
  }

  let resizeObs = null;
  if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
    resizeObs = new ResizeObserver(resize);
    resizeObs.observe(canvas.parentElement);
  }
  window.addEventListener('resize', resize);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerdown', onPointerMove, { passive: true });
  document.addEventListener('pointerleave', onPointerLeave);
  window.addEventListener('blur', onWindowBlur);

  rebuild();
  draw();
  raf = requestAnimationFrame(frame);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelAnimationFrame(raf);
    if (resizeObs) resizeObs.disconnect();
    window.removeEventListener('resize', resize);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerdown', onPointerMove);
    document.removeEventListener('pointerleave', onPointerLeave);
    window.removeEventListener('blur', onWindowBlur);
  }

  return destroy;
}
