---
name: handoff-step
description: "Follow the installed handoff skill and write its handoff doc under .scratch/software-factory/ of the shared worktree. Use when grill-with-spec, dev-flow, or code-review-loop tells you to run handoff-step."
license: MIT
---

# handoff-step

Read the installed `handoff` skill and follow every step in that file. Pass this skill's arguments through as the handoff's arguments. Apply any change the caller stated on top of that procedure, including a step or question the caller said to skip.

Write the handoff doc under `.scratch/software-factory/` of the shared worktree and pass the next stage a pointer to that file.

Read the first file that exists:

1. `~/.claude/skills/handoff/SKILL.md`
2. `~/.agents/skills/handoff/SKILL.md`

Reading that file is how an agent runs `handoff`. Do not call the Skill tool for `handoff`.

If neither file exists, stop and tell the user to install the Matt Pocock pack with `npx skills add mattpocock/skills`.
