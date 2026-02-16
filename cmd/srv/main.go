package main

import (
	"flag"
	"fmt"
	"os"

	"github.com/minikomi/denote-web/srv"
)

var (
	flagListenAddr   = flag.String("listen", ":8000", "address to listen on")
	flagNotesDir     = flag.String("notes", os.ExpandEnv("$HOME/org/notes"), "path to denote notes directory")
	flagPublishedDir = flag.String("published", os.ExpandEnv("$HOME/published"), "path to published static site directory")
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	flag.Parse()
	server, err := srv.New(*flagNotesDir)
	if err != nil {
		return fmt.Errorf("create server: %w", err)
	}
	return server.Serve(*flagListenAddr, *flagPublishedDir)
}
