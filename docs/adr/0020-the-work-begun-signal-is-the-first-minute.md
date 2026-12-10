# ADR 0020: A stage has begun its work after its first minute

**Status**: Accepted

**Context**: ADR-0019 lets the chain step from one Provider slot to the next when a program fails before the stage has begun its work. That rule needs a signal the injected retry wrapper can read without a helper's help: the wrapper is a shell script inside the stage terminal, the helper that injected it has already returned, and the spec forbids inspecting the terminal for a login prompt. A login prompt writes output and then waits, so a signal taken from the program's output would treat a missing account as work begun and never step.

**Decision**: The signal is wall-clock time. A launched program that exits non-zero within its first `WORK_BEGUN_SECONDS` — 60 seconds — failed before the stage began its work, so the wrapper records the failure and steps to the next filled slot. A program that exits non-zero after that window stays on its Provider with today's five retry attempts and wake. A login prompt does not exit, so the chain never steps while one is on screen. The wrapper reads no output and inspects no terminal; the window is a constant in `launch-stage.mjs` and `buildRetryWrapper` takes it as an option so tests can drive both sides without waiting.

**Consequences**: A fast crash after the program did real work is treated as a start-up failure and steps; the next slot then runs the same stage from its own pins. A slow start-up failure — a network timeout, an internal retry that ends after a minute — stays on the Provider and wakes. Both outcomes are visible in the terminal buffer: every step prints `FAILED: provider '<provider>': <reason>`, and the final failure prints the provider, the launch error and the resume command. The retry schedule, the sentinel and the post-injection check are unchanged.

## Considered options

- The program's first output byte. Rejected. A missing account prints an error before it exits, so the chain would never step on the failure the rule exists for.
- A marker the agent CLI prints. Rejected. The seven Agents' CLIs do not share one, and the chain does not own their output.
- Watching the terminal buffer for the stage's first tool call. Rejected. The spec forbids inspecting the terminal for a login prompt, and the helper has returned by then.
- An explicit `--work-begun` flag the stage passes back to the wrapper. Rejected. The stage runs inside the wrapper's process; there is no second channel and no second process to signal it.
