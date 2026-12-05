import { TimelineData, AuthorInfo, CommitEvent, TagEvent } from '../types';

/**
 * Generates a realistic, deterministic 18-month open-source repo timeline
 * so users can preview the swimlane pulse animation immediately without uploading a file.
 */
export function generateSampleTimeline(): TimelineData {
  // Deterministic PRNG (Mulberry32)
  let seed = 20260401;
  const rand = () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const startMs = new Date('2025-01-05T09:00:00Z').getTime();
  const endMs = new Date('2026-06-25T18:00:00Z').getTime();
  const span = endMs - startMs;

  const profiles = [
    { name: 'Alice Chen', email: 'alice@example.com', join: 0.0, leave: 1.0, rate: 1.0 },
    { name: 'Bob Zhang', email: 'bob@example.com', join: 0.03, leave: 0.98, rate: 0.85 },
    { name: 'Carol Lin', email: 'carol@example.com', join: 0.14, leave: 0.95, rate: 0.72 },
    { name: 'David Wu', email: 'david@example.com', join: 0.22, leave: 0.72, rate: 0.65 },
    { name: 'Elena Ross', email: 'elena@example.com', join: 0.35, leave: 1.0, rate: 0.78 },
    { name: 'Frank Liu', email: 'frank@example.com', join: 0.48, leave: 0.92, rate: 0.55 },
    { name: 'Grace Park', email: 'grace@example.com', join: 0.62, leave: 1.0, rate: 0.68 },
    { name: 'Henry Ma', email: 'henry@example.com', join: 0.75, leave: 1.0, rate: 0.45 },
  ];

  const messages = [
    'feat(core): add streaming timeline parser',
    'fix(canvas): prevent HiDPI blur on retina screens',
    'perf(render): optimize pulse ripple batching',
    'feat(cli): support .mailmap author merging',
    'refactor(state): extract playback clock hook',
    'docs(readme): add CLI usage examples',
    'feat(export): wire MediaRecorder WebM pipeline',
    'fix(layout): handle long contributor names gracefully',
    'style(ui): refine dark studio toolbar contrast',
    'feat(tags): render release milestone markers',
    'test(parser): add lockfile exclusion unit tests',
    'chore(deps): bump vite and typescript',
  ];

  const commits: CommitEvent[] = [];

  // Create sprint burst windows to make the swimlane pulse look organic
  const burstCenters = [0.12, 0.3, 0.52, 0.74, 0.9];

  profiles.forEach((p, idx) => {
    const id = `a${idx}`;
    const count = Math.floor(35 + p.rate * 55);
    for (let i = 0; i < count; i++) {
      // Bias slightly towards sprint bursts
      let frac = p.join + rand() * (p.leave - p.join);
      if (rand() < 0.42) {
        const center = burstCenters[Math.floor(rand() * burstCenters.length)];
        if (center >= p.join && center <= p.leave) {
          frac = Math.min(p.leave, Math.max(p.join, center + (rand() - 0.5) * 0.08));
        }
      }
      const t = Math.round(startMs + frac * span);
      const isBig = rand() < 0.14;
      const add = Math.round((isBig ? 180 : 12) + rand() * (isBig ? 420 : 95));
      const del = Math.round(rand() * (isBig ? 160 : 40));
      const f = Math.max(1, Math.round(1 + rand() * (isBig ? 12 : 4)));
      const msg = messages[Math.floor(rand() * messages.length)];
      const h = Math.floor(rand() * 0xfffffff)
        .toString(16)
        .padStart(7, '0')
        .slice(0, 7);

      commits.push({ h, a: id, t, add, del, f, m: msg });
    }
  });

  commits.sort((a, b) => a.t - b.t);

  const authorMap = new Map<string, AuthorInfo>();
  profiles.forEach((p, idx) => {
    const id = `a${idx}`;
    const own = commits.filter((c) => c.a === id);
    authorMap.set(id, {
      id,
      name: p.name,
      email: p.email,
      totalCommits: own.length,
      totalLines: own.reduce((s, c) => s + c.add + c.del, 0),
      firstCommitAt: own[0]?.t ?? startMs,
      lastCommitAt: own[own.length - 1]?.t ?? endMs,
    });
  });

  const tags: TagEvent[] = [
    { name: 'v0.1.0-alpha', t: Math.round(startMs + span * 0.14) },
    { name: 'v0.5.0-beta', t: Math.round(startMs + span * 0.34) },
    { name: 'v1.0.0', t: Math.round(startMs + span * 0.55) },
    { name: 'v1.5.0', t: Math.round(startMs + span * 0.76) },
    { name: 'v2.0.0', t: Math.round(startMs + span * 0.93) },
  ];

  return {
    version: 1,
    repoName: 'demo/awesome-engine (示例数据)',
    generatedAt: new Date().toISOString(),
    startTime: commits[0].t,
    endTime: commits[commits.length - 1].t,
    authors: Array.from(authorMap.values()),
    commits,
    tags,
  };
}
