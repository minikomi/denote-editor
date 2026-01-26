// Command Palette
const palette = document.getElementById('command-palette');
const paletteOverlay = document.getElementById('palette-overlay');
const paletteInput = document.getElementById('palette-input');
const paletteResults = document.getElementById('palette-results');

let paletteOpen = false;
let selectedIndex = 0;

function openPalette() {
    palette.classList.add('open');
    paletteOverlay.classList.add('open');
    paletteInput.value = '';
    paletteInput.focus();
    paletteOpen = true;
    renderPaletteResults('');
}

function closePalette() {
    palette.classList.remove('open');
    paletteOverlay.classList.remove('open');
    paletteOpen = false;
    selectedIndex = 0;
}

function renderPaletteResults(query) {
    if (typeof notes === 'undefined') return;
    
    const q = query.toLowerCase();
    const filtered = notes.filter(n => 
        n.Title.toLowerCase().includes(q) || 
        (n.Tags && n.Tags.some(t => t.toLowerCase().includes(q))) ||
        n.RawContent.toLowerCase().includes(q)
    ).slice(0, 10);
    
    paletteResults.innerHTML = filtered.map((n, i) => `
        <div class="command-item ${i === selectedIndex ? 'selected' : ''}" data-href="/note/${n.Identifier}">
            <span class="command-item-title">${escapeHtml(n.Title)}</span>
            <span class="command-item-hint">${n.DateStr}</span>
        </div>
    `).join('') || '<div style="padding: 16px; color: var(--text-muted);">No results</div>';
    
    // Add click handlers
    paletteResults.querySelectorAll('.command-item').forEach(item => {
        item.addEventListener('click', () => {
            window.location.href = item.dataset.href;
        });
    });
}

if (paletteInput) {
    paletteInput.addEventListener('input', (e) => {
        selectedIndex = 0;
        renderPaletteResults(e.target.value);
    });
    
    paletteInput.addEventListener('keydown', (e) => {
        const items = paletteResults.querySelectorAll('.command-item');
        
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            selectedIndex = Math.min(selectedIndex + 1, items.length - 1);
            updateSelection(items);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            selectedIndex = Math.max(selectedIndex - 1, 0);
            updateSelection(items);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (items[selectedIndex]) {
                window.location.href = items[selectedIndex].dataset.href;
            }
        } else if (e.key === 'Escape') {
            closePalette();
        }
    });
}

function updateSelection(items) {
    items.forEach((item, i) => {
        item.classList.toggle('selected', i === selectedIndex);
    });
}

if (paletteOverlay) {
    paletteOverlay.addEventListener('click', closePalette);
}

// Global keyboard shortcuts
document.addEventListener('keydown', (e) => {
    // Ctrl+K or Cmd+K - Open palette
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        if (paletteOpen) {
            closePalette();
        } else {
            openPalette();
        }
    }
    
    // / - Focus search (if not in input)
    if (e.key === '/' && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
        e.preventDefault();
        const search = document.getElementById('search');
        if (search) search.focus();
    }
    
    // Ctrl+N - New note
    if ((e.ctrlKey || e.metaKey) && e.key === 'n') {
        e.preventDefault();
        window.location.href = '/new';
    }
    
    // Ctrl+S - Save
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        const form = document.getElementById('edit-form');
        if (form) {
            e.preventDefault();
            form.submit();
        }
    }
    
    // Escape - Close palette
    if (e.key === 'Escape' && paletteOpen) {
        closePalette();
    }
});

// Search box filtering
const searchBox = document.getElementById('search');
if (searchBox) {
    searchBox.addEventListener('input', (e) => {
        const q = e.target.value.toLowerCase();
        const items = document.querySelectorAll('.note-item');
        
        items.forEach(item => {
            const title = item.querySelector('.note-item-title')?.textContent.toLowerCase() || '';
            const tags = Array.from(item.querySelectorAll('.tag')).map(t => t.textContent.toLowerCase()).join(' ');
            const matches = title.includes(q) || tags.includes(q);
            item.style.display = matches ? '' : 'none';
        });
    });
}

// Editor functionality
const editor = document.getElementById('editor');
const preview = document.getElementById('preview');

if (editor) {
    // Live preview
    function updatePreview() {
        if (preview) {
            preview.innerHTML = renderOrgToHTML(editor.value);
        }
        updateWordCount();
    }
    
    editor.addEventListener('input', updatePreview);
    updatePreview();
    
    // Tab support
    editor.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
            e.preventDefault();
            const start = editor.selectionStart;
            const end = editor.selectionEnd;
            editor.value = editor.value.substring(0, start) + '  ' + editor.value.substring(end);
            editor.selectionStart = editor.selectionEnd = start + 2;
            updatePreview();
        }
    });
}

function updateWordCount() {
    const counter = document.getElementById('word-count');
    if (counter && editor) {
        const words = editor.value.trim().split(/\s+/).filter(w => w).length;
        counter.textContent = `${words} words`;
    }
}

// Tags
const tagsDisplay = document.getElementById('tags-display');
const tagsInput = document.getElementById('tags-input');
const tagsHidden = document.getElementById('tags-hidden');

if (tagsDisplay && tagsInput && tagsHidden) {
    let tags = typeof initialTags !== 'undefined' ? [...initialTags] : [];
    
    function renderTags() {
        tagsDisplay.innerHTML = tags.map(t => 
            `<span class="tag-chip">${escapeHtml(t)}<span class="remove" data-tag="${escapeHtml(t)}">×</span></span>`
        ).join('');
        tagsHidden.value = tags.join(', ');
        
        tagsDisplay.querySelectorAll('.remove').forEach(btn => {
            btn.onclick = () => {
                tags = tags.filter(t => t !== btn.dataset.tag);
                renderTags();
            };
        });
    }
    
    tagsInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            const tag = tagsInput.value.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
            if (tag && !tags.includes(tag)) {
                tags.push(tag);
                renderTags();
            }
            tagsInput.value = '';
        } else if (e.key === 'Backspace' && tagsInput.value === '' && tags.length) {
            tags.pop();
            renderTags();
        }
    });
    
    renderTags();
}

// Org to HTML renderer
function renderOrgToHTML(text) {
    if (!text) return '<p style="color: var(--text-muted);">Start writing...</p>';
    
    const lines = text.split('\n');
    let html = '';
    let inList = false;
    let inCode = false;
    let codeContent = [];
    
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        
        // Code blocks
        if (/^#\+begin_(src|example)/i.test(trimmed)) {
            if (inList) { html += '</ul>'; inList = false; }
            inCode = true;
            codeContent = [];
            continue;
        }
        if (/^#\+end_(src|example)/i.test(trimmed)) {
            inCode = false;
            html += `<pre><code>${escapeHtml(codeContent.join('\n'))}</code></pre>`;
            continue;
        }
        if (inCode) {
            codeContent.push(line);
            continue;
        }
        
        // Skip directives
        if (trimmed.startsWith('#+')) continue;
        
        // Tables
        if (/^\|.+\|$/.test(trimmed)) {
            if (/^\|[-+|]+\|$/.test(trimmed)) continue;
            const cells = trimmed.slice(1, -1).split('|').map(c => formatInline(c.trim()));
            if (!html.includes('<table>') || html.lastIndexOf('</table>') > html.lastIndexOf('<table>')) {
                html += '<table>';
            }
            html += '<tr>' + cells.map(c => `<td>${c}</td>`).join('') + '</tr>';
            continue;
        } else if (html.includes('<table>') && !html.endsWith('</table>')) {
            html += '</table>';
        }
        
        // Headings
        const hMatch = line.match(/^(\*{1,3})\s+(.+)$/);
        if (hMatch) {
            if (inList) { html += '</ul>'; inList = false; }
            const level = hMatch[1].length;
            html += `<h${level}>${formatInline(hMatch[2])}</h${level}>`;
            continue;
        }
        
        // Checkboxes
        const cbMatch = line.match(/^\s*-\s*\[([ xX])\]\s*(.*)$/);
        if (cbMatch) {
            if (!inList) { html += '<ul>'; inList = true; }
            const checked = cbMatch[1] !== ' ';
            html += `<li><input type="checkbox" ${checked ? 'checked' : ''} disabled class="checkbox">${formatInline(cbMatch[2])}</li>`;
            continue;
        }
        
        // Lists
        const listMatch = line.match(/^\s*[-+]\s+(.*)$/);
        if (listMatch) {
            if (!inList) { html += '<ul>'; inList = true; }
            html += `<li>${formatInline(listMatch[1])}</li>`;
            continue;
        }
        
        if (inList && trimmed) {
            html += '</ul>';
            inList = false;
        }
        
        if (!trimmed) continue;
        
        html += `<p>${formatInline(trimmed)}</p>`;
    }
    
    if (inList) html += '</ul>';
    return html;
}

function formatInline(text) {
    text = escapeHtml(text);
    // Links
    text = text.replace(/\[\[([^\]]+)\](?:\[([^\]]+)\])?\]/g, (m, url, label) => 
        `<a href="${url}" target="_blank">${label || url}</a>`);
    // Bold
    text = text.replace(/(^|\s)\*([^*]+)\*($|\s|[.,!?])/g, '$1<strong>$2</strong>$3');
    // Italic
    text = text.replace(/(^|\s)\/([^\/]+)\/($|\s|[.,!?])/g, '$1<em>$2</em>$3');
    // Code
    text = text.replace(/~([^~]+)~/g, '<code>$1</code>');
    text = text.replace(/=([^=]+)=/g, '<code>$1</code>');
    return text;
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}
