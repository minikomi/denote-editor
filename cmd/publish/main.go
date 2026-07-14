package main

import (
	"flag"
	"fmt"
	stdhtml "html"
	"html/template"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/minikomi/denote-web/srv/org"
	"github.com/pelletier/go-toml/v2"
)

var (
	flagConfig    = flag.String("config", "", "Path to config file (TOML)")
	notesDir      = flag.String("notes", "", "Notes directory")
	outputDir     = flag.String("out", "", "Output directory")
	site          = flag.String("site", "poyo.co", "Site name for styling")
	publishTag    = flag.String("publish-tag", "", "Tag marking notes as published")
	prepublishTag = flag.String("prepublish-tag", "", "Tag marking notes as draft published")
	siteTag       = flag.String("site-tag", "", "Additional tag required (e.g., 'jitensha' for jitensha.coffee)")
)

// Config represents the TOML config structure
type Config struct {
	Server struct {
		NotesDir string `toml:"notes_dir"`
	} `toml:"server"`
	Publish struct {
		Dir           string `toml:"dir"`
		PublishTag    string `toml:"publish_tag"`
		PrepublishTag string `toml:"prepublish_tag"`
	} `toml:"publish"`
}

// templateDir returns the path to srv/templates
func templateDir() string {
	_, thisFile, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(thisFile), "..", "..", "srv", "templates")
}

// staticDir returns the path to srv/static
func staticDir() string {
	_, thisFile, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(thisFile), "..", "..", "srv", "static")
}

func main() {
	flag.Parse()

	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	// Load config if specified
	if *flagConfig != "" {
		cfg, err := loadConfig(*flagConfig)
		if err != nil {
			return fmt.Errorf("load config: %w", err)
		}
		// Use config values if not overridden by CLI flags
		if *notesDir == "" && cfg.Server.NotesDir != "" {
			*notesDir = expandHome(cfg.Server.NotesDir)
		}
		if *outputDir == "" && cfg.Publish.Dir != "" {
			*outputDir = expandHome(cfg.Publish.Dir)
		}
		if *publishTag == "" && cfg.Publish.PublishTag != "" {
			*publishTag = cfg.Publish.PublishTag
		}
		if *prepublishTag == "" && cfg.Publish.PrepublishTag != "" {
			*prepublishTag = cfg.Publish.PrepublishTag
		}
	}

	// Set defaults
	if *notesDir == "" {
		*notesDir = expandHome("~/org/notes")
	}
	if *outputDir == "" {
		*outputDir = "./published"
	}
	if *publishTag == "" {
		*publishTag = "publish"
	}
	if *prepublishTag == "" {
		*prepublishTag = "prepublish"
	}

	// Load all notes
	notes, err := org.LoadNotesDir(*notesDir)
	if err != nil {
		return fmt.Errorf("load notes: %w", err)
	}

	// Filter publishable notes
	published := filterPublished(notes, *site, *publishTag, *prepublishTag, *siteTag)   // publish tag - shown in index
	prepublish := filterPrepublish(notes, *site, *publishTag, *prepublishTag, *siteTag) // prepublish tag - not in index

	// Build set of all publishable IDs for link filtering
	publishableIDs := make(map[string]bool)
	for _, n := range published {
		publishableIDs[n.Identifier] = true
	}
	for _, n := range prepublish {
		publishableIDs[n.Identifier] = true
	}

	fmt.Printf("Found %d published notes, %d prepublish notes\n", len(published), len(prepublish))

	// Create output directory
	if err := os.MkdirAll(*outputDir, 0755); err != nil {
		return fmt.Errorf("create output dir: %w", err)
	}

	// Copy static assets from srv/static
	if err := copyStaticAssets(*outputDir, *site); err != nil {
		return fmt.Errorf("copy static assets: %w", err)
	}

	// Generate index
	if err := generateIndex(published, *outputDir); err != nil {
		return fmt.Errorf("generate index: %w", err)
	}

	// Generate RSS feed
	if err := generateRSS(published, *outputDir, *site); err != nil {
		return fmt.Errorf("generate RSS: %w", err)
	}

	// Generate non-article site pages
	if err := generateStaticPages(*outputDir, *site); err != nil {
		return fmt.Errorf("generate static pages: %w", err)
	}

	// Generate note pages (both published and prepublish)
	allPublishable := append(published, prepublish...)
	for _, note := range allPublishable {
		if err := generateNotePage(note, allPublishable, publishableIDs, *outputDir, *publishTag, *prepublishTag); err != nil {
			return fmt.Errorf("generate note %s: %w", note.Identifier, err)
		}
	}

	// Copy images
	if err := copyImages(*notesDir, *outputDir, allPublishable); err != nil {
		return fmt.Errorf("copy images: %w", err)
	}

	fmt.Printf("Published to %s\n", *outputDir)
	return nil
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

func filterPublished(notes []*org.Note, site, publishTag, _, siteTag string) []*org.Note {
	var result []*org.Note
	for _, n := range notes {
		for _, tag := range n.Tags {
			if tag == publishTag {
				// If site_tag is specified, note must also have it
				if siteTag == "" || hasTag(n, siteTag) {
					result = append(result, n)
					break
				}
			}
		}
	}
	return result
}

func filterPrepublish(notes []*org.Note, site, publishTag, prepublishTag, siteTag string) []*org.Note {
	var result []*org.Note
	for _, n := range notes {
		hasPublish := false
		hasPrepublish := false
		for _, tag := range n.Tags {
			if tag == publishTag {
				hasPublish = true
			}
			if tag == prepublishTag {
				hasPrepublish = true
			}
		}
		if hasPrepublish && !hasPublish {
			// If site_tag is specified, note must also have it
			if siteTag == "" || hasTag(n, siteTag) {
				result = append(result, n)
			}
		}
	}
	return result
}

func hasTag(note *org.Note, tag string) bool {
	for _, t := range note.Tags {
		if t == tag {
			return true
		}
	}
	return false
}

func siteURL(site string) string {
	switch site {
	case "jitensha.coffee":
		return "https://jitensha.coffee"
	default:
		return "https://poyo.co"
	}
}

func copyStaticAssets(outDir, site string) error {
	srcDir := staticDir()
	outStaticDir := filepath.Join(outDir, "static")

	// Use an editorial index for poyo.co while retaining the existing
	// presentation for other published sites.
	indexCSS := "index-poyo.css"
	viewCSS := "view.css"
	if site == "jitensha.coffee" {
		indexCSS = "index.css"
	}
	cssFiles := []string{viewCSS, indexCSS, "hljs-modus-operandi.css"}
	if err := os.MkdirAll(filepath.Join(outStaticDir, "css"), 0755); err != nil {
		return err
	}
	for _, f := range cssFiles {
		cmd := exec.Command("rsync", "-a", filepath.Join(srcDir, "css", f), filepath.Join(outStaticDir, "css", f))
		if err := cmd.Run(); err != nil {
			return fmt.Errorf("rsync %s: %w", f, err)
		}
	}

	// Rsync JS files
	jsFiles := []string{"view-shared.js"}
	if err := os.MkdirAll(filepath.Join(outStaticDir, "js"), 0755); err != nil {
		return err
	}
	for _, f := range jsFiles {
		cmd := exec.Command("rsync", "-a", filepath.Join(srcDir, "js", f), filepath.Join(outStaticDir, "js", f))
		if err := cmd.Run(); err != nil {
			return fmt.Errorf("rsync %s: %w", f, err)
		}
	}

	// Rsync favicon based on site
	favicon := "favicon-poyo.svg"
	if site == "jitensha.coffee" {
		favicon = "favicon-jitensha.svg"
	}
	faviconCmd := exec.Command("rsync", "-a", filepath.Join(srcDir, favicon), filepath.Join(outDir, "favicon.svg"))
	if err := faviconCmd.Run(); err != nil {
		return fmt.Errorf("rsync favicon: %w", err)
	}

	// Copy site-specific CSS
	siteCSS := ""
	switch site {
	case "jitensha.coffee":
		siteCSS = "site-jitensha.css"
	default:
		siteCSS = "site-poyo.css"
	}
	siteCssCmd := exec.Command("rsync", "-a", filepath.Join(srcDir, "css", siteCSS), filepath.Join(outStaticDir, "css", "site.css"))
	if err := siteCssCmd.Run(); err != nil {
		return fmt.Errorf("rsync site CSS: %w", err)
	}

	return nil
}

// Template functions shared with the main app
var funcMap = template.FuncMap{
	"safeHTML":     func(s string) template.HTML { return template.HTML(s) },
	"join":         strings.Join,
	"lower":        strings.ToLower,
	"heroImageSrc": heroImageSrc,
}

type tagCount struct {
	Tag   string
	Count int
}

func heroImageSrc(path string) string {
	path = strings.TrimSpace(path)
	if path == "" {
		return ""
	}
	if strings.HasPrefix(path, "data:") {
		if strings.HasPrefix(path, "data:image/") {
			return path
		}
		return ""
	}
	src := path
	if !strings.HasPrefix(src, "/") && !strings.HasPrefix(src, "http://") && !strings.HasPrefix(src, "https://") {
		src = "/" + src
	}
	imagePath := src
	if u, err := url.Parse(src); err == nil && u.Path != "" {
		imagePath = u.Path
	}
	switch strings.ToLower(filepath.Ext(imagePath)) {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".avif":
		return src
	default:
		return ""
	}
}

func generateIndex(notes []*org.Note, outDir string) error {
	// Use the same template base as view, but with index content
	tmpl := template.Must(template.New("index").Funcs(funcMap).Parse(indexTemplate))

	f, err := os.Create(filepath.Join(outDir, "index.html"))
	if err != nil {
		return err
	}
	defer f.Close()

	// Filter out publish/prepublish tags for display and count tags
	type displayNote struct {
		*org.Note
		DisplayTags   []string
		Excerpt       string
		HeroImage     string
		PublishedDate string
	}

	tagCounts := make(map[string]int)
	var displayNotes []displayNote
	// Tags to exclude from display
	excludeTags := map[string]bool{*publishTag: true, *prepublishTag: true, "jitensha": true, "poyo": true, "poyoco": true}
	for _, n := range notes {
		heroImage := normalizePublishedImage(n.HeroImage)
		if heroImage == "" {
			heroImage = normalizePublishedImage(extractFirstImage(n.Content))
		}
		dn := displayNote{
			Note:          n,
			Excerpt:       extractIndexExcerpt(n.Content, 190),
			HeroImage:     heroImage,
			PublishedDate: n.Date.Format("2 Jan 2006"),
		}
		for _, t := range n.Tags {
			// Exclude site-specific and publishing tags from display and tag cloud
			if !excludeTags[t] {
				dn.DisplayTags = append(dn.DisplayTags, t)
				tagCounts[t]++
			}
		}
		displayNotes = append(displayNotes, dn)
	}

	// Convert tag counts to sorted slice
	var tagCountSlice []tagCount
	for tag, count := range tagCounts {
		tagCountSlice = append(tagCountSlice, tagCount{Tag: tag, Count: count})
	}
	// Sort by count desc, then name asc
	for i := 0; i < len(tagCountSlice)-1; i++ {
		for j := i + 1; j < len(tagCountSlice); j++ {
			if tagCountSlice[j].Count > tagCountSlice[i].Count ||
				(tagCountSlice[j].Count == tagCountSlice[i].Count && tagCountSlice[j].Tag < tagCountSlice[i].Tag) {
				tagCountSlice[i], tagCountSlice[j] = tagCountSlice[j], tagCountSlice[i]
			}
		}
	}

	// Determine which index CSS to use
	indexCSS := "index-poyo.css"
	if *site == "jitensha.coffee" {
		indexCSS = "index.css"
	}

	return tmpl.Execute(f, map[string]any{
		"Notes":     displayNotes,
		"Count":     len(notes),
		"TagCounts": tagCountSlice,
		"Site":      *site,
		"IndexCSS":  indexCSS,
	})
}

func normalizePublishedImage(path string) string {
	return heroImageSrc(path)
}

func extractIndexExcerpt(content string, maxLen int) string {
	firstHeading := regexp.MustCompile(`(?is)<h[1-6][^>]*>.*?</h[1-6]>`)
	if match := firstHeading.FindStringIndex(content); match != nil {
		content = content[:match[0]] + content[match[1]:]
	}
	return extractDescription(content, maxLen)
}

// generateRSS creates an RSS 2.0 feed from published notes
func generateStaticPages(outDir, site string) error {
	if site != "poyo.co" {
		return nil
	}

	return generateAboutPage(outDir)
}

func generateAboutPage(outDir string) error {
	tmpl, err := template.New("publish-base.html").Funcs(funcMap).ParseFiles(
		filepath.Join(templateDir(), "publish-base.html"),
		filepath.Join(templateDir(), "about.html"),
	)
	if err != nil {
		return fmt.Errorf("parse about template: %w", err)
	}

	aboutDir := filepath.Join(outDir, "about")
	if err := os.MkdirAll(aboutDir, 0755); err != nil {
		return err
	}

	f, err := os.Create(filepath.Join(aboutDir, "index.html"))
	if err != nil {
		return err
	}
	defer f.Close()

	return tmpl.Execute(f, map[string]any{
		"Site":         "poyo.co",
		"SiteURL":      siteURL("poyo.co"),
		"Description":  "About Adam Moore, a software engineer based in Tokyo.",
		"AssetVersion": time.Now().Unix(),
	})
}

func generateRSS(notes []*org.Note, outDir, site string) error {
	// Sort notes by date (newest first)
	sorted := make([]*org.Note, len(notes))
	copy(sorted, notes)
	for i := 0; i < len(sorted)-1; i++ {
		for j := i + 1; j < len(sorted); j++ {
			if sorted[j].Date.After(sorted[i].Date) {
				sorted[i], sorted[j] = sorted[j], sorted[i]
			}
		}
	}

	f, err := os.Create(filepath.Join(outDir, "feed.xml"))
	if err != nil {
		return err
	}
	defer f.Close()

	// Build items
	var items []string
	for _, note := range sorted {
		// Get filtered content for description
		filteredContent := note.Content
		description := extractDescription(filteredContent, 200)

		items = append(items, fmt.Sprintf(`	<item>
		<title>%s</title>
		<link>%s/note/%s/</link>
		<guid isPermaLink="false">%s</guid>
		<pubDate>%s</pubDate>
		<description><![CDATA[%s]]></description>
	</item>`, escapeXML(note.Title), siteURL(site), note.Identifier, note.Identifier, note.Date.Format(time.RFC1123), description))
	}

	feed := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
	<channel>
		<title>%s</title>
		<link>%s</link>
		<description>Notes from %s</description>
		<language>en-us</language>
		<lastBuildDate>%s</lastBuildDate>
		<atom:link href="%s/feed.xml" rel="self" type="application/rss+xml"/>
%s
	</channel>
</rss>`, site, siteURL(site), site, time.Now().Format(time.RFC1123), siteURL(site), strings.Join(items, "\n"))

	_, err = f.WriteString(feed)
	return err
}

// escapeXML escapes special XML characters
func escapeXML(s string) string {
	s = strings.ReplaceAll(s, "&", "&amp;")
	s = strings.ReplaceAll(s, "<", "&lt;")
	s = strings.ReplaceAll(s, ">", "&gt;")
	s = strings.ReplaceAll(s, "\"", "&quot;")
	s = strings.ReplaceAll(s, "'", "&apos;")
	return s
}

func generateNotePage(note *org.Note, allNotes []*org.Note, publishableIDs map[string]bool, outDir, publishTag, prepublishTag string) error {
	// Re-render content with filtered links and resolved maps
	filteredContent := filterDenoteLinks(note.Content, publishableIDs)
	filteredContent = resolveMapsEmbeds(filteredContent)

	// Find backlinks (only from publishable notes)
	var backlinks []*org.Note
	for _, other := range allNotes {
		if other.Identifier == note.Identifier {
			continue
		}
		if strings.Contains(other.RawContent, "[[denote:"+note.Identifier) {
			backlinks = append(backlinks, other)
		}
	}

	// Filter display tags
	var displayTags []string
	// Tags to exclude from display
	excludeTags := map[string]bool{publishTag: true, prepublishTag: true, "jitensha": true, "poyo": true, "poyoco": true}
	for _, t := range note.Tags {
		// Exclude site-specific and publishing tags from display
		if !excludeTags[t] {
			displayTags = append(displayTags, t)
		}
	}

	// Load and parse the shared view template with publish base
	basePath := filepath.Join(templateDir(), "publish-base.html")
	viewPath := filepath.Join(templateDir(), "view.html")

	tmpl, err := template.New("publish-base.html").Funcs(funcMap).ParseFiles(basePath, viewPath)
	if err != nil {
		return fmt.Errorf("parse templates: %w", err)
	}

	// Create note directory
	noteDir := filepath.Join(outDir, "note", note.Identifier)
	if err := os.MkdirAll(noteDir, 0755); err != nil {
		return err
	}

	f, err := os.Create(filepath.Join(noteDir, "index.html"))
	if err != nil {
		return err
	}
	defer f.Close()

	// Extract description from content (first ~160 chars of text)
	description := extractDescription(filteredContent, 160)

	// Find first image for og:image
	ogImage := normalizePublishedImage(note.HeroImage)
	if ogImage == "" {
		ogImage = extractFirstImage(filteredContent)
	}

	return tmpl.Execute(f, map[string]any{
		"Note":        note,
		"Content":     filteredContent,
		"Backlinks":   backlinks,
		"DisplayTags": displayTags,
		"Publish":     true,
		"Description": description,
		"OGImage":     ogImage,
		"SiteURL":     siteURL(*site),
		"Site":        *site,
	})
}

// extractDescription extracts plain text from HTML content for meta description
func extractDescription(html string, maxLen int) string {
	// Remove HTML tags
	re := regexp.MustCompile(`<[^>]*>`)
	text := re.ReplaceAllString(html, " ")
	text = stdhtml.UnescapeString(text)
	// Collapse whitespace
	text = regexp.MustCompile(`\s+`).ReplaceAllString(text, " ")
	text = strings.TrimSpace(text)
	// Truncate
	if len(text) > maxLen {
		text = text[:maxLen]
		// Try to break at word boundary
		if idx := strings.LastIndex(text, " "); idx > maxLen/2 {
			text = text[:idx]
		}
		text += "..."
	}
	return text
}

// extractFirstImage finds the first image URL in content
func extractFirstImage(html string) string {
	re := regexp.MustCompile(`<img[^>]+src="([^"]+)"`)
	if m := re.FindStringSubmatch(html); len(m) > 1 {
		return m[1]
	}
	return ""
}

var denoteLinkRe = regexp.MustCompile(`<a href="/note/(\d{8}T\d{6})"[^>]*>([^<]+)</a>`)

func filterDenoteLinks(content string, publishableIDs map[string]bool) string {
	return denoteLinkRe.ReplaceAllStringFunc(content, func(match string) string {
		submatches := denoteLinkRe.FindStringSubmatch(match)
		if len(submatches) < 3 {
			return match
		}
		id := submatches[1]
		text := submatches[2]

		if publishableIDs[id] {
			// Rewrite link with trailing slash for static site
			return fmt.Sprintf(`<a href="/note/%s/">%s</a>`, id, text)
		}
		return text // Just the text, no link
	})
}

// Match the entire maps-embed div including all nested content
var mapsEmbedRe = regexp.MustCompile(`<div class="maps-embed" data-maps-url="([^"]+)"><div class="maps-iframe-container"><div class="maps-loading">Loading map...</div></div><a href="[^"]+" class="maps-link"[^>]*>.*?</a></div>`)

func resolveMapsEmbeds(content string) string {
	return mapsEmbedRe.ReplaceAllStringFunc(content, func(match string) string {
		submatches := mapsEmbedRe.FindStringSubmatch(match)
		if len(submatches) < 2 {
			return match
		}
		mapsURL := submatches[1]

		// Resolve the short URL to get embed URL
		embedURL, err := resolveMapsURL(mapsURL)
		if err != nil {
			fmt.Printf("Warning: could not resolve maps URL %s: %v\n", mapsURL, err)
			// Return a simple link instead
			return fmt.Sprintf(`<a href="%s" class="maps-link" target="_blank" rel="noopener">Open in Google Maps</a>`, mapsURL)
		}

		// Return an iframe using the same CSS structure as the main app
		return fmt.Sprintf(`<div class="maps-embed"><div class="maps-iframe-container"><iframe src="%s" loading="lazy" referrerpolicy="no-referrer-when-downgrade" allowfullscreen></iframe></div><a href="%s" class="maps-link" target="_blank" rel="noopener"><svg class="maps-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg><span class="maps-text">Open in Google Maps</span><svg class="maps-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 17L17 7M17 7H7M17 7v10"/></svg></a></div>`, embedURL, mapsURL)
	})
}

func resolveMapsURL(mapsURL string) (string, error) {
	client := &http.Client{
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
		Timeout: 10 * time.Second,
	}

	// Follow redirects manually to get the final URL
	finalURL := mapsURL
	for i := 0; i < 5; i++ {
		resp, err := client.Get(finalURL)
		if err != nil {
			return "", err
		}
		resp.Body.Close()

		if resp.StatusCode >= 300 && resp.StatusCode < 400 {
			location := resp.Header.Get("Location")
			if location == "" {
				break
			}
			finalURL = location
		} else {
			break
		}
	}

	// Extract place name from URL for the embed query
	if strings.Contains(finalURL, "/maps/place/") {
		start := strings.Index(finalURL, "/maps/place/") + len("/maps/place/")
		end := strings.Index(finalURL[start:], "/")
		if end == -1 {
			end = strings.Index(finalURL[start:], "?")
		}
		if end == -1 {
			end = len(finalURL) - start
		}
		placeName := finalURL[start : start+end]
		return "https://www.google.com/maps/embed/v1/place?key=AIzaSyBFw0Qbyq9zTFTd-tUY6dZWTgaQzuU17R8&q=" + url.QueryEscape(placeName), nil
	}

	return "", fmt.Errorf("could not extract place from URL")
}

func copyImages(notesDir, outDir string, notes []*org.Note) error {
	// Create images directory
	imgOutDir := filepath.Join(outDir, "images")
	if err := os.MkdirAll(imgOutDir, 0755); err != nil {
		return err
	}

	// Find all images referenced in publishable notes
	imgRe := regexp.MustCompile(`/images/([^"]+)`)
	copied := make(map[string]bool)

	for _, note := range notes {
		matches := imgRe.FindAllStringSubmatch(note.Content, -1)
		if hero := normalizePublishedImage(note.HeroImage); strings.HasPrefix(hero, "/images/") {
			matches = append(matches, []string{hero, strings.TrimPrefix(hero, "/images/")})
		}
		for _, m := range matches {
			if len(m) > 1 && !copied[m[1]] {
				src := filepath.Join(notesDir, "images", m[1])
				dst := filepath.Join(imgOutDir, m[1])
				if err := copyFile(src, dst); err != nil {
					fmt.Printf("Warning: could not copy image %s: %v\n", m[1], err)
				} else {
					copied[m[1]] = true
				}
			}
		}
	}

	// Also copy attachments (/.attach/XX/UUID/filename)
	attachRe := regexp.MustCompile(`/.attach/([^"]+)`)
	orgDir := filepath.Dir(notesDir) // attachments are in ~/org/.attach, notes are in ~/org/notes

	for _, note := range notes {
		matches := attachRe.FindAllStringSubmatch(note.Content, -1)
		for _, m := range matches {
			if len(m) > 1 && !copied[".attach/"+m[1]] {
				src := filepath.Join(orgDir, ".attach", m[1])
				dst := filepath.Join(outDir, ".attach", m[1])
				// Create parent directory
				if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
					fmt.Printf("Warning: could not create dir for attachment %s: %v\n", m[1], err)
					continue
				}
				if err := copyFile(src, dst); err != nil {
					fmt.Printf("Warning: could not copy attachment %s: %v\n", m[1], err)
				} else {
					copied[".attach/"+m[1]] = true
				}
			}
		}
	}

	return nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()

	_, err = io.Copy(out, in)
	return err
}

// Index template - kept inline since it's specific to the publish site
const indexTemplate = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <link rel="alternate" type="application/rss+xml" title="RSS feed" href="/feed.xml">
    <title>{{.Site}}</title>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Source+Serif+4:opsz,wght@8..60,400;8..60,500;8..60,600&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="/static/css/site.css?v=2">
    <link rel="stylesheet" href="/static/css/{{.IndexCSS}}?v=2">
    <style>
        /* Hide elements not needed for static site */
        .fab-group, #capture-modal, .note-edit-btn { display: none !important; }
        .header-todos-btn { display: none !important; }
    </style>
</head>
<body class="published-index">
    <div class="notes-app">
        <header class="app-header">
            <a class="site-brand" href="/" aria-label="{{.Site}} home">
                <span class="app-title">{{.Site}}</span>
            </a>
            <nav class="site-nav" aria-label="Site navigation">
                {{if eq .Site "poyo.co"}}<a href="/about/">About</a>{{end}}
                <a href="#notes-list">Posts</a>
                <a href="/feed.xml">RSS</a>
            </nav>
        </header>

        <section class="discovery" aria-label="Find articles">
            <div class="search-bar">
                <svg class="search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>
                </svg>
                <input type="text" id="search-input" class="search-input" placeholder="Search the archive" autocomplete="off">
                <button type="button" id="clear-search" class="clear-btn" style="display: none;" aria-label="Clear search">✕</button>
            </div>

            <div class="tags-section">
                <div class="tags-header">
                    <span class="tags-label">Browse topics</span>
                    <button type="button" id="clear-tags" class="clear-tags-btn" style="display: none;">Clear all</button>
                </div>
                <div class="tags-container" id="tags-container">
                    {{range .TagCounts}}
                    <button type="button" class="tag-btn" data-tag="{{.Tag}}">
                        <span class="tag-name">{{.Tag}}</span>
                        <span class="tag-count">{{.Count}}</span>
                    </button>
                    {{end}}
                </div>
            </div>
        </section>

        <div class="notes-list" id="notes-list">
            {{range .Notes}}
            <a href="/note/{{.Identifier}}/" class="note-card" data-title="{{.Title}}" data-tags="{{range .DisplayTags}}{{.}} {{end}}">
                <h2 class="note-title">{{.Title}}</h2>
                {{if .HeroImage}}
                <div class="note-hero-image"><img src="{{.HeroImage}}" alt="" loading="lazy"></div>
                {{end}}
                <div class="note-content">
                    <div class="note-meta">
                        <time class="note-date" datetime="{{.Date.Format "2006-01-02"}}">{{.PublishedDate}}</time>
                        {{range .DisplayTags}}
                        <span class="note-tag">{{.}}</span>
                        {{end}}
                    </div>
                    {{if .Excerpt}}<p class="note-snippet">{{.Excerpt}}</p>{{end}}
                </div>
            </a>
            {{end}}
        </div>

        <div class="empty-state" id="empty-state" style="display: none;">
            <p>No articles match your filters.</p>
            <button type="button" id="reset-filters" class="reset-btn">Reset filters</button>
        </div>

    </div>

    <script>
    (function() {
        const searchInput = document.getElementById('search-input');
        const clearSearch = document.getElementById('clear-search');
        const clearTags = document.getElementById('clear-tags');
        const notesList = document.getElementById('notes-list');
        const emptyState = document.getElementById('empty-state');
        const cards = Array.from(document.querySelectorAll('.note-card'));
        const tagButtons = Array.from(document.querySelectorAll('.tag-btn'));
        const params = new URLSearchParams(window.location.search);
        const selectedTags = new Set((params.get('tags') || '').split(',').filter(Boolean));
        let query = params.get('q') || '';

        function updateURL() {
            const next = new URLSearchParams();
            if (query) next.set('q', query);
            if (selectedTags.size) next.set('tags', Array.from(selectedTags).join(','));
            history.replaceState(null, '', next.size ? '?' + next.toString() : window.location.pathname);
        }

        function applyFilters() {
            const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
            let visible = 0;

            cards.forEach(card => {
                const title = (card.dataset.title || '').toLowerCase();
                const tags = (card.dataset.tags || '').toLowerCase().split(' ').filter(Boolean);
                const matchesQuery = terms.every(term => (title + ' ' + tags.join(' ')).includes(term));
                const matchesTags = Array.from(selectedTags).every(tag => tags.includes(tag.toLowerCase()));
                const show = matchesQuery && matchesTags;
                card.hidden = !show;
                if (show) visible++;
            });

            tagButtons.forEach(button => button.classList.toggle('active', selectedTags.has(button.dataset.tag)));
            clearSearch.style.display = query ? 'block' : 'none';
            clearTags.style.display = selectedTags.size ? 'block' : 'none';
            notesList.style.display = visible ? '' : 'none';
            emptyState.style.display = visible ? 'none' : 'block';
            updateURL();
        }

        let timer;
        searchInput.value = query;
        searchInput.addEventListener('input', event => {
            query = event.target.value;
            clearTimeout(timer);
            timer = setTimeout(applyFilters, 150);
        });

        clearSearch.addEventListener('click', () => {
            query = '';
            searchInput.value = '';
            applyFilters();
            searchInput.focus();
        });

        document.getElementById('tags-container').addEventListener('click', event => {
            const button = event.target.closest('.tag-btn');
            if (!button) return;
            selectedTags.has(button.dataset.tag)
                ? selectedTags.delete(button.dataset.tag)
                : selectedTags.add(button.dataset.tag);
            applyFilters();
        });

        clearTags.addEventListener('click', () => {
            selectedTags.clear();
            applyFilters();
        });

        document.getElementById('reset-filters').addEventListener('click', () => {
            query = '';
            selectedTags.clear();
            searchInput.value = '';
            applyFilters();
        });

        applyFilters();
    })();
    </script>
</body>
</html>
`
