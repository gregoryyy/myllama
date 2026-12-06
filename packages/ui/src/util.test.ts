import { describe, expect, it } from "vitest";
import { plainConnectionError } from "./util.ts";

describe("plainConnectionError", () => {
  it("says in plain words what a connection error means", () => {
    expect(plainConnectionError("fetch failed (connect ECONNREFUSED 127.0.0.1:11434)")).toBe("Not running, or not at this address.");
    expect(plainConnectionError("getaddrinfo ENOTFOUND api.example.invalid")).toBe("The address wasn't found.");
    expect(plainConnectionError("The operation was aborted due to timeout")).toBe("It didn't answer in time.");
    expect(plainConnectionError("401 Unauthorized: invalid x-api-key")).toBe("The key was refused.");
    expect(plainConnectionError("fetch failed")).toBe("Couldn't connect.");
  });

  it("leaves text it doesn't know alone", () => {
    expect(plainConnectionError("Disabled")).toBeNull();
    expect(plainConnectionError("not signed in: run `claude` once")).toBeNull();
  });
});
