package main

import (
	"flag"
	"fmt"
	"html/template"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"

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

	// Generate static files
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

	// Generate CSS
	if err := generateCSS(*outputDir); err != nil {
		return fmt.Errorf("generate CSS: %w", err)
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
	// Re-render content with filtered links
	filteredContent := filterDenoteLinks(note.Content, publishableIDs)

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

var denoteLinksRe = regexp.MustCompile(`<a href="/note/(\d{8}T\d{6})"[^>]*>([^<]+)</a>`)

func filterDenoteLinks(content string, publishableIDs map[string]bool) string {
	return denoteLinksRe.ReplaceAllStringFunc(content, func(match string) string {
		submatches := denoteLinksRe.FindStringSubmatch(match)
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

func generateCSS(outDir string) error {
	if err := os.MkdirAll(filepath.Join(outDir, "static", "css"), 0755); err != nil {
		return err
	}

	// Write main stylesheet
	if err := os.WriteFile(filepath.Join(outDir, "static", "css", "style.css"), []byte(styleCSS), 0644); err != nil {
		return err
	}

	// Write JavaScript
	if err := os.MkdirAll(filepath.Join(outDir, "static", "js"), 0755); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(outDir, "static", "js", "view.js"), []byte(viewJS), 0644)
}

const indexTemplate = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Articles</title>
    <link href="https://iosevka-webfonts.github.io/iosevka-ss14/iosevka-ss14.css" rel="stylesheet">
    <link rel="stylesheet" href="/static/css/style.css">
</head>
<body>
    <div class="site">
        <header class="site-header">
            <h1 class="site-title">Articles</h1>
            <span class="site-count">{{.Count}} articles</span>
        </header>

        <main class="articles-list">
            {{range .Notes}}
            <a href="/note/{{.Identifier}}/" class="article-card">
                <h2 class="article-title">{{.Title}}</h2>
                <div class="article-meta">
                    <span class="article-date">{{.DateStr}}</span>
                    {{range .DisplayTags}}
                    <span class="article-tag">{{.}}</span>
                    {{end}}
                </div>
            </a>
            {{end}}
        </main>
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
    <link rel="stylesheet" href="/static/css/style.css">
</head>
<body>
    <div class="site">
        <header class="article-header">
            <a href="/" class="back-link">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M19 12H5M12 19l-7-7 7-7"/>
                </svg>
                Articles
            </a>
            <button type="button" class="cycle-btn" id="cycle-btn" title="Cycle heading visibility">▾</button>
        </header>

        <main class="article-main">
            <article class="article">
                <h1 class="article-page-title">{{.Note.Title}}</h1>
                <div class="article-page-meta">
                    <span class="article-date">{{.Note.DateStr}}</span>
                    {{range .DisplayTags}}
                    <span class="article-tag">{{.}}</span>
                    {{end}}
                </div>
                <div class="article-body">
                    {{.Content | safeHTML}}
                </div>
                {{if .Backlinks}}
                <div class="backlinks">
                    <h2 class="backlinks-title">Related Articles</h2>
                    <ul class="backlinks-list">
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

const styleCSS = `
* {
    box-sizing: border-box;
}

html, body {
    margin: 0;
    padding: 0;
    min-height: 100%;
    background: #f5f3e8;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    color: #222;
}

.site {
    max-width: 700px;
    margin: 0 auto;
    padding: 20px;
    padding-bottom: 100px;
}

/* Header */
.site-header {
    display: flex;
    align-items: baseline;
    gap: 12px;
    margin-bottom: 32px;
    padding-bottom: 16px;
    border-bottom: 1px solid #e6e6e0;
}

.site-title {
    font-size: 28px;
    font-weight: 400;
    margin: 0;
    font-family: 'Iosevka SS14 Web', Georgia, serif;
    letter-spacing: 0.01em;
}

.site-count {
    font-size: 13px;
    color: #888;
    font-family: 'SF Mono', 'Menlo', monospace;
}

/* Article List */
.articles-list {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.article-card {
    display: block;
    padding: 16px;
    background: #fffef8;
    border: 1px solid #e6e6e0;
    border-radius: 8px;
    text-decoration: none;
    color: inherit;
    transition: border-color 0.15s, box-shadow 0.15s;
}

.article-card:hover {
    border-color: #c8c4b8;
    box-shadow: 0 2px 8px rgba(0,0,0,0.04);
}

.article-title {
    font-family: 'Iosevka SS14 Web', Georgia, serif;
    font-size: 18px;
    font-weight: 500;
    margin: 0 0 8px 0;
    color: #333;
}

.article-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
}

.article-date {
    font-family: 'SF Mono', 'Menlo', monospace;
    font-size: 12px;
    color: #888;
}

.article-tag {
    font-family: 'Iosevka SS14 Web', monospace;
    font-size: 11px;
    padding: 2px 6px;
    background: #e8e4d8;
    border-radius: 3px;
    color: #6b5a42;
}

/* Article Page */
.article-header {
    display: flex;
    align-items: center;
    gap: 16px;
    margin-bottom: 32px;
}

.article-header .back-link {
    flex: 1;
}

.cycle-btn {
    font-family: 'Iosevka SS14 Web', sans-serif;
    font-size: 14px;
    font-weight: 500;
    padding: 8px 12px;
    background: transparent;
    color: #8b7355;
    border: 1px solid #d8d4c8;
    border-radius: 6px;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
}

.cycle-btn:hover {
    background: #eceadf;
    border-color: #c8c4b8;
}

.back-link {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: #8b7355;
    text-decoration: none;
    font-family: 'Iosevka SS14 Web', sans-serif;
    font-size: 14px;
    padding: 8px 0;
    transition: color 0.15s;
}

.back-link:hover {
    color: #6b5a42;
}

.article-page-title {
    font-family: 'Iosevka SS14 Web', Georgia, serif;
    font-size: 32px;
    font-weight: 400;
    line-height: 1.2;
    margin-bottom: 16px;
    color: #222;
}

.article-page-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    margin-bottom: 32px;
    padding-bottom: 24px;
    border-bottom: 1px solid #e6e6e0;
}

/* Article Body */
.article-body {
    font-family: 'Charter', 'Georgia', serif;
    font-size: 18px;
    line-height: 1.7;
    color: #333;
}

.article-body h1, .article-body h2, .article-body h3 {
    font-family: 'Iosevka SS14 Web', Georgia, serif;
    font-weight: 500;
    margin-top: 2em;
    margin-bottom: 0.5em;
    color: #222;
}

.article-body h1 { font-size: 1.5em; }
.article-body h2 { font-size: 1.3em; }
.article-body h3 { font-size: 1.1em; }

.article-body p {
    margin: 0 0 1.2em 0;
}

.article-body a {
    color: #8b7355;
    text-decoration: underline;
    text-underline-offset: 2px;
}

.article-body a:hover {
    color: #6b5a42;
}

.article-body img {
    max-width: 100%;
    height: auto;
    border-radius: 6px;
    margin: 1em 0;
}

.article-body code {
    font-family: 'Iosevka SS14 Web', 'SF Mono', monospace;
    font-size: 0.9em;
    background: #f0ede4;
    padding: 2px 5px;
    border-radius: 3px;
}

.article-body pre {
    font-family: 'Iosevka SS14 Web', 'SF Mono', monospace;
    font-size: 14px;
    background: #f0ede4;
    padding: 16px;
    border-radius: 6px;
    overflow-x: auto;
    line-height: 1.5;
}

.article-body pre code {
    background: none;
    padding: 0;
}

.article-body ul, .article-body ol {
    margin: 0 0 1.2em 0;
    padding-left: 1.5em;
}

.article-body li {
    margin-bottom: 0.4em;
}

.article-body blockquote {
    margin: 1.2em 0;
    padding: 0.5em 0 0.5em 1em;
    border-left: 3px solid #d8d4c8;
    color: #666;
    font-style: italic;
}

.article-body table {
    width: 100%;
    border-collapse: collapse;
    margin: 1.2em 0;
    font-size: 0.95em;
}

.article-body th, .article-body td {
    padding: 10px 12px;
    border: 1px solid #e6e6e0;
    text-align: left;
}

.article-body th {
    background: #f0ede4;
    font-weight: 600;
}

/* Folding sections - rendered as plain for static */
.article-body details {
    margin: 1em 0;
}

.article-body summary {
    cursor: pointer;
    list-style: none;
}

.article-body summary::-webkit-details-marker {
    display: none;
}

.article-body summary h1,
.article-body summary h2,
.article-body summary h3 {
    display: inline;
    margin: 0;
}

/* Backlinks */
.backlinks {
    margin-top: 48px;
    padding-top: 24px;
    border-top: 1px solid #e6e6e0;
}

.backlinks-title {
    font-family: 'Iosevka SS14 Web', Georgia, serif;
    font-size: 16px;
    font-weight: 500;
    color: #666;
    margin-bottom: 12px;
}

.backlinks-list {
    list-style: none;
    padding: 0;
    margin: 0;
}

.backlinks-list li {
    margin-bottom: 8px;
}

.backlinks-list a {
    color: #8b7355;
    text-decoration: none;
    font-size: 15px;
}

.backlinks-list a:hover {
    text-decoration: underline;
}

/* Hide TODO machinery */
.org-todo, .org-done, .org-priority-a, .org-priority-b, .org-priority-c,
.org-checkbox, .org-checkbox-item {
    display: none;
}

/* Maps embed - hide loading, show link */
.maps-embed {
    margin: 1em 0;
}

.maps-loading, .maps-iframe-container {
    display: none;
}

.maps-link {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 10px 16px;
    background: #f0ede4;
    border-radius: 6px;
    color: #8b7355;
    text-decoration: none;
    font-size: 14px;
    transition: background 0.15s;
}

.maps-link:hover {
    background: #e8e4d8;
}

.maps-icon, .maps-arrow {
    width: 18px;
    height: 18px;
}

/* Image Modal */
.image-modal {
    display: none;
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: rgba(0, 0, 0, 0.9);
    z-index: 1000;
    align-items: center;
    justify-content: center;
}

.image-modal.open {
    display: flex;
}

.image-modal-close {
    position: absolute;
    top: 20px;
    right: 20px;
    background: rgba(255, 255, 255, 0.2);
    border: none;
    color: white;
    font-size: 24px;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    cursor: pointer;
    z-index: 1001;
}

.image-modal-close:hover {
    background: rgba(255, 255, 255, 0.3);
}

#image-modal-img {
    max-width: 90%;
    max-height: 90%;
    object-fit: contain;
}

/* Image Grid */
.org-image-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 8px;
    margin: 1em 0;
}

.org-image-grid img {
    width: 100%;
    height: 200px;
    object-fit: cover;
    cursor: pointer;
    border-radius: 6px;
}

.article-body img.org-image {
    cursor: pointer;
    transition: opacity 0.15s;
}

.article-body img.org-image:hover {
    opacity: 0.9;
}

/* Responsive */
@media (max-width: 600px) {
    .site {
        padding: 16px;
    }
    
    .site-title {
        font-size: 24px;
    }
    
    .article-page-title {
        font-size: 26px;
    }
    
    .article-body {
        font-size: 17px;
    }
    
    .org-image-grid {
        grid-template-columns: repeat(2, 1fr);
    }
    
    .org-image-grid img {
        height: 150px;
    }
}
`

const viewJS = `(function() {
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
    
    groupConsecutiveImages(document.querySelector('.article-body'));
    
    // Handle image clicks - open modal
    document.querySelectorAll('.article-body img.org-image').forEach(img => {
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
    
    if (!cycleBtn || folds.length === 0) return;
    
    // States: 0 = all closed, 1 = level 1 open only, 2 = all open
    let foldState = 2; // Start with all expanded
    
    function updateFoldState() {
        folds.forEach(fold => {
            const level = parseInt(fold.className.match(/org-fold-(\d)/)?.[1] || '1');
            if (foldState === 0) {
                // All closed
                fold.removeAttribute('open');
            } else if (foldState === 1) {
                // Only top-level (level 1) open
                if (level === 1) {
                    fold.setAttribute('open', '');
                } else {
                    fold.removeAttribute('open');
                }
            } else {
                // All open
                fold.setAttribute('open', '');
            }
        });
        
        // Update button icon
        const icons = ['\u25b8', '\u25be', '\u25be'];
        cycleBtn.textContent = icons[foldState];
        cycleBtn.title = ['All collapsed', 'Top-level open', 'All expanded'][foldState];
    }
    
    updateFoldState();
    
    cycleBtn.addEventListener('click', () => {
        foldState = (foldState + 1) % 3;
        updateFoldState();
    });

    // Reset to "all closed" when user manually toggles a fold
    folds.forEach(fold => {
        fold.addEventListener('toggle', () => {
            foldState = 0;
        });
    });
})();
`
