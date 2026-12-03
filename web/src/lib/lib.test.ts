import { describe, expect, it, vi } from "vitest";
import { grantLink, memoryAuthor, parseSpaceUri, spacePath, validSpaceName } from "./uri";
import { agentSetup, originOf } from "./connect";
import { knownPrefixes, listLocalModels, normalizeDigest, normalizeModelName } from "./ollama";

const space = "at:space/did:plc:abc123/garden.engram.space/team";
const alphaSpace = "at://did:plc:abc123/space/garden.engram.space/team";

describe("space URIs", () => {
  it("parses memory spaces", () => {
    expect(parseSpaceUri(space)).toEqual({
      authority: "did:plc:abc123",
      type: "garden.engram.space",
      name: "team",
      uri: space,
    });
    expect(parseSpaceUri("https://example.com")).toBeNull();
    expect(parseSpaceUri("at:space/did:plc:abc/garden.engram.space/")).toBeNull();
    expect(parseSpaceUri("at://did:plc:abc/space/garden.engram.space/")).toBeNull();
  });
  it("reads the old at://<did>/space/ form as the same space", () => {
    expect(parseSpaceUri(alphaSpace)?.uri).toBe(space);
    expect(spacePath(alphaSpace)).toBe(spacePath(space));
    expect(memoryAuthor(space, `${alphaSpace}/did:plc:alice/garden.engram.memory/3k`)).toBe("did:plc:alice");
  });
  it("round-trips through the page path", () => {
    expect(spacePath(space)).toBe("/space/did%3Aplc%3Aabc123/team");
  });
  it("finds a memory's author", () => {
    expect(memoryAuthor(space, `${space}/did:plc:alice/garden.engram.memory/3k`)).toBe("did:plc:alice");
    expect(memoryAuthor(space, "at:space/did:plc:other/x/y/did:plc:a/c/r")).toBeNull();
  });
  it("links to the appview's grant page", () => {
    const u = new URL(grantLink("https://api.engram.test/oauth/grant", space, "stop", "https://engram.test/space/x?tab=manage"));
    expect(u.origin + u.pathname).toBe("https://api.engram.test/oauth/grant");
    expect(u.searchParams.get("space")).toBe(space);
    expect(u.searchParams.get("mode")).toBe("stop");
    expect(u.searchParams.get("return")).toBe("https://engram.test/space/x?tab=manage");
  });
  it("writes an agent's setup commands", () => {
    const s = agentSetup(space, "https://api.engram.garden");
    expect(s.init).toBe(`engram login --space ${space}`);
    expect(s.initHeadless).toBe(`engram login --space ${space} --password`);
    expect(s.add).toBe(`engram spaces add ${space}`);
    expect(JSON.parse(s.mcp)).toEqual({ mcpServers: { engram: { command: "engram-mcp" } } });
    expect(agentSetup(space, "https://appview.example").init).toBe(`engram login --space ${space} --appview https://appview.example`);
    expect(originOf("https://appview.example/oauth/grant")).toBe("https://appview.example");
    expect(originOf("not a url")).toBeUndefined();
  });
  it("checks space names", () => {
    expect(validSpaceName("team-memory")).toBe(true);
    expect(validSpaceName("has space")).toBe(false);
    expect(validSpaceName("..")).toBe(false);
  });
});

describe("local models", () => {
  it("records names and digests the way engram model --set does", () => {
    expect(normalizeModelName("nomic-embed-text:latest")).toBe("nomic-embed-text");
    expect(normalizeModelName("mxbai-embed-large:335m")).toBe("mxbai-embed-large:335m");
    expect(normalizeDigest("0a1b")).toBe("sha256:0a1b");
    expect(normalizeDigest("sha256:0a1b")).toBe("sha256:0a1b");
    expect(knownPrefixes("nomic-embed-text").queryPrefix).toBe("search_query: ");
    expect(knownPrefixes("mxbai-embed-large").queryPrefix).toBe("");
  });
  it("lists Ollama's models", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ models: [{ name: "nomic-embed-text:latest", digest: "abc" }, { name: "x" }] })),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await listLocalModels("http://ollama.test")).toEqual([{ name: "nomic-embed-text", digest: "sha256:abc" }]);
    expect(fetchMock).toHaveBeenCalledWith("http://ollama.test/api/tags");
    vi.unstubAllGlobals();
  });
});
