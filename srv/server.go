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
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/minikomi/denote-web/srv/org"
	"github.com/rwcarlsen/goexif/exif"

	_ "image/gif"
	_ "golang.org/x/image/webp"
	xdraw "golang.org/x/image/draw"
)

type Server struct {
	NotesDir     string
	TemplatesDir string
	StaticDir    string
	KagiAPIKey   string
	notes        []*org.Note

	// Build note jobs (polling-based)
	buildJobs   map[string]*BuildJob
	buildJobsMu sync.RWMutex
}

// BuildJob represents an async build note operation
type BuildJob struct {
	ID            string              `json:"id"`
	Status        string              `json:"status"` // planning, searching, outlining, writing, done, error
	Message       string              `json:"message,omitempty"`
	Searches      []string            `json:"searches,omitempty"`
	SearchResults []SearchResult      `json:"searchResults,omitempty"`
	Outline       string              `json:"outline,omitempty"`
	Document      string              `json:"document,omitempty"`
	References    []map[string]string `json:"references,omitempty"`
	Error         string              `json:"error,omitempty"`
	mu            sync.Mutex
}

// SearchResult represents results from a single search query
type SearchResult struct {
	Query      string           `json:"query"`
	Output     string           `json:"output"`
	References []SearchRef      `json:"references,omitempty"`
}

// SearchRef is a reference from search results
type SearchRef struct {
	Title   string `json:"title"`
	URL     string `json:"url"`
	Snippet string `json:"snippet,omitempty"`
}

func New(notesDir string) (*Server, error) {
	_, thisFile, _, _ := runtime.Caller(0)
	baseDir := filepath.Dir(thisFile)
	srv := &Server{
		NotesDir:     notesDir,
		TemplatesDir: filepath.Join(baseDir, "templates"),
		StaticDir:    filepath.Join(baseDir, "static"),
		KagiAPIKey:   loadKagiAPIKey(),
		buildJobs:    make(map[string]*BuildJob),
	}
	if err := srv.reloadNotes(); err != nil {
		return nil, err
	}
	return srv, nil
}

// loadKagiAPIKey reads the Kagi API key from ~/.authinfo
func loadKagiAPIKey() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(home, ".authinfo"))
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		if strings.Contains(line, "kagi.com") && strings.Contains(line, "password") {
			parts := strings.Fields(line)
			for i, p := range parts {
				if p == "password" && i+1 < len(parts) {
					return parts[i+1]
				}
			}
		}
	}
	return ""
}

func (s *Server) reloadNotes() error {
	notes, err := org.LoadNotesDir(s.NotesDir)
	if err != nil {
		return err
	}
	s.notes = notes
	slog.Info("loaded notes", "count", len(notes))
	return nil
}

type listData struct {
	Notes      []*org.Note
	NotesJSON  template.JS
	Query      string
	Tag        string
	Tags       []string
	TagCounts  []org.TagCount
	Count      int
}

type noteData struct {
	Note        *org.Note
	Content     string      // rendered HTML content (can be modified for publish)
	Backlinks   []*org.Note
	DisplayTags []string    // tags to display (filtered for publish)
	Publish     bool        // true for published/static output
}

func (s *Server) HandleList(w http.ResponseWriter, r *http.Request) {
	// Always reload notes from disk
	if err := s.reloadNotes(); err != nil {
		http.Error(w, "Failed to load notes", http.StatusInternalServerError)
		return
	}

	query := r.URL.Query().Get("q")
	tag := r.URL.Query().Get("tag")

	notes := s.notes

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
	tagCountsJSON, _ := json.Marshal(org.GetTagCounts(s.notes))
	data := listData{
		Notes:      notes,
		NotesJSON:  template.JS(notesJSON),
		Query:      query,
		Tag:        tag,
		Tags:       org.GetAllTags(s.notes),
		TagCounts:  org.GetTagCounts(s.notes),
		Count:      len(notes),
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
	
	// Map filenames to notes
	var backlinks []*org.Note
	for _, file := range files {
		basename := filepath.Base(file)
		for _, note := range s.notes {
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

	// Find note path from cache
	var notePath string
	for _, n := range s.notes {
		if n.Identifier == id {
			notePath = n.Path
			break
		}
	}

	if notePath == "" {
		http.NotFound(w, r)
		return
	}

	// Re-parse file to get fresh content
	note, err := org.ParseFile(notePath)
	if err != nil {
		slog.Warn("parse file", "path", notePath, "error", err)
		http.Error(w, "Error reading note", 500)
		return
	}

	data := noteData{
		Note:        note,
		Content:     note.Content,
		Backlinks:   s.findBacklinks(id),
		DisplayTags: note.Tags, // show all tags in normal view
		Publish:     false,
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "view.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}



func (s *Server) HandleEdit(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")

	var note *org.Note
	for _, n := range s.notes {
		if n.Identifier == id {
			note = n
			break
		}
	}

	if note == nil {
		http.NotFound(w, r)
		return
	}

	data := struct {
		Note       *org.Note
		TagsStr    string
		OrgContent string
		AllTags    []string
	}{
		Note:       note,
		TagsStr:    strings.Join(note.Tags, ", "),
		OrgContent: note.BodyOnly,
		AllTags:    org.GetAllTags(s.notes),
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "edit.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

func (s *Server) HandleSave(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")

	var note *org.Note
	for _, n := range s.notes {
		if n.Identifier == id {
			note = n
			break
		}
	}

	if note == nil {
		http.NotFound(w, r)
		return
	}

	// Parse JSON body
	var req struct {
		Title string `json:"title"`
		Tags  string `json:"tags"`
		Date  string `json:"date"`
		Body  string `json:"body"`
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

	// Normalize body
	body := strings.ReplaceAll(req.Body, "\r\n", "\n")
	body = strings.TrimSpace(body)

	// Generate frontmatter + content (identifier stays the same, only date in frontmatter changes)
	frontmatter := org.GenerateFrontmatter(req.Title, noteDate, tags, note.Identifier)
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
	// Project root is two levels up from templates dir
	projectRoot := filepath.Dir(filepath.Dir(s.TemplatesDir))

	// Run the publish command to build the binary
	cmd := exec.Command("make", "publish")
	cmd.Dir = projectRoot
	output, err := cmd.CombinedOutput()
	if err != nil {
		slog.Error("publish failed", "error", err, "output", string(output))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(500)
		json.NewEncoder(w).Encode(map[string]string{
			"error":  err.Error(),
			"output": string(output),
		})
		return
	}

	// Run publish-notes binary
	publishCmd := exec.Command("./publish-notes", "-notes", s.NotesDir, "-out", "/home/exedev/published")
	publishCmd.Dir = projectRoot
	publishOutput, err := publishCmd.CombinedOutput()
	if err != nil {
		slog.Error("publish-notes failed", "error", err, "output", string(publishOutput))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(500)
		json.NewEncoder(w).Encode(map[string]string{
			"error":  err.Error(),
			"output": string(publishOutput),
		})
		return
	}

	slog.Info("publish completed", "output", string(publishOutput))

	// Rsync to poyo.co
	rsyncCmd := exec.Command("rsync", "-av", "--delete", "/home/exedev/published/", "minikomi@poyo.co:/home/minikomi/nginx/")
	rsyncOutput, err := rsyncCmd.CombinedOutput()
	if err != nil {
		slog.Error("rsync failed", "error", err, "output", string(rsyncOutput))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(500)
		json.NewEncoder(w).Encode(map[string]string{
			"error":  "rsync failed: " + err.Error(),
			"output": string(publishOutput) + "\n" + string(rsyncOutput),
		})
		return
	}

	slog.Info("rsync completed", "output", string(rsyncOutput))
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"status": "ok",
		"output": string(publishOutput) + "\n" + string(rsyncOutput),
	})
}

func (s *Server) HandleNew(w http.ResponseWriter, r *http.Request) {
	data := struct {
		Tags []string
	}{
		Tags: org.GetAllTags(s.notes),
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
	todayPrefix := now.Format("20060102") // YYYYMMDD

	// Check if a journal for today already exists
	var existingJournal *org.Note
	for _, n := range s.notes {
		// Check if identifier starts with today's date and has journal tag
		if strings.HasPrefix(n.Identifier, todayPrefix) {
			for _, t := range n.Tags {
				if t == "journal" {
					existingJournal = n
					break
				}
			}
		}
		if existingJournal != nil {
			break
		}
	}

	// Generate timestamp like "** 23:45 "
	timestamp := now.Format("** 15:04 ")

	if existingJournal != nil {
		// Append timestamp to existing journal
		existingContent, err := os.ReadFile(existingJournal.Path)
		if err != nil {
			slog.Warn("read journal failed", "error", err)
			http.Error(w, "Cannot read journal", 500)
			return
		}

		// Append timestamp
		newContent := string(existingContent)
		if !strings.HasSuffix(newContent, "\n") {
			newContent += "\n"
		}
		newContent += "\n" + timestamp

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

	// Generate frontmatter with initial timestamp
	frontmatter := org.GenerateFrontmatter(title, now, tags, identifier)
	content := frontmatter + "\n" + timestamp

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
	todayPrefix := now.Format("20060102") // YYYYMMDD

	// Check if a journal for today already exists
	var existingJournal *org.Note
	for _, n := range s.notes {
		if strings.HasPrefix(n.Identifier, todayPrefix) {
			for _, t := range n.Tags {
				if t == "journal" {
					existingJournal = n
					break
				}
			}
		}
		if existingJournal != nil {
			break
		}
	}

	// Generate timestamp like "** 23:45 "
	timestamp := now.Format("** 15:04 ")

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
		newContent += "\n" + timestamp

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
	content := frontmatter + "\n" + timestamp

	filename := org.GenerateFilename(identifier, title, tags)
	filePath := filepath.Join(s.NotesDir, filename)

	if err := os.WriteFile(filePath, []byte(content), 0644); err != nil {
		slog.Warn("create journal failed", "error", err)
		http.Error(w, "Cannot create journal", 500)
		return
	}

	slog.Info("created journal", "id", identifier, "title", title)
	s.reloadNotes()
	http.Redirect(w, r, "/note/"+identifier+"/edit?focus=end", http.StatusSeeOther)
}

// HandleCapturePage shows a simple capture form
func (s *Server) HandleCapturePage(w http.ResponseWriter, r *http.Request) {
	data := struct {
		Tags []string
	}{
		Tags: org.GetAllTags(s.notes),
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

	notes := s.notes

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
	tags := org.GetAllTags(s.notes)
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
	notes := make([]noteInfo, 0, len(s.notes))
	for _, n := range s.notes {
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
	var note *org.Note
	for _, n := range s.notes {
		if n.Identifier == id {
			note = n
			break
		}
	}
	if note == nil {
		http.Error(w, "Note not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"id":    note.Identifier,
		"title": note.Title,
		"tags":  note.Tags,
		"body":  note.BodyOnly,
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
	// Count published and prepublished notes
	var publishedCount, prepublishCount int
	for _, note := range s.notes {
		hasPublish := false
		hasPrepublish := false
		for _, tag := range note.Tags {
			if tag == "publish" {
				hasPublish = true
			}
			if tag == "prepublish" {
				hasPrepublish = true
			}
		}
		if hasPublish && !hasPrepublish {
			publishedCount++
		} else if hasPrepublish {
			prepublishCount++
		}
	}

	data := struct {
		PublishedCount  int
		PrepublishCount int
	}{
		PublishedCount:  publishedCount,
		PrepublishCount: prepublishCount,
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "publish.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

// HandleTodos displays the aggregated TODO list view
func (s *Server) HandleTodos(w http.ResponseWriter, r *http.Request) {
	// Always reload to get fresh data
	if err := s.reloadNotes(); err != nil {
		http.Error(w, "Failed to load notes", http.StatusInternalServerError)
		return
	}

	showCompleted := r.URL.Query().Get("completed") == "1"
	todos := org.GetAllTodos(s.notes, showCompleted)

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
	}{
		Groups:        groups,
		ShowCompleted: showCompleted,
	}

	// Count open vs done
	allTodos := org.GetAllTodos(s.notes, true)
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
	showCompleted := r.URL.Query().Get("completed") == "1"
	todos := org.GetAllTodos(s.notes, showCompleted)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(todos)
}

// AgendaItem represents a scheduled or deadline item for the agenda view
type AgendaItem struct {
	org.TodoItem
	IsDeadline bool   // true = deadline, false = scheduled
	DateStr    string // formatted date string
	TimeStr    string // time if present (e.g., "14:00")
}

// AgendaDay groups items by day
type AgendaDay struct {
	Date    time.Time
	DayName string // "Monday", "Tuesday", etc.
	DateStr string // "Jan 15, 2025"
	Items   []AgendaItem
	IsToday bool
	IsPast  bool
}

// HandleAgenda displays the agenda view with scheduled/deadline items
func (s *Server) HandleAgenda(w http.ResponseWriter, r *http.Request) {
	// Always reload to get fresh data
	if err := s.reloadNotes(); err != nil {
		http.Error(w, "Failed to load notes", http.StatusInternalServerError)
		return
	}

	rangeParam := r.URL.Query().Get("range")
	if rangeParam == "" {
		rangeParam = "week"
	}

	now := time.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	
	// Calculate date range
	var endDate time.Time
	switch rangeParam {
	case "week":
		endDate = today.AddDate(0, 0, 7)
	case "month":
		endDate = today.AddDate(0, 1, 0)
	default:
		endDate = today.AddDate(10, 0, 0) // "all" = 10 years
	}

	// Collect all items with dates
	var allItems []AgendaItem
	var overdue []AgendaItem
	
	for _, note := range s.notes {
		todos := org.ExtractTodos(note)
		for _, todo := range todos {
			// Skip completed items
			if todo.State == "DONE" || todo.State == "CANCELLED" || todo.IsChecked {
				continue
			}
			
			if todo.Deadline != nil {
				deadlineDate := time.Date(todo.Deadline.Year(), todo.Deadline.Month(), todo.Deadline.Day(), 0, 0, 0, 0, now.Location())
				item := AgendaItem{
					TodoItem:   todo,
					IsDeadline: true,
					DateStr:    todo.Deadline.Format("Jan 2"),
				}
				if todo.Deadline.Hour() != 0 || todo.Deadline.Minute() != 0 {
					item.TimeStr = todo.Deadline.Format("15:04")
				}
				
				if deadlineDate.Before(today) {
					overdue = append(overdue, item)
				} else if !deadlineDate.After(endDate) {
					allItems = append(allItems, item)
				}
			}
			
			if todo.Scheduled != nil {
				schedDate := time.Date(todo.Scheduled.Year(), todo.Scheduled.Month(), todo.Scheduled.Day(), 0, 0, 0, 0, now.Location())
				item := AgendaItem{
					TodoItem:   todo,
					IsDeadline: false,
					DateStr:    todo.Scheduled.Format("Jan 2"),
				}
				if todo.Scheduled.Hour() != 0 || todo.Scheduled.Minute() != 0 {
					item.TimeStr = todo.Scheduled.Format("15:04")
				}
				
				// Don't add scheduled items that are past (unlike deadlines which go to overdue)
				if !schedDate.Before(today) && !schedDate.After(endDate) {
					allItems = append(allItems, item)
				}
			}
		}
	}

	// Group items by day
	dayMap := make(map[string]*AgendaDay)
	var dayOrder []string
	
	for _, item := range allItems {
		var date time.Time
		if item.IsDeadline {
			date = *item.Deadline
		} else {
			date = *item.Scheduled
		}
		dateKey := date.Format("2006-01-02")
		
		if _, exists := dayMap[dateKey]; !exists {
			dayDate := time.Date(date.Year(), date.Month(), date.Day(), 0, 0, 0, 0, now.Location())
			dayMap[dateKey] = &AgendaDay{
				Date:    dayDate,
				DayName: dayDate.Format("Monday"),
				DateStr: dayDate.Format("Jan 2, 2006"),
				IsToday: dayDate.Equal(today),
				IsPast:  dayDate.Before(today),
				Items:   []AgendaItem{},
			}
			dayOrder = append(dayOrder, dateKey)
		}
		dayMap[dateKey].Items = append(dayMap[dateKey].Items, item)
	}

	// Sort days chronologically
	sort.Strings(dayOrder)
	
	var days []AgendaDay
	for _, key := range dayOrder {
		days = append(days, *dayMap[key])
	}

	data := struct {
		Days    []AgendaDay
		Overdue []AgendaItem
		Range   string
	}{
		Days:    days,
		Overdue: overdue,
		Range:   rangeParam,
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.renderTemplate(w, "agenda.html", data); err != nil {
		slog.Warn("render template", "error", err)
		http.Error(w, "Internal error", 500)
	}
}

// HandleToggleTodo toggles a TODO state or checkbox
func (s *Server) HandleToggleTodo(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	
	// Parse request
	var req struct {
		Line     int    `json:"line"`
		Checkbox bool   `json:"checkbox"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid JSON", 400)
		return
	}
	
	// Find the note
	var note *org.Note
	for _, n := range s.notes {
		if n.Identifier == id {
			note = n
			break
		}
	}
	if note == nil {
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
			Title      string
			Body       string
			Images     []string
			ImagePaths []string
			SharedURL  string
		}{
			Title:      title,
			Body:       body,
			Images:     nil,
			ImagePaths: nil,
			SharedURL:  detectedURL,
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
		Title      string
		Body       string
		Images     []string
		ImagePaths []string
		SharedURL  string
	}{
		Title:      title,
		Body:       body,
		Images:     imageURLs,
		ImagePaths: imagePaths,
		SharedURL:  sharedURL,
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
	// Limit upload size to 10MB
	r.Body = http.MaxBytesReader(w, r.Body, 10<<20)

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

	// Read EXIF orientation before decoding (only for JPEG)
	var orientation int = 1 // Default: normal orientation
	if contentType == "image/jpeg" {
		exifData, err := exif.Decode(file)
		if err == nil {
			if orientTag, err := exifData.Get(exif.Orientation); err == nil {
				if o, err := orientTag.Int(0); err == nil {
					orientation = o
					if orientation != 1 {
						slog.Info("detected EXIF orientation", "orientation", orientation)
					}
				}
			}
		}
		// Seek back to start for image decoding
		if seeker, ok := file.(io.Seeker); ok {
			seeker.Seek(0, io.SeekStart)
		}
	}

	// Decode the image
	img, _, err := image.Decode(file)
	if err != nil {
		http.Error(w, "Failed to decode image", 400)
		return
	}

	// Apply EXIF orientation correction
	if orientation != 1 {
		img = applyExifOrientation(img, orientation)
		slog.Info("applied EXIF orientation correction")
	}

	// Resize if larger than 2000px on longest side
	const maxDimension = 2000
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

	// Create images directory
	imagesDir := filepath.Join(s.NotesDir, "images")
	if err := os.MkdirAll(imagesDir, 0755); err != nil {
		http.Error(w, "Failed to create images directory", 500)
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

	// Save file
	dstPath := filepath.Join(imagesDir, filename)
	dst, err := os.Create(dstPath)
	if err != nil {
		http.Error(w, "Failed to save image", 500)
		return
	}
	defer dst.Close()

	// Encode based on extension
	if ext == ".jpg" {
		err = jpeg.Encode(dst, img, &jpeg.Options{Quality: 85})
	} else if ext == ".png" {
		err = png.Encode(dst, img)
	} else {
		// For GIF, we need to re-read and copy the original file
		// since we can't easily re-encode animated GIFs
		file.Seek(0, 0)
		_, err = io.Copy(dst, file)
	}
	if err != nil {
		http.Error(w, "Failed to save image", 500)
		return
	}

	slog.Info("uploaded image", "filename", filename)

	// Return the path for org-mode link
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"path": "images/" + filename,
	})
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
	var note *org.Note
	for _, n := range s.notes {
		if n.Identifier == id {
			note = n
			break
		}
	}
	if note == nil {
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
	var note *org.Note
	for _, n := range s.notes {
		if n.Identifier == id {
			note = n
			break
		}
	}
	if note == nil {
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
	var note *org.Note
	for _, n := range s.notes {
		if n.Identifier == id {
			note = n
			break
		}
	}
	if note == nil {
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

// serveResizedImage serves images resized to max 600px width/height for faster loading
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

	// Determine max size: 1200 for full (modal view), 600 for thumbnails
	maxSize := 600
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
	var embedURL string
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
		placeName := finalURL[start : start+end]
		// Use the maps embed URL format
		embedURL = "https://www.google.com/maps?q=" + placeName + "&output=embed"
	} else {
		// Fallback: try to use coordinates or generic embed
		embedURL = "https://www.google.com/maps?q=" + url.QueryEscape(finalURL) + "&output=embed"
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"embedUrl": embedURL})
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

	// Call Kagi Summarizer API with takeaway (bullet points) format
	apiURL := "https://kagi.com/api/v0/summarize?url=" + url.QueryEscape(targetURL) + "&summary_type=takeaway"
	req, err := http.NewRequest("GET", apiURL, nil)
	if err != nil {
		http.Error(w, "failed to create request", http.StatusInternalServerError)
		return
	}
	req.Header.Set("Authorization", "Bot "+s.KagiAPIKey)

	client := &http.Client{Timeout: 60 * time.Second}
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

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"summary": kagiResp.Data.Output,
		"title":   kagiResp.Data.Title,
	})
}

// HandleVoicePage renders the voice recording page
func (s *Server) HandleVoicePage(w http.ResponseWriter, r *http.Request) {
	data := struct {
		Tags []string
	}{
		Tags: org.GetAllTags(s.notes),
	}
	s.renderTemplate(w, "voice.html", data)
}

// HandleUploadAudio handles audio file uploads
func (s *Server) HandleUploadAudio(w http.ResponseWriter, r *http.Request) {
	// Limit upload size to 25MB
	r.Body = http.MaxBytesReader(w, r.Body, 25<<20)

	file, header, err := r.FormFile("audio")
	if err != nil {
		http.Error(w, "Failed to read audio", 400)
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

	// Create audio directory if needed
	audioDir := filepath.Join(s.NotesDir, "audio")
	if err := os.MkdirAll(audioDir, 0755); err != nil {
		http.Error(w, "Failed to create audio directory", 500)
		return
	}

	// Generate unique filename
	timestamp := time.Now().Format("20060102T150405")
	randBytes := make([]byte, 4)
	rand.Read(randBytes)
	filename := fmt.Sprintf("%s-%x%s", timestamp, randBytes, ext)
	filePath := filepath.Join(audioDir, filename)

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
		"path": "audio/" + filename,
	})
}

// HandleTranscribe transcribes audio using OpenRouter
func (s *Server) HandleTranscribe(w http.ResponseWriter, r *http.Request) {
	// Limit upload size to 25MB
	r.Body = http.MaxBytesReader(w, r.Body, 25<<20)

	file, header, err := r.FormFile("audio")
	if err != nil {
		http.Error(w, "Failed to read audio", 400)
		return
	}
	defer file.Close()

	// Read audio data
	audioData, err := io.ReadAll(file)
	if err != nil {
		http.Error(w, "Failed to read audio data", 400)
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

	title, tags, err := SuggestTitleAndTags(req.Text)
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

// Serve starts the HTTP server
// HandleBuildNotePage serves the build-note page for web research
func (s *Server) HandleBuildNotePage(w http.ResponseWriter, r *http.Request) {
	tmpl, err := template.ParseFiles(
		filepath.Join(s.TemplatesDir, "app.html"),
		filepath.Join(s.TemplatesDir, "build-note.html"),
	)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	tmpl.Execute(w, nil)
}

// HandleBuildNoteStart starts an async build note job
func (s *Server) HandleBuildNoteStart(w http.ResponseWriter, r *http.Request) {
	if s.KagiAPIKey == "" {
		http.Error(w, "Kagi API key not configured", http.StatusServiceUnavailable)
		return
	}

	var req struct {
		Message  string `json:"message"`
		Document string `json:"document"`
		NoteID   string `json:"noteId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if req.Message == "" {
		http.Error(w, "message required", http.StatusBadRequest)
		return
	}

	// Create job
	jobID := fmt.Sprintf("%d", time.Now().UnixNano())
	job := &BuildJob{
		ID:     jobID,
		Status: "planning",
	}

	s.buildJobsMu.Lock()
	s.buildJobs[jobID] = job
	s.buildJobsMu.Unlock()

	// Run job in background
	go s.runBuildJob(job, req.Message, req.Document)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"jobId": jobID})
}

// HandleBuildNoteStatus returns the current status of a build job
func (s *Server) HandleBuildNoteStatus(w http.ResponseWriter, r *http.Request) {
	jobID := r.URL.Query().Get("id")
	if jobID == "" {
		http.Error(w, "id required", http.StatusBadRequest)
		return
	}

	s.buildJobsMu.RLock()
	job, ok := s.buildJobs[jobID]
	s.buildJobsMu.RUnlock()

	if !ok {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}

	job.mu.Lock()
	result := map[string]interface{}{
		"id":            job.ID,
		"status":        job.Status,
		"message":       job.Message,
		"searches":      job.Searches,
		"searchResults": job.SearchResults,
		"outline":       job.Outline,
		"error":         job.Error,
	}
	job.mu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}

// HandleBuildNoteResult returns the final document when job is done
func (s *Server) HandleBuildNoteResult(w http.ResponseWriter, r *http.Request) {
	jobID := r.URL.Query().Get("id")
	if jobID == "" {
		http.Error(w, "id required", http.StatusBadRequest)
		return
	}

	s.buildJobsMu.RLock()
	job, ok := s.buildJobs[jobID]
	s.buildJobsMu.RUnlock()

	if !ok {
		http.Error(w, "job not found", http.StatusNotFound)
		return
	}

	job.mu.Lock()
	if job.Status != "done" && job.Status != "error" {
		job.mu.Unlock()
		http.Error(w, "job not complete", http.StatusAccepted)
		return
	}
	result := map[string]interface{}{
		"document":   job.Document,
		"references": job.References,
		"error":      job.Error,
	}
	job.mu.Unlock()

	// Clean up job after result is fetched
	s.buildJobsMu.Lock()
	delete(s.buildJobs, jobID)
	s.buildJobsMu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}

// runBuildJob executes the build note process in background
func (s *Server) runBuildJob(job *BuildJob, message, document string) {
	setStatus := func(status, msg string) {
		job.mu.Lock()
		job.Status = status
		job.Message = msg
		job.mu.Unlock()
	}

	setError := func(err string) {
		job.mu.Lock()
		job.Status = "error"
		job.Error = err
		job.mu.Unlock()
	}

	// Step 1: Plan searches
	setStatus("planning", "Planning research...")

	planPrompt := fmt.Sprintf(`Generate search queries to research: "%s"

Break this down into component questions that can be synthesized into a complete picture:
- Background/fundamentals (what does someone need to understand first?)
- Specific details the user wants
- Practical aspects (comparisons, recommendations, how-tos)
- Recent developments if relevant

Generate 2-3 focused search queries - not just the user's words rephrased.

Output NO_SEARCH_NEEDED if this can be answered from the current document, or the search queries one per line:`,
		message)

	if document != "" {
		planPrompt = fmt.Sprintf(`You are a search query generator. Output ONLY search queries, one per line. No explanations.

Existing document topic: %s

User wants to add/change: "%s"

Generate 2-3 web search queries to find this information. Output ONLY the queries:`,
			document[:min(500, len(document))], message)
	}

	searches, err := BuildNoteWithLLM(planPrompt)
	if err != nil {
		setError("Planning failed: " + err.Error())
		return
	}

	// Parse queries
	queries := []string{}
	for _, line := range strings.Split(searches, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(strings.ToLower(line), "no_search") {
			continue
		}
		for i := 1; i <= 9; i++ {
			line = strings.TrimPrefix(line, fmt.Sprintf("%d. ", i))
			line = strings.TrimPrefix(line, fmt.Sprintf("%d.", i))
		}
		line = strings.TrimPrefix(line, "- ")
		line = strings.TrimSpace(line)
		if line != "" && len(queries) < 3 {
			queries = append(queries, line)
		}
	}

	job.mu.Lock()
	job.Searches = queries
	job.mu.Unlock()

	slog.Info("Build Note job planning", "jobId", job.ID, "queries", len(queries))

	// Step 2: Execute searches
	setStatus("searching", fmt.Sprintf("Searching (%d queries)...", len(queries)))

	type searchResult struct {
		Query      string
		Output     string
		References []struct {
			Title   string `json:"title"`
			URL     string `json:"url"`
			Snippet string `json:"snippet"`
		}
	}
	var searchResultsList []searchResult
	var resultsMu sync.Mutex
	var allRefs []map[string]string

	if len(queries) > 0 {
		var wg sync.WaitGroup
		for _, query := range queries {
			wg.Add(1)
			go func(q string) {
				defer wg.Done()

				apiURL := "https://kagi.com/api/v0/fastgpt"
				reqBody, _ := json.Marshal(map[string]string{"query": q})
				httpReq, _ := http.NewRequest("POST", apiURL, bytes.NewReader(reqBody))
				httpReq.Header.Set("Authorization", "Bot "+s.KagiAPIKey)
				httpReq.Header.Set("Content-Type", "application/json")

				client := &http.Client{Timeout: 60 * time.Second}
				resp, err := client.Do(httpReq)
				if err != nil {
					slog.Error("Search failed", "query", q, "error", err)
					return
				}
				defer resp.Body.Close()

				var kagiResp struct {
					Data struct {
						Output     string `json:"output"`
						References []struct {
							Title   string `json:"title"`
							URL     string `json:"url"`
							Snippet string `json:"snippet"`
						} `json:"references"`
					} `json:"data"`
				}
				if err := json.NewDecoder(resp.Body).Decode(&kagiResp); err != nil {
					return
				}

				// Convert references to SearchRef slice
				var refs []SearchRef
				for _, ref := range kagiResp.Data.References {
					refs = append(refs, SearchRef{
						Title:   ref.Title,
						URL:     ref.URL,
						Snippet: ref.Snippet,
					})
				}

				resultsMu.Lock()
				searchResultsList = append(searchResultsList, searchResult{
					Query:      q,
					Output:     kagiResp.Data.Output,
					References: kagiResp.Data.References,
				})
				for _, ref := range kagiResp.Data.References {
					allRefs = append(allRefs, map[string]string{
						"title": ref.Title,
						"url":   ref.URL,
					})
				}
				// Update job with search results for live display
				job.mu.Lock()
				job.SearchResults = append(job.SearchResults, SearchResult{
					Query:      q,
					Output:     kagiResp.Data.Output,
					References: refs,
				})
				job.mu.Unlock()
				resultsMu.Unlock()
			}(query)
		}
		wg.Wait()
	}

	// Build context
	var contextBuilder strings.Builder
	if document != "" {
		contextBuilder.WriteString("=== CURRENT DOCUMENT ===\n")
		contextBuilder.WriteString(document)
		contextBuilder.WriteString("\n\n")
	}
	contextBuilder.WriteString("=== USER REQUEST ===\n")
	contextBuilder.WriteString(message)
	contextBuilder.WriteString("\n\n")

	if len(searchResultsList) > 0 {
		contextBuilder.WriteString("=== RESEARCH RESULTS ===\n")
		for _, sr := range searchResultsList {
			contextBuilder.WriteString(fmt.Sprintf("\n--- Search: %s ---\n%s\n", sr.Query, sr.Output))
		}
		contextBuilder.WriteString("\n")
	}
	context := contextBuilder.String()

	formatRules := `
CRITICAL FORMAT RULES - This is ORG-MODE, NOT Markdown:

LINKS - Use double brackets:
  CORRECT: [[https://example.com][Link Text]]
  WRONG: [Link Text](https://example.com)
  WRONG: [text][url]
  WRONG: <a href="url">text</a>

HEADERS - Use asterisks at start of line:
  * Top Level Header
  ** Second Level
  *** Third Level

LISTS:
  - bullet item (hyphen space)
  1. numbered item`

	// Step 3: Write document (single pass)
	setStatus("writing", "Writing document...")

	exampleNote := `* Best Coffee Shops in Seattle

Quick take: Seattle invented modern coffee culture. Here's what's worth knowing.

** Historic Roasters

Seattle's coffee scene started with [[https://www.starbucks.com/about][Starbucks]] at Pike Place Market in 1971. Today, [[https://www.stumptowncoffee.com][Stumptown]] and [[https://www.espressovivace.com][Espresso Vivace]] carry the torch for quality.

** Modern Third Wave

Capitol Hill is the neighborhood to explore:
- [[https://www.elmachinecoffee.com][Elm Coffee Roasters]] - minimalist, exceptional
- La Marzocco Cafe - try different roasters

*** What to Order

1. Cortado for espresso lovers
2. Pour-over for single origins`

	var writePrompt string
	if document != "" {
		// Refinement mode - preserve existing content
		writePrompt = context + `
REFINE the existing document based on the user's request.
` + formatRules + `

CRITICAL REFINEMENT RULES:
- PRESERVE the existing structure and content
- Only ADD or MODIFY what the user specifically requested
- Do NOT rewrite sections that weren't mentioned
- Do NOT change the title unless asked
- Keep the same tone and style as the original

Output the refined note (preserving unchanged sections):`
	} else {
		// New document mode
		writePrompt = context + `
Write a research note on this topic.
` + formatRules + `

Example of good structure and tone:
` + exampleNote + `

Rules:
- Start with * title, then a one-line summary
- Use ** for main sections, *** for subsections
- Use - for bullet lists, 1. 2. for numbered lists
- Include [[url][text]] links inline naturally
- Keep it casual like personal research notes
- Be concise but thorough

Output the complete note:`
	}

	finalDoc, err := BuildNoteWithLLM(writePrompt)
	if err != nil {
		setError("Writing failed: " + err.Error())
		return
	}

	job.mu.Lock()
	job.Status = "done"
	job.Document = finalDoc
	job.References = allRefs
	job.mu.Unlock()

	slog.Info("Build Note job complete", "jobId", job.ID, "length", len(finalDoc))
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

// HandleBuildNoteAgent handles research agent requests - LLM drives searches
func (s *Server) HandleBuildNoteAgent(w http.ResponseWriter, r *http.Request) {
	if s.KagiAPIKey == "" {
		http.Error(w, "Kagi API key not configured", http.StatusServiceUnavailable)
		return
	}

	var req struct {
		Message  string `json:"message"`  // user's message/instruction
		Document string `json:"document"` // current document content
		Sources  []struct {
			Title string `json:"title"`
			URL   string `json:"url"`
		} `json:"sources"` // accumulated sources
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	// Set up SSE streaming
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "Streaming not supported", http.StatusInternalServerError)
		return
	}

	// Mutex for SSE writes (needed for parallel searches)
	var sseMu sync.Mutex
	sendEvent := func(event, data string) {
		sseMu.Lock()
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data)
		flusher.Flush()
		sseMu.Unlock()
	}

	sendJSON := func(event string, v interface{}) {
		data, _ := json.Marshal(v)
		sendEvent(event, string(data))
	}

	// Step 1: Ask LLM what to search for
	sendJSON("status", map[string]string{"message": "Planning research..."})

	planPrompt := fmt.Sprintf(`Generate search queries to research: "%s"

Break this down into component questions that can be synthesized into a complete picture:
- Background/fundamentals (what is it, how does it work)
- Specific details the user is asking about
- Practical aspects (comparisons, recommendations, current state)
- Recent developments if relevant

Output 2-5 focused search queries, one per line.
Make each query specific and searchable - not just the user's words rephrased.

Queries:`,
		req.Message)

	// If there's already a document, check if we need search or just editing
	if req.Document != "" {
		planPrompt = fmt.Sprintf(`Document exists. User says: "%s"

Is this an edit (reformat/shorten/fix) or need new info?

For edits output: NO_SEARCH_NEEDED

For new info, break it down into component searches:
- What specific new information is needed?
- What context or background would help?
- Any comparisons or alternatives to explore?

Output NO_SEARCH_NEEDED or 2-5 search queries, one per line:`,
			req.Message)
	}

	searches, err := BuildNoteWithLLM(planPrompt)
	if err != nil {
		sendJSON("error", map[string]string{"message": "Planning failed: " + err.Error()})
		return
	}

	slog.Info("Build Note planning result", "searches", searches)

	// Send the planning result to UI
	sendJSON("plan", map[string]string{"content": searches})

	// Parse search queries
	queries := []string{}
	for _, line := range strings.Split(searches, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "NO_SEARCH") {
			continue
		}
		// Clean up numbered lists like "1. query" or "- query"
		for i := 1; i <= 9; i++ {
			line = strings.TrimPrefix(line, fmt.Sprintf("%d. ", i))
		}
		line = strings.TrimPrefix(line, "- ")
		if line != "" && len(line) > 3 {
			queries = append(queries, line)
		}
	}
	// Cap at 5 queries max
	if len(queries) > 5 {
		queries = queries[:5]
	}

	// Collect all search results (protected by mutex for parallel access)
	type searchResult struct {
		Query      string
		Output     string
		References []struct {
			Title   string `json:"title"`
			URL     string `json:"url"`
			Snippet string `json:"snippet"`
		}
	}
	var resultsMu sync.Mutex
	var searchResultsList []searchResult
	var allReferences []struct {
		Title   string `json:"title"`
		URL     string `json:"url"`
		Snippet string `json:"snippet"`
	}

	// Step 2: Do the searches in parallel
	if len(queries) > 0 {
		// Notify UI that searches are starting
		for _, q := range queries {
			sendJSON("search", map[string]string{"query": q})
		}

		var wg sync.WaitGroup
		errorsCh := make(chan error, len(queries))

		for _, query := range queries {
			wg.Add(1)
			go func(q string) {
				defer wg.Done()

				apiURL := "https://kagi.com/api/v0/fastgpt"
				reqBody, _ := json.Marshal(map[string]string{"query": q})
				httpReq, _ := http.NewRequest("POST", apiURL, bytes.NewReader(reqBody))
				httpReq.Header.Set("Authorization", "Bot "+s.KagiAPIKey)
				httpReq.Header.Set("Content-Type", "application/json")

				client := &http.Client{Timeout: 60 * time.Second}
				resp, err := client.Do(httpReq)
				if err != nil {
					errorsCh <- fmt.Errorf("search '%s': %w", q, err)
					return
				}
				defer resp.Body.Close()

				body, _ := io.ReadAll(resp.Body)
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
					errorsCh <- fmt.Errorf("search '%s' parse: %w", q, err)
					return
				}
				if len(kagiResp.Error) > 0 {
					errorsCh <- fmt.Errorf("search '%s': %s", q, kagiResp.Error[0].Msg)
					return
				}

				// Store result
				resultsMu.Lock()
				searchResultsList = append(searchResultsList, searchResult{
					Query:      q,
					Output:     kagiResp.Data.Output,
					References: kagiResp.Data.References,
				})
				for _, ref := range kagiResp.Data.References {
					allReferences = append(allReferences, ref)
				}
				resultsMu.Unlock()

				// Notify UI
				sendJSON("search_done", map[string]interface{}{
					"query":      q,
					"references": kagiResp.Data.References,
				})
			}(query)
		}

		// Wait for searches with heartbeat to keep connection alive
		done := make(chan struct{})
		go func() {
			wg.Wait()
			close(done)
		}()

		searchHeartbeat := time.NewTicker(3 * time.Second)
		defer searchHeartbeat.Stop()
	searchLoop:
		for {
			select {
			case <-done:
				break searchLoop
			case <-searchHeartbeat.C:
				sendJSON("status", map[string]string{"message": fmt.Sprintf("Searching... (%d/%d)", len(searchResultsList), len(queries))})
			}
		}

		close(errorsCh)

		// Check for errors
		for err := range errorsCh {
			if err != nil {
				sendJSON("error", map[string]string{"message": "Search failed: " + err.Error()})
				return
			}
		}
	}

	// Build search results text
	var searchResults strings.Builder
	for _, sr := range searchResultsList {
		searchResults.WriteString(fmt.Sprintf("\n=== Search: %s ===\n", sr.Query))
		searchResults.WriteString(sr.Output)
		searchResults.WriteString("\n")
	}

	formatRules := `
FORMAT - This is org-mode, not Markdown:
- Links: [[https://example.com][Link Text]] (NOT markdown style)
- Headers: * top level, ** second level, *** third level  
- Unordered lists: - item (hyphen + space)
- Ordered lists: 1. item (number + dot + space)
`

	// Build context string used by both phases
	var contextBuilder strings.Builder
	if req.Document != "" {
		contextBuilder.WriteString("=== CURRENT DOCUMENT ===\n")
		contextBuilder.WriteString(req.Document)
		contextBuilder.WriteString("\n\n")
	}
	if len(req.Sources) > 0 {
		contextBuilder.WriteString("=== EXISTING SOURCES ===\n")
		for i, src := range req.Sources {
			fmt.Fprintf(&contextBuilder, "[%d] %s: %s\n", i+1, src.Title, src.URL)
		}
		contextBuilder.WriteString("\n")
	}
	contextBuilder.WriteString("=== USER REQUEST ===\n")
	contextBuilder.WriteString(req.Message)
	contextBuilder.WriteString("\n\n")
	if searchResults.Len() > 0 {
		contextBuilder.WriteString("=== RESEARCH ===\n")
		contextBuilder.WriteString(searchResults.String())
		contextBuilder.WriteString("\n")
	}
	context := contextBuilder.String()

	// Step 3a: Generate outline
	sendJSON("status", map[string]string{"message": "Creating outline..."})

	outlinePrompt := context + `
Create an outline for a research note on this topic.

Output format - a * title, then ** sections with 1-line descriptions:
* [Title]

** [Section 1 name]
[One line: what this section will cover]

** [Section 2 name]  
[One line: what this section will cover]

(3-5 sections total)

Output the outline:
`

	outline, err := BuildNoteWithLLM(outlinePrompt)
	if err != nil {
		sendJSON("error", map[string]string{"message": "Outline failed: " + err.Error()})
		return
	}

	slog.Info("Build Note outline", "outline", outline)
	sendJSON("outline", map[string]string{"content": outline})

	// Step 3b: Fill in the document
	sendJSON("status", map[string]string{"message": "Writing document..."})

	exampleSection := `
=== EXAMPLE SECTION ===
** Historic Roasters

Seattle's coffee scene started with [[https://www.starbucks.com/about][Starbucks]] at Pike Place in 1971. The big names now:
- [[https://www.stumptowncoffee.com][Stumptown]] - Portland origin but strong Seattle presence
- [[https://victrola.com][Victrola]] - local favorite, great pour-overs

*** Key Players

Espresso Vivace basically invented latte art here. Worth a visit.
=== END EXAMPLE ===
`

	fillPrompt := context + "\n=== OUTLINE ===\n" + outline + "\n\n" + `
Now write the full document following this outline.
` + exampleSection + formatRules + `
Rules:
- Follow the outline structure
- 1-3 paragraphs per ** section
- Add *** subsections where it helps organize
- Use lists for comparisons, steps, quick facts
- Include source links inline naturally
- Casual tone - like personal research notes
- Keep a short intro line right after the * title

Output the complete note:
`

	slog.Info("Build Note starting document fill")

	// Run LLM call with heartbeat to keep connection alive
	type llmResult struct {
		document string
		err      error
	}
	resultCh := make(chan llmResult, 1)
	go func() {
		doc, err := BuildNoteWithLLM(fillPrompt)
		resultCh <- llmResult{doc, err}
	}()

	// Send heartbeat every 10s while waiting
	heartbeat := time.NewTicker(3 * time.Second)
	defer heartbeat.Stop()

	var document string
waitLoop:
	for {
		select {
		case result := <-resultCh:
			if result.err != nil {
				slog.Error("Build Note fill failed", "error", result.err)
				sendJSON("error", map[string]string{"message": "Synthesis failed: " + result.err.Error()})
				return
			}
			document = result.document
			break waitLoop
		case <-heartbeat.C:
			sendJSON("status", map[string]string{"message": "Writing document..."})
		}
	}
	slog.Info("Build Note document complete", "length", len(document))

	// Send final document
	sendJSON("document", map[string]interface{}{
		"content":    document,
		"references": allReferences,
	})

	sendJSON("done", map[string]string{})
}

// HandleBuildNoteDatastar handles research with Datastar SSE format
func (s *Server) HandleBuildNoteDatastar(w http.ResponseWriter, r *http.Request) {
	if s.KagiAPIKey == "" {
		http.Error(w, "Kagi API key not configured", http.StatusServiceUnavailable)
		return
	}

	// Parse form data (Datastar sends form-encoded)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "Invalid form data", http.StatusBadRequest)
		return
	}
	message := r.FormValue("message")
	document := r.FormValue("document")
	noteID := r.FormValue("noteId")

	if message == "" {
		http.Error(w, "Message required", http.StatusBadRequest)
		return
	}

	// Set up SSE
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "Streaming not supported", http.StatusInternalServerError)
		return
	}

	// Datastar 1.0 helpers
	sendFragment := func(html string) {
		fmt.Fprintf(w, "event: datastar-patch-elements\n")
		fmt.Fprintf(w, "data: fragments %s\n\n", html)
		flusher.Flush()
	}

	sendSignals := func(signals map[string]interface{}) {
		data, _ := json.Marshal(signals)
		fmt.Fprintf(w, "event: datastar-patch-signals\n")
		fmt.Fprintf(w, "data: signals %s\n\n", string(data))
		flusher.Flush()
	}

	addStatus := func(msg string) {
		html := fmt.Sprintf(`<div id="status" class="status"><span class="spinner"></span>%s</div>`, template.HTMLEscapeString(msg))
		sendFragment(html)
	}

	addSearchChip := func(query string, status string) {
		id := fmt.Sprintf("search-%d", time.Now().UnixNano())
		class := "search-chip"
		if status == "done" {
			class += " done"
		}
		html := fmt.Sprintf(`<div id="%s" class="%s">%s</div>`, id, class, template.HTMLEscapeString(query))
		fmt.Fprintf(w, "event: datastar-patch-elements\n")
		fmt.Fprintf(w, "data: merge append\n")
		fmt.Fprintf(w, "data: selector #searches\n")
		fmt.Fprintf(w, "data: fragments %s\n\n", html)
		flusher.Flush()
	}

	setError := func(msg string) {
		html := fmt.Sprintf(`<div id="status" class="status error">Error: %s</div>`, template.HTMLEscapeString(msg))
		sendFragment(html)
		sendSignals(map[string]interface{}{"loading": false})
	}

	// Step 1: Plan searches
	addStatus("Planning research...")

	planPrompt := fmt.Sprintf(`Generate search queries to research: "%s"

Break this down into component questions that can be synthesized later:
- Background/fundamentals (what does someone need to understand first?)
- Specific details the user wants
- Practical aspects (comparisons, recommendations, how-tos)
- Recent developments if relevant

Generate 2-3 focused search queries - not just the user's words rephrased.

Output NO_SEARCH_NEEDED if this can be answered from the current document, or the search queries one per line:`,
		message)

	if document != "" {
		planPrompt = fmt.Sprintf(`Given this document:
---
%s
---

The user wants: "%s"

If this can be answered from existing content, output NO_SEARCH_NEEDED.

For new info, break it down into component searches:
- What specific new information is needed?
- What context or background would help?
- Any comparisons or alternatives to explore?

Output NO_SEARCH_NEEDED or 2-5 search queries, one per line:`,
			document, message)
	}

	searches, err := BuildNoteWithLLM(planPrompt)
	if err != nil {
		setError("Planning failed: " + err.Error())
		return
	}

	// Parse queries
	queries := []string{}
	for _, line := range strings.Split(searches, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(strings.ToLower(line), "no_search") {
			continue
		}
		for i := 1; i <= 9; i++ {
			line = strings.TrimPrefix(line, fmt.Sprintf("%d. ", i))
			line = strings.TrimPrefix(line, fmt.Sprintf("%d.", i))
		}
		line = strings.TrimPrefix(line, "- ")
		line = strings.TrimSpace(line)
		if line != "" && len(queries) < 5 {
			queries = append(queries, line)
		}
	}

	slog.Info("Build Note DS planning result", "searches", strings.Join(queries, " | "))

	// Step 2: Execute searches in parallel
	type dsSearchResult struct {
		Query      string
		Output     string
		References []struct {
			Title   string `json:"title"`
			Snippet string `json:"snippet"`
			URL     string `json:"url"`
		}
	}
	var searchResultsList []dsSearchResult
	var resultsMu sync.Mutex

	if len(queries) > 0 {
		addStatus(fmt.Sprintf("Searching (%d queries)...", len(queries)))

		var wg sync.WaitGroup
		for _, query := range queries {
			wg.Add(1)
			go func(q string) {
				defer wg.Done()
				addSearchChip(q, "searching")

				apiURL := "https://kagi.com/api/v0/fastgpt"
				reqBody, _ := json.Marshal(map[string]interface{}{
					"query":        q,
					"web_search":   true,
					"cache":        true,
				})

				req, _ := http.NewRequest("POST", apiURL, bytes.NewReader(reqBody))
				req.Header.Set("Authorization", "Bot "+s.KagiAPIKey)
				req.Header.Set("Content-Type", "application/json")

				client := &http.Client{Timeout: 60 * time.Second}
				resp, err := client.Do(req)
				if err != nil {
					slog.Error("Kagi search failed", "query", q, "error", err)
					return
				}
				defer resp.Body.Close()

				var kagiResp struct {
					Data struct {
						Output     string `json:"output"`
						References []struct {
							Title   string `json:"title"`
							Snippet string `json:"snippet"`
							URL     string `json:"url"`
						} `json:"references"`
					} `json:"data"`
				}
				if err := json.NewDecoder(resp.Body).Decode(&kagiResp); err != nil {
					slog.Error("Kagi decode failed", "query", q, "error", err)
					return
				}

				resultsMu.Lock()
				searchResultsList = append(searchResultsList, dsSearchResult{
					Query:      q,
					Output:     kagiResp.Data.Output,
					References: kagiResp.Data.References,
				})
				resultsMu.Unlock()
			}(query)
		}
		wg.Wait()
	}

	// Build context
	var dsContextBuilder strings.Builder
	if document != "" {
		dsContextBuilder.WriteString("=== CURRENT DOCUMENT ===\n")
		dsContextBuilder.WriteString(document)
		dsContextBuilder.WriteString("\n\n")
	}
	dsContextBuilder.WriteString("=== USER REQUEST ===\n")
	dsContextBuilder.WriteString(message)
	dsContextBuilder.WriteString("\n\n")

	var allRefs []map[string]string
	if len(searchResultsList) > 0 {
		dsContextBuilder.WriteString("=== RESEARCH RESULTS ===\n")
		for _, sr := range searchResultsList {
			dsContextBuilder.WriteString(fmt.Sprintf("\n--- Search: %s ---\n%s\n", sr.Query, sr.Output))
			for _, ref := range sr.References {
				allRefs = append(allRefs, map[string]string{
					"title": ref.Title,
					"url":   ref.URL,
				})
			}
		}
		dsContextBuilder.WriteString("\n")
	}
	context := dsContextBuilder.String()

	// Format rules
	formatRules := `
FORMAT - This is org-mode, not Markdown:
- Links: [[https://example.com][Link Text]] (NOT markdown style)
- Headers: * top level, ** second level, *** third level  
- Unordered lists: - item (hyphen + space)
- Ordered lists: 1. item`

	// Step 3a: Generate outline
	addStatus("Creating outline...")

	outlinePrompt := context + `
Create an outline for a research note on this topic.
` + formatRules + `

Output an outline with:
- A * title (single line)
- 3-5 ** section headers
- One line under each header describing what it will cover

Keep it casual like personal research notes. Output only the outline:`

	outline, err := BuildNoteWithLLM(outlinePrompt)
	if err != nil {
		setError("Outline failed: " + err.Error())
		return
	}

	slog.Info("Build Note DS outline", "outline", outline[:min(200, len(outline))])

	// Show outline in UI
	outlineHTML := fmt.Sprintf(`<div id="outline" class="outline"><pre>%s</pre></div>`, template.HTMLEscapeString(outline))
	sendFragment(outlineHTML)

	// Step 3b: Fill in document with heartbeat
	addStatus("Writing document...")

	exampleSection := `** Section Title

Short intro line about this section.

Main content here - 2-3 paragraphs with [[https://example.com][inline links]] to sources.
Use lists where helpful:
- Key point one
- Key point two

*** Subsection if needed

More detail here.`

	fillPrompt := context + "\n=== OUTLINE ===\n" + outline + "\n\n" + `
Now write the full document following this outline.
` + formatRules + `

Example of a well-written section:
` + exampleSection + `

Rules:
- Write 1-3 paragraphs per ** section
- Add *** subsections where helpful
- Include [[url][text]] links inline
- Keep casual research-note tone
- Keep a short intro line right after the * title

Output the complete note:
`

	// Run LLM in goroutine with heartbeat
	type llmResult struct {
		text string
		err  error
	}
	resultCh := make(chan llmResult, 1)
	go func() {
		text, err := BuildNoteWithLLM(fillPrompt)
		resultCh <- llmResult{text, err}
	}()

	heartbeat := time.NewTicker(3 * time.Second)
	defer heartbeat.Stop()

	var finalDoc string
waitLoop:
	for {
		select {
		case result := <-resultCh:
			if result.err != nil {
				setError("Writing failed: " + result.err.Error())
				return
			}
			finalDoc = result.text
			break waitLoop
		case <-heartbeat.C:
			addStatus("Writing document...")
		}
	}

	slog.Info("Build Note DS complete", "length", len(finalDoc))

	// Send final document
	sendSignals(map[string]interface{}{
		"document": finalDoc,
		"noteId":   noteID,
		"loading":  false,
	})

	// Send references
	if len(allRefs) > 0 {
		var refsHTML strings.Builder
		refsHTML.WriteString(`<div id="references" class="references"><h3>Sources</h3><ul>`)
		for _, ref := range allRefs {
			refsHTML.WriteString(fmt.Sprintf(`<li><a href="%s" target="_blank">%s</a></li>`,
				template.HTMLEscapeString(ref["url"]),
				template.HTMLEscapeString(ref["title"])))
		}
		refsHTML.WriteString(`</ul></div>`)
		sendFragment(refsHTML.String())
	}

	// Clear status
	sendFragment(`<div id="status" class="status done">Done!</div>`)
}

// HandleResearchPage serves the research agent page
func (s *Server) HandleResearchPage(w http.ResponseWriter, r *http.Request) {
	tmpl, err := template.ParseFiles(filepath.Join(s.TemplatesDir, "research.html"))
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	tmpl.Execute(w, nil)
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
	mux.HandleFunc("GET /todos", s.HandleTodos)
	mux.HandleFunc("GET /agenda", s.HandleAgenda)
	mux.HandleFunc("GET /publish", s.HandlePublishPage)
	mux.HandleFunc("GET /share", s.HandleShare)
	mux.HandleFunc("POST /share", s.HandleShare)
	mux.HandleFunc("GET /note/{id}", s.HandleView)
	mux.HandleFunc("GET /note/{id}/edit", s.HandleEdit)
	mux.HandleFunc("POST /note/{id}/save", s.HandleSave)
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
	mux.HandleFunc("GET /research", s.HandleResearchPage)
	mux.HandleFunc("GET /build-note", s.HandleBuildNotePage)
	mux.HandleFunc("POST /api/build-note/agent", s.HandleBuildNoteAgent)
	mux.HandleFunc("POST /api/build-note/start", s.HandleBuildNoteStart)
	mux.HandleFunc("GET /api/build-note/status", s.HandleBuildNoteStatus)
	mux.HandleFunc("GET /api/build-note/result", s.HandleBuildNoteResult)
	mux.HandleFunc("POST /api/build-note/datastar", s.HandleBuildNoteDatastar)
	mux.HandleFunc("POST /api/kagi-fastgpt", s.HandleKagiFastGPT)
	mux.HandleFunc("POST /api/research", s.HandleResearchAPI)
	mux.HandleFunc("GET /voice", s.HandleVoicePage)
	mux.HandleFunc("POST /api/debug-log", s.HandleDebugLog)
	mux.Handle("/static/", http.StripPrefix("/static/", noCacheHandler(http.FileServer(http.Dir(s.StaticDir)))))
	// Service worker must be served from root for proper scope
	mux.HandleFunc("GET /sw.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/javascript")
		http.ServeFile(w, r, filepath.Join(s.StaticDir, "sw.js"))
	})
	// Manifest with proper MIME type
	mux.HandleFunc("GET /manifest.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/manifest+json")
		http.ServeFile(w, r, filepath.Join(s.StaticDir, "manifest.json"))
	})
	// Serve images with resizing
	imagesDir := filepath.Join(s.NotesDir, "images")
	mux.HandleFunc("/images/", func(w http.ResponseWriter, r *http.Request) {
		serveResizedImage(w, r, imagesDir, "/images/")
	})
	// Serve audio files
	audioDir := filepath.Join(s.NotesDir, "audio")
	mux.Handle("/audio/", http.StripPrefix("/audio/", http.FileServer(http.Dir(audioDir))))
	// .attach is typically in the parent of notes dir (org/.attach not org/notes/.attach)
	attachDir := filepath.Join(filepath.Dir(s.NotesDir), ".attach")
	mux.HandleFunc("/.attach/", func(w http.ResponseWriter, r *http.Request) {
		serveResizedImage(w, r, attachDir, "/.attach/")
	})
	// Published site file server for poyo.co
	publishedFS := http.FileServer(http.Dir(publishedDir))

	// Router that checks Host header
	router := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		// Strip port if present
		if idx := strings.Index(host, ":"); idx != -1 {
			host = host[:idx]
		}

		if host == "poyo.co" || host == "www.poyo.co" {
			// Serve published static site
			publishedFS.ServeHTTP(w, r)
			return
		}

		// Default: serve main app
		mux.ServeHTTP(w, r)
	})

	slog.Info("starting server", "addr", addr, "publishedDir", publishedDir)
	return http.ListenAndServe(addr, router)
}
