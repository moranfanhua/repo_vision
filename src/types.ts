export interface AuthorInfo {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string;
  totalCommits: number;
  totalLines: number;
  firstCommitAt: number;
  lastCommitAt: number;
}

export interface CommitEvent {
  /** Short commit hash or bucket id */
  h: string;
  /** Author ID */
  a: string;
  /** Unix timestamp in milliseconds */
  t: number;
  /** Lines added */
  add: number;
  /** Lines deleted */
  del: number;
  /** Files changed */
  f: number;
  /** Commit message subject or weekly summary */
  m: string;
  /** Number of commits represented by this event (defaults to 1; >1 for GitHub weekly buckets) */
  c?: number;
}

export interface TagEvent {
  name: string;
  t: number;
}

export interface TimelineData {
  version: number;
  repoName: string;
  generatedAt: string;
  startTime: number;
  endTime: number;
  authors: AuthorInfo[];
  commits: CommitEvent[];
  tags: TagEvent[];
}

export type ViewMode = 'sweep' | 'window';
export type MetricMode = 'commits' | 'lines';
export type SortMode = 'commits' | 'firstCommit';
