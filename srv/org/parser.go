package org

import (
	"bufio"
	"fmt"
	"html"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
)

// Note represents a parsed denote note
type Note struct {
	Filename   string
	Path       string
	Title      string
	Date       time.Time
	DateStr    string
	ModTime    time.Time // File modification time
	Tags       []string
	Identifier string
	HeroImage  string // Hero image path from #+HERO_IMAGE
	Content    string
	RawContent string
	BodyOnly   string // Content without frontmatter
	Snippet    string `json:",omitempty"` // Search result snippet for body matches
}

var (
	titleRe      = regexp.MustCompile(`^#\+title:\s*(.+)$`)
	dateRe       = regexp.MustCompile(`^#\+date:\s*\[(.+?)\]`)
	filetagsRe   = regexp.MustCompile(`^#\+filetags:\s*:(.+):$`)
	identifierRe = regexp.MustCompile(`^#\+identifier:\s*(.+)$`)
	heroImageRe  = regexp.MustCompile(`^#\+HERO_IMAGE:\s*(.+)$`)
	headingRe    = regexp.MustCompile(`^(\*+)\s+(.+)$`)
	linkRe       = regexp.MustCompile(`\[\[([^\]]+)\](?:\[([^\]]+)\])?\]`)
	// Org-mode emphasis patterns with proper boundary detection
	// Pre-boundary: start of string, whitespace, or -({'"{
	// Post-boundary: end of string, whitespace, or -.,:!?;'")}
	// Content: non-whitespace at borders, marker char not allowed inside
	emphasisPre   = `(^|[\s\-\(\'\"\{])`
	emphasisPost  = `($|[\s\-\.\,\:\!\?\;\'\"\)\}\]\[])`
	boldRe        = regexp.MustCompile(emphasisPre + `(\*([^\s*](?:[^*]*[^\s*])?)\*)` + emphasisPost)
	italicRe      = regexp.MustCompile(emphasisPre + `(/([^\s/](?:[^/]*[^\s/])?)/)` + emphasisPost)
	underlineRe   = regexp.MustCompile(emphasisPre + `(_([^\s_](?:[^_]*[^\s_])?)_)` + emphasisPost)
	strikeRe      = regexp.MustCompile(emphasisPre + `(\+([^\s+](?:[^+]*[^\s+])?)\+)` + emphasisPost)
	codeRe        = regexp.MustCompile(emphasisPre + `(~([^\s~](?:[^~]*[^\s~])?)~)` + emphasisPost)
	verbatimRe    = regexp.MustCompile(emphasisPre + `(=([^\s=](?:[^=]*[^\s=])?)=)` + emphasisPost)
	denoteFileRe  = regexp.MustCompile(`^(\d{8}T\d{6})--(.+?)(__(.+))?\.org$`)
	tableRowRe    = regexp.MustCompile(`^\s*\|(.+)\|\s*$`)
	tableSepRe    = regexp.MustCompile(`^\s*\|[-+]+\|\s*$`)
	rawUrlRe      = regexp.MustCompile(`(https?://[^\s<>"]+)`)
	attachmentRe  = regexp.MustCompile(`attachment:([^\s]+)`)
	headingTagsRe = regexp.MustCompile(`\s+:(\w+:)+$`)
	youtubeUrlRe  = regexp.MustCompile(`^https://(?:www\.|m\.)?(?:youtube\.com/watch\?v=|youtu\.be/|youtube\.com/embed/)([A-Za-z0-9_-]{11})(?:[?&].*)?$`)
	mapsUrlRe     = regexp.MustCompile(`^https://maps\.app\.goo\.gl/[A-Za-z0-9]+(?:\?.*)?$`)

	// DEADLINE and SCHEDULED patterns
	deadlineRe  = regexp.MustCompile(`^\s*DEADLINE:\s*<([^>]+)>`)
	scheduledRe = regexp.MustCompile(`^\s*SCHEDULED:\s*<([^>]+)>`)

	// TODO states and checkboxes
	todoKeywordRe = regexp.MustCompile(`^(TODO|DOING|DONE|WAITING|CANCELLED|NEXT|STARTED)\s+`)
	priorityRe    = regexp.MustCompile(`^\[#([A-C])\]\s+`)
	checkboxRe    = regexp.MustCompile(`^(\s*)([-+])\s+\[([ Xx-])\]\s+(.*)$`)
	// Org-mode escapes special syntax in blocks with a leading comma
	escapedOrgLineRe = regexp.MustCompile(`^,(\*+\s|#\+)`)
)

// ParseFile parses a single org file
// stripBlockEscapeComma removes the leading comma from escaped org-mode syntax
// in blocks. Org-mode uses a leading comma to escape lines starting with * (headings)
// or #+ (directives) inside blocks so they aren't interpreted as real syntax.
func stripBlockEscapeComma(line string) string {
	return escapedOrgLineRe.ReplaceAllString(line, "$1")
}

func ParseFile(path string) (*Note, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	note := &Note{
		Filename: filepath.Base(path),
		Path:     path,
	}

	// Extract info from filename first (denote convention)
	if matches := denoteFileRe.FindStringSubmatch(note.Filename); matches != nil {
		note.Identifier = matches[1]
		if matches[4] != "" {
			note.Tags = normalizeTags(strings.Split(matches[4], "_"))
		}
	}

	var contentLines []string
	var bodyLines []string
	inFrontmatter := true

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := scanner.Text()

		if inFrontmatter {
			if m := titleRe.FindStringSubmatch(line); m != nil {
				note.Title = m[1]
				contentLines = append(contentLines, line)
				continue
			}
			if m := dateRe.FindStringSubmatch(line); m != nil {
				note.DateStr = m[1]
				note.Date, _ = time.Parse("2006-01-02 Mon 15:04", m[1])
				contentLines = append(contentLines, line)
				continue
			}
			if m := filetagsRe.FindStringSubmatch(line); m != nil {
				note.Tags = normalizeTags(strings.Split(m[1], ":"))
				contentLines = append(contentLines, line)
				continue
			}
			if m := identifierRe.FindStringSubmatch(line); m != nil {
				note.Identifier = m[1]
				contentLines = append(contentLines, line)
				continue
			}
			if m := heroImageRe.FindStringSubmatch(line); m != nil {
				note.HeroImage = m[1]
				contentLines = append(contentLines, line)
				continue
			}
			if strings.HasPrefix(line, "#+") {
				// Don't treat #+begin_ blocks as frontmatter
				if strings.HasPrefix(strings.ToLower(line), "#+begin_") {
					inFrontmatter = false
				} else {
					contentLines = append(contentLines, line)
					continue
				}
			}
			if strings.TrimSpace(line) == "" {
				contentLines = append(contentLines, line)
				continue
			}
			inFrontmatter = false
		}

		contentLines = append(contentLines, line)
		bodyLines = append(bodyLines, line)
	}

	note.RawContent = strings.Join(contentLines, "\n")
	note.BodyOnly = strings.Join(bodyLines, "\n")
	// Calculate frontmatter line count for line number tracking
	frontmatterLines := len(contentLines) - len(bodyLines)
	note.Content = renderOrgToHTML(bodyLines, frontmatterLines, note.Identifier)

	return note, scanner.Err()
}

// LoadNotesDir loads all notes from a directory recursively
func LoadNotesDir(dir string) ([]*Note, error) {
	// Directories to skip (assets, images, etc.)
	skipDirs := map[string]bool{
		"images":  true,
		"assets":  true,
		".attach": true,
	}

	var notes []*Note
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil // skip errors
		}

		// Skip excluded directories
		if d.IsDir() {
			if skipDirs[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}

		// Only process .org files
		if !strings.HasSuffix(d.Name(), ".org") {
			return nil
		}

		// Skip temp files
		if strings.HasPrefix(d.Name(), "#") || strings.HasPrefix(d.Name(), ".") {
			return nil
		}

		note, err := ParseFile(path)
		if err != nil {
			return nil // skip unreadable files
		}

		// Get file modification time
		if info, err := d.Info(); err == nil {
			note.ModTime = info.ModTime()
		}

		notes = append(notes, note)
		return nil
	})

	if err != nil {
		return nil, err
	}

	// Sort by identifier (timestamp) descending (newest first)
	sort.Slice(notes, func(i, j int) bool {
		return notes[i].Identifier > notes[j].Identifier
	})

	return notes, nil
}

// SearchNotes searches notes by query
// Returns title/tag matches first, then body-only matches
// SearchNotes searches notes by query
// Returns title/tag matches first, then body-only matches (using rg)
func SearchNotes(notes []*Note, query string, notesDir string) []*Note {
	if query == "" {
		return notes
	}

	terms := strings.Fields(strings.ToLower(query))

	// First pass: find title/tag matches in memory
	var titleTagMatches []*Note
	titleTagMatchIDs := make(map[string]bool)

	for _, note := range notes {
		titleTagText := strings.ToLower(note.Title + " " + strings.Join(note.Tags, " "))

		titleTagMatch := true
		for _, term := range terms {
			if !strings.Contains(titleTagText, term) {
				titleTagMatch = false
				break
			}
		}

		if titleTagMatch {
			titleTagMatches = append(titleTagMatches, note)
			titleTagMatchIDs[note.Identifier] = true
		}
	}

	// Second pass: use rg to find body matches
	// Build pattern: all terms must match (run rg for each term, intersect results)
	var bodyMatchFiles map[string]bool
	for i, term := range terms {
		cmd := exec.Command("rg", "-li", "--glob", "*.org", term, notesDir)
		out, err := cmd.Output()
		if err != nil {
			// No matches for this term, so no body matches overall
			bodyMatchFiles = nil
			break
		}

		files := strings.Split(strings.TrimSpace(string(out)), "\n")
		if i == 0 {
			bodyMatchFiles = make(map[string]bool)
			for _, f := range files {
				if f != "" {
					bodyMatchFiles[f] = true
				}
			}
		} else {
			// Intersect with previous results
			newSet := make(map[string]bool)
			for _, f := range files {
				if f != "" && bodyMatchFiles[f] {
					newSet[f] = true
				}
			}
			bodyMatchFiles = newSet
		}
	}

	// Map body match files to notes (excluding title/tag matches)
	// Also get snippets for body matches
	var bodyOnlyMatches []*Note
	for _, note := range notes {
		if titleTagMatchIDs[note.Identifier] {
			continue // Already in title/tag matches
		}
		if bodyMatchFiles[note.Path] {
			// Get snippet using rg with context
			noteCopy := *note
			noteCopy.Snippet = getSearchSnippet(note.Path, terms[0])
			bodyOnlyMatches = append(bodyOnlyMatches, &noteCopy)
		}
	}

	// Return title/tag matches first, then body matches
	return append(titleTagMatches, bodyOnlyMatches...)
}

// getSearchSnippet returns a snippet of text around the first match
func getSearchSnippet(filePath string, term string) string {
	// Use rg to get matching line with context
	cmd := exec.Command("rg", "-i", "-m", "1", "--no-filename", "--no-line-number", term, filePath)
	out, err := cmd.Output()
	if err != nil {
		return ""
	}

	line := strings.TrimSpace(string(out))
	if line == "" {
		return ""
	}

	// Skip frontmatter lines
	if strings.HasPrefix(line, "#") || strings.HasPrefix(line, ":") {
		return ""
	}

	// Truncate to reasonable length, centering on the match if possible
	const maxLen = 150
	if len(line) <= maxLen {
		return line
	}

	// Find the term position and center the snippet
	lowerLine := strings.ToLower(line)
	idx := strings.Index(lowerLine, strings.ToLower(term))
	if idx == -1 {
		return line[:maxLen] + "..."
	}

	// Center around the match
	start := idx - maxLen/2
	if start < 0 {
		start = 0
	}
	end := start + maxLen
	if end > len(line) {
		end = len(line)
		start = end - maxLen
		if start < 0 {
			start = 0
		}
	}

	snippet := line[start:end]
	if start > 0 {
		snippet = "..." + snippet
	}
	if end < len(line) {
		snippet = snippet + "..."
	}
	return snippet
}

// TagCount represents a tag and its usage count
type TagCount struct {
	Tag   string `json:"tag"`
	Count int    `json:"count"`
}

// TodoItem represents a TODO item from a note
type TodoItem struct {
	NoteID       string     `json:"noteId"`
	NoteTitle    string     `json:"noteTitle"`
	State        string     `json:"state"`                  // TODO, DONE, WAITING, etc.
	Priority     string     `json:"priority"`               // A, B, C or empty
	Text         string     `json:"text"`                   // The heading/item text
	LineNumber   int        `json:"lineNumber"`             // For linking/editing
	IsCheckbox   bool       `json:"isCheckbox"`             // True if checkbox item vs heading
	IsChecked    bool       `json:"isChecked"`              // For checkboxes: [X] vs [ ]
	Deadline     *time.Time `json:"deadline,omitempty"`     // DEADLINE timestamp
	DeadlineStr  string     `json:"deadlineStr,omitempty"`  // Raw deadline string
	Scheduled    *time.Time `json:"scheduled,omitempty"`    // SCHEDULED timestamp
	ScheduledStr string     `json:"scheduledStr,omitempty"` // Raw scheduled string
	HeadingLevel int        `json:"headingLevel,omitempty"` // 1-6 for headings, 0 for checkboxes
	Children     []TodoItem `json:"children,omitempty"`     // Child items nested under this heading
}

// normalizeTags lowercases all tags
func normalizeTags(tags []string) []string {
	result := make([]string, len(tags))
	for i, t := range tags {
		result[i] = strings.ToLower(t)
	}
	return result
}

// NormalizeTags is exported for use in server.go
func NormalizeTags(tags []string) []string {
	return normalizeTags(tags)
}

// GetAllTags returns all unique tags from notes
func GetAllTags(notes []*Note) []string {
	tagSet := make(map[string]bool)
	for _, note := range notes {
		for _, tag := range note.Tags {
			tagSet[tag] = true
		}
	}

	tags := make([]string, 0, len(tagSet))
	for tag := range tagSet {
		tags = append(tags, tag)
	}
	sort.Strings(tags)
	return tags
}

// GetTagCounts returns all tags with their counts, sorted by count descending
func GetTagCounts(notes []*Note) []TagCount {
	tagCounts := make(map[string]int)
	for _, note := range notes {
		for _, tag := range note.Tags {
			tagCounts[tag]++
		}
	}

	result := make([]TagCount, 0, len(tagCounts))
	for tag, count := range tagCounts {
		result = append(result, TagCount{Tag: tag, Count: count})
	}

	// Sort by count descending, then alphabetically
	sort.Slice(result, func(i, j int) bool {
		if result[i].Count != result[j].Count {
			return result[i].Count > result[j].Count
		}
		return result[i].Tag < result[j].Tag
	})

	return result
}

// parseOrgTimestamp parses org timestamp like <2025-01-15 Wed> or <2025-01-15 Wed 14:00>
func parseOrgTimestamp(s string) (*time.Time, string) {
	// Try parsing with time
	if t, err := time.Parse("2006-01-02 Mon 15:04", s); err == nil {
		return &t, s
	}
	// Try parsing date only (add time "Mon" in various positions)
	if t, err := time.Parse("2006-01-02 Mon", s); err == nil {
		return &t, s
	}
	// Try parsing without day name
	if t, err := time.Parse("2006-01-02", s); err == nil {
		return &t, s
	}
	return nil, s
}

// todoNode is a transient node used during extraction to build the tree.
type todoNode struct {
	Item  *TodoItem
	Level int // heading level (1-6) for headings, 999 for checkboxes under a heading
}

// ExtractTodos extracts all TODO items from a note's raw content,
// building parent-child relationships based on heading hierarchy.
func ExtractTodos(note *Note) []TodoItem {
	lines := strings.Split(note.RawContent, "\n")

	// First pass: collect all todo nodes with level info
	var nodes []todoNode
	for lineNum, line := range lines {
		trimmed := strings.TrimSpace(line)

		// Check for heading TODOs
		if m := headingRe.FindStringSubmatch(line); m != nil {
			stars := m[1]
			level := len(stars)
			headingText := m[2]

			if km := todoKeywordRe.FindStringSubmatch(headingText); km != nil {
				state := km[1]
				rest := strings.TrimPrefix(headingText, km[0])

				var priority string
				if pm := priorityRe.FindStringSubmatch(rest); pm != nil {
					priority = pm[1]
					rest = strings.TrimPrefix(rest, pm[0])
				}
				rest = headingTagsRe.ReplaceAllString(rest, "")

				todo := &TodoItem{
					NoteID:       note.Identifier,
					NoteTitle:    note.Title,
					State:        state,
					Priority:     priority,
					Text:         strings.TrimSpace(rest),
					LineNumber:   lineNum + 1,
					IsCheckbox:   false,
					HeadingLevel: level,
				}

				// Scan for DEADLINE/SCHEDULED
				for scanLine := lineNum + 1; scanLine < len(lines) && scanLine <= lineNum+10; scanLine++ {
					scanText := strings.TrimSpace(lines[scanLine])
					if strings.HasPrefix(scanText, "*") {
						break
					}
					if scanText == ":PROPERTIES:" || scanText == ":END:" || (strings.HasPrefix(scanText, ":") && strings.Contains(scanText[1:], ":")) {
						continue
					}
					if todo.Deadline == nil {
						if dm := regexp.MustCompile(`DEADLINE:\s*<([^>]+)>`).FindStringSubmatch(lines[scanLine]); dm != nil {
							todo.Deadline, todo.DeadlineStr = parseOrgTimestamp(dm[1])
						}
					}
					if todo.Scheduled == nil {
						if sm := regexp.MustCompile(`SCHEDULED:\s*<([^>]+)>`).FindStringSubmatch(lines[scanLine]); sm != nil {
							todo.Scheduled, todo.ScheduledStr = parseOrgTimestamp(sm[1])
						}
					}
					if (todo.Deadline != nil && todo.Scheduled != nil) || (scanText != "" && !strings.HasPrefix(scanText, "DEADLINE") && !strings.HasPrefix(scanText, "SCHEDULED")) {
						break
					}
				}

				nodes = append(nodes, todoNode{Item: todo, Level: level})
			}
			continue
		}

		// Check for checkbox items
		if m := checkboxRe.FindStringSubmatch(trimmed); m != nil {
			checkState := m[3]
			text := m[4]
			isChecked := checkState == "X" || checkState == "x"

			nodes = append(nodes, todoNode{
				Item: &TodoItem{
					NoteID:     note.Identifier,
					NoteTitle:  note.Title,
					Text:       strings.TrimSpace(text),
					LineNumber: lineNum + 1,
					IsCheckbox: true,
					IsChecked:  isChecked,
				},
				Level: 999, // checkboxes nest under preceding heading
			})
		}
	}

	// Second pass: build tree entirely with pointers.
	// We avoid value copies during construction so grandchildren
	// attached through the stack pointer are visible everywhere.
	type stackEntry struct {
		node   *TodoItem
		parent *TodoItem // nil for roots
		level  int
	}
	var stack []stackEntry
	var roots []*TodoItem

	for _, nd := range nodes {
		if nd.Level == 999 {
			if len(stack) > 0 {
				stack[len(stack)-1].node.Children = append(stack[len(stack)-1].node.Children, *nd.Item)
			} else {
				roots = append(roots, nd.Item)
			}
			continue
		}

		// Pop until we find a parent
		for len(stack) > 0 && stack[len(stack)-1].level >= nd.Level {
			stack = stack[:len(stack)-1]
		}

		if len(stack) > 0 {
			stack[len(stack)-1].node.Children = append(stack[len(stack)-1].node.Children, *nd.Item)
		} else {
			roots = append(roots, nd.Item)
		}

		// IMPORTANT: after appending to parent.Children, we need to use the
		// appended copy for future mutations. Get a pointer to the last element.
		if len(stack) > 0 {
			lastIdx := len(stack[len(stack)-1].node.Children) - 1
			stack = append(stack, stackEntry{node: &stack[len(stack)-1].node.Children[lastIdx], level: nd.Level})
		} else {
			stack = append(stack, stackEntry{node: nd.Item, level: nd.Level})
		}
	}

	// Flatten roots to []TodoItem
	result := make([]TodoItem, len(roots))
	for i, r := range roots {
		result[i] = *r
	}
	return result
}

// GetAllTodos returns all TODO items from all notes
func GetAllTodos(notes []*Note, includeCompleted bool) []TodoItem {
	var todos []TodoItem
	for _, note := range notes {
		noteTodos := ExtractTodos(note)
		for _, todo := range noteTodos {
			// Filter out completed items if requested
			if !includeCompleted {
				if todo.State == "DONE" || todo.State == "CANCELLED" || todo.IsChecked {
					continue
				}
			}
			todos = append(todos, todo)
		}
	}

	// Sort by: DOING first, then priority (A > B > C > none)
	sort.Slice(todos, func(i, j int) bool {
		// DOING items always come first
		if todos[i].State == "DOING" && todos[j].State != "DOING" {
			return true
		}
		if todos[j].State == "DOING" && todos[i].State != "DOING" {
			return false
		}
		// Priority sorting: A < B < C < empty (so A comes first)
		pi, pj := todos[i].Priority, todos[j].Priority
		if pi != pj {
			if pi == "" {
				return false
			}
			if pj == "" {
				return true
			}
			return pi < pj
		}
		return false // maintain original order otherwise
	})

	return todos
}

// Slugify converts a title to a denote-compatible slug
func Slugify(title string) string {
	title = strings.ToLower(title)
	var result strings.Builder
	prevDash := false
	for _, r := range title {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			result.WriteRune(r)
			prevDash = false
		} else if !prevDash {
			result.WriteRune('-')
			prevDash = true
		}
	}
	s := strings.Trim(result.String(), "-")
	return s
}

// GenerateFilename creates a denote-compatible filename
func GenerateFilename(identifier, title string, tags []string) string {
	slug := Slugify(title)
	if len(tags) > 0 {
		sort.Strings(tags)
		return fmt.Sprintf("%s--%s__%s.org", identifier, slug, strings.Join(tags, "_"))
	}
	return fmt.Sprintf("%s--%s.org", identifier, slug)
}

// GenerateFrontmatter creates org-mode frontmatter for a note
func GenerateFrontmatter(title string, date time.Time, tags []string, identifier string, heroImage ...string) string {
	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("#+title:      %s\n", title))
	sb.WriteString(fmt.Sprintf("#+date:       [%s]\n", date.Format("2006-01-02 Mon 15:04")))
	if len(tags) > 0 {
		sb.WriteString(fmt.Sprintf("#+filetags:   :%s:\n", strings.Join(tags, ":")))
	}
	sb.WriteString(fmt.Sprintf("#+identifier: %s\n", identifier))
	if len(heroImage) > 0 && heroImage[0] != "" {
		sb.WriteString(fmt.Sprintf("#+HERO_IMAGE: %s\n", heroImage[0]))
	}
	return sb.String()
}

// listItemRe matches list items with their indentation
var listItemRe = regexp.MustCompile(`^(\s*)([-+])\s+(.*)$`)
var orderedListItemRe = regexp.MustCompile(`^(\s*)\d+\.\s+(.*)$`)

// PropertyKV represents a key-value property from a property drawer
type PropertyKV struct {
	Key   string
	Value string
}

func renderOrgToHTML(lines []string, lineOffset int, noteID string) string {
	var sb strings.Builder
	var inCodeBlock bool
	// var inTable bool  // unused - tables are now processed in one pass
	var inPropertyDrawer bool
	var codeBlockContent []string
	var codeBlockLang string
	var currentOrgID string            // Track org ID for attachment resolution
	var pendingProperties []PropertyKV // Properties to attach to next heading
	var collectingHeadingProps bool    // True if we just saw a heading and are collecting its props

	// Track list state with a stack of indent levels
	var listStack []int    // stack of indent levels for unordered lists
	var inOrderedList bool // track if we're in an ordered list

	// Track heading levels for folding with <details>
	var headingStack []int // stack of heading levels (1-6)

	// Track pending caption from #+CAPTION: directive
	var pendingCaption string

	// Local formatInline that captures currentOrgID and pending caption for attachment resolution
	// Updates pendingCaption after processing to track caption consumption
	formatInline := func(text string) string {
		html, newCaption := formatInlineWithOrgID(text, currentOrgID, pendingCaption)
		pendingCaption = newCaption
		return html
	}

	closeListsToLevel := func(targetIndent int) {
		for len(listStack) > 0 && listStack[len(listStack)-1] >= targetIndent {
			sb.WriteString("</li></ul>\n")
			listStack = listStack[:len(listStack)-1]
		}
	}

	closeOrderedList := func() {
		if inOrderedList {
			sb.WriteString("</li></ol>\n")
			inOrderedList = false
		}
	}

	closeAllLists := func() {
		for len(listStack) > 0 {
			sb.WriteString("</li></ul>\n")
			listStack = listStack[:len(listStack)-1]
		}
		closeOrderedList()
	}

	renderProperties := func(props []PropertyKV) string {
		if len(props) == 0 {
			return ""
		}

		// Filter out internal properties
		var visibleProps []PropertyKV
		for _, p := range props {
			key := strings.ToUpper(p.Key)
			if key == "ID" || key == "CUSTOM_ID" {
				continue
			}
			visibleProps = append(visibleProps, p)
		}

		if len(visibleProps) == 0 {
			return ""
		}

		var propSB strings.Builder
		propSB.WriteString(`<details class="org-properties-details">`)
		propSB.WriteString(`<summary class="org-properties-summary">Properties</summary>`)
		propSB.WriteString(`<div class="org-properties-list">`)
		for _, p := range visibleProps {
			propSB.WriteString(`<span class="org-property-line"><span class="org-property-key">`)
			propSB.WriteString(html.EscapeString(strings.ToUpper(p.Key)))
			propSB.WriteString(`</span><span class="org-property-value">`)
			propSB.WriteString(html.EscapeString(p.Value))
			propSB.WriteString("</span></span>")
		}
		propSB.WriteString("</div></details>\n")
		return propSB.String()
	}

	for i := 0; i < len(lines); i++ {
		line := lines[i]
		trimmed := strings.TrimSpace(line)

		// Handle DEADLINE/SCHEDULED lines (render as styled spans)
		if deadlineRe.MatchString(trimmed) || scheduledRe.MatchString(trimmed) {
			var parts []string
			if dm := deadlineRe.FindStringSubmatch(trimmed); dm != nil {
				parts = append(parts, fmt.Sprintf(`<span class="org-deadline"><span class="org-deadline-label">DEADLINE:</span> <span class="org-timestamp">&lt;%s&gt;</span></span>`, html.EscapeString(dm[1])))
			}
			if sm := scheduledRe.FindStringSubmatch(trimmed); sm != nil {
				parts = append(parts, fmt.Sprintf(`<span class="org-scheduled"><span class="org-scheduled-label">SCHEDULED:</span> <span class="org-timestamp">&lt;%s&gt;</span></span>`, html.EscapeString(sm[1])))
			}
			// Also check for inline patterns if both on same line
			if len(parts) == 1 {
				if strings.Contains(trimmed, "DEADLINE:") && strings.Contains(trimmed, "SCHEDULED:") {
					// Handle both on same line
					if dm := regexp.MustCompile(`DEADLINE:\s*<([^>]+)>`).FindStringSubmatch(trimmed); dm != nil {
						if !strings.Contains(parts[0], "DEADLINE") {
							parts = append(parts, fmt.Sprintf(`<span class="org-deadline"><span class="org-deadline-label">DEADLINE:</span> <span class="org-timestamp">&lt;%s&gt;</span></span>`, html.EscapeString(dm[1])))
						}
					}
					if sm := regexp.MustCompile(`SCHEDULED:\s*<([^>]+)>`).FindStringSubmatch(trimmed); sm != nil {
						if !strings.Contains(parts[0], "SCHEDULED") {
							parts = append(parts, fmt.Sprintf(`<span class="org-scheduled"><span class="org-scheduled-label">SCHEDULED:</span> <span class="org-timestamp">&lt;%s&gt;</span></span>`, html.EscapeString(sm[1])))
						}
					}
				}
			}
			sb.WriteString(`<div class="org-planning">` + strings.Join(parts, " ") + "</div>\n")
			// Clear pending caption (not an image)
			pendingCaption = ""
			continue
		}

		// Handle export html blocks (pass through raw)
		if strings.HasPrefix(strings.ToLower(trimmed), "#+begin_export html") {
			closeAllLists()
			// Clear pending caption (not an image)
			pendingCaption = ""
			collectingHeadingProps = false
			// Collect until #+end_export
			var htmlContent []string
			for i++; i < len(lines); i++ {
				if strings.HasPrefix(strings.ToLower(strings.TrimSpace(lines[i])), "#+end_export") {
					break
				}
				htmlContent = append(htmlContent, stripBlockEscapeComma(lines[i]))
			}
			sb.WriteString(`<div class="html-embed">` + strings.Join(htmlContent, "\n") + "</div>\n")
			continue
		}

		// Handle LLM conversation blocks: user, assistant, tool
		if strings.HasPrefix(strings.ToLower(trimmed), "#+begin_user") {
			closeAllLists()
			collectingHeadingProps = false
			// Clear pending caption (not an image)
			pendingCaption = ""
			// Extract optional title from #+begin_user :title "Custom Name"
			roleTitle := "User"
			if idx := strings.Index(trimmed, ":title"); idx > 0 {
				rest := strings.TrimSpace(trimmed[idx+6:])
				if len(rest) > 0 {
					// Handle quoted or unquoted title
					if rest[0] == '"' {
						if endIdx := strings.Index(rest[1:], "\""); endIdx > 0 {
							roleTitle = rest[1 : endIdx+1]
						}
					} else {
						roleTitle = strings.Fields(rest)[0]
					}
				}
			}
			var content []string
			for i++; i < len(lines); i++ {
				if strings.HasPrefix(strings.ToLower(strings.TrimSpace(lines[i])), "#+end_user") {
					break
				}
				content = append(content, stripBlockEscapeComma(lines[i]))
			}
			sb.WriteString(`<div class="llm-message llm-user"><div class="llm-role">`)
			sb.WriteString(html.EscapeString(roleTitle))
			sb.WriteString(`</div><div class="llm-content">`)
			// Recursively parse to support nested blocks (src, aside, etc.)
			sb.WriteString(renderOrgToHTML(content, 0, noteID))
			sb.WriteString("</div></div>\n")
			continue
		}

		if strings.HasPrefix(strings.ToLower(trimmed), "#+begin_assistant") {
			closeAllLists()
			collectingHeadingProps = false
			// Clear pending caption (not an image)
			pendingCaption = ""
			// Extract optional title from #+begin_assistant :title "Custom Name"
			roleTitle := "Assistant"
			if idx := strings.Index(trimmed, ":title"); idx > 0 {
				rest := strings.TrimSpace(trimmed[idx+6:])
				if len(rest) > 0 {
					// Handle quoted or unquoted title
					if rest[0] == '"' {
						if endIdx := strings.Index(rest[1:], "\""); endIdx > 0 {
							roleTitle = rest[1 : endIdx+1]
						}
					} else {
						roleTitle = strings.Fields(rest)[0]
					}
				}
			}
			var content []string
			for i++; i < len(lines); i++ {
				if strings.HasPrefix(strings.ToLower(strings.TrimSpace(lines[i])), "#+end_assistant") {
					break
				}
				content = append(content, stripBlockEscapeComma(lines[i]))
			}
			sb.WriteString(`<div class="llm-message llm-assistant"><div class="llm-role">`)
			sb.WriteString(html.EscapeString(roleTitle))
			sb.WriteString(`</div><div class="llm-content">`)
			// Recursively parse to support nested blocks (src, aside, etc.)
			sb.WriteString(renderOrgToHTML(content, 0, noteID))
			sb.WriteString("</div></div>\n")
			continue
		}

		if strings.HasPrefix(strings.ToLower(trimmed), "#+begin_tool") {
			closeAllLists()
			collectingHeadingProps = false
			// Clear pending caption (not an image)
			pendingCaption = ""
			var content []string
			for i++; i < len(lines); i++ {
				if strings.HasPrefix(strings.ToLower(strings.TrimSpace(lines[i])), "#+end_tool") {
					break
				}
				content = append(content, stripBlockEscapeComma(lines[i]))
			}

			// Parse tool name and args from the first line (elisp s-expression)
			// Format: (:name "tool_name" :args (:key1 val1 :key2 val2))
			toolName := ""
			type kvPair struct{ key, val string }
			var toolArgs []kvPair
			var remainingContent []string

			if len(content) > 0 {
				firstLine := content[0]
				if strings.HasPrefix(firstLine, "(:name") {
					// Extract tool name
					if nameMatch := regexp.MustCompile(`:name\s+"([^"]+)"`).FindStringSubmatch(firstLine); len(nameMatch) > 1 {
						toolName = nameMatch[1]
					}
					// Extract args section
					if argsIdx := strings.Index(firstLine, ":args ("); argsIdx > 0 {
						argsSection := firstLine[argsIdx+7:] // Skip ":args ("
						// Find matching closing paren
						depth := 1
						end := 0
						for j := 0; j < len(argsSection) && depth > 0; j++ {
							if argsSection[j] == '(' {
								depth++
							} else if argsSection[j] == ')' {
								depth--
							}
							end = j
						}
						argsStr := argsSection[:end]
						// Parse key-value pairs (preserves order)
						argRe := regexp.MustCompile(`:([a-z_]+)\s+("[^"]*"|[^\s:)]+)`)
						matches := argRe.FindAllStringSubmatch(argsStr, -1)
						for _, m := range matches {
							toolArgs = append(toolArgs, kvPair{m[1], strings.Trim(m[2], "\"")})
						}
					}
					remainingContent = content[1:]
				} else {
					remainingContent = content
				}
			}

			sb.WriteString(`<details class="llm-tool"><summary class="llm-tool-summary">`)
			sb.WriteString(`<span class="llm-tool-role">Tool Call</span>`)
			sb.WriteString(`<div class="llm-tool-call-line">`)
			if toolName != "" {
				sb.WriteString(`<span class="llm-tool-name">`)
				sb.WriteString(html.EscapeString(toolName))
				sb.WriteString(`</span>`)
				if len(toolArgs) > 0 {
					sb.WriteString(`<table class="llm-tool-args-table">`)
					for _, kv := range toolArgs {
						sb.WriteString(`<tr><td class="llm-tool-arg-key">`)
						sb.WriteString(html.EscapeString(kv.key))
						sb.WriteString(`</td><td class="llm-tool-arg-val">`)
						sb.WriteString(html.EscapeString(kv.val))
						sb.WriteString(`</td></tr>`)
					}
					sb.WriteString(`</table>`)
				}
			}
			sb.WriteString(`<span class="llm-tool-arrow">▸</span>`)
			sb.WriteString(`</div>`)
			sb.WriteString(`</summary><div class="llm-tool-content"><pre>`)
			sb.WriteString(html.EscapeString(strings.Join(remainingContent, "\n")))
			sb.WriteString("</pre></div></details>\n")
			continue
		}

		// Handle code blocks
		if strings.HasPrefix(strings.ToLower(trimmed), "#+begin_src") ||
			strings.HasPrefix(strings.ToLower(trimmed), "#+begin_example") {
			closeAllLists()
			collectingHeadingProps = false
			// Clear pending caption (not an image)
			pendingCaption = ""
			inCodeBlock = true
			codeBlockContent = nil
			// Extract language from #+begin_src LANG
			codeBlockLang = ""
			if strings.HasPrefix(strings.ToLower(trimmed), "#+begin_src") {
				parts := strings.Fields(trimmed)
				if len(parts) > 1 {
					codeBlockLang = strings.ToLower(parts[1])
				}
			}
			continue
		}
		if strings.HasPrefix(strings.ToLower(trimmed), "#+end_src") ||
			strings.HasPrefix(strings.ToLower(trimmed), "#+end_example") {
			inCodeBlock = false
			if codeBlockLang != "" {
				sb.WriteString(fmt.Sprintf("<pre><code class=\"language-%s\">", html.EscapeString(codeBlockLang)))
			} else {
				sb.WriteString("<pre><code>")
			}
			sb.WriteString(html.EscapeString(strings.Join(codeBlockContent, "\n")))
			sb.WriteString("</code></pre>\n")
			continue
		}
		if inCodeBlock {
			codeBlockContent = append(codeBlockContent, stripBlockEscapeComma(line))
			continue
		}

		// Handle #+begin_quote blocks - blockquotes
		if strings.HasPrefix(strings.ToLower(trimmed), "#+begin_quote") {
			closeAllLists()
			collectingHeadingProps = false
			// Clear pending caption (not an image)
			pendingCaption = ""
			var content []string
			for i++; i < len(lines); i++ {
				if strings.HasPrefix(strings.ToLower(strings.TrimSpace(lines[i])), "#+end_quote") {
					break
				}
				content = append(content, stripBlockEscapeComma(lines[i]))
			}
			sb.WriteString(`<blockquote class="org-quote">`)
			sb.WriteString(renderOrgToHTML(content, 0, noteID))
			sb.WriteString("</blockquote>\n")
			continue
		}

		// Handle #+begin_aside blocks - collapsible supplementary content
		if strings.HasPrefix(strings.ToLower(trimmed), "#+begin_aside") {
			closeAllLists()
			collectingHeadingProps = false
			// Extract optional title from #+begin_aside Title Here
			title := "Aside"
			if len(trimmed) > 13 { // len("#+begin_aside") = 13
				if t := strings.TrimSpace(trimmed[13:]); t != "" {
					title = t
				}
			}
			// Collect content, tracking nesting depth
			var content []string
			depth := 1
			for i++; i < len(lines) && depth > 0; i++ {
				lineLower := strings.ToLower(strings.TrimSpace(lines[i]))
				if strings.HasPrefix(lineLower, "#+begin_aside") {
					depth++
					content = append(content, stripBlockEscapeComma(lines[i]))
				} else if strings.HasPrefix(lineLower, "#+end_aside") {
					depth--
					if depth > 0 {
						content = append(content, stripBlockEscapeComma(lines[i]))
					}
				} else {
					content = append(content, stripBlockEscapeComma(lines[i]))
				}
			}
			i-- // Adjust for the loop increment
			sb.WriteString(`<details class="org-aside"><summary class="org-aside-summary">`)
			sb.WriteString(html.EscapeString(title))
			sb.WriteString(`</summary>`)
			sb.WriteString(`<div class="org-aside-content">`)
			// Recursively parse the aside content
			sb.WriteString(renderOrgToHTML(content, 0, noteID))
			sb.WriteString("</div></details>\n")
			continue
		}

		// Handle #+CAPTION: directive - capture caption for next image
		if strings.HasPrefix(strings.ToUpper(trimmed), "#+CAPTION:") {
			// Extract caption text after "#+CAPTION:"
			caption := strings.TrimSpace(trimmed[len("#+CAPTION:"):])
			// Store for next image
			if caption != "" {
				pendingCaption = caption
			}
			continue
		}

		// Skip other org-mode directives
		if strings.HasPrefix(trimmed, "#+") {
			// Clear pending caption if another directive is encountered
			pendingCaption = ""
			continue
		}

		// Handle property drawers
		if trimmed == ":PROPERTIES:" {
			inPropertyDrawer = true
			pendingProperties = nil // Reset for new drawer
			continue
		}
		if trimmed == ":END:" {
			inPropertyDrawer = false
			// Clear pending caption after property drawer (not an image)
			pendingCaption = ""
			// If we were collecting props for a heading, render them now
			if collectingHeadingProps && len(pendingProperties) > 0 {
				sb.WriteString(renderProperties(pendingProperties))
				pendingProperties = nil
			}
			collectingHeadingProps = false
			continue
		}
		if inPropertyDrawer {
			// Parse property line :KEY: value
			if strings.HasPrefix(trimmed, ":") && strings.Contains(trimmed[1:], ":") {
				idx := strings.Index(trimmed[1:], ":")
				key := trimmed[1 : idx+1]
				value := strings.TrimSpace(trimmed[idx+2:])

				// Extract ID for attachment resolution
				if strings.ToUpper(key) == "ID" {
					currentOrgID = value
				}

				// Store all properties
				pendingProperties = append(pendingProperties, PropertyKV{Key: key, Value: value})
				continue
			}
			// Line doesn't look like a property - drawer is malformed, close it
			// and fall through to process this line normally
			inPropertyDrawer = false
			if collectingHeadingProps && len(pendingProperties) > 0 {
				sb.WriteString(renderProperties(pendingProperties))
				pendingProperties = nil
			}
			collectingHeadingProps = false
		}

		// Handle raw HTML blocks (iframes, etc.) - pass through without escaping
		if strings.HasPrefix(trimmed, "<iframe") || strings.HasPrefix(trimmed, "<video") ||
			strings.HasPrefix(trimmed, "<audio") || strings.HasPrefix(trimmed, "<embed") {
			closeAllLists()
			// Clear pending caption (not an image)
			pendingCaption = ""
			// Collect the entire HTML block (might span multiple lines)
			htmlBlock := line
			tagName := ""
			if strings.HasPrefix(trimmed, "<iframe") {
				tagName = "iframe"
			} else if strings.HasPrefix(trimmed, "<video") {
				tagName = "video"
			} else if strings.HasPrefix(trimmed, "<audio") {
				tagName = "audio"
			} else if strings.HasPrefix(trimmed, "<embed") {
				tagName = "embed"
			}
			// If not self-closing, collect until closing tag
			if !strings.Contains(line, "/>") && !strings.Contains(line, "</"+tagName+">") {
				for i++; i < len(lines); i++ {
					htmlBlock += "\n" + lines[i]
					if strings.Contains(lines[i], "</"+tagName+">") || strings.Contains(lines[i], "/>") {
						break
					}
				}
			}
			sb.WriteString("<div class=\"html-embed\">" + htmlBlock + "</div>\n")
			continue
		}

		// Handle tables - collect all table rows first to detect headers
		if tableRowRe.MatchString(line) {
			closeAllLists()
			// Clear pending caption (not an image)
			pendingCaption = ""
			// Peek ahead to collect all table rows and detect header
			var tableRows []string
			var hasSeparator bool
			var separatorIdx int = -1
			var lastTableLine int = i

			// Collect current and remaining table rows
			for j := i; j < len(lines); j++ {
				if tableRowRe.MatchString(lines[j]) {
					tableRows = append(tableRows, lines[j])
					lastTableLine = j
					if tableSepRe.MatchString(lines[j]) && separatorIdx == -1 {
						hasSeparator = true
						separatorIdx = len(tableRows) - 1
					}
				} else {
					break
				}
			}

			// Render the table
			sb.WriteString(`<div class="org-table-wrapper"><table class="org-table">` + "\n")

			// If separator found, rows before it are headers
			for rowIdx, row := range tableRows {
				if tableSepRe.MatchString(row) {
					continue // skip separator rows
				}

				isHeader := hasSeparator && separatorIdx > 0 && rowIdx < separatorIdx
				cells := strings.Split(strings.Trim(strings.TrimSpace(row), "|"), "|")

				if isHeader {
					sb.WriteString("<tr class=\"org-table-header\">")
					for _, cell := range cells {
						sb.WriteString("<th>" + formatInline(strings.TrimSpace(cell)) + "</th>")
					}
				} else {
					sb.WriteString("<tr>")
					for _, cell := range cells {
						sb.WriteString("<td>" + formatInline(strings.TrimSpace(cell)) + "</td>")
					}
				}
				sb.WriteString("</tr>\n")
			}

			sb.WriteString("</table></div>\n")

			// Skip past the table rows we just processed
			i = lastTableLine
			continue
		}

		// Handle headings with folding
		if m := headingRe.FindStringSubmatch(line); m != nil {
			closeAllLists()
			// Clear pending caption (not an image)
			pendingCaption = ""
			level := len(m[1])
			if level > 6 {
				level = 6
			}
			// Strip org-mode tags like :ATTACH: from heading
			headingText := headingTagsRe.ReplaceAllString(m[2], "")

			// Check for TODO keyword
			var todoState, priority string
			if km := todoKeywordRe.FindStringSubmatch(headingText); km != nil {
				todoState = km[1]
				headingText = strings.TrimPrefix(headingText, km[0])
			}

			// Check for priority [#A], [#B], [#C]
			if pm := priorityRe.FindStringSubmatch(headingText); pm != nil {
				priority = pm[1]
				headingText = strings.TrimPrefix(headingText, pm[0])
			}

			// Close any open details at same or deeper level
			for len(headingStack) > 0 && headingStack[len(headingStack)-1] >= level {
				sb.WriteString("</details>\n")
				headingStack = headingStack[:len(headingStack)-1]
			}

			// Build heading content with TODO badge and priority
			// Calculate actual line number (1-indexed, including frontmatter)
			actualLine := i + 1 + lineOffset

			var headingContent strings.Builder
			if todoState != "" {
				todoClass := "org-todo"
				if todoState == "DONE" || todoState == "CANCELLED" {
					todoClass = "org-done"
				} else if todoState == "WAITING" {
					todoClass = "org-waiting"
				} else if todoState == "NEXT" || todoState == "STARTED" {
					todoClass = "org-next"
				} else if todoState == "DOING" {
					todoClass = "org-doing"
				}
				headingContent.WriteString(fmt.Sprintf(`<button type="button" class="%s" data-line="%d" data-note="%s" title="Toggle state">%s</button> `, todoClass, actualLine, noteID, todoState))
			}
			if priority != "" {
				headingContent.WriteString(fmt.Sprintf(`<span class="org-priority org-priority-%s">[#%s]</span> `, strings.ToLower(priority), priority))
			}
			headingContent.WriteString(formatInline(headingText))

			// Add done class to fold if completed
			foldClass := fmt.Sprintf("org-fold org-fold-%d", level)
			if todoState == "DONE" || todoState == "CANCELLED" {
				foldClass += " org-fold-done"
			}

			// Open new details for this heading (level 5+ starts closed)
			if level >= 5 {
				sb.WriteString(fmt.Sprintf(`<details class="%s" data-level="%d">`, foldClass, level))
			} else {
				sb.WriteString(fmt.Sprintf(`<details class="%s" data-level="%d" open>`, foldClass, level))
			}
			sb.WriteString(fmt.Sprintf(`<summary class="org-fold-summary"><h%d>%s</h%d></summary>`, level, headingContent.String(), level))
			sb.WriteString("\n")
			headingStack = append(headingStack, level)

			// Mark that we should collect properties for this heading
			collectingHeadingProps = true
			pendingProperties = nil
			continue
		}

		// Handle checkbox list items: - [ ] or - [X]
		if m := checkboxRe.FindStringSubmatch(line); m != nil {
			indent := len(m[1])
			checkState := m[3]
			content := m[4]

			isChecked := checkState == "X" || checkState == "x"
			isPartial := checkState == "-"

			// Calculate actual line number (1-indexed, including frontmatter)
			actualLine := i + 1 + lineOffset

			var checkboxHTML string
			if isChecked {
				checkboxHTML = fmt.Sprintf(`<button type="button" class="org-checkbox org-checkbox-checked" data-line="%d" data-note="%s" title="Toggle checkbox">☑</button>`, actualLine, noteID)
			} else if isPartial {
				checkboxHTML = fmt.Sprintf(`<button type="button" class="org-checkbox org-checkbox-partial" data-line="%d" data-note="%s" title="Toggle checkbox">◐</button>`, actualLine, noteID)
			} else {
				checkboxHTML = fmt.Sprintf(`<button type="button" class="org-checkbox" data-line="%d" data-note="%s" title="Toggle checkbox">☐</button>`, actualLine, noteID)
			}

			liClass := "org-checkbox-item"
			if isChecked {
				liClass += " org-checkbox-item-done"
			}

			formattedContent := checkboxHTML + formatInline(content)

			if len(listStack) == 0 {
				sb.WriteString(fmt.Sprintf(`<ul class="org-checklist">%s<li class="%s">%s`, "\n", liClass, formattedContent))
				listStack = append(listStack, indent)
			} else {
				lastIndent := listStack[len(listStack)-1]
				if indent > lastIndent {
					sb.WriteString(fmt.Sprintf(`%s<ul class="org-checklist">%s<li class="%s">%s`, "\n", "\n", liClass, formattedContent))
					listStack = append(listStack, indent)
				} else if indent < lastIndent {
					closeListsToLevel(indent + 1)
					if len(listStack) == 0 {
						sb.WriteString(fmt.Sprintf(`<ul class="org-checklist">%s<li class="%s">%s`, "\n", liClass, formattedContent))
						listStack = append(listStack, indent)
					} else if listStack[len(listStack)-1] == indent {
						sb.WriteString(fmt.Sprintf(`</li>%s<li class="%s">%s`, "\n", liClass, formattedContent))
					} else {
						sb.WriteString(fmt.Sprintf(`<ul class="org-checklist">%s<li class="%s">%s`, "\n", liClass, formattedContent))
						listStack = append(listStack, indent)
					}
				} else {
					sb.WriteString(fmt.Sprintf(`</li>%s<li class="%s">%s`, "\n", liClass, formattedContent))
				}
			}
			continue
		}

		// Handle unordered list items with nesting
		if m := listItemRe.FindStringSubmatch(line); m != nil {
			indent := len(m[1])
			content := m[3]

			if len(listStack) == 0 {
				// Start new list
				sb.WriteString("<ul>\n<li>" + formatInline(content))
				listStack = append(listStack, indent)
			} else {
				lastIndent := listStack[len(listStack)-1]
				if indent > lastIndent {
					// Nested list - start new ul inside current li
					sb.WriteString("\n<ul>\n<li>" + formatInline(content))
					listStack = append(listStack, indent)
				} else if indent < lastIndent {
					// Going back up - close lists until we reach this level or stack is empty
					closeListsToLevel(indent + 1)
					if len(listStack) == 0 {
						// Stack emptied - start fresh list at this indent
						sb.WriteString("<ul>\n<li>" + formatInline(content))
						listStack = append(listStack, indent)
					} else if listStack[len(listStack)-1] == indent {
						// We're at the right level
						sb.WriteString("</li>\n<li>" + formatInline(content))
					} else {
						// We need to start a new list at this level
						sb.WriteString("<ul>\n<li>" + formatInline(content))
						listStack = append(listStack, indent)
					}
				} else {
					// Same level - close previous li, start new one
					sb.WriteString("</li>\n<li>" + formatInline(content))
				}
			}
			continue
		}

		// Handle numbered lists (simplified - no nesting for now)
		if m := orderedListItemRe.FindStringSubmatch(line); m != nil {
			// Close unordered lists but keep ordered list open
			for len(listStack) > 0 {
				sb.WriteString("</li></ul>\n")
				listStack = listStack[:len(listStack)-1]
			}
			content := m[2]
			if inOrderedList {
				sb.WriteString("</li>\n<li>" + formatInline(content))
			} else {
				sb.WriteString("<ol>\n<li>" + formatInline(content))
				inOrderedList = true
			}
			continue
		}

		// Handle empty lines - they mark paragraph breaks
		if trimmed == "" {
			// Empty line might end a list if next non-empty line isn't a list item
			continue
		}

		// Any other content closes lists
		closeAllLists()

		// Handle attachment: lines specially (for various media types with org ID)
		if strings.HasPrefix(trimmed, "attachment:") && currentOrgID != "" && len(currentOrgID) > 2 {
			filePath := strings.TrimPrefix(trimmed, "attachment:")
			lower := strings.ToLower(filePath)
			idPrefix := currentOrgID[:2]
			idRest := currentOrgID[2:]
			attachPath := fmt.Sprintf("/.attach/%s/%s/%s", idPrefix, idRest, filePath)
			escapedPath := html.EscapeString(attachPath)
			escapedName := html.EscapeString(filepath.Base(filePath))

			// Check for images
			if strings.HasSuffix(lower, ".jpg") || strings.HasSuffix(lower, ".jpeg") ||
				strings.HasSuffix(lower, ".png") || strings.HasSuffix(lower, ".gif") ||
				strings.HasSuffix(lower, ".webp") || strings.HasSuffix(lower, ".svg") {
				// Use pending caption as alt text and visible caption if available
				altText := escapedName
				var captionText string
				if pendingCaption != "" {
					altText = html.EscapeString(pendingCaption)
					captionText = html.EscapeString(pendingCaption)
					pendingCaption = ""
				}
				if captionText != "" {
					// Wrap in a container with caption
					sb.WriteString(`<div class="org-image-wrapper">\n`)
					sb.WriteString(`  <img src="` + escapedPath + `" alt="` + altText + `" class="org-image org-attachment" data-caption="` + captionText + `">\n`)
					sb.WriteString(`  <span class="org-image-caption">` + captionText + `</span>\n`)
					sb.WriteString(`</div>\n`)
				} else {
					sb.WriteString(`<p><img src="` + escapedPath + `" alt="` + altText + `" class="org-image org-attachment"></p>` + "\n")
				}
				continue
			}
			// Check for videos
			if strings.HasSuffix(lower, ".mp4") || strings.HasSuffix(lower, ".webm") ||
				strings.HasSuffix(lower, ".mov") || strings.HasSuffix(lower, ".m4v") {
				sb.WriteString(`<p><video src="` + escapedPath + `" controls class="org-video org-attachment"></video></p>` + "\n")
				continue
			}
			// Check for audio
			if strings.HasSuffix(lower, ".mp3") || strings.HasSuffix(lower, ".wav") ||
				strings.HasSuffix(lower, ".ogg") || strings.HasSuffix(lower, ".m4a") {
				sb.WriteString(`<p><audio src="` + escapedPath + `" controls class="org-audio org-attachment"></audio></p>` + "\n")
				continue
			}
			// Check for PDF
			if strings.HasSuffix(lower, ".pdf") {
				sb.WriteString(`<div class="org-pdf-preview org-attachment"><iframe src="` + escapedPath + `" class="org-pdf-frame"></iframe><a href="` + escapedPath + `" class="org-pdf-link" target="_blank">` + escapedName + `</a></div>` + "\n")
				continue
			}
			// Other files - just link
			sb.WriteString(`<p><a href="` + escapedPath + `" class="org-attachment">` + escapedName + `</a></p>` + "\n")
			continue
		}

		// Handle standalone maps links - embed an interactive map
		if mapsUrlRe.MatchString(trimmed) {
			// Clear pending caption (not an image)
			pendingCaption = ""
			escapedUrl := html.EscapeString(trimmed)
			sb.WriteString(`<div class="maps-embed" data-maps-url="` + escapedUrl + `">`)
			sb.WriteString(`<div class="maps-iframe-container">`)
			sb.WriteString(`<div class="maps-loading">Loading map...</div>`)
			sb.WriteString(`</div>`)
			sb.WriteString(`<a href="` + escapedUrl + `" class="maps-link" target="_blank" rel="noopener">`)
			sb.WriteString(`<svg class="maps-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>`)
			sb.WriteString(`<span class="maps-text">Open in Google Maps</span>`)
			sb.WriteString(`<svg class="maps-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 17L17 7M17 7H7M17 7v10"/></svg>`)
			sb.WriteString(`</a>`)
			sb.WriteString("</div>\n")
			continue
		}

		// Handle standalone YouTube links - embed video
		if youtubeUrlRe.MatchString(trimmed) {
			// Clear pending caption (not an image)
			pendingCaption = ""
			matches := youtubeUrlRe.FindStringSubmatch(trimmed)
			videoID := matches[1]
			embedURL := "https://www.youtube.com/embed/" + videoID
			sb.WriteString(`<div class="youtube-embed">`)
			sb.WriteString(`<div class="youtube-iframe-container">`)
			sb.WriteString(`<iframe src="` + embedURL + `"`)
			sb.WriteString(` loading="lazy"`)
			sb.WriteString(` allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"`)
			sb.WriteString(` allowfullscreen`)
			sb.WriteString(`></iframe>`)
			sb.WriteString(`</div>`)
			sb.WriteString(`<a href="` + html.EscapeString(trimmed) + `" class="youtube-link" target="_blank" rel="noopener">`)
			sb.WriteString(`<svg class="youtube-icon" viewBox="0 0 24 24" fill="currentColor"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>`)
			sb.WriteString(`<span class="youtube-text">Watch on YouTube</span>`)
			sb.WriteString(`<svg class="youtube-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 17L17 7M17 7H7M17 7v10"/></svg>`)
			sb.WriteString(`</a>`)
			sb.WriteString("</div>\n")
			continue
		}

		// Regular paragraph - collect consecutive non-blank lines.
		// Ordinary newlines are soft wraps; a trailing \\ is an explicit break.
		paraFirstLine := i + 1 + lineOffset
		paragraphLines := []string{trimmed}

		// Look ahead to collect more lines until we hit a blank line or special content
		for i+1 < len(lines) {
			nextLine := lines[i+1]
			nextTrimmed := strings.TrimSpace(nextLine)

			// Stop at blank lines (paragraph break)
			if nextTrimmed == "" {
				break
			}
			// Stop at headings
			if strings.HasPrefix(nextTrimmed, "*") && len(nextTrimmed) > 1 && (nextTrimmed[1] == ' ' || nextTrimmed[1] == '*') {
				break
			}
			// Stop at list items
			if strings.HasPrefix(nextTrimmed, "- ") || strings.HasPrefix(nextTrimmed, "+ ") ||
				(len(nextTrimmed) > 2 && nextTrimmed[0] >= '0' && nextTrimmed[0] <= '9' && (nextTrimmed[1] == '.' || nextTrimmed[1] == ')')) {
				break
			}
			// Stop at org directives
			if strings.HasPrefix(nextTrimmed, "#") {
				break
			}
			// Stop at property drawers
			if nextTrimmed == ":PROPERTIES:" || nextTrimmed == ":END:" {
				break
			}
			// Stop at tables
			if strings.HasPrefix(nextTrimmed, "|") {
				break
			}
			// Stop at attachments
			if strings.HasPrefix(nextTrimmed, "attachment:") {
				break
			}
			// Stop at standalone file/attachment links (images etc. on their own line)
			if strings.HasPrefix(nextTrimmed, "[[file:") || strings.HasPrefix(nextTrimmed, "[[attachment:") {
				break
			}
			// Stop at YouTube links
			if youtubeUrlRe.MatchString(nextTrimmed) {
				break
			}
			// Stop at maps links
			if mapsUrlRe.MatchString(nextTrimmed) {
				break
			}

			// Continue the paragraph
			i++
			paragraphLines = append(paragraphLines, nextTrimmed)
		}

		// Format each source line while tracking explicit Org hard breaks.
		var formattedLines []string
		var hardBreaks []bool
		for _, pl := range paragraphLines {
			hardBreak := strings.HasSuffix(pl, `\\`)
			if hardBreak {
				pl = strings.TrimSpace(strings.TrimSuffix(pl, `\\`))
			}
			formattedLines = append(formattedLines, formatInline(pl))
			hardBreaks = append(hardBreaks, hardBreak)
		}

		joinInlineLines := func(lines []string, breaks []bool) string {
			var paragraph strings.Builder
			for lineIndex, line := range lines {
				if lineIndex > 0 {
					if breaks[lineIndex-1] {
						paragraph.WriteString("<br>")
					} else {
						paragraph.WriteString(" ")
					}
				}
				paragraph.WriteString(line)
			}
			return paragraph.String()
		}

		// Check if any line contains block-level elements (captioned images with wrappers)
		// or uncaptioned stand-alone images
		isBlockLine := func(line string) bool {
			t := strings.TrimSpace(line)
			return strings.HasPrefix(t, "<div") ||
				strings.Contains(t, "org-image-wrapper") ||
				strings.HasPrefix(t, "<img ") ||
				strings.HasPrefix(t, "<p><img ")
		}

		hasBlockContent := false
		for _, line := range formattedLines {
			if isBlockLine(line) {
				hasBlockContent = true
				break
			}
		}

		if !hasBlockContent {
			sb.WriteString(fmt.Sprintf(`<p data-line="%d">`, paraFirstLine) + joinInlineLines(formattedLines, hardBreaks) + "</p>\n")
		} else {
			// Mixed block/inline content: group consecutive inline lines in <p>, output block lines standalone
			var inlineGroup []string
			var inlineBreaks []bool
			flushInlines := func() {
				if len(inlineGroup) == 0 {
					return
				}
				sb.WriteString(fmt.Sprintf(`<p data-line="%d">`, paraFirstLine) + joinInlineLines(inlineGroup, inlineBreaks) + "</p>\n")
				inlineGroup = nil
				inlineBreaks = nil
			}
			for lineIndex, line := range formattedLines {
				if isBlockLine(line) {
					flushInlines()
					sb.WriteString(line + "\n")
				} else {
					inlineGroup = append(inlineGroup, line)
					inlineBreaks = append(inlineBreaks, hardBreaks[lineIndex])
				}
			}
			flushInlines()
		}
		// Clear pending caption after paragraph (already used by formatInline)
		pendingCaption = ""
	}

	closeAllLists()
	// Tables are now processed in one pass, no need to close here

	// Close any remaining open heading details
	for len(headingStack) > 0 {
		sb.WriteString("</details>\n")
		headingStack = headingStack[:len(headingStack)-1]
	}

	// Note: Attachment paths are now resolved inline by formatInline using currentOrgID
	// at the time each link is processed, so no global replacement needed.
	return sb.String()
}

// resolveAttachmentPath converts an attachment filename to a full path
// using the org ID. Returns empty string if orgID is invalid.
func resolveAttachmentPath(filePath, orgID string) string {
	if orgID == "" || len(orgID) < 3 {
		// Fallback: return with ATTACHMENT: prefix for later resolution
		return "ATTACHMENT:" + filePath
	}
	idPrefix := orgID[:2]
	idRest := orgID[2:]
	return fmt.Sprintf("/.attach/%s/%s/%s", idPrefix, idRest, filePath)
}

func formatInlineWithOrgID(text string, orgID string, pendingCaption string) (string, string) {
	// Make pendingCaption a local variable so closures can modify it
	var caption = pendingCaption
	// First, extract and replace org links with placeholders
	type linkInfo struct {
		original string
		html     string
	}
	var links []linkInfo

	// Helper to check if file is an image
	isImage := func(path string) bool {
		lower := strings.ToLower(path)
		return strings.HasSuffix(lower, ".jpg") || strings.HasSuffix(lower, ".jpeg") ||
			strings.HasSuffix(lower, ".png") || strings.HasSuffix(lower, ".gif") ||
			strings.HasSuffix(lower, ".webp") || strings.HasSuffix(lower, ".svg")
	}

	// Helper to check if file is a video
	isVideo := func(path string) bool {
		lower := strings.ToLower(path)
		return strings.HasSuffix(lower, ".mp4") || strings.HasSuffix(lower, ".webm") ||
			strings.HasSuffix(lower, ".mov") || strings.HasSuffix(lower, ".m4v")
	}

	// Helper to check if file is audio
	isAudio := func(path string) bool {
		lower := strings.ToLower(path)
		return strings.HasSuffix(lower, ".mp3") || strings.HasSuffix(lower, ".wav") ||
			strings.HasSuffix(lower, ".ogg") || strings.HasSuffix(lower, ".m4a") ||
			strings.HasSuffix(lower, ".webm")
	}

	// Helper to check if file is a PDF
	isPDF := func(path string) bool {
		return strings.HasSuffix(strings.ToLower(path), ".pdf")
	}

	text = linkRe.ReplaceAllStringFunc(text, func(m string) string {
		matches := linkRe.FindStringSubmatch(m)
		url := matches[1]
		label := matches[2]

		var htmlOut string

		// Handle file links to images and audio
		if strings.HasPrefix(url, "file:") {
			filePath := strings.TrimPrefix(url, "file:")
			if isImage(filePath) {
				alt := label
				if alt == "" {
					alt = filepath.Base(filePath)
				}
				// Use pending caption as alt text and visible caption if available
				var captionText string
				if caption != "" {
					alt = caption
					captionText = html.EscapeString(caption)
					caption = "" // Consume the caption
				}
				if captionText != "" {
					htmlOut = `<div class="org-image-wrapper"><img src="/` + html.EscapeString(filePath) + `" alt="` + html.EscapeString(alt) + `" class="org-image" data-caption="` + captionText + `"><span class="org-image-caption">` + captionText + `</span></div>`
				} else {
					htmlOut = `<p><img src="/` + html.EscapeString(filePath) + `" alt="` + html.EscapeString(alt) + `" class="org-image"></p>`
				}
			} else if isAudio(filePath) {
				htmlOut = `<audio src="/` + html.EscapeString(filePath) + `" controls class="org-audio"></audio>`
			} else if isVideo(filePath) {
				htmlOut = `<video src="/` + html.EscapeString(filePath) + `" controls class="org-video"></video>`
			}
		} else if strings.HasPrefix(url, "denote:") {
			// Handle denote: links - internal links to other notes
			noteId := strings.TrimPrefix(url, "denote:")
			if label == "" {
				label = noteId
			}
			htmlOut = `<a href="/note/` + html.EscapeString(noteId) + `" class="org-link-internal">` + html.EscapeString(label) + `</a>`
		} else if strings.HasPrefix(url, "attachment:") {
			// Handle attachment links - resolve path immediately using current org ID
			filePath := strings.TrimPrefix(url, "attachment:")
			resolvedPath := html.EscapeString(resolveAttachmentPath(filePath, orgID))
			escapedName := html.EscapeString(filepath.Base(filePath))
			if isImage(filePath) {
				alt := escapedName
				var captionText string
				if caption != "" {
					alt = html.EscapeString(caption)
					captionText = html.EscapeString(caption)
					caption = "" // Consume the caption
				}
				if captionText != "" {
					htmlOut = `<div class="org-image-wrapper"><img src="` + resolvedPath + `" alt="` + alt + `" class="org-image org-attachment" data-caption="` + captionText + `"><span class="org-image-caption">` + captionText + `</span></div>`
				} else {
					htmlOut = `<p><img src="` + resolvedPath + `" alt="` + alt + `" class="org-image org-attachment"></p>`
				}
			} else if isVideo(filePath) {
				htmlOut = `<video src="` + resolvedPath + `" controls class="org-video org-attachment"></video>`
			} else if isAudio(filePath) {
				htmlOut = `<audio src="` + resolvedPath + `" controls class="org-audio org-attachment"></audio>`
			} else if isPDF(filePath) {
				htmlOut = `<div class="org-pdf-preview org-attachment"><iframe src="` + resolvedPath + `" class="org-pdf-frame"></iframe><a href="` + resolvedPath + `" class="org-pdf-link" target="_blank">` + escapedName + `</a></div>`
			} else {
				htmlOut = `<a href="` + resolvedPath + `" class="org-attachment">` + escapedName + `</a>`
			}
		}

		if htmlOut == "" {
			if label == "" {
				label = url
			}
			htmlOut = `<a href="` + html.EscapeString(url) + `" target="_blank" rel="noopener">` + html.EscapeString(label) + `</a>`
		}

		placeholder := fmt.Sprintf("\x00LINK%d\x00", len(links))
		links = append(links, linkInfo{original: m, html: htmlOut})
		return placeholder
	})

	// Handle attachment: links (convert to images/video/audio if applicable)
	text = attachmentRe.ReplaceAllStringFunc(text, func(m string) string {
		matches := attachmentRe.FindStringSubmatch(m)
		filePath := matches[1]
		resolvedPath := html.EscapeString(resolveAttachmentPath(filePath, orgID))
		escapedName := html.EscapeString(filepath.Base(filePath))

		var htmlOut string
		if isImage(filePath) {
			alt := escapedName
			var captionText string
			if caption != "" {
				alt = html.EscapeString(caption)
				captionText = html.EscapeString(caption)
				caption = "" // Consume the caption
			}
			if captionText != "" {
				htmlOut = `<div class="org-image-wrapper"><img src="` + resolvedPath + `" alt="` + alt + `" class="org-image org-attachment" data-caption="` + captionText + `"><span class="org-image-caption">` + captionText + `</span></div>`
			} else {
				htmlOut = `<p><img src="` + resolvedPath + `" alt="` + alt + `" class="org-image org-attachment"></p>`
			}
		} else if isVideo(filePath) {
			htmlOut = `<video src="` + resolvedPath + `" controls class="org-video org-attachment"></video>`
		} else if isAudio(filePath) {
			htmlOut = `<audio src="` + resolvedPath + `" controls class="org-audio org-attachment"></audio>`
		} else if isPDF(filePath) {
			htmlOut = `<div class="org-pdf-preview org-attachment"><iframe src="` + resolvedPath + `" class="org-pdf-frame"></iframe><a href="` + resolvedPath + `" class="org-pdf-link" target="_blank">` + escapedName + `</a></div>`
		} else {
			htmlOut = `<a href="` + resolvedPath + `" class="org-attachment">` + escapedName + `</a>`
		}

		placeholder := fmt.Sprintf("\x00LINK%d\x00", len(links))
		links = append(links, linkInfo{original: m, html: htmlOut})
		return placeholder
	})

	// Handle raw URLs (before escaping)
	text = rawUrlRe.ReplaceAllStringFunc(text, func(m string) string {
		// Check if it's an image URL with a pending caption
		var htmlOut string
		if isImage(m) && caption != "" {
			// Render as captioned image
			captionText := html.EscapeString(caption)
			htmlOut = `<div class="org-image-wrapper"><img src="` + html.EscapeString(m) + `" alt="` + captionText + `" class="org-image" data-caption="` + captionText + `"><span class="org-image-caption">` + captionText + `</span></div>`
			caption = "" // Consume the caption
		} else if isImage(m) {
			// Render as image without caption
			htmlOut = `<p><img src="` + html.EscapeString(m) + `" alt="` + html.EscapeString(filepath.Base(m)) + `" class="org-image"></p>`
		} else {
			htmlOut = `<a href="` + html.EscapeString(m) + `" target="_blank" rel="noopener">` + html.EscapeString(m) + `</a>`
		}
		placeholder := fmt.Sprintf("\x00LINK%d\x00", len(links))
		links = append(links, linkInfo{original: m, html: htmlOut})
		return placeholder
	})

	// Apply emphasis formatting BEFORE HTML escaping
	// Org-mode emphasis uses boundary detection: markers must be at word boundaries
	// Capture groups: $1=pre-boundary, $2=full markup, $3=content, $4=post-boundary
	// Process code/verbatim FIRST to protect their content from other formatting

	// Code: ~text~ - content not processed for other markup, escape content
	var codeBlocks []string
	text = codeRe.ReplaceAllStringFunc(text, func(m string) string {
		matches := codeRe.FindStringSubmatch(m)
		if len(matches) < 5 {
			return m
		}
		placeholder := fmt.Sprintf("\x00CODE%d\x00", len(codeBlocks))
		codeBlocks = append(codeBlocks, html.EscapeString(matches[1])+"<code>"+html.EscapeString(matches[3])+"</code>"+html.EscapeString(matches[4]))
		return placeholder
	})

	// Verbatim: =text= - content not processed for other markup, escape content
	var verbatimBlocks []string
	text = verbatimRe.ReplaceAllStringFunc(text, func(m string) string {
		matches := verbatimRe.FindStringSubmatch(m)
		if len(matches) < 5 {
			return m
		}
		placeholder := fmt.Sprintf("\x00VERB%d\x00", len(verbatimBlocks))
		verbatimBlocks = append(verbatimBlocks, html.EscapeString(matches[1])+"<code>"+html.EscapeString(matches[3])+"</code>"+html.EscapeString(matches[4]))
		return placeholder
	})

	// Bold: *text* - escape content
	var boldBlocks []string
	text = boldRe.ReplaceAllStringFunc(text, func(m string) string {
		matches := boldRe.FindStringSubmatch(m)
		if len(matches) < 5 {
			return m
		}
		placeholder := fmt.Sprintf("\x00BOLD%d\x00", len(boldBlocks))
		boldBlocks = append(boldBlocks, html.EscapeString(matches[1])+"<strong>"+html.EscapeString(matches[3])+"</strong>"+html.EscapeString(matches[4]))
		return placeholder
	})

	// Italic: /text/ - escape content
	var italicBlocks []string
	text = italicRe.ReplaceAllStringFunc(text, func(m string) string {
		matches := italicRe.FindStringSubmatch(m)
		if len(matches) < 5 {
			return m
		}
		placeholder := fmt.Sprintf("\x00ITAL%d\x00", len(italicBlocks))
		italicBlocks = append(italicBlocks, html.EscapeString(matches[1])+"<em>"+html.EscapeString(matches[3])+"</em>"+html.EscapeString(matches[4]))
		return placeholder
	})

	// Underline: _text_ - escape content
	var underlineBlocks []string
	text = underlineRe.ReplaceAllStringFunc(text, func(m string) string {
		matches := underlineRe.FindStringSubmatch(m)
		if len(matches) < 5 {
			return m
		}
		placeholder := fmt.Sprintf("\x00UNDR%d\x00", len(underlineBlocks))
		underlineBlocks = append(underlineBlocks, html.EscapeString(matches[1])+"<u>"+html.EscapeString(matches[3])+"</u>"+html.EscapeString(matches[4]))
		return placeholder
	})

	// Strikethrough: +text+ - escape content
	var strikeBlocks []string
	text = strikeRe.ReplaceAllStringFunc(text, func(m string) string {
		matches := strikeRe.FindStringSubmatch(m)
		if len(matches) < 5 {
			return m
		}
		placeholder := fmt.Sprintf("\x00STRK%d\x00", len(strikeBlocks))
		strikeBlocks = append(strikeBlocks, html.EscapeString(matches[1])+"<s>"+html.EscapeString(matches[3])+"</s>"+html.EscapeString(matches[4]))
		return placeholder
	})

	// Now escape the remaining text (not in emphasis blocks)
	text = html.EscapeString(text)

	// Restore all emphasis blocks
	for i, block := range codeBlocks {
		placeholder := fmt.Sprintf("\x00CODE%d\x00", i)
		text = strings.Replace(text, html.EscapeString(placeholder), block, 1)
	}
	for i, block := range verbatimBlocks {
		placeholder := fmt.Sprintf("\x00VERB%d\x00", i)
		text = strings.Replace(text, html.EscapeString(placeholder), block, 1)
	}
	for i, block := range boldBlocks {
		placeholder := fmt.Sprintf("\x00BOLD%d\x00", i)
		text = strings.Replace(text, html.EscapeString(placeholder), block, 1)
	}
	for i, block := range italicBlocks {
		placeholder := fmt.Sprintf("\x00ITAL%d\x00", i)
		text = strings.Replace(text, html.EscapeString(placeholder), block, 1)
	}
	for i, block := range underlineBlocks {
		placeholder := fmt.Sprintf("\x00UNDR%d\x00", i)
		text = strings.Replace(text, html.EscapeString(placeholder), block, 1)
	}
	for i, block := range strikeBlocks {
		placeholder := fmt.Sprintf("\x00STRK%d\x00", i)
		text = strings.Replace(text, html.EscapeString(placeholder), block, 1)
	}

	// Restore links from placeholders (after formatting to avoid mangling HTML)
	for i, link := range links {
		placeholder := fmt.Sprintf("\x00LINK%d\x00", i)
		text = strings.Replace(text, html.EscapeString(placeholder), link.html, 1)
	}

	// Wrap active timestamps <YYYY-MM-DD Day> or <YYYY-MM-DD Day HH:MM> in badge spans
	// Output structured badge with date/day/time sub-spans, no brackets
	activeTsRe := regexp.MustCompile(`&lt;(\d{4}-\d{2}-\d{2})\s+(\w{3})(?:\s+(\d{2}:\d{2}))?&gt;`)
	text = activeTsRe.ReplaceAllStringFunc(text, func(m string) string {
		matches := activeTsRe.FindStringSubmatch(m)
		if len(matches) < 3 {
			return m
		}
		dateStr := matches[1]
		dayStr := matches[2]
		timeStr := ""
		if len(matches) > 3 && matches[3] != "" {
			timeStr = fmt.Sprintf(` <span class="org-ts-time">%s</span>`, matches[3])
		}
		ts := dateStr + " " + dayStr
		if timeStr != "" {
			ts += " " + matches[3]
		}
		return fmt.Sprintf(`<span class="org-active-timestamp" data-timestamp="%s"><span class="org-ts-date">%s</span> <span class="org-ts-day">%s</span>%s</span>`, ts, dateStr, dayStr, timeStr)
	})

	return text, caption
}

// test build
