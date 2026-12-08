# ADR 0018: The launch does not check the provider account first

**Status**: Accepted

**Context**: The chain can refuse to start when a provider key is missing, and it can check that the terminal holds the same key. That check hides the failure inside the launcher. The operator wants to see the program fail, or see it ask for login.

**Decision**: A launch tries the provider's program. It does not check the key, and it does not check that a login already exists. A failed start and a login prompt are the signal. The chain still does not send the key to kepler-server or to the launched program.

**Consequences**: A launch follows one path for every Provider, with no key lookup and no terminal check. A missing account shows up as the program's own failure or login prompt, which the operator sees in the stage terminal. The launcher cannot name the missing key before the program starts. A login prompt keeps the stage on that slot until the operator signs in, and the chain does not step while the prompt is on screen (ADR-0020). The provider key variables stay in the definition for the dashboard to store, and the key still never reaches kepler-server or the launched command.

## Considered options

- Keep the missing-key error and the terminal key check. Rejected. The operator sees a launcher error instead of the program failing or asking for login.
- Step to the next provider before the program starts, because the key is absent. Rejected. That skips the login prompt the operator is supposed to see.
