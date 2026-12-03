// Memory space URIs look like at:space/<authority DID>/garden.engram.space/<name>.
// Before atproto 0.6.0 they were at://<authority DID>/space/garden.engram.space/<name>;
// those still parse, as the same space.

export const SPACE_TYPE = "garden.engram.space";

export type SpaceRef = { authority: string; type: string; name: string; uri: string };

// canonicalSpaceUri turns a space URI, or a record URI in a space, in the old
// at://<authority>/space/... form into the current one. Anything else comes
// back unchanged.
export function canonicalSpaceUri(raw: string): string {
  const m = /^at:\/\/(did:[^/]+)\/space\/(.*)$/.exec(raw);
  return m ? `at:space/${m[1]}/${m[2]}` : raw;
}

export function parseSpaceUri(raw: string): SpaceRef | null {
  const m = /^at:space\/(did:[a-z]+:[a-zA-Z0-9._:%-]+)\/([a-zA-Z0-9.-]+)\/([a-zA-Z0-9._~:-]{1,512})$/.exec(
    canonicalSpaceUri(raw.trim()),
  );
  if (!m) return null;
  const [, authority, type, name] = m;
  return { authority, type, name, uri: `at:space/${authority}/${type}/${name}` };
}

export function spaceUri(authority: string, name: string): string {
  return `at:space/${authority}/${SPACE_TYPE}/${name}`;
}

// The app's page for a space.
export function spacePath(uri: string): string {
  const ref = parseSpaceUri(uri);
  if (!ref) return "/";
  return `/space/${encodeURIComponent(ref.authority)}/${encodeURIComponent(ref.name)}`;
}

// The appview's page where a space's authority grants it access to index
// the space (mode "grant") or takes that back ("stop"). It comes back to
// returnTo, which must be on an origin the appview allows.
export function grantLink(grantUrl: string, space: string, mode: "grant" | "stop", returnTo: string): string {
  const u = new URL(grantUrl);
  u.searchParams.set("space", space);
  u.searchParams.set("mode", mode);
  u.searchParams.set("return", returnTo);
  return u.toString();
}

// The author of a memory, from its URI: <space>/<author>/<collection>/<rkey>.
export function memoryAuthor(spaceUri: string, memoryUri: string): string | null {
  spaceUri = canonicalSpaceUri(spaceUri);
  memoryUri = canonicalSpaceUri(memoryUri);
  if (!memoryUri.startsWith(spaceUri + "/")) return null;
  const parts = memoryUri.slice(spaceUri.length + 1).split("/");
  return parts.length === 3 ? parts[0] : null;
}

export function shortDid(did: string): string {
  if (did.length <= 24) return did;
  return did.slice(0, 14) + "…" + did.slice(-6);
}

// Space names are record keys.
export function validSpaceName(name: string): boolean {
  return /^[a-zA-Z0-9._~:-]{1,512}$/.test(name) && name !== "." && name !== "..";
}
