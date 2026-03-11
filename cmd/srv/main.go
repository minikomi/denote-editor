package main

import (
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/minikomi/denote-web/srv"
)

var (
	flagListenAddr       = flag.String("listen", ":8000", "address to listen on")
	flagNotesDir         = flag.String("notes", os.ExpandEnv("$HOME/org/notes"), "path to denote notes directory")
	flagPublishedHosts   = flag.String("published-hosts", "", "comma-separated hosts for published static site (e.g., example.com,www.example.com)")
	flagPublishedDir     = flag.String("published", os.ExpandEnv("$HOME/published"), "path to published static site directory")
	flagPublishRsync     = flag.String("publish-rsync", "", "rsync target for auto-deploy (e.g., user@host:/path)")
	flagPublishTag       = flag.String("publish-tag", "publish", "tag marking notes as published")
	flagPrepublishTag    = flag.String("prepublish-tag", "prepublish", "tag marking notes as draft published")
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	flag.Parse()

	// Build server options
	var opts []srv.Option

	// Parse published hosts
	var publishedHosts []string
	if *flagPublishedHosts != "" {
		for _, h := range strings.Split(*flagPublishedHosts, ",") {
			if h = strings.TrimSpace(h); h != "" {
				publishedHosts = append(publishedHosts, h)
			}
		}
	}

	// Add published site config if any option is set
	if len(publishedHosts) > 0 || *flagPublishedDir != "" || *flagPublishRsync != "" {
		opts = append(opts, srv.WithPublishedSite(publishedHosts, *flagPublishedDir, *flagPublishRsync))
	}

	// Add custom tags if specified
	if *flagPublishTag != "publish" || *flagPrepublishTag != "prepublish" {
		opts = append(opts, srv.WithPublishTags(*flagPublishTag, *flagPrepublishTag))
	}

	server, err := srv.New(*flagNotesDir, opts...)
	if err != nil {
		return fmt.Errorf("create server: %w", err)
	}
	return server.Serve(*flagListenAddr, *flagPublishedDir)
}
