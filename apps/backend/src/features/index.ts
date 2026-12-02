// The features myllama is made of (ARCH.md §2), in start order: a feature can use what the ones
// before it set up. Optional ones can be turned off with config.yaml `features.disabled` (Settings →
// Services): at once while running, and they don't start next time.
import { helperFeature } from "./helper.ts";
import type { Feature } from "../kernel/feature.ts";
import { chatFeature } from "./chat.ts";
import { libraryFeature } from "./library.ts";
import { privacyFeature } from "./privacy.ts";
import { rulesFeature } from "./rules.ts";
import type { Feature as F } from "../kernel/feature.ts";
import { retrievalTools } from "@myllama/tools/retrieval";
import { scratchTools } from "@myllama/retrieval/scratch";
import { delegateEachTool, delegateTool } from "../chat/subchat.ts";

/** Reading documents by handle (M21): list_documents, outline, read_section, read_pages. */
const retrievalFeature: F = { id: "retrieval", title: "Reading by handle", tools: (k) => [...retrievalTools(), ...scratchTools(k.scratch), delegateTool(), delegateEachTool()] };
import {
  agentsFeature,
  canvasFeature,
  chatSearchFeature,
  ollamaFeature,
  projectsFeature,
  settingsFeature,
  statsFeature,
  uploadsFeature,
} from "./simple.ts";
import { extensionFeatures } from "../kernel/extensions.ts";
import { mcpFeature, skillsFeature } from "./tools.ts";

/** The core features, then the extensions (extensions/<name>, M34), then rules and the chat. */
export async function allFeatures(): Promise<Feature[]> {
  return [
    settingsFeature,
    projectsFeature,
    canvasFeature,
    statsFeature,
    uploadsFeature,
    libraryFeature(),
    skillsFeature,
    mcpFeature,
    retrievalFeature,
    privacyFeature(),
    chatSearchFeature,
    ollamaFeature,
    agentsFeature,
    ...(await extensionFeatures()),
    rulesFeature(),
    helperFeature,
    chatFeature(),
  ];
}
