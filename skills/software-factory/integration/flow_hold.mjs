/**
 * flow_hold.mjs — the flow-hold protocol shared by the temp-cleanup test and
 * the integration flow scenarios. A test names the flow it will interrupt in a
 * file beside the run's TMPDIR and passes that path in FLOW_HOLD_ENV; the suite
 * holds that flow open, once its handoff exists, until the file goes away.
 */

/** The environment variable that carries the hold file's path into the suite run. */
export const FLOW_HOLD_ENV = "MUX_FLOW_HOLD";

/** The hold file sits beside `own` (the run's TMPDIR), so `own` itself still ends empty. */
export const flowHoldFile = (own) => `${own}.hold`;

/** Whether the handoff file named `handoffName` belongs to the held `flow`. */
export const isHandoffForFlow = (handoffName, flow) => handoffName.startsWith(`handoff-${flow}-`);
