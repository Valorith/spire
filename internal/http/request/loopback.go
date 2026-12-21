package request

import (
	"net"
	"net/http"
	"net/url"
	"strings"
)

// DirectLoopback checks the socket, host and browser origin. A loopback
// reverse proxy must not grant a remote browser local-only access.
func DirectLoopback(r *http.Request) bool {
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" ||
		!isLoopbackRemoteAddr(r.RemoteAddr) || !isLoopbackHost((&url.URL{Host: r.Host}).Hostname()) {
		return false
	}
	for name := range r.Header {
		name = http.CanonicalHeaderKey(name)
		switch name {
		case "Forwarded", "X-Real-Ip", "Via", "Cf-Connecting-Ip", "True-Client-Ip":
			return false
		}
		if strings.HasPrefix(name, "X-Forwarded-") {
			return false
		}
	}

	origins := r.Header.Values("Origin")
	if len(origins) == 0 {
		return true
	}
	if len(origins) != 1 {
		return false
	}
	origin, err := url.Parse(origins[0])
	return err == nil && (origin.Scheme == "http" || origin.Scheme == "https") &&
		origin.User == nil && origin.Path == "" && origin.RawQuery == "" && origin.Fragment == "" &&
		isLoopbackHost(origin.Hostname())
}

func isLoopbackHost(host string) bool {
	return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
}

func isLoopbackRemoteAddr(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	return err == nil && net.ParseIP(host).IsLoopback()
}
