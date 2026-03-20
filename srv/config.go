package srv

import (
	"os"
	"strings"

	"github.com/pelletier/go-toml/v2"
)

// Config represents the application configuration
type Config struct {
	Server ServerConfig `toml:"server"`
	Publish PublishConfig `toml:"publish"`
}

// ServerConfig represents server configuration
type ServerConfig struct {
	Listen   string `toml:"listen"`
	NotesDir string `toml:"notes_dir"`
}

// PublishConfig represents publish configuration
type PublishConfig struct {
	Sites        []SiteConfig `toml:"sites"`
	PublishTag   string       `toml:"publish_tag"`
	PrepublishTag string       `toml:"prepublish_tag"`
}

// SiteConfig represents a single published site configuration
type SiteConfig struct {
	Name        string   `toml:"name"`
	Hosts       []string `toml:"hosts"`
	Dir         string   `toml:"dir"`
	RsyncTarget string   `toml:"rsync_target"`
	Tag         string   `toml:"tag"` // Tag to publish for this site (e.g., "poyoco", "jitensha")
}

// LoadConfig loads configuration from a TOML file
func LoadConfig(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}

	var cfg Config
	if err := toml.Unmarshal(data, &cfg); err != nil {
		return nil, err
	}

	// Expand ~ in paths
	cfg.Server.NotesDir = expandHome(cfg.Server.NotesDir)
	for i := range cfg.Publish.Sites {
		cfg.Publish.Sites[i].Dir = expandHome(cfg.Publish.Sites[i].Dir)
	}

	return &cfg, nil
}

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
