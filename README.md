# Repo Vision

输入任意 GitHub 仓库，自动生成开发者时间线泳道脉冲动画与结尾贡献占比饼图，并支持浏览器一键录制导出 60fps 视频。

🔗 **在线体验（GitHub Pages）**：https://moranfanhua.github.io/repo_vision/

## 功能特性

- **GitHub 仓库直连**：输入 `owner/repo` 或完整 GitHub 链接即可直接拉取全量历史贡献数据与 Release 里程碑（支持分享直达链接 `?repo=owner/repo`）。
- **多轨时间线泳道脉冲**：支持「全量扫描」与「滑动窗口」双视图模式，实时展示每位开发者的活跃周期与提交爆发点。
- **双维度指标切换**：
  - `Commit 数`
  - `增减行数 (合并)`（`additions + deletions`）
- **结尾贡献占比饼图**：时间线结束时自动平滑过渡到贡献占比环形图与 Top 贡献者排名。
- **一键导出视频**：基于浏览器原生 `Canvas.captureStream` + `MediaRecorder`，无需后端即可导出 60fps WebM 视频。
- **本地 CLI 提取**：内置零依赖提取脚本，支持私有库、GitLab 或超大型本地仓库导入。

## 本地开发

```bash
npm install
npm run dev
```

## 本地仓库提取（可选）

```bash
node cli/extract-git.mjs /path/to/your/repo ./timeline.json
```

在网页右上角点击 **加载仓库 → 导入本地 JSON** 拖入 `timeline.json` 即可。
