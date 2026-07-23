package srv

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHeroImageSrc(t *testing.T) {
	tests := []struct {
		name string
		path string
		want string
	}{
		{
			name: "leading slash image path",
			path: "/images/photo.jpg",
			want: "/images/photo.jpg",
		},
		{
			name: "relative image path",
			path: "images/photo.jpg",
			want: "/images/photo.jpg",
		},
		{
			name: "maps url is not image",
			path: "https://maps.app.goo.gl/example",
			want: "",
		},
		{
			name: "external image url",
			path: "https://example.com/photo.webp?size=large",
			want: "https://example.com/photo.webp?size=large",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := heroImageSrc(tt.path); got != tt.want {
				t.Fatalf("heroImageSrc(%q) = %q, want %q", tt.path, got, tt.want)
			}
		})
	}
}

func TestHeroImageSrcForNotes(t *testing.T) {
	notesDir := t.TempDir()
	if err := os.Mkdir(filepath.Join(notesDir, "images"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(notesDir, "images", "photo.jpg"), []byte("image"), 0644); err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name string
		path string
		want string
	}{
		{
			name: "existing relative image path",
			path: "images/photo.jpg",
			want: "/images/photo.jpg",
		},
		{
			name: "missing relative image path",
			path: "images/missing.jpg",
			want: "",
		},
		{
			name: "external image url",
			path: "https://example.com/photo.webp",
			want: "https://example.com/photo.webp",
		},
		{
			name: "maps url is still rejected",
			path: "https://maps.app.goo.gl/example",
			want: "",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := heroImageSrcForNotes(notesDir, tt.path); got != tt.want {
				t.Fatalf("heroImageSrcForNotes(%q) = %q, want %q", tt.path, got, tt.want)
			}
		})
	}
}

func TestHasTag(t *testing.T) {
	if !hasTag([]string{"bookmark", "Location"}, "location") {
		t.Fatal("expected case-insensitive location tag match")
	}
	if hasTag([]string{"bookmark", "place"}, "location") {
		t.Fatal("did not expect location tag match")
	}
}

func TestFinalizeTempAttachmentLinksMovesImagesAndAudio(t *testing.T) {
	notesDir := t.TempDir()
	if err := os.Mkdir(filepath.Join(notesDir, "tmp-photos"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(notesDir, "tmp-audio"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(notesDir, "tmp-photos", "photo.jpg"), []byte("image"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(notesDir, "tmp-audio", "recording.webm"), []byte("audio"), 0644); err != nil {
		t.Fatal(err)
	}

	s := &Server{NotesDir: notesDir}
	body := "[[file:tmp-photos/photo.jpg]]\n[[file:tmp-audio/recording.webm]]"
	got := s.finalizeTempAttachmentLinks(body)
	want := "[[file:images/photo.jpg]]\n[[file:audio/recording.webm]]"
	if got != want {
		t.Fatalf("finalizeTempAttachmentLinks() = %q, want %q", got, want)
	}

	for _, path := range []string{
		filepath.Join(notesDir, "images", "photo.jpg"),
		filepath.Join(notesDir, "audio", "recording.webm"),
	} {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("expected finalized attachment at %s: %v", path, err)
		}
	}
}

func TestFinalizeTempAttachmentLinksRewritesAlreadyMovedFiles(t *testing.T) {
	notesDir := t.TempDir()
	if err := os.Mkdir(filepath.Join(notesDir, "images"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(notesDir, "images", "photo.jpg"), []byte("image"), 0644); err != nil {
		t.Fatal(err)
	}

	s := &Server{NotesDir: notesDir}
	got := s.finalizeTempAttachmentLinks("[[file:tmp-photos/photo.jpg]]")
	if got != "[[file:images/photo.jpg]]" {
		t.Fatalf("finalizeTempAttachmentLinks() = %q", got)
	}
}

func TestFinalizeTempAttachmentLinksRecoversFinalLinkWithTempFile(t *testing.T) {
	notesDir := t.TempDir()
	if err := os.Mkdir(filepath.Join(notesDir, "tmp-photos"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(notesDir, "tmp-photos", "stranded.jpg"), []byte("image"), 0644); err != nil {
		t.Fatal(err)
	}

	s := &Server{NotesDir: notesDir}
	body := "[[file:images/stranded.jpg]]"
	if got := s.finalizeTempAttachmentLinks(body); got != body {
		t.Fatalf("finalizeTempAttachmentLinks() = %q, want %q", got, body)
	}
	if _, err := os.Stat(filepath.Join(notesDir, "images", "stranded.jpg")); err != nil {
		t.Fatalf("expected stranded image to be recovered: %v", err)
	}
	if _, err := os.Stat(filepath.Join(notesDir, "tmp-photos", "stranded.jpg")); !os.IsNotExist(err) {
		t.Fatalf("expected temp image to be moved, stat error = %v", err)
	}
}

func TestFinalizeTempAttachmentLinksIgnoresNestedTempPaths(t *testing.T) {
	s := &Server{NotesDir: t.TempDir()}
	body := "[[file:tmp-photos/../photo.jpg]]"
	if got := s.finalizeTempAttachmentLinks(body); got != body {
		t.Fatalf("finalizeTempAttachmentLinks() = %q, want %q", got, body)
	}
}

func TestFinalizeTempAttachmentPathHeroImage(t *testing.T) {
	notesDir := t.TempDir()
	if err := os.Mkdir(filepath.Join(notesDir, "tmp-photos"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(notesDir, "tmp-photos", "hero.jpg"), []byte("image"), 0644); err != nil {
		t.Fatal(err)
	}

	s := &Server{NotesDir: notesDir}
	got := s.finalizeTempAttachmentPath(" tmp-photos/hero.jpg ")
	if got != "images/hero.jpg" {
		t.Fatalf("finalizeTempAttachmentPath() = %q", got)
	}
	if strings.Contains(got, "tmp-photos") {
		t.Fatalf("hero image path still points at temp path: %q", got)
	}
}

func TestLoadKagiAPIKeyFromAuthinfo(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, ".authinfo")
	content := strings.Join([]string{
		"machine api.openrouter.ai login apikey password openrouter-key",
		"# machine kagi.com login apikey password old-key",
		"machine kagi.com login apikey password new-kagi-key",
	}, "\n")
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}

	if got := loadKagiAPIKeyFromAuthinfo(path); got != "new-kagi-key" {
		t.Fatalf("loadKagiAPIKeyFromAuthinfo() = %q, want new-kagi-key", got)
	}
}
