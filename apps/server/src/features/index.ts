// The features myllama is made of (DESIGN.md §10.2), in start order: a feature can use what the ones
// before it set up. Optional ones can be turned off with config.yaml `features.disabled`.
import type { Feature } from "../kernel/feature.ts";
import { apisFeature } from "./apis.ts";
import { chatFeature } from "./chat.ts";
import { libraryFeature } from "./library.ts";
import { memoryFeature } from "./memory.ts";
import { privacyFeature } from "./privacy.ts";
import { researchFeature } from "./research.ts";
import { rulesFeature } from "./rules.ts";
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
    apisFeature(),
    memoryFeature(),
    privacyFeature(),
    voiceFeature(),
    starsFeature,
    chatSearchFeature,
    ollamaFeature,
    researchFeature,
    agentsFeature,
    rulesFeature(),
    chatFeature(),
  ];
}
