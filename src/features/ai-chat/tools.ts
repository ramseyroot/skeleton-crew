// The tools the model may ask for in a chat. Empty: the feature ships no tool (ai-chat requirement 5.2).
// An app adds tools here with `defineTool`, and runs each call through its own tool strip and `runToolCall`.

import type { Tool } from "../../ports/llm.ts";

export const chatTools: Tool[] = [];
