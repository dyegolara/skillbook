---
name: grill-with-docs-step
description: "Follow the installed grill-with-docs skill, including its grilling and domain-modeling calls. Use when grill-with-spec tells you to run grill-with-docs-step."
license: MIT
---

# grill-with-docs-step

Read the installed `grill-with-docs` skill and follow every step in that file. Pass this skill's arguments through. Apply any change the caller stated on top of that procedure, including a step or question the caller said to skip.

Read the first file that exists:

1. `~/.claude/skills/grill-with-docs/SKILL.md`
2. `~/.agents/skills/grill-with-docs/SKILL.md`

Reading that file is how an agent runs `grill-with-docs`. Do not call the Skill tool for `grill-with-docs`.

If neither file exists, stop and tell the user to install the Matt Pocock pack with `npx skills add mattpocock/skills`.
