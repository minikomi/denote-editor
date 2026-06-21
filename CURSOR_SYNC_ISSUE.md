# Cursor Sync Issue with Long Strings in Src Blocks

## Problem Description

When editing an org-mode note containing a `#+begin_src` block with a very long string on one line, the cursor caret gets out of sync on any lines below it. This is particularly noticeable on mobile devices.

## Reproduction Steps

1. Create a note with a src block containing a long string:
   ```
   #+begin_src
   aaaaaaa w w w w w w. w w w w w. w w w w w. w w w w w w. w w w w w w w. w w w w w w w. w w w w w
   #+end_src
   ```

2. Add content below the block
3. Try to click on the lines below the long string

## Root Cause Analysis

### Current Architecture

The editor uses a "overlay" pattern:
- A transparent `<textarea>` for text input (z-index: 2)
- An HTML `<div>` overlay for syntax highlighting (z-index: 1)
- Both have `pointer-events: none` on the overlay, allowing clicks to pass through to the textarea

### The Issue

With `white-space: pre-wrap`, long lines wrap across multiple visual lines. The browser:

1. **Wraps the textarea content** - The native textarea renders long lines wrapped
2. **Positions the caret** based on its internal wrapped layout
3. **Calculates click positions** based on the wrapped layout

However, the overlay's HTML structure:
- Renders each logical line as a separate `<div class="line">`
- Each line has `min-height: calc(15px * 1.7)` (25.5px)
- Does not account for the extra vertical space consumed by wrapped long lines

### Visual Mismatch

For a long line that wraps 3 times:
- **Textarea**: Uses ~76.5px of vertical space (3 visual lines × 25.5px)
- **Overlay**: Uses only 25.5px (1 logical line div)

This causes:
- Cursor caret to appear misaligned with the overlay content
- Clicking on content below long lines positions cursor incorrectly
- Scrolling can feel "off" as the scroll heights don't match perfectly

## Browser-Specific Behavior

- **Safari/iOS**: Most pronounced due to different text rendering and wrapping algorithm
- **Chrome/Firefox**: Better alignment but still visible with very long lines

## Possible Solutions

### 1. Use `white-space: pre` (No Wrapping)
**Pros:**
- Perfect 1:1 alignment between textarea and overlay
- Simple implementation
- Consistent cursor positioning

**Cons:**
- Requires horizontal scrolling for long lines
- User preference is for wrapped text on mobile
- Affects all content, not just src blocks

### 2. Custom Click Handler on Overlay
**Pros:**
- Can position cursor exactly where user clicks
- Doesn't change wrapping behavior

**Cons:**
- Requires measuring character widths accurately
- Must account for different font rendering on different browsers
- Complex to handle edge cases (selections, drags, etc.)
- Would need to completely reimplement all cursor/selection logic

### 3. Hybrid Approach - Conditional Wrapping
**Pros:**
- Could allow wrapping for some content (regular text)
- Use pre-wrap for src blocks, pre for others

**Cons:**
- Different behaviors for different content types
- More complex to implement
- Inconsistent user experience

### 4. Completely Replace Overlay Architecture
**Pros:**
- Full control over rendering and cursor positioning
- Could use a canvas or completely different approach

**Cons:**
- Massive rewrite
- Loss of native text input behaviors (IME, accessibility, etc.)
- High development cost and risk

## Current State

The editor currently has:
- `white-space: pre-wrap` enabled
- `word-wrap: break-word` and `overflow-wrap: anywhere`
- An attempted custom click handler (imperfect)
- Line-height: 1.7 (25.5px at 15px font size)

## Technical Details

### Files Involved
- `/home/exedev/denote-web/srv/static/css/edit.css` - Editor styling
- `/home/exedev/denote-web/srv/static/js/edit.js` - Editor JavaScript
- `/home/exedev/denote-web/srv/templates/edit.html` - Editor template

### Key CSS Properties

```css
.editor-textarea {
    white-space: pre-wrap;
    word-wrap: break-word;
    overflow-wrap: anywhere;
    word-break: break-word;
    line-break: anywhere;
    z-index: 2;
}

.editor-overlay {
    white-space: pre-wrap;
    word-wrap: break-word;
    overflow-wrap: anywhere;
    word-break: break-word;
    line-break: anywhere;
    z-index: 1;
}

.editor-overlay .line {
    display: block;
    min-height: calc(15px * 1.7);
}
```

## Conclusion

This is a fundamental limitation of the overlay-based editor architecture when combined with `white-space: pre-wrap`. The browser's native text layout (including wrapping) cannot be perfectly replicated in the overlay HTML structure, leading to cursor misalignment.

The most practical solution would be to use `white-space: pre` (no wrapping), but this was declined due to user preference for wrapped text. A complete architectural redesign would be required to have both wrapping and perfect cursor alignment.

---
Generated: 2026-03-24
Test note: `notes/20260324T203329--src-test.org`
