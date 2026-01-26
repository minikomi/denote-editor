package srv

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html/template"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"srv.exe.dev/srv/org"
)

type Server struct {
	NotesDir     string
	TemplatesDir string
	StaticDir    string
	notes        []*org.Note
}

func New(notesDir string) (*Server, error) {
	_, thisFile, _, _ := runtime.Caller(0)
	baseDir := filepath.Dir(thisFile)
	srv := &Server{
		NotesDir:     notesDir,
		TemplatesDir: filepath.Join(baseDir, "templates"),
		StaticDir:    filepath.Join(baseDir, "static"),
	}
	if err := srv.reloadNotes(); err != nil {
		return nil, err
	}
	return srv, nil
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
	Note *org.Note
}

func (s *Server) HandleList(w http.ResponseWriter, r *http.Request) {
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
		notes = org.SearchNotes(notes, query)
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

func (s *Server) HandleView(w http.ResponseWriter, r *http.Request) {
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

	data := noteData{Note: note}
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
		Note    *org.Note
		TagsStr string
	}{
		Note:    note,
		TagsStr: strings.Join(note.Tags, ", "),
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

	// Parse tags
	var tags []string
	for _, t := range strings.Split(req.Tags, ",") {
		t = strings.TrimSpace(t)
		if t != "" {
			tags = append(tags, t)
		}
	}

	// Parse date (use original if not provided or invalid)
	noteDate := note.Date
	if req.Date != "" {
		if parsed, err := time.Parse("2006-01-02 Mon 15:04", req.Date); err == nil {
			noteDate = parsed
		}
	}

	// Normalize body
	body := strings.ReplaceAll(req.Body, "\r\n", "\n")
	body = strings.TrimSpace(body)

	// Generate frontmatter + content
	frontmatter := org.GenerateFrontmatter(req.Title, noteDate, tags, note.Identifier)
	var content string
	if body != "" {
		content = frontmatter + "\n" + body + "\n"
	} else {
		content = frontmatter
	}

	// Write to file
	if err := os.WriteFile(note.Path, []byte(content), 0644); err != nil {
		http.Error(w, "Cannot save file", 500)
		return
	}

	// Rename file if title/tags changed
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

	// Parse tags
	var tags []string
	for _, t := range strings.Split(req.Tags, ",") {
		t = strings.TrimSpace(t)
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

func (s *Server) HandleQuickCapture(w http.ResponseWriter, r *http.Request) {
	// Parse JSON body
	var req struct {
		Title string `json:"title"`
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
	tags := []string{"refile"}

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
		notes = org.SearchNotes(notes, query)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(notes)
}

func (s *Server) HandleAPITags(w http.ResponseWriter, r *http.Request) {
	tags := org.GetAllTags(s.notes)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(tags)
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

	// Create images directory
	imagesDir := filepath.Join(s.NotesDir, "images")
	if err := os.MkdirAll(imagesDir, 0755); err != nil {
		http.Error(w, "Failed to create images directory", 500)
		return
	}

	// Generate unique filename
	randomBytes := make([]byte, 8)
	rand.Read(randomBytes)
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

	if _, err := io.Copy(dst, file); err != nil {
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

// Serve starts the HTTP server
func (s *Server) Serve(addr string) error {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", s.HandleList)
	mux.HandleFunc("GET /new", s.HandleNew)
	mux.HandleFunc("POST /new", s.HandleCreateNote)
	mux.HandleFunc("POST /quick-journal", s.HandleQuickJournal)
	mux.HandleFunc("POST /quick-capture", s.HandleQuickCapture)
	mux.HandleFunc("GET /note/{id}", s.HandleView)
	mux.HandleFunc("GET /note/{id}/edit", s.HandleEdit)
	mux.HandleFunc("POST /note/{id}/save", s.HandleSave)
	mux.HandleFunc("POST /reload", s.HandleReload)
	mux.HandleFunc("GET /api/search", s.HandleAPISearch)
	mux.HandleFunc("GET /api/tags", s.HandleAPITags)
	mux.HandleFunc("POST /api/upload-image", s.HandleUploadImage)
	mux.Handle("/static/", http.StripPrefix("/static/", http.FileServer(http.Dir(s.StaticDir))))
	mux.Handle("/images/", http.StripPrefix("/images/", http.FileServer(http.Dir(filepath.Join(s.NotesDir, "images")))))
	// .attach is typically in the parent of notes dir (org/.attach not org/notes/.attach)
	attachDir := filepath.Join(filepath.Dir(s.NotesDir), ".attach")
	mux.Handle("/.attach/", http.StripPrefix("/.attach/", http.FileServer(http.Dir(attachDir))))
	slog.Info("starting server", "addr", addr)
	return http.ListenAndServe(addr, mux)
}
