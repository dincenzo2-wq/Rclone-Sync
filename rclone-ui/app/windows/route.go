package windows

import "strings"

const (
	Commander = "Commander"
	Cloudlink = "Cloudlink"
	Startup   = "Startup"
	Studio    = "Studio"
)

type Shape int

const (
	Standard Shape = iota
	Full
	Small
	Compact
)

func ForRoute(url string) (name string, shape Shape) {
	path, _, _ := strings.Cut(url, "?")
	segment := ""
	for s := range strings.SplitSeq(path, "/") {
		if s != "" {
			segment = s
			break
		}
	}
	if segment == "" {
		return "Main", Standard
	}
	name = strings.ToUpper(segment[:1]) + segment[1:]
	switch name {
	case Commander, Studio:
		return name, Full
	case Startup:
		return name, Small
	case Cloudlink:
		return name, Compact
	}
	return name, Standard
}
