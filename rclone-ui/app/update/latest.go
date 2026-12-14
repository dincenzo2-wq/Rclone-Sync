package update

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/coreos/go-semver/semver"
)

// LatestReleaseURL redirects (302) to the latest stable GitHub release tag URL
// (e.g. .../releases/tag/v4.0.33) without hitting GitHub's 60/hr REST API limit.
const LatestReleaseURL = ReleasesList + "/latest"

const probeTimeout = 10 * time.Second

// LatestStableVersion performs a lightweight non-redirecting HEAD request to
// latestURL (defaults to LatestReleaseURL) and extracts the semver version from
// the redirect Location header (without leading "v").
func LatestStableVersion(ctx context.Context, client *http.Client, latestURL string) (string, error) {
	if latestURL == "" {
		latestURL = LatestReleaseURL
	}
	probeCtx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()

	var hc http.Client
	if client != nil {
		hc = *client
	} else {
		hc.Timeout = probeTimeout
	}
	hc.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}

	req, err := http.NewRequestWithContext(probeCtx, http.MethodHead, latestURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Cache-Control", "no-cache")

	resp, err := hc.Do(req)
	if err != nil {
		return "", err
	}
	resp.Body.Close()

	loc := resp.Header.Get("Location")
	if loc == "" {
		return "", fmt.Errorf("latest release probe: status %d without Location header", resp.StatusCode)
	}
	return parseReleaseTagLocation(loc)
}

func parseReleaseTagLocation(location string) (string, error) {
	const marker = "/tag/"
	idx := strings.LastIndex(location, marker)
	if idx < 0 {
		return "", fmt.Errorf("latest release probe: unexpected redirect %q", location)
	}
	tag := location[idx+len(marker):]
	if q := strings.IndexAny(tag, "?#/"); q >= 0 {
		tag = tag[:q]
	}
	ver := strings.TrimPrefix(strings.TrimSpace(tag), "v")
	if ver == "" {
		return "", fmt.Errorf("latest release probe: empty version in %q", location)
	}
	if _, err := semver.NewVersion(ver); err != nil {
		return "", fmt.Errorf("latest release probe: invalid version %q: %w", ver, err)
	}
	return ver, nil
}
