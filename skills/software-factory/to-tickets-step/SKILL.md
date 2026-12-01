---
name: to-tickets-step
description: "Follow the installed to-tickets skill and publish its tracer-bullet tickets. Use when dev-flow tells you to run to-tickets-step."
license: MIT
---

# to-tickets-step

Read the installed `to-tickets` skill and follow every step in that file. Pass this skill's arguments through. Apply any change the caller stated on top of that procedure, including a step the caller said to skip.

Read the first file that exists:

1. `~/.claude/skills/to-tickets/SKILL.md`
2. `~/.agents/skills/to-tickets/SKILL.md`

Reading that file is how an agent runs `to-tickets`. Do not call the Skill tool for `to-tickets`.

If neither file exists, stop and tell the user to install the Matt Pocock pack with `npx skills add mattpocock/skills`.
