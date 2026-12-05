#!/usr/bin/env node
/**
 * Git Timeline Swimlane CLI Extractor
 * Zero-dependency Node.js script that extracts commit history and tags from a local Git repo
 * into a compact JSON format for the Web Swimlane Animator.
 *
 * Usage:
 *   node cli/extract-git.mjs <repo-path> [output.json] [--max-authors 15] [--include-bots] [--mailmap-json map.json]
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_IGNORED_PATTERNS = [
  /package-lock\.json$/i,
  /yarn\.lock$/i,
  /pnpm-lock\.yaml$/i,
  /composer\.lock$/i,
  /Cargo\.lock$/i,
  /poetry\.lock$/i,
  /Gemfile\.lock$/i,
  /\.min\.(js|css)$/i,
  /(^|\/)(dist|build|coverage|node_modules|vendor)\//i,
];

const BOT_PATTERN = /(\[bot\]|dependabot|renovate|github-actions|snyk-bot|greenkeeper)/i;

function printHelp() {
  console.log(`
Git Timeline Swimlane Extractor

Usage:
  node cli/extract-git.mjs <repo-path> [output.json] [options]

Options:
  --max-authors <n>     Limit to top N authors by commit count (default: 15, 0 = unlimited)
  --include-bots        Do not filter out bot accounts
  --mailmap-json <file> Custom JSON mapping {"old@email.com": "Canonical Name"}
  --help, -h            Show this help message
`);
}

function parseArgs(argv) {
  const positional = [];
  let maxAuthors = 15;
  let includeBots = false;
  let mailmapJson = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--max-authors') {
      maxAuthors = Number(argv[++i] ?? 15);
    } else if (arg === '--include-bots') {
      includeBots = true;
    } else if (arg === '--mailmap-json') {
      mailmapJson = argv[++i];
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }

  return {
    repoPath: path.resolve(positional[0] || '.'),
    outputPath: path.resolve(positional[1] || 'timeline.json'),
    maxAuthors,
    includeBots,
    mailmapJson,
  };
}

function runGit(repoPath, args) {
  const res = spawnSync('git', args, {
    cwd: repoPath,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 200, // 200MB buffer for large repos
  });
  if (res.error) {
    throw new Error(`Failed to execute git: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} exited with code ${res.status}:\n${res.stderr}`);
  }
  return res.stdout;
}

function isIgnoredFile(filePath) {
  return DEFAULT_IGNORED_PATTERNS.some((re) => re.test(filePath));
}

function main() {
  const { repoPath, outputPath, maxAuthors, includeBots, mailmapJson } = parseArgs(process.argv.slice(2));

  if (!fs.existsSync(repoPath)) {
    console.error(`Error: repository path does not exist: ${repoPath}`);
    process.exit(1);
  }

  let customMap = {};
  if (mailmapJson && fs.existsSync(mailmapJson)) {
    customMap = JSON.parse(fs.readFileSync(mailmapJson, 'utf8'));
  }

  const repoName = path.basename(repoPath);
  console.log(`Extracting git history from: ${repoPath} ...`);

  // 1. Extract commits with numstat
  const logOutput = runGit(repoPath, [
    'log',
    '--no-merges',
    '--use-mailmap',
    '--numstat',
    '--date=unix',
    '--format=COMMIT_START|%H|%an|%ae|%at|%s',
  ]);

  const rawCommits = [];
  let current = null;

  for (const line of logOutput.split(/\r?\n/)) {
    if (line.startsWith('COMMIT_START|')) {
      if (current) rawCommits.push(current);
      const parts = line.split('|');
      const hash = parts[1];
      const rawName = (parts[2] || 'Unknown').trim();
      const rawEmail = (parts[3] || '').trim().toLowerCase();
      const timestamp = Number(parts[4]) * 1000;
      const message = parts.slice(5).join('|').trim();

      const canonicalName = customMap[rawEmail] || customMap[rawName] || rawName;
      const authorKey = customMap[rawEmail]
        ? canonicalName.toLowerCase()
        : rawEmail || canonicalName.toLowerCase();

      current = {
        hash: hash.slice(0, 7),
        authorKey,
        authorName: canonicalName,
        authorEmail: rawEmail,
        timestamp,
        message,
        additions: 0,
        deletions: 0,
        filesChanged: 0,
      };
    } else if (current && line.trim()) {
      const parts = line.split('\t');
      if (parts.length >= 3) {
        const [addStr, delStr, ...fileParts] = parts;
        const filePath = fileParts.join('\t');
        if (!isIgnoredFile(filePath)) {
          const add = addStr === '-' ? 0 : parseInt(addStr, 10) || 0;
          const del = delStr === '-' ? 0 : parseInt(delStr, 10) || 0;
          current.additions += add;
          current.deletions += del;
          current.filesChanged += 1;
        }
      }
    }
  }
  if (current) rawCommits.push(current);

  // Filter bots & sort chronologically
  const filteredCommits = rawCommits
    .filter((c) => {
      if (includeBots) return true;
      return !BOT_PATTERN.test(c.authorName) && !BOT_PATTERN.test(c.authorEmail);
    })
    .sort((a, b) => a.timestamp - b.timestamp);

  if (filteredCommits.length === 0) {
    console.error('No commits found in repository.');
    process.exit(1);
  }

  // Aggregate author stats
  const authorStats = new Map();
  for (const c of filteredCommits) {
    let stat = authorStats.get(c.authorKey);
    if (!stat) {
      stat = {
        key: c.authorKey,
        name: c.authorName,
        email: c.authorEmail,
        totalCommits: 0,
        totalAdditions: 0,
        totalDeletions: 0,
        firstCommitAt: c.timestamp,
        lastCommitAt: c.timestamp,
      };
      authorStats.set(c.authorKey, stat);
    }
    stat.totalCommits += 1;
    stat.totalAdditions += c.additions;
    stat.totalDeletions += c.deletions;
    stat.lastCommitAt = Math.max(stat.lastCommitAt, c.timestamp);
  }

  let authors = Array.from(authorStats.values()).sort((a, b) => b.totalCommits - a.totalCommits);
  if (maxAuthors > 0 && authors.length > maxAuthors) {
    authors = authors.slice(0, maxAuthors);
  }

  const authorIndexMap = new Map();
  const finalAuthors = authors.map((a, idx) => {
    const id = `a${idx}`;
    authorIndexMap.set(a.key, id);
    return {
      id,
      name: a.name,
      email: a.email,
      totalCommits: a.totalCommits,
      totalLines: a.totalAdditions + a.totalDeletions,
      firstCommitAt: a.firstCommitAt,
      lastCommitAt: a.lastCommitAt,
    };
  });

  const finalCommits = filteredCommits
    .filter((c) => authorIndexMap.has(c.authorKey))
    .map((c) => ({
      h: c.hash,
      a: authorIndexMap.get(c.authorKey),
      t: c.timestamp,
      add: c.additions,
      del: c.deletions,
      f: c.filesChanged,
      m: c.message.slice(0, 120),
    }));

  // 2. Extract git tags for milestone markers
  let tags = [];
  try {
    const tagOutput = runGit(repoPath, [
      'tag',
      '-l',
      '--sort=creatordate',
      '--format=%(refname:short)|%(creatordate:unix)',
    ]);
    const minT = finalCommits[0].t;
    const maxT = finalCommits[finalCommits.length - 1].t;
    tags = tagOutput
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [name, ts] = line.split('|');
        return { name, t: Number(ts) * 1000 };
      })
      .filter((tag) => Number.isFinite(tag.t) && tag.t >= minT && tag.t <= maxT);
  } catch {
    // Tags are optional
  }

  const payload = {
    version: 1,
    repoName,
    generatedAt: new Date().toISOString(),
    startTime: finalCommits[0].t,
    endTime: finalCommits[finalCommits.length - 1].t,
    authors: finalAuthors,
    commits: finalCommits,
    tags,
  };

  fs.writeFileSync(outputPath, JSON.stringify(payload, null, 2), 'utf8');
  console.log(
    `Done! Extracted ${finalCommits.length} commits, ${finalAuthors.length} authors, ${tags.length} tags -> ${outputPath}`
  );
}

main();
