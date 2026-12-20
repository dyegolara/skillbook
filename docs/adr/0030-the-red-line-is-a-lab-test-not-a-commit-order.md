# ADR 0030: The red line is a lab test, not a commit order

**Status**: Accepted

**Context**: Spec #359 asked for the Kepler place-text read to fail before the adapter change and pass after it. The delivery put the adapter and its tests in one commit, already published in a pull request. Three review rounds flagged the missing red step. Looking closer, the commit order was the smaller gap. No test read place text over `/ws` on a real server. The lab probe stopped at `GET /terminal/buffer` returning 404. The only green run was against the fake, written in the same commit as the adapter. `main` squashes each pull request into one commit, so an ordered pair of commits on the branch does not reach `main`.

**Decision**: The published commit stays. The red line and the green line both live in the lab test. With `KEPLER_SERVER_ROOT` set, the test opens a place on the throwaway server, sends input, and asserts two things about that place: `GET /terminal/buffer` returns 404, and the adapter's read over `/ws` returns the start line. The delivering pull request does not merge until that test has passed once against the lab tree, and the output of that run is quoted on the pull request. Recorded from the maintainer decision in the re-entry grill for issue #359 (2026-12-20).

**Considered options**:

- Rewrite the published commit so the failing test comes first. Rejected. It needs a force-push under an open pull request, the squash merge discards the order, and the test would still run against the fake.
- Add a revert commit and a reapply commit on top. Rejected. Same loss at the squash merge, and the branch gains two commits that carry no code.
- Keep the commit and drop the requirement. Rejected. The adapter would ship with no run against a real server.
- Keep the commit and add the two assertions with no merge condition. Rejected. GitHub skips the lab test, so a pull request could merge with the test never run.

**Consequences**: The suite needs a way to open a place on a throwaway server whose data directory starts empty. `POST /terminal/start` returns 500 there until a task exists. How the test creates that task is an open gap for the implementer, recorded from the route table plus one live call, as ADR 0028 requires for every operation. If the read over `/ws` returns no text on the real server, the adapter is fixed until the lab test is green. Git history is not evidence for this requirement, and a later review does not ask for a red commit.
