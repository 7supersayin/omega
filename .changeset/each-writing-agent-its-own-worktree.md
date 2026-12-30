---
"@omega/cli": patch
---

Added: in a git repository each agent of a swarm that writes works in a git worktree of its own, without being in the way of the others or of your folder. It can run commands and tests there where the kernel keeps them inside that worktree (macOS, and Linux with Landlock and user namespaces): then nothing it runs can change your repository's settings and hooks or your installed packages. On any other computer, and with the confinement switched off, such an agent has its file tools only. Their work is joined at the end and comes in after one question. Where two agents changed the same lines, neither version is taken: both stay on their branches, with a worktree and a patch. The agents can send each other messages, from which keys and passwords are taken out, and more of them can join while the swarm runs.
