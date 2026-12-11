import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { fitTextToBox } from "../FitText";
import { MOMENT_DURATION_MS, type PitsideMoment } from "./pitsideMoments";
import { PitsideName } from "./PitsideName";
import type { ThemeDefinition } from "../../../shared/theme";
import raysUrl from "./pitside-rays.png";

/** The event words, as the on-air theme's event card says them (Theme → Event card). */
export type PitsideEventWords = { towel: string; base: string; winner: string };

/**
 * Animation quality. best: everything, for a laptop. normal: confetti at half resolution with fewer pieces and no
 * blurred shadows, for TV sticks. low: no confetti, rays, wind, paint drops or waving flag, for the weakest TVs.
 */
export type PitsideEffects = "best" | "normal" | "low";

export const DEFAULT_EVENT_WORDS: PitsideEventWords = { towel: "TOWEL", base: "BASE!", winner: "WINNER" };

/** The theme's towel (its "concede" card), base and winner text; the pit TV keeps its own font and colours. */
export function eventWordsFromTheme(theme: Pick<ThemeDefinition, "teamEventOverlay"> | null | undefined): PitsideEventWords {
  if (!theme) return DEFAULT_EVENT_WORDS;
  const { concede, base, winner } = theme.teamEventOverlay;
  return {
    towel: concede.text.trim() || DEFAULT_EVENT_WORDS.towel,
    base: base.text.trim() || DEFAULT_EVENT_WORDS.base,
    winner: winner.text.trim() || DEFAULT_EVENT_WORDS.winner
  };
}

type Props = {
  moment: PitsideMoment;
  leftColor: string;
  rightColor: string;
  logoUrl: (assetId: string | null) => string | null;
  words?: PitsideEventWords;
  effects?: PitsideEffects;
};

/** One full-screen moment, ported from docs/mockups/pitside.html. Keyed by moment id, so each one starts fresh. */
export function PitsideMomentLayer({ moment, leftColor, rightColor, logoUrl, words = DEFAULT_EVENT_WORDS, effects = "best" }: Props) {
  const side = moment.kind === "timeout" ? "left" : moment.side;
  const color = side === "left" ? leftColor : rightColor;
  const style = {
    "--c": color,
    "--hx": side === "left" ? "500px" : "1420px",
    "--dur": `${MOMENT_DURATION_MS[moment.kind]}ms`,
    "--dir": side === "left" ? 1 : -1
  } as CSSProperties;
  const className = `pitside-fx is-${moment.kind} is-${side} fx-${effects}`;
  const low = effects === "low";

  if (moment.kind === "timeout") {
    return (
      <div className={className} style={style}>
        <div className="pitside-fx-dim" />
        <div className="pitside-fx-band">
          <div className="pitside-fx-big">TIMEOUT</div>
        </div>
      </div>
    );
  }

  const logo = logoUrl(moment.team.logoAssetId);
  const team = <PitsideName className="pitside-fx-team" text={moment.team.name} minScale={0.6} preferTwoLines />;

  if (moment.kind === "base") {
    return (
      <div className={className} style={style}>
        <div className="pitside-fx-wash" />
        <div className="pitside-fx-content">
          <Splat color={color} bare={low} />
          <div className="pitside-fx-ring" />
          <div className="pitside-fx-ring is-second" />
          <div className="pitside-fx-hero">
            <HeroLogo url={logo} name={moment.team.name} />
          </div>
          <Words>
            <EventWord text={words.base} />
            {team}
          </Words>
        </div>
        <div className="pitside-fx-ball" />
      </div>
    );
  }

  if (moment.kind !== "winner") {
    const letters = [...words.towel];
    return (
      <div className={className} style={style}>
        <div className="pitside-fx-wash" />
        {low ? null : <div className="pitside-fx-wind">
          {Array.from({ length: 9 }, (_, i) => (
            <i
              key={i}
              style={{ top: 90 + i * 105 + (i % 2) * 30, width: 260 + (i % 3) * 140, "--t": `${0.8 + (i % 4) * 0.15}s`, "--d": `${0.15 + i * 0.11}s` } as CSSProperties}
            />
          ))}
        </div>}
        <div className="pitside-fx-content">
          <div className="pitside-fx-hero">
            <FlagHand color={color} logo={logo} name={moment.team.name} mirrored={side === "right"} still={low} />
          </div>
          <Words>
            <EventWord text={words.towel}>
              {letters.map((letter, i) => (
                // The word blows in from the flag's side.
                <span key={i} className="pitside-fx-letter" style={{ "--i": side === "left" ? i : letters.length - 1 - i } as CSSProperties}>
                  {letter === " " ? "\u00a0" : letter}
                </span>
              ))}
            </EventWord>
            {team}
          </Words>
        </div>
      </div>
    );
  }

  return (
    <div className={className} style={style}>
      <div className="pitside-fx-wash" />
      {/* A small image the TV turns as it is, instead of a screen-sized gradient it has to draw first. */}
      {low ? null : <img className="pitside-fx-rays" src={raysUrl} alt="" />}
      <div className="pitside-fx-flash" />
      <div className="pitside-fx-content">
        <div className="pitside-fx-hero">
          <HeroLogo url={logo} name={moment.team.name} />
        </div>
        <Words>
          <EventWord text={words.winner} />
          {team}
          <div className="pitside-fx-final">
            <small>FINAL</small>
            {moment.final[0]}–{moment.final[1]}
          </div>
        </Words>
      </div>
      {low ? null : <Confetti color={color} level={CONFETTI[effects]} />}
    </div>
  );
}

/** The event word at its full size, shrunk only when the theme's word is too wide for the column. */
function EventWord({ text, children }: { text: string; children?: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Measured with the towel's letters at rest: mid blow-in they stick out toward the flag, and on the right side that
    // reads as a wider word, so it came out smaller than on the left.
    element.classList.add("is-measuring");
    fitTextToBox(element, 0.3, false);
    element.classList.remove("is-measuring");
  }, [text]);
  return (
    <div className="pitside-fx-big">
      <span ref={ref} className="pitside-fx-word">
        {children ?? text}
      </span>
    </div>
  );
}

/** The words column: 840 px on the half away from the team's visual, vertically centred. */
function Words({ children }: { children: ReactNode }) {
  return <div className="pitside-fx-words">{children}</div>;
}

function HeroLogo({ url, name }: { url: string | null; name: string }) {
  if (url) return <img src={url} alt="" />;
  return (
    <svg viewBox="0 0 200 200" aria-hidden>
      <circle cx="100" cy="100" r="92" fill="#1c2027" stroke="#ffffff55" strokeWidth="8" />
      <text x="100" y="128" textAnchor="middle" fontFamily="Bebas Neue" fontSize="96" fill="#fff">
        {name.trim().slice(0, 2).toUpperCase()}
      </text>
    </svg>
  );
}

/** A paintball splat: a lumpy blob with spikes, flung droplets and drips. A fresh random shape each hit. */
function Splat({ color, bare }: { color: string; bare: boolean }) {
  const shape = useMemo(() => {
    const rnd = Math.random;
    const cx = 600;
    const cy = 600;
    const n = 34;
    const points = Array.from({ length: n }, (_, i) => {
      const angle = (i / n) * Math.PI * 2 + rnd() * 0.08;
      const radius = i % 4 === 1 ? 420 + rnd() * 110 : 300 + rnd() * 60;
      return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius * 0.92];
    });
    const mid = (p: number[], q: number[]) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    let path = `M${mid(points[n - 1], points[0]).join(" ")}`;
    points.forEach((point, i) => {
      path += ` Q${point.join(" ")} ${mid(point, points[(i + 1) % n]).join(" ")}`;
    });
    const drops = Array.from({ length: 16 }, () => {
      const angle = rnd() * Math.PI * 2;
      const distance = 470 + rnd() * 110;
      return { x: cx + Math.cos(angle) * distance, y: cy + Math.sin(angle) * distance, r: 8 + rnd() * 26, delay: rnd() * 0.12 };
    });
    const drips = Array.from({ length: 5 }, (_, i) => {
      const width = 26 + rnd() * 26;
      return { x: cx - 230 + i * 115 + rnd() * 40, width, length: 140 + rnd() * 240, delay: rnd() * 0.3 };
    });
    return { path, drops, drips };
  }, []);

  return (
    <div className="pitside-fx-splat">
      <svg viewBox="0 0 1200 1200" aria-hidden>
        <g className="pitside-fx-blob">
          <path d={shape.path} fill={color} />
          <path d={shape.path} fill="#fff" opacity=".16" transform="translate(250 230) scale(.55)" />
        </g>
        {bare ? null : shape.drips.map((drip, i) => (
          <rect key={`drip-${i}`} className="pitside-fx-drip" style={{ "--d": `${drip.delay}s` } as CSSProperties} x={drip.x} y={830} width={drip.width} height={drip.length} rx={drip.width / 2} fill={color} />
        ))}
        {bare ? null : shape.drops.map((drop, i) => (
          <circle key={`drop-${i}`} className="pitside-fx-drop" style={{ "--d": `${drop.delay}s` } as CSSProperties} cx={drop.x} cy={drop.y} r={drop.r} fill={color} />
        ))}
      </svg>
    </div>
  );
}

const FLAG_A = "M11 -1000 C160 -1040 300 -960 450 -1000 C500 -1013 550 -1006 600 -995 L600 -640 C550 -651 500 -658 450 -645 C300 -605 160 -685 11 -640 Z";
const FLAG_B = "M11 -1000 C160 -960 300 -1040 450 -1000 C500 -987 550 -990 600 -1006 L600 -652 C550 -636 500 -632 450 -645 C300 -685 160 -605 11 -640 Z";

/** A gloved hand in a team-colour sleeve rises from the bottom edge and waves a white flag carrying the team's logo. */
function FlagHand({ color, logo, name, mirrored, still }: { color: string; logo: string | null; name: string; mirrored: boolean; still: boolean }) {
  const inked = useInkBox(logo);
  return (
    <svg viewBox="0 0 900 1080" aria-hidden>
      <defs>
        <linearGradient id="pitside-folds" x1="0" x2="1" y1="0" y2="0" spreadMethod="repeat">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset=".5" stopColor="#d9dad6" />
          <stop offset="1" stopColor="#ffffff" />
          {still ? null : <animateTransform attributeName="gradientTransform" type="translate" from="0 0" to="1 0" dur=".9s" repeatCount="indefinite" />}
        </linearGradient>
      </defs>
      <g transform="translate(230 1190)">
        <g>
          {still ? null : <animateTransform attributeName="transform" type="rotate" values="-15;9;-15" dur="1.1s" calcMode="spline" keySplines=".45 0 .55 1;.45 0 .55 1" repeatCount="indefinite" />}
          <rect x="-11" y="-1010" width="22" height="660" rx="11" fill="#c9cbd0" />
          <circle cx="0" cy="-1016" r="20" fill="#e9eaee" />
          <g className="pitside-fx-cloth">
            <path d={FLAG_A} fill="url(#pitside-folds)" stroke="rgba(0,0,0,.08)" strokeWidth="2">
              {still ? null : <animate attributeName="d" values={`${FLAG_A};${FLAG_B};${FLAG_A}`} dur=".9s" repeatCount="indefinite" />}
            </path>
            {/* Un-mirrored on the right so text in a logo still reads. */}
            <g transform={mirrored ? "translate(610 0) scale(-1 1)" : undefined}>
              <g>
                {still ? null : <animateTransform attributeName="transform" type="translate" values="0 -8;0 10;0 -8" dur=".9s" repeatCount="indefinite" />}
                {logo && inked ? (
                  // Fit the logo's visible part, not its file: many logos carry a wide transparent margin.
                  <svg x="105" y="-960" width="400" height="280" viewBox={`${inked.x} ${inked.y} ${inked.w} ${inked.h}`}>
                    <image href={logo} width={inked.width} height={inked.height} />
                  </svg>
                ) : logo ? (
                  <image href={logo} x="105" y="-960" width="400" height="280" preserveAspectRatio="xMidYMid meet" />
                ) : (
                  <text x="305" y="-780" textAnchor="middle" fontFamily="Bebas Neue" fontSize="120" fill="#2f3238">
                    {name.trim().slice(0, 2).toUpperCase()}
                  </text>
                )}
              </g>
            </g>
          </g>
          <rect x="-78" y="-440" width="156" height="520" rx="64" fill={color} />
          <rect x="30" y="-440" width="48" height="520" rx="24" fill="rgba(0,0,0,.18)" />
          <rect x="-78" y="-330" width="156" height="26" fill="rgba(255,255,255,.85)" />
          <rect x="-90" y="-470" width="180" height="60" rx="22" fill="#1c1d21" />
          <rect x="-96" y="-575" width="192" height="180" rx="62" fill="#24262b" />
          {[0, 1, 2, 3].map((k) => (
            <rect key={k} x="-104" y={-548 + k * 40} width="122" height="36" rx="18" fill="#2f3238" stroke="#18191c" strokeWidth="3" />
          ))}
          <ellipse cx="-12" cy="-568" rx="58" ry="30" fill="#2f3238" stroke="#18191c" strokeWidth="3" transform="rotate(-12 -12 -568)" />
        </g>
      </g>
    </svg>
  );
}

type Particle = { x: number; y: number; vx: number; vy: number; g: number; life: number; decay: number; c: string; spark?: boolean; w?: number; h?: number; r?: number; vr?: number };

type ConfettiLevel = { scale: number; perFrame: number; burst: number; squareSparks: boolean };

/** Normal: a half-resolution canvas stretched to fit, half the pieces and square sparks, so a TV stick keeps up. */
const CONFETTI: Record<Exclude<PitsideEffects, "low">, ConfettiLevel> = {
  // Three-quarter resolution: drawing a full-size canvas each frame cost a TV stick about 10 fps.
  best: { scale: 0.75, perFrame: 3, burst: 50, squareSparks: false },
  normal: { scale: 0.5, perFrame: 2, burst: 40, squareSparks: true }
};

/** Confetti and firework bursts for the winner, on one canvas, for about 2.6 s. */
function Confetti({ color, level }: { color: string; level: ConfettiLevel }) {
  const { scale, perFrame, burst: burstSize, squareSparks } = level;
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const context = ref.current?.getContext("2d");
    if (!context || typeof requestAnimationFrame === "undefined") return;
    const palette = [color, "#ffffff", "#f5c542", "#ffffff"];
    const start = performance.now();
    const emitUntil = start + 2600;
    let nextBurst = start + 250;
    let parts: Particle[] = [];
    let frame = 0;

    const burst = (x: number, y: number) => {
      const count = burstSize;
      for (let i = 0; i < count; i += 1) {
        const angle = (Math.PI * 2 * i) / count;
        const speed = 7 + Math.random() * 6;
        parts.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, g: 0.12, life: 1, decay: 0.016 + Math.random() * 0.01, spark: true, c: palette[i % palette.length] });
      }
    };
    const loop = (now: number) => {
      if (now < emitUntil) {
        for (let i = 0; i < perFrame; i += 1) {
          parts.push({
            x: Math.random() * 1920, y: -20, vx: (Math.random() - 0.5) * 4, vy: 4 + Math.random() * 5, g: 0.08, life: 1, decay: 0.004,
            w: 14 + Math.random() * 12, h: 8 + Math.random() * 8, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, c: palette[Math.floor(Math.random() * palette.length)]
          });
        }
        if (now > nextBurst) {
          burst(300 + Math.random() * 1320, 140 + Math.random() * 320);
          nextBurst = now + 420 + Math.random() * 300;
        }
      }
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, 1920 * scale, 1080 * scale);
      parts = parts.filter((p) => p.life > 0 && p.y < 1120);
      for (const p of parts) {
        p.vy += p.g;
        p.x += p.vx;
        p.y += p.vy;
        p.life -= p.decay;
        context.globalAlpha = Math.max(0, Math.min(1, p.life * 1.5));
        context.fillStyle = p.c;
        if (p.spark) {
          p.vx *= 0.97;
          p.vy *= 0.97;
          context.setTransform(scale, 0, 0, scale, 0, 0);
          if (squareSparks) {
            context.fillRect(p.x - 4, p.y - 4, 8, 8);
          } else {
            context.beginPath();
            context.arc(p.x, p.y, 5, 0, Math.PI * 2);
            context.fill();
          }
        } else {
          p.r = (p.r ?? 0) + (p.vr ?? 0);
          // One setTransform instead of save/translate/rotate/restore per piece.
          const cos = Math.cos(p.r) * scale;
          const sin = Math.sin(p.r) * scale;
          context.setTransform(cos, sin, -sin, cos, p.x * scale, p.y * scale);
          context.fillRect(-(p.w ?? 0) / 2, -(p.h ?? 0) / 2, p.w ?? 0, Math.abs(Math.cos(p.r * 2)) * (p.h ?? 0) + 2);
        }
      }
      context.globalAlpha = 1;
      frame = parts.length || now < emitUntil ? requestAnimationFrame(loop) : 0;
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [color, scale, perFrame, burstSize, squareSparks]);

  return <canvas ref={ref} className="pitside-fx-confetti" width={1920 * scale} height={1080 * scale} />;
}

type InkBox = { x: number; y: number; w: number; h: number; width: number; height: number };

/** The visible (non-transparent) part of an image, in its own pixels; null until loaded or when it can't be read. */
function useInkBox(url: string | null) {
  const [box, setBox] = useState<InkBox | null>(null);
  useEffect(() => {
    setBox(null);
    if (!url) return;
    let current = true;
    const image = new Image();
    image.onload = () => {
      if (current) setBox(inkBoxOf(image));
    };
    image.src = url;
    return () => {
      current = false;
    };
  }, [url]);
  return box;
}

function inkBoxOf(image: HTMLImageElement): InkBox | null {
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!width || !height) return null;
  // A small copy is plenty to find the edges.
  const scale = Math.min(1, 200 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(image, 0, 0, w, h);
  let bounds: ReturnType<typeof opaqueBounds>;
  try {
    bounds = opaqueBounds(context.getImageData(0, 0, w, h).data, w, h);
  } catch {
    return null; // A cross-origin image can't be read; the whole file is used instead.
  }
  if (!bounds) return null;
  return { x: bounds.x / scale, y: bounds.y / scale, w: bounds.w / scale, h: bounds.h / scale, width, height };
}

/** The bounding box of the pixels that aren't (nearly) transparent, in RGBA pixel data; null for a blank image. */
export function opaqueBounds(data: ArrayLike<number>, width: number, height: number, minAlpha = 16) {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] < minAlpha) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}
