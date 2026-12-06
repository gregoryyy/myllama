// Skills for models without tools (DESIGN.md §3.4): a reply that is just `LOAD_SKILL: name` or
// `READ_SKILL_FILE: name path` gets the skill (or file) as the next user turn, shown like a tool call.
import type { ToolCallRecord } from "@myllama/core";
import { skillRequest, type Skills } from "../skills.ts";

export interface SkillAnswer {
  /** the row shown in the answer */
  record: ToolCallRecord;
  /** what the model gets as the next user message */
  reply: string;
  /** a skill was loaded (usage counting) */
  loaded?: string;
}

/**
 * Answer a reply that asked for a skill or one of its files; null when the reply isn't such a request
 * or the same thing was already answered in this turn (`seen` keeps track).
 */
export function answerSkillRequest(text: string, skills: Skills, projectId: string | null | undefined, round: number, seen: Set<string>): SkillAnswer | null {
  const want = skillRequest(text);
  if (!want) return null;
  const key = `${want.kind}:${want.name}:${want.kind === "read" ? want.path : ""}`.toLowerCase();
  if (seen.has(key)) return null;
  seen.add(key);
  const id = `skill-${round}`;
  if (want.kind === "load") {
    const r = skills.loadText(want.name, projectId, false);
    return {
      record: {
        id,
        name: "load_skill",
        arguments: { name: want.name },
        status: r.ok ? "done" : "error",
        summary: r.ok ? `Loaded the skill “${want.name}”` : `No skill “${want.name}”`,
        result: r.text.slice(0, 4000),
      },
      reply: r.ok
        ? `${r.text}\n\n---\nThat is the skill you asked for. Now answer my previous message, following it.`
        : `${r.text} Answer my previous message without it.`,
      loaded: r.ok ? want.name : undefined,
    };
  }
  const r = skills.readFile(want.name, want.path, projectId);
  return {
    record: {
      id,
      name: "read_skill_file",
      arguments: { skill: want.name, path: want.path },
      status: r.ok ? "done" : "error",
      summary: r.ok ? `Read ${want.path} from the skill “${want.name}”` : `Couldn't read ${want.path} from “${want.name}”`,
      result: r.text.slice(0, 4000),
    },
    reply: r.ok
      ? `<skill_file skill="${want.name}" path="${want.path}">\n${r.text}\n</skill_file>\n\nThat is the file you asked for. Carry on with my previous message.`
      : `${r.text} Carry on with my previous message without it.`,
  };
}
