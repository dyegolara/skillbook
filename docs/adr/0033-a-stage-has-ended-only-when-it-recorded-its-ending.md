# ADR 0033: A stage has ended only when it recorded its ending

**Status**: Accepted

**Context**: The retry wrapper takes exit status 0 as success and reads nothing else (ticket #421 removed the reading of output on purpose, because a stage that printed usage-limit text and exited 0 was run twice). An Agent in print mode can exit 0 without doing the stage's work. Two cases were seen in real runs. In #443 the coordinator ended its turn while a background sub-agent was still working; the program stopped the sub-agent ten minutes later and exited 0. In another run a stage closed with a question to the maintainer and exited 0. In both, no next stage was launched, no `FAILED` marker was written and no wake opened. The chain stayed stopped until a person asked.

**Decision**: A launched stage ends in one of three ways, and each goes through a skillbook helper: it launches the next stage, it pauses the chain on the person (the decision-forcing route), or it is the last stage and says it is done. The helper writes a **stage ending** record in the chain files for the running attempt. When an attempt exits 0, the wrapper looks for that record and never reads the output. With the record, the run is a success, as today. Without it, the attempt **ended without a handoff**.

On the first such attempt the wrapper runs the stage once more on the same Provider slot, with a fixed notice added to the prompt: the stage ended without handing off, nobody answers questions here, look at what was left half-done, finish, and end through a helper. If the second attempt also exits 0 without the record, the wrapper prints the `FAILED` marker with the resume command, writes the stalled marker with its own reason, and actuates the wake, like any other give-up. Recorded from the maintainer decisions of the grill for this spec (2026-12-30).

A stage that needs the person's decision uses the pause. A question in the final message is not a pause.

**Considered options**:

- Read the final message for a question or an unfinished-work phrase. Rejected. It is the guessing that #421 removed, and it depends on each Agent's wording.
- Check artifacts per stage (commits, tickets, a pull request). Rejected. A stage that is run again can end correctly with no new commit, so the check gives false failures.
- No automatic second attempt: mark and wake at once. Rejected by the maintainer. Both seen cases were fixed by exactly this relaunch, done by hand.
- Run the repo's checks before a handoff, to catch a false "checks pass" report. Rejected. Checks differ per repo, full suites run in CI, and the pull request does not leave draft without green CI.

**Consequences**: A chain no longer stops in silence after an exit 0. The cost is at most one extra stage run. Every way a stage ends must go through a helper, so a new ending needs a helper, and the verifier checks that each stage skill names its endings. The second attempt runs on work the first one left; the notice tells it to inspect before acting, and commits stay new commits. A stage that reports false results but hands off is not caught here; CI is the judge.
