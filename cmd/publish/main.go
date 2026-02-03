package main

import (
	"flag"
	"fmt"
	"html/template"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/minikomi/denote-web/srv/org"
)

var (
	notesDir  = flag.String("notes", os.ExpandEnv("$HOME/org/notes"), "Notes directory")
	outputDir = flag.String("out", "./published", "Output directory")
)

func main() {
	flag.Parse()

	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	// Load all notes
	notes, err := org.LoadNotesDir(*notesDir)
	if err != nil {
		return fmt.Errorf("load notes: %w", err)
	}

	// Filter publishable notes
	published := filterPublished(notes)  // publish tag - shown in index
	prepublish := filterPrepublish(notes) // prepublish tag - not in index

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
	if err := copyStaticAssets(*outputDir); err != nil {
		return fmt.Errorf("copy static assets: %w", err)
	}

	// Generate index
	if err := generateIndex(published, *outputDir); err != nil {
		return fmt.Errorf("generate index: %w", err)
	}

	// Generate note pages (both published and prepublish)
	allPublishable := append(published, prepublish...)
	for _, note := range allPublishable {
		if err := generateNotePage(note, allPublishable, publishableIDs, *outputDir); err != nil {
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

func filterPublished(notes []*org.Note) []*org.Note {
	var result []*org.Note
	for _, n := range notes {
		for _, tag := range n.Tags {
			if tag == "publish" {
				result = append(result, n)
				break
			}
		}
	}
	return result
}

func filterPrepublish(notes []*org.Note) []*org.Note {
	var result []*org.Note
	for _, n := range notes {
		hasPublish := false
		hasPrepublish := false
		for _, tag := range n.Tags {
			if tag == "publish" {
				hasPublish = true
			}
			if tag == "prepublish" {
				hasPrepublish = true
			}
		}
		if hasPrepublish && !hasPublish {
			result = append(result, n)
		}
	}
	return result
}

func copyStaticAssets(outDir string) error {
	// Get path to srv/static relative to this source file
	_, thisFile, _, _ := runtime.Caller(0)
	srvDir := filepath.Join(filepath.Dir(thisFile), "..", "..", "srv")
	staticDir := filepath.Join(srvDir, "static")

	// Create output static directories
	outStaticDir := filepath.Join(outDir, "static")
	if err := os.MkdirAll(filepath.Join(outStaticDir, "css"), 0755); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(outStaticDir, "js"), 0755); err != nil {
		return err
	}

	// Copy view.css (used for article pages)
	if err := copyFile(filepath.Join(staticDir, "css", "view.css"), filepath.Join(outStaticDir, "css", "view.css")); err != nil {
		return fmt.Errorf("copy view.css: %w", err)
	}

	// Copy index.css (used for index page)
	if err := copyFile(filepath.Join(staticDir, "css", "index.css"), filepath.Join(outStaticDir, "css", "index.css")); err != nil {
		return fmt.Errorf("copy index.css: %w", err)
	}

	// Write static-friendly view.js (without API calls)
	if err := os.WriteFile(filepath.Join(outStaticDir, "js", "view.js"), []byte(staticViewJS), 0644); err != nil {
		return fmt.Errorf("write view.js: %w", err)
	}

	return nil
}

func generateIndex(notes []*org.Note, outDir string) error {
	tmpl := template.Must(template.New("index").Parse(indexTemplate))

	f, err := os.Create(filepath.Join(outDir, "index.html"))
	if err != nil {
		return err
	}
	defer f.Close()

	// Filter out publish/prepublish tags for display
	type displayNote struct {
		*org.Note
		DisplayTags []string
	}

	var displayNotes []displayNote
	for _, n := range notes {
		dn := displayNote{Note: n}
		for _, t := range n.Tags {
			if t != "publish" && t != "prepublish" {
				dn.DisplayTags = append(dn.DisplayTags, t)
			}
		}
		displayNotes = append(displayNotes, dn)
	}

	return tmpl.Execute(f, map[string]any{
		"Notes": displayNotes,
		"Count": len(notes),
	})
}

func generateNotePage(note *org.Note, allNotes []*org.Note, publishableIDs map[string]bool, outDir string) error {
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
	for _, t := range note.Tags {
		if t != "publish" && t != "prepublish" {
			displayTags = append(displayTags, t)
		}
	}

	tmpl := template.Must(template.New("note").Funcs(template.FuncMap{
		"safeHTML": func(s string) template.HTML { return template.HTML(s) },
	}).Parse(noteTemplate))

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

	return tmpl.Execute(f, map[string]any{
		"Note":        note,
		"Content":     filteredContent,
		"Backlinks":   backlinks,
		"DisplayTags": displayTags,
	})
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
			return match // Keep the link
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

// Templates - reuse the same CSS classes as the main app

const indexTemplate = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Articles</title>
    <link href="https://iosevka-webfonts.github.io/iosevka-ss14/iosevka-ss14.css" rel="stylesheet">
    <link rel="stylesheet" href="/static/css/index.css">
    <style>
        /* Hide interactive elements not needed for static site */
        .fab-group, .tags-section, .search-bar, #capture-modal { display: none !important; }
        .header-todos-btn { display: none !important; }
    </style>
</head>
<body>
    <div class="notes-app">
        <header class="app-header">
            <h1 class="app-title">Articles</h1>
            <span class="app-count">{{.Count}} articles</span>
        </header>

        <div class="notes-list" id="notes-list">
            {{range .Notes}}
            <a href="/note/{{.Identifier}}/" class="note-card">
                <div class="note-content">
                    <h2 class="note-title">{{.Title}}</h2>
                    <div class="note-meta">
                        <span class="note-date">{{.DateStr}}</span>
                        {{range .DisplayTags}}
                        <span class="note-tag">{{.}}</span>
                        {{end}}
                    </div>
                </div>
            </a>
            {{end}}
        </div>
    </div>
</body>
</html>
`

const noteTemplate = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{{.Note.Title}}</title>
    <link href="https://iosevka-webfonts.github.io/iosevka-ss14/iosevka-ss14.css" rel="stylesheet">
    <link rel="stylesheet" href="/static/css/view.css">
    <style>
        /* Hide interactive elements not needed for static site */
        .zen-edit { display: none !important; }
        .org-todo, .org-done, .org-waiting, .org-next { pointer-events: none; }
    </style>
</head>
<body>
    <div class="zen-view">
        <header class="zen-header">
            <a href="/" class="zen-back">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M19 12H5M12 19l-7-7 7-7"/>
                </svg>
            </a>
            <div class="zen-status"></div>
            <button type="button" class="zen-cycle-btn" id="cycle-btn" title="Cycle heading visibility">▾</button>
        </header>

        <main class="zen-main">
            <article class="zen-content zen-article">
                <h1 class="zen-view-title">{{.Note.Title}}</h1>
                <div class="zen-view-meta">
                    <span class="zen-view-date">{{.Note.DateStr}}</span>
                    {{range .DisplayTags}}
                    <span class="zen-tag">{{.}}</span>
                    {{end}}
                </div>
                <div class="zen-view-body">
                    {{.Content | safeHTML}}
                </div>
                {{if .Backlinks}}
                <div class="zen-backlinks">
                    <h2 class="zen-backlinks-title">Linked from</h2>
                    <ul class="zen-backlinks-list">
                        {{range .Backlinks}}
                        <li><a href="/note/{{.Identifier}}/">{{.Title}}</a></li>
                        {{end}}
                    </ul>
                </div>
                {{end}}
            </article>
        </main>
    </div>

    <!-- Image Modal -->
    <div class="image-modal" id="image-modal">
        <button class="image-modal-close" id="image-modal-close">✕</button>
        <img id="image-modal-img" src="" alt="">
    </div>

    <script src="/static/js/view.js"></script>
</body>
</html>
`

// Static-friendly view.js - presentational features only, no API calls
const staticViewJS = `(function() {
    // ===================
    // Image Modal & Grid
    // ===================
    
    const modal = document.getElementById('image-modal');
    const modalImg = document.getElementById('image-modal-img');
    const modalClose = document.getElementById('image-modal-close');
    
    if (!modal) return;
    
    // Group consecutive images into grids
    function groupConsecutiveImages(container) {
        if (!container) return;
        
        const children = Array.from(container.children);
        
        for (const child of children) {
            // Recurse into details/fold elements
            if (child.tagName === 'DETAILS') {
                groupConsecutiveImages(child);
                continue;
            }
            
            // Check if this paragraph contains multiple images (separated by BR)
            if (child.tagName === 'P') {
                const images = Array.from(child.querySelectorAll('img.org-image'));
                
                if (images.length >= 2) {
                    // Create grid and move images into it
                    const grid = document.createElement('div');
                    grid.className = 'org-image-grid';
                    
                    images.forEach(img => {
                        grid.appendChild(img);
                    });
                    
                    // Replace paragraph content with grid
                    child.innerHTML = '';
                    child.appendChild(grid);
                }
            }
        }
    }
    
    groupConsecutiveImages(document.querySelector('.zen-view-body'));
    
    // Handle image clicks - open modal
    document.querySelectorAll('.zen-view-body img.org-image').forEach(img => {
        img.addEventListener('click', () => {
            modalImg.src = img.src;
            modal.classList.add('open');
        });
    });
    
    // Close modal
    function closeModal() {
        modal.classList.remove('open');
        modalImg.src = '';
    }
    
    if (modalClose) {
        modalClose.addEventListener('click', closeModal);
    }
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal.classList.contains('open')) {
            closeModal();
        }
    });
    
    // ===================
    // Heading Fold Cycling
    // ===================
    
    const cycleBtn = document.getElementById('cycle-btn');
    const folds = document.querySelectorAll('.org-fold');
    
    if (!cycleBtn || folds.length === 0) {
        if (cycleBtn) cycleBtn.style.display = 'none';
        return;
    }
    
    // States: 0 = all closed, 1 = level 1 open only, 2 = all open
    let foldState = 2; // Start with all expanded
    
    function updateFoldState() {
        folds.forEach(fold => {
            const level = parseInt(fold.className.match(/org-fold-(\d)/)?.[1] || '1');
            if (foldState === 0) {
                fold.removeAttribute('open');
            } else if (foldState === 1) {
                if (level === 1) {
                    fold.setAttribute('open', '');
                } else {
                    fold.removeAttribute('open');
                }
            } else {
                fold.setAttribute('open', '');
            }
        });
        
        const icons = ['▸', '▾', '▾'];
        cycleBtn.textContent = icons[foldState];
        cycleBtn.title = ['All collapsed', 'Top-level open', 'All expanded'][foldState];
    }
    
    updateFoldState();
    
    cycleBtn.addEventListener('click', () => {
        foldState = (foldState + 1) % 3;
        updateFoldState();
    });

    folds.forEach(fold => {
        fold.addEventListener('toggle', () => {
            foldState = 0;
        });
    });
})();
`
