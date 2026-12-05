import { AuthorInfo, CommitEvent, TagEvent, TimelineData } from '../types';

export interface GitHubFetchOptions {
  repoInput: string;
  token?: string;
  maxAuthors?: number;
  onProgress?: (status: string) => void;
}

interface GitHubContributorStat {
  total: number;
  author: {
    login: string;
    avatar_url?: string;
    type?: string;
  } | null;
  weeks: Array<{
    w: number; // unix seconds (start of week)
    a: number; // additions
    d: number; // deletions
    c: number; // commits
  }>;
}

interface GitHubRelease {
  tag_name: string;
  published_at?: string;
  created_at?: string;
}

export function parseGitHubRepo(input: string): { owner: string; repo: string } | null {
  const trimmed = input.trim().replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!trimmed) return null;

  // Match full URL: https://github.com/owner/repo/...
  const urlMatch = trimmed.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i);
  if (urlMatch) {
    return { owner: urlMatch[1], repo: urlMatch[2] };
  }

  // Match shorthand: owner/repo
  const shortMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (shortMatch) {
    return { owner: shortMatch[1], repo: shortMatch[2] };
  }

  return null;
}

function buildHeaders(token?: string): HeadersInit {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };
  if (token?.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchGitHubTimeline({
  repoInput,
  token,
  maxAuthors = 15,
  onProgress,
}: GitHubFetchOptions): Promise<TimelineData> {
  const parsed = parseGitHubRepo(repoInput);
  if (!parsed) {
    throw new Error('仓库格式无效，请输入 owner/repo 或完整的 GitHub 仓库链接。');
  }

  const { owner, repo } = parsed;
  const headers = buildHeaders(token);
  const baseUrl = `https://api.github.com/repos/${owner}/${repo}`;

  onProgress?.(`正在连接 GitHub 仓库 ${owner}/${repo}...`);

  // 1. Fetch contributor weekly stats (retries on 202 Accepted while GitHub computes cache)
  let stats: GitHubContributorStat[] | null = null;
  const maxRetries = 7;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const res = await fetch(`${baseUrl}/stats/contributors`, { headers });

    if (res.status === 202) {
      onProgress?.(`GitHub 正在实时统计仓库历史 (${attempt}/${maxRetries})...`);
      await sleep(1600);
      continue;
    }

    if (res.status === 404) {
      throw new Error(`找不到仓库 ${owner}/${repo}（若是私有仓库，请在下方填入 GitHub Token）。`);
    }

    if (res.status === 403 || res.status === 429) {
      const remaining = res.headers.get('X-RateLimit-Remaining');
      if (remaining === '0') {
        throw new Error(
          'GitHub 匿名 API 请求次数已达每小时上限（60次）。请填入 GitHub Personal Access Token（可提升至 5000 次/小时）后重试。'
        );
      }
      throw new Error(`GitHub API 拒绝访问 (${res.status})，请检查 Token 权限。`);
    }

    if (res.status === 422) {
      throw new Error(
        `仓库 ${owner}/${repo} 提交数超过 GitHub 统计接口上限（10,000+），建议使用项目自带的本地 CLI 提取 JSON 导入。`
      );
    }

    if (!res.ok) {
      throw new Error(`GitHub API 请求失败 (HTTP ${res.status})`);
    }

    const json = await res.json();
    if (Array.isArray(json)) {
      stats = json as GitHubContributorStat[];
      break;
    }
    await sleep(1200);
  }

  if (!stats || stats.length === 0) {
    throw new Error('未能获取到贡献者统计数据，可能是空仓库或 GitHub 统计尚未就绪，请稍后再试。');
  }

  onProgress?.('正在拉取 Release 里程碑与构建时间线...');

  // 2. Fetch releases for milestone tags (best-effort)
  let tags: TagEvent[] = [];
  try {
    const relRes = await fetch(`${baseUrl}/releases?per_page=25`, { headers });
    if (relRes.ok) {
      const relJson = (await relRes.json()) as GitHubRelease[];
      tags = relJson
        .map((r) => ({
          name: r.tag_name,
          t: new Date(r.published_at || r.created_at || '').getTime(),
        }))
        .filter((t) => Number.isFinite(t.t))
        .sort((a, b) => a.t - b.t);
    }
  } catch {
    // Releases are optional
  }

  // 3. Transform contributors & weekly buckets into TimelineData
  const validContributors = stats
    .filter((item) => item.author && item.total > 0 && item.author.type !== 'Bot')
    .map((item) => {
      const activeWeeks = item.weeks.filter((w) => w.c > 0 || w.a > 0 || w.d > 0);
      const totalLines = activeWeeks.reduce((sum, w) => sum + w.a + w.d, 0);
      const totalCommits = activeWeeks.reduce((sum, w) => sum + w.c, 0);
      const firstCommitAt = activeWeeks.length > 0 ? activeWeeks[0].w * 1000 : Date.now();
      const lastCommitAt =
        activeWeeks.length > 0 ? activeWeeks[activeWeeks.length - 1].w * 1000 : firstCommitAt;

      return {
        login: item.author!.login,
        avatarUrl: item.author!.avatar_url,
        totalCommits,
        totalLines,
        firstCommitAt,
        lastCommitAt,
        activeWeeks,
      };
    })
    .filter((c) => c.activeWeeks.length > 0)
    .sort((a, b) => b.totalCommits - a.totalCommits);

  const selected = maxAuthors > 0 ? validContributors.slice(0, maxAuthors) : validContributors;

  if (selected.length === 0) {
    throw new Error('过滤后未找到有效的开发者提交记录。');
  }

  const authors: AuthorInfo[] = [];
  const commits: CommitEvent[] = [];

  selected.forEach((contributor, idx) => {
    const id = `gh_${idx}`;
    authors.push({
      id,
      name: contributor.login,
      email: `${contributor.login}@users.noreply.github.com`,
      avatarUrl: contributor.avatarUrl,
      totalCommits: contributor.totalCommits,
      totalLines: contributor.totalLines,
      firstCommitAt: contributor.firstCommitAt,
      lastCommitAt: contributor.lastCommitAt,
    });

    for (const week of contributor.activeWeeks) {
      if (week.c === 0 && week.a === 0 && week.d === 0) continue;
      // Offset timestamp slightly within the week (Wednesday noon) for cleaner visual spread
      const t = week.w * 1000 + 3 * 24 * 3600 * 1000;
      commits.push({
        h: `W${new Date(t).toISOString().slice(2, 10).replace(/-/g, '')}`,
        a: id,
        t,
        add: week.a,
        del: week.d,
        f: 0,
        c: Math.max(1, week.c),
        m: `当周 ${week.c} 次提交 (+${week.a.toLocaleString()} / -${week.d.toLocaleString()})`,
      });
    }
  });

  commits.sort((a, b) => a.t - b.t);

  const startTime = commits[0].t;
  const endTime = commits[commits.length - 1].t;
  const filteredTags = tags.filter((tag) => tag.t >= startTime && tag.t <= endTime);

  return {
    version: 1,
    repoName: `${owner}/${repo}`,
    generatedAt: new Date().toISOString(),
    startTime,
    endTime,
    authors,
    commits,
    tags: filteredTags,
  };
}
