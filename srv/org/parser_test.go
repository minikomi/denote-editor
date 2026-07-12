package org

import (
	"strings"
	"testing"
)

func TestParagraphLineBreaks(t *testing.T) {
	t.Run("ordinary newlines are soft wraps", func(t *testing.T) {
		result := renderOrgToHTML([]string{
			"first wrapped line",
			"continues on the next line",
		}, 0, "test")

		if !strings.Contains(result, "first wrapped line continues on the next line") {
			t.Fatalf("expected lines joined with a space, got: %s", result)
		}
		if strings.Contains(result, "<br>") {
			t.Fatalf("did not expect a hard break, got: %s", result)
		}
	})

	t.Run("trailing backslashes create a hard break", func(t *testing.T) {
		result := renderOrgToHTML([]string{
			`first line\\`,
			"second line",
		}, 0, "test")

		if !strings.Contains(result, "first line<br>second line") {
			t.Fatalf("expected an explicit hard break, got: %s", result)
		}
	})
}

func TestEmphasis(t *testing.T) {
	tests := []struct {
		name     string
		input    string
		contains []string
		excludes []string
	}{
		{
			name:     "bold",
			input:    "This is *bold* text.",
			contains: []string{"<strong>bold</strong>"},
		},
		{
			name:     "italic",
			input:    "This is /italic/ text.",
			contains: []string{"<em>italic</em>"},
		},
		{
			name:     "underline",
			input:    "This is _underlined_ text.",
			contains: []string{"<u>underlined</u>"},
		},
		{
			name:     "strikethrough",
			input:    "This is +deleted+ text.",
			contains: []string{"<s>deleted</s>"},
		},
		{
			name:     "code",
			input:    "This is ~code~ text.",
			contains: []string{"<code>code</code>"},
		},
		{
			name:     "verbatim",
			input:    "This is =verbatim= text.",
			contains: []string{"<code>verbatim</code>"},
		},
		{
			name:     "no italic in path",
			input:    "path/to/file",
			excludes: []string{"<em>"},
		},
		{
			name:     "no underline in snake_case",
			input:    "snake_case_var",
			excludes: []string{"<u>"},
		},
		{
			name:     "no bold in math",
			input:    "2*3*4",
			excludes: []string{"<strong>"},
		},
		{
			name:     "code protects slash",
			input:    "the ~user/variable~ has slash",
			contains: []string{"<code>user/variable</code>"},
			excludes: []string{"<em>"},
		},
		{
			name:     "verbatim protects slash",
			input:    "the =path/to/file= has slash",
			contains: []string{"<code>path/to/file</code>"},
			excludes: []string{"<em>"},
		},
		{
			name:     "italic in parens",
			input:    "(/italic/)",
			contains: []string{"<em>italic</em>"},
		},
		{
			name:     "multi word bold",
			input:    "*multi word bold* here",
			contains: []string{"<strong>multi word bold</strong>"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			// Wrap in lines array for renderOrgToHTML
			lines := strings.Split(tc.input, "\n")
			result := renderOrgToHTML(lines, 0, "test")
			for _, s := range tc.contains {
				if !strings.Contains(result, s) {
					t.Errorf("expected %q in output, got: %s", s, result)
				}
			}
			for _, s := range tc.excludes {
				if strings.Contains(result, s) {
					t.Errorf("did not expect %q in output, got: %s", s, result)
				}
			}
		})
	}
}

func TestEmphasisOrgSpec(t *testing.T) {
	// From org spec: this should not be italicized all the way through
	// because the /variable contains a / that stops emphasis
	input := `/One may expect this whole sentence to be italicized, but the
following ~user/?variable~ contains =/= character, which effectively
stops emphasis there./`

	lines := strings.Split(input, "\n")
	result := renderOrgToHTML(lines, 0, "test")

	// The code block should be preserved
	if !strings.Contains(result, "<code>user/?variable</code>") {
		t.Errorf("expected code block to be preserved, got: %s", result)
	}

	// The verbatim /= should be preserved
	if !strings.Contains(result, "<code>/</code>") {
		t.Errorf("expected verbatim / to be preserved, got: %s", result)
	}
}

func TestEmphasisBoundaries(t *testing.T) {
	tests := []struct {
		name     string
		input    string
		contains []string
		excludes []string
	}{
		{
			name:     "bold after hyphen",
			input:    "foo-*bar*-baz",
			contains: []string{"<strong>bar</strong>"},
		},
		{
			name:     "italic after quote",
			input:    `"/italic/"`,
			contains: []string{"<em>italic</em>"},
		},
		{
			name:     "no bold adjacent to letters",
			input:    "foo*bar*baz",
			excludes: []string{"<strong>"},
		},
		{
			name:     "bold at line start",
			input:    "*bold* at start",
			contains: []string{"<strong>bold</strong>"},
		},
		{
			name:     "bold at line end",
			input:    "at end *bold*",
			contains: []string{"<strong>bold</strong>"},
		},
		{
			name:     "no italic with space at border",
			input:    "/ not italic /",
			excludes: []string{"<em>"},
		},
		{
			name:     "single char italic",
			input:    "/a/ single",
			contains: []string{"<em>a</em>"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			lines := strings.Split(tc.input, "\n")
			result := renderOrgToHTML(lines, 0, "test")
			for _, s := range tc.contains {
				if !strings.Contains(result, s) {
					t.Errorf("expected %q in output, got: %s", s, result)
				}
			}
			for _, s := range tc.excludes {
				if strings.Contains(result, s) {
					t.Errorf("did not expect %q in output, got: %s", s, result)
				}
			}
		})
	}
}

// Test that code markers work correctly - the marker character cannot appear in content
// So ~/target~ becomes <code>/target</code> (the opening ~ is the marker)
// To include ~ in code, user would need to use zero-width space escape: ~​~/target​~
func TestCodeWithTilde(t *testing.T) {
	input := "Into ~/target~"
	lines := strings.Split(input, "\n")
	result := renderOrgToHTML(lines, 0, "test")

	// Per org-mode spec, ~/target~ means: marker ~ + content /target + marker ~
	// The content cannot contain the marker character
	if !strings.Contains(result, "<code>/target</code>") {
		t.Errorf("expected <code>/target</code>, got: %s", result)
	}
}
