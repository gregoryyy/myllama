import { describe, expect, it } from "vitest";
import { mentionItems, mentionQuery, promptItems, promptQuery } from "./ComposerPicker.tsx";

describe("the composer's @ and / (M32)", () => {
  it("reads what is typed after @ at the end, and after / at the start", () => {
    expect(mentionQuery("look at @rea")).toBe("rea");
    expect(mentionQuery("@")).toBe("");
    expect(mentionQuery("mail me@x.de")).toBeNull();
    expect(mentionQuery("@done ")).toBeNull();
    expect(promptQuery("/notes:rev")).toBe("notes:rev");
    expect(promptQuery("/skill x")).toBeNull();
  });

  it("offers skills, documents and resources for @, prompts for /", () => {
    const did: string[] = [];
    const act = {
      replaceMention: (t: string) => did.push(`text ${t}`),
      attachResource: (s: string, u: string) => did.push(`attach ${s} ${u}`),
      choosePrompt: (p: { name: string }) => did.push(`prompt ${p.name}`),
    };
    const src = {
      skills: [{ name: "pdf-forms", description: "Fill PDF forms" }],
      docs: [{ stem: "brief", title: "Project brief" }],
      resources: [{ server: "notes", uri: "notes://readme", name: "Team readme" }],
      prompts: [{ server: "notes", name: "review", title: "Review a change", arguments: [] }],
    };
    const items = mentionItems("", src, act);
    expect(items.map((i) => i.label)).toEqual(["@pdf-forms", "@brief", "@notes:Team readme"]);
    items.forEach((i) => i.run());
    expect(did).toEqual(["text @pdf-forms ", "text @brief ", "attach notes notes://readme"]);
    expect(mentionItems("read", src, act).map((i) => i.label)).toEqual(["@notes:Team readme"]);
    const p = promptItems("rev", src, act);
    expect(p.map((i) => i.label)).toEqual(["/notes:review"]);
    p[0]!.run();
    expect(did.at(-1)).toBe("prompt review");
  });
});
