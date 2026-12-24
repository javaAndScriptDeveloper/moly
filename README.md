<img align="right" src=".github/readme/icon.png" width="84" alt="">

# Moly

**Build software with AI agents, even if you don’t read code.** Moly is a minimalistic, open-source
agentic development environment (ADE).

Describe your goal in plain words. Moly’s **orchestrator** breaks it into tasks and proposes a plan.
Once you approve it, coding agents work in parallel. They ask for your input only when the decision
is yours.

[**Download Moly for Mac or Windows**](https://github.com/molylab/moly/releases/latest)

You need a Mac with Apple silicon and macOS 13 or later, or a Windows PC (x64).

Prefer to build it yourself? See [Build from source](BUILDING.md), or send this to your coding agent:

`Build and install Moly from https://github.com/molylab/moly`

![Moly turns a request for a notes app into a plan of five tasks. After approval, Claude and Codex agents build four of them at once.](.github/readme/orchestrator.gif)

Agents work in a separate copy of the project for each task (a Git worktree). Each task must pass
your checks before Moly merges it back into the project.

## What counts as done?

You decide. Put together a **review preset**: a short list of checks made from agent skills, such as
an audit, a code review or a test check. Choose it for the orchestrator or for new sessions, and every
task goes through it before it counts as done.

Each check looks at the work with fresh eyes and lists what it found. The agent fixes each remark or
explains why it left it.

![A review preset of three checks is chosen for the orchestrator, and a task passes it with one remark fixed.](.github/readme/checks.gif)

## What needs your answer?

Moly strips the code editor down to what you need to steer the work. One **board** shows you, in
plain words, what each agent is doing, what’s done and what’s waiting for you across all your
spaces.

One agent needs permission to run a command. Another asks whether to file a bug. Approve the
command or answer the question right on the board.

![The board shows a command to approve and a question about a lost note, alongside running and completed tasks.](.github/readme/board.gif)

## Every project in its own space

Working on several projects, at work and on your own? Give each one a **space**, and swipe once to
switch. Work code stays off your personal GitHub account, and your side project stays out of the
company tracker.

Each space has its own code, AI accounts, GitHub account, commit identity (name, email and SSH
key), Linear or Jira connection, tools (MCP servers), skills and checks.

## One library of skills

Keep every **agent skill** you use in one library. Choose which spaces get each skill, install
updates, build review presets from them and back the library up with Git.

![The skills manager: the library, where each skill is on, and the review presets.](.github/readme/skills.gif)

## Account pooling

Connect several Claude and ChatGPT (Codex) accounts, and Moly treats them as one pool. You can see
each account’s usage and limits. When one account reaches its limit, Moly moves the work to the next
account so your agents can keep going.

<img src=".github/readme/limits.png" width="560" alt="The limits panel: how much of its 5-hour window each account in the pool has used.">

Using several accounts with one provider is subject to that provider’s terms. It’s up to you to
check them.

## Why I built Moly

I’m not an engineer. I work with a lot of developers. On one project, our team had two weeks to
build the whole thing. We did much of the work with AI agents.

What I needed was an orchestrator I could trust to run on its own: one that plans the work, hands
it to agents, checks it through a review flow I can read, and follows rules I set, so I only step in
when a decision is mine. I also needed my personal projects kept apart from work, and one place to
switch between them. I couldn’t find that, so I started building Moly right away.

---

Moly is licensed under [Apache-2.0](LICENSE).

Made by [Pavlo Kharmanskyi](https://github.com/kharmanskyi).
