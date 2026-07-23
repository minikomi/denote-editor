package srv

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html/template"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/minikomi/denote-web/srv/org"
	"github.com/rwcarlsen/goexif/exif"

	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
	_ "image/gif"
)

// SiteInfo represents a single published site configuration
type SiteInfo struct {
	Name        string   // Site name for styling (e.g., "poyo.co", "jitensha.coffee")
	Hosts       []string // Hosts that serve this site
	Dir         string   // Directory for static site build
	RsyncTarget string   // Optional rsync destination
	Tag         string   // Tag to publish for this site (e.g., "poyoco", "jitensha")
}

type Server struct {
	NotesDir      string
	TemplatesDir  string
	StaticDir     string
	KagiAPIKey    string
	AssetVersion  string
	Sites         []SiteInfo // Published sites configuration
	PublishTag    string     // Tag marking notes as published (default: "publish")
	PrepublishTag string     // Tag marking notes as draft published (default: "prepublish")

	// Build note jobs (polling-based)
}

// loadAllNotes loads all notes from the filesystem
func (s *Server) loadAllNotes() ([]*org.Note, error) {
	return org.LoadNotesDir(s.NotesDir)
}

// loadNoteByID loads a single note by its identifier from the filesystem
func (s *Server) loadNoteByID(id string) (*org.Note, error) {
	entries, err := os.ReadDir(s.NotesDir)
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".org") {
			continue
		}
		name := e.Name()
		parts := strings.SplitN(name, "--", 2)
		if len(parts) < 2 {
			continue
		}
		identifier := parts[0]
		if identifier == id {
			path := filepath.Join(s.NotesDir, e.Name())
			note, err := org.ParseFile(path)
			if err != nil {
				return nil, err
			}
			return note, nil
		}
	}
	return nil, nil
}

// findJournalByDate finds a journal note for the given date by scanning notes
func (s *Server) findJournalByDate(date time.Time) (*org.Note, error) {
	datePrefix := date.Format("20060102")
	entries, err := os.ReadDir(s.NotesDir)
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".org") {
			continue
		}
		name := e.Name()
		parts := strings.SplitN(name, "--", 2)
		if len(parts) < 2 {
			continue
		}
		identifier := parts[0]
		if !strings.HasPrefix(identifier, datePrefix) {
			continue
		}
		path := filepath.Join(s.NotesDir, e.Name())
		note, err := org.ParseFile(path)
		if err != nil {
			continue
		}
		for _, tag := range note.Tags {
			if tag == "journal" {
				return note, nil
			}
		}
	}
	return nil, nil
}

func New(notesDir string, opts ...Option) (*Server, error) {
	_, thisFile, _, _ := runtime.Caller(0)
	baseDir := filepath.Dir(thisFile)
	srv := &Server{
		NotesDir:      notesDir,
		TemplatesDir:  filepath.Join(baseDir, "templates"),
		StaticDir:     filepath.Join(baseDir, "static"),
		KagiAPIKey:    loadKagiAPIKey(),
		AssetVersion:  getEnvDefault("ASSET_VERSION", fmt.Sprintf("%d", time.Now().Unix())),
		PublishTag:    getEnvDefault("PUBLISH_TAG", "publish"),
		PrepublishTag: getEnvDefault("PREPUBLISH_TAG", "prepublish"),
	}

	// Apply functional options
	for _, opt := range opts {
		opt(srv)
	}

	if err := srv.reloadNotes(); err != nil {
		return nil, err
	}

	// Clean up old temp files (older than 24 hours) on startup
	go func() {
		// Clean up temp photos
		tmpPhotosDir := filepath.Join(notesDir, "tmp-photos")
		if entries, err := os.ReadDir(tmpPhotosDir); err == nil {
			cutoff := time.Now().Add(-24 * time.Hour)
			for _, e := range entries {
				if info, err := e.Info(); err == nil && info.ModTime().Before(cutoff) {
					os.Remove(filepath.Join(tmpPhotosDir, e.Name()))
					slog.Info("cleaned up old temp photo", "name", e.Name())
				}
			}
		}
		// Clean up temp audio
		tmpAudioDir := filepath.Join(notesDir, "tmp-audio")
		if entries, err := os.ReadDir(tmpAudioDir); err == nil {
			cutoff := time.Now().Add(-24 * time.Hour)
			for _, e := range entries {
				if info, err := e.Info(); err == nil && info.ModTime().Before(cutoff) {
					os.Remove(filepath.Join(tmpAudioDir, e.Name()))
					slog.Info("cleaned up old temp audio", "name", e.Name())
				}
			}
		}
	}()

	return srv, nil
}

// Option is a functional option for Server
type Option func(*Server)

// WithSites configures published sites from a slice of SiteInfo
func WithSites(sites []SiteInfo) Option {
	return func(s *Server) {
		s.Sites = sites
	}
}

// WithPublishTags configures the publish/prepublish tags
func WithPublishTags(publish, prepublish string) Option {
	return func(s *Server) {
		s.PublishTag = publish
		s.PrepublishTag = prepublish
	}
}

// WithSite adds a single site configuration (for CLI compatibility)
func WithSite(name string, hosts []string, dir, rsyncTarget, siteTag string) Option {
	return func(s *Server) {
		s.Sites = append(s.Sites, SiteInfo{
			Name:        name,
			Hosts:       hosts,
			Dir:         dir,
			RsyncTarget: rsyncTarget,
			Tag:         siteTag,
		})
	}
}

// parseHosts splits a comma-separated list of hosts
func parseHosts(s string) []string {
	if s == "" {
		return nil
	}
	var hosts []string
	for _, h := range strings.Split(s, ",") {
		if h = strings.TrimSpace(h); h != "" {
			hosts = append(hosts, h)
		}
	}
	return hosts
}

// getEnvDefault returns env var or default
func getEnvDefault(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// loadKagiAPIKey reads the Kagi API key from env, ~/.authinfo, or secrets file.
// ~/.authinfo intentionally takes precedence over secrets.env so rotating the
// key there is enough for the systemd service after restart.
func loadKagiAPIKey() string {
	if key := strings.TrimSpace(os.Getenv("KAGI_API_KEY")); key != "" {
		return key
	}

	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}

	if key := loadKagiAPIKeyFromAuthinfo(filepath.Join(home, ".authinfo")); key != "" {
		return key
	}

	if data, err := os.ReadFile(filepath.Join(home, ".config/shelley/secrets.env")); err == nil {
		for _, line := range strings.Split(string(data), "\n") {
			if strings.HasPrefix(line, "KAGI_API_KEY=") {
				return strings.TrimSpace(strings.TrimPrefix(line, "KAGI_API_KEY="))
			}
		}
	}

	return ""
}

func loadKagiAPIKeyFromAuthinfo(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		parts := strings.Fields(line)
		for i, p := range parts {
			if p == "machine" && i+1 < len(parts) && parts[i+1] == "kagi.com" {
				for j, part := range parts {
					if part == "password" && j+1 < len(parts) {
						return strings.TrimSpace(parts[j+1])
					}
				}
			}
		}
	}
	return ""
}

// reloadNotes is deprecated - notes are now loaded directly from filesystem.
// Kept for API compatibility but does nothing.
func (s *Server) reloadNotes() error {
	slog.Debug("reloadNotes called (deprecated - filesystem is source of truth)")
	return nil
}

type listData struct {
	Notes           []*org.Note
	NotesJSON       template.JS
	Query           string
	Tag             string
	Tags            []string
	TagCounts       []org.TagCount
	Count           int
	Publish         bool
	HasPublishSites bool
	AssetVersion    string
}

type noteData struct {
	Note         *org.Note
	Content      string // rendered HTML content (can be modified for publish)
	Backlinks    []*org.Note
	DisplayTags  []string // tags to display (filtered for publish)
	Publish      bool     // true for published/static output
	Site         string   // site name (poyo.co, jitensha.coffee, etc.)
	AssetVersion string
}

func (s *Server) HandleList(w http.ResponseWriter, r *http.Request) {
	// Load all notes from filesystem
	notes, err := s.loadAllNotes()
	if err != nil {
		http.Error(w, "Failed to load notes", http.StatusInternalServerError)
		return
	}

	query := r.URL.Query().Get("q")
	tag := r.URL.Query().Get("tag")

	// Filter by tag if specified
	if tag != "" {
		var filtered []*org.Note
		for _, n := range notes {
			for _, t := range n.Tags {
				if t == tag {
					filtered = append(filtered, n)
					break
				}
			}
		}
		notes = filtered
	}

	// Search if query specified
	if query != "" {
		notes = org.SearchNotes(notes, query, s.NotesDir)
	}

	notesJSON, _ := json.Marshal(notes)
	tagCountsJSON, _ := json.Marshal(org.GetTagCounts(notes))
	data := listData{
		Notes:           notes,
		NotesJSON:       template.JS(notesJSON),
		Query:           query,
		Tag:             tag,
		Tags:            org.GetAllTags(notes),
		TagCounts:       org.GetTagCounts(notes),
		Count:           len(notes),
		Publish:         false,
		HasPublishSites: len(s.Sites) > 0,
		AssetVersion:    s.AssetVersion,
	}
	_ = tagCountsJSON // available if needed

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "index.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

// findBacklinks returns all notes that link to the given identifier using rg
func (s *Server) findBacklinks(targetID string) []*org.Note {
	pattern := `\[\[denote:` + targetID + `\]`

	cmd := exec.Command("rg", "-l", pattern, s.NotesDir)
	out, err := cmd.Output()
	if err != nil {
		// rg returns exit code 1 if no matches, which is fine
		return nil
	}

	// Parse filenames from rg output
	files := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(files) == 1 && files[0] == "" {
		return nil
	}

	// Load all notes and map filenames to notes
	allNotes, err := s.loadAllNotes()
	if err != nil {
		slog.Warn("load notes for backlinks", "error", err)
		return nil
	}
	var backlinks []*org.Note
	for _, file := range files {
		basename := filepath.Base(file)
		for _, note := range allNotes {
			if note.Filename == basename && note.Identifier != targetID {
				backlinks = append(backlinks, note)
				break
			}
		}
	}
	// Sort by date descending
	sort.Slice(backlinks, func(i, j int) bool {
		return backlinks[i].Date.After(backlinks[j].Date)
	})
	return backlinks
}

func (s *Server) HandleView(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")

	// Find note from filesystem
	note, err := s.loadNoteByID(id)
	if err != nil || note == nil {
		http.NotFound(w, r)
		return
	}
	data := noteData{
		Note:         note,
		Content:      note.Content,
		Backlinks:    s.findBacklinks(id),
		DisplayTags:  note.Tags, // show all tags in normal view
		Publish:      false,
		Site:         "", // empty for normal view
		AssetVersion: s.AssetVersion,
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "view.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

func (s *Server) HandleCodeMirrorDemo(w http.ResponseWriter, r *http.Request) {
	demoPath := filepath.Join(filepath.Dir(s.StaticDir), "demo-data", "codemirror-demo-note.org")

	content, err := os.ReadFile(demoPath)
	if err != nil {
		slog.Warn("read codemirror demo doc", "path", demoPath, "error", err)
		http.Error(w, "Sample document missing", http.StatusInternalServerError)
		return
	}

	sample := struct {
		Title string `json:"title"`
		Body  string `json:"body"`
	}{
		Title: "CodeMirror Demo Sample",
		Body:  string(content),
	}
	sampleJSON, err := json.Marshal(sample)
	if err != nil {
		slog.Warn("marshal codemirror demo doc", "error", err)
		http.Error(w, "Internal error", http.StatusInternalServerError)
		return
	}

	data := struct {
		AssetVersion string
		SampleDoc    template.JS
		SampleSource string
	}{
		AssetVersion: s.AssetVersion,
		SampleDoc:    template.JS(sampleJSON),
		SampleSource: filepath.ToSlash(filepath.Join("srv", "demo-data", filepath.Base(demoPath))),
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "codemirror-demo.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

func (s *Server) HandleEdit(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")

	note, err := s.loadNoteByID(id)
	if err != nil || note == nil {
		http.NotFound(w, r)
		return
	}

	// Load all notes for tags
	allNotes, err := s.loadAllNotes()
	if err != nil {
		slog.Warn("load notes for edit page", "error", err)
		allNotes = []*org.Note{}
	}

	data := struct {
		Note         *org.Note
		TagsStr      string
		OrgContent   string
		AllTags      []string
		AssetVersion string
		HeroImage    string
	}{
		Note:         note,
		TagsStr:      strings.Join(note.Tags, ", "),
		OrgContent:   note.BodyOnly,
		AllTags:      org.GetAllTags(allNotes),
		AssetVersion: s.AssetVersion,
		HeroImage:    note.HeroImage,
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "edit.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

func (s *Server) finalizeTempAttachmentPath(path string) string {
	path = strings.TrimSpace(path)
	if path == "" {
		return ""
	}

	var tmpDir, finalDir string
	switch {
	case strings.HasPrefix(path, "tmp-audio/"):
		tmpDir = "tmp-audio"
		finalDir = "audio"
	case strings.HasPrefix(path, "audio/"):
		tmpDir = "tmp-audio"
		finalDir = "audio"
	case strings.HasPrefix(path, "tmp-photos/"):
		tmpDir = "tmp-photos"
		finalDir = "images"
	case strings.HasPrefix(path, "images/"):
		tmpDir = "tmp-photos"
		finalDir = "images"
	default:
		return path
	}

	filename := strings.TrimPrefix(path, tmpDir+"/")
	filename = strings.TrimPrefix(filename, finalDir+"/")
	if filename == "" || filename != filepath.Base(filename) {
		slog.Warn("invalid temp attachment path", "path", path)
		return path
	}

	srcPath := filepath.Join(s.NotesDir, tmpDir, filename)
	dstPath := filepath.Join(s.NotesDir, finalDir, filename)
	if err := os.MkdirAll(filepath.Join(s.NotesDir, finalDir), 0755); err != nil {
		slog.Warn("failed to create attachment directory", "dir", finalDir, "err", err)
		return path
	}
	if _, err := os.Stat(srcPath); err != nil {
		if os.IsNotExist(err) {
			// The file may already have been finalized by an earlier autosave.
			if _, statErr := os.Stat(dstPath); statErr == nil {
				return finalDir + "/" + filename
			}
		}
		slog.Warn("temp attachment missing", "src", srcPath, "err", err)
		return path
	}
	if err := os.Rename(srcPath, dstPath); err != nil {
		slog.Warn("failed to move temp attachment", "src", srcPath, "dst", dstPath, "err", err)
		return path
	}
	slog.Info("moved temp attachment", "src", srcPath, "dst", dstPath)
	return finalDir + "/" + filename
}

func (s *Server) finalizeTempAttachmentLinks(body string) string {
	// Include final-looking paths so a save can recover files left in the temp
	// directory by an older client-side autosave race.
	attachmentLinkRegex := regexp.MustCompile(`\[\[file:(tmp-audio|tmp-photos|audio|images)/([^\]\n/]+)\]\]`)
	return attachmentLinkRegex.ReplaceAllStringFunc(body, func(match string) string {
		parts := attachmentLinkRegex.FindStringSubmatch(match)
		if len(parts) < 3 {
			return match
		}
		finalPath := s.finalizeTempAttachmentPath(parts[1] + "/" + parts[2])
		return "[[file:" + finalPath + "]]"
	})
}

func (s *Server) HandleSave(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")

	note, err := s.loadNoteByID(id)
	if err != nil || note == nil {
		http.NotFound(w, r)
		return
	}

	// Parse JSON body
	var req struct {
		Title     string `json:"title"`
		Tags      string `json:"tags"`
		Date      string `json:"date"`
		Body      string `json:"body"`
		HeroImage string `json:"heroImage"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid JSON", 400)
		return
	}

	// Parse tags (normalize to lowercase)
	var tags []string
	for _, t := range strings.Split(req.Tags, ",") {
		t = strings.TrimSpace(strings.ToLower(t))
		if t != "" {
			tags = append(tags, t)
		}
	}

	// Parse date (use original if not provided or invalid)
	noteDate := note.Date
	if req.Date != "" {
		// Try multiple formats - the JavaScript editor sends YYYY-MM-DD or YYYY-MM-DD HH:MM
		formats := []string{
			"2006-01-02 Mon 15:04", // Full org format with weekday
			"2006-01-02 15:04",     // Date with time (from HTML inputs)
			"2006-01-02",           // Date only (from HTML date input)
		}
		for _, format := range formats {
			if parsed, err := time.Parse(format, req.Date); err == nil {
				noteDate = parsed
				break
			}
		}
	}

	// Normalize body - preserve internal newlines for paragraph breaks
	body := strings.ReplaceAll(req.Body, "\r\n", "\n")
	body = s.finalizeTempAttachmentLinks(body)
	req.HeroImage = s.finalizeTempAttachmentPath(req.HeroImage)

	frontmatter := org.GenerateFrontmatter(req.Title, noteDate, tags, note.Identifier, req.HeroImage)
	var content string
	if body != "" {
		content = frontmatter + "\n" + body + "\n"
	} else {
		content = frontmatter
	}

	// Copy current file to .stversions before overwriting (local versioning)
	if _, err := os.Stat(note.Path); err == nil {
		stVersionsDir := filepath.Join(filepath.Dir(s.NotesDir), ".stversions", "notes")
		if err := os.MkdirAll(stVersionsDir, 0755); err == nil {
			baseName := strings.TrimSuffix(filepath.Base(note.Path), ".org")
			timestamp := time.Now().Format("20060102-150405")
			versionFile := filepath.Join(stVersionsDir, baseName+"~"+timestamp+".org")
			if oldContent, err := os.ReadFile(note.Path); err == nil {
				os.WriteFile(versionFile, oldContent, 0644)
			}
		}
	}

	// Write to file
	if err := os.WriteFile(note.Path, []byte(content), 0644); err != nil {
		http.Error(w, "Cannot save file", 500)
		return
	}

	// Rename file if title/tags changed (identifier stays the same)
	newFilename := org.GenerateFilename(note.Identifier, req.Title, tags)
	newPath := filepath.Join(filepath.Dir(note.Path), newFilename)
	if newPath != note.Path {
		if err := os.Rename(note.Path, newPath); err != nil {
			slog.Warn("rename failed", "error", err)
		} else {
			slog.Info("renamed note", "from", filepath.Base(note.Path), "to", newFilename)
		}
	}

	slog.Info("saved note", "id", id, "title", req.Title)

	// Reload notes cache
	s.reloadNotes()

	w.WriteHeader(http.StatusOK)
	w.Write([]byte("saved"))
}

func (s *Server) HandleReload(w http.ResponseWriter, r *http.Request) {
	if err := s.reloadNotes(); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

func (s *Server) HandlePublish(w http.ResponseWriter, r *http.Request) {
	// Parse request body - just need site name
	var req struct {
		Site string `json:"site"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(400)
		json.NewEncoder(w).Encode(map[string]string{
			"error": "Invalid request: site is required",
		})
		return
	}

	// Site is required
	if req.Site == "" {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(400)
		json.NewEncoder(w).Encode(map[string]string{
			"error": "site is required",
		})
		return
	}

	// Project root is two levels up from templates dir
	projectRoot := filepath.Dir(filepath.Dir(s.TemplatesDir))

	// Build the publish binary if needed
	buildCmd := exec.Command("make", "publish")
	buildCmd.Dir = projectRoot
	buildOutput, err := buildCmd.CombinedOutput()
	if err != nil {
		slog.Error("build publish failed", "error", err, "output", string(buildOutput))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(500)
		json.NewEncoder(w).Encode(map[string]string{
			"error":  err.Error(),
			"output": string(buildOutput),
		})
		return
	}

	// Find the site to publish
	var site SiteInfo
	found := false
	for _, st := range s.Sites {
		if st.Name == req.Site {
			site = st
			found = true
			break
		}
	}
	if !found {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(404)
		json.NewEncoder(w).Encode(map[string]string{
			"error": "Site not found: " + req.Site,
		})
		return
	}

	siteName := site.Name
	if siteName == "" {
		siteName = strings.Join(site.Hosts, ",")
	}

	slog.Info("publishing site", "site", siteName, "tag", site.Tag, "dir", site.Dir)

	// Run publish-notes binary for this site
	// Use the site's configured tag as the publish tag
	publishArgs := []string{"-notes", s.NotesDir, "-out", site.Dir, "-site", site.Name, "-publish-tag", site.Tag}
	if s.PrepublishTag != "prepublish" {
		publishArgs = append(publishArgs, "-prepublish-tag", s.PrepublishTag)
	}
	// Add site tag as filter if configured (notes need this tag too)
	if site.Tag != "" {
		publishArgs = append(publishArgs, "-site-tag", site.Tag)
	}

	publishCmd := exec.Command("./publish-notes", publishArgs...)
	publishCmd.Dir = projectRoot
	publishOutput, err := publishCmd.CombinedOutput()
	if err != nil {
		slog.Error("publish-notes failed", "site", siteName, "error", err, "output", string(publishOutput))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(500)
		json.NewEncoder(w).Encode(map[string]string{
			"error":  err.Error(),
			"output": string(publishOutput),
		})
		return
	}
	slog.Info("site published", "site", siteName)

	// Rsync if configured for this site
	var rsyncOutput []byte
	if site.RsyncTarget != "" {
		rsyncCmd := exec.Command("rsync", "-av", "--delete", site.Dir+"/", site.RsyncTarget)
		rsyncOutput, err = rsyncCmd.CombinedOutput()
		if err != nil {
			slog.Error("rsync failed", "site", siteName, "error", err, "output", string(rsyncOutput))
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(500)
			json.NewEncoder(w).Encode(map[string]string{
				"error":  "Publish succeeded but rsync failed: " + err.Error(),
				"output": fmt.Sprintf("[%s] Published successfully (tag: %s)\n%s\n\nRsync Error: %s\n%s", siteName, site.Tag, string(publishOutput), err, string(rsyncOutput)),
			})
			return
		}
		slog.Info("rsync completed", "site", siteName)
	}

	output := fmt.Sprintf("[%s] Published successfully (tag: %s)\n%s", siteName, site.Tag, string(publishOutput))
	if site.RsyncTarget != "" {
		output += fmt.Sprintf("\n[%s] Rsync: %s", siteName, string(rsyncOutput))
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"status": "ok",
		"output": output,
	})
}

func (s *Server) HandleNew(w http.ResponseWriter, r *http.Request) {
	notes, err := s.loadAllNotes()
	if err != nil {
		slog.Warn("load notes for new page", "error", err)
		notes = []*org.Note{}
	}

	data := struct {
		Tags         []string
		AssetVersion string
	}{
		Tags:         org.GetAllTags(notes),
		AssetVersion: s.AssetVersion,
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "new.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

func (s *Server) HandleCreateNote(w http.ResponseWriter, r *http.Request) {
	// Parse JSON body
	var req struct {
		Title string `json:"title"`
		Tags  string `json:"tags"`
		Body  string `json:"body"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid JSON", 400)
		return
	}

	// Require title
	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" {
		http.Error(w, "Title is required", 400)
		return
	}

	// Parse tags (normalize to lowercase)
	var tags []string
	for _, t := range strings.Split(req.Tags, ",") {
		t = strings.TrimSpace(strings.ToLower(t))
		if t != "" {
			tags = append(tags, t)
		}
	}

	// Generate identifier (denote format: YYYYMMDDTHHMMSS)
	now := time.Now()
	identifier := now.Format("20060102T150405")

	// Normalize body
	body := strings.ReplaceAll(req.Body, "\r\n", "\n")
	body = strings.TrimSpace(body)
	body = s.finalizeTempAttachmentLinks(body)

	// Generate frontmatter + content
	frontmatter := org.GenerateFrontmatter(req.Title, now, tags, identifier)
	var content string
	if body != "" {
		content = frontmatter + "\n" + body + "\n"
	} else {
		content = frontmatter
	}

	// Generate filename and path
	filename := org.GenerateFilename(identifier, req.Title, tags)
	filePath := filepath.Join(s.NotesDir, filename)

	// Write to file
	if err := os.WriteFile(filePath, []byte(content), 0644); err != nil {
		slog.Warn("create note failed", "error", err)
		http.Error(w, "Cannot create note", 500)
		return
	}

	slog.Info("created note", "id", identifier, "title", req.Title)

	// Reload notes cache
	s.reloadNotes()

	// Return the new note ID
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"id": identifier,
	})
}

func (s *Server) HandleQuickJournal(w http.ResponseWriter, r *http.Request) {
	now := time.Now()

	// Check if a journal for today already exists using findJournalForDate
	existingJournal := s.findJournalForDate(now)

	// Generate heading + active timestamp + blank line for cursor
	heading := now.Format("** 15:04")
	ts := "<" + now.Format("2006-01-02 Mon 15:04>") + ""
	entry := heading + "\n" + ts + "\n"

	if existingJournal != nil {
		// Append timestamp to existing journal
		existingContent, err := os.ReadFile(existingJournal.Path)
		if err != nil {
			slog.Warn("read journal failed", "error", err)
			http.Error(w, "Cannot read journal", 500)
			return
		}

		// Save version backup before modifying
		stVersionsDir := filepath.Join(filepath.Dir(s.NotesDir), ".stversions", "notes")
		if err := os.MkdirAll(stVersionsDir, 0755); err == nil {
			baseName := strings.TrimSuffix(filepath.Base(existingJournal.Path), ".org")
			timestamp := time.Now().Format("20060102-150405")
			versionFile := filepath.Join(stVersionsDir, baseName+"~"+timestamp+".org")
			os.WriteFile(versionFile, existingContent, 0644)
		}

		// Append entry
		newContent := string(existingContent)
		if !strings.HasSuffix(newContent, "\n") {
			newContent += "\n"
		}
		newContent += "\n" + entry

		if err := os.WriteFile(existingJournal.Path, []byte(newContent), 0644); err != nil {
			slog.Warn("update journal failed", "error", err)
			http.Error(w, "Cannot update journal", 500)
			return
		}

		slog.Info("updated journal", "id", existingJournal.Identifier)
		s.reloadNotes()

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{
			"id": existingJournal.Identifier,
		})
		return
	}

	// Create new journal for today
	identifier := now.Format("20060102T150405")

	// Generate title like "Monday 24th Jan 2025"
	day := now.Day()
	suffix := "th"
	switch day % 10 {
	case 1:
		if day != 11 {
			suffix = "st"
		}
	case 2:
		if day != 12 {
			suffix = "nd"
		}
	case 3:
		if day != 13 {
			suffix = "rd"
		}
	}
	title := now.Format("Monday ") + fmt.Sprintf("%d%s ", day, suffix) + now.Format("Jan 2006")

	tags := []string{"journal"}

	// Generate frontmatter with initial entry
	frontmatter := org.GenerateFrontmatter(title, now, tags, identifier)
	content := frontmatter + "\n" + entry

	// Generate filename and path
	filename := org.GenerateFilename(identifier, title, tags)
	filePath := filepath.Join(s.NotesDir, filename)

	// Write to file
	if err := os.WriteFile(filePath, []byte(content), 0644); err != nil {
		slog.Warn("create journal failed", "error", err)
		http.Error(w, "Cannot create journal", 500)
		return
	}

	slog.Info("created journal", "id", identifier, "title", title)

	// Reload notes cache
	s.reloadNotes()

	// Return the new note ID
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"id": identifier,
	})
}

// HandleJournal handles GET /journal
// Auto-creates/opens today's journal
// TEMP DISABLED - set to true to enable
const journalAutoRedirect = true

func (s *Server) HandleJournal(w http.ResponseWriter, r *http.Request) {
	if journalAutoRedirect {
		s.doJournalEntry(w, r)
		return
	}
	// Show placeholder page while creating shortcut
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Write([]byte(`<!DOCTYPE html><html><head><title>Journal</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f5f3e8;font-family:sans-serif;}</style>
</head><body><h1>Journal</h1></body></html>`))
}

// doJournalEntry creates/opens today's journal and redirects to edit
func (s *Server) doJournalEntry(w http.ResponseWriter, r *http.Request) {
	now := time.Now()

	// Check if a journal for today already exists using findJournalForDate
	existingJournal := s.findJournalForDate(now)

	// Generate heading + active timestamp + blank line for cursor
	heading := now.Format("** 15:04")
	ts := "<" + now.Format("2006-01-02 Mon 15:04>") + ""
	entry := heading + "\n" + ts + "\n"

	if existingJournal != nil {
		// Append timestamp to existing journal
		existingContent, err := os.ReadFile(existingJournal.Path)
		if err != nil {
			slog.Warn("read journal failed", "error", err)
			http.Error(w, "Cannot read journal", 500)
			return
		}

		newContent := string(existingContent)
		if !strings.HasSuffix(newContent, "\n") {
			newContent += "\n"
		}
		newContent += "\n" + entry

		if err := os.WriteFile(existingJournal.Path, []byte(newContent), 0644); err != nil {
			slog.Warn("update journal failed", "error", err)
			http.Error(w, "Cannot update journal", 500)
			return
		}

		slog.Info("updated journal", "id", existingJournal.Identifier)
		s.reloadNotes()
		http.Redirect(w, r, "/note/"+existingJournal.Identifier+"/edit?focus=end", http.StatusSeeOther)
		return
	}

	// Create new journal for today
	identifier := now.Format("20060102T150405")

	day := now.Day()
	suffix := "th"
	switch day % 10 {
	case 1:
		if day != 11 {
			suffix = "st"
		}
	case 2:
		if day != 12 {
			suffix = "nd"
		}
	case 3:
		if day != 13 {
			suffix = "rd"
		}
	}
	title := now.Format("Monday ") + fmt.Sprintf("%d%s ", day, suffix) + now.Format("Jan 2006")
	tags := []string{"journal"}

	frontmatter := org.GenerateFrontmatter(title, now, tags, identifier)
	content := frontmatter + "\n" + entry

	filename := org.GenerateFilename(identifier, title, tags)
	filePath := filepath.Join(s.NotesDir, filename)

	if err := os.WriteFile(filePath, []byte(content), 0644); err != nil {
		slog.Warn("create journal failed", "error", err)
		http.Error(w, "Cannot create journal", 500)
		return
	}

	slog.Info("created journal", "id", identifier, "title", title)
	http.Redirect(w, r, "/note/"+identifier+"/edit?focus=end", http.StatusSeeOther)
}

func (s *Server) findJournalForDate(date time.Time) *org.Note {
	journal, err := s.findJournalByDate(date)
	if err != nil {
		slog.Warn("find journal by date", "error", err)
	}
	return journal
}

func journalTitleForDate(date time.Time) string {
	day := date.Day()
	suffix := "th"
	switch day % 10 {
	case 1:
		if day != 11 {
			suffix = "st"
		}
	case 2:
		if day != 12 {
			suffix = "nd"
		}
	case 3:
		if day != 13 {
			suffix = "rd"
		}
	}
	return date.Format("Monday ") + fmt.Sprintf("%d%s ", day, suffix) + date.Format("Jan 2006")
}

// HandleCapturePage shows a simple capture form
func (s *Server) HandleCapturePage(w http.ResponseWriter, r *http.Request) {
	notes, err := s.loadAllNotes()
	if err != nil {
		slog.Warn("load notes for capture page", "error", err)
		notes = []*org.Note{}
	}

	data := struct {
		Tags         []string
		AssetVersion string
	}{
		Tags:         org.GetAllTags(notes),
		AssetVersion: s.AssetVersion,
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "capture.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

func (s *Server) HandleQuickCapture(w http.ResponseWriter, r *http.Request) {
	// Parse JSON body
	var req struct {
		Title string `json:"title"`
		Tags  string `json:"tags"`
		Body  string `json:"body"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid JSON", 400)
		return
	}

	// Require title
	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" {
		http.Error(w, "Title is required", 400)
		return
	}

	now := time.Now()
	identifier := now.Format("20060102T150405")

	// Parse tags from request, default to refile if none (normalize to lowercase)
	var tags []string
	for _, t := range strings.Split(req.Tags, ",") {
		t = strings.TrimSpace(strings.ToLower(t))
		if t != "" {
			tags = append(tags, t)
		}
	}
	if len(tags) == 0 {
		tags = []string{"refile"}
	}

	// Normalize body
	body := strings.ReplaceAll(req.Body, "\r\n", "\n")
	body = strings.TrimSpace(body)
	body = s.finalizeTempAttachmentLinks(body)

	// Generate frontmatter + content
	frontmatter := org.GenerateFrontmatter(req.Title, now, tags, identifier)
	var content string
	if body != "" {
		content = frontmatter + "\n" + body + "\n"
	} else {
		content = frontmatter
	}

	// Generate filename and path
	filename := org.GenerateFilename(identifier, req.Title, tags)
	filePath := filepath.Join(s.NotesDir, filename)

	// Write to file
	if err := os.WriteFile(filePath, []byte(content), 0644); err != nil {
		slog.Warn("create capture failed", "error", err)
		http.Error(w, "Cannot create capture", 500)
		return
	}

	slog.Info("created capture", "id", identifier, "title", req.Title)

	// Reload notes cache
	s.reloadNotes()

	// Return the new note ID
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"id": identifier,
	})
}

func (s *Server) HandleAPISearch(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query().Get("q")
	tag := r.URL.Query().Get("tag")

	notes, err := s.loadAllNotes()
	if err != nil {
		slog.Warn("load notes for API search", "error", err)
		notes = []*org.Note{}
	}

	if tag != "" {
		var filtered []*org.Note
		for _, n := range notes {
			for _, t := range n.Tags {
				if t == tag {
					filtered = append(filtered, n)
					break
				}
			}
		}
		notes = filtered
	}

	if query != "" {
		notes = org.SearchNotes(notes, query, s.NotesDir)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(notes)
}

func (s *Server) HandleAPITags(w http.ResponseWriter, r *http.Request) {
	notes, err := s.loadAllNotes()
	if err != nil {
		slog.Warn("load notes for API tags", "error", err)
		notes = []*org.Note{}
	}
	tags := org.GetAllTags(notes)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(tags)
}

// HandleAPINotes returns all notes (for build-note modal)
func (s *Server) HandleAPINotes(w http.ResponseWriter, r *http.Request) {
	type noteInfo struct {
		ID    string   `json:"id"`
		Title string   `json:"title"`
		Tags  []string `json:"tags"`
	}
	allNotes, err := s.loadAllNotes()
	if err != nil {
		slog.Warn("load notes for API notes", "error", err)
		allNotes = []*org.Note{}
	}
	notes := make([]noteInfo, 0, len(allNotes))
	for _, n := range allNotes {
		notes = append(notes, noteInfo{
			ID:    n.Identifier,
			Title: n.Title,
			Tags:  n.Tags,
		})
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(notes)
}

// HandleAPIGetNote returns a single note's content
func (s *Server) HandleAPIGetNote(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	note, err := s.loadNoteByID(id)
	if err != nil || note == nil {
		http.Error(w, "Note not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"id":      note.Identifier,
		"title":   note.Title,
		"tags":    note.Tags,
		"body":    note.BodyOnly,
		"modTime": note.ModTime.Unix(),
	})
}

// TodoGroup represents todos grouped by note
type TodoGroup struct {
	NoteID    string
	NoteTitle string
	Items     []org.TodoItem
}

// HandlePublishPage displays the publish page
func (s *Server) HandlePublishPage(w http.ResponseWriter, r *http.Request) {
	// Get tag from query param or localStorage (passed via URL)
	tag := r.URL.Query().Get("tag")

	// Build site data with per-site counts
	var siteData []struct {
		Name            string
		Hosts           []string
		Tag             string
		PublishedCount  int
		PrepublishCount int
	}

	// Load all notes for counting
	allNotes, err := s.loadAllNotes()
	if err != nil {
		slog.Warn("load notes for publish page", "error", err)
	}

	for _, site := range s.Sites {
		var publishedCount, prepublishCount int
		for _, note := range allNotes {
			hasPublish := false
			hasPrepublish := false
			for _, noteTag := range note.Tags {
				// Check if note has the base publish tag
				if noteTag == s.PublishTag {
					hasPublish = true
				}
				// Check if note has the base prepublish tag
				if noteTag == s.PrepublishTag {
					hasPrepublish = true
				}
			}
			// For site-specific counting, we need to consider site tags
			// Site requires both publish tag AND site-specific tag (if set)
			hasTag := site.Tag == ""
			if site.Tag != "" {
				for _, noteTag := range note.Tags {
					if noteTag == site.Tag {
						hasTag = true
						break
					}
				}
			}

			if hasTag {
				if hasPublish && !hasPrepublish {
					publishedCount++
				} else if hasPrepublish {
					prepublishCount++
				}
			}
		}

		siteData = append(siteData, struct {
			Name            string
			Hosts           []string
			Tag             string
			PublishedCount  int
			PrepublishCount int
		}{
			Name:            site.Name,
			Hosts:           site.Hosts,
			Tag:             site.Tag,
			PublishedCount:  publishedCount,
			PrepublishCount: prepublishCount,
		})
	}

	// Get error from query param if any
	errorMsg := r.URL.Query().Get("error")

	data := struct {
		Tag   string
		Error string
		Sites []struct {
			Name            string
			Hosts           []string
			Tag             string
			PublishedCount  int
			PrepublishCount int
		}
		AssetVersion string
	}{
		Tag:          tag,
		Error:        errorMsg,
		Sites:        siteData,
		AssetVersion: s.AssetVersion,
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "publish.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

// HandleTodos displays the aggregated TODO list view
func (s *Server) HandleTodos(w http.ResponseWriter, r *http.Request) {
	// Load all notes from filesystem
	notes, err := s.loadAllNotes()
	if err != nil {
		http.Error(w, "Failed to load notes", http.StatusInternalServerError)
		return
	}

	showCompleted := r.URL.Query().Get("completed") == "1"
	todos := org.GetAllTodos(notes, showCompleted)

	// Group todos by note
	groupMap := make(map[string]*TodoGroup)
	var groupOrder []string
	for _, todo := range todos {
		if _, exists := groupMap[todo.NoteID]; !exists {
			groupMap[todo.NoteID] = &TodoGroup{
				NoteID:    todo.NoteID,
				NoteTitle: todo.NoteTitle,
				Items:     []org.TodoItem{},
			}
			groupOrder = append(groupOrder, todo.NoteID)
		}
		groupMap[todo.NoteID].Items = append(groupMap[todo.NoteID].Items, todo)
	}

	// Build ordered groups slice
	var groups []TodoGroup
	for _, noteID := range groupOrder {
		groups = append(groups, *groupMap[noteID])
	}

	data := struct {
		Groups        []TodoGroup
		ShowCompleted bool
		TotalOpen     int
		TotalDone     int
		AssetVersion  string
	}{
		Groups:        groups,
		ShowCompleted: showCompleted,
		AssetVersion:  s.AssetVersion,
	}

	// Count open vs done
	allTodos := org.GetAllTodos(notes, true)
	for _, t := range allTodos {
		if t.State == "DONE" || t.State == "CANCELLED" || t.IsChecked {
			data.TotalDone++
		} else {
			data.TotalOpen++
		}
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "todos.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

// HandleAPITodos returns todos as JSON
func (s *Server) HandleAPITodos(w http.ResponseWriter, r *http.Request) {
	notes, err := s.loadAllNotes()
	if err != nil {
		slog.Warn("load notes for API todos", "error", err)
		notes = []*org.Note{}
	}
	showCompleted := r.URL.Query().Get("completed") == "1"
	todos := org.GetAllTodos(notes, showCompleted)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(todos)
}

// AgendaItem represents a scheduled or deadline item for the agenda view
type AgendaItem struct {
	org.TodoItem
	IsDeadline  bool   // true = deadline, false = scheduled
	DateStr     string // formatted date string
	TimeStr     string // time if present (e.g., "14:00")
	Distance    string // relative distance like "3 days away", "overdue 2 days"
	IsNowMarker bool   // true = this is the "now" indicator row
	IsHourRail  bool   // true = hour grid separator rail (e.g., "── 08:00 ──")
}

// AgendaSection groups items into a proximity-based section
type AgendaSection struct {
	Title    string       // e.g., "Overdue", "Today", "This Week"
	Subtitle string       // date range subtitle
	Key      string       // section key for styling
	Count    int          // number of items
	Items    []AgendaItem // items in this section
}

// flattenAgendaTodos recursively walks the todo tree and produces a flat list
// of TodoItems. Children that have their own deadline/scheduled become independent
// items; children without dates stay nested under their parent.
func flattenAgendaTodos(todos []org.TodoItem) []org.TodoItem {
	var result []org.TodoItem
	for _, todo := range todos {
		result = append(result, flattenOneAgendaTodo(todo)...)
	}
	return result
}

// flattenOneAgendaTodo processes a single todo and its descendants recursively.
func flattenOneAgendaTodo(todo org.TodoItem) []org.TodoItem {
	// Separate children: those with their own dates vs those without
	var datedChildren, undatedChildren []org.TodoItem
	for _, child := range todo.Children {
		if child.Deadline != nil || child.Scheduled != nil {
			datedChildren = append(datedChildren, child)
		} else {
			undatedChildren = append(undatedChildren, child)
		}
	}

	// Recursively process undated children (their sub-children may have dates)
	var keptChildren []org.TodoItem
	for _, child := range undatedChildren {
		processed := flattenOneAgendaTodo(child)
		keptChildren = append(keptChildren, processed...)
	}

	// Only keep undated+processed children nested under this todo
	todo.Children = keptChildren

	var result []org.TodoItem
	result = append(result, todo)

	// Dated children become independent items (recursively)
	for _, child := range datedChildren {
		result = append(result, flattenOneAgendaTodo(child)...)
	}

	return result
}

// HandleAgenda displays the agenda view with proximity-grouped sections
func (s *Server) HandleAgenda(w http.ResponseWriter, r *http.Request) {
	notes, err := s.loadAllNotes()
	if err != nil {
		http.Error(w, "Failed to load notes", http.StatusInternalServerError)
		return
	}

	rangeParam := r.URL.Query().Get("range")
	if rangeParam == "" {
		rangeParam = "week"
	}

	now := time.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	tomorrow := today.AddDate(0, 0, 1)

	// Calculate week boundaries (Monday-based)
	weekday := today.Weekday()
	weekdayInt := int(weekday)
	if weekdayInt == 0 {
		weekdayInt = 7
	}
	thisWeekMonday := today.AddDate(0, 0, -(weekdayInt - 1))
	thisWeekSunday := thisWeekMonday.AddDate(0, 0, 6)
	nextWeekMonday := thisWeekMonday.AddDate(0, 0, 7)
	nextWeekSunday := nextWeekMonday.AddDate(0, 0, 6)

	// Calculate month boundaries
	year, month, _ := today.Date()
	loc := today.Location()
	thisMonthStart := time.Date(year, month, 1, 0, 0, 0, 0, loc)
	nextMonthStart := thisMonthStart.AddDate(0, 1, 0)

	endDt := agendaEndDate(rangeParam, today)

	// Collect all items into proximity buckets
	var (
		overdueItems     []AgendaItem
		todayItems       []AgendaItem
		tomorrowItems    []AgendaItem
		thisWeekItems    []AgendaItem
		nextWeekItems    []AgendaItem
		thisMonthItems   []AgendaItem
		futureItems      []AgendaItem
		unscheduledItems []AgendaItem
	)

	for _, note := range notes {
		todos := flattenAgendaTodos(org.ExtractTodos(note))
		for _, todo := range todos {
			// Has deadline?
			if todo.Deadline != nil {
				d := time.Date(todo.Deadline.Year(), todo.Deadline.Month(), todo.Deadline.Day(), 0, 0, 0, 0, now.Location())
				item := AgendaItem{
					TodoItem:   todo,
					IsDeadline: true,
					DateStr:    todo.Deadline.Format("Jan 2"),
				}
				if todo.Deadline.Hour() != 0 || todo.Deadline.Minute() != 0 {
					item.TimeStr = todo.Deadline.Format("15:04")
				}

				daysDiff := int(d.Sub(today).Hours() / 24)

				if d.Before(today) {
					if agendaIsCompleted(todo) {
						continue
					}
					if daysDiff == -1 {
						item.Distance = "Yesterday"
					} else {
						item.Distance = fmt.Sprintf("%d days ago", -daysDiff)
					}
					overdueItems = append(overdueItems, item)
				} else if d.Equal(today) {
					item.Distance = "Due today"
					todayItems = append(todayItems, item)
				} else if d.Equal(tomorrow) {
					item.Distance = "Due tomorrow"
					tomorrowItems = append(tomorrowItems, item)
				} else if !d.After(thisWeekSunday) {
					item.Distance = fmt.Sprintf("%d days away", daysDiff)
					thisWeekItems = append(thisWeekItems, item)
				} else if !d.After(nextWeekSunday) {
					item.Distance = fmt.Sprintf("%d days away", daysDiff)
					nextWeekItems = append(nextWeekItems, item)
				} else if !d.Before(nextMonthStart) {
					item.Distance = fmt.Sprintf("%d days away", daysDiff)
					thisMonthItems = append(thisMonthItems, item)
				} else if !d.After(endDt) {
					item.Distance = fmt.Sprintf("%d days away", daysDiff)
					futureItems = append(futureItems, item)
				}
				continue
			}

			// Has scheduled?
			if todo.Scheduled != nil {
				d := time.Date(todo.Scheduled.Year(), todo.Scheduled.Month(), todo.Scheduled.Day(), 0, 0, 0, 0, now.Location())
				item := AgendaItem{
					TodoItem:   todo,
					IsDeadline: false,
					DateStr:    todo.Scheduled.Format("Jan 2"),
				}
				if todo.Scheduled.Hour() != 0 || todo.Scheduled.Minute() != 0 {
					item.TimeStr = todo.Scheduled.Format("15:04")
				}

				daysDiff := int(d.Sub(today).Hours() / 24)

				if d.Before(today) {
					if agendaIsCompleted(todo) {
						continue
					}
					if daysDiff == -1 {
						item.Distance = "Yesterday"
					} else {
						item.Distance = fmt.Sprintf("%d days ago", -daysDiff)
					}
					// Past scheduled: only show if same week
					if !d.Before(thisWeekMonday) {
						overdueItems = append(overdueItems, item)
					}
				} else if d.Equal(today) {
					item.Distance = "Today"
					todayItems = append(todayItems, item)
				} else if d.Equal(tomorrow) {
					item.Distance = "Tomorrow"
					tomorrowItems = append(tomorrowItems, item)
				} else if !d.After(thisWeekSunday) {
					item.Distance = fmt.Sprintf("%d days away", daysDiff)
					thisWeekItems = append(thisWeekItems, item)
				} else if !d.After(nextWeekSunday) {
					item.Distance = fmt.Sprintf("%d days away", daysDiff)
					nextWeekItems = append(nextWeekItems, item)
				} else if !d.Before(nextMonthStart) {
					item.Distance = fmt.Sprintf("%d days away", daysDiff)
					thisMonthItems = append(thisMonthItems, item)
				} else if !d.After(endDt) {
					item.Distance = fmt.Sprintf("%d days away", daysDiff)
					futureItems = append(futureItems, item)
				}
				continue
			}

			// Unscheduled TODO: skip completed items
			if !agendaIsCompleted(todo) {
				unscheduledItems = append(unscheduledItems, AgendaItem{
					TodoItem: todo,
					Distance: "No date",
				})
			}
		}
	}

	// Build Today timeline (hour grid + timed items + now marker)
	sortSl := func(items []AgendaItem) {
		sort.Slice(items, func(i, j int) bool {
			if items[i].IsDeadline != items[j].IsDeadline {
				return items[i].IsDeadline
			}
			pi := agendaPriorityRank(items[i].Priority)
			pj := agendaPriorityRank(items[j].Priority)
			if pi != pj {
				return pi < pj
			}
			return items[i].NoteTitle < items[j].NoteTitle
		})
	}

	// Sort today items: timed first by time, then untimed
	sort.SliceStable(todayItems, func(i, j int) bool {
		ti, tj := todayItems[i], todayItems[j]
		hasTimeI := ti.TimeStr != ""
		hasTimeJ := tj.TimeStr != ""
		if hasTimeI != hasTimeJ {
			return hasTimeI
		}
		if hasTimeI && hasTimeJ {
			return ti.TimeStr < tj.TimeStr
		}
		if ti.IsDeadline != tj.IsDeadline {
			return ti.IsDeadline
		}
		return agendaPriorityRank(ti.Priority) < agendaPriorityRank(tj.Priority)
	})

	// Split into timed and untimed
	var timedToday, untimedToday []AgendaItem
	for _, item := range todayItems {
		if item.TimeStr != "" {
			timedToday = append(timedToday, item)
		} else {
			untimedToday = append(untimedToday, item)
		}
	}

	// Build hour rails 06-23 and interleave timed items
	nowTimeStr := now.Format("15:04")
	timelineItems := []AgendaItem{}
	ti := 0
	for hour := 6; hour <= 23; hour++ {
		hourStr := fmt.Sprintf("%02d:00", hour)
		nextHourStr := fmt.Sprintf("%02d:00", hour+1)

		// Hour rail
		timelineItems = append(timelineItems, AgendaItem{
			IsHourRail: true,
			TimeStr:    hourStr,
		})

		// Insert timed items that belong at this hour
		for ti < len(timedToday) {
			itemTime := timedToday[ti].TimeStr
			if itemTime >= hourStr && itemTime < nextHourStr {
				timelineItems = append(timelineItems, timedToday[ti])
				ti++
			} else {
				break
			}
		}

		// Insert now marker if current time falls in this hour slot
		if nowTimeStr >= hourStr && nowTimeStr < nextHourStr {
			timelineItems = append(timelineItems, AgendaItem{
				IsNowMarker: true,
				Distance:    nowTimeStr,
			})
		}
	}

	// Any remaining timed items past 23:00
	for ti < len(timedToday) {
		timelineItems = append(timelineItems, timedToday[ti])
		ti++
	}

	sortSl(overdueItems)
	sortSl(tomorrowItems)
	sortSl(thisWeekItems)
	sortSl(nextWeekItems)
	sortSl(thisMonthItems)
	sortSl(futureItems)
	sortSl(unscheduledItems)

	// Build sections
	var sections []AgendaSection
	addSection := func(subtitle, key string, items []AgendaItem) {
		if len(items) == 0 {
			return
		}
		sections = append(sections, AgendaSection{
			Subtitle: subtitle,
			Key:      key,
			Count:    len(items),
			Items:    items,
		})
	}

	monthEnd := nextMonthStart.AddDate(0, 0, -1)

	addSection(today.Format("Mon Jan 2"), "today", timelineItems)
	if len(untimedToday) > 0 {
		addSection("Also today", "today-untimed", untimedToday)
	}
	addSection(tomorrow.Format("Mon Jan 2"), "tomorrow", tomorrowItems)
	addSection(thisWeekMonday.Format("Mon Jan 2")+" — "+thisWeekSunday.Format("Mon Jan 2"), "this-week", thisWeekItems)
	addSection(nextWeekMonday.Format("Mon Jan 2")+" — "+nextWeekSunday.Format("Mon Jan 2"), "next-week", nextWeekItems)
	addSection(thisMonthStart.Format("Jan 2006")+" — "+monthEnd.Format("Jan 2"), "this-month", thisMonthItems)
	addSection(endDt.Format("Mon Jan 2")+"+", "future", futureItems)
	addSection("No date", "unscheduled", unscheduledItems)
	addSection("Overdue", "overdue", overdueItems)

	data := struct {
		Sections     []AgendaSection
		Range        string
		AssetVersion string
	}{
		Sections:     sections,
		Range:        rangeParam,
		AssetVersion: s.AssetVersion,
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "agenda.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

// agendaEndDate returns the end date for a given range param.
func agendaEndDate(rangeParam string, today time.Time) time.Time {
	switch rangeParam {
	case "week":
		return today.AddDate(0, 0, 7)
	case "month":
		return today.AddDate(0, 1, 0)
	default:
		return today.AddDate(10, 0, 0)
	}
}

// agendaPriorityRank returns a numeric rank for priority (lower = higher priority).
func agendaPriorityRank(p string) int {
	switch p {
	case "A":
		return 0
	case "B":
		return 1
	case "C":
		return 2
	default:
		return 3
	}
}

// agendaIsCompleted returns true if the todo is in a done/cancelled state.
func agendaIsCompleted(todo org.TodoItem) bool {
	return todo.State == "DONE" || todo.State == "CANCELLED" || todo.IsChecked
}

// HandleToggleTodo toggles a TODO state or checkbox
func (s *Server) HandleToggleTodo(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")

	// Parse request
	var req struct {
		Line     int  `json:"line"`
		Checkbox bool `json:"checkbox"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid JSON", 400)
		return
	}

	// Find the note
	note, err := s.loadNoteByID(id)
	if err != nil || note == nil {
		http.NotFound(w, r)
		return
	}

	// Read file content
	content, err := os.ReadFile(note.Path)
	if err != nil {
		http.Error(w, "Cannot read file", 500)
		return
	}

	lines := strings.Split(string(content), "\n")
	if req.Line < 1 || req.Line > len(lines) {
		http.Error(w, "Invalid line number", 400)
		return
	}

	lineIdx := req.Line - 1
	line := lines[lineIdx]
	var newLine string
	var newState string

	if req.Checkbox {
		// Toggle checkbox: [ ] <-> [X]
		if strings.Contains(line, "[ ]") {
			newLine = strings.Replace(line, "[ ]", "[X]", 1)
			newState = "checked"
		} else if strings.Contains(line, "[X]") || strings.Contains(line, "[x]") {
			newLine = strings.Replace(line, "[X]", "[ ]", 1)
			newLine = strings.Replace(newLine, "[x]", "[ ]", 1)
			newState = "unchecked"
		} else {
			http.Error(w, "No checkbox found on line", 400)
			return
		}
	} else {
		// Toggle TODO state: TODO <-> DONE
		if strings.Contains(line, "TODO ") {
			newLine = strings.Replace(line, "TODO ", "DONE ", 1)
			newState = "DONE"
		} else if strings.Contains(line, "DONE ") {
			newLine = strings.Replace(line, "DONE ", "TODO ", 1)
			newState = "TODO"
		} else if strings.Contains(line, "WAITING ") {
			newLine = strings.Replace(line, "WAITING ", "DONE ", 1)
			newState = "DONE"
		} else if strings.Contains(line, "NEXT ") {
			newLine = strings.Replace(line, "NEXT ", "DONE ", 1)
			newState = "DONE"
		} else if strings.Contains(line, "STARTED ") {
			newLine = strings.Replace(line, "STARTED ", "DONE ", 1)
			newState = "DONE"
		} else {
			http.Error(w, "No TODO keyword found on line", 400)
			return
		}
	}

	lines[lineIdx] = newLine

	// Write back
	if err := os.WriteFile(note.Path, []byte(strings.Join(lines, "\n")), 0644); err != nil {
		http.Error(w, "Cannot write file", 500)
		return
	}

	slog.Info("toggled todo", "note", id, "line", req.Line, "newState", newState)

	// Reload notes
	s.reloadNotes()

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"state": newState})
}

// HandleShare handles the Web Share Target API
func (s *Server) HandleShare(w http.ResponseWriter, r *http.Request) {
	if r.Method == "GET" {
		// GET request - show the share form with URL params
		title := r.URL.Query().Get("title")
		text := r.URL.Query().Get("text")
		url := r.URL.Query().Get("url")

		// Build body from text and url
		var body string
		if text != "" {
			body = text
		}
		if url != "" {
			if body != "" {
				body += "\n\n"
			}
			body += url
		}

		// Check if text looks like a URL (for auto-bookmark detection)
		detectedURL := url
		if detectedURL == "" && text != "" {
			trimmed := strings.TrimSpace(text)
			if strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://") {
				// Text is just a URL
				if !strings.Contains(trimmed, "\n") && !strings.Contains(trimmed, " ") {
					detectedURL = trimmed
					body = "" // Clear body since it's just the URL
				}
			}
		}

		data := struct {
			Title        string
			Body         string
			Images       []string
			ImagePaths   []string
			SharedURL    string
			AssetVersion string
		}{
			Title:        title,
			Body:         body,
			Images:       nil,
			ImagePaths:   nil,
			SharedURL:    detectedURL,
			AssetVersion: s.AssetVersion,
		}

		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if err := s.renderTemplate(w, "share.html", data); err != nil {
			slog.Warn("render template", "error", err)
			http.Error(w, "Internal error", 500)
		}
		return
	}

	// POST request - handle form data with files
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		http.Error(w, "Failed to parse form", 400)
		return
	}

	title := r.FormValue("title")
	text := r.FormValue("text")
	sharedURL := r.FormValue("url")

	// Check if text looks like a URL (for auto-bookmark detection)
	if sharedURL == "" && text != "" {
		trimmed := strings.TrimSpace(text)
		if strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://") {
			if !strings.Contains(trimmed, "\n") && !strings.Contains(trimmed, " ") {
				sharedURL = trimmed
				text = "" // Clear text since it's just the URL
			}
		}
	}

	// Build body from text and url
	var body string
	if text != "" {
		body = text
	}
	if sharedURL != "" && text != "" {
		// Only add URL to body if there's other text
		body += "\n\n" + sharedURL
	}

	// Handle shared images
	var imagePaths []string
	var imageURLs []string
	files := r.MultipartForm.File["images"]
	for _, fh := range files {
		file, err := fh.Open()
		if err != nil {
			continue
		}
		defer file.Close()

		// Determine extension from content type
		contentType := fh.Header.Get("Content-Type")
		var ext string
		switch contentType {
		case "image/jpeg":
			ext = ".jpg"
		case "image/png":
			ext = ".png"
		case "image/gif":
			ext = ".gif"
		case "image/webp":
			ext = ".webp"
		default:
			continue
		}

		// Read EXIF orientation before decoding (only for JPEG)
		var orientation int = 1
		if contentType == "image/jpeg" {
			exifData, err := exif.Decode(file)
			if err == nil {
				if orientTag, err := exifData.Get(exif.Orientation); err == nil {
					if o, err := orientTag.Int(0); err == nil {
						orientation = o
					}
				}
			}
			file.Seek(0, io.SeekStart)
		}

		// Create images directory
		imagesDir := filepath.Join(s.NotesDir, "images")
		if err := os.MkdirAll(imagesDir, 0755); err != nil {
			continue
		}

		// Generate unique filename - convert to JPEG if rotation needed
		randomBytes := make([]byte, 8)
		rand.Read(randomBytes)
		if orientation != 1 && ext != ".gif" {
			ext = ".jpg" // Will re-encode as JPEG after rotation
		}
		filename := fmt.Sprintf("%s-%s%s",
			time.Now().Format("20060102-150405"),
			hex.EncodeToString(randomBytes),
			ext)
		dstPath := filepath.Join(imagesDir, filename)

		// If rotation needed, decode, rotate, and re-encode
		if orientation != 1 && ext != ".gif" {
			img, _, err := image.Decode(file)
			if err != nil {
				continue
			}
			img = applyExifOrientation(img, orientation)
			dst, err := os.Create(dstPath)
			if err != nil {
				continue
			}
			if err := jpeg.Encode(dst, img, &jpeg.Options{Quality: 85}); err != nil {
				dst.Close()
				continue
			}
			dst.Close()
			slog.Info("saved shared image with EXIF rotation", "filename", filename, "orientation", orientation)
		} else {
			// No rotation needed, just copy the file
			dst, err := os.Create(dstPath)
			if err != nil {
				continue
			}
			if _, err := io.Copy(dst, file); err != nil {
				dst.Close()
				continue
			}
			dst.Close()
			slog.Info("saved shared image", "filename", filename)
		}

		imagePaths = append(imagePaths, "images/"+filename)
		imageURLs = append(imageURLs, "/images/"+filename)
	}

	data := struct {
		Title        string
		Body         string
		Images       []string
		ImagePaths   []string
		SharedURL    string
		AssetVersion string
	}{
		Title:        title,
		Body:         body,
		Images:       imageURLs,
		ImagePaths:   imagePaths,
		SharedURL:    sharedURL,
		AssetVersion: s.AssetVersion,
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "share.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

// HandleDebugLog writes frontend debug events to /tmp/events/ for debugging
// Enable in browser console: window.DENOTE_DEBUG = true
// Disable: window.DENOTE_DEBUG = false
func (s *Server) HandleDebugLog(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, "Failed to read body", 400)
		return
	}

	// Write to /tmp/events/ with timestamp filename
	filename := fmt.Sprintf("/tmp/events/%s.json", time.Now().Format("20060102-150405.000"))
	if err := os.WriteFile(filename, body, 0644); err != nil {
		slog.Error("Failed to write debug log", "err", err)
		http.Error(w, "Failed to write log", 500)
		return
	}

	w.WriteHeader(200)
}

func (s *Server) HandleUploadImage(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	// Limit upload size to 10MB
	r.Body = http.MaxBytesReader(w, r.Body, 10<<20)

	// Parse multipart form first
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		http.Error(w, "Failed to parse form", 400)
		return
	}

	file, header, err := r.FormFile("image")
	if err != nil {
		http.Error(w, "Failed to read image", 400)
		return
	}
	defer file.Close()

	// Validate content type
	contentType := header.Header.Get("Content-Type")
	var ext string
	switch contentType {
	case "image/jpeg":
		ext = ".jpg"
	case "image/png":
		ext = ".png"
	case "image/gif":
		ext = ".gif"
	case "image/webp":
		ext = ".webp"
	default:
		http.Error(w, "Unsupported image type", 400)
		return
	}

	// Create temp photos directory (images stay here until post is finalized)
	tmpPhotosDir := filepath.Join(s.NotesDir, "tmp-photos")
	if err := os.MkdirAll(tmpPhotosDir, 0755); err != nil {
		http.Error(w, "Failed to create temp directory", 500)
		return
	}

	// Generate unique filename - always save as JPEG for consistency and smaller size
	randomBytes := make([]byte, 8)
	rand.Read(randomBytes)
	// Convert PNG/WebP to JPEG for smaller file size, keep original ext for GIF
	if ext != ".gif" {
		ext = ".jpg"
	}
	filename := fmt.Sprintf("%s-%s%s",
		time.Now().Format("20060102-150405"),
		hex.EncodeToString(randomBytes),
		ext)

	dstPath := filepath.Join(tmpPhotosDir, filename)

	// Fast path for JPEG: check if we can save raw bytes without decode/re-encode.
	// The client-side compressImage() already handles EXIF orientation via canvas,
	// resizes to <=2000px, and re-encodes as JPEG. So most uploads just need a copy.
	const maxDimension = 2000
	if contentType == "image/jpeg" {
		// Check EXIF orientation
		needsProcessing := false
		exifData, err := exif.Decode(file)
		if err == nil {
			if orientTag, err := exifData.Get(exif.Orientation); err == nil {
				if o, err := orientTag.Int(0); err == nil && o != 1 {
					needsProcessing = true
					slog.Info("JPEG needs EXIF rotation", "orientation", o)
				}
			}
		}

		if !needsProcessing {
			// Check dimensions without full decode using DecodeConfig
			file.(io.Seeker).Seek(0, io.SeekStart)
			cfg, err := jpeg.DecodeConfig(file)
			if err == nil && cfg.Width <= maxDimension && cfg.Height <= maxDimension {
				// Fast path: just copy the raw bytes
				file.(io.Seeker).Seek(0, io.SeekStart)
				dst, err := os.Create(dstPath)
				if err != nil {
					http.Error(w, "Failed to save image", 500)
					return
				}
				_, err = io.Copy(dst, file)
				dst.Close()
				if err != nil {
					http.Error(w, "Failed to save image", 500)
					return
				}
				slog.Info("uploaded image (fast path)", "filename", filename, "size", fmt.Sprintf("%dx%d", cfg.Width, cfg.Height))
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]string{"path": "tmp-photos/" + filename})
				slog.Info("upload image timing", "total_ms", time.Since(start).Milliseconds())
				return
			}
		}

		// Need full processing - seek back
		file.(io.Seeker).Seek(0, io.SeekStart)
	}

	// Slow path: full decode, optional EXIF rotation, optional resize, re-encode
	var orientation int = 1
	if contentType == "image/jpeg" {
		exifData, err := exif.Decode(file)
		if err == nil {
			if orientTag, err := exifData.Get(exif.Orientation); err == nil {
				if o, err := orientTag.Int(0); err == nil {
					orientation = o
				}
			}
		}
		file.(io.Seeker).Seek(0, io.SeekStart)
	}

	img, _, err := image.Decode(file)
	if err != nil {
		http.Error(w, "Failed to decode image", 400)
		return
	}

	if orientation != 1 {
		img = applyExifOrientation(img, orientation)
		slog.Info("applied EXIF orientation correction")
	}

	bounds := img.Bounds()
	origWidth := bounds.Dx()
	origHeight := bounds.Dy()

	if origWidth > maxDimension || origHeight > maxDimension {
		var newWidth, newHeight int
		if origWidth > origHeight {
			newWidth = maxDimension
			newHeight = origHeight * maxDimension / origWidth
		} else {
			newHeight = maxDimension
			newWidth = origWidth * maxDimension / origHeight
		}
		img = resizeImage(img, newWidth, newHeight)
		slog.Info("resized image", "from", fmt.Sprintf("%dx%d", origWidth, origHeight), "to", fmt.Sprintf("%dx%d", newWidth, newHeight))
	}

	dst, err := os.Create(dstPath)
	if err != nil {
		http.Error(w, "Failed to save image", 500)
		return
	}
	defer dst.Close()

	if ext == ".jpg" {
		err = jpeg.Encode(dst, img, &jpeg.Options{Quality: 85})
	} else if ext == ".png" {
		err = png.Encode(dst, img)
	} else {
		file.(io.Seeker).Seek(0, io.SeekStart)
		_, err = io.Copy(dst, file)
	}
	if err != nil {
		http.Error(w, "Failed to save image", 500)
		return
	}

	slog.Info("uploaded image (slow path)", "filename", filename)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"path": "tmp-photos/" + filename})
}

// resizeImage resizes an image to the specified dimensions using fast bilinear interpolation
func resizeImage(img image.Image, width, height int) image.Image {
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	// Use ApproxBiLinear for speed - still good quality for photos
	xdraw.ApproxBiLinear.Scale(dst, dst.Bounds(), img, img.Bounds(), xdraw.Over, nil)
	return dst
}

// applyExifOrientation applies EXIF orientation rotation/flip to an image.
// Orientation values:
// 1 = Normal (no transformation needed)
// 2 = Flip horizontal
// 3 = Rotate 180°
// 4 = Flip vertical
// 5 = Transpose (rotate 90° CW + flip horizontal)
// 6 = Rotate 90° CW
// 7 = Transverse (rotate 90° CCW + flip horizontal)
// 8 = Rotate 90° CCW
func applyExifOrientation(img image.Image, orientation int) image.Image {
	bounds := img.Bounds()
	width := bounds.Dx()
	height := bounds.Dy()

	switch orientation {
	case 1:
		// Normal - no transformation
		return img
	case 2:
		// Flip horizontal
		return flipHorizontal(img)
	case 3:
		// Rotate 180
		return rotate180(img)
	case 4:
		// Flip vertical
		return flipVertical(img)
	case 5:
		// Transpose: rotate 90 CW then flip horizontal
		return flipHorizontal(rotate90CW(img, width, height))
	case 6:
		// Rotate 90 CW
		return rotate90CW(img, width, height)
	case 7:
		// Transverse: rotate 90 CCW then flip horizontal
		return flipHorizontal(rotate90CCW(img, width, height))
	case 8:
		// Rotate 90 CCW
		return rotate90CCW(img, width, height)
	default:
		return img
	}
}

func rotate90CW(img image.Image, width, height int) image.Image {
	dst := image.NewRGBA(image.Rect(0, 0, height, width))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			dst.Set(height-1-y, x, img.At(x, y))
		}
	}
	return dst
}

func rotate90CCW(img image.Image, width, height int) image.Image {
	dst := image.NewRGBA(image.Rect(0, 0, height, width))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			dst.Set(y, width-1-x, img.At(x, y))
		}
	}
	return dst
}

func rotate180(img image.Image) image.Image {
	bounds := img.Bounds()
	width := bounds.Dx()
	height := bounds.Dy()
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			dst.Set(width-1-x, height-1-y, img.At(x, y))
		}
	}
	return dst
}

func flipHorizontal(img image.Image) image.Image {
	bounds := img.Bounds()
	width := bounds.Dx()
	height := bounds.Dy()
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			dst.Set(width-1-x, y, img.At(x, y))
		}
	}
	return dst
}

func flipVertical(img image.Image) image.Image {
	bounds := img.Bounds()
	width := bounds.Dx()
	height := bounds.Dy()
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			dst.Set(x, height-1-y, img.At(x, y))
		}
	}
	return dst
}

// Version represents a historical version of a note from syncthing .stversions
type Version struct {
	Timestamp string `json:"timestamp"`
	Date      string `json:"date"`
	Filename  string `json:"filename"`
}

// HandleListVersions returns list of available versions for a note
func (s *Server) HandleListVersions(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")

	// Find the note to get its filename
	note, err := s.loadNoteByID(id)
	if err != nil || note == nil {
		http.NotFound(w, r)
		return
	}

	// Look for versions in .stversions
	// Syncthing stores versions as: filename~YYYYMMDD-HHMMSS.ext
	stVersionsDir := filepath.Join(filepath.Dir(s.NotesDir), ".stversions", "notes")
	baseFilename := filepath.Base(note.Path)
	baseName := strings.TrimSuffix(baseFilename, ".org")

	var versions []Version

	entries, err := os.ReadDir(stVersionsDir)
	if err != nil {
		// No versions directory yet - return empty list
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(versions)
		return
	}

	for _, entry := range entries {
		name := entry.Name()
		// Match pattern: baseName~YYYYMMDD-HHMMSS.org
		if !strings.HasPrefix(name, baseName+"~") || !strings.HasSuffix(name, ".org") {
			continue
		}

		// Extract timestamp: between ~ and .org
		tsPart := strings.TrimPrefix(name, baseName+"~")
		tsPart = strings.TrimSuffix(tsPart, ".org")

		// Parse timestamp YYYYMMDD-HHMMSS
		if len(tsPart) == 15 {
			t, err := time.Parse("20060102-150405", tsPart)
			if err == nil {
				versions = append(versions, Version{
					Timestamp: tsPart,
					Date:      t.Format("Jan 2, 2006 3:04 PM"),
					Filename:  name,
				})
			}
		}
	}

	// Sort by timestamp descending (newest first)
	for i := 0; i < len(versions)-1; i++ {
		for j := i + 1; j < len(versions); j++ {
			if versions[j].Timestamp > versions[i].Timestamp {
				versions[i], versions[j] = versions[j], versions[i]
			}
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(versions)
}

// HandleGetVersion returns the content of a specific version
func (s *Server) HandleGetVersion(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	ts := r.PathValue("timestamp")

	// Find the note
	note, err := s.loadNoteByID(id)
	if err != nil || note == nil {
		http.NotFound(w, r)
		return
	}

	// Build version file path
	stVersionsDir := filepath.Join(filepath.Dir(s.NotesDir), ".stversions", "notes")
	baseFilename := filepath.Base(note.Path)
	baseName := strings.TrimSuffix(baseFilename, ".org")
	versionFile := filepath.Join(stVersionsDir, baseName+"~"+ts+".org")

	// Read and parse the version
	content, err := os.ReadFile(versionFile)
	if err != nil {
		http.NotFound(w, r)
		return
	}

	// Parse to extract body (skip frontmatter)
	lines := strings.Split(string(content), "\n")
	var bodyLines []string
	inFrontmatter := false
	for i, line := range lines {
		if i == 0 && strings.HasPrefix(line, "#+") {
			inFrontmatter = true
			continue
		}
		if inFrontmatter && strings.HasPrefix(line, "#+") {
			continue
		}
		if inFrontmatter && !strings.HasPrefix(line, "#+") {
			inFrontmatter = false
			// Skip leading empty line after frontmatter
			if strings.TrimSpace(line) == "" {
				continue
			}
		}
		bodyLines = append(bodyLines, line)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"content": strings.Join(bodyLines, "\n"),
	})
}

// HandleRestoreVersion restores a note to a specific version
func (s *Server) HandleRestoreVersion(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	ts := r.PathValue("timestamp")

	// Find the note
	note, err := s.loadNoteByID(id)
	if err != nil || note == nil {
		http.NotFound(w, r)
		return
	}

	// Build version file path
	stVersionsDir := filepath.Join(filepath.Dir(s.NotesDir), ".stversions", "notes")
	baseFilename := filepath.Base(note.Path)
	baseName := strings.TrimSuffix(baseFilename, ".org")
	versionFile := filepath.Join(stVersionsDir, baseName+"~"+ts+".org")

	// Read version content
	content, err := os.ReadFile(versionFile)
	if err != nil {
		http.NotFound(w, r)
		return
	}

	// Write to current note file
	if err := os.WriteFile(note.Path, content, 0644); err != nil {
		slog.Warn("restore version failed", "error", err)
		http.Error(w, "Failed to restore", 500)
		return
	}

	slog.Info("restored version", "id", id, "timestamp", ts)

	// Reload notes
	s.reloadNotes()

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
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
	ext := strings.ToLower(filepath.Ext(imagePath))
	switch ext {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".avif":
		return src
	default:
		return ""
	}
}

func heroImageSrcForNotes(notesDir, path string) string {
	src := heroImageSrc(path)
	if src == "" || strings.HasPrefix(src, "http://") || strings.HasPrefix(src, "https://") || strings.HasPrefix(src, "data:") {
		return src
	}

	relPath := strings.TrimPrefix(src, "/")
	if relPath == "" || strings.Contains(relPath, "..") {
		return ""
	}
	if _, err := os.Stat(filepath.Join(notesDir, relPath)); err != nil {
		return ""
	}
	return src
}

func hasTag(tags []string, target string) bool {
	for _, tag := range tags {
		if strings.EqualFold(tag, target) {
			return true
		}
	}
	return false
}

func (s *Server) renderTemplate(w http.ResponseWriter, name string, data any) error {
	basePath := filepath.Join(s.TemplatesDir, "app.html")
	tmplPath := filepath.Join(s.TemplatesDir, name)

	// Debug output
	fmt.Printf("Loading templates from: basePath=%s, tmplPath=%s\n", basePath, tmplPath)

	funcMap := template.FuncMap{
		"safeHTML": func(s string) template.HTML {
			return template.HTML(s)
		},
		"join": strings.Join,
		"toJSON": func(v interface{}) template.JS {
			b, _ := json.Marshal(v)
			return template.JS(b)
		},
		"json": func(v interface{}) template.JS {
			b, _ := json.Marshal(v)
			return template.JS(b)
		},
		"lower": strings.ToLower,
		"heroImageSrc": func(path string) string {
			return heroImageSrcForNotes(s.NotesDir, path)
		},
		"hasTag": hasTag,
	}

	tmpl, err := template.New("app.html").Funcs(funcMap).ParseFiles(basePath, tmplPath)
	if err != nil {
		return fmt.Errorf("parse template %q: %w", name, err)
	}
	if err := tmpl.Execute(w, data); err != nil {
		return fmt.Errorf("execute template %q: %w", name, err)
	}
	return nil
}

// serveResizedImage serves images resized to max 1200px width/height for faster loading
// imageCacheDir is where resized images are cached
var imageCacheDir = filepath.Join(os.TempDir(), "denote-image-cache")

func init() {
	os.MkdirAll(imageCacheDir, 0755)
}

// getCacheKey generates a cache key based on file path and mod time
func getCacheKey(filePath string, modTime time.Time) string {
	h := sha256.New()
	h.Write([]byte(filePath))
	h.Write([]byte(modTime.String()))
	return hex.EncodeToString(h.Sum(nil))[:16]
}

func serveResizedImage(w http.ResponseWriter, r *http.Request, baseDir, prefix string) {
	// URL path needs to be unescaped for file access
	urlPath := r.URL.Path
	relPath := strings.TrimPrefix(urlPath, prefix)

	// Unescape URL encoding (e.g., %20 -> space)
	unescapedPath, err := url.PathUnescape(relPath)
	if err != nil {
		http.Error(w, "Invalid path", 400)
		return
	}
	relPath = unescapedPath
	filePath := filepath.Join(baseDir, relPath)

	// Security: prevent directory traversal
	if strings.Contains(relPath, "..") {
		http.Error(w, "Invalid path", 400)
		return
	}

	// Check if file exists
	info, err := os.Stat(filePath)
	if err != nil {
		http.NotFound(w, r)
		return
	}

	// For non-image files, serve directly
	ext := strings.ToLower(filepath.Ext(filePath))
	isImage := ext == ".jpg" || ext == ".jpeg" || ext == ".png" || ext == ".gif" || ext == ".webp"

	if !isImage {
		http.ServeFile(w, r, filePath)
		return
	}

	// Determine max size. Body images and full modal images use the same cap.
	maxSize := 1200
	sizeKey := "thumb"
	if r.URL.Query().Get("full") == "1" {
		maxSize = 1200
		sizeKey = "full"
	}

	// Check cache first
	cacheKey := getCacheKey(filePath, info.ModTime()) + "-" + sizeKey
	cachePath := filepath.Join(imageCacheDir, cacheKey+ext)

	if cacheInfo, err := os.Stat(cachePath); err == nil {
		// Cache hit - serve cached file
		w.Header().Set("Cache-Control", "public, max-age=31536000")
		http.ServeFile(w, r, cachePath)
		slog.Debug("serving cached image", "path", relPath, "cache", cachePath, "size", cacheInfo.Size())
		return
	}

	// Open and decode image
	file, err := os.Open(filePath)
	if err != nil {
		http.Error(w, "Failed to open image", 500)
		return
	}
	defer file.Close()

	img, format, err := image.Decode(file)
	if err != nil {
		// If we can't decode, serve the original
		http.ServeFile(w, r, filePath)
		return
	}

	bounds := img.Bounds()
	origW := bounds.Dx()
	origH := bounds.Dy()

	// If image is already small enough, serve original
	if origW <= maxSize && origH <= maxSize {
		file.Seek(0, 0)
		w.Header().Set("Content-Type", "image/"+format)
		w.Header().Set("Cache-Control", "public, max-age=31536000")
		http.ServeContent(w, r, info.Name(), info.ModTime(), file)
		return
	}

	// Calculate new dimensions maintaining aspect ratio
	var newW, newH int
	if origW > origH {
		newW = maxSize
		newH = int(float64(origH) * float64(maxSize) / float64(origW))
	} else {
		newH = maxSize
		newW = int(float64(origW) * float64(maxSize) / float64(origH))
	}

	// Simple nearest-neighbor resize (fast, good enough for thumbnails)
	resized := image.NewRGBA(image.Rect(0, 0, newW, newH))
	for y := 0; y < newH; y++ {
		for x := 0; x < newW; x++ {
			srcX := x * origW / newW
			srcY := y * origH / newH
			resized.Set(x, y, img.At(srcX+bounds.Min.X, srcY+bounds.Min.Y))
		}
	}

	// Save to cache
	cacheFile, err := os.Create(cachePath)
	if err == nil {
		switch format {
		case "jpeg":
			jpeg.Encode(cacheFile, resized, &jpeg.Options{Quality: 85})
		default:
			png.Encode(cacheFile, resized)
		}
		cacheFile.Close()
		slog.Info("cached resized image", "path", relPath, "cache", cachePath, "origSize", info.Size(), "newW", newW, "newH", newH)
	}

	// Serve from cache if it was created successfully
	if _, err := os.Stat(cachePath); err == nil {
		w.Header().Set("Cache-Control", "public, max-age=31536000")
		http.ServeFile(w, r, cachePath)
		return
	}

	// Fallback: encode directly to response
	w.Header().Set("Cache-Control", "public, max-age=31536000")
	switch format {
	case "jpeg":
		w.Header().Set("Content-Type", "image/jpeg")
		jpeg.Encode(w, resized, &jpeg.Options{Quality: 85})
	default:
		w.Header().Set("Content-Type", "image/png")
		png.Encode(w, resized)
	}
}

// HandleMapsEmbed resolves a short maps URL and returns the embed URL
func (s *Server) HandleMapsEmbed(w http.ResponseWriter, r *http.Request) {
	mapsURL := r.URL.Query().Get("url")
	if mapsURL == "" {
		http.Error(w, "missing url parameter", http.StatusBadRequest)
		return
	}

	// Create a client that doesn't follow redirects automatically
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
			http.Error(w, "failed to resolve URL", http.StatusBadGateway)
			return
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
	// URL format: https://www.google.com/maps/place/PLACE_NAME/data=...
	var embedURL, fullAddress string
	if strings.Contains(finalURL, "/maps/place/") {
		// Extract place name between /place/ and next /
		start := strings.Index(finalURL, "/maps/place/") + len("/maps/place/")
		end := strings.Index(finalURL[start:], "/")
		if end == -1 {
			end = strings.Index(finalURL[start:], "?")
		}
		if end == -1 {
			end = len(finalURL) - start
		}
		rawPlaceName := finalURL[start : start+end]
		embedURL = "https://www.google.com/maps?q=" + rawPlaceName + "&output=embed"
		if decoded, decErr := url.PathUnescape(rawPlaceName); decErr == nil {
			rawPlaceName = decoded
		}
		fullAddress = rawPlaceName
	} else {
		embedURL = "https://www.google.com/maps?q=" + url.QueryEscape(finalURL) + "&output=embed"
	}

	type mapsResult struct {
		EmbedURL    string   `json:"embedUrl"`
		PlaceName   string   `json:"placeName"`
		Description string   `json:"description"`
		Tags        []string `json:"tags"`
	}

	result := mapsResult{
		EmbedURL:  embedURL,
		PlaceName: fullAddress,
	}

	if fullAddress != "" {
		if title, desc, tags, err := EnrichMapsPlace(fullAddress, fullAddress); err == nil {
			result.PlaceName = title
			result.Description = desc
			result.Tags = tags
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}

// generateBasicTags extracts basic tags from a URL and title as fallback
func generateBasicTags(targetURL, title string) []string {
	tags := make(map[string]bool)

	// Extract domain as a tag
	if u, err := url.Parse(targetURL); err == nil {
		domain := u.Hostname()
		domain = strings.TrimPrefix(domain, "www.")
		// Use first part of domain as tag
		parts := strings.Split(domain, ".")
		if len(parts) >= 2 {
			tag := strings.ToLower(parts[0])
			if tag != "" {
				tags[tag] = true
			}
		}
		// Add common site suffixes as tags
		if strings.Contains(domain, "github") {
			tags["code"] = true
		} else if strings.Contains(domain, "youtube") || strings.Contains(domain, "youtu.be") || strings.Contains(domain, "vimeo") {
			tags["video"] = true
		} else if strings.Contains(domain, "news") || strings.Contains(domain, "nytimes") || strings.Contains(domain, "reuters") || strings.Contains(domain, "bloomberg") || strings.Contains(domain, "bbc") || strings.Contains(domain, "cnn") {
			tags["news"] = true
		} else if strings.Contains(domain, "wikipedia") || strings.Contains(domain, "wiki") {
			tags["reference"] = true
		} else if strings.Contains(domain, "blog") || strings.Contains(domain, "medium") || strings.Contains(domain, "substack") {
			tags["blog"] = true
		} else if strings.Contains(domain, "docs") || strings.Contains(domain, "documentation") {
			tags["docs"] = true
		} else if strings.Contains(domain, "reddit") {
			tags["discussion"] = true
		}
	}

	// Extract keywords from title
	if title != "" {
		keywords := []string{"guide", "tutorial", "review", "how-to", "overview", "analysis", "introduction", "comparison", "best", "tips"}
		titleLower := strings.ToLower(title)
		for _, kw := range keywords {
			if strings.Contains(titleLower, kw) {
				tags[kw] = true
			}
		}
	}

	// Always include bookmark tag
	tags["bookmark"] = true

	var result []string
	for t := range tags {
		result = append(result, t)
	}
	sort.Strings(result)
	return result
}

// HandleKagiSummarize calls Kagi Universal Summarizer API
func (s *Server) HandleKagiSummarize(w http.ResponseWriter, r *http.Request) {
	if s.KagiAPIKey == "" {
		http.Error(w, "Kagi API key not configured", http.StatusServiceUnavailable)
		return
	}

	targetURL := r.URL.Query().Get("url")
	if targetURL == "" {
		http.Error(w, "missing url parameter", http.StatusBadRequest)
		return
	}

	// Call Kagi Summarizer API with takeaway format for key points
	apiURL := "https://kagi.com/api/v0/summarize?url=" + url.QueryEscape(targetURL) + "&summary_type=takeaway"
	req, err := http.NewRequest("GET", apiURL, nil)
	if err != nil {
		http.Error(w, "failed to create request", http.StatusInternalServerError)
		return
	}
	req.Header.Set("Authorization", "Bot "+s.KagiAPIKey)

	client := &http.Client{Timeout: 30 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		http.Error(w, "failed to call Kagi API: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		http.Error(w, "Kagi API error: "+string(body), resp.StatusCode)
		return
	}

	// Parse Kagi response
	var kagiResp struct {
		Meta struct {
			ID   string `json:"id"`
			Node string `json:"node"`
			Ms   int    `json:"ms"`
		} `json:"meta"`
		Data struct {
			Output string `json:"output"`
			Tokens int    `json:"tokens"`
			Title  string `json:"title"`
		} `json:"data"`
	}

	if err := json.NewDecoder(resp.Body).Decode(&kagiResp); err != nil {
		http.Error(w, "failed to parse Kagi response", http.StatusInternalServerError)
		return
	}

	// Generate tags from the title and summary content
	title := kagiResp.Data.Title
	summary := kagiResp.Data.Output
	var tags []string

	// Try OpenRouter for smart tag generation from summary+title
	tagText := title
	if summary != "" {
		tagText += "\n\n" + summary
	}
	suggestedTags, err := SuggestTagsOnly(tagText)
	if err == nil && len(suggestedTags) > 0 {
		tags = suggestedTags
	} else {
		// Fallback: generate basic tags from URL/title
		tags = generateBasicTags(targetURL, title)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"summary": summary,
		"title":   title,
		"tags":    tags,
	})
}

// HandleVoicePage renders the voice recording page
func (s *Server) HandleVoicePage(w http.ResponseWriter, r *http.Request) {
	notes, err := s.loadAllNotes()
	if err != nil {
		slog.Warn("load notes for voice page", "error", err)
		notes = []*org.Note{}
	}

	data := struct {
		PageTitle    string
		IsJournal    bool
		Tags         []string
		AssetVersion string
	}{
		PageTitle:    "Voice Note",
		IsJournal:    false,
		Tags:         org.GetAllTags(notes),
		AssetVersion: s.AssetVersion,
	}
	s.renderTemplate(w, "voice.html", data)
}

// HandleVoiceJournalPage renders the voice recording page for journal entries.
func (s *Server) HandleVoiceJournalPage(w http.ResponseWriter, r *http.Request) {
	data := struct {
		PageTitle    string
		IsJournal    bool
		Tags         []string
		AssetVersion string
	}{
		PageTitle:    "Voice Journal",
		IsJournal:    true,
		Tags:         []string{},
		AssetVersion: s.AssetVersion,
	}
	s.renderTemplate(w, "voice.html", data)
}

// HandleVoiceJournalAdd appends a processed voice note to today's journal.
func (s *Server) HandleVoiceJournalAdd(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Heading    string `json:"heading"`
		Body       string `json:"body"`
		Transcript string `json:"transcript"`
		Audio      string `json:"audio"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid JSON", 400)
		return
	}

	req.Heading = strings.TrimSpace(req.Heading)
	req.Body = strings.TrimSpace(strings.ReplaceAll(req.Body, "\r\n", "\n"))
	req.Body = s.finalizeTempAttachmentLinks(req.Body)
	req.Transcript = strings.TrimSpace(strings.ReplaceAll(req.Transcript, "\r\n", "\n"))
	req.Audio = strings.TrimSpace(req.Audio)

	if req.Heading == "" {
		http.Error(w, "Heading is required", 400)
		return
	}
	if req.Body == "" {
		http.Error(w, "Body is required", 400)
		return
	}
	audioPath := req.Audio
	audioPath = s.finalizeTempAttachmentPath(audioPath)
	if audioPath != "" && !strings.HasPrefix(audioPath, "audio/") {
		http.Error(w, "Invalid audio path", 400)
		return
	}

	lines := []string{fmt.Sprintf("** %s", req.Heading)}
	if audioPath != "" {
		lines = append(lines, fmt.Sprintf("[[file:%s]]", audioPath), "")
	}
	lines = append(lines, req.Body)
	if req.Transcript != "" {
		lines = append(lines, "", "*** Transcript", req.Transcript)
	}
	entryContent := strings.Join(lines, "\n")

	now := time.Now()
	journal := s.findJournalForDate(now)
	created := false
	var journalID string

	if journal == nil {
		journalID = now.Format("20060102T150405")
		title := journalTitleForDate(now)
		tags := []string{"journal"}
		frontmatter := org.GenerateFrontmatter(title, now, tags, journalID)
		filename := org.GenerateFilename(journalID, title, tags)
		filePath := filepath.Join(s.NotesDir, filename)
		content := frontmatter + "\n\n" + entryContent + "\n"

		if err := os.WriteFile(filePath, []byte(content), 0644); err != nil {
			slog.Warn("create voice journal failed", "error", err)
			http.Error(w, "Cannot create journal", 500)
			return
		}
		created = true
	} else {
		journalID = journal.Identifier
		existing, err := os.ReadFile(journal.Path)
		if err != nil {
			slog.Warn("read voice journal failed", "error", err)
			http.Error(w, "Cannot read journal", 500)
			return
		}
		updated := strings.TrimRight(string(existing), "\n") + "\n\n" + entryContent + "\n"
		if err := os.WriteFile(journal.Path, []byte(updated), 0644); err != nil {
			slog.Warn("update voice journal failed", "error", err)
			http.Error(w, "Cannot update journal", 500)
			return
		}
	}

	if err := s.reloadNotes(); err != nil {
		slog.Warn("failed to reload notes after voice journal", "error", err)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"id":      journalID,
		"created": created,
	})
}

// HandlePhotoJournalPage renders the photo-driven journal entry page
func (s *Server) HandlePhotoJournalPage(w http.ResponseWriter, r *http.Request) {
	data := struct {
		AssetVersion string
	}{
		AssetVersion: s.AssetVersion,
	}
	s.renderTemplate(w, "photojournal.html", data)
}

// HandleQuickTodoPage renders the quick todo entry page
func (s *Server) HandleQuickTodoPage(w http.ResponseWriter, r *http.Request) {
	data := struct {
		AssetVersion string
	}{
		AssetVersion: s.AssetVersion,
	}
	s.renderTemplate(w, "quick-todo.html", data)
}

// HandleQuickEventPage renders the quick event entry page
func (s *Server) HandleQuickEventPage(w http.ResponseWriter, r *http.Request) {
	data := struct {
		AssetVersion string
	}{
		AssetVersion: s.AssetVersion,
	}
	s.renderTemplate(w, "quick-event.html", data)
}

// HandleQuickEvent logs a timestamped event to today's journal
func (s *Server) HandleQuickEvent(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", 400)
		return
	}

	if req.Text == "" {
		http.Error(w, "No text provided", 400)
		return
	}

	now := time.Now()
	journal := s.findJournalForDate(now)

	// Build the event block
	eventBlock := formatEventBlock(req.Text, now)

	if journal != nil {
		// Append to existing journal
		if err := appendEventToJournal(journal.Path, eventBlock); err != nil {
			slog.Warn("append event failed", "error", err, "journal", journal.Identifier)
			http.Error(w, "Cannot update journal", 500)
			return
		}
		slog.Info("logged event", "journal", journal.Identifier, "text", req.Text)
	} else {
		// Create new journal for today and add event
		identifier := now.Format("20060102T150405")
		title := journalTitleForDate(now)
		tags := []string{"journal"}

		frontmatter := org.GenerateFrontmatter(title, now, tags, identifier)
		content := frontmatter + "\n\n" + eventBlock

		filename := org.GenerateFilename(identifier, title, tags)
		filePath := filepath.Join(s.NotesDir, filename)

		if err := os.WriteFile(filePath, []byte(content), 0644); err != nil {
			slog.Warn("create journal failed", "error", err)
			http.Error(w, "Cannot create journal", 500)
			return
		}
		slog.Info("created journal with event", "id", identifier, "text", req.Text)
	}

	s.reloadNotes()
	w.WriteHeader(http.StatusOK)
	w.Write([]byte("logged"))
}

// formatEventBlock formats a single event for insertion into a journal
func formatEventBlock(text string, t time.Time) string {
	dow := []string{"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"}[t.Weekday()]
	ts := fmt.Sprintf("<%d-%02d-%02d %s %02d:%02d>", t.Year(), t.Month(), t.Day(), dow, t.Hour(), t.Minute())
	return fmt.Sprintf("** %s\n   %s\n", text, ts)
}

// appendEventToJournal appends a block to the end of a journal file
func appendEventToJournal(path string, eventBlock string) error {
	content, err := os.ReadFile(path)
	if err != nil {
		return err
	}

	// Save version backup before modifying (like HandleSave does)
	stVersionsDir := filepath.Join(filepath.Dir(filepath.Dir(path)), ".stversions", "notes")
	if err := os.MkdirAll(stVersionsDir, 0755); err == nil {
		baseName := strings.TrimSuffix(filepath.Base(path), ".org")
		timestamp := time.Now().Format("20060102-150405")
		versionFile := filepath.Join(stVersionsDir, baseName+"~"+timestamp+".org")
		os.WriteFile(versionFile, content, 0644)
	}

	body := strings.TrimRight(string(content), "\n") + "\n" + eventBlock
	return os.WriteFile(path, []byte(body), 0644)
}

// HandleProcessTodo processes todo text with AI to add schedule/deadline
// HandleQuickMealPage renders the quick meal logging page
func (s *Server) HandleQuickMealPage(w http.ResponseWriter, r *http.Request) {
	data := struct {
		AssetVersion string
	}{
		AssetVersion: s.AssetVersion,
	}
	s.renderTemplate(w, "quick-meal.html", data)
}

// HandleQuickMeal logs a meal with optional photo, description, and calorie estimate
func (s *Server) HandleQuickMeal(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Text        string           `json:"text"`
		Description string           `json:"description"`
		ImagePath   string           `json:"imagePath"`
		Calories    *CalorieEstimate `json:"calorieData"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", 400)
		return
	}

	if req.Text == "" && req.ImagePath == "" {
		http.Error(w, "No text or image provided", 400)
		return
	}

	// Finalize temp image if present
	if req.ImagePath != "" {
		req.ImagePath = s.finalizeTempAttachmentPath(req.ImagePath)
	}

	now := time.Now()
	journal := s.findJournalForDate(now)

	mealBlock := formatMealBlock(req.Text, req.Description, req.ImagePath, req.Calories, now)

	if journal != nil {
		if err := appendEventToJournal(journal.Path, mealBlock); err != nil {
			slog.Warn("append meal failed", "error", err, "journal", journal.Identifier)
			http.Error(w, "Cannot update journal", 500)
			return
		}
		slog.Info("logged meal", "journal", journal.Identifier, "text", req.Text)
	} else {
		identifier := now.Format("20060102T150405")
		title := journalTitleForDate(now)
		tags := []string{"journal"}

		frontmatter := org.GenerateFrontmatter(title, now, tags, identifier)
		content := frontmatter + "\n\n" + mealBlock

		filename := org.GenerateFilename(identifier, title, tags)
		filePath := filepath.Join(s.NotesDir, filename)

		if err := os.WriteFile(filePath, []byte(content), 0644); err != nil {
			slog.Warn("create journal failed", "error", err)
			http.Error(w, "Cannot create journal", 500)
			return
		}
		slog.Info("created journal with meal", "id", identifier, "text", req.Text)
	}

	s.reloadNotes()
	w.WriteHeader(http.StatusOK)
	w.Write([]byte("logged"))
}

// formatMealBlock formats a meal event for insertion into a journal
func formatMealBlock(text string, description string, imagePath string, estimate *CalorieEstimate, t time.Time) string {
	dow := []string{"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"}[t.Weekday()]
	ts := fmt.Sprintf("<%d-%02d-%02d %s %02d:%02d>", t.Year(), t.Month(), t.Day(), dow, t.Hour(), t.Minute())

	heading := text
	if heading == "" && estimate != nil && len(estimate.Items) > 0 {
		names := make([]string, len(estimate.Items))
		for i, item := range estimate.Items {
			names[i] = item.FoodName
		}
		heading = strings.Join(names, ", ")
	}

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("** %s\n", heading))
	sb.WriteString(fmt.Sprintf("   %s\n", ts))

	if estimate != nil {
		if estimate.Total > 0 {
			sb.WriteString(fmt.Sprintf("   :PROPERTIES:\n   :CALORIES: %d\n   :END:\n", estimate.Total))
		}
		if len(estimate.Items) > 0 {
			sb.WriteString("   | Item | kcal |\n")
			sb.WriteString("   |------+------|\n")
			for _, item := range estimate.Items {
				sb.WriteString(fmt.Sprintf("   | %s | %d |\n", item.FoodName, item.Calories))
			}
			sb.WriteString("   |------+------|\n")
			sb.WriteString(fmt.Sprintf("   | *Total* | *%d* |\n", estimate.Total))
		}
	}

	if imagePath != "" {
		sb.WriteString(fmt.Sprintf("   [[file:%s]]\n", imagePath))
	}

	if description != "" {
		sb.WriteString(fmt.Sprintf("   %s\n", description))
	}

	return sb.String()
}

// HandleEstimateCalorie estimates calories from text description or image
func (s *Server) HandleEstimateCalorie(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Description string `json:"description"`
		ImagePath   string `json:"imagePath"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", 400)
		return
	}

	if req.Description == "" && req.ImagePath == "" {
		http.Error(w, "No description or image provided", 400)
		return
	}

	var result *CalorieEstimate
	var err error

	if req.ImagePath != "" {
		result, err = EstimateCaloriesFromImage(req.ImagePath, req.Description)
	} else {
		result, err = EstimateCaloriesFromDescription(req.Description)
	}

	if err != nil {
		slog.Error("calorie estimation failed", "error", err)
		http.Error(w, "Estimation failed: "+err.Error(), 500)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}

// HandleTrackCapture renders the track capture page for adding rows to the tracks table
func (s *Server) HandleTrackCapture(w http.ResponseWriter, r *http.Request) {
	data := struct {
		AssetVersion string
	}{
		AssetVersion: s.AssetVersion,
	}
	s.renderTemplate(w, "track-capture.html", data)
}

func (s *Server) HandleProcessTodo(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", 400)
		return
	}

	if req.Text == "" {
		http.Error(w, "No text provided", 400)
		return
	}

	// Use Gemini Flash to process the todo and add org-mode schedule/deadline
	orgContent, err := ProcessTodoText(req.Text)
	if err != nil {
		slog.Error("process todo failed", "error", err)
		http.Error(w, "Processing failed: "+err.Error(), 500)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"orgContent": orgContent,
	})
}

// HandlePhotoJournalAdd creates/appends a photo journal entry for a selected date.
func (s *Server) HandlePhotoJournalAdd(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	var req struct {
		Date       string   `json:"date"`
		Heading    string   `json:"heading"`
		Transcript string   `json:"transcript"`
		Photos     []string `json:"photos"`
		Audio      string   `json:"audio"`
		Time       string   `json:"time"`
		Chunks     []struct {
			Heading    string   `json:"heading"`
			Transcript string   `json:"transcript"`
			Photos     []string `json:"photos"`
			Audio      string   `json:"audio"`
			Time       string   `json:"time"`
		} `json:"chunks"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", 400)
		return
	}

	req.Date = strings.TrimSpace(req.Date)
	req.Heading = strings.TrimSpace(req.Heading)
	req.Transcript = strings.TrimSpace(strings.ReplaceAll(req.Transcript, "\r\n", "\n"))

	if req.Date == "" {
		http.Error(w, "Date is required", 400)
		return
	}
	entryDate, err := time.ParseInLocation("2006-01-02", req.Date, time.Local)
	if err != nil {
		http.Error(w, "Invalid date", 400)
		return
	}
	// Keep a stable daytime timestamp in frontmatter to avoid timezone edge behavior.
	entryDate = time.Date(entryDate.Year(), entryDate.Month(), entryDate.Day(), 12, 0, 0, 0, time.Local)

	now := time.Now()
	chunks := req.Chunks
	if len(chunks) == 0 {
		chunks = append(chunks, struct {
			Heading    string   `json:"heading"`
			Transcript string   `json:"transcript"`
			Photos     []string `json:"photos"`
			Audio      string   `json:"audio"`
			Time       string   `json:"time"`
		}{
			Heading:    req.Heading,
			Transcript: req.Transcript,
			Photos:     req.Photos,
			Audio:      req.Audio,
			Time:       req.Time,
		})
	}

	var chunkBlocks []string
	for _, chunk := range chunks {
		chunkHeading := strings.TrimSpace(chunk.Heading)
		chunkTranscript := strings.TrimSpace(strings.ReplaceAll(chunk.Transcript, "\r\n", "\n"))
		chunkTime := strings.TrimSpace(chunk.Time)

		if chunkTranscript == "" {
			continue
		}
		if chunkHeading == "" {
			chunkHeading = "Photo journal"
		}
		if chunkTime != "" {
			if _, err := time.Parse("15:04", chunkTime); err != nil {
				http.Error(w, "Invalid time format", 400)
				return
			}
		}

		chunkPhotoPaths := make([]string, 0, len(chunk.Photos))
		for _, p := range chunk.Photos {
			p = strings.TrimSpace(p)
			p = s.finalizeTempAttachmentPath(p)
			if strings.HasPrefix(p, "images/") {
				chunkPhotoPaths = append(chunkPhotoPaths, p)
			}
		}

		chunkAudioPath := strings.TrimSpace(chunk.Audio)
		chunkAudioPath = s.finalizeTempAttachmentPath(chunkAudioPath)
		if chunkAudioPath != "" && !strings.HasPrefix(chunkAudioPath, "audio/") {
			chunkAudioPath = ""
		}

		var headingLine string
		if chunkTime != "" {
			headingLine = fmt.Sprintf("** %s %s", chunkTime, chunkHeading)
		} else {
			headingLine = fmt.Sprintf("** %s", chunkHeading)
		}
		lines := []string{headingLine}
		for _, p := range chunkPhotoPaths {
			lines = append(lines, fmt.Sprintf("[[file:%s]]", p))
		}
		if chunkAudioPath != "" {
			lines = append(lines, fmt.Sprintf("[[file:%s]]", chunkAudioPath))
		}
		lines = append(lines, "")
		lines = append(lines, chunkTranscript)
		chunkBlocks = append(chunkBlocks, strings.Join(lines, "\n"))
	}
	if len(chunkBlocks) == 0 {
		http.Error(w, "Transcript is required", 400)
		return
	}
	entryContent := strings.Join(chunkBlocks, "\n\n")

	journalStart := time.Now()
	journal := s.findJournalForDate(entryDate)
	slog.Info("findJournalForDate timing", "ms", time.Since(journalStart).Milliseconds())
	created := false
	var journalID string

	if journal == nil {
		// New journal for this date
		journalID = entryDate.Format("20060102") + "T" + now.Format("150405")
		title := journalTitleForDate(entryDate)
		tags := []string{"journal"}
		frontmatter := org.GenerateFrontmatter(title, entryDate, tags, journalID)
		filename := org.GenerateFilename(journalID, title, tags)
		filePath := filepath.Join(s.NotesDir, filename)
		content := frontmatter + "\n\n" + entryContent + "\n"

		if err := os.WriteFile(filePath, []byte(content), 0644); err != nil {
			http.Error(w, "Cannot create journal", 500)
			return
		}
		created = true
		if err := s.reloadNotes(); err != nil {
			slog.Warn("failed to reload notes after journal create", "error", err)
		}
	} else {
		// Append to existing journal
		journalID = journal.Identifier
		existing, err := os.ReadFile(journal.Path)
		if err != nil {
			http.Error(w, "Cannot read journal", 500)
			return
		}
		updated := strings.TrimRight(string(existing), "\n") + "\n\n" + entryContent + "\n"
		if err := os.WriteFile(journal.Path, []byte(updated), 0644); err != nil {
			http.Error(w, "Cannot update journal", 500)
			return
		}
	}
	slog.Info("photojournal add timing", "total_ms", time.Since(start).Milliseconds())

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"id":      journalID,
		"created": created,
	})
}

// HandleUploadAudio handles audio file uploads
func (s *Server) HandleUploadAudio(w http.ResponseWriter, r *http.Request) {
	// Limit upload size to 100MB
	r.Body = http.MaxBytesReader(w, r.Body, 100<<20)

	file, header, err := r.FormFile("audio")
	if err != nil {
		http.Error(w, "Failed to read audio: "+err.Error(), 400)
		return
	}
	defer file.Close()

	// Determine extension from filename or content type
	ext := filepath.Ext(header.Filename)
	if ext == "" {
		contentType := header.Header.Get("Content-Type")
		switch {
		case strings.Contains(contentType, "webm"):
			ext = ".webm"
		case strings.Contains(contentType, "mp4"), strings.Contains(contentType, "m4a"):
			ext = ".m4a"
		case strings.Contains(contentType, "mp3"), strings.Contains(contentType, "mpeg"):
			ext = ".mp3"
		case strings.Contains(contentType, "wav"):
			ext = ".wav"
		default:
			ext = ".webm"
		}
	}

	// Create temp audio directory (audio stays here until post is finalized)
	tmpAudioDir := filepath.Join(s.NotesDir, "tmp-audio")
	if err := os.MkdirAll(tmpAudioDir, 0755); err != nil {
		http.Error(w, "Failed to create temp audio directory", 500)
		return
	}

	// Generate unique filename
	timestamp := time.Now().Format("20060102T150405")
	randBytes := make([]byte, 4)
	rand.Read(randBytes)
	filename := fmt.Sprintf("%s-%x%s", timestamp, randBytes, ext)
	filePath := filepath.Join(tmpAudioDir, filename)

	// Save file
	dst, err := os.Create(filePath)
	if err != nil {
		http.Error(w, "Failed to save audio", 500)
		return
	}
	defer dst.Close()

	if _, err := io.Copy(dst, file); err != nil {
		http.Error(w, "Failed to write audio", 500)
		return
	}

	slog.Info("uploaded audio", "path", filePath)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"path": "tmp-audio/" + filename,
	})
}

// HandleTranscribe transcribes audio using OpenRouter
func (s *Server) HandleTranscribe(w http.ResponseWriter, r *http.Request) {
	// Limit upload size to 100MB
	r.Body = http.MaxBytesReader(w, r.Body, 100<<20)

	file, header, err := r.FormFile("audio")
	if err != nil {
		http.Error(w, "Failed to read audio: "+err.Error(), 400)
		return
	}
	defer file.Close()

	// Read audio data
	audioData, err := io.ReadAll(file)
	if err != nil {
		http.Error(w, "Failed to read audio data: "+err.Error(), 400)
		return
	}

	// Determine format
	format := "webm"
	contentType := header.Header.Get("Content-Type")
	if strings.Contains(contentType, "mp3") || strings.Contains(contentType, "mpeg") {
		format = "mp3"
	} else if strings.Contains(contentType, "wav") {
		format = "wav"
	} else if strings.Contains(contentType, "mp4") || strings.Contains(contentType, "m4a") {
		format = "mp4"
	}

	slog.Info("transcribing audio", "size", len(audioData), "format", format)

	transcript, err := Transcribe(audioData, format)
	if err != nil {
		slog.Error("transcription failed", "error", err)
		http.Error(w, "Transcription failed: "+err.Error(), 500)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"transcript": transcript,
	})
}

// HandleSummarize summarizes text using OpenRouter
func (s *Server) HandleSummarize(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", 400)
		return
	}

	if req.Text == "" {
		http.Error(w, "No text provided", 400)
		return
	}

	slog.Info("summarizing text", "length", len(req.Text))

	summary, err := Summarize(req.Text)
	if err != nil {
		slog.Error("summarization failed", "error", err)
		http.Error(w, "Summarization failed: "+err.Error(), 500)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"summary": summary,
	})
}

// HandleSuggestTitleTags suggests title and tags for text
func (s *Server) HandleSuggestTitleTags(w http.ResponseWriter, r *http.Request) {
	slog.Info("suggest title/tags request received")
	var req struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		slog.Error("failed to decode suggest title/tags request", "error", err)
		http.Error(w, "Invalid request", 400)
		return
	}

	if req.Text == "" {
		slog.Warn("suggest title/tags request with empty text")
		http.Error(w, "No text provided", 400)
		return
	}

	slog.Info("suggesting title/tags", "length", len(req.Text))
	title, tags, err := SuggestTitleAndTags(req.Text)
	slog.Info("suggest title/tags completed", "title", title, "tags", tags, "error", err)
	if err != nil {
		slog.Error("suggest title/tags failed", "error", err)
		// Return empty rather than error - it's not critical
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"title": "",
			"tags":  []string{},
		})
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"title": title,
		"tags":  tags,
	})
}

// HandleSuggestTags suggests 1-3 tags for text (lightweight, no title)
func (s *Server) HandleSuggestTags(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", 400)
		return
	}

	if req.Text == "" {
		http.Error(w, "No text provided", 400)
		return
	}

	tags, err := SuggestTagsOnly(req.Text)
	if err != nil {
		// Return empty rather than error - it's not critical
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"tags": []string{},
		})
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"tags": tags,
	})
}

// HandleKagiFastGPT calls Kagi FastGPT API for web research
func (s *Server) HandleKagiFastGPT(w http.ResponseWriter, r *http.Request) {
	if s.KagiAPIKey == "" {
		http.Error(w, "Kagi API key not configured", http.StatusServiceUnavailable)
		return
	}

	var req struct {
		Query string `json:"query"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	if req.Query == "" {
		http.Error(w, "missing query", http.StatusBadRequest)
		return
	}

	// Call Kagi FastGPT API
	apiURL := "https://kagi.com/api/v0/fastgpt"
	reqBody, _ := json.Marshal(map[string]string{"query": req.Query})
	httpReq, err := http.NewRequest("POST", apiURL, bytes.NewReader(reqBody))
	if err != nil {
		http.Error(w, "failed to create request", http.StatusInternalServerError)
		return
	}
	httpReq.Header.Set("Authorization", "Bot "+s.KagiAPIKey)
	httpReq.Header.Set("Content-Type", "application/json")

	client := &http.Client{Timeout: 60 * time.Second}
	resp, err := client.Do(httpReq)
	if err != nil {
		http.Error(w, "failed to call Kagi API: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 {
		http.Error(w, "Kagi API error: "+string(body), resp.StatusCode)
		return
	}

	// Parse Kagi response
	var kagiResp struct {
		Data struct {
			Output     string `json:"output"`
			References []struct {
				Title   string `json:"title"`
				URL     string `json:"url"`
				Snippet string `json:"snippet"`
			} `json:"references"`
		} `json:"data"`
		Error []struct {
			Msg string `json:"msg"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &kagiResp); err != nil {
		http.Error(w, "failed to parse Kagi response", http.StatusInternalServerError)
		return
	}

	if len(kagiResp.Error) > 0 {
		http.Error(w, kagiResp.Error[0].Msg, http.StatusBadGateway)
		return
	}

	// Return formatted response
	result := map[string]interface{}{
		"output":     kagiResp.Data.Output,
		"references": kagiResp.Data.References,
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}

// HandleResearchPage serves the research agent page
func (s *Server) HandleResearchPage(w http.ResponseWriter, r *http.Request) {
	tmpl, err := template.ParseFiles(filepath.Join(s.TemplatesDir, "research.html"))
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	data := struct {
		AssetVersion string
	}{
		AssetVersion: s.AssetVersion,
	}
	tmpl.Execute(w, data)
}

// HandleResearchAPI handles the research agent API with streaming
func (s *Server) HandleResearchAPI(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Messages []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}

	// Set up SSE
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming not supported", 500)
		return
	}

	sendEvent := func(data interface{}) {
		jsonData, _ := json.Marshal(data)
		fmt.Fprintf(w, "data: %s\n\n", jsonData)
		flusher.Flush()
	}

	// Run the research agent
	agent := &ResearchAgent{
		server:    s,
		sendEvent: sendEvent,
	}

	if err := agent.Run(req.Messages); err != nil {
		sendEvent(map[string]string{"type": "error", "message": err.Error()})
	}

	fmt.Fprintf(w, "data: [DONE]\n\n")
	flusher.Flush()
}

// noCacheHandler wraps a handler to add no-cache headers for development
func noCacheHandler(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		h.ServeHTTP(w, r)
	})
}

// cacheIconsHandler serves PWA icons with cache-friendly headers
// Without caching, Firefox may refuse to install the PWA
func cacheIconsHandler(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "max-age=86400")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		h.ServeHTTP(w, r)
	})
}

func (s *Server) Serve(addr string, publishedDir string) error {
	// Main app mux
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", s.HandleList)
	mux.HandleFunc("GET /new", s.HandleNew)
	mux.HandleFunc("POST /new", s.HandleCreateNote)
	mux.HandleFunc("POST /quick-journal", s.HandleQuickJournal)
	mux.HandleFunc("GET /journal", s.HandleJournal)
	mux.HandleFunc("POST /quick-capture", s.HandleQuickCapture)
	mux.HandleFunc("GET /capture", s.HandleCapturePage)
	mux.HandleFunc("GET /quick-todo", s.HandleQuickTodoPage)
	mux.HandleFunc("GET /quick-event", s.HandleQuickEventPage)
	mux.HandleFunc("POST /quick-event", s.HandleQuickEvent)
	mux.HandleFunc("GET /quick-meal", s.HandleQuickMealPage)
	mux.HandleFunc("POST /quick-meal", s.HandleQuickMeal)
	mux.HandleFunc("GET /track-capture", s.HandleTrackCapture)
	mux.HandleFunc("POST /api/estimate-calorie", s.HandleEstimateCalorie)
	mux.HandleFunc("GET /photojournal", s.HandlePhotoJournalPage)
	mux.HandleFunc("POST /api/process-todo", s.HandleProcessTodo)
	mux.HandleFunc("POST /api/photo-journal-add", s.HandlePhotoJournalAdd)
	mux.HandleFunc("GET /todos", s.HandleTodos)
	mux.HandleFunc("GET /agenda", s.HandleAgenda)
	mux.HandleFunc("GET /publish", s.HandlePublishPage)
	mux.HandleFunc("GET /share", s.HandleShare)
	mux.HandleFunc("POST /share", s.HandleShare)
	mux.HandleFunc("GET /note/{id}", s.HandleView)
	mux.HandleFunc("GET /note/{id}/edit", s.HandleEdit)
	mux.HandleFunc("POST /note/{id}/save", s.HandleSave)
	mux.HandleFunc("POST /note/{id}/append", s.HandleAppendNote)
	mux.HandleFunc("GET /codemirror-demo", s.HandleCodeMirrorDemo)
	mux.HandleFunc("GET /api/note/{id}/versions", s.HandleListVersions)
	mux.HandleFunc("GET /api/note/{id}/version/{timestamp}", s.HandleGetVersion)
	mux.HandleFunc("POST /api/note/{id}/restore/{timestamp}", s.HandleRestoreVersion)
	mux.HandleFunc("POST /reload", s.HandleReload)
	mux.HandleFunc("POST /api/publish", s.HandlePublish)
	mux.HandleFunc("GET /api/search", s.HandleAPISearch)
	mux.HandleFunc("GET /api/notes", s.HandleAPINotes)
	mux.HandleFunc("GET /api/note/{id}", s.HandleAPIGetNote)
	mux.HandleFunc("GET /api/tags", s.HandleAPITags)
	mux.HandleFunc("GET /api/todos", s.HandleAPITodos)
	mux.HandleFunc("POST /api/note/{id}/toggle-todo", s.HandleToggleTodo)
	mux.HandleFunc("GET /api/maps-embed", s.HandleMapsEmbed)
	mux.HandleFunc("GET /api/kagi-summarize", s.HandleKagiSummarize)
	mux.HandleFunc("POST /api/upload-image", s.HandleUploadImage)
	mux.HandleFunc("POST /api/upload-audio", s.HandleUploadAudio)
	mux.HandleFunc("POST /api/transcribe", s.HandleTranscribe)
	mux.HandleFunc("POST /api/summarize", s.HandleSummarize)
	mux.HandleFunc("POST /api/suggest-title-tags", s.HandleSuggestTitleTags)
	mux.HandleFunc("POST /api/suggest-tags", s.HandleSuggestTags)
	mux.HandleFunc("GET /research", s.HandleResearchPage)

	mux.HandleFunc("POST /api/kagi-fastgpt", s.HandleKagiFastGPT)
	mux.HandleFunc("POST /api/research", s.HandleResearchAPI)
	mux.HandleFunc("GET /voice", s.HandleVoicePage)
	mux.HandleFunc("GET /voice-journal", s.HandleVoiceJournalPage)
	mux.HandleFunc("POST /api/voice-journal-add", s.HandleVoiceJournalAdd)
	mux.HandleFunc("POST /api/debug-log", s.HandleDebugLog)
	// Static assets - use no-cache for development (CSS/JS hot reload)
	mux.Handle("/static/", http.StripPrefix("/static/", noCacheHandler(http.FileServer(http.Dir(s.StaticDir)))))
	// Icons directory - cacheable for PWA (no-store breaks installability)
	mux.Handle("GET /static/icons/", http.StripPrefix("/static/icons/", cacheIconsHandler(http.FileServer(http.Dir(filepath.Join(s.StaticDir, "icons"))))))
	// Service worker must be served from root for proper scope
	mux.HandleFunc("GET /sw.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/javascript")
		w.Header().Set("Cache-Control", "no-cache, max-age=0")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		http.ServeFile(w, r, filepath.Join(s.StaticDir, "sw.js"))
	})
	// Manifest served as application/json for Firefox compatibility
	// Firefox Android does not consistently recognize application/manifest+json
	mux.HandleFunc("GET /manifest.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-cache, max-age=0")
		// Note: no X-Content-Type-Options: nosniff here!
		http.ServeFile(w, r, filepath.Join(s.StaticDir, "manifest.json"))
	})
	// Serve images with resizing
	imagesDir := filepath.Join(s.NotesDir, "images")
	mux.HandleFunc("/images/", func(w http.ResponseWriter, r *http.Request) {
		serveResizedImage(w, r, imagesDir, "/images/")
	})
	// Serve temp photos (uploaded but not yet posted)
	tmpPhotosDir := filepath.Join(s.NotesDir, "tmp-photos")
	mux.HandleFunc("/tmp-photos/", func(w http.ResponseWriter, r *http.Request) {
		serveResizedImage(w, r, tmpPhotosDir, "/tmp-photos/")
	})
	// Serve audio files
	audioDir := filepath.Join(s.NotesDir, "audio")
	mux.Handle("/audio/", http.StripPrefix("/audio/", http.FileServer(http.Dir(audioDir))))
	// Serve temp audio (uploaded but not yet posted)
	tmpAudioDir := filepath.Join(s.NotesDir, "tmp-audio")
	mux.Handle("/tmp-audio/", http.StripPrefix("/tmp-audio/", http.FileServer(http.Dir(tmpAudioDir))))
	// .attach is typically in the parent of notes dir (org/.attach not org/notes/.attach)
	attachDir := filepath.Join(filepath.Dir(s.NotesDir), ".attach")
	mux.HandleFunc("/.attach/", func(w http.ResponseWriter, r *http.Request) {
		serveResizedImage(w, r, attachDir, "/.attach/")
	})
	// Build map of hosts to site directories
	hostToSite := make(map[string]*SiteInfo)
	for i := range s.Sites {
		for _, h := range s.Sites[i].Hosts {
			hostToSite[h] = &s.Sites[i]
		}
	}

	// Router that checks Host header for published sites
	router := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		// Strip port if present
		if idx := strings.Index(host, ":"); idx != -1 {
			host = host[:idx]
		}

		// Check if this host should serve a published static site
		if site, ok := hostToSite[host]; ok {
			if site.Dir != "" {
				http.FileServer(http.Dir(site.Dir)).ServeHTTP(w, r)
			} else {
				http.Error(w, "Published site directory not configured", http.StatusServiceUnavailable)
			}
			return
		}

		// Default: serve main app
		mux.ServeHTTP(w, r)
	})

	// Log site names
	var siteNames []string
	for _, site := range s.Sites {
		siteNames = append(siteNames, site.Name)
	}
	slog.Info("starting server", "addr", addr, "sites", siteNames)
	return http.ListenAndServe(addr, router)
}

// HandleAppendNote appends content to an existing note
func (s *Server) HandleAppendNote(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")

	note, err := s.loadNoteByID(id)
	if err != nil || note == nil {
		http.NotFound(w, r)
		return
	}

	var req struct {
		Content string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid JSON", 400)
		return
	}

	if req.Content == "" {
		http.Error(w, "No content to append", 400)
		return
	}

	// Read existing file content
	existingContent, err := os.ReadFile(note.Path)
	if err != nil {
		http.Error(w, "Failed to read existing note", 500)
		return
	}

	// Separate frontmatter from body (split on first blank line after frontmatter)
	parts := strings.SplitN(string(existingContent), "\n\n", 2)
	var frontmatter, oldBody string
	if len(parts) >= 2 {
		frontmatter = parts[0]
		oldBody = parts[1]
	} else {
		frontmatter = parts[0]
		oldBody = ""
	}

	// Append new content - handle table rows specially
	newContent := strings.TrimSpace(req.Content)
	oldTrimmed := strings.TrimSpace(oldBody)

	var newBody string
	// If existing body ends with table row (|) and new content starts with table row (|)
	// use single newline to connect them, otherwise use double newline
	if strings.HasPrefix(newContent, "|") && strings.HasSuffix(oldTrimmed, "|") {
		newBody = oldTrimmed + "\n" + newContent + "\n"
	} else {
		newBody = oldTrimmed + "\n\n" + newContent + "\n"
	}

	// Rebuild file content
	content := strings.TrimSpace(frontmatter) + "\n\n" + newBody

	// Copy current file to .stversions before modifying (local versioning)
	stVersionsDir := filepath.Join(filepath.Dir(s.NotesDir), ".stversions", "notes")
	if err := os.MkdirAll(stVersionsDir, 0755); err == nil {
		baseName := strings.TrimSuffix(filepath.Base(note.Path), ".org")
		timestamp := time.Now().Format("20060102-150405")
		versionFile := filepath.Join(stVersionsDir, baseName+"~"+timestamp+".org")
		if oldContent, err := os.ReadFile(note.Path); err == nil {
			os.WriteFile(versionFile, oldContent, 0644)
		}
	}

	// Write to file
	if err := os.WriteFile(note.Path, []byte(content), 0644); err != nil {
		http.Error(w, "Cannot save file", 500)
		return
	}

	slog.Info("appended to note", "id", id, "title", note.Title)

	// Reload notes cache
	s.reloadNotes()

	w.WriteHeader(http.StatusOK)
	w.Write([]byte("appended"))
}
