'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/lib/client/i18n';
import TutorialModal from './TutorialModal';

/**
 * WattPeak-style hero: one full-screen moment, minimal text, and a 3D
 * speed-tunnel animation behind it (files rushing through rings toward
 * the viewer). Same dark navy + blue grading as the rest of ShareBridge.
 * The send/receive card and trust list that used to sit here were removed
 * at the owner's direction (2026-12-26); sending and receiving start
 * from the two actions below.
 */
export default function HomeHero() {
  const { t } = useLanguage();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [howOpen, setHowOpen] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let raf = 0;
    let time = 0;
    let running = true;

    const resize = () => {
      const rect = canvas.parentElement?.getBoundingClientRect();
      if (!rect) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.width = Math.max(1, Math.round(rect.width * dpr));
      height = canvas.height = Math.max(1, Math.round(rect.height * dpr));
    };
    resize();
    window.addEventListener('resize', resize);

    const stars = Array.from({ length: 170 }, () => ({
      angle: Math.random() * Math.PI * 2,
      z: Math.random(),
      size: 0.5 + Math.random() * 1.6
    }));
    const files = Array.from({ length: 14 }, () => ({
      angle: Math.random() * Math.PI * 2,
      z: Math.random(),
      rot: Math.random() * Math.PI * 2
    }));

    const draw = () => {
      time += 0.016;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#0B0F17';
      ctx.fillRect(0, 0, width, height);
      const cx = width / dpr > 960 ? width * 0.74 : width / 2;
      const cy = height * 0.58;

      const glow = ctx.createRadialGradient(cx, cy, 4, cx, cy, width * 0.55);
      glow.addColorStop(0, 'rgba(59,130,246,0.34)');
      glow.addColorStop(0.4, 'rgba(37,99,235,0.12)');
      glow.addColorStop(1, 'rgba(11,15,23,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      // Tunnel rings rushing outward.
      for (let ring = 0; ring < 9; ring += 1) {
        const u = (ring / 9 + time * 0.14) % 1;
        const radius = Math.pow(u, 1.8) * width * 0.58;
        ctx.beginPath();
        ctx.ellipse(cx, cy, radius, radius * 0.62, 0, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(96,165,250,${0.42 * (1 - u)})`;
        ctx.lineWidth = (1 + u * 2.4) * dpr;
        ctx.stroke();
      }

      // Star streaks.
      for (const star of stars) {
        star.z -= 0.0045;
        if (star.z <= 0) {
          star.z = 1;
          star.angle = Math.random() * Math.PI * 2;
        }
        const d1 = Math.pow(1 - star.z, 2.2);
        const d2 = Math.pow(1 - Math.max(0, star.z - 0.035), 2.2);
        ctx.strokeStyle = `rgba(191,219,254,${0.25 + d1 * 0.7})`;
        ctx.lineWidth = star.size * dpr * (0.4 + d1);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(star.angle) * d1 * width * 0.75, cy + Math.sin(star.angle) * d1 * height * 0.62);
        ctx.lineTo(cx + Math.cos(star.angle) * d2 * width * 0.75, cy + Math.sin(star.angle) * d2 * height * 0.62);
        ctx.stroke();
      }

      // Files flying through the tunnel.
      for (const file of files) {
        file.z -= 0.0026;
        if (file.z <= 0) {
          file.z = 1;
          file.angle = Math.random() * Math.PI * 2;
        }
        const depth = Math.pow(1 - file.z, 2.1);
        const px = cx + Math.cos(file.angle) * depth * width * 0.62;
        const py = cy + Math.sin(file.angle) * depth * height * 0.52;
        const size = (5 + depth * 44) * dpr;
        const alpha = 0.25 + depth;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(file.rot + time * 0.4);
        ctx.fillStyle = `rgba(59,130,246,${0.6 * alpha})`;
        ctx.shadowColor = 'rgba(59,130,246,0.9)';
        ctx.shadowBlur = 16 * dpr * alpha;
        ctx.beginPath();
        ctx.roundRect(-size / 2, -size / 2, size, size, size * 0.16);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = `rgba(219,234,254,${0.85 * alpha})`;
        ctx.lineWidth = 1.5 * dpr;
        for (let line = 0; line < 3; line += 1) {
          const ly = -size * 0.18 + line * size * 0.2;
          ctx.beginPath();
          ctx.moveTo(-size * 0.3, ly);
          ctx.lineTo(size * 0.3 - (line === 2 ? size * 0.22 : 0), ly);
          ctx.stroke();
        }
        ctx.restore();
      }


      // Desktop right side: orbit-sphere 3D animation (owner reference
      // 2026-12-26) — tilted orbit rings, glowing dots, file cubes
      // travelling the orbits, covering the right half.
      {
        const orbitR = width / dpr > 960 ? Math.min(width * 0.30, height * 0.52) : Math.min(width * 0.46, height * 0.34);
        const tilts = [-0.42, 0.18, 0.85, -1.05];
        tilts.forEach((tilt, i) => {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(tilt + Math.sin(time * 0.28 + i) * 0.07);
          ctx.beginPath();
          ctx.ellipse(0, 0, orbitR * (1 - i * 0.07), orbitR * 0.42, 0, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(96,165,250,${0.5 - i * 0.08})`;
          ctx.lineWidth = 1.4 * dpr;
          ctx.stroke();
          ctx.restore();
        });
        for (let i = 0; i < 46; i += 1) {
          const a = time * (0.55 + (i % 5) * 0.11) + i * 2.399;
          const rr = orbitR * (0.55 + ((i * 37) % 50) / 100);
          const px = cx + Math.cos(a) * rr;
          const py = cy + Math.sin(a) * rr * 0.62;
          ctx.fillStyle = `rgba(191,219,254,${0.35 + ((i * 13) % 60) / 100})`;
          ctx.beginPath();
          ctx.arc(px, py, (1.2 + (i % 3)) * dpr, 0, Math.PI * 2);
          ctx.fill();
        }
        for (let i = 0; i < 9; i += 1) {
          const a = time * 0.72 + i * 0.7;
          const rr = orbitR * (0.72 + (i % 3) * 0.16);
          const px = cx + Math.cos(a) * rr;
          const py = cy + Math.sin(a) * rr * 0.6;
          const size = (20 + (i % 4) * 11) * dpr;
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(Math.sin(time * 0.6 + i) * 0.35);
          ctx.fillStyle = 'rgba(37,99,235,0.88)';
          ctx.shadowColor = 'rgba(59,130,246,0.95)';
          ctx.shadowBlur = 22 * dpr;
          ctx.beginPath();
          ctx.roundRect(-size / 2, -size / 2, size, size, size * 0.2);
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.strokeStyle = 'rgba(219,234,254,0.9)';
          ctx.lineWidth = 1.6 * dpr;
          for (let line = 0; line < 3; line += 1) {
            const lx = -size * 0.22 + line * size * 0.22;
            ctx.beginPath();
            ctx.moveTo(lx, -size * 0.24);
            ctx.lineTo(lx, size * 0.24);
            ctx.stroke();
          }
          ctx.restore();
        }
      }

      if (running && !reduced) raf = requestAnimationFrame(draw);
    };

    const onVisibility = () => {
      if (document.hidden) {
        running = false;
        cancelAnimationFrame(raf);
      } else if (!reduced) {
        running = true;
        raf = requestAnimationFrame(draw);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    // Reduced motion: draw one still frame of the tunnel.
    draw();

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return (
    <section className="tunnelHero">
      <canvas ref={canvasRef} className="tunnelHeroCanvas" aria-hidden="true" />
      <div className="tunnelHeroContent">
        <h1>{t('homeTitle')}</h1>
        <p>{t('homeSubtitle')}</p>
        <div className="tunnelHeroCta">
          <Link className="tunnelHeroSend" href="/send">
            {t('startTransfer')}
          </Link>
          <Link className="tunnelHeroReceive" href="/receive">
            {t('receiveFiles')}
          </Link>
          <button type="button" className="tunnelHeroHow" onClick={() => setHowOpen(true)}>
            {t('howToUse')}
          </button>
        </div>
      </div>
      <TutorialModal isOpen={howOpen} onClose={() => setHowOpen(false)} />
    </section>
  );
}
