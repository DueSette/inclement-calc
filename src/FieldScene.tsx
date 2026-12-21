import { useEffect, useRef } from "react";
import type { Terrain, WeatherKind } from "./engine/battle.ts";

/**
 * The little weather and terrain strip above the field controls. Everything is drawn on a canvas with
 * particles at random places, so nothing repeats like a tile; the sky colour comes from CSS.
 */

const WEATHER_LABEL: Record<WeatherKind, string> = {
  none: "Clear skies", sun: "Harsh sunlight", rain: "Rain", sand: "Sandstorm", hail: "Hail", strongWinds: "Strong winds",
};
const TERRAIN_LABEL: Record<Terrain, string> = {
  none: "", electric: "Electric Terrain", grassy: "Grassy Terrain", misty: "Misty Terrain", psychic: "Psychic Terrain",
};

/** Where the ground starts, as a share of the height (matches the CSS sky gradient). */
const HORIZON = 0.7;

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

type Layer = { step: (dt: number, w: number, h: number) => void; draw: (c: CanvasRenderingContext2D, w: number, h: number, t: number) => void };

// ---------- weather ----------

function rainLayer(w: number, h: number): Layer {
  const drop = () => ({ x: rnd(-20, w + 40), y: rnd(-h, h), len: rnd(7, 15), v: rnd(330, 470), a: rnd(0.25, 0.6) });
  const drops = Array.from({ length: Math.round(w / 6) }, drop);
  const splashes: { x: number; y: number; r: number; a: number }[] = [];
  return {
    step(dt, w, h) {
      for (const d of drops) {
        d.y += d.v * dt; d.x -= d.v * 0.18 * dt;
        const floor = h * HORIZON + (d.len % 1) * h * (1 - HORIZON) + 2;
        if (d.y > floor) {
          if (Math.random() < 0.6) splashes.push({ x: d.x, y: Math.min(d.y, h - 2), r: 0.5, a: 0.5 });
          Object.assign(d, drop(), { y: rnd(-30, -5) });
        }
        if (d.x < -20) d.x += w + 40;
      }
      for (const s of splashes) { s.r += 14 * dt; s.a -= 1.6 * dt; }
      while (splashes.length && splashes[0].a <= 0) splashes.shift();
    },
    draw(c) {
      c.lineCap = "round";
      for (const d of drops) {
        c.strokeStyle = `rgba(200,222,255,${d.a})`; c.lineWidth = 1.2;
        c.beginPath(); c.moveTo(d.x, d.y); c.lineTo(d.x + d.len * 0.18, d.y - d.len); c.stroke();
      }
      c.lineWidth = 1;
      for (const s of splashes) {
        c.strokeStyle = `rgba(210,230,255,${Math.max(0, s.a)})`;
        c.beginPath(); c.ellipse(s.x, s.y, s.r * 1.8, s.r * 0.6, 0, 0, Math.PI * 2); c.stroke();
      }
    },
  };
}

function sandLayer(w: number, h: number): Layer {
  const grain = () => ({ x: rnd(-10, w), y: rnd(0, h), v: rnd(110, 240), r: rnd(0.6, 2), ph: rnd(0, 6.3), a: rnd(0.35, 0.85) });
  const grains = Array.from({ length: Math.round(w / 3) }, grain);
  const clouds = Array.from({ length: 4 }, () => ({ x: rnd(0, w), y: rnd(h * 0.2, h * 0.9), r: rnd(h * 0.5, h * 0.9), v: rnd(25, 50) }));
  return {
    step(dt, w) {
      for (const g of grains) { g.x += g.v * dt; g.ph += dt * 3; if (g.x > w + 10) Object.assign(g, grain(), { x: -10 }); }
      for (const k of clouds) { k.x += k.v * dt; if (k.x - k.r > w) k.x = -k.r; }
    },
    draw(c, _w, _h, t) {
      for (const k of clouds) {
        const g = c.createRadialGradient(k.x, k.y, 0, k.x, k.y, k.r);
        g.addColorStop(0, "rgba(240,205,140,0.35)"); g.addColorStop(1, "rgba(240,205,140,0)");
        c.fillStyle = g; c.fillRect(k.x - k.r, k.y - k.r, k.r * 2, k.r * 2);
      }
      for (const s of grains) {
        c.fillStyle = `rgba(255,236,190,${s.a})`;
        c.beginPath(); c.arc(s.x, s.y + Math.sin(s.ph + t) * 3, s.r, 0, Math.PI * 2); c.fill();
      }
    },
  };
}

function hailLayer(w: number, h: number): Layer {
  const stone = () => ({ x: rnd(0, w + 30), y: rnd(-h, 0), r: rnd(1.4, 3.4), vy: rnd(150, 230), bounced: false, a: 1, rot: rnd(0, 6.3) });
  const stones = Array.from({ length: Math.round(w / 7) }, () => ({ ...stone(), y: rnd(-h, h * HORIZON) }));
  return {
    step(dt, w, h) {
      for (const s of stones) {
        s.vy += (s.bounced ? 600 : 0) * dt;
        s.y += s.vy * dt; s.x -= 25 * dt; s.rot += dt * 2;
        const floor = h * HORIZON + (s.r / 3.4) * h * (1 - HORIZON) - 2;
        if (!s.bounced && s.y > floor) { s.bounced = true; s.vy = -s.vy * 0.3; }
        if (s.bounced) s.a -= dt * 1.8;
        if (s.a <= 0 || s.x < -10) Object.assign(s, stone(), { y: rnd(-30, -5), x: rnd(0, w + 30) });
      }
    },
    draw(c) {
      for (const s of stones) {
        c.save(); c.translate(s.x, s.y); c.rotate(s.rot); c.globalAlpha = Math.max(0, s.a);
        c.fillStyle = "rgba(255,255,255,0.95)"; c.strokeStyle = "rgba(150,185,225,0.9)"; c.lineWidth = 0.8;
        c.beginPath();
        for (let i = 0; i < 6; i++) { const q = (i / 6) * Math.PI * 2; c.lineTo(Math.cos(q) * s.r, Math.sin(q) * s.r * 0.85); }
        c.closePath(); c.fill(); c.stroke();
        c.restore();
      }
    },
  };
}

function sunLayer(w: number, h: number): Layer {
  const motes = Array.from({ length: Math.round(w / 18) }, () => ({ x: rnd(0, w), y: rnd(0, h), v: rnd(6, 16), r: rnd(0.8, 1.8), ph: rnd(0, 6.3) }));
  return {
    step(dt, w, h) { for (const m of motes) { m.y -= m.v * dt; m.ph += dt; if (m.y < -4) { m.y = h + 4; m.x = rnd(0, w); } } },
    draw(c, w, h, t) {
      const cx = w * 0.85, cy = h * 0.15, R = Math.max(w, h) * 1.1;
      c.save(); c.translate(cx, cy); c.rotate(t * 0.05);
      for (let i = 0; i < 12; i++) {
        const q = (i / 12) * Math.PI * 2, wd = 0.07 + 0.03 * Math.sin(t * 0.8 + i);
        const g = c.createLinearGradient(0, 0, Math.cos(q) * R, Math.sin(q) * R);
        g.addColorStop(0, "rgba(255,250,210,0.35)"); g.addColorStop(1, "rgba(255,250,210,0)");
        c.fillStyle = g;
        c.beginPath(); c.moveTo(0, 0);
        c.lineTo(Math.cos(q - wd) * R, Math.sin(q - wd) * R); c.lineTo(Math.cos(q + wd) * R, Math.sin(q + wd) * R);
        c.closePath(); c.fill();
      }
      c.restore();
      const pulse = 1 + 0.06 * Math.sin(t * 1.6);
      const g = c.createRadialGradient(cx, cy, 0, cx, cy, h * 0.45 * pulse);
      g.addColorStop(0, "rgba(255,255,235,0.95)"); g.addColorStop(0.35, "rgba(255,240,170,0.6)"); g.addColorStop(1, "rgba(255,220,120,0)");
      c.fillStyle = g; c.fillRect(0, 0, w, h);
      for (const m of motes) {
        c.fillStyle = `rgba(255,248,215,${0.35 + 0.3 * Math.sin(m.ph * 2)})`;
        c.beginPath(); c.arc(m.x + Math.sin(m.ph) * 4, m.y, m.r, 0, Math.PI * 2); c.fill();
      }
    },
  };
}

function windLayer(w: number, h: number): Layer {
  const streak = () => ({ x: rnd(-w, 0), y: rnd(h * 0.08, h * 0.92), len: rnd(50, 140), v: rnd(280, 460), amp: rnd(2, 7), ph: rnd(0, 6.3), a: rnd(0.25, 0.55) });
  const streaks = Array.from({ length: Math.max(10, Math.round(w / 28)) }, streak);
  return {
    step(dt, w) { for (const s of streaks) { s.x += s.v * dt; if (s.x - s.len > w) Object.assign(s, streak(), { x: rnd(-200, -20) }); } },
    draw(c, _w, _h, t) {
      c.lineCap = "round"; c.lineWidth = 1.6;
      for (const s of streaks) {
        const g = c.createLinearGradient(s.x - s.len, 0, s.x, 0);
        g.addColorStop(0, "rgba(255,255,255,0)"); g.addColorStop(1, `rgba(255,255,255,${s.a})`);
        c.strokeStyle = g; c.beginPath();
        for (let i = 0; i <= 12; i++) {
          const x = s.x - s.len + (s.len * i) / 12;
          const y = s.y + Math.sin(x * 0.03 + s.ph + t * 2) * s.amp;
          if (i) c.lineTo(x, y); else c.moveTo(x, y);
        }
        c.stroke();
      }
    },
  };
}

function cloudsLayer(w: number, h: number): Layer {
  const clouds = Array.from({ length: 3 }, () => ({ x: rnd(0, w), y: rnd(h * 0.12, h * 0.4), s: rnd(0.7, 1.3), v: rnd(6, 14) }));
  return {
    step(dt, w) { for (const k of clouds) { k.x += k.v * dt; if (k.x - 60 * k.s > w) k.x = -60 * k.s; } },
    draw(c) {
      // Soft puffs: overlapping radial gradients, no outlines.
      for (const k of clouds) {
        for (const [dx, dy, r] of [[-24, 4, 13], [-9, -3, 17], [10, -1, 15], [26, 5, 12], [0, 7, 15]]) {
          const x = k.x + dx * k.s, y = k.y + dy * k.s, R = r * k.s;
          const g = c.createRadialGradient(x, y, 0, x, y, R);
          g.addColorStop(0, "rgba(255,255,255,0.5)"); g.addColorStop(0.6, "rgba(255,255,255,0.3)"); g.addColorStop(1, "rgba(255,255,255,0)");
          c.fillStyle = g; c.fillRect(x - R, y - R, R * 2, R * 2);
        }
      }
    },
  };
}

// ---------- terrain (the ground band) ----------

/** The same rgba() colour, fully transparent. */
const clear = (rgba: string) => rgba.replace(/,[^,]*\)$/, ",0)");

function groundFill(c: CanvasRenderingContext2D, w: number, h: number, top: string, bottom: string, glow: string) {
  // Starts a little above the horizon and fades in, so it covers the CSS ground's edge without a seam.
  const y0 = h * HORIZON, ys = h * 0.62;
  const g = c.createLinearGradient(0, ys, 0, h);
  // Fade from the same colour at alpha 0: canvas gradients don't premultiply, so fading from transparent black darkens.
  g.addColorStop(0, clear(top)); g.addColorStop((y0 + 2 - ys) / (h - ys), top); g.addColorStop(1, bottom);
  c.fillStyle = g; c.fillRect(0, ys, w, h - ys);
  const e = c.createLinearGradient(0, y0 - 5, 0, y0 + 7);
  e.addColorStop(0, clear(glow)); e.addColorStop(0.5, glow); e.addColorStop(1, clear(glow));
  c.fillStyle = e; c.fillRect(0, y0 - 5, w, 12);
}

function electricLayer(w: number, h: number): Layer {
  let bolts: { pts: [number, number][]; a: number }[] = [];
  const sparks = Array.from({ length: Math.round(w / 14) }, () => ({ x: rnd(0, w), y: rnd(h * HORIZON, h), ph: rnd(0, 6.3), v: rnd(3, 7) }));
  let next = 0.3;
  return {
    step(dt, w, h) {
      next -= dt;
      if (next <= 0) {
        next = rnd(0.25, 0.9);
        const y0 = h * HORIZON, pts: [number, number][] = [];
        let x = rnd(0, w * 0.8);
        const end = x + rnd(40, 120);
        for (; x < end; x += rnd(6, 12)) pts.push([x, rnd(y0 + 2, h - 2)]);
        bolts.push({ pts, a: 1 });
      }
      for (const b of bolts) b.a -= dt * 3.5;
      bolts = bolts.filter((b) => b.a > 0);
      for (const s of sparks) s.ph += s.v * dt;
    },
    draw(c, w, h, t) {
      const f = 0.85 + 0.15 * Math.sin(t * 9) * Math.sin(t * 2.3);
      groundFill(c, w, h, `rgba(255,226,60,${0.85 * f})`, "rgba(200,150,20,0.9)", "rgba(255,250,170,0.9)");
      c.lineJoin = "round"; c.lineCap = "round";
      for (const b of bolts) {
        for (const [lw, col] of [[4, `rgba(255,255,200,${b.a * 0.35})`], [1.4, `rgba(255,255,255,${b.a})`]] as const) {
          c.strokeStyle = col; c.lineWidth = lw; c.beginPath();
          b.pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke();
        }
      }
      for (const s of sparks) {
        const a = Math.max(0, Math.sin(s.ph)) ** 6;
        if (a < 0.05) continue;
        c.fillStyle = `rgba(255,255,230,${a})`;
        c.beginPath(); c.arc(s.x, s.y, 1.4, 0, Math.PI * 2); c.fill();
      }
    },
  };
}

function grassyLayer(w: number, h: number): Layer {
  const y0 = h * HORIZON;
  const blades = Array.from({ length: Math.round(w / 2.2) }, () => ({
    x: rnd(-4, w + 4), base: rnd(y0 + 4, h + 2), len: rnd(6, 16), ph: rnd(0, 6.3),
    col: `hsl(${rnd(95, 135)}, ${rnd(45, 70)}%, ${rnd(32, 52)}%)`,
  })).sort((a, b) => a.base - b.base);
  return {
    step() {},
    draw(c, w, h, t) {
      groundFill(c, w, h, "rgba(90,185,80,0.92)", "rgba(40,120,45,0.95)", "rgba(190,255,170,0.7)");
      c.lineCap = "round"; c.lineWidth = 1.4;
      for (const b of blades) {
        const sway = Math.sin(t * 1.4 + b.x * 0.04 + b.ph * 0.3) * b.len * 0.35;
        c.strokeStyle = b.col; c.beginPath();
        c.moveTo(b.x, b.base); c.quadraticCurveTo(b.x + sway * 0.3, b.base - b.len * 0.6, b.x + sway, b.base - b.len); c.stroke();
      }
    },
  };
}

function mistyLayer(w: number, h: number): Layer {
  const puffs = Array.from({ length: Math.max(6, Math.round(w / 45)) }, () => ({ x: rnd(0, w), y: rnd(h * 0.6, h), r: rnd(h * 0.25, h * 0.5), v: rnd(5, 14) * (Math.random() < 0.5 ? -1 : 1), ph: rnd(0, 6.3) }));
  const glints = Array.from({ length: Math.round(w / 25) }, () => ({ x: rnd(0, w), y: rnd(h * 0.5, h), ph: rnd(0, 6.3), v: rnd(1, 2.5) }));
  return {
    step(dt, w) {
      for (const p of puffs) { p.x += p.v * dt; p.ph += dt * 0.6; if (p.x < -p.r) p.x = w + p.r; if (p.x > w + p.r) p.x = -p.r; }
      for (const g of glints) g.ph += g.v * dt;
    },
    draw(c, w, h) {
      groundFill(c, w, h, "rgba(250,185,225,0.85)", "rgba(220,130,195,0.9)", "rgba(255,230,245,0.85)");
      for (const p of puffs) {
        const r = p.r * (1 + 0.08 * Math.sin(p.ph));
        const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
        g.addColorStop(0, "rgba(255,225,245,0.55)"); g.addColorStop(1, "rgba(255,225,245,0)");
        c.fillStyle = g; c.fillRect(p.x - r, p.y - r, r * 2, r * 2);
      }
      for (const s of glints) {
        const a = Math.max(0, Math.sin(s.ph)) ** 4;
        c.fillStyle = `rgba(255,255,255,${a * 0.9})`;
        c.beginPath(); c.arc(s.x, s.y, 1.2, 0, Math.PI * 2); c.fill();
      }
    },
  };
}

function psychicLayer(w: number, h: number): Layer {
  let rings: { x: number; y: number; r: number; a: number }[] = [];
  const motes = Array.from({ length: Math.round(w / 20) }, () => ({ x: rnd(0, w), y: rnd(h * HORIZON, h), ph: rnd(0, 6.3), v: rnd(0.8, 1.6) }));
  let next = 0;
  return {
    step(dt, w, h) {
      next -= dt;
      if (next <= 0) { next = rnd(0.35, 0.8); rings.push({ x: rnd(0, w), y: rnd(h * HORIZON + 4, h - 3), r: 1, a: 0.9 }); }
      for (const r of rings) { r.r += 22 * dt; r.a -= 0.55 * dt; }
      rings = rings.filter((r) => r.a > 0);
      for (const m of motes) m.ph += m.v * dt;
    },
    draw(c, w, h) {
      groundFill(c, w, h, "rgba(200,95,230,0.88)", "rgba(120,40,170,0.92)", "rgba(245,190,255,0.8)");
      c.lineWidth = 1.5;
      for (const r of rings) {
        c.strokeStyle = `rgba(255,200,255,${r.a})`;
        c.beginPath(); c.ellipse(r.x, r.y, r.r * 2, r.r * 0.55, 0, 0, Math.PI * 2); c.stroke();
      }
      for (const m of motes) {
        c.fillStyle = `rgba(255,220,255,${0.3 + 0.4 * Math.max(0, Math.sin(m.ph))})`;
        c.beginPath(); c.arc(m.x, m.y - Math.sin(m.ph) * 4, 1.3, 0, Math.PI * 2); c.fill();
      }
    },
  };
}

const WEATHER_LAYERS: Partial<Record<WeatherKind, (w: number, h: number) => Layer>> = {
  none: cloudsLayer, sun: sunLayer, rain: rainLayer, sand: sandLayer, hail: hailLayer, strongWinds: windLayer,
};
const TERRAIN_LAYERS: Partial<Record<Terrain, (w: number, h: number) => Layer>> = {
  electric: electricLayer, grassy: grassyLayer, misty: mistyLayer, psychic: psychicLayer,
};

export function FieldScene({ weather, terrain, trickRoom, inverse }: { weather: WeatherKind; terrain: Terrain; trickRoom: boolean; inverse?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const c = canvas?.getContext("2d");
    if (!canvas || !c) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0, h = 0, layers: Layer[] = [];
    const setup = () => {
      const box = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      if (!box.width || !box.height) return;
      w = box.width; h = box.height;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Terrain under the weather: rain and sand fall in front of the ground.
      layers = [TERRAIN_LAYERS[terrain], WEATHER_LAYERS[weather]].filter((f) => !!f).map((f) => f(w, h));
      if (still) { for (let i = 0; i < 120; i++) layers.forEach((l) => l.step(1 / 60, w, h)); frame(2); }
    };
    let t = 0, last = 0, raf = 0, visible = true;
    const frame = (time: number) => {
      c.clearRect(0, 0, w, h);
      for (const l of layers) l.draw(c, w, h, time);
    };
    const loop = (now: number) => {
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now; t += dt;
      for (const l of layers) l.step(dt, w, h);
      frame(t);
      raf = requestAnimationFrame(loop);
    };
    const start = () => { if (!raf && !still && visible) { last = 0; raf = requestAnimationFrame(loop); } };
    const stop = () => { cancelAnimationFrame(raf); raf = 0; };
    const ro = new ResizeObserver(() => { setup(); if (still) frame(2); });
    ro.observe(canvas);
    // Only animate while it's on screen.
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) start(); else stop(); });
    io.observe(canvas);
    setup();
    start();
    return () => { stop(); ro.disconnect(); io.disconnect(); };
  }, [weather, terrain]);

  return (
    <div className={`field-scene w-${weather} t-${terrain}${trickRoom ? " tr" : ""}${inverse ? " inverse" : ""}`}>
      <canvas ref={ref} className="scene-canvas" aria-hidden="true" />
      <span className="scene-label">{[WEATHER_LABEL[weather], TERRAIN_LABEL[terrain], trickRoom ? "Trick Room" : "", inverse ? "⇄ Inverse" : ""].filter(Boolean).join(" · ")}</span>
    </div>
  );
}
