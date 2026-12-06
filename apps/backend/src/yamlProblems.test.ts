import { describe, expect, it } from "vitest";
import { yamlProblems } from "./yamlCheck.ts";
import { z } from "zod";

describe("YAML problems by line (M33)", () => {
  it("name the line of a syntax error and of a value the schema rejects", () => {
    expect(yamlProblems("a: [1, 2\nb: 3\n")[0]).toMatch(/^line \d: /);
    const schema = z.object({ mcpServers: z.record(z.string(), z.object({ url: z.string().url() })) });
    const text = "# servers\nmcpServers:\n  notes:\n    url: not a url\n";
    expect(yamlProblems(text, schema)).toEqual([expect.stringMatching(/^line 4: mcpServers\.notes\.url: /)]);
    expect(yamlProblems("mcpServers:\n  notes:\n    url: http://x.io\n", schema)).toEqual([]);
  });
});
