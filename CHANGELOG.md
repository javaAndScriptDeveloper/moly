# Changelog

## 0.1.3 · 2026-12-23

### New

- **Moly updates itself: it looks for a new release every hour, downloads it and installs it when you restart or quit.**
- **One card at the bottom right offers Moly, Claude Code and Codex updates, each with a Later button, and shows what’s new in Moly.**
- **Update Claude Code or Codex while agents work: their sessions restart on the new version and continue.**
- A new app icon.
- After you connect a GitHub account, Moly asks for a GitHub star, and asks again every few days until one is given.

### Improved

- Long text in choice menus wraps onto the next line instead of scrolling sideways.

### Fixed

- A Claude Code or Codex update that Moly found is no longer forgotten when Moly restarts.
- A pin on the preview takes its picture only after the page has finished drawing.
- `git init` works inside a session.

## 0.1.0 · 2026-12-18

- First public release.
- Spaces: projects grouped with their own accounts, tools and settings.
- Every task runs in its own git worktree, with Claude Code, Codex and Grok side by side.
- One board shows every session: working, waiting for you or done, and the files each one changed.
- Several Claude and ChatGPT accounts per agent, with usage shown and an optional switch when one reaches its limit.
- An orchestrator that plans goals into tasks, hands them to agents, runs review checks and merges the result.
- Skill flows: review steps a task passes before it is done.
- A skills library with packs, presets, usage and a git backup.
- Linear, Jira and GitHub: tickets, issues and pull requests next to the work.
- A live preview of your web app with a picker that sends what you point at to the agent.
- Image, video and audio generation through Higgsfield.
- English, Spanish, French, Ukrainian and Russian.
- macOS on Apple silicon; a Windows installer built from source.
