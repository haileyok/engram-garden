// Package spaceuri reads space URIs in both the form atproto settled on,
// at:space/{authority}/{type}/{skey}, and the form of the alphas,
// at://{authority}/space/{type}/{skey}, which settings files, saved records
// and older agents still carry. Everything written or sent uses the first.
package spaceuri

import (
	"fmt"
	"strings"

	"github.com/haileyok/cocoon/space"
)

const alphaPrefix = "at://"

// Canonical turns a space URI, or a record URI within a space, in the alpha
// form into the current one. Anything else comes back unchanged.
func Canonical(s string) string {
	rest, ok := strings.CutPrefix(s, alphaPrefix)
	if !ok {
		return s
	}
	authority, after, ok := strings.Cut(rest, "/")
	if !ok || !strings.HasPrefix(authority, "did:") {
		return s
	}
	tail, ok := strings.CutPrefix(after, "space/")
	if !ok {
		return s
	}
	return space.SpaceURIPrefix + authority + "/" + tail
}

// Parse parses a space URI in either form.
func Parse(s string) (space.Ref, error) {
	return space.ParseRef(Canonical(s))
}

// Is reports whether s looks like a space URI, in either form, as opposed
// to a space's name.
func Is(s string) bool {
	return strings.HasPrefix(Canonical(s), space.SpaceURIPrefix)
}

// SpaceOfRecord is the space a record URI is in:
// at:space/{authority}/{type}/{skey}/{author}/{collection}/{rkey}.
func SpaceOfRecord(uri string) (string, error) {
	rest, ok := strings.CutPrefix(Canonical(uri), space.SpaceURIPrefix)
	parts := strings.Split(rest, "/")
	if !ok || len(parts) != 6 {
		return "", fmt.Errorf("%q is not a record URI in a memory space", uri)
	}
	ref, err := space.ParseRef(space.SpaceURIPrefix + strings.Join(parts[:3], "/"))
	if err != nil {
		return "", fmt.Errorf("%q is not a record URI in a memory space", uri)
	}
	return ref.String(), nil
}

// StorageName is the name a space's stored state is kept under: its URI in
// the alpha form, so indexes, and the nodes that own them, stay where they
// were before the URI format changed. A string that isn't a space URI
// comes back unchanged.
func StorageName(s string) string {
	ref, err := Parse(s)
	if err != nil {
		return s
	}
	return alphaPrefix + ref.Authority + "/space/" + ref.Type + "/" + ref.Skey
}
