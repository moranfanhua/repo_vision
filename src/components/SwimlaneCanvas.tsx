import React, { useEffect, useRef, useMemo } from 'react';
import { AuthorInfo, CommitEvent, MetricMode, SortMode, TimelineData, ViewMode } from '../types';
import { getAuthorColor, getInitials, hexToRgba } from '../utils/colors';

interface SwimlaneCanvasProps {
  data: TimelineData;
  progress: number; // 0..1
  viewMode: ViewMode;
  metricMode: MetricMode;
  sortMode: SortMode;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatMonth(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}/${m}`;
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString();
}

export const TIMELINE_PHASE_END = 0.82;

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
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

  // Sort authors according to sortMode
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

  // Precompute color map & row index map
  const authorMeta = useMemo(() => {
    const colorMap = new Map<string, string>();
    const rowMap = new Map<string, number>();
    sortedAuthors.forEach((a, idx) => {
      colorMap.set(a.id, getAuthorColor(idx));
      rowMap.set(a.id, idx);
    });
    return { colorMap, rowMap };
  }, [sortedAuthors]);

  // Precompute global activity sparkline bins (120 bins)
  const sparkline = useMemo(() => {
    const bins = 120;
    const counts = new Array<number>(bins).fill(0);
    const span = Math.max(1, data.endTime - data.startTime);
    for (const c of data.commits) {
      const idx = Math.min(bins - 1, Math.max(0, Math.floor(((c.t - data.startTime) / span) * bins)));
      counts[idx] += metricMode === 'commits' ? (c.c ?? 1) : Math.min(2000, c.add + c.del);
    }
    const maxVal = Math.max(1, ...counts);
    return { counts, maxVal };
  }, [data, metricMode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = container.getBoundingClientRect();
    const width = Math.max(640, Math.floor(rect.width));
    const height = Math.max(380, Math.floor(rect.height));

    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Background
    const bgGrad = ctx.createRadialGradient(width * 0.25, 0, 20, width * 0.5, height * 0.5, width * 0.9);
    bgGrad.addColorStop(0, '#101a30');
    bgGrad.addColorStop(1, '#070b14');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // Layout dimensions
    const headerH = 68;
    const footerH = 56;
    const leftW = Math.min(230, Math.max(175, width * 0.19));
    const rightPad = 28;
    const plotX = leftW;
    const plotY = headerH + 22;
    const plotW = Math.max(200, width - leftW - rightPad);
    const plotH = Math.max(160, height - plotY - footerH - 12);

    const timelineProgress = Math.min(1, progress / TIMELINE_PHASE_END);
    const finaleProgress =
      progress > TIMELINE_PHASE_END
        ? Math.min(1, (progress - TIMELINE_PHASE_END) / (1 - TIMELINE_PHASE_END))
        : 0;

    const span = Math.max(1, data.endTime - data.startTime);
    const currentTime = data.startTime + timelineProgress * span;

    // Time mapping function based on viewMode
    let viewStart = data.startTime;
    let viewEnd = data.endTime;
    let playheadX = plotX + timelineProgress * plotW;

    if (viewMode === 'window') {
      const windowSpan = span * 0.3;
      const playheadRatio = 0.82;
      viewStart = currentTime - windowSpan * playheadRatio;
      viewEnd = currentTime + windowSpan * (1 - playheadRatio);
      playheadX = plotX + plotW * playheadRatio;
    }

    const timeToX = (t: number) => plotX + ((t - viewStart) / Math.max(1, viewEnd - viewStart)) * plotW;

    // 2. Compute live cumulative stats up to currentTime
    const authorCounts = new Map<string, number>();
    const authorLastPulse = new Map<string, number>(); // recency 0..1
    let totalCommitsNow = 0;
    let totalLinesNow = 0;
    let latestCommit: CommitEvent | null = null;
    const pulseWindowMs = span * 0.032;

    for (const c of data.commits) {
      if (c.t > currentTime) break;
      const commitWeight = c.c ?? 1;
      totalCommitsNow += commitWeight;
      totalLinesNow += c.add + c.del;
      latestCommit = c;
      const prev = authorCounts.get(c.a) || 0;
      authorCounts.set(c.a, prev + (metricMode === 'commits' ? commitWeight : c.add + c.del));
      const age = currentTime - c.t;
      if (age <= pulseWindowMs) {
        const energy = 1 - age / pulseWindowMs;
        authorLastPulse.set(c.a, Math.max(authorLastPulse.get(c.a) || 0, energy));
      }
    }

    const maxAuthorMetric = Math.max(
      1,
      ...sortedAuthors.map((a) => (metricMode === 'commits' ? a.totalCommits : a.totalLines))
    );

    // 3. Draw vertical time grid lines
    const gridSteps = 6;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    ctx.font = '11px Inter, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.textAlign = 'center';

    for (let i = 0; i <= gridSteps; i++) {
      const frac = i / gridSteps;
      const gx = plotX + frac * plotW;
      const gt = viewStart + frac * (viewEnd - viewStart);
      ctx.beginPath();
      ctx.moveTo(gx, plotY - 8);
      ctx.lineTo(gx, plotY + plotH);
      ctx.stroke();

      if (gt >= data.startTime - span * 0.05 && gt <= data.endTime + span * 0.05) {
        ctx.fillText(formatMonth(gt), gx, plotY - 12);
      }
    }

    // 4. Draw Release Tag milestone lines
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX - 2, plotY - 22, plotW + 4, plotH + 26);
    ctx.clip();

    for (const tag of data.tags) {
      if (tag.t < viewStart || tag.t > viewEnd) continue;
      const tx = timeToX(tag.t);
      const passed = tag.t <= currentTime;

      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = passed ? 'rgba(251, 191, 36, 0.45)' : 'rgba(148, 163, 184, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(tx, plotY);
      ctx.lineTo(tx, plotY + plotH);
      ctx.stroke();
      ctx.restore();

      // Tag pill
      const label = tag.name;
      ctx.font = '600 10px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 12;
      const pillX = tx - tw / 2;
      const pillY = plotY - 2;
      ctx.fillStyle = passed ? 'rgba(251, 191, 36, 0.2)' : 'rgba(30, 41, 59, 0.7)';
      ctx.strokeStyle = passed ? 'rgba(251, 191, 36, 0.65)' : 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, tw, 17, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = passed ? '#fde68a' : '#94a3b8';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, tx, pillY + 8.5);
    }
    ctx.restore();

    // 5. Draw Swimlane Tracks & Left Sidebar Authors
    const authorCount = Math.max(1, sortedAuthors.length);
    const laneH = plotH / authorCount;

    sortedAuthors.forEach((author: AuthorInfo, idx: number) => {
      const y = plotY + laneH * (idx + 0.5);
      const color = authorMeta.colorMap.get(author.id) || '#38bdf8';
      const pulse = authorLastPulse.get(author.id) || 0;
      const curVal = authorCounts.get(author.id) || 0;
      const hasStarted = currentTime >= author.firstCommitAt;

      // Subtle alternating lane background
      if (idx % 2 === 0) {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
        ctx.fillRect(14, plotY + laneH * idx, width - 14 - rightPad, laneH);
      }

      // Base rail across plot
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(plotX, y);
      ctx.lineTo(plotX + plotW, y);
      ctx.stroke();

      // Active illuminated rail from author's firstCommitAt to min(currentTime, author.lastCommitAt)
      if (hasStarted) {
        const railStart = Math.max(plotX, timeToX(author.firstCommitAt));
        const railEnd = Math.min(plotX + plotW, Math.min(playheadX, timeToX(currentTime)));
        if (railEnd > railStart) {
          const railGrad = ctx.createLinearGradient(railStart, y, railEnd, y);
          railGrad.addColorStop(0, hexToRgba(color, 0.18));
          railGrad.addColorStop(1, hexToRgba(color, 0.55 + pulse * 0.4));
          ctx.strokeStyle = railGrad;
          ctx.lineWidth = 2 + pulse * 1.5;
          ctx.beginPath();
          ctx.moveTo(railStart, y);
          ctx.lineTo(railEnd, y);
          ctx.stroke();
        }
      }

      // Left Sidebar: Avatar circle
      const avatarR = Math.min(14, Math.max(9, laneH * 0.32));
      const avatarX = 32;

      if (pulse > 0.05) {
        ctx.beginPath();
        ctx.arc(avatarX, y, avatarR + 4 + pulse * 5, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(color, pulse * 0.35);
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(avatarX, y, avatarR, 0, Math.PI * 2);
      ctx.fillStyle = hasStarted ? hexToRgba(color, 0.22) : 'rgba(30, 41, 59, 0.6)';
      ctx.fill();
      ctx.lineWidth = hasStarted ? 1.8 : 1;
      ctx.strokeStyle = hasStarted ? color : 'rgba(148, 163, 184, 0.25)';
      ctx.stroke();

      ctx.fillStyle = hasStarted ? '#f8fafc' : '#64748b';
      ctx.font = `600 ${Math.max(9, Math.floor(avatarR * 0.78))}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(getInitials(author.name), avatarX, y + 0.5);

      // Author Name
      const textX = avatarX + avatarR + 10;
      const maxNameW = leftW - textX - 54;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `${pulse > 0.2 ? '600' : '500'} ${Math.min(13, Math.max(10.5, laneH * 0.28))}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = hasStarted ? '#f1f5f9' : '#64748b';

      let displayName = author.name;
      while (displayName.length > 3 && ctx.measureText(displayName).width > maxNameW) {
        displayName = displayName.slice(0, -1);
      }
      if (displayName !== author.name) displayName += '…';
      ctx.fillText(displayName, textX, y - (laneH > 32 ? 5 : 0));

      // Mini progress bar under name if lane tall enough
      if (laneH > 32) {
        const barW = Math.max(30, maxNameW);
        const barY = y + 8;
        ctx.fillStyle = 'rgba(148, 163, 184, 0.12)';
        ctx.beginPath();
        ctx.roundRect(textX, barY, barW, 3.5, 2);
        ctx.fill();

        const fillW = (curVal / maxAuthorMetric) * barW;
        if (fillW > 0) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.roundRect(textX, barY, Math.max(2, fillW), 3.5, 2);
          ctx.fill();
        }
      }

      // Live counter on right side of sidebar
      ctx.textAlign = 'right';
      ctx.font = '600 11.5px "JetBrains Mono", Inter, monospace';
      ctx.fillStyle = hasStarted ? color : '#475569';
      ctx.fillText(formatNumber(curVal), leftW - 14, y);
    });

    // 6. Draw Commit Bubbles & Active Pulse Ripples (clipped to plot area)
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX, plotY - 4, plotW, plotH + 8);
    ctx.clip();

    for (const c of data.commits) {
      if (c.t < viewStart - pulseWindowMs || c.t > viewEnd) continue;
      const rowIdx = authorMeta.rowMap.get(c.a);
      if (rowIdx === undefined) continue;

      const x = timeToX(c.t);
      const y = plotY + laneH * (rowIdx + 0.5);
      const color = authorMeta.colorMap.get(c.a) || '#38bdf8';

      const loc = c.add + c.del;
      const baseR =
        metricMode === 'lines'
          ? Math.min(Math.max(3, laneH * 0.24), 2.5 + Math.log10(loc + 10) * 2.4)
          : Math.min(Math.max(3, laneH * 0.2), 3 + Math.log10(loc + 10) * 1.4);

      if (c.t > currentTime) {
        // Upcoming ghost dot in sweep mode
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1.6, baseR * 0.45), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(148, 163, 184, 0.12)';
        ctx.fill();
        continue;
      }

      const age = currentTime - c.t;
      const isFresh = age <= pulseWindowMs;

      if (isFresh) {
        const energy = 1 - age / pulseWindowMs; // 1 -> 0
        // Expanding shockwave ring
        const rippleR = baseR + (1 - energy) * Math.min(26, laneH * 0.55);
        ctx.beginPath();
        ctx.arc(x, y, rippleR, 0, Math.PI * 2);
        ctx.strokeStyle = hexToRgba(color, energy * 0.85);
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Inner glow halo
        ctx.beginPath();
        ctx.arc(x, y, baseR * (1.35 + energy * 0.9), 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(color, energy * 0.38);
        ctx.fill();
      }

      // Core commit dot
      ctx.beginPath();
      ctx.arc(x, y, baseR, 0, Math.PI * 2);
      ctx.fillStyle = isFresh ? '#ffffff' : hexToRgba(color, 0.82);
      ctx.fill();
    }

    // 7. Playhead Laser Line
    const laserGrad = ctx.createLinearGradient(playheadX, plotY, playheadX, plotY + plotH);
    laserGrad.addColorStop(0, 'rgba(56, 189, 248, 0.95)');
    laserGrad.addColorStop(0.5, 'rgba(129, 140, 248, 0.85)');
    laserGrad.addColorStop(1, 'rgba(56, 189, 248, 0.25)');

    ctx.strokeStyle = laserGrad;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(playheadX, plotY - 6);
    ctx.lineTo(playheadX, plotY + plotH);
    ctx.stroke();

    // Playhead top diamond
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(playheadX, plotY - 2);
    ctx.lineTo(playheadX - 5, plotY - 9);
    ctx.lineTo(playheadX + 5, plotY - 9);
    ctx.closePath();
    ctx.fill();

    ctx.restore();

    // 8. Canvas Header HUD (included in video export)
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '700 18px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(data.repoName, 20, 16);

    // Latest commit ticker
    if (latestCommit) {
      const aObj = data.authors.find((a) => a.id === latestCommit!.a);
      const aColor = authorMeta.colorMap.get(latestCommit.a) || '#38bdf8';
      ctx.font = '500 12px "JetBrains Mono", Inter, monospace';
      ctx.fillStyle = aColor;
      const prefix = `${latestCommit.h} · ${aObj?.name ?? ''}`;
      ctx.fillText(prefix, 20, 42);
      const prefixW = ctx.measureText(prefix).width;
      ctx.fillStyle = '#94a3b8';
      const maxMsgW = Math.max(120, width - 380 - prefixW);
      let msg = `  ${latestCommit.m}`;
      while (msg.length > 6 && ctx.measureText(msg).width > maxMsgW) {
        msg = msg.slice(0, -1);
      }
      if (msg.length < latestCommit.m.length + 2) msg += '…';
      ctx.fillText(msg, 20 + prefixW, 42);
    }

    // Right HUD: Live Date & Stats
    ctx.textAlign = 'right';
    ctx.font = '700 22px "JetBrains Mono", Inter, monospace';
    ctx.fillStyle = '#38bdf8';
    ctx.fillText(formatDate(currentTime), width - rightPad, 14);

    ctx.font = '500 12px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(
      `Commits: ${totalCommitsNow.toLocaleString()}   ·   Lines Changed: ${formatNumber(totalLinesNow)}`,
      width - rightPad,
      43
    );

    // 9. Bottom Global Activity Sparkline Strip
    const sparkY = height - footerH + 10;
    const sparkH = footerH - 22;
    const binW = plotW / sparkline.counts.length;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.7)';
    ctx.beginPath();
    ctx.roundRect(plotX, sparkY, plotW, sparkH, 6);
    ctx.fill();

    sparkline.counts.forEach((val, idx) => {
      const h = (val / sparkline.maxVal) * (sparkH - 6);
      const bx = plotX + idx * binW;
      const binFrac = idx / sparkline.counts.length;
      const active = binFrac <= timelineProgress;
      ctx.fillStyle = active ? 'rgba(56, 189, 248, 0.72)' : 'rgba(148, 163, 184, 0.2)';
      ctx.fillRect(bx + 0.5, sparkY + sparkH - h - 2, Math.max(1, binW - 1.2), Math.max(1, h));
    });

    // Sparkline progress marker
    const sparkCursorX = plotX + timelineProgress * plotW;
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(sparkCursorX, sparkY);
    ctx.lineTo(sparkCursorX, sparkY + sparkH);
    ctx.stroke();

    // Left label for sparkline
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '500 11px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#64748b';
    ctx.fillText('全局活跃密度', 20, sparkY + sparkH / 2);

    // 10. Finale Pie / Donut Chart Overlay (at end of animation)
    if (finaleProgress > 0) {
      const overlayAlpha = easeOutCubic(Math.min(1, finaleProgress / 0.22));
      const sweepT = easeOutCubic(Math.min(1, Math.max(0, (finaleProgress - 0.05) / 0.45)));
      const legendT = easeOutCubic(Math.min(1, Math.max(0, (finaleProgress - 0.12) / 0.42)));

      // Frosted dark backdrop
      ctx.save();
      ctx.fillStyle = `rgba(7, 11, 20, ${0.88 * overlayAlpha})`;
      ctx.fillRect(0, 0, width, height);

      // Center card
      const cardW = Math.min(860, width - 48);
      const cardH = Math.min(480, height - 44);
      const cardX = (width - cardW) / 2;
      const cardY = (height - cardH) / 2;

      ctx.globalAlpha = overlayAlpha;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.24)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(cardX, cardY, cardW, cardH, 18);
      ctx.fill();
      ctx.stroke();

      // Card Header
      const metricLabel = metricMode === 'commits' ? 'Commit 数' : '增减行数 (合并)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = '700 20px Inter, system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(`贡献占比总结 · ${metricLabel}`, cardX + 28, cardY + 22);

      ctx.font = '500 12.5px Inter, system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(
        `${data.repoName}   (${formatDate(data.startTime)} ~ ${formatDate(data.endTime)})`,
        cardX + 28,
        cardY + 50
      );

      // Prepare pie data sorted descending by selected metric
      const pieItems = [...data.authors]
        .map((a) => ({
          author: a,
          value: metricMode === 'commits' ? a.totalCommits : a.totalLines,
          color: authorMeta.colorMap.get(a.id) || '#38bdf8',
        }))
        .filter((item) => item.value > 0)
        .sort((a, b) => b.value - a.value);

      const grandTotal = Math.max(
        1,
        pieItems.reduce((sum, item) => sum + item.value, 0)
      );

      // Pie geometry (left half of card)
      const contentTop = cardY + 84;
      const contentH = cardH - 104;
      const pieAreaW = cardW * 0.48;
      const cx = cardX + pieAreaW * 0.52;
      const cy = contentTop + contentH * 0.5;
      const outerR = Math.min(pieAreaW * 0.37, contentH * 0.44);
      const innerR = outerR * 0.54;

      const totalAngle = Math.PI * 2 * sweepT;
      let startAngle = -Math.PI / 2;

      pieItems.forEach((item) => {
        const share = item.value / grandTotal;
        const sliceAngle = share * totalAngle;
        if (sliceAngle <= 0.001) return;

        const endAngle = startAngle + sliceAngle;
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, startAngle, endAngle);
        ctx.arc(cx, cy, innerR, endAngle, startAngle, true);
        ctx.closePath();
        ctx.fillStyle = item.color;
        ctx.fill();

        // Crisp dark separator between slices
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Percentage label on slice if >= 5.5% and sweep almost done
        if (share >= 0.055 && sweepT > 0.75) {
          const mid = (startAngle + endAngle) / 2;
          const labelR = (outerR + innerR) / 2;
          const lx = cx + Math.cos(mid) * labelR;
          const ly = cy + Math.sin(mid) * labelR;
          ctx.fillStyle = '#070b14';
          ctx.font = '700 11px Inter, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(`${(share * 100).toFixed(1)}%`, lx, ly);
        }

        startAngle = endAngle;
      });

      // Center Donut Total Text
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#94a3b8';
      ctx.font = '500 11.5px Inter, system-ui, sans-serif';
      ctx.fillText(metricMode === 'commits' ? '总 Commit 数' : '总增减行数', cx, cy - 12);

      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 22px "JetBrains Mono", Inter, monospace';
      ctx.fillText(formatNumber(Math.round(grandTotal * sweepT)), cx, cy + 12);

      // Right-side Ranked Legend List
      const legendX = cardX + pieAreaW + 14;
      const legendW = cardW - pieAreaW - 42;
      const maxVisible = Math.min(pieItems.length, 10);
      const rowH = Math.min(34, contentH / Math.max(1, maxVisible));

      ctx.save();
      ctx.globalAlpha = overlayAlpha * legendT;
      for (let i = 0; i < maxVisible; i++) {
        const item = pieItems[i];
        const share = (item.value / grandTotal) * 100;
        const ry = contentTop + i * rowH + rowH / 2 + (1 - legendT) * 12;

        // Subtle row highlight for top 3
        if (i < 3) {
          ctx.fillStyle = 'rgba(30, 41, 59, 0.5)';
          ctx.beginPath();
          ctx.roundRect(legendX - 8, ry - rowH * 0.42, legendW + 12, rowH * 0.84, 7);
          ctx.fill();
        }

        // Color dot
        ctx.beginPath();
        ctx.arc(legendX + 6, ry, 5, 0, Math.PI * 2);
        ctx.fillStyle = item.color;
        ctx.fill();

        // Rank + Name
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = '500 12.5px Inter, system-ui, sans-serif';
        ctx.fillStyle = '#f1f5f9';
        const maxLabelW = legendW - 135;
        let nameStr = `${i + 1}. ${item.author.name}`;
        while (nameStr.length > 4 && ctx.measureText(nameStr).width > maxLabelW) {
          nameStr = nameStr.slice(0, -1);
        }
        if (nameStr !== `${i + 1}. ${item.author.name}`) nameStr += '…';
        ctx.fillText(nameStr, legendX + 20, ry);

        // Value + Percentage
        ctx.textAlign = 'right';
        ctx.font = '600 12px "JetBrains Mono", Inter, monospace';
        ctx.fillStyle = item.color;
        ctx.fillText(`${share.toFixed(1)}%`, legendX + legendW, ry);

        ctx.fillStyle = '#94a3b8';
        ctx.font = '500 11.5px "JetBrains Mono", Inter, monospace';
        ctx.fillText(formatNumber(item.value), legendX + legendW - 56, ry);
      }
      ctx.restore();
      ctx.restore();
    }

    ctx.restore();
  }, [data, progress, viewMode, metricMode, sortMode, sortedAuthors, authorMeta, sparkline, canvasRef]);

  return (
    <div ref={containerRef} className="canvas-stage">
      <canvas ref={canvasRef} />
    </div>
  );
};
