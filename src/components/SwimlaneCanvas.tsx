import React, { useEffect, useRef, useMemo, useState } from 'react';
import { AuthorInfo, MetricMode, SortMode, TimelineData, ViewMode } from '../types';
import { getAuthorColor, getInitials, hexToRgba, lightenHex } from '../utils/colors';

interface SwimlaneCanvasProps {
  data: TimelineData;
  progress: number; // 0..1
  viewMode: ViewMode;
  metricMode: MetricMode;
  sortMode: SortMode;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
}

export const TIMELINE_PHASE_END = 0.8;
const CURVE_BINS = 180;

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function easeOutQuart(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 4);
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}.${m}.${day}`;
}

function formatMonth(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString();
}

function drawAvatar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  author: AuthorInfo,
  color: string,
  active: boolean,
  energy: number,
  img?: HTMLImageElement
) {
  // Luminous halo when actively committing
  if (energy > 0.08) {
    const halo = ctx.createRadialGradient(x, y, r * 0.8, x, y, r + 6 + energy * 10);
    halo.addColorStop(0, hexToRgba(color, 0.55 * energy));
    halo.addColorStop(1, hexToRgba(color, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y, r + 6 + energy * 10, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.closePath();

  if (img && img.complete && img.naturalWidth > 0) {
    ctx.save();
    ctx.clip();
    ctx.globalAlpha = active ? 1 : 0.35;
    ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
    ctx.restore();
  } else {
    ctx.fillStyle = active ? hexToRgba(color, 0.24) : 'rgba(30, 41, 59, 0.45)';
    ctx.fill();
    ctx.fillStyle = active ? '#f8fafc' : '#64748b';
    ctx.font = `600 ${Math.max(9, Math.floor(r * 0.78))}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(getInitials(author.name), x, y + 0.5);
  }

  ctx.lineWidth = active ? 1.8 + energy * 0.8 : 1;
  ctx.strokeStyle = active ? (energy > 0.25 ? lightenHex(color, 0.25) : color) : 'rgba(148, 163, 184, 0.2)';
  ctx.stroke();
  ctx.restore();
}

export const SwimlaneCanvas: React.FC<SwimlaneCanvasProps> = ({
  data,
  progress,
  viewMode,
  metricMode,
  sortMode,
  canvasRef,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const avatarImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [, setAvatarTick] = useState(0);

  // Preload GitHub avatars with CORS anonymous so canvas video export is never tainted
  useEffect(() => {
    const map = new Map<string, HTMLImageElement>();
    avatarImagesRef.current = map;

    data.authors.forEach((a) => {
      if (!a.avatarUrl) return;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        map.set(a.id, img);
        setAvatarTick((t) => t + 1);
      };
      img.src = a.avatarUrl;
    });
  }, [data]);

  const sortedAuthors = useMemo(() => {
    const list = [...data.authors];
    if (sortMode === 'firstCommit') {
      list.sort((a, b) => a.firstCommitAt - b.firstCommitAt);
    } else {
      list.sort((a, b) =>
        metricMode === 'commits' ? b.totalCommits - a.totalCommits : b.totalLines - a.totalLines
      );
    }
    return list;
  }, [data.authors, sortMode, metricMode]);

  const authorMeta = useMemo(() => {
    const colorMap = new Map<string, string>();
    const rowMap = new Map<string, number>();
    sortedAuthors.forEach((a, idx) => {
      colorMap.set(a.id, getAuthorColor(idx));
      rowMap.set(a.id, idx);
    });
    return { colorMap, rowMap };
  }, [sortedAuthors]);

  // Precompute Gaussian-smoothed density waveform per author + global sparkline
  const curves = useMemo(() => {
    const span = Math.max(1, data.endTime - data.startTime);
    const rawByAuthor = new Map<string, Float64Array>();
    const globalRaw = new Float64Array(CURVE_BINS);

    data.authors.forEach((a) => {
      rawByAuthor.set(a.id, new Float64Array(CURVE_BINS));
    });

    for (const c of data.commits) {
      const bin = Math.min(
        CURVE_BINS - 1,
        Math.max(0, Math.floor(((c.t - data.startTime) / span) * (CURVE_BINS - 1)))
      );
      const val =
        metricMode === 'commits'
          ? c.c ?? 1
          : Math.log10(c.add + c.del + 1) * Math.sqrt(c.add + c.del + 1);
      const arr = rawByAuthor.get(c.a);
      if (arr) arr[bin] += val;
      globalRaw[bin] += metricMode === 'commits' ? c.c ?? 1 : Math.min(3000, c.add + c.del);
    }

    // Smooth with a small Gaussian kernel (sigma = 1.6 bins) for silky mountain ridges
    const kernel = [0.06, 0.16, 0.28, 0.36, 0.28, 0.16, 0.06];
    const halfK = 3;

    const smoothArray = (src: Float64Array) => {
      const out = new Float64Array(CURVE_BINS);
      for (let i = 0; i < CURVE_BINS; i++) {
        let sum = 0;
        let wSum = 0;
        for (let k = -halfK; k <= halfK; k++) {
          const j = i + k;
          if (j >= 0 && j < CURVE_BINS) {
            const w = kernel[k + halfK];
            sum += src[j] * w;
            wSum += w;
          }
        }
        out[i] = wSum > 0 ? sum / wSum : 0;
      }
      return out;
    };

    const smoothedByAuthor = new Map<string, Float64Array>();
    let globalPeak = 1e-6;

    rawByAuthor.forEach((raw, id) => {
      const sm = smoothArray(raw);
      // Apply gentle power compression so smaller contributors remain clearly visible
      for (let i = 0; i < CURVE_BINS; i++) {
        sm[i] = Math.pow(sm[i], 0.72);
        if (sm[i] > globalPeak) globalPeak = sm[i];
      }
      smoothedByAuthor.set(id, sm);
    });

    // Normalize 0..1 with slight per-author boost blended with global scale
    const normalizedByAuthor = new Map<string, Float64Array>();
    smoothedByAuthor.forEach((sm, id) => {
      let ownPeak = 1e-6;
      for (let i = 0; i < CURVE_BINS; i++) if (sm[i] > ownPeak) ownPeak = sm[i];
      const norm = new Float64Array(CURVE_BINS);
      // 65% global scale (preserves relative size) + 35% local scale (keeps quiet authors readable)
      const denom = globalPeak * 0.65 + ownPeak * 0.35;
      for (let i = 0; i < CURVE_BINS; i++) {
        norm[i] = Math.min(1, sm[i] / denom);
      }
      normalizedByAuthor.set(id, norm);
    });

    const globalSmoothed = smoothArray(globalRaw);
    let globalSparkMax = 1e-6;
    for (let i = 0; i < CURVE_BINS; i++) {
      if (globalSmoothed[i] > globalSparkMax) globalSparkMax = globalSmoothed[i];
    }

    return { normalizedByAuthor, globalSmoothed, globalSparkMax };
  }, [data, metricMode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = container.getBoundingClientRect();
    const width = Math.max(640, Math.floor(rect.width));
    const height = Math.max(400, Math.floor(rect.height));

    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Deep Obsidian Studio Background with subtle top ambient aura
    ctx.fillStyle = '#05070e';
    ctx.fillRect(0, 0, width, height);

    const topAura = ctx.createRadialGradient(width * 0.55, -40, 20, width * 0.55, height * 0.35, width * 0.72);
    topAura.addColorStop(0, 'rgba(99, 102, 241, 0.11)');
    topAura.addColorStop(0.5, 'rgba(6, 182, 212, 0.04)');
    topAura.addColorStop(1, 'rgba(5, 7, 14, 0)');
    ctx.fillStyle = topAura;
    ctx.fillRect(0, 0, width, height);

    // Layout
    const headerH = 74;
    const footerH = 52;
    const leftW = Math.min(250, Math.max(195, width * 0.21));
    const rightPad = 28;
    const plotX = leftW + 8;
    const plotY = headerH + 26;
    const plotW = Math.max(220, width - plotX - rightPad);
    const plotH = Math.max(180, height - plotY - footerH - 12);

    const timelineProgress = Math.min(1, progress / TIMELINE_PHASE_END);
    const finaleProgress =
      progress > TIMELINE_PHASE_END
        ? Math.min(1, (progress - TIMELINE_PHASE_END) / (1 - TIMELINE_PHASE_END))
        : 0;

    const span = Math.max(1, data.endTime - data.startTime);
    const currentTime = data.startTime + timelineProgress * span;

    let viewStart = data.startTime;
    let viewEnd = data.endTime;
    let playheadX = plotX + timelineProgress * plotW;

    if (viewMode === 'window') {
      const windowSpan = span * 0.32;
      const playheadRatio = 0.82;
      viewStart = currentTime - windowSpan * playheadRatio;
      viewEnd = currentTime + windowSpan * (1 - playheadRatio);
      playheadX = plotX + plotW * playheadRatio;
    }

    const timeToX = (t: number) => plotX + ((t - viewStart) / Math.max(1, viewEnd - viewStart)) * plotW;

    // 2. Compute live cumulative stats up to currentTime
    const authorCounts = new Map<string, number>();
    let totalCommitsNow = 0;
    let totalLinesNow = 0;

    for (const c of data.commits) {
      if (c.t > currentTime) break;
      const w = c.c ?? 1;
      totalCommitsNow += w;
      totalLinesNow += c.add + c.del;
      authorCounts.set(
        c.a,
        (authorCounts.get(c.a) || 0) + (metricMode === 'commits' ? w : c.add + c.del)
      );
    }

    const maxAuthorMetric = Math.max(
      1,
      ...sortedAuthors.map((a) => (metricMode === 'commits' ? a.totalCommits : a.totalLines))
    );

    // 3. Architectural vertical time grid lines
    const gridSteps = 6;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
    ctx.lineWidth = 1;
    ctx.font = '500 10.5px Inter, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.5)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    for (let i = 0; i <= gridSteps; i++) {
      const frac = i / gridSteps;
      const gx = plotX + frac * plotW;
      const gt = viewStart + frac * (viewEnd - viewStart);
      ctx.beginPath();
      ctx.moveTo(gx, plotY - 4);
      ctx.lineTo(gx, plotY + plotH);
      ctx.stroke();

      if (gt >= data.startTime - span * 0.05 && gt <= data.endTime + span * 0.05) {
        ctx.fillText(formatMonth(gt), gx, plotY - 10);
      }
    }

    // 4. Release Tag Milestone Hairlines
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX - 2, plotY - 24, plotW + 4, plotH + 28);
    ctx.clip();

    for (const tag of data.tags) {
      if (tag.t < viewStart || tag.t > viewEnd) continue;
      const tx = timeToX(tag.t);
      const passed = tag.t <= currentTime;

      ctx.save();
      ctx.setLineDash([3, 5]);
      ctx.strokeStyle = passed ? 'rgba(245, 158, 11, 0.36)' : 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(tx, plotY);
      ctx.lineTo(tx, plotY + plotH);
      ctx.stroke();
      ctx.restore();

      const label = tag.name;
      ctx.font = '600 9.5px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 12;
      const pillX = tx - tw / 2;
      const pillY = plotY + 2;
      ctx.fillStyle = passed ? 'rgba(245, 158, 11, 0.16)' : 'rgba(15, 23, 42, 0.72)';
      ctx.strokeStyle = passed ? 'rgba(245, 158, 11, 0.55)' : 'rgba(255, 255, 255, 0.1)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, tw, 16, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = passed ? '#fcd34d' : '#64748b';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, tx, pillY + 8);
    }
    ctx.restore();

    // Helper to sample normalized curve at any fractional position 0..1
    const sampleCurve = (arr: Float64Array, frac: number): number => {
      if (frac <= 0) return arr[0];
      if (frac >= 1) return arr[CURVE_BINS - 1];
      const idxF = frac * (CURVE_BINS - 1);
      const i0 = Math.floor(idxF);
      const i1 = Math.min(CURVE_BINS - 1, i0 + 1);
      const t = idxF - i0;
      return arr[i0] * (1 - t) + arr[i1] * t;
    };

    // 5. Draw Luminous Ridged Waveform Swimlanes
    const authorCount = Math.max(1, sortedAuthors.length);
    const laneH = plotH / authorCount;
    const waveMaxAmp = Math.min(laneH * 0.82, 46);

    sortedAuthors.forEach((author, idx) => {
      const baseY = plotY + laneH * (idx + 0.82);
      const centerY = plotY + laneH * (idx + 0.5);
      const color = authorMeta.colorMap.get(author.id) || '#6366f1';
      const brightColor = lightenHex(color, 0.28);
      const curve = curves.normalizedByAuthor.get(author.id);
      const curVal = authorCounts.get(author.id) || 0;
      const hasStarted = currentTime >= author.firstCommitAt;
      const liveEnergy = curve ? sampleCurve(curve, timelineProgress) : 0;

      // Subtle hairline lane divider
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotX, baseY);
      ctx.lineTo(plotX + plotW, baseY);
      ctx.stroke();

      // Build screen-space polyline points for this author's ridge within [viewStart, viewEnd]
      if (curve) {
        const pts: Array<{ x: number; y: number }> = [];
        for (let b = 0; b < CURVE_BINS; b++) {
          const frac = b / (CURVE_BINS - 1);
          const bt = data.startTime + frac * span;
          if (bt < viewStart - span * 0.04 || bt > viewEnd + span * 0.04) continue;
          const px = timeToX(bt);
          const py = baseY - curve[b] * waveMaxAmp;
          pts.push({ x: px, y: py });
        }

        if (pts.length >= 2) {
          const traceSmoothPath = () => {
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let i = 0; i < pts.length - 1; i++) {
              const xc = (pts[i].x + pts[i + 1].x) * 0.5;
              const yc = (pts[i].y + pts[i + 1].y) * 0.5;
              ctx.quadraticCurveTo(pts[i].x, pts[i].y, xc, yc);
            }
            const last = pts[pts.length - 1];
            ctx.lineTo(last.x, last.y);
          };

          // A. Subtle ghost preview ahead of playhead (in sweep mode)
          if (viewMode === 'sweep') {
            ctx.save();
            ctx.beginPath();
            ctx.rect(playheadX, plotY - 20, Math.max(0, plotX + plotW - playheadX), plotH + 30);
            ctx.clip();

            traceSmoothPath();
            ctx.lineTo(pts[pts.length - 1].x, baseY);
            ctx.lineTo(pts[0].x, baseY);
            ctx.closePath();
            ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
            ctx.fill();

            traceSmoothPath();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.065)';
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.restore();
          }

          // B. Illuminated ridge up to playheadX
          ctx.save();
          ctx.beginPath();
          ctx.rect(plotX, plotY - 24, Math.max(0, playheadX - plotX), plotH + 36);
          ctx.clip();

          // Gradient area fill
          traceSmoothPath();
          ctx.lineTo(pts[pts.length - 1].x, baseY);
          ctx.lineTo(pts[0].x, baseY);
          ctx.closePath();

          const fillGrad = ctx.createLinearGradient(0, baseY - waveMaxAmp, 0, baseY);
          fillGrad.addColorStop(0, hexToRgba(color, 0.52));
          fillGrad.addColorStop(0.55, hexToRgba(color, 0.16));
          fillGrad.addColorStop(1, hexToRgba(color, 0.01));
          ctx.fillStyle = fillGrad;
          ctx.fill();

          // Luminous top ridge stroke
          traceSmoothPath();
          ctx.strokeStyle = brightColor;
          ctx.lineWidth = 1.8;
          ctx.shadowColor = color;
          ctx.shadowBlur = 10;
          ctx.stroke();
          ctx.restore();

          // C. Active Comet Head riding the ridge at playheadX
          if (hasStarted && liveEnergy > 0.025 && playheadX >= plotX && playheadX <= plotX + plotW) {
            const headY = baseY - liveEnergy * waveMaxAmp;
            const bloomR = 6 + liveEnergy * 18;
            const bloom = ctx.createRadialGradient(playheadX, headY, 0.5, playheadX, headY, bloomR);
            bloom.addColorStop(0, '#ffffff');
            bloom.addColorStop(0.28, hexToRgba(brightColor, 0.9));
            bloom.addColorStop(0.6, hexToRgba(color, 0.35));
            bloom.addColorStop(1, hexToRgba(color, 0));

            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = bloom;
            ctx.beginPath();
            ctx.arc(playheadX, headY, bloomR, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }
      }

      // 6. Left Sidebar Author Row
      const avatarR = Math.min(13.5, Math.max(8.5, laneH * 0.32));
      const avatarX = 30;
      const avatarImg = avatarImagesRef.current.get(author.id);

      drawAvatar(ctx, avatarX, centerY, avatarR, author, color, hasStarted, liveEnergy, avatarImg);

      const textX = avatarX + avatarR + 11;
      const maxNameW = leftW - textX - 58;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `${liveEnergy > 0.18 ? '600' : '500'} ${Math.min(13, Math.max(10.5, laneH * 0.28))}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = hasStarted ? '#f1f5f9' : '#475569';

      let displayName = author.name;
      while (displayName.length > 3 && ctx.measureText(displayName).width > maxNameW) {
        displayName = displayName.slice(0, -1);
      }
      if (displayName !== author.name) displayName += '…';
      ctx.fillText(displayName, textX, centerY - (laneH > 30 ? 5 : 0));

      // Sleek tapered progress bar
      if (laneH > 30) {
        const barW = Math.max(36, maxNameW);
        const barY = centerY + 8;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
        ctx.beginPath();
        ctx.roundRect(textX, barY, barW, 3, 2);
        ctx.fill();

        const fillW = (curVal / maxAuthorMetric) * barW;
        if (fillW > 0) {
          const barGrad = ctx.createLinearGradient(textX, barY, textX + fillW, barY);
          barGrad.addColorStop(0, hexToRgba(color, 0.45));
          barGrad.addColorStop(1, brightColor);
          ctx.fillStyle = barGrad;
          ctx.beginPath();
          ctx.roundRect(textX, barY, Math.max(2, fillW), 3, 2);
          ctx.fill();
        }
      }

      // Live tabular counter
      ctx.textAlign = 'right';
      ctx.font = '600 11.5px "JetBrains Mono", Inter, monospace';
      ctx.fillStyle = hasStarted ? brightColor : '#334155';
      ctx.fillText(formatNumber(curVal), leftW - 6, centerY);
    });

    // 7. Cinematic Light-Beam Playhead
    ctx.save();
    const beamW = 34;
    const beamGrad = ctx.createLinearGradient(playheadX - beamW, 0, playheadX + 6, 0);
    beamGrad.addColorStop(0, 'rgba(99, 102, 241, 0)');
    beamGrad.addColorStop(0.75, 'rgba(129, 140, 248, 0.12)');
    beamGrad.addColorStop(0.95, 'rgba(255, 255, 255, 0.16)');
    beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = beamGrad;
    ctx.fillRect(playheadX - beamW, plotY - 4, beamW + 6, plotH + 4);

    const coreGrad = ctx.createLinearGradient(0, plotY - 4, 0, plotY + plotH);
    coreGrad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    coreGrad.addColorStop(0.7, 'rgba(199, 210, 254, 0.65)');
    coreGrad.addColorStop(1, 'rgba(99, 102, 241, 0.1)');
    ctx.strokeStyle = coreGrad;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(playheadX, plotY - 4);
    ctx.lineTo(playheadX, plotY + plotH);
    ctx.stroke();

    // Floating playhead date badge
    const dateStr = formatDate(currentTime);
    ctx.font = '600 10.5px "JetBrains Mono", Inter, monospace';
    const badgeW = ctx.measureText(dateStr).width + 14;
    const badgeX = Math.min(plotX + plotW - badgeW, Math.max(plotX, playheadX - badgeW / 2));
    const badgeY = plotY - 22;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(badgeX, badgeY, badgeW, 18, 9);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(dateStr, badgeX + badgeW / 2, badgeY + 9);
    ctx.restore();

    // 8. Clean Editorial Canvas Header HUD (captured in video)
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '700 19px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(data.repoName, 20, 16);

    const metricTag = metricMode === 'commits' ? '按 Commit 数' : '按增减行数 (合并)';
    ctx.font = '500 12px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#64748b';
    ctx.fillText(
      `${data.authors.length} 位贡献者 · ${metricTag} · ${formatDate(data.startTime)} — ${formatDate(data.endTime)}`,
      20,
      43
    );

    // Right HUD stats
    ctx.textAlign = 'right';
    ctx.font = '700 22px "JetBrains Mono", Inter, monospace';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(
      metricMode === 'commits' ? formatNumber(totalCommitsNow) : formatNumber(totalLinesNow),
      width - rightPad,
      14
    );

    ctx.font = '500 11.5px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(
      metricMode === 'commits'
        ? `累计 Commits · 增减 ${formatNumber(totalLinesNow)} 行`
        : `累计增减行数 · ${totalCommitsNow.toLocaleString()} Commits`,
      width - rightPad,
      43
    );

    // 9. Bottom Smooth Global Activity Area Strip
    const sparkY = height - footerH + 10;
    const sparkH = footerH - 22;

    ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(plotX, sparkY, plotW, sparkH, 6);
    ctx.fill();
    ctx.stroke();

    const drawSparkArea = (clipRight: number, fillStyle: string | CanvasGradient, strokeStyle: string) => {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(plotX, sparkY, Math.max(0, clipRight - plotX), sparkH, 6);
      ctx.clip();

      ctx.beginPath();
      ctx.moveTo(plotX, sparkY + sparkH);
      for (let i = 0; i < CURVE_BINS; i++) {
        const sx = plotX + (i / (CURVE_BINS - 1)) * plotW;
        const sh = (curves.globalSmoothed[i] / curves.globalSparkMax) * (sparkH - 5);
        ctx.lineTo(sx, sparkY + sparkH - sh);
      }
      ctx.lineTo(plotX + plotW, sparkY + sparkH);
      ctx.closePath();
      ctx.fillStyle = fillStyle;
      ctx.fill();

      ctx.beginPath();
      for (let i = 0; i < CURVE_BINS; i++) {
        const sx = plotX + (i / (CURVE_BINS - 1)) * plotW;
        const sh = (curves.globalSmoothed[i] / curves.globalSparkMax) * (sparkH - 5);
        if (i === 0) ctx.moveTo(sx, sparkY + sparkH - sh);
        else ctx.lineTo(sx, sparkY + sparkH - sh);
      }
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    };

    const sparkCursorX = plotX + timelineProgress * plotW;
    drawSparkArea(plotX + plotW, 'rgba(148, 163, 184, 0.08)', 'rgba(148, 163, 184, 0.2)');
    const sparkGrad = ctx.createLinearGradient(0, sparkY, 0, sparkY + sparkH);
    sparkGrad.addColorStop(0, 'rgba(99, 102, 241, 0.55)');
    sparkGrad.addColorStop(1, 'rgba(6, 182, 212, 0.06)');
    drawSparkArea(sparkCursorX, sparkGrad, '#818cf8');

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '500 11px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#64748b';
    ctx.fillText('全局活跃趋势', 20, sparkY + sparkH / 2);

    // 10. Gallery-Grade Finale Donut / Pie Chart Overlay
    if (finaleProgress > 0) {
      const fadeT = easeOutCubic(Math.min(1, finaleProgress / 0.22));
      const scaleT = 0.95 + 0.05 * easeOutQuart(Math.min(1, finaleProgress / 0.35));
      const sweepT = easeOutQuart(Math.min(1, Math.max(0, (finaleProgress - 0.04) / 0.48)));
      const legendT = easeOutCubic(Math.min(1, Math.max(0, (finaleProgress - 0.1) / 0.42)));

      const pieItems = [...data.authors]
        .map((a) => ({
          author: a,
          value: metricMode === 'commits' ? a.totalCommits : a.totalLines,
          color: authorMeta.colorMap.get(a.id) || '#6366f1',
        }))
        .filter((item) => item.value > 0)
        .sort((a, b) => b.value - a.value);

      const grandTotal = Math.max(
        1,
        pieItems.reduce((sum, item) => sum + item.value, 0)
      );
      const topColor = pieItems[0]?.color || '#6366f1';

      ctx.save();
      ctx.fillStyle = `rgba(5, 7, 14, ${0.92 * fadeT})`;
      ctx.fillRect(0, 0, width, height);

      // Subtle ambient radial glow behind finale
      const finGlow = ctx.createRadialGradient(
        width * 0.36,
        height * 0.52,
        20,
        width * 0.36,
        height * 0.52,
        Math.min(width, height) * 0.55
      );
      finGlow.addColorStop(0, hexToRgba(topColor, 0.16 * fadeT));
      finGlow.addColorStop(1, 'rgba(5, 7, 14, 0)');
      ctx.fillStyle = finGlow;
      ctx.fillRect(0, 0, width, height);

      // Centered scaled container
      ctx.translate(width / 2, height / 2);
      ctx.scale(scaleT, scaleT);
      ctx.translate(-width / 2, -height / 2);
      ctx.globalAlpha = fadeT;

      const cardW = Math.min(920, width - 48);
      const cardH = Math.min(500, height - 44);
      const cardX = (width - cardW) / 2;
      const cardY = (height - cardH) / 2;

      // Glass card
      ctx.fillStyle = 'rgba(11, 16, 30, 0.88)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(cardX, cardY, cardW, cardH, 22);
      ctx.fill();
      ctx.stroke();

      // Header
      const metricLabel = metricMode === 'commits' ? 'Commit 数' : '增减行数 (合并)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = '700 21px Inter, system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(`贡献占比总览 · ${metricLabel}`, cardX + 32, cardY + 26);

      ctx.font = '500 12.5px Inter, system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(
        `${data.repoName}   ·   ${formatDate(data.startTime)} — ${formatDate(data.endTime)}`,
        cardX + 32,
        cardY + 55
      );

      // Donut Chart (Left half)
      const contentTop = cardY + 90;
      const contentH = cardH - 114;
      const pieAreaW = cardW * 0.47;
      const cx = cardX + pieAreaW * 0.52;
      const cy = contentTop + contentH * 0.5;
      const outerR = Math.min(pieAreaW * 0.38, contentH * 0.44);
      const innerR = outerR * 0.58;

      // Subtle track ring
      ctx.beginPath();
      ctx.arc(cx, cy, (outerR + innerR) / 2, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
      ctx.lineWidth = outerR - innerR;
      ctx.stroke();

      const totalAngle = Math.PI * 2 * sweepT;
      let startAngle = -Math.PI / 2;

      pieItems.forEach((item) => {
        const share = item.value / grandTotal;
        const sliceAngle = share * totalAngle;
        if (sliceAngle <= 0.002) return;

        const endAngle = startAngle + sliceAngle;
        const sliceGrad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
        sliceGrad.addColorStop(0, hexToRgba(item.color, 0.85));
        sliceGrad.addColorStop(1, lightenHex(item.color, 0.14));

        ctx.beginPath();
        ctx.arc(cx, cy, outerR, startAngle, endAngle);
        ctx.arc(cx, cy, innerR, endAngle, startAngle, true);
        ctx.closePath();
        ctx.fillStyle = sliceGrad;
        ctx.fill();

        ctx.strokeStyle = '#0b101e';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // Crisp percentage label inside larger slices
        if (share >= 0.06 && sweepT > 0.72) {
          const mid = (startAngle + endAngle) / 2;
          const labelR = (outerR + innerR) / 2;
          const lx = cx + Math.cos(mid) * labelR;
          const ly = cy + Math.sin(mid) * labelR;
          ctx.fillStyle = '#ffffff';
          ctx.font = '700 11px "JetBrains Mono", Inter, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(`${(share * 100).toFixed(1)}%`, lx, ly);
        }

        startAngle = endAngle;
      });

      // Center Total
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#94a3b8';
      ctx.font = '500 11.5px Inter, system-ui, sans-serif';
      ctx.fillText(metricMode === 'commits' ? 'TOTAL COMMITS' : 'LINES CHANGED', cx, cy - 16);

      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 26px "JetBrains Mono", Inter, monospace';
      ctx.fillText(formatNumber(Math.round(grandTotal * sweepT)), cx, cy + 10);

      // Right-hand Ranked Legend with Avatars & Mini Bars
      const legendX = cardX + pieAreaW + 12;
      const legendW = cardW - pieAreaW - 44;
      const maxVisible = Math.min(pieItems.length, 9);
      const rowH = Math.min(40, contentH / Math.max(1, maxVisible));

      ctx.save();
      ctx.globalAlpha = fadeT * legendT;

      for (let i = 0; i < maxVisible; i++) {
        const item = pieItems[i];
        const share = (item.value / grandTotal) * 100;
        const ry = contentTop + i * rowH + rowH / 2 + (1 - legendT) * 10;
        const img = avatarImagesRef.current.get(item.author.id);

        if (i === 0) {
          ctx.fillStyle = hexToRgba(item.color, 0.1);
          ctx.strokeStyle = hexToRgba(item.color, 0.28);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(legendX - 8, ry - rowH * 0.42, legendW + 14, rowH * 0.84, 10);
          ctx.fill();
          ctx.stroke();
        }

        // Small avatar
        const avR = Math.min(11, rowH * 0.28);
        drawAvatar(ctx, legendX + 8, ry, avR, item.author, item.color, true, 0, img);

        // Name
        const nameX = legendX + 26;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = `${i < 3 ? '600' : '500'} 12.5px Inter, system-ui, sans-serif`;
        ctx.fillStyle = '#f1f5f9';
        const maxLabelW = legendW - 145;
        let nameStr = item.author.name;
        while (nameStr.length > 3 && ctx.measureText(nameStr).width > maxLabelW) {
          nameStr = nameStr.slice(0, -1);
        }
        if (nameStr !== item.author.name) nameStr += '…';
        ctx.fillText(nameStr, nameX, ry - 5);

        // Mini share bar under name
        const miniBarW = Math.max(40, maxLabelW);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
        ctx.beginPath();
        ctx.roundRect(nameX, ry + 7, miniBarW, 3, 2);
        ctx.fill();

        ctx.fillStyle = item.color;
        ctx.beginPath();
        ctx.roundRect(nameX, ry + 7, Math.max(2, (share / 100) * miniBarW * sweepT), 3, 2);
        ctx.fill();

        // Exact value + %
        ctx.textAlign = 'right';
        ctx.font = '600 12px "JetBrains Mono", Inter, monospace';
        ctx.fillStyle = lightenHex(item.color, 0.2);
        ctx.fillText(`${share.toFixed(1)}%`, legendX + legendW, ry);

        ctx.fillStyle = '#94a3b8';
        ctx.font = '500 11.5px "JetBrains Mono", Inter, monospace';
        ctx.fillText(formatNumber(item.value), legendX + legendW - 58, ry);
      }

      ctx.restore();
      ctx.restore();
    }

    ctx.restore();
  }, [data, progress, viewMode, metricMode, sortMode, sortedAuthors, authorMeta, curves, canvasRef]);

  return (
    <div ref={containerRef} className="canvas-stage">
      <canvas ref={canvasRef} />
    </div>
  );
};
