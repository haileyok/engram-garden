package spaceuri

import "testing"

const did = "did:plc:abcdefghijklmnopqrstuvwx"

func TestCanonical(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		// The alpha form, for a space and for a record in it.
		"at://" + did + "/space/garden.engram.space/memory":                                       "at:space/" + did + "/garden.engram.space/memory",
		"at://" + did + "/space/garden.engram.space/memory/" + did + "/garden.engram.memory/3abc": "at:space/" + did + "/garden.engram.space/memory/" + did + "/garden.engram.memory/3abc",
		// Already canonical, or not a space URI at all: left alone.
		"at:space/" + did + "/garden.engram.space/memory": "at:space/" + did + "/garden.engram.space/memory",
		"at://" + did + "/garden.engram.memory/3abc":      "at://" + did + "/garden.engram.memory/3abc",
		"memory": "memory",
		"":       "",
	}
	for in, want := range cases {
		if got := Canonical(in); got != want {
			t.Errorf("Canonical(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestParseTakesBothForms(t *testing.T) {
	t.Parallel()
	for _, in := range []string{
		"at:space/" + did + "/garden.engram.space/memory",
		"at://" + did + "/space/garden.engram.space/memory",
	} {
		ref, err := Parse(in)
		if err != nil {
			t.Fatalf("Parse(%q): %v", in, err)
		}
		if ref.Authority != did || ref.Type != "garden.engram.space" || ref.Skey != "memory" {
			t.Fatalf("Parse(%q) = %+v", in, ref)
		}
		if got := ref.String(); got != "at:space/"+did+"/garden.engram.space/memory" {
			t.Fatalf("Parse(%q).String() = %q", in, got)
		}
	}
	for _, bad := range []string{"memory", "at://" + did + "/garden.engram.memory/3abc", "at:space/" + did + "/garden.engram.space"} {
		if _, err := Parse(bad); err == nil {
			t.Errorf("Parse(%q): want an error", bad)
		}
	}
}

func TestIs(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]bool{
		"at:space/" + did + "/garden.engram.space/memory":   true,
		"at://" + did + "/space/garden.engram.space/memory": true,
		"memory":                           false,
		"at://" + did + "/app.bsky.post/1": false,
	} {
		if got := Is(in); got != want {
			t.Errorf("Is(%q) = %v, want %v", in, got, want)
		}
	}
}

func TestSpaceOfRecord(t *testing.T) {
	t.Parallel()
	want := "at:space/" + did + "/garden.engram.space/memory"
	for _, in := range []string{
		want + "/" + did + "/garden.engram.memory/3abc",
		"at://" + did + "/space/garden.engram.space/memory/" + did + "/garden.engram.memory/3abc",
	} {
		got, err := SpaceOfRecord(in)
		if err != nil || got != want {
			t.Errorf("SpaceOfRecord(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{want, "at://" + did + "/garden.engram.memory/3abc", "memory"} {
		if _, err := SpaceOfRecord(bad); err == nil {
			t.Errorf("SpaceOfRecord(%q): want an error", bad)
		}
	}
}

func TestStorageNameKeepsTheAlphaForm(t *testing.T) {
	t.Parallel()
	// Indexes were stored under a hash of the alpha form; both forms must
	// still find them.
	want := "at://" + did + "/space/garden.engram.space/memory"
	for _, in := range []string{want, "at:space/" + did + "/garden.engram.space/memory"} {
		if got := StorageName(in); got != want {
			t.Errorf("StorageName(%q) = %q, want %q", in, got, want)
		}
	}
	if got := StorageName("not a space"); got != "not a space" {
		t.Errorf("StorageName of a non-URI = %q", got)
	}
}
