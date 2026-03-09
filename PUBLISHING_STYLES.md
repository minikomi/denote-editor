# Publishing Site Styles Guide

This guide explains how to customize and update the styling for published static sites.

## Site-Specific CSS Files

Each site has its own CSS file in `srv/static/css/`:

| Site | CSS File | Purpose |
|------|----------|---------|
| poyo.co | `site-poyo.css` | Dark theme, monospace feel |
| jitensha.coffee | `site-jitensha.css` | Clean white theme, modern sans-serif |

## How to Update Styles

### 1. Edit the CSS file

```bash
# For jitensha.coffee
vim srv/static/css/site-jitensha.css

# For poyo.co  
vim srv/static/css/site-poyo.css
```

### 2. Available CSS Variables

The site CSS files use these common variables:

```css
:root {
    --bg-color:        #ffffff;      /* Page background */
    --text-color:      #1a1a1a;      /* Main text */
    --accent-color:    #2563eb;      /* Links, tags, highlights */
    --card-bg:         #ffffff;      /* Card backgrounds */
    --border-color:    #e5e7eb;      /* Borders */
}
```

### 3. Common Style Targets

```css
/* Page background and font */
body {
    background-color: var(--bg-color);
    color: var(--text-color);
    font-family: 'Your Font', sans-serif;
}

/* Header */
.app-header {
    background-color: var(--card-bg);
    border-bottom: 1px solid var(--border-color);
}

/* Article cards */
.note-card {
    background-color: var(--card-bg);
    border: 1px solid var(--border-color);
}

/* Tags */
.note-tag {
    background-color: var(--accent-color);
    color: #fff;
    border-radius: 6px;
}
```

## Republishing After Changes

### Single Site

```bash
cd /home/exedev/denote-web

# Publish jitensha.coffee
./publish-notes -out ./jitensha-published -site jitensha.coffee
rsync -av --delete ./jitensha-published/ ~/jitensha-published/

# Publish poyo.co
./publish-notes -out ./published -site poyo.co
rsync -av --delete ./published/ ~/published/
```

### Both Sites

```bash
cd /home/exedev/denote-web
./republish-all.sh
```

## Restarting Servers (If Needed)

The static servers should pick up changes automatically, but if you need to restart:

```bash
# Restart jitensha.coffee (port 8768)
pkill -f "busybox httpd.*8768"
nohup busybox httpd -f -p 8768 -h ~/jitensha-published > /tmp/jitensha-server.log 2>&1 &

# Restart poyo.co (port 8767)
pkill -f "busybox httpd.*8767"
nohup busybox httpd -f -p 8767 -h ~/published > /tmp/poyo-server.log 2>&1 &
```

## Accessing the Sites

| Site | URL |
|------|-----|
| poyo.co | https://denote.exe.xyz:8767/ |
| jitensha.coffee | https://denote.exe.xyz:8768/ |
| Local (poyo.co) | http://localhost:8767/ |
| Local (jitensha.coffee) | http://localhost:8768/ |

## Browser Caching

If you don't see changes, try:

- **Hard refresh**: `Ctrl+Shift+R` (Linux/Windows) or `Cmd+Shift+R` (Mac)
- **Incognito mode**: Open URL in private/incognito window

## Git Workflow

After updating styles:

```bash
git add srv/static/css/site-*.css
git commit -m "Describe your style changes"
```

## Favicons

Each site also has its own favicon:

| Site | File |
|------|------|
| poyo.co | `srv/static/favicon-poyo.svg` |
| jitensha.coffee | `srv/static/favicon-jitensha.svg` |

Edit the SVG file and republish to update favicons.
