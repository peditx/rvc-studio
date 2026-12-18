import React, {useEffect, useRef, useState} from 'react';
import {Activity, Move3d, Radio, Sparkles} from 'lucide-react';
import {useI18n} from '../../i18n/translations';

export type OrbOperationMode = 'standby' | 'processing' | 'realtime';

interface AcousticParticleOrbProps {
  mode: OrbOperationMode;
  onModeChange?: (mode: OrbOperationMode) => void;
  title?: string;
  subtitle?: string;
  compact?: boolean;
  theme?: 'dark' | 'light';
}

interface SpherePoint {
  bx: number;
  by: number;
  bz: number;
  phase: number;
  shell: 'inner' | 'outer';
}

function buildDualShellPoints(outerCount: number, innerCount: number): SpherePoint[] {
  const pts: SpherePoint[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < outerCount; i++) {
    const y = 1 - (i / (outerCount - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;
    pts.push({
      bx: Math.cos(theta) * r,
      by: y,
      bz: Math.sin(theta) * r,
      phase: (i * 0.31) % (Math.PI * 2),
      shell: 'outer',
    });
  }

  for (let i = 0; i < innerCount; i++) {
    const y = 1 - (i / (innerCount - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y)) * 0.62;
    const theta = goldenAngle * i + 1.1;
    pts.push({
      bx: Math.cos(theta) * r,
      by: y * 0.62,
      bz: Math.sin(theta) * r,
      phase: (i * 0.53) % (Math.PI * 2),
      shell: 'inner',
    });
  }

  return pts;
}

export function AcousticParticleOrb({
  mode,
  onModeChange,
  title,
  subtitle,
  compact = false,
  theme = 'dark',
}: AcousticParticleOrbProps) {
  const {tr} = useI18n();
  const resolvedTitle = title ?? tr('Acoustic Spatial Core', 'هسته فضایی آکوستیک');
  const resolvedSubtitle =
    subtitle ??
    tr(
      'Drag to orbit · Click for impulse · Move cursor to sculpt field',
      'برای چرخش بکشید · کلیک برای پالس موج · حرکت نشانگر برای شکل‌دهی میدان'
    );
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const modeRef = useRef<OrbOperationMode>(mode);
  const themeRef = useRef<'dark' | 'light'>(theme);
  const [isInteracting, setIsInteracting] = useState(false);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  const interactionRef = useRef({
    pointerX: 0,
    pointerY: 0,
    targetTiltX: 0,
    targetTiltY: 0,
    tiltX: 0,
    tiltY: 0,
    rotY: 0.48,
    rotX: 0.24,
    velY: 0.0024,
    velX: 0,
    isDragging: false,
    dragDistance: 0,
    lastClientX: 0,
    lastClientY: 0,
    pointerInside: false,
    impulse: 0,
    shockRadius: 0,
    zoomScale: 1,
    targetZoomScale: 1,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const points = compact
      ? buildDualShellPoints(360, 120)
      : buildDualShellPoints(760, 220);

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let animId = 0;
    let t = 0;
    let smoothEnergy = 0.14;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      if (w <= 0 || h <= 0) {
        animId = requestAnimationFrame(render);
        return;
      }

      const st = interactionRef.current;
      const currentMode = modeRef.current;
      const isDark = themeRef.current === 'dark';

      const targetEnergy =
        currentMode === 'processing'
          ? 1.0
          : currentMode === 'realtime'
          ? 0.74
          : 0.14;

      smoothEnergy += (targetEnergy - smoothEnergy) * 0.065;
      st.impulse *= 0.92;
      if (st.shockRadius > 0) {
        st.shockRadius += 0.045;
        if (st.shockRadius > 1.8) st.shockRadius = 0;
      }
      st.zoomScale += (st.targetZoomScale - st.zoomScale) * 0.1;

      const energy = Math.min(1.4, smoothEnergy + st.impulse * 0.65);

      if (!reducedMotion) {
        t += 0.015 + energy * 0.022;
        if (!st.isDragging) {
          const baseSpin =
            currentMode === 'processing'
              ? 0.0086
              : currentMode === 'realtime'
              ? 0.0056
              : 0.0021;
          st.velY += (baseSpin - st.velY) * 0.04;
          st.velX *= 0.93;
          st.rotY += st.velY;
          st.rotX += st.velX;
        }
      }

      st.tiltX += (st.targetTiltX - st.tiltX) * 0.085;
      st.tiltY += (st.targetTiltY - st.tiltY) * 0.085;

      ctx.clearRect(0, 0, w, h);

      const cx = w / 2;
      const cy = h / 2;
      const baseRadius = Math.min(w, h) * (compact ? 0.33 : 0.34) * st.zoomScale;

      // Neutral carbon / subtle signal vermilion studio luminescence (zero blue/yellow)
      const glow = ctx.createRadialGradient(
        cx,
        cy,
        baseRadius * 0.06,
        cx,
        cy,
        baseRadius * 1.48
      );
      if (isDark) {
        glow.addColorStop(
          0,
          `rgba(220, 68, 51, ${(0.04 + energy * 0.14).toFixed(3)})`
        );
        glow.addColorStop(0.5, 'rgba(255, 255, 255, 0.025)');
        glow.addColorStop(1, 'rgba(7, 7, 9, 0)');
      } else {
        glow.addColorStop(
          0,
          `rgba(220, 68, 51, ${(0.05 + energy * 0.10).toFixed(3)})`
        );
        glow.addColorStop(1, 'rgba(243, 243, 242, 0)');
      }
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      // Precision instrument calibration ring
      const outerRingR = baseRadius * 1.28;
      ctx.strokeStyle = isDark
        ? `rgba(244, 244, 245, ${(0.07 + energy * 0.07).toFixed(3)})`
        : `rgba(24, 24, 27, ${(0.09 + energy * 0.07).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius * 1.16, 0, Math.PI * 2);
      ctx.stroke();

      // Rotating azimuth dial ticks
      const tickCount = compact ? 36 : 60;
      for (let s = 0; s < tickCount; s++) {
        const angle = (s / tickCount) * Math.PI * 2 + t * 0.1;
        const isMajor = s % 5 === 0;
        const harmonicLift =
          energy > 0.28
            ? Math.max(0, Math.sin(angle * 4 - t * 3.5)) * (energy * (compact ? 4 : 7))
            : 0;
        const len = (isMajor ? 6 : 2.5) + harmonicLift;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(angle) * outerRingR, cy + Math.sin(angle) * outerRingR);
        ctx.lineTo(
          cx + Math.cos(angle) * (outerRingR + len),
          cy + Math.sin(angle) * (outerRingR + len)
        );
        ctx.strokeStyle = isMajor
          ? `rgba(220, 68, 51, ${(0.38 + energy * 0.45).toFixed(3)})`
          : isDark
          ? `rgba(161, 161, 170, ${(0.18 + energy * 0.16).toFixed(3)})`
          : `rgba(82, 82, 91, ${(0.20 + energy * 0.16).toFixed(3)})`;
        ctx.stroke();
      }

      // Click impulse shockwave ring
      if (st.shockRadius > 0) {
        const shockAlpha = Math.max(0, 1 - st.shockRadius / 1.8) * 0.55;
        ctx.beginPath();
        ctx.arc(cx, cy, baseRadius * (0.5 + st.shockRadius * 0.65), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(220, 68, 51, ${shockAlpha.toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      const totalRotY = st.rotY + st.tiltX * 0.48;
      const totalRotX = st.rotX + st.tiltY * 0.48;
      const cosY = Math.cos(totalRotY);
      const sinY = Math.sin(totalRotY);
      const cosX = Math.cos(totalRotX);
      const sinX = Math.sin(totalRotX);

      const innerCosY = Math.cos(-totalRotY * 1.45);
      const innerSinY = Math.sin(-totalRotY * 1.45);

      const projected: Array<{
        sx: number;
        sy: number;
        z: number;
        depth: number;
        size: number;
        heat: number;
        shell: 'inner' | 'outer';
      }> = [];

      const focal = baseRadius * 3.2;

      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        const isInner = p.shell === 'inner';

        const waveA = Math.sin(p.by * 5.6 + t * 2.5 + p.phase * 0.45);
        const waveB = Math.cos(p.bx * 4.8 - t * 2.0 + p.bz * 3.4);
        const breath = Math.sin(t * 1.25 + p.phase * 0.25) * 0.022;
        const amp = isInner ? 0.06 + energy * 0.22 : 0.035 + energy * 0.16;
        const disp = 1 + breath + (waveA * 0.58 + waveB * 0.42) * amp;

        const x = p.bx * disp;
        const y = p.by * disp;
        const z = p.bz * disp;

        const cY = isInner ? innerCosY : cosY;
        const sY = isInner ? innerSinY : sinY;

        const x1 = x * cY - z * sY;
        const z1 = x * sY + z * cY;
        const y2 = y * cosX - z1 * sinX;
        const z2 = y * sinX + z1 * cosX;

        const scale = focal / (focal - z2 * baseRadius);
        let sx = cx + x1 * baseRadius * scale;
        let sy = cy + y2 * baseRadius * scale;

        let heat = Math.max(0, (disp - 1) * 4.5);

        if (st.pointerInside) {
          const dx = sx - st.pointerX;
          const dy = sy - st.pointerY;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const fieldR = baseRadius * 0.78;
          if (dist < fieldR && dist > 0.001) {
            const falloff = 1 - dist / fieldR;
            const push = falloff * falloff * (14 + energy * 10);
            sx += (dx / dist) * push;
            sy += (dy / dist) * push;
            heat = Math.min(1, heat + falloff * 0.95);
          }
        }

        const depthNorm = Math.max(0.08, Math.min(1, (z2 + 1.25) / 2.5));
        const baseDot = isInner ? 0.85 : 1.05;
        const size = (baseDot + depthNorm * 1.55) * (1 + energy * 0.18);

        projected.push({
          sx,
          sy,
          z: z2,
          depth: depthNorm,
          size,
          heat: Math.min(1, heat),
          shell: p.shell,
        });
      }

      projected.sort((a, b) => a.z - b.z);

      // Subtle geodesic links between active front particles
      if (energy > 0.25) {
        ctx.lineWidth = 0.65;
        const startIdx = Math.max(0, projected.length - (compact ? 60 : 110));
        for (let i = startIdx; i < projected.length - 1; i += 2) {
          const a = projected[i];
          const b = projected[i + 1];
          const d2 = (a.sx - b.sx) ** 2 + (a.sy - b.sy) ** 2;
          if (d2 < 840) {
            ctx.strokeStyle = `rgba(220, 68, 51, ${(0.08 + energy * 0.16).toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.sx, a.sy);
            ctx.lineTo(b.sx, b.sy);
            ctx.stroke();
          }
        }
      }

      for (let i = 0; i < projected.length; i++) {
        const pt = projected[i];
        const alpha = (0.14 + pt.depth * 0.82).toFixed(3);
        const signalMix =
          pt.shell === 'inner'
            ? Math.min(1, 0.42 + pt.heat * 0.58)
            : Math.min(1, pt.heat * 0.65 + energy * 0.44 * pt.depth);

        if (isDark) {
          // Pure brushed silver (#D4D4D8 -> 212,212,216) transitioning to Signal Vermilion (#E04D3B -> 224,77,59)
          const r = Math.round(212 + (224 - 212) * signalMix);
          const g = Math.round(212 + (77 - 212) * signalMix);
          const b = Math.round(216 + (59 - 216) * signalMix);
          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
        } else {
          // Charcoal graphite (#27272A -> 39,39,42) transitioning to Signal Vermilion (#DC4433 -> 220,68,51)
          const r = Math.round(39 + (220 - 39) * signalMix);
          const g = Math.round(39 + (68 - 39) * signalMix);
          const b = Math.round(42 + (51 - 42) * signalMix);
          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
        }

        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, pt.size, 0, Math.PI * 2);
        ctx.fill();
      }

      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(animId);
      ro.disconnect();
    };
  }, [compact]);

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const st = interactionRef.current;

    st.pointerInside = true;
    st.pointerX = x;
    st.pointerY = y;
    st.targetTiltX = ((x - rect.width / 2) / (rect.width / 2)) * 0.9;
    st.targetTiltY = ((y - rect.height / 2) / (rect.height / 2)) * 0.9;

    if (st.isDragging) {
      const dx = e.clientX - st.lastClientX;
      const dy = e.clientY - st.lastClientY;
      st.dragDistance += Math.abs(dx) + Math.abs(dy);
      st.rotY += dx * 0.009;
      st.rotX += dy * 0.009;
      st.velY = dx * 0.0042;
      st.velX = dy * 0.0042;
      st.impulse = Math.min(1, st.impulse + 0.06);
      st.lastClientX = e.clientX;
      st.lastClientY = e.clientY;
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const st = interactionRef.current;
    st.isDragging = true;
    st.dragDistance = 0;
    st.lastClientX = e.clientX;
    st.lastClientY = e.clientY;
    setIsInteracting(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const st = interactionRef.current;
    st.isDragging = false;
    setIsInteracting(false);
    if (st.dragDistance < 6) {
      st.impulse = 1.0;
      st.shockRadius = 0.05;
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handlePointerLeave = () => {
    const st = interactionRef.current;
    st.pointerInside = false;
    st.isDragging = false;
    st.targetTiltX = 0;
    st.targetTiltY = 0;
    setIsInteracting(false);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const st = interactionRef.current;
    const delta = e.deltaY > 0 ? -0.06 : 0.06;
    st.targetZoomScale = Math.max(0.82, Math.min(1.24, st.targetZoomScale + delta));
    st.impulse = Math.min(1, st.impulse + 0.35);
  };

  return (
    <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] overflow-hidden">
      <div className="px-4 py-3 border-b border-zinc-200 dark:border-[#1E1E24] flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Move3d className="w-4 h-4 text-[#DC4433] shrink-0" />
            <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
              {resolvedTitle}
            </h3>
          </div>
          <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
            {resolvedSubtitle}
          </p>
        </div>

        {onModeChange ? (
          <div
            role="group"
            aria-label={tr('Orb Activity Mode', 'حالت فعالیت کره')}
            className="inline-flex p-0.5 rounded-md bg-zinc-100 dark:bg-[#09090B] border border-zinc-200 dark:border-[#222228] shrink-0"
          >
            <button
              type="button"
              onClick={() => onModeChange('standby')}
              className={`h-7 px-2.5 inline-flex items-center gap-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                mode === 'standby'
                  ? 'bg-white dark:bg-[#1D1D22] text-zinc-900 dark:text-zinc-100'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <span>{tr('Standby', 'آماده‌باش')}</span>
            </button>
            <button
              type="button"
              onClick={() => onModeChange('processing')}
              className={`h-7 px-2.5 inline-flex items-center gap-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                mode === 'processing'
                  ? 'bg-[#DC4433] text-white font-semibold'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              <span>{tr('Active Harmonic', 'هارمونیک فعال')}</span>
            </button>
            <button
              type="button"
              onClick={() => onModeChange('realtime')}
              className={`h-7 px-2.5 inline-flex items-center gap-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                mode === 'realtime'
                  ? 'bg-[#DC4433] text-white font-semibold'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <Radio className="w-3 h-3" />
              <span>{tr('Live Stream', 'استریم زنده')}</span>
            </button>
          </div>
        ) : null}
      </div>

      <div
        className={`relative w-full ${
          compact ? 'h-48' : 'h-72 sm:h-80'
        } bg-[#F5F5F4] dark:bg-[#070709]`}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-35 dark:opacity-25"
          style={{
            backgroundImage:
              'radial-gradient(circle at center, rgba(220,68,51,0.06) 0%, transparent 58%), linear-gradient(to right, rgba(161,161,170,0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(161,161,170,0.08) 1px, transparent 1px)',
            backgroundSize: '100% 100%, 28px 28px, 28px 28px',
          }}
        />

        <canvas
          ref={canvasRef}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerLeave}
          onWheel={handleWheel}
          className={`relative z-10 w-full h-full touch-none select-none ${
            isInteracting ? 'cursor-grabbing' : 'cursor-grab'
          }`}
          aria-label={tr(
            'Interactive 3D dual-shell particle orb responding to pointer gestures and audio operations',
            'کره نقطه‌ای سه‌بعدی تعاملی پاسخگو به حرکات نشانگر و عملیات صوتی'
          )}
        />

        <div className="pointer-events-none absolute bottom-3 left-4 right-4 z-20 flex items-center justify-between text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <Activity className="w-3 h-3 text-[#DC4433]" />
            <span>
              {mode === 'processing'
                ? tr('Active Harmonic Synthesis', 'سنتز هارمونیک فعال')
                : mode === 'realtime'
                ? tr('Live Acoustic Stream', 'جریان زنده آکوستیک')
                : tr('Standby Equilibrium', 'تعادل آماده‌باش')}
            </span>
          </span>
          <span>
            {compact ? '480' : '980'} {tr('pts · 3D Spatial', 'نقطه · سه‌بعدی')}
          </span>
        </div>
      </div>
    </div>
  );
}
