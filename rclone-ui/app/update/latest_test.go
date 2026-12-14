package update

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLatestStableVersion(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodHead {
			t.Errorf("expected HEAD request, got %s", r.Method)
		}
		w.Header().Set("Location", "https://github.com/dincenzo2-wq/Rclone-Sync/releases/tag/v4.0.35")
		w.WriteHeader(http.StatusFound)
	}))
	defer srv.Close()

	ver, err := LatestStableVersion(context.Background(), srv.Client(), srv.URL)
	if err != nil {
		t.Fatalf("LatestStableVersion failed: %v", err)
	}
	if ver != "4.0.35" {
		t.Fatalf("got version %q, want %q", ver, "4.0.35")
	}
}

func TestParseReleaseTagLocation(t *testing.T) {
	cases := []struct {
		loc     string
		want    string
		wantErr bool
	}{
		{"https://github.com/org/repo/releases/tag/v4.0.33", "4.0.33", false},
		{"https://github.com/org/repo/releases/tag/4.1.0?foo=1", "4.1.0", false},
		{"https://github.com/org/repo/releases", "", true},
		{"https://github.com/org/repo/releases/tag/not-a-semver", "", true},
	}
	for _, tc := range cases {
		got, err := parseReleaseTagLocation(tc.loc)
		if tc.wantErr {
			if err == nil {
				t.Errorf("parseReleaseTagLocation(%q) = %q, want error", tc.loc, got)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Errorf("parseReleaseTagLocation(%q) = (%q, %v), want (%q, nil)", tc.loc, got, err, tc.want)
		}
	}
}
