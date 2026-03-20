package main

import (
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/minikomi/denote-web/srv"
	"github.com/pelletier/go-toml/v2"
)

var (
	flagConfig       = flag.String("config", "", "path to config file (TOML)")
	flagListenAddr   = flag.String("listen", "", "address to listen on")
	flagNotesDir     = flag.String("notes", "", "path to denote notes directory")
	flagPublishedHosts = flag.String("published-hosts", "", "comma-separated hosts for published static site")
	flagPublishedDir = flag.String("published", "", "path to published static site directory")
	flagPublishRsync = flag.String("publish-rsync", "", "rsync target for auto-deploy")
	flagPublishTag   = flag.String("publish-tag", "", "tag marking notes as published")
	flagPublishedTag = flag.String("site-tag", "", "site-specific tag for this published site")
	flagPrepublishTag = flag.String("prepublish-tag", "", "tag marking notes as draft published")
)

// Config represents the TOML config structure
type Config struct {
	Server srv.ServerConfig `toml:"server"`
	Publish struct {
		Sites        []srv.SiteConfig `toml:"sites"`
		PublishTag   string           `toml:"publish_tag"`
		PrepublishTag string           `toml:"prepublish_tag"`
	} `toml:"publish"`
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	flag.Parse()

	// Load config file if specified
	var listenAddr, notesDir, publishTag, prepublishTag string
	var sites []srv.SiteInfo

	if *flagConfig != "" {
		cfg, err := loadConfig(*flagConfig)
		if err != nil {
			return fmt.Errorf("load config: %w", err)
		}
		// Config file provides defaults
		listenAddr = cfg.Server.Listen
		notesDir = cfg.Server.NotesDir
		publishTag = cfg.Publish.PublishTag
		prepublishTag = cfg.Publish.PrepublishTag
		// Convert SiteConfig to SiteInfo
		for _, s := range cfg.Publish.Sites {
			sites = append(sites, srv.SiteInfo{
				Name:        s.Name,
				Hosts:       s.Hosts,
				Dir:         s.Dir,
				RsyncTarget: s.RsyncTarget,
				Tag:         s.Tag,
			})
		}
	}

	// CLI flags override config file
	if *flagListenAddr != "" {
		listenAddr = *flagListenAddr
	} else if listenAddr == "" {
		listenAddr = defaultListen
	}
	if *flagNotesDir != "" {
		notesDir = *flagNotesDir
	} else if notesDir == "" {
		notesDir = defaultNotesDir
	}
	if *flagPublishTag != "" {
		publishTag = *flagPublishTag
	} else if publishTag == "" {
		publishTag = defaultPublishTag
	}
	if *flagPrepublishTag != "" {
		prepublishTag = *flagPrepublishTag
	} else if prepublishTag == "" {
		prepublishTag = defaultPrepublishTag
	}

	// Parse single site from CLI if specified (for backwards compat)
	if *flagPublishedHosts != "" || *flagPublishedDir != "" || *flagPublishRsync != "" {
		publishedHosts := []string{}
		for _, h := range strings.Split(*flagPublishedHosts, ",") {
			if h = strings.TrimSpace(h); h != "" {
				publishedHosts = append(publishedHosts, h)
			}
		}
		sites = []srv.SiteInfo{{
			Name:        "default",
			Hosts:       publishedHosts,
			Dir:         *flagPublishedDir,
			RsyncTarget: *flagPublishRsync,
			Tag:         *flagPublishedTag,
		}}
	}

	// Expand ~ in paths
	notesDir = expandHome(notesDir)
	for i := range sites {
		sites[i].Dir = expandHome(sites[i].Dir)
	}

	// Build server options
	var opts []srv.Option

	// Add sites if configured
	if len(sites) > 0 {
		opts = append(opts, srv.WithSites(sites))
	}

	// Add custom tags if specified
	if publishTag != defaultPublishTag || prepublishTag != defaultPrepublishTag {
		opts = append(opts, srv.WithPublishTags(publishTag, prepublishTag))
	}

	server, err := srv.New(notesDir, opts...)
	if err != nil {
		return fmt.Errorf("create server: %w", err)
	}
	return server.Serve(listenAddr, "")
}

// Default values
const (
	defaultListen   = ":8000"
	defaultNotesDir = "~/org/notes"
	defaultPublishTag = "publish"
	defaultPrepublishTag = "prepublish"
)

// expandHome expands ~ to the user's home directory
func expandHome(path string) string {
	if strings.HasPrefix(path, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return path
		}
		return home + path[1:]
	}
	return path
}

// loadConfig loads the TOML config file
func loadConfig(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}

	var cfg Config
	if err := toml.Unmarshal(data, &cfg); err != nil {
		return nil, err
	}

	return &cfg, nil
}
