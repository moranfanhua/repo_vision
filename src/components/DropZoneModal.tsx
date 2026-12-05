import React, { useRef, useState } from 'react';
import { Upload, X, Copy, Check, Globe, Loader2, KeyRound } from 'lucide-react';
import { TimelineData } from '../types';
import { fetchGitHubTimeline } from '../utils/githubFetcher';

interface DropZoneModalProps {
  onClose: () => void;
  onLoadData: (data: TimelineData) => void;
}

const CLI_CMD = 'node cli/extract-git.mjs /path/to/your/repo ./timeline.json';
const PRESETS = ['vitejs/vite', 'vuejs/core', 'shadcn-ui/ui', 'sveltejs/svelte'];

export const DropZoneModal: React.FC<DropZoneModalProps> = ({ onClose, onLoadData }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<'github' | 'json'>('github');

  // GitHub fetch state
  const [repoInput, setRepoInput] = useState('');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [maxAuthors, setMaxAuthors] = useState(15);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  // Local JSON state
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);

  const [error, setError] = useState<string | null>(null);

  const handleGitHubSubmit = async (e?: React.FormEvent, overrideRepo?: string) => {
    e?.preventDefault();
    const target = (overrideRepo ?? repoInput).trim();
    if (!target) {
      setError('请输入 GitHub 仓库地址，例如 vitejs/vite');
      return;
    }

    setError(null);
    setLoading(true);
    setStatus('正在请求 GitHub API...');

    try {
      const timeline = await fetchGitHubTimeline({
        repoInput: target,
        token,
        maxAuthors,
        onProgress: (msg) => setStatus(msg),
      });
      onLoadData(timeline);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载 GitHub 仓库失败');
    } finally {
      setLoading(false);
      setStatus(null);
    }
  };

  const handleFile = async (file: File) => {
    setError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as TimelineData;
      if (!parsed || !Array.isArray(parsed.authors) || !Array.isArray(parsed.commits)) {
        throw new Error('JSON 格式不符合规范，请使用 cli/extract-git.mjs 导出。');
      }
      if (parsed.commits.length === 0) {
        throw new Error('该文件不包含任何提交记录。');
      }
      onLoadData(parsed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '解析 JSON 失败');
    }
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(CLI_CMD);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="modal-backdrop" onClick={loading ? undefined : onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>加载仓库贡献数据</h2>
          <button className="btn" onClick={onClose} disabled={loading} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="modal-tabs">
          <button
            className={`btn ${tab === 'github' ? 'btn-primary' : ''}`}
            onClick={() => {
              setTab('github');
              setError(null);
            }}
            disabled={loading}
          >
            <Globe size={14} />
            GitHub 仓库直连
          </button>
          <button
            className={`btn ${tab === 'json' ? 'btn-primary' : ''}`}
            onClick={() => {
              setTab('json');
              setError(null);
            }}
            disabled={loading}
          >
            <Upload size={14} />
            导入本地 JSON
          </button>
        </div>

        {tab === 'github' ? (
          <form onSubmit={handleGitHubSubmit}>
            <div className="form-group">
              <label htmlFor="gh-repo">GitHub 仓库（支持 owner/repo 或完整链接）</label>
              <input
                id="gh-repo"
                className="text-input"
                type="text"
                placeholder="例如：vitejs/vite 或 https://github.com/vuejs/core"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                disabled={loading}
                autoFocus
              />
            </div>

            <div className="preset-row">
              <span className="control-label">快速体验：</span>
              {PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="preset-chip"
                  disabled={loading}
                  onClick={() => {
                    setRepoInput(preset);
                    handleGitHubSubmit(undefined, preset);
                  }}
                >
                  {preset}
                </button>
              ))}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                marginBottom: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="control-label">展示贡献者上限</span>
                <div className="segmented">
                  {[10, 15, 20].map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={maxAuthors === n ? 'active' : ''}
                      onClick={() => setMaxAuthors(n)}
                      disabled={loading}
                    >
                      Top {n}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                className="btn"
                style={{ padding: '5px 9px', fontSize: 11.5 }}
                onClick={() => setShowToken((s) => !s)}
                disabled={loading}
              >
                <KeyRound size={12} />
                {showToken ? '隐藏 Token' : '可选：GitHub Token'}
              </button>
            </div>

            {showToken && (
              <div className="form-group">
                <label htmlFor="gh-token">
                  GitHub Personal Access Token（仅在浏览器直连 api.github.com，用于私有库或突破每小时 60 次限流）
                </label>
                <input
                  id="gh-token"
                  className="text-input"
                  type="password"
                  placeholder="ghp_xxxxxxxxxxxx"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  disabled={loading}
                />
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: '100%', justifyContent: 'center', padding: '10px 14px', fontSize: 13.5 }}
              disabled={loading}
            >
              {loading ? <Loader2 size={15} className="spin" /> : <Globe size={15} />}
              {loading ? '正在获取仓库数据...' : '生成时间线动画'}
            </button>

            {status && (
              <div className="status-text">
                <Loader2 size={14} className="spin" />
                <span>{status}</span>
              </div>
            )}
            {error && <div className="error-text">{error}</div>}
          </form>
        ) : (
          <>
            <div
              className={`dropzone ${dragging ? 'dragging' : ''}`}
              onClick={() => inputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const file = e.dataTransfer.files?.[0];
                if (file) handleFile(file);
              }}
            >
              <Upload size={28} color="#38bdf8" />
              <p>点击选择或拖拽 timeline.json 到此处</p>
              <span>适用于私有仓库、GitLab 或超大型本地仓库（纯浏览器解析，不上传数据）</span>
              <input
                ref={inputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleFile(file);
                }}
              />
            </div>

            {error && <div className="error-text">{error}</div>}

            <div className="cli-box">
              <div className="cli-box-title">
                <span>本地仓库提取命令：</span>
                <button className="btn" style={{ padding: '4px 8px', fontSize: '11px' }} onClick={handleCopy}>
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? '已复制' : '复制命令'}
                </button>
              </div>
              <div className="cli-code">{CLI_CMD}</div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
