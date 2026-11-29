// The features myllama is made of (DESIGN.md §10.2), in start order: a feature can use what the ones
// before it set up. Optional ones can be turned off with config.yaml `features.disabled`.
import type { Feature } from "../kernel/feature.ts";
import { apisFeature } from "./apis.ts";
import { chatFeature } from "./chat.ts";
import { notesFeature } from "./notes.ts";
import { libraryFeature } from "./library.ts";
import { memoryFeature } from "./memory.ts";
import { privacyFeature } from "./privacy.ts";
import { researchFeature } from "./research.ts";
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
  starsFeature,
  statsFeature,
  uploadsFeature,
  voiceFeature,
} from "./simple.ts";
import { mcpFeature, skillsFeature } from "./tools.ts";

export function allFeatures(): Feature[] {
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
    apisFeature(),
    memoryFeature(),
    privacyFeature(),
    voiceFeature(),
    starsFeature,
    notesFeature,
    chatSearchFeature,
    ollamaFeature,
    researchFeature,
    agentsFeature,
    rulesFeature(),
    chatFeature(),
  ];
}
