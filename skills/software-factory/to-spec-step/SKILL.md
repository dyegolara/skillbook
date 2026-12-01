---
name: to-spec-step
description: "Follow the installed to-spec skill and publish the spec. Use when grill-with-spec tells you to run to-spec-step."
license: MIT
---

# to-spec-step

Read the installed `to-spec` skill and follow every step in that file. Pass this skill's arguments through. Apply any change the caller stated on top of that procedure, including a question the caller said to skip.

Read the first file that exists:

1. `~/.claude/skills/to-spec/SKILL.md`
2. `~/.agents/skills/to-spec/SKILL.md`

Reading that file is how an agent runs `to-spec`. Do not call the Skill tool for `to-spec`.

If neither file exists, stop and tell the user to install the Matt Pocock pack with `npx skills add mattpocock/skills`.
