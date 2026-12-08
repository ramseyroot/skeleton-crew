// Telemetry never reports failures back to its caller: a failed send is logged once by the shared sender
// (../alert.ts) and nothing reaches a step or a strip, so nothing is mapped. A failure that escapes is "unexpected".

import { createErrorMap } from "../../../lib/error-map.ts";

export const errorMap = createErrorMap([]);
