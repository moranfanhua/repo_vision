import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Globe,
  Video,
  Square,
  GitCommitHorizontal,
  PieChart,
} from 'lucide-react';
import { MetricMode, SortMode, TimelineData, ViewMode } from './types';
import { fetchGitHubTimeline } from './utils/githubFetcher';
import { SwimlaneCanvas, TIMELINE_PHASE_END } from './components/SwimlaneCanvas';
import { DropZoneModal } from './components/DropZoneModal';

const BASE_DURATION_SEC = 22; // ~17.6s swimlane + ~4.4s finale pie chart at 1x speed
const SPEEDS = [0.5, 1, 2, 4];

function formatDateShort(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function App() {
  const [data, setData] = useState<TimelineData | null>(null);
  const [progress, setProgress] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [viewMode, setViewMode] = useState<ViewMode>('sweep');
  const [metricMode, setMetricMode] = useState<MetricMode>('commits');
  const [sortMode, setSortMode] = useState<SortMode>('commits');
  const [showImport, setShowImport] = useState(false);
  const [isRecording, setIsRecording] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const lastFrameRef = useRef<number | null>(null);

  // Support shareable URL ?repo=owner/repo on GitHub Pages
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const repoParam = params.get('repo');
    if (!repoParam) return;
    let cancelled = false;
    fetchGitHubTimeline({ repoInput: repoParam })
      .then((loaded) => {
        if (!cancelled) {
          setData(loaded);
          setProgress(0);
          setIsPlaying(true);
        }
      })
      .catch(() => {
        // Ignore auto-load errors; landing card remains available
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const stopRecording = useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
    setIsRecording(false);
  }, []);

  // Animation loop
  useEffect(() => {
    if (!isPlaying || !data) {
      lastFrameRef.current = null;
      return;
    }

    let rafId = 0;
    const tick = (now: number) => {
      if (lastFrameRef.current === null) {
        lastFrameRef.current = now;
      }
      const dtSec = (now - lastFrameRef.current) / 1000;
      lastFrameRef.current = now;

      setProgress((prev) => {
        const next = prev + (dtSec * speed) / BASE_DURATION_SEC;
        if (next >= 1) {
          setIsPlaying(false);
          if (recorderRef.current && recorderRef.current.state === 'recording') {
            setTimeout(() => stopRecording(), 400);
          }
          return 1;
        }
        return next;
      });

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, speed, data, stopRecording]);

  const handleLoadData = (loaded: TimelineData) => {
    setData(loaded);
    setProgress(0);
    setIsPlaying(true);
  };

  const handleTogglePlay = () => {
    if (!data) return;
    if (progress >= 1) {
      setProgress(0);
      setIsPlaying(true);
    } else {
      setIsPlaying((p) => !p);
    }
  };

  const handleRestart = () => {
    if (!data) return;
    setProgress(0);
    setIsPlaying(true);
  };

  const handleStartExport = () => {
    const canvas = canvasRef.current;
    if (!data || !canvas || typeof MediaRecorder === 'undefined') {
      alert('当前浏览器不支持 Canvas MediaRecorder 导出，请使用最新版 Chrome / Edge。');
      return;
    }

    const mimeTypes = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = mimeTypes.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';

    const stream = canvas.captureStream(60);
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 10_000_000,
    });

    recordedChunksRef.current = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        recordedChunksRef.current.push(e.data);
      }
    };

    recorder.onstop = () => {
      const blob = new Blob(recordedChunksRef.current, { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const safeName = data.repoName.replace(/[^a-zA-Z0-9_-]+/g, '_');
      a.href = url;
      a.download = `${safeName}_vision.webm`;
      a.click();
      URL.revokeObjectURL(url);
    };

    recorderRef.current = recorder;
    setProgress(0);
    setIsRecording(true);
    setIsPlaying(true);
    recorder.start(100);
  };

  const timelineFrac = Math.min(1, progress / TIMELINE_PHASE_END);
  const isInFinale = progress > TIMELINE_PHASE_END;
  const currentMs = data
    ? data.startTime + timelineFrac * Math.max(1, data.endTime - data.startTime)
    : 0;

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand-group">
          <div className="brand-logo">
            <GitCommitHorizontal size={20} />
          </div>
          <div className="repo-meta">
            <h1>Repo Vision</h1>
            <p>
              {data
                ? `${data.authors.length} 位贡献者 · ${data.authors
                    .reduce((sum, a) => sum + a.totalCommits, 0)
                    .toLocaleString()} 次提交 · ${data.tags.length} 个里程碑`
                : 'Git 贡献时间线泳道与占比可视化'}
            </p>
          </div>
        </div>

        <div className="header-actions">
          <div className="segmented" title="贡献指标">
            <button className={metricMode === 'commits' ? 'active' : ''} onClick={() => setMetricMode('commits')}>
              Commit 数
            </button>
            <button className={metricMode === 'lines' ? 'active' : ''} onClick={() => setMetricMode('lines')}>
              增减行数 (合并)
            </button>
          </div>

          {data && (
            <>
              <div className="segmented" title="视图模式">
                <button className={viewMode === 'sweep' ? 'active' : ''} onClick={() => setViewMode('sweep')}>
                  全量扫描
                </button>
                <button className={viewMode === 'window' ? 'active' : ''} onClick={() => setViewMode('window')}>
                  滑动窗口
                </button>
              </div>

              <div className="segmented" title="泳道排序">
                <button className={sortMode === 'commits' ? 'active' : ''} onClick={() => setSortMode('commits')}>
                  按总贡献
                </button>
                <button
                  className={sortMode === 'firstCommit' ? 'active' : ''}
                  onClick={() => setSortMode('firstCommit')}
                >
                  按入场时间
                </button>
              </div>

              <button className="btn" onClick={() => setShowImport(true)}>
                <Globe size={14} />
                切换仓库
              </button>

              {!isRecording ? (
                <button className="btn btn-primary" onClick={handleStartExport}>
                  <Video size={14} />
                  导出视频 (WebM)
                </button>
              ) : (
                <button className="btn btn-danger" onClick={stopRecording}>
                  <Square size={14} />
                  停止录制
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {!data ? (
        <DropZoneModal inline onLoadData={handleLoadData} />
      ) : (
        <>
          <main style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex' }}>
            <SwimlaneCanvas
              data={data}
              progress={progress}
              viewMode={viewMode}
              metricMode={metricMode}
              sortMode={sortMode}
              canvasRef={canvasRef}
            />

            {isRecording && (
              <div className="recording-badge">
                <span className="recording-dot" />
                正在录制 60fps 视频 ({Math.round(progress * 100)}%)
              </div>
            )}
          </main>

          <footer className="control-bar">
            <div className="scrubber-row">
              <span className="time-label">{formatDateShort(data.startTime)}</span>
              <input
                type="range"
                className="scrubber"
                min={0}
                max={1000}
                value={Math.round(progress * 1000)}
                onChange={(e) => {
                  setProgress(Number(e.target.value) / 1000);
                }}
              />
              <span className="time-label right">{formatDateShort(data.endTime)}</span>
            </div>

            <div className="controls-row">
              <div className="controls-left">
                <button className="btn btn-primary" onClick={handleTogglePlay}>
                  {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                  {isPlaying ? '暂停' : progress >= 1 ? '重播' : '播放'}
                </button>
                <button className="btn" onClick={handleRestart}>
                  <RotateCcw size={14} />
                  重置
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    setProgress(1);
                    setIsPlaying(false);
                  }}
                  title="直接查看结尾贡献饼图"
                >
                  <PieChart size={14} />
                  结尾饼图
                </button>
                <span className="control-label" style={{ marginLeft: 6 }}>
                  {isInFinale ? (
                    <strong style={{ color: '#818cf8' }}>结尾总结 · 贡献饼图</strong>
                  ) : (
                    <>
                      当前时间：<strong style={{ color: '#e2e8f0' }}>{formatDateShort(currentMs)}</strong>
                    </>
                  )}
                </span>
              </div>

              <div className="controls-right">
                <span className="control-label">倍速</span>
                <div className="segmented">
                  {SPEEDS.map((s) => (
                    <button key={s} className={speed === s ? 'active' : ''} onClick={() => setSpeed(s)}>
                      {s}x
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </footer>
        </>
      )}

      {showImport && <DropZoneModal onClose={() => setShowImport(false)} onLoadData={handleLoadData} />}
    </div>
  );
}
