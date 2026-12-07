import { defineFeature } from "../../lib/feature.ts";
import { collections } from "./domain.ts";

/** What the ai-chat feature tells the app: its two collections. It adds no sample data and nothing to the API pipeline. */
export const aiChatFeature = defineFeature({
  name: "ai-chat",
  collections,
});
