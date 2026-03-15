# Example Notes

This folder contains example Denote-formatted notes that demonstrate the features of Denote Web.

## Using These Examples

To view these notes in the Denote Web application, copy them to your notes directory:

```bash
# Copy all example notes
cp example-notes/*.org ~/org/notes/

# Or copy just the features guide
cp example-notes/20260315T085613--denote-web-features-guide__example_guide_documentation.org ~/org/notes/

# Reload the notes cache
curl -X POST http://localhost:8000/api/reload
```

Then visit http://localhost:8000/ to see the example notes.

## Files

- `20260315T085613--denote-web-features-guide__example_guide_documentation.org` - Complete feature guide demonstrating all syntax and features

## Notes

These examples use the `example`, `guide`, and `documentation` tags. Feel free to edit them or remove them from your production notes directory.
