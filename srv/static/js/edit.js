(function() {
    'use strict';
    
    // DOM elements
    const textarea = document.getElementById('editor-textarea');
    const overlay = document.getElementById('editor-overlay');
    const gutter = document.getElementById('gutter');
    const status = document.getElementById('status');
    const titleInput = document.getElementById('title');
    const tagsInput = document.getElementById('tags');
    const tagsDropdown = document.getElementById('tags-dropdown');
    const dateDisplay = document.getElementById('date-display');
    
    const noteId = DENOTE_CONFIG.noteId;
    const initialContent = DENOTE_CONFIG.initialContent || '';

    // Hero image elements
    const heroImageSection = document.getElementById('hero-image-section');
    const heroImageAddBtn = document.getElementById('hero-image-add-btn');
    const heroImagePreview = document.getElementById('hero-image-preview');
    const heroImageImg = document.getElementById('hero-image-img');
    const heroImageRemove = document.getElementById('hero-image-remove');
    const heroImageValue = document.getElementById('hero-image-value');

    // State
    let isDirty = false;
    let isSaving = false;
    let saveTimeout = null;
    let currentDateStr = dateDisplay.dataset.date;
    let allTags = DENOTE_CONFIG.allTags || [];
    let foldedHeaders = new Set(); // Track folded header texts
    
    // Undo/Redo stacks
    let undoStack = [];
    let redoStack = [];
    const MAX_UNDO_HISTORY = 50;
    let lastUndoSnapshot = null;
    let undoDebounceTimeout = null;
    
    // Debounce for overlay and resize updates (to improve typing performance)
    let overlayTimeout = null;
    let resizeTimeout = null;
    let pendingOverlayUpdate = false;
    let pendingResizeUpdate = false;
    
    // Initialize (done at end of script after all functions defined)
    
    // ==================== UNDO/REDO SYSTEM ====================
    
    function saveUndoState() {
        const currentState = {
            value: textarea.value,
            selectionStart: textarea.selectionStart,
            selectionEnd: textarea.selectionEnd
        };
        
        // Don't save if content hasn't changed
        if (lastUndoSnapshot && lastUndoSnapshot.value === currentState.value) {
            return;
        }
        
        // Push previous state to undo stack
        if (lastUndoSnapshot) {
            undoStack.push(lastUndoSnapshot);
            if (undoStack.length > MAX_UNDO_HISTORY) {
                undoStack.shift();
            }
        }
        
        // Clear redo stack on new change
        redoStack = [];
        
        // Update current snapshot
        lastUndoSnapshot = currentState;
    }
    
    function saveUndoStateDebounced() {
        if (undoDebounceTimeout) {
            clearTimeout(undoDebounceTimeout);
        }
        undoDebounceTimeout = setTimeout(saveUndoState, 500);
    }
    
    function saveUndoStateImmediate() {
        if (undoDebounceTimeout) {
            clearTimeout(undoDebounceTimeout);
            undoDebounceTimeout = null;
        }
        saveUndoState();
    }
    
    // ==================== DEBOUNCE HELPER ====================
    
    function scheduleUpdateOverlay() {
        if (!pendingOverlayUpdate) {
            pendingOverlayUpdate = true;
            if (overlayTimeout) clearTimeout(overlayTimeout);
            // Short debounce - update quickly after typing stops
            overlayTimeout = setTimeout(() => {
                if (pendingOverlayUpdate) {
                    updateOverlay();
                    pendingOverlayUpdate = false;
                }
            }, 50);
        }
    }
    
    function scheduleAutoResize() {
        if (!pendingResizeUpdate) {
            pendingResizeUpdate = true;
            if (resizeTimeout) clearTimeout(resizeTimeout);
            // Debounce resize update
            resizeTimeout = setTimeout(() => {
                if (pendingResizeUpdate) {
                    autoResize();
                    pendingResizeUpdate = false;
                }
            }, 100);
        }
    }
    
    // Run any pending updates immediately (for operations that need sync)
    function flushPendingUpdates() {
        if (pendingOverlayUpdate) {
            if (overlayTimeout) clearTimeout(overlayTimeout);
            overlayTimeout = null;
            updateOverlay();
            pendingOverlayUpdate = false;
        }
        if (pendingResizeUpdate) {
            if (resizeTimeout) clearTimeout(resizeTimeout);
            resizeTimeout = null;
            autoResize();
            pendingResizeUpdate = false;
        }
    }
    
    function performUndo() {
        if (undoStack.length === 0) return;
        
        // Save current state to redo stack
        const currentState = {
            value: textarea.value,
            selectionStart: textarea.selectionStart,
            selectionEnd: textarea.selectionEnd
        };
        redoStack.push(currentState);
        
        // Pop from undo stack
        const prevState = undoStack.pop();
        textarea.value = prevState.value;
        textarea.selectionStart = prevState.selectionStart;
        textarea.selectionEnd = prevState.selectionEnd;
        lastUndoSnapshot = prevState;
        
        updateOverlay();
        autoResize();
        scheduleSave();
    }
    
    function performRedo() {
        if (redoStack.length === 0) return;
        
        // Save current state to undo stack
        const currentState = {
            value: textarea.value,
            selectionStart: textarea.selectionStart,
            selectionEnd: textarea.selectionEnd
        };
        undoStack.push(currentState);
        
        // Pop from redo stack
        const nextState = redoStack.pop();
        textarea.value = nextState.value;
        textarea.selectionStart = nextState.selectionStart;
        textarea.selectionEnd = nextState.selectionEnd;
        lastUndoSnapshot = nextState;
        
        updateOverlay();
        autoResize();
        scheduleSave();
    }
    
    // Note: lastUndoSnapshot is initialized after textarea.value is set at the end of this script
    
    // ==================== CORE EDITING ====================
    
    // Auto-resize textarea to fit content (enables page scroll instead of internal scroll)
    function autoResize() {
        // Reset height to auto to measure content
        textarea.style.height = 'auto';
        const editorArea = textarea.parentElement;
        const contentHeight = textarea.scrollHeight;
        const minHeight = editorArea.offsetHeight;
        const newHeight = Math.max(contentHeight, minHeight);
        textarea.style.height = newHeight + 'px';
        overlay.style.height = newHeight + 'px';
    }
    
    // ==================== CLIPBOARD IMAGE PASTE ====================
    // Handle pasting images from clipboard (desktop and some mobile browsers)
    textarea.addEventListener('paste', async (e) => {
        const items = Array.from(e.clipboardData?.items || []);
        const imageItems = items.filter(item => item.type.startsWith('image/'));
        
        if (imageItems.length === 0) return; // Let default paste behavior handle text
        
        e.preventDefault(); // Prevent default text paste
        
        // Process all pasted images
        const files = imageItems
            .map(item => item.getAsFile())
            .filter(Boolean);
        
        if (files.length > 0) {
            // Reuse the existing image upload logic via the hidden file input
            // We'll manually trigger the upload process
            const placeholders = files.map((file, i) => {
                const id = Date.now() + '-' + i;
                return { file, id, text: `[[uploading:${id}:${file.name}]]` };
            });
            
            // Insert all placeholders at cursor
            const allPlaceholders = placeholders.map(p => p.text).join('\n');
            insertAtCursor(allPlaceholders + '\n');
            
            // Upload all images in parallel
            placeholders.forEach(({ file, id, text: placeholder }) => {
                activeUploads++;
                uploadProgressData[id] = { loaded: 0, total: file.size };
                updateUploadProgress();
                
                compressImage(file)
                    .then(compressed => {
                        uploadProgressData[id] = { loaded: 0, total: compressed.size };
                        updateUploadProgress();
                        return uploadImage(compressed, placeholder, id);
                    })
                    .then(data => {
                        const cursorPos = textarea.selectionStart;
                        const replacement = `[[file:${data.path}]]`;
                        const placeholderIdx = textarea.value.indexOf(placeholder);
                        textarea.value = textarea.value.replace(placeholder, replacement);
                        if (placeholderIdx !== -1 && cursorPos > placeholderIdx) {
                            const delta = replacement.length - placeholder.length;
                            textarea.selectionStart = textarea.selectionEnd = cursorPos + delta;
                        } else {
                            textarea.selectionStart = textarea.selectionEnd = cursorPos;
                        }
                        updateOverlay();
                        if (saveTimeout) clearTimeout(saveTimeout);
                        isDirty = true;
                        save();
                    })
                    .catch(err => {
                        console.error('Upload error:', err);
                        const cursorPos = textarea.selectionStart;
                        textarea.value = textarea.value.replace(placeholder, `[[upload failed:${err.message}]]`);
                        textarea.selectionStart = textarea.selectionEnd = cursorPos;
                        updateOverlay();
                    })
                    .finally(() => {
                        activeUploads--;
                        delete uploadProgressData[id];
                        updateUploadProgress();
                    });
            });
        }
    });

    // ==================== INPUT HANDLER ====================
    textarea.addEventListener('input', (e) => {
        // Check for comma shortcuts via input event (for mobile keyboards)
        const pos = textarea.selectionStart;
        if (pos >= 2) {
            const twoChars = textarea.value.substring(pos - 2, pos);
            if (/^,[hltds]$/.test(twoChars)) {
                const key = twoChars[1];
                // Remove the ,X we just typed, then call handler with commaRemoved=true
                textarea.value = textarea.value.substring(0, pos - 2) + textarea.value.substring(pos);
                textarea.selectionStart = textarea.selectionEnd = pos - 2;
                handleCommaShortcut(key, pos - 2, true);
                return;
            }
        }
        saveUndoStateDebounced();
        scheduleUpdateOverlay();
        scheduleAutoResize();
        scheduleSave();
    });

    
    // No scroll sync needed anymore - page scrolls instead
    // But keep it in case of any edge cases
    textarea.addEventListener('scroll', () => {
        overlay.scrollTop = textarea.scrollTop;
        overlay.scrollLeft = textarea.scrollLeft;
        gutter.scrollTop = textarea.scrollTop;
    });

    
    // Initial resize
    autoResize();
    
    // Update table toolbar on selection change (cursor move)
    document.addEventListener('selectionchange', () => {
        if (document.activeElement === textarea) {
            updateTableToolbar();
        }
    });


    // On mobile, tap on a table stub line auto-opens the table editor
    let tableAutoOpenTouchStart = null;
    textarea.addEventListener('touchstart', (e) => {
        tableAutoOpenTouchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }, { passive: true });
    textarea.addEventListener('touchend', (e) => {
        if (!tableAutoOpenTouchStart) return;
        const dx = e.changedTouches[0].clientX - tableAutoOpenTouchStart.x;
        const dy = e.changedTouches[0].clientY - tableAutoOpenTouchStart.y;
        tableAutoOpenTouchStart = null;
        // Only on tap (not scroll), and only on narrow screens
        if (Math.abs(dx) > 10 || Math.abs(dy) > 10) return;
        if (window.innerWidth > 600) return;
        // Wait for selection to settle, then check if cursor is on a stub
        setTimeout(() => {
            const { text } = getLineAtCursor();
            if (isTableStub(text)) {
                openTableEditor();
            }
        }, 50);
    });

    
    // ==================== TABLE STUB SYSTEM ====================
    // Table lines in textarea are replaced with short stubs so they never wrap.
    // Real table data is stored in tableStore and used by the overlay renderer.
    // Stubs look like: |!T0R0!|  (table 0, row 0)
    
    const TABLE_STUB_RE = /^\|!T(\d+)R(\d+)!\|$/;
    let tableStore = new Map(); // 'T0' -> { lines: ['| col | col |', ...] }
    
    // Convert real org content to stub content for the textarea
    function contentToStubs(content) {
        tableStore = new Map();
        const lines = content.split('\n');
        const result = [];
        let tableIdx = 0;
        let i = 0;
        while (i < lines.length) {
            if (/^\s*\|.*\|\s*$/.test(lines[i])) {
                // Start of a table block
                const tableId = 'T' + tableIdx;
                const tableLines = [];
                let rowIdx = 0;
                while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
                    tableLines.push(lines[i]);
                    result.push('|!T' + tableIdx + 'R' + rowIdx + '!|');
                    rowIdx++;
                    i++;
                }
                tableStore.set(tableId, { lines: tableLines });
                tableIdx++;
            } else {
                result.push(lines[i]);
                i++;
            }
        }
        return result.join('\n');
    }
    
    // Convert stub content back to real org content for saving
    function stubsToContent(stubContent) {
        const lines = stubContent.split('\n');
        const result = [];
        for (const line of lines) {
            const m = line.match(TABLE_STUB_RE);
            if (m) {
                const tableId = 'T' + m[1];
                const rowIdx = parseInt(m[2]);
                const table = tableStore.get(tableId);
                if (table && table.lines[rowIdx] !== undefined) {
                    result.push(table.lines[rowIdx]);
                } else {
                    result.push(line); // fallback: keep stub as-is
                }
            } else {
                result.push(line);
            }
        }
        return result.join('\n');
    }
    
    // Get the real line content for a given textarea line
    function getRealLine(line) {
        const m = line.match(TABLE_STUB_RE);
        if (m) {
            const table = tableStore.get('T' + m[1]);
            if (table) return table.lines[parseInt(m[2])] || line;
        }
        return line;
    }
    
    // Check if a line is a table stub
    function isTableStub(line) {
        return TABLE_STUB_RE.test(line);
    }
    
    function updateOverlay() {
        // Overlay renders from stub content (stubs stay short in spacer divs)
        // renderHighlightedText uses getRealLine() for the rendered table
        overlay.innerHTML = renderHighlightedText(textarea.value);
        attachTableBlockHandlers();
        updateGutter();
        updateTableToolbar();
    }
    
    
    function attachTableBlockHandlers() {
        // Tap on rendered table opens table editor (with scroll support)
        overlay.querySelectorAll('.table-block-rendered').forEach(el => {
            let touchStartX = 0, touchStartY = 0;
            
            el.addEventListener('touchstart', (e) => {
                touchStartX = e.touches[0].clientX;
                touchStartY = e.touches[0].clientY;
            }, { passive: true });
            
            el.addEventListener('touchend', (e) => {
                // Only open editor on tap (not scroll)
                const dx = e.changedTouches[0].clientX - touchStartX;
                const dy = e.changedTouches[0].clientY - touchStartY;
                if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
                    e.preventDefault();
                    openTableFromBlock(el);
                }
            });

            
            el.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                openTableFromBlock(el);
            });

        });

    }
    
    function openTableFromBlock(el) {
        const block = el.closest('.table-block');
        if (block) {
            const startLine = parseInt(block.dataset.tableStart);
            const lines = textarea.value.split('\n');
            let pos = 0;
            for (let i = 0; i < startLine; i++) {
                pos += lines[i].length + 1;
            }
            textarea.selectionStart = textarea.selectionEnd = pos;
            openTableEditor();
        }
    }
    
    // ==================== SYNTAX HIGHLIGHTING ====================
    
    function renderHighlightedText(text) {
        const lines = text.split('\n');
        const html = [];
        
        // Find block regions
        const blockInfo = findBlockRegions(lines);
        
        // Find table regions
        const tableInfo = findTableRegions(lines, blockInfo);
        
        // Build a set of table block start lines for quick lookup
        const tableBlockStarts = new Set();
        const tableBlockByLine = new Map(); // line index -> block
        for (const block of tableInfo.blocks) {
            tableBlockStarts.add(block.start);
            for (let j = block.start; j <= block.end; j++) {
                tableBlockByLine.set(j, block);
            }
        }
        
        // Track folding state while rendering
        let foldedUntilLevel = null; // If set, hide lines until a header at this level or higher
        
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const classes = ['line'];
            const attrs = [`data-line-index="${i}"`];
            let content = escapeHtml(line);
            let hidden = false;
            
            // Header detection
            const headerMatch = line.match(/^(\*+)\s/);
            let headerLevel = null;
            if (headerMatch) {
                headerLevel = headerMatch[1].length;
                const displayLevel = Math.min(headerLevel, 3);
                classes.push('header', 'h' + displayLevel);
                attrs.push(`data-level="${headerLevel}"`);
                
                // Check fold state transitions
                if (foldedUntilLevel !== null) {
                    if (headerLevel <= foldedUntilLevel) {
                        // This header ends the folded section (same or higher level)
                        foldedUntilLevel = null;
                    } else {
                        // This header is inside a folded section (deeper level)
                        hidden = true;
                    }
                }
                
                // Check if this header is folded (only if not already hidden)
                if (!hidden) {
                    const isFolded = foldedHeaders.has(line.trim());
                    if (isFolded) {
                        classes.push('folded');
                        foldedUntilLevel = headerLevel; // Hide everything until same or higher level
                    }
                }
            } else {
                // Non-header line: check if we're in a folded section
                if (foldedUntilLevel !== null) {
                    hidden = true;
                }
            }
            
            // List item detection
            if (/^\s*[-+]\s/.test(line)) {
                classes.push('list');
            }
            
            // Table row detection - render as table block (but not inside org blocks)
            if (tableInfo.rows.has(i) && !blockInfo.has(i)) {
                classes.push('table-row');
                if (tableInfo.separators.has(i)) {
                    classes.push('table-separator');
                }
                if (tableInfo.headers.has(i)) {
                    classes.push('table-header');
                }
                
                // At start of a table block, open the wrapper
                if (tableBlockStarts.has(i)) {
                    const block = tableBlockByLine.get(i);
                    html.push(`<div class="table-block" data-table-start="${block.start}" data-table-end="${block.end}">`);
                    html.push(`<div class="table-block-spacer">`);
                }
                
                // Render the spacer line (invisible, maintains textarea height matching)
                const spacerStyle = hidden ? ' style="display:none"' : '';
                html.push(`<div class="${classes.join(' ')}" ${attrs.join(' ')}${spacerStyle}>${content || '<br>'}</div>`);
                
                // At end of table block, close spacer, add rendered table, close wrapper
                const block = tableBlockByLine.get(i);
                if (block && i === block.end) {
                    html.push(`</div>`); // close table-block-spacer
                    html.push(renderTableBlockHTML(lines, block, tableInfo, hidden));
                    html.push(`</div>`); // close table-block
                }
                continue;
            }
            
            // Block styling
            const block = blockInfo.get(i);
            if (block) {
                classes.push('org-block', `org-block-${block.type}`, `org-block-${block.position}`);
            }
            
            // Image line detection - handles [[file:path]]
            const imageMatch = line.match(/\[\[file:(images\/[^\]]+\.(?:jpg|jpeg|png|gif|webp))\]/i);
            const audioMatch = line.match(/\[\[file:(audio\/[^\]]+\.(?:webm|m4a|mp3|wav|ogg))\]/i);
            if (imageMatch) {
                classes.push('image-line', 'has-image');
                content = renderImageLine(line, imageMatch[1]);
            } else if (audioMatch) {
                classes.push('audio-line');
                content = renderAudioLine(line, audioMatch[1]);
            } else {
                // Apply inline formatting
                content = renderInlineFormatting(content);
            }

            // Timestamp line detection: <YYYY-MM-DD Day> or <YYYY-MM-DD Day HH:MM>
            const TIMESTAMP_RE = /<\d{4}-\d{2}-\d{2}\s+\w{3}(?:\s+\d{2}:\d{2})?>/;
            if (TIMESTAMP_RE.test(line)) {
                classes.push('timestamp-line');
            }
            
            const style = hidden ? ' style="display:none"' : '';
            html.push(`<div class="${classes.join(' ')}" ${attrs.join(' ')}${style}>${content || '<br>'}</div>`);
        }
        
        return html.join('');
    }
    
    function renderTableBlockHTML(lines, block, tableInfo, hidden) {
        if (hidden) return '';
        
        // Get real lines (stubs -> actual table data)
        const realLines = [];
        for (let i = block.start; i <= block.end; i++) {
            realLines.push(getRealLine(lines[i]));
        }
        
        // Check if this table has any separator
        let hasSeparator = false;
        for (const rl of realLines) {
            if (/^\s*\|[-+]+\|\s*$/.test(rl)) { hasSeparator = true; break; }
        }
        
        // Parse table lines into cells
        const dataRows = [];
        const headerRows = [];
        let foundSep = false;
        for (const rl of realLines) {
            if (/^\s*\|[-+]+\|\s*$/.test(rl)) { foundSep = true; continue; }
            const cells = rl.trim().slice(1, -1).split('|').map(c => c.trim());
            if (hasSeparator && !foundSep) {
                headerRows.push(cells);
            } else {
                dataRows.push(cells);
            }
        }
        
        let tableHtml = '<div class="table-block-rendered"><table>';
        if (headerRows.length > 0) {
            tableHtml += '<thead>';
            for (const row of headerRows) {
                tableHtml += '<tr>' + row.map(c => `<th>${escapeHtml(c)}</th>`).join('') + '</tr>';
            }
            tableHtml += '</thead>';
        }
        if (dataRows.length > 0) {
            tableHtml += '<tbody>';
            for (const row of dataRows) {
                tableHtml += '<tr>' + row.map(c => `<td>${escapeHtml(c)}</td>`).join('') + '</tr>';
            }
            tableHtml += '</tbody>';
        }
        tableHtml += '</table></div>';
        return tableHtml;
    }
    
    function escapeHtml(text) {
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }
    
    function renderInlineFormatting(html) {
        // Uploading/summarizing placeholders - show with spinner
        html = html.replace(/\[\[(uploading|summarizing):([^\]]+)\]\]/g, (match, type, rest) => {
            const label = type === 'uploading' ? `⏳ Uploading ${rest.split(':').pop()}` : '✨ Summarizing...';
            return `<span class="processing-placeholder">${label}</span>`;
        });

        
        // Failed placeholders
        html = html.replace(/\[\[(upload failed|summarize failed):([^\]]+)\]\]/g, (match, type, msg) => {
            return `<span class="failed-placeholder">❌ ${type}: ${msg}</span>`;
        });

        
        // Org-mode links: [[url][desc]] or [[url]]
        html = html.replace(/\[\[([^\]]+)\](?:\[([^\]]+)\])?\]/g, (match, url, desc) => {
            const displayText = desc || url;
            return `<span class="org-link-syntax"><span class="org-link-bracket">[[</span><span class="org-link-url">${url}</span>${desc ? `<span class="org-link-bracket">][</span><span class="org-link-desc">${desc}</span>` : ''}<span class="org-link-bracket">]]</span></span>`;
        });

        return html;
    }
    
    function renderImageLine(line, imagePath) {
        let html = escapeHtml(line);
        html = renderInlineFormatting(html);
        html += `<div class="image-preview-container" data-image-path="/${imagePath}">
            <img class="image-preview" src="/${imagePath}" alt="Preview" tabindex="0">
        </div>`;
        return html;
    }

    function renderAudioLine(line, audioPath) {
        let html = escapeHtml(line);
        html = renderInlineFormatting(html);
        const filename = audioPath.split('/').pop();
        html += `<div class="audio-preview-container" data-audio-path="/${audioPath}">
            <span class="audio-preview-icon">🎙</span><span class="audio-preview-name">${escapeHtml(filename)}</span><span class="audio-preview-hint">Hold to re-transcribe</span>
        </div>`;
        return html;
    }
    
    function findBlockRegions(lines) {
        const blockLines = new Map();
        const blockStack = [];
        
        for (let i = 0; i < lines.length; i++) {
            const lower = lines[i].toLowerCase().trim();
            const beginMatch = lower.match(/^#\+begin_(src|example|user|assistant|tool|export|quote|aside)/);
            if (beginMatch) {
                blockStack.push({ type: beginMatch[1], start: i });
                blockLines.set(i, { type: beginMatch[1], position: 'begin' });
                continue;
            }
            const endMatch = lower.match(/^#\+end_(src|example|user|assistant|tool|export|quote|aside)/);
            if (endMatch && blockStack.length > 0) {
                for (let k = blockStack.length - 1; k >= 0; k--) {
                    if (blockStack[k].type === endMatch[1]) {
                        blockLines.set(i, { type: endMatch[1], position: 'end' });
                        blockStack.splice(k, 1);
                        break;
                    }
                }
                continue;
            }
            if (blockStack.length > 0) {
                blockLines.set(i, { type: blockStack[blockStack.length - 1].type, position: 'inner' });
            }
        }
        return blockLines;
    }
    
    function findTableRegions(lines, blockInfo) {
        const rows = new Set();
        const separators = new Set();
        const headers = new Set();
        const blocks = []; // Array of {start, end}
        
        let inTable = false;
        let tableStart = -1;
        let foundSep = false;
        
        for (let i = 0; i < lines.length; i++) {
            // Skip lines inside org blocks (e.g. #+begin_example)
            if (blockInfo && blockInfo.has(i)) {
                if (inTable) {
                    blocks.push({ start: tableStart, end: i - 1 });
                }
                inTable = false;
                continue;
            }
            if (/^\s*\|.*\|\s*$/.test(lines[i])) {
                rows.add(i);
                if (!inTable) {
                    inTable = true;
                    tableStart = i;
                    foundSep = false;
                }
                if (/^\s*\|[-+]+\|\s*$/.test(lines[i])) {
                    separators.add(i);
                    foundSep = true;
                } else if (!foundSep) {
                    headers.add(i);
                }
            } else {
                if (inTable) {
                    blocks.push({ start: tableStart, end: i - 1 });
                }
                inTable = false;
            }
        }
        if (inTable) {
            blocks.push({ start: tableStart, end: lines.length - 1 });
        }
        return { rows, separators, headers, blocks };
    }
    
    // ==================== GUTTER ====================
    
    function updateGutter() {
        gutter.innerHTML = '';
        const overlayRect = overlay.getBoundingClientRect();
        
        // Find all header lines in the overlay and position fold toggles
        overlay.querySelectorAll('.line.header').forEach(lineEl => {
            const lineRect = lineEl.getBoundingClientRect();
            const lineIndex = parseInt(lineEl.dataset.lineIndex);
            const lineText = textarea.value.split('\n')[lineIndex];
            if (!lineText) return;
            
            const isFolded = lineEl.classList.contains('folded');
            const toggle = document.createElement('div');
            toggle.className = 'fold-toggle' + (isFolded ? ' folded' : '');
            toggle.dataset.lineIndex = lineIndex;
            toggle.textContent = isFolded ? '▶' : '▼';
            toggle.style.top = (lineRect.top - overlayRect.top) + 'px';
            gutter.appendChild(toggle);
        });

        
        // Match gutter height to overlay height
        gutter.style.height = overlay.scrollHeight + 'px';
    }
    
    gutter.addEventListener('click', (e) => {
        const toggle = e.target.closest('.fold-toggle');
        if (toggle) {
            const lineIndex = parseInt(toggle.dataset.lineIndex);
            const lines = textarea.value.split('\n');
            const headerText = lines[lineIndex]?.trim();
            if (headerText) {
                if (foldedHeaders.has(headerText)) {
                    foldedHeaders.delete(headerText);
                } else {
                    foldedHeaders.add(headerText);
                }
                updateOverlay();
            }
        }
    });


    // ==================== SAVE ====================
    
    function scheduleSave() {
        isDirty = true;
        status.className = 'editor-status dirty';
        if (saveTimeout) clearTimeout(saveTimeout);
        saveTimeout = setTimeout(save, 3000);
    }
    
    async function save() {
        if (!isDirty) return;
        isSaving = true;
        status.className = 'editor-status saving';

        // Get hero image value
        const heroImageInput = document.getElementById('hero-image-value');
        const heroImage = heroImageInput ? heroImageInput.value : '';

        try {
            const response = await fetch(`/note/${noteId}/save`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: titleInput.value,
                    tags: tagsInput.value,
                    date: currentDateStr,
                    body: stubsToContent(textarea.value),
                    heroImage: heroImage
                })
            });

            
            if (response.ok) {
                finalizeTempAttachmentsInBody();
                isDirty = false;
                status.className = 'editor-status saved';
                setTimeout(() => {
                    if (!isDirty) status.className = 'editor-status';
                }, 2000);
            } else {
                console.error('Save failed:', await response.text());
                status.className = 'editor-status dirty';
            }
        } catch (err) {
            console.error('Save error:', err);
            status.className = 'editor-status dirty';
        } finally {
            isSaving = false;
        }
    }
    
    // Finalize temp attachment links in the editor body after save.
    // The server renames tmp-photos/ -> images/ and tmp-audio/ -> audio/,
    // so we update the editor text locally to stay in sync.
    function finalizeTempAttachmentsInBody() {
        const re = /\[\[file:(tmp-photos|tmp-audio)\/([^\]\n\/]+)\]\]/g;
        let newBody = textarea.value;
        let body = newBody;
        let match;
        while ((match = re.exec(body)) !== null) {
            const tempDir = match[1];
            const filename = match[2];
            const finalDir = tempDir === 'tmp-photos' ? 'images' : 'audio';
            newBody = newBody.replace(match[0], '[[file:' + finalDir + '/' + filename + ']]');
        }
        if (newBody !== body) {
            textarea.value = newBody;
            updateOverlay();
        }
        // Also finalize hero image path
        const heroPath = heroImageValue ? heroImageValue.value : '';
        if (heroPath.startsWith('tmp-photos/')) {
            heroImageValue.value = heroPath.replace(/^tmp-photos\//, 'images/');
        }
    }

    // Check if there are any pending operations
    function hasPendingOperations() {
        return activeUploads > 0 || voiceProcessing;
    }
    
    // Wait for all pending operations to complete
    async function waitForPendingOperations() {
        while (hasPendingOperations()) {
            await new Promise(r => setTimeout(r, 100));
        }
    }
    
    titleInput.addEventListener('input', scheduleSave);
    tagsInput.addEventListener('input', scheduleSave);
    window.addEventListener('beforeunload', (e) => {
        if (isDirty || hasPendingOperations()) {
            e.preventDefault();
            e.returnValue = '';
        }
    });

    
    // Intercept back button - wait for uploads and save to complete
    document.querySelector('.editor-back').addEventListener('click', async (e) => {
        if (isSaving || isDirty || hasPendingOperations()) {
            e.preventDefault();
            
            // First wait for any pending uploads
            while (hasPendingOperations()) {
                await new Promise(r => setTimeout(r, 100));
            }
            
            // If dirty but not saving, trigger immediate save
            if (isDirty && !isSaving) {
                if (saveTimeout) clearTimeout(saveTimeout);
                await save();
            }
            // Wait for any in-progress save
            while (isSaving) {
                await new Promise(r => setTimeout(r, 50));
            }
            // Navigate after save completes
            window.location.href = e.target.href;
        }
    });

    
    // ==================== TEXT MANIPULATION HELPERS ====================
    
    function scrollCursorToCenter() {
        // Get the cursor position and calculate its vertical position
        const pos = textarea.selectionStart;
        const textBefore = textarea.value.substring(0, pos);
        const lineNumber = textBefore.split('\n').length;
        
        // Estimate line height (use computed style or fallback)
        const computedStyle = window.getComputedStyle(textarea);
        const lineHeight = parseFloat(computedStyle.lineHeight) || 24;
        
        // Calculate cursor Y position relative to textarea
        const cursorY = lineNumber * lineHeight;
        
        // Get viewport height and textarea position
        const viewportHeight = window.innerHeight;
        const textareaRect = textarea.getBoundingClientRect();
        const textareaTop = textareaRect.top + window.scrollY;
        
        // Scroll so cursor is in middle of viewport (instant, no animation)
        const targetScroll = textareaTop + cursorY - (viewportHeight / 2);
        window.scrollTo({ top: Math.max(0, targetScroll) });
    }

    function getLineAtCursor() {
        const pos = textarea.selectionStart;
        const text = textarea.value;
        const before = text.substring(0, pos);
        const lineStart = before.lastIndexOf('\n') + 1;
        const lineEnd = text.indexOf('\n', pos);
        return {
            lineStart,
            lineEnd: lineEnd === -1 ? text.length : lineEnd,
            lineIndex: before.split('\n').length - 1,
            text: text.substring(lineStart, lineEnd === -1 ? text.length : lineEnd)
        };
    }
    
    function replaceLine(lineStart, lineEnd, newText) {
        saveUndoStateImmediate();
        const text = textarea.value;
        textarea.value = text.substring(0, lineStart) + newText + text.substring(lineEnd);
        updateOverlay();
        scheduleSave();
    }
    
    // Get all lines in the current selection (or just the cursor line if no selection)
    function getSelectedLines() {
        const text = textarea.value;
        const selStart = textarea.selectionStart;
        const selEnd = textarea.selectionEnd;
        
        // Find start of first selected line
        const beforeStart = text.substring(0, selStart);
        const firstLineStart = beforeStart.lastIndexOf('\n') + 1;
        
        // Find end of last selected line
        let lastLineEnd = text.indexOf('\n', selEnd);
        if (lastLineEnd === -1) lastLineEnd = text.length;
        
        // Get the selected text region (full lines)
        const selectedText = text.substring(firstLineStart, lastLineEnd);
        const lines = selectedText.split('\n');
        
        return {
            firstLineStart,
            lastLineEnd,
            lines,
            hasSelection: selStart !== selEnd
        };
    }
    
    // Replace multiple lines at once
    function replaceLines(firstLineStart, lastLineEnd, newLines) {
        saveUndoStateImmediate();
        const text = textarea.value;
        const newText = newLines.join('\n');
        const cursorWasAt = textarea.selectionStart;
        textarea.value = text.substring(0, firstLineStart) + newText + text.substring(lastLineEnd);
        
        // Keep cursor near where it was (adjust for length change)
        const lengthDiff = newText.length - (lastLineEnd - firstLineStart);
        const newCursorPos = Math.min(cursorWasAt + lengthDiff, firstLineStart + newText.length);
        textarea.selectionStart = textarea.selectionEnd = newCursorPos;
        
        updateOverlay();
        scheduleSave();
    }
    
    function insertAtCursor(str) {
        const pos = textarea.selectionStart;
        const text = textarea.value;
        textarea.value = text.substring(0, pos) + str + text.substring(textarea.selectionEnd);
        textarea.selectionStart = textarea.selectionEnd = pos + str.length;
        updateOverlay();
        scheduleSave();
    }
    
    // ==================== TOOLBAR ACTIONS ====================
    
    function toggleHeading() {
        const { lineStart, lineEnd, text } = getLineAtCursor();
        const headerMatch = text.match(/^(\*+)\s/);
        let newText;
        if (headerMatch) {
            const level = headerMatch[1].length;
            if (level < 3) {
                newText = '*'.repeat(level + 1) + text.substring(level);
            } else {
                newText = text.replace(/^\*+\s/, '');
            }
        } else {
            newText = '* ' + text;
        }
        replaceLine(lineStart, lineEnd, newText);
        textarea.selectionStart = textarea.selectionEnd = lineStart + newText.length;
        textarea.focus();
    }
    
    function toggleList() {
        const { firstLineStart, lastLineEnd, lines } = getSelectedLines();
        
        // Check if ALL lines are already list items
        const allAreLists = lines.every(line => /^\s*[-+]\s/.test(line) || line.trim() === '');
        
        const newLines = lines.map(line => {
            // Skip empty lines, headers, and other org syntax
            if (line.trim() === '' || /^\*+\s/.test(line) || /^#\+/.test(line)) {
                return line;
            }
            
            if (allAreLists) {
                // Remove list marker
                return line.replace(/^(\s*)[-+]\s/, '$1');
            } else {
                // Add list marker if not already a list
                if (/^\s*[-+]\s/.test(line)) {
                    return line;
                }
                const indent = line.match(/^(\s*)/)[1];
                return indent + '- ' + line.trimStart();
            }
        });

        
        replaceLines(firstLineStart, lastLineEnd, newLines);
        textarea.focus();
    }
    
    function indent() {
        const { lineStart, lineEnd, text } = getLineAtCursor();
        let newText;
        
        // For headings: add a star (demote)
        const headerMatch = text.match(/^(\*+)(\s.*)$/);
        if (headerMatch) {
            newText = '*' + headerMatch[1] + headerMatch[2];
        } else {
            // For other lines: add 2 spaces
            newText = '  ' + text;
        }
        
        replaceLine(lineStart, lineEnd, newText);
        textarea.selectionStart = textarea.selectionEnd = lineStart + newText.length;
        textarea.focus();
    }
    
    function dedent() {
        const { lineStart, lineEnd, text } = getLineAtCursor();
        let newText;
        
        // For headings: remove a star (promote), minimum 1 star
        const headerMatch = text.match(/^(\*+)(\s.*)$/);
        if (headerMatch && headerMatch[1].length > 1) {
            newText = headerMatch[1].slice(1) + headerMatch[2];
        } else if (headerMatch) {
            // Already at level 1, don't change
            newText = text;
        } else {
            // For other lines: remove 2 spaces
            newText = text.replace(/^  /, '');
        }
        
        replaceLine(lineStart, lineEnd, newText);
        textarea.selectionStart = textarea.selectionEnd = lineStart + newText.length;
        textarea.focus();
    }
    
    // ==================== COMMA-PREFIX SHORTCUTS ====================
    // ,h = header, ,l = list, ,t = table, ,d = link modal, ,s = source block
    
    function handleCommaShortcut(key, pos, commaRemoved = false) {
        // Remove the comma (if not already removed by input handler)
        let cursorPos;
        if (commaRemoved) {
            cursorPos = pos;
        } else {
            // Remove the comma
            textarea.value = textarea.value.substring(0, pos - 1) + textarea.value.substring(pos);
            cursorPos = pos - 1;
        }
        textarea.selectionStart = textarea.selectionEnd = cursorPos;
        
        const { lineStart, lineEnd, text } = getLineAtCursor();
        const lines = textarea.value.split('\n');
        const before = textarea.value.substring(0, cursorPos);
        const after = textarea.value.substring(cursorPos);
        const lineIndex = before.split('\n').length - 1;
        
        if (key === 'h') {
            // Find nearest header level
            let level = 1;
            for (let i = lineIndex - 1; i >= 0; i--) {
                const match = lines[i].match(/^(\*+)\s/);
                if (match) {
                    level = match[1].length;
                    break;
                }
            }
            // Insert header on new line after current
            const prefix = '*'.repeat(level) + ' ';
            const newLine = '\n' + prefix;
            textarea.value = before + after.substring(0, lineEnd - cursorPos) + newLine + after.substring(lineEnd - cursorPos);
            textarea.selectionStart = textarea.selectionEnd = lineEnd + newLine.length;
            updateOverlay();
            scheduleSave();
        } else if (key === 'l') {
            // Find indent from current line if it's a list
            let indent = '';
            const listMatch = text.match(/^(\s*)[-+]\s/);
            if (listMatch) indent = listMatch[1];
            const prefix = indent + '- ';
            const newLine = '\n' + prefix;
            textarea.value = before + after.substring(0, lineEnd - cursorPos) + newLine + after.substring(lineEnd - cursorPos);
            textarea.selectionStart = textarea.selectionEnd = lineEnd + newLine.length;
            updateOverlay();
            scheduleSave();
        } else if (key === 't') {
            // Open table editor (handles both new and existing tables)
            openTableEditor();
        } else if (key === 'd') {
            // Open link modal
            openLinkModal('', '', null);
        } else if (key === 's') {
            // Insert source block
            const block = '\n#+begin_src \n\n#+end_src';
            textarea.value = before + after.substring(0, lineEnd - cursorPos) + block + after.substring(lineEnd - cursorPos);
            // Position cursor on empty line inside block
            const newCursorPos = lineEnd + '\n#+begin_src \n'.length;
            textarea.selectionStart = textarea.selectionEnd = newCursorPos;
            updateOverlay();
            scheduleSave();
        }
        textarea.focus();
    }
    
    // ==================== TABLE STUB PROTECTION ====================
    // Prevent backspace/delete from merging lines into or out of table stubs.
    // Without this, stubs get corrupted and their raw text leaks into view.

    function getLineIndexAtPos(pos) {
        return textarea.value.substring(0, pos).split('\n').length - 1;
    }

    function getLineByIndex(idx) {
        return textarea.value.split('\n')[idx] || '';
    }

    function getLineStartPos(idx) {
        const lines = textarea.value.split('\n');
        let pos = 0;
        for (let i = 0; i < idx; i++) pos += lines[i].length + 1;
        return pos;
    }

    textarea.addEventListener('beforeinput', (e) => {
        // Protect stubs from any mutation that would corrupt them
        const selStart = textarea.selectionStart;
        const selEnd = textarea.selectionEnd;

        if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') {
            const lineIdx = getLineIndexAtPos(selStart);
            const line = getLineByIndex(lineIdx);

            // Atomic timestamp deletion: delete entire <YYYY-MM-DD Day HH:MM> in one go
            if (selStart === selEnd) {
                const TIMESTAMP_RE = /<(\d{4}-\d{2}-\d{2})\s+\w{3}(?:\s+\d{2}:\d{2})?>/g;
                if (e.inputType === 'deleteContentBackward') {
                    // Check if cursor is right after a timestamp's closing '>'
                    if (selStart > 0 && textarea.value[selStart - 1] === '>') {
                        // Scan backwards from cursor to find matching '<'
                        const beforeCursor = textarea.value.substring(0, selStart);
                        let lastTs = null;
                        let match;
                        TIMESTAMP_RE.lastIndex = 0;
                        while ((match = TIMESTAMP_RE.exec(beforeCursor)) !== null) {
                            if (match.index + match[0].length === selStart) {
                                lastTs = match;
                            }
                        }
                        if (lastTs) {
                            e.preventDefault();
                            saveUndoStateImmediate();
                            const tsFrom = lastTs.index;
                            const tsTo = tsFrom + lastTs[0].length;
                            textarea.value = textarea.value.substring(0, tsFrom) + textarea.value.substring(tsTo);
                            textarea.selectionStart = textarea.selectionEnd = tsFrom;
                            updateOverlay();
                            scheduleSave();
                            return;
                        }
                    }
                }
                if (e.inputType === 'deleteContentForward') {
                    // Check if cursor is right before a timestamp's opening '<'
                    if (selStart < textarea.value.length && textarea.value[selStart] === '<') {
                        const afterCursor = textarea.value.substring(selStart);
                        TIMESTAMP_RE.lastIndex = 0;
                        const match = TIMESTAMP_RE.exec(afterCursor);
                        if (match && match.index === 0) {
                            e.preventDefault();
                            saveUndoStateImmediate();
                            const tsTo = selStart + match[0].length;
                            textarea.value = textarea.value.substring(0, selStart) + textarea.value.substring(tsTo);
                            textarea.selectionStart = textarea.selectionEnd = selStart;
                            updateOverlay();
                            scheduleSave();
                            return;
                        }
                    }
                }
            }

            // If cursor is on a stub line with no selection (or selection within the stub)
            if (isTableStub(line) && selStart === selEnd) {
                const lineStart = getLineStartPos(lineIdx);
                const posInLine = selStart - lineStart;

                if (e.inputType === 'deleteContentBackward') {
                    if (posInLine > 0) {
                        // Deleting within the stub text itself
                        e.preventDefault();
                        return;
                    }
                    // posInLine === 0: backspace at start of stub
                    // Would merge with previous line — prevent
                    e.preventDefault();
                    return;
                }

                if (e.inputType === 'deleteContentForward') {
                    if (posInLine < line.length) {
                        // Deleting within the stub text
                        e.preventDefault();
                        return;
                    }
                    // At end of stub: would merge next line in — prevent
                    e.preventDefault();
                    return;
                }
            }

            // Cursor is NOT on a stub, but deletion would merge into one
            if (!isTableStub(line) && selStart === selEnd) {
                const lineStart = getLineStartPos(lineIdx);
                const posInLine = selStart - lineStart;
                const lines = textarea.value.split('\n');

                if (e.inputType === 'deleteContentBackward' && posInLine === 0 && lineIdx > 0) {
                    // Backspace at start of line — would merge with previous line
                    if (isTableStub(lines[lineIdx - 1])) {
                        e.preventDefault();
                        // Move cursor to end of line before the table block
                        let targetIdx = lineIdx - 1;
                        while (targetIdx >= 0 && isTableStub(lines[targetIdx])) targetIdx--;
                        if (targetIdx >= 0) {
                            const targetPos = getLineStartPos(targetIdx) + lines[targetIdx].length;
                            textarea.selectionStart = textarea.selectionEnd = targetPos;
                        }
                        return;
                    }
                }

                if (e.inputType === 'deleteContentForward' && posInLine === line.length && lineIdx < lines.length - 1) {
                    // Delete at end of line — would merge next line in
                    if (isTableStub(lines[lineIdx + 1])) {
                        e.preventDefault();
                        // Move cursor to start of line after the table block
                        let targetIdx = lineIdx + 1;
                        while (targetIdx < lines.length && isTableStub(lines[targetIdx])) targetIdx++;
                        if (targetIdx < lines.length) {
                            textarea.selectionStart = textarea.selectionEnd = getLineStartPos(targetIdx);
                        }
                        return;
                    }
                }
            }

            // Selection spans across stub lines — prevent
            if (selStart !== selEnd) {
                const startLineIdx = getLineIndexAtPos(selStart);
                const endLineIdx = getLineIndexAtPos(selEnd);
                for (let i = startLineIdx; i <= endLineIdx; i++) {
                    if (isTableStub(getLineByIndex(i))) {
                        e.preventDefault();
                        return;
                    }
                }
            }
        }

        // Prevent typing/pasting over stub lines
        if (e.inputType === 'insertText' || e.inputType === 'insertFromPaste' ||
            e.inputType === 'insertFromDrop' || e.inputType === 'insertReplacementText') {
            const lineIdx = getLineIndexAtPos(selStart);
            if (isTableStub(getLineByIndex(lineIdx))) {
                e.preventDefault();
                openTableEditor();
                return;
            }
            // If selection spans stubs, prevent
            if (selStart !== selEnd) {
                const endLineIdx = getLineIndexAtPos(selEnd);
                for (let i = lineIdx; i <= endLineIdx; i++) {
                    if (isTableStub(getLineByIndex(i))) {
                        e.preventDefault();
                        return;
                    }
                }
            }
        }
    });


    // ==================== SMART ENTER ====================
    
    textarea.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            const { lineStart, lineEnd, text } = getLineAtCursor();
            const pos = textarea.selectionStart;
            const posInLine = pos - lineStart;
            
            // Check if in table (stub or real)
            if (isTableStub(text) || /^\s*\|.*\|\s*$/.test(text)) {
                e.preventDefault();
                if (isTableStub(text)) {
                    openTableEditor();
                } else {
                    handleTableEnter();
                }
                return;
            }
            
            // Check for list continuation
            const checkboxMatch = text.match(/^(\s*)([-+])\s+\[[ Xx]\]\s/);
            const listMatch = text.match(/^(\s*)([-+])\s/);
            const numMatch = text.match(/^(\s*)(\d+)\.\s/);
            
            let prefix = '';
            if (checkboxMatch) {
                prefix = checkboxMatch[1] + checkboxMatch[2] + ' [ ] ';
            } else if (listMatch) {
                prefix = listMatch[1] + listMatch[2] + ' ';
            } else if (numMatch) {
                prefix = numMatch[1] + (parseInt(numMatch[2]) + 1) + '. ';
            }
            
            // If line is empty list item, exit list mode
            if (prefix) {
                const content = text.replace(/^(\s*[-+]\s*\[[ Xx]\]\s*|\s*[-+]\s*|\s*\d+\.\s*)/, '');
                if (content.trim() === '') {
                    e.preventDefault();
                    replaceLine(lineStart, lineEnd, '');
                    textarea.selectionStart = textarea.selectionEnd = lineStart;
                    textarea.focus();
                    return;
                }
                
                // Continue list on new line
                e.preventDefault();
                const after = text.substring(posInLine);
                const before = text.substring(0, posInLine);
                const newText = before + '\n' + prefix + after;
                replaceLine(lineStart, lineEnd, newText);
                textarea.selectionStart = textarea.selectionEnd = lineStart + before.length + 1 + prefix.length;
                textarea.focus();
            }
            // Otherwise let default Enter behavior happen
        }
        
        // Tab for indent (or table navigation)
        if (e.key === 'Tab') {
            e.preventDefault();
            const { text } = getLineAtCursor();
            if (/^\s*\|.*\|\s*$/.test(text)) {
                // In table: Tab = next cell, Shift+Tab = prev cell
                if (e.shiftKey) {
                    navTableCell(-1, 0);
                } else {
                    tabToNextCellOrNewRow();
                }
            } else if (e.shiftKey) {
                dedent();
            } else {
                indent();
            }
        }
        
        // Cmd/Ctrl+Z for undo (browser native works)
        // Cmd/Ctrl+Shift+Z for redo (browser native works)
        
        // Comma-prefix shortcuts: ,h ,l ,t ,d ,s
        if (['h', 'l', 't', 'd', 's'].includes(e.key)) {
            const pos = textarea.selectionStart;
            if (pos >= 1 && textarea.value[pos - 1] === ',' && !e.isComposing) {
                e.preventDefault();
                handleCommaShortcut(e.key, pos);
            }
        }
    });

    
    // ==================== TABLE SUPPORT ====================
    
    const toolbarNormal = document.getElementById('toolbar-normal');
    const toolbarTable = document.getElementById('toolbar-table');
    const tableOverflow = document.getElementById('toolbar-table-overflow');
    let isInTable = false;
    
    function updateTableToolbar() {
        const { text } = getLineAtCursor();
        const inTable = isTableStub(text);
        
        if (inTable !== isInTable) {
            isInTable = inTable;
            if (inTable) {
                toolbarNormal.classList.add('hidden');
                toolbarTable.classList.add('active');
            } else {
                toolbarNormal.classList.remove('hidden');
                toolbarTable.classList.remove('active');
                tableOverflow.classList.remove('visible');
            }
        }
    }
    
    function handleTableEnter() {
        const { lineStart, lineEnd, text, lineIndex } = getLineAtCursor();
        const cells = parseTableCells(text);
        
        // If all cells empty, exit table
        if (cells.every(c => c.trim() === '')) {
            const lines = textarea.value.split('\n');
            lines.splice(lineIndex, 1, '');
            textarea.value = lines.join('\n');
            // Position cursor at the empty line
            let pos = 0;
            for (let i = 0; i < lineIndex; i++) pos += lines[i].length + 1;
            textarea.selectionStart = textarea.selectionEnd = pos;
            updateOverlay();
            scheduleSave();
            return;
        }
        
        // Add new row
        const colWidths = cells.map(c => Math.max(c.length, 3));
        const newRow = '| ' + colWidths.map(w => ' '.repeat(w)).join(' | ') + ' |';
        const lines = textarea.value.split('\n');
        lines.splice(lineIndex + 1, 0, newRow);
        textarea.value = lines.join('\n');
        
        // Position cursor in first cell of new row
        let pos = 0;
        for (let i = 0; i <= lineIndex; i++) pos += lines[i].length + 1;
        pos += 2; // After "| "
        textarea.selectionStart = textarea.selectionEnd = pos;
        updateOverlay();
        scheduleSave();
    }
    
    function parseTableCells(line) {
        const inner = line.trim().slice(1, -1);
        return inner.split('|').map(c => c.trim());
    }
    
    // Get display width of string (double-width chars count as 2)
    function displayWidth(str) {
        let width = 0;
        for (const char of str) {
            const code = char.codePointAt(0);
            // CJK ranges, fullwidth forms, and other double-width characters
            if (
                (code >= 0x1100 && code <= 0x115F) ||  // Hangul Jamo
                (code >= 0x2E80 && code <= 0x9FFF) ||  // CJK radicals, symbols, ideographs
                (code >= 0xAC00 && code <= 0xD7AF) ||  // Hangul Syllables
                (code >= 0xF900 && code <= 0xFAFF) ||  // CJK Compatibility Ideographs
                (code >= 0xFE10 && code <= 0xFE1F) ||  // Vertical forms
                (code >= 0xFE30 && code <= 0xFE6F) ||  // CJK Compatibility Forms
                (code >= 0xFF00 && code <= 0xFF60) ||  // Fullwidth ASCII
                (code >= 0xFFE0 && code <= 0xFFE6) ||  // Fullwidth symbols
                (code >= 0x20000 && code <= 0x2FFFF)   // CJK Extension B+
            ) {
                width += 2;
            } else {
                width += 1;
            }
        }
        return width;
    }
    
    // Pad string to target display width
    function padEndDisplay(str, targetWidth) {
        const currentWidth = displayWidth(str);
        const padding = targetWidth - currentWidth;
        return padding > 0 ? str + ' '.repeat(padding) : str;
    }
    
    // ==================== TABLE OPERATIONS ====================
    
    function findTableBounds(lineIndex) {
        const lines = textarea.value.split('\n');
        let start = lineIndex, end = lineIndex;
        const isTableLine = (l) => isTableStub(l) || /^\s*\|.*\|\s*$/.test(l);
        while (start > 0 && isTableLine(lines[start - 1])) start--;
        while (end < lines.length - 1 && isTableLine(lines[end + 1])) end++;
        return { start, end };
    }
    
    function alignTable() {
        const { lineIndex } = getLineAtCursor();
        const lines = textarea.value.split('\n');
        const { start, end } = findTableBounds(lineIndex);
        
        // Find max display width per column
        const allCells = [];
        for (let i = start; i <= end; i++) {
            if (!/^\s*\|[-+]+\|\s*$/.test(lines[i])) {
                allCells.push(parseTableCells(lines[i]));
            }
        }
        if (allCells.length === 0) return;
        
        const colCount = Math.max(...allCells.map(r => r.length));
        const colWidths = [];
        for (let c = 0; c < colCount; c++) {
            colWidths[c] = Math.max(3, ...allCells.map(r => displayWidth(r[c] || '')));
        }
        
        // Rebuild table
        for (let i = start; i <= end; i++) {
            if (/^\s*\|[-+]+\|\s*$/.test(lines[i])) {
                lines[i] = '|' + colWidths.map(w => '-'.repeat(w + 2)).join('+') + '|';
            } else {
                const cells = parseTableCells(lines[i]);
                lines[i] = '| ' + colWidths.map((w, c) => padEndDisplay(cells[c] || '', w)).join(' | ') + ' |';
            }
        }
        
        textarea.value = lines.join('\n');
        updateOverlay();
        scheduleSave();
    }
    
    function addTableRow() {
        const { lineIndex } = getLineAtCursor();
        const lines = textarea.value.split('\n');
        const cells = parseTableCells(lines[lineIndex]);
        const colWidths = cells.map(c => Math.max(displayWidth(c), 3));
        const newRow = '| ' + colWidths.map(w => ' '.repeat(w)).join(' | ') + ' |';
        lines.splice(lineIndex + 1, 0, newRow);
        textarea.value = lines.join('\n');
        updateOverlay();
        scheduleSave();
    }
    
    function deleteTableRow() {
        const { lineIndex } = getLineAtCursor();
        const lines = textarea.value.split('\n');
        lines.splice(lineIndex, 1);
        textarea.value = lines.join('\n');
        updateOverlay();
        scheduleSave();
    }
    
    function addTableColumn() {
        const { lineIndex } = getLineAtCursor();
        const lines = textarea.value.split('\n');
        const { start, end } = findTableBounds(lineIndex);
        
        for (let i = start; i <= end; i++) {
            if (/^\s*\|[-+]+\|\s*$/.test(lines[i])) {
                // Separator line: add another column of dashes
                lines[i] = lines[i].slice(0, -1) + '+------|';
            } else {
                // Data line: add a new empty cell by keeping the closing | and adding a new one
                lines[i] = lines[i].slice(0, -1) + ' |      |';
            }
        }
        textarea.value = lines.join('\n');
        alignTable();
    }
    
    function deleteTableColumn() {
        const { lineIndex } = getLineAtCursor();
        const lines = textarea.value.split('\n');
        const { start, end } = findTableBounds(lineIndex);
        
        for (let i = start; i <= end; i++) {
            const cells = parseTableCells(lines[i]);
            if (cells.length > 1) {
                cells.pop();
                if (/^\s*\|[-+]+\|\s*$/.test(lines[i])) {
                    lines[i] = '|' + cells.map(() => '---').join('+') + '|';
                } else {
                    lines[i] = '| ' + cells.join(' | ') + ' |';
                }
            }
        }
        textarea.value = lines.join('\n');
        alignTable();
    }
    
    function moveTableColumn(direction) {
        // direction: -1 = left, +1 = right
        const { lineIndex } = getLineAtCursor();
        const lines = textarea.value.split('\n');
        const { start, end } = findTableBounds(lineIndex);
        
        // Find current cell index
        const pos = textarea.selectionStart;
        let lineStart = 0;
        for (let i = 0; i < lineIndex; i++) lineStart += lines[i].length + 1;
        const posInLine = pos - lineStart;
        const cellBounds = getCellBoundaries(lines[lineIndex]);
        let cellIndex = 0;
        for (let i = 0; i < cellBounds.length; i++) {
            const [s, e] = cellBounds[i];
            if (posInLine >= s && posInLine <= e + 1) {
                cellIndex = i;
                break;
            }
        }
        
        const numCells = parseTableCells(lines[lineIndex]).length;
        const newIndex = cellIndex + direction;
        
        // Can't move outside bounds
        if (newIndex < 0 || newIndex >= numCells) return;
        
        // Swap columns in all rows
        for (let i = start; i <= end; i++) {
            const cells = parseTableCells(lines[i]);
            if (cells.length > Math.max(cellIndex, newIndex)) {
                const temp = cells[cellIndex];
                cells[cellIndex] = cells[newIndex];
                cells[newIndex] = temp;
                
                if (/^\s*\|[-+]+\|\s*$/.test(lines[i])) {
                    lines[i] = '|' + cells.map(() => '---').join('+') + '|';
                } else {
                    lines[i] = '| ' + cells.join(' | ') + ' |';
                }
            }
        }
        
        textarea.value = lines.join('\n');
        alignTable();
        
        // Reposition cursor to the moved column
        const newLines = textarea.value.split('\n');
        let newPos = 0;
        for (let i = 0; i < lineIndex; i++) newPos += newLines[i].length + 1;
        const newBounds = getCellBoundaries(newLines[lineIndex]);
        if (newBounds[newIndex]) {
            newPos += newBounds[newIndex][0] + 1;
        }
        textarea.selectionStart = textarea.selectionEnd = newPos;
        textarea.focus();
    }
    
    function addTableSeparator() {
        const { lineIndex } = getLineAtCursor();
        const lines = textarea.value.split('\n');
        const cells = parseTableCells(lines[lineIndex]);
        const sep = '|' + cells.map(c => '-'.repeat(Math.max(c.length + 2, 5))).join('+') + '|';
        lines.splice(lineIndex + 1, 0, sep);
        textarea.value = lines.join('\n');
        updateOverlay();
        scheduleSave();
    }
    
    function moveTableRow(direction) {
        const { lineIndex, start } = getLineAtCursor();
        const lines = textarea.value.split('\n');
        const { tableStart, tableEnd } = findTableBounds(lineIndex);
        
        // Can't move if not in table or trying to move outside bounds
        const newIndex = lineIndex + direction;
        if (newIndex < tableStart || newIndex > tableEnd) return;
        
        // Swap rows
        const temp = lines[lineIndex];
        lines[lineIndex] = lines[newIndex];
        lines[newIndex] = temp;
        
        textarea.value = lines.join('\n');
        
        // Move cursor to new position
        let newPos = 0;
        for (let i = 0; i < newIndex; i++) {
            newPos += lines[i].length + 1;
        }
        newPos += start - lines.slice(0, lineIndex).join('\n').length - 1;
        if (newPos < 0) newPos = 0;
        
        textarea.setSelectionRange(newPos, newPos);
        updateOverlay();
        scheduleSave();
    }
    
    // ==================== TOOLBAR CLICK HANDLERS ====================
    
    const toolbar = document.getElementById('toolbar-normal');
    const overflowMenu = document.getElementById('toolbar-overflow');
    
    function closeOverflow() {
        overflowMenu.classList.remove('open');
        tableOverflow.classList.remove('visible');
    }
    
    document.addEventListener('click', closeOverflow);
    
    toolbar.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        
        const action = btn.dataset.action;
        switch (action) {
            case 'heading': toggleHeading(); break;
            case 'list': toggleList(); break;
            case 'indent': indent(); break;
            case 'dedent': dedent(); break;
            case 'link': openLinkModal(); break;
            case 'image': openImagePicker(); break;
            case 'voice': openVoiceRecorder(); break;
            case 'timestamp': insertTimestamp(); break;
            case 'undo': performUndo(); break;
            case 'redo': performRedo(); break;
            case 'more': overflowMenu.classList.toggle('open'); break;
            case 'cycle-fold': cycleFold(); break;
            case 'table': insertTable(); break;
            case 'todo-cycle': cycleTodo(); break;
            case 'move-up': moveBlockUp(); break;
            case 'move-down': moveBlockDown(); break;
            case 'properties': openPropertiesModal(); break;
            case 'versions': openVersionsModal(); break;
        }
    });

    
    // Also handle clicks in overflow menu (same actions)
    overflowMenu.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        
        const action = btn.dataset.action;

        switch (action) {
            case 'todo-cycle': cycleTodo(); break;
            case 'redo': performRedo(); break;
            case 'table': insertTable(); break;
            case 'move-up': moveBlockUp(); break;
            case 'move-down': moveBlockDown(); break;
            case 'properties': openPropertiesModal(); break;
            case 'versions': openVersionsModal(); break;
            case 'summarize': summarizeContent(); break;
        }
        // Don't close menu for move actions (user may want to move multiple times)
        if (action !== 'move-up' && action !== 'move-down') {
            closeOverflow();
        }
    });

    
    toolbarTable.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        
        const action = btn.dataset.tableAction || btn.dataset.action;
        
        // With table stubs, all table actions go through the modal editor
        const { text } = getLineAtCursor();
        if (isTableStub(text) && action !== 'undo') {
            openTableEditor();
            return;
        }
        
        switch (action) {
            case 'edit': openTableEditor(); return;
            case 'nav-left': navTableCell(-1, 0); break;
            case 'nav-right': navTableCell(1, 0); break;
            case 'nav-up': navTableCell(0, -1); break;
            case 'nav-down': navTableCell(0, 1); break;
            case 'add-row': addTableRow(); break;
            case 'undo': performUndo(); break;
            case 'table-more': tableOverflow.classList.toggle('visible'); break;
        }
        textarea.focus();
    });

    
    tableOverflow.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        
        const action = btn.dataset.tableAction;
        switch (action) {
            case 'add-row': addTableRow(); break;
            case 'del-row': deleteTableRow(); break;
            case 'add-col': addTableColumn(); break;
            case 'del-col': deleteTableColumn(); break;
            case 'move-row-up': moveTableRow(-1); break;
            case 'move-row-down': moveTableRow(1); break;
            case 'move-col-left': moveTableColumn(-1); break;
            case 'move-col-right': moveTableColumn(1); break;
            case 'align': alignTable(); break;
        }
        tableOverflow.classList.remove('visible');
        textarea.focus();
    });

    
    // ==================== HELPER FUNCTIONS ====================
    
    // Global fold cycle state
    let foldCycleState = -1; // Start with all open (last state)
    let foldLevels = []; // Cached header levels in document
    
    function cycleFold() {
        const lines = textarea.value.split('\n');
        
        // Find all headers and their levels
        const headers = [];
        lines.forEach((line, i) => {
            const match = line.match(/^(\*+)\s/);
            if (match) {
                headers.push({ index: i, level: match[1].length, text: line.trim() });
            }
        });

        
        if (headers.length === 0) return;
        
        // Find unique levels
        const levels = [...new Set(headers.map(h => h.level))].sort((a, b) => a - b);
        foldLevels = levels;
        
        // Cycle through: fold level 1, fold level 2, ..., all open
        foldCycleState = (foldCycleState + 1) % (foldLevels.length + 1);
        
        // First unfold everything
        foldedHeaders.clear();
        
        // If not in the "all open" state, fold headers at the current level
        if (foldCycleState < foldLevels.length) {
            const foldLevel = foldLevels[foldCycleState];
            headers.forEach(h => {
                if (h.level === foldLevel) {
                    foldedHeaders.add(h.text);
                }
            });

        }
        
        updateOverlay();
        textarea.focus();
    }
    
    function insertTimestamp() {
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const dayName = dayNames[now.getDay()];
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        const timestamp = `<${year}-${month}-${day} ${dayName} ${hours}:${minutes}>`;
        insertAtCursor(timestamp);
    }

    function insertTable() {
        const { lineStart, lineEnd, text } = getLineAtCursor();
        const trimmed = text.trim();
        
        if (trimmed) {
            // There's text on the line - parse it into columns
            let columns;
            if (trimmed.includes('|')) {
                columns = trimmed.split('|').map(c => c.trim()).filter(c => c);
            } else if (trimmed.includes(',')) {
                columns = trimmed.split(',').map(c => c.trim()).filter(c => c);
            } else {
                columns = trimmed.split(/\s+/).filter(c => c);
            }
            
            if (columns.length > 0) {
                insertTableFromColumns(columns, lineStart, lineEnd);
                return;
            }
        }
        
        // Empty line - open table editor
        openTableEditor();
    }
    
    function insertTableFromColumns(columns, lineStart, lineEnd) {
        saveUndoStateImmediate();
        const headerRow = '| ' + columns.join(' | ') + ' |';
        const sepRow = '|' + columns.map(c => '-'.repeat(Math.max(c.length + 2, 5))).join('+') + '|';
        const dataRow = '| ' + columns.map(c => ' '.repeat(Math.max(c.length, 3))).join(' | ') + ' |';
        const table = headerRow + '\n' + sepRow + '\n' + dataRow;
        
        // Replace current line with the table
        textarea.value = textarea.value.substring(0, lineStart) + table + textarea.value.substring(lineEnd);
        
        // Position cursor in the first data cell
        const dataRowStart = lineStart + headerRow.length + 1 + sepRow.length + 1;
        textarea.selectionStart = textarea.selectionEnd = dataRowStart + 2; // After "| "
        
        updateOverlay();
        scheduleSave();
        textarea.focus();
    }
    
    // ==================== TIMESTAMP EDIT MODAL ====================

    function showTimestampEditModal(lineIndex) {
        const lines = textarea.value.split('\n');
        const line = lines[lineIndex];
        if (!line) return;

        const TIMESTAMP_RE = /<(\d{4}-\d{2}-\d{2})\s+(\w{3})(?:\s+(\d{2}:\d{2}))?>/;
        const match = line.match(TIMESTAMP_RE);
        if (!match) return;

        const dateStr = match[1];
        const dayName = match[2];
        const timeStr = match[3] || '';
        const fullTimestamp = match[0];

        // Find position of timestamp in the line
        const tsIndex = line.indexOf(fullTimestamp);
        let pos = 0;
        for (let i = 0; i < lineIndex; i++) {
            pos += lines[i].length + 1;
        }
        const tsFrom = pos + tsIndex;
        const tsTo = tsFrom + fullTimestamp.length;

        // Create modal using same classes as properties modal
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay open';
        overlay.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <span class="modal-title">Edit Timestamp</span>
                    <button type="button" class="modal-close" id="ts-edit-cancel">✕</button>
                </div>
                <div class="modal-body">
                    <label class="modal-label">
                        Date
                        <input type="date" class="modal-input" id="ts-edit-date" value="${dateStr}">
                    </label>
                    <label class="modal-label">
                        Time
                        <input type="time" class="modal-input" id="ts-edit-time" value="${timeStr}" step="60">
                    </label>
                </div>
                <div class="modal-footer">
                    <button type="button" class="modal-btn modal-btn-secondary" id="ts-edit-delete">Remove</button>
                    <div class="modal-footer-spacer"></div>
                    <button type="button" class="modal-btn modal-btn-primary" id="ts-edit-save">Save</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        document.getElementById('ts-edit-cancel').addEventListener('click', () => {
            overlay.remove();
            textarea.focus();
        });

        document.getElementById('ts-edit-delete').addEventListener('click', () => {
            saveUndoStateImmediate();
            // Replace timestamp with nothing (removes it entirely)
            textarea.value = textarea.value.substring(0, tsFrom) + textarea.value.substring(tsTo);
            // Move cursor to where timestamp was
            textarea.selectionStart = textarea.selectionEnd = tsFrom;
            updateOverlay();
            scheduleSave();
            overlay.remove();
            textarea.focus();
        });

        document.getElementById('ts-edit-save').addEventListener('click', () => {
            const dateInput = document.getElementById('ts-edit-date');
            const timeInput = document.getElementById('ts-edit-time');
            if (!dateInput.value) {
                overlay.remove();
                textarea.focus();
                return;
            }

            const d = new Date(dateInput.value + 'T12:00:00');
            const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            const newDayName = dayNames[d.getDay()];
            let newTs = '<' + dateInput.value + ' ' + newDayName;
            if (timeInput.value) {
                newTs += ' ' + timeInput.value;
            }
            newTs += '>';

            saveUndoStateImmediate();
            textarea.value = textarea.value.substring(0, tsFrom) + newTs + textarea.value.substring(tsTo);
            textarea.selectionStart = textarea.selectionEnd = tsFrom + newTs.length;
            updateOverlay();
            scheduleSave();
            overlay.remove();
            textarea.focus();
        });

        // Close on background tap
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                overlay.remove();
                textarea.focus();
            }
        });
    }
    
    // ==================== DEADLINE/SCHEDULED MENU ====================
    
    function showDeadlineMenu(lineIndex) {
        const lines = textarea.value.split('\n');
        const line = lines[lineIndex];
        if (!line) return;
        
        // Check if next line already has DEADLINE/SCHEDULED
        const nextLine = lines[lineIndex + 1] || '';
        const hasDeadline = /^\s*DEADLINE:/.test(nextLine);
        const hasScheduled = /^\s*SCHEDULED:/.test(nextLine);
        
        // Create menu overlay
        const overlay = document.createElement('div');
        overlay.className = 'deadline-menu-overlay';
        overlay.innerHTML = `
            <div class="deadline-menu">
                <div class="deadline-menu-title">Set Date</div>
                <div class="deadline-menu-options">
                    <button type="button" data-action="deadline" class="deadline-menu-btn${hasDeadline ? ' active' : ''}">
                        <span class="deadline-menu-icon">⏰</span>
                        <span>Deadline</span>
                    </button>
                    <button type="button" data-action="scheduled" class="deadline-menu-btn${hasScheduled ? ' active' : ''}">
                        <span class="deadline-menu-icon">📅</span>
                        <span>Scheduled</span>
                    </button>
                </div>
                ${hasDeadline || hasScheduled ? '<button type="button" data-action="remove" class="deadline-menu-remove">Remove dates</button>' : ''}
                <button type="button" data-action="cancel" class="deadline-menu-cancel">Cancel</button>
            </div>
        `;
        document.body.appendChild(overlay);
        
        // Handle clicks
        overlay.addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
            
            const action = btn.dataset.action;
            overlay.remove();
            
            if (action === 'cancel') return;
            
            if (action === 'remove') {
                removeDeadlineScheduled(lineIndex);
                return;
            }
            
            // Show date picker
            showDatePicker(lineIndex, action);
        });

    }
    
    function showDatePicker(lineIndex, type) {
        const overlay = document.createElement('div');
        overlay.className = 'deadline-menu-overlay';
        
        // Default to tomorrow for deadline, today for scheduled
        const defaultDate = new Date();
        if (type === 'deadline') defaultDate.setDate(defaultDate.getDate() + 1);
        const dateStr = defaultDate.toISOString().split('T')[0];
        
        // Scheduled can have time ranges (for meetings)
        const timeFields = type === 'scheduled' ? `
            <div class="deadline-time-row">
                <input type="time" class="deadline-time-input" placeholder="Start">
                <span class="deadline-time-sep">–</span>
                <input type="time" class="deadline-time-end" placeholder="End">
            </div>
        ` : `
            <input type="time" class="deadline-time-input" placeholder="Time (optional)">
        `;
        
        overlay.innerHTML = `
            <div class="deadline-menu">
                <div class="deadline-menu-title">${type === 'deadline' ? 'Deadline' : 'Scheduled'}</div>
                <input type="date" class="deadline-date-input" value="${dateStr}">
                ${timeFields}
                <div class="deadline-menu-actions">
                    <button type="button" data-action="cancel" class="deadline-menu-cancel">Cancel</button>
                    <button type="button" data-action="set" class="deadline-menu-set">Set</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        
        const dateInput = overlay.querySelector('.deadline-date-input');
        const timeInput = overlay.querySelector('.deadline-time-input');
        const timeEndInput = overlay.querySelector('.deadline-time-end');
        dateInput.focus();
        
        overlay.addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
            
            const action = btn.dataset.action;
            if (action === 'cancel') {
                overlay.remove();
                return;
            }
            
            if (action === 'set') {
                const date = dateInput.value;
                const time = timeInput ? timeInput.value : '';
                const timeEnd = timeEndInput ? timeEndInput.value : '';
                if (date) {
                    insertDeadlineScheduled(lineIndex, type, date, time, timeEnd);
                }
                overlay.remove();
            }
        });

    }
    
    function formatOrgDate(dateStr, timeStr, timeEndStr) {
        const date = new Date(dateStr + 'T12:00:00');
        const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const dayName = days[date.getDay()];
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        
        let result = `${year}-${month}-${day} ${dayName}`;
        if (timeStr) {
            result += ` ${timeStr}`;
            if (timeEndStr) {
                result += `-${timeEndStr}`;
            }
        }
        return result;
    }
    
    function insertDeadlineScheduled(lineIndex, type, dateStr, timeStr, timeEndStr) {
        const lines = textarea.value.split('\n');
        const keyword = type === 'deadline' ? 'DEADLINE' : 'SCHEDULED';
        const orgDate = formatOrgDate(dateStr, timeStr, timeEndStr);
        const newLine = `${keyword}: <${orgDate}>`;
        
        // Check if next line already has DEADLINE or SCHEDULED
        const nextLine = lines[lineIndex + 1] || '';
        const hasTimestamp = /^\s*(DEADLINE|SCHEDULED):/.test(nextLine);
        
        if (hasTimestamp) {
            // Check if it's the same type - replace it
            if (nextLine.includes(keyword + ':')) {
                lines[lineIndex + 1] = newLine;
            } else {
                // Different type - add both on same line
                const otherMatch = nextLine.match(/^\s*(DEADLINE|SCHEDULED):\s*<[^>]+>/);
                if (otherMatch) {
                    lines[lineIndex + 1] = `${newLine} ${otherMatch[0].trim()}`;
                }
            }
        } else {
            // Insert new line after the heading
            lines.splice(lineIndex + 1, 0, newLine);
        }
        
        textarea.value = lines.join('\n');
        updateOverlay();
        scheduleSave();
    }
    
    function removeDeadlineScheduled(lineIndex) {
        const lines = textarea.value.split('\n');
        const nextLine = lines[lineIndex + 1] || '';
        
        if (/^\s*(DEADLINE|SCHEDULED):/.test(nextLine)) {
            lines.splice(lineIndex + 1, 1);
            textarea.value = lines.join('\n');
            updateOverlay();
            scheduleSave();
        }
    }
    
    function cycleTodo() {
        const { firstLineStart, lastLineEnd, lines } = getSelectedLines();
        
        const newLines = lines.map(line => {
            // Skip empty lines and org syntax (except headers and lists)
            if (line.trim() === '' || /^#\+/.test(line)) {
                return line;
            }
            
            // Handle headers: TODO -> DONE -> plain
            if (/^\*+\s+TODO\s/.test(line)) {
                return line.replace(/^(\*+\s+)TODO\s/, '$1DONE ');
            } else if (/^\*+\s+DONE\s/.test(line)) {
                return line.replace(/^(\*+\s+)DONE\s/, '$1');
            } else if (/^\*+\s/.test(line)) {
                return line.replace(/^(\*+\s)/, '$1TODO ');
            }
            
            // Handle checkbox lists: [ ] -> [X] -> plain list -> [ ]
            if (/^(\s*)[-+]\s\[X\]\s/.test(line)) {
                return line.replace(/^(\s*)[-+]\s\[X\]\s/, '$1- ');
            } else if (/^(\s*)[-+]\s\[\s?\]\s/.test(line)) {
                return line.replace(/^(\s*)[-+]\s\[\s?\]\s/, '$1- [X] ');
            } else if (/^(\s*)[-+]\s/.test(line)) {
                return line.replace(/^(\s*)[-+]\s/, '$1- [ ] ');
            }
            
            // Handle plain text: convert to checkbox
            const indent = line.match(/^(\s*)/)[1];
            return indent + '- [ ] ' + line.trimStart();
        });

        
        replaceLines(firstLineStart, lastLineEnd, newLines);
        textarea.focus();
    }
    
    // Get the range of lines for a header's subtree (header + all children)
    function getHeaderSubtree(lines, headerLineIndex) {
        const headerMatch = lines[headerLineIndex].match(/^(\*+)\s/);
        if (!headerMatch) return { start: headerLineIndex, end: headerLineIndex };
        
        const level = headerMatch[1].length;
        let end = headerLineIndex;
        
        // Find where this subtree ends (next header of same or higher level, or end of file)
        for (let i = headerLineIndex + 1; i < lines.length; i++) {
            const nextMatch = lines[i].match(/^(\*+)\s/);
            if (nextMatch && nextMatch[1].length <= level) {
                break;
            }
            end = i;
        }
        
        return { start: headerLineIndex, end };
    }
    
    // Find the previous sibling subtree for a header
    function findPrevSibling(lines, headerLineIndex) {
        const headerMatch = lines[headerLineIndex].match(/^(\*+)\s/);
        if (!headerMatch) return null;
        
        const level = headerMatch[1].length;
        
        // Search backwards for a header of same level
        for (let i = headerLineIndex - 1; i >= 0; i--) {
            const prevMatch = lines[i].match(/^(\*+)\s/);
            if (prevMatch) {
                if (prevMatch[1].length === level) {
                    return getHeaderSubtree(lines, i);
                } else if (prevMatch[1].length < level) {
                    // Hit parent header, no sibling above
                    return null;
                }
            }
        }
        return null;
    }
    
    // Find the next sibling subtree for a header
    function findNextSibling(lines, headerLineIndex) {
        const subtree = getHeaderSubtree(lines, headerLineIndex);
        const headerMatch = lines[headerLineIndex].match(/^(\*+)\s/);
        if (!headerMatch) return null;
        
        const level = headerMatch[1].length;
        
        // Look at the line after our subtree ends
        const nextLineIndex = subtree.end + 1;
        if (nextLineIndex >= lines.length) return null;
        
        const nextMatch = lines[nextLineIndex].match(/^(\*+)\s/);
        if (nextMatch && nextMatch[1].length === level) {
            return getHeaderSubtree(lines, nextLineIndex);
        }
        
        return null;
    }
    
    function moveBlockUp() {
        const { lineIndex, text } = getLineAtCursor();
        if (lineIndex === 0) return;
        const lines = textarea.value.split('\n');
        
        // Check if current line is a header
        const headerMatch = text.match(/^(\*+)\s/);
        
        if (headerMatch) {
            // Move entire subtree
            const subtree = getHeaderSubtree(lines, lineIndex);
            const prevSibling = findPrevSibling(lines, lineIndex);
            
            if (prevSibling) {
                // Extract subtree lines
                const subtreeLines = lines.splice(subtree.start, subtree.end - subtree.start + 1);
                // Insert before previous sibling
                lines.splice(prevSibling.start, 0, ...subtreeLines);
                
                textarea.value = lines.join('\n');
                // Position cursor at new location of header
                let pos = 0;
                for (let i = 0; i < prevSibling.start; i++) pos += lines[i].length + 1;
                textarea.selectionStart = textarea.selectionEnd = pos;
            }
        } else {
            // Non-header: just swap single line
            [lines[lineIndex - 1], lines[lineIndex]] = [lines[lineIndex], lines[lineIndex - 1]];
            textarea.value = lines.join('\n');
            let pos = 0;
            for (let i = 0; i < lineIndex - 1; i++) pos += lines[i].length + 1;
            textarea.selectionStart = textarea.selectionEnd = pos;
        }
        
        updateOverlay();
        scheduleSave();
        scrollCursorToCenter();
    }
    
    function moveBlockDown() {
        const { lineIndex, text } = getLineAtCursor();
        const lines = textarea.value.split('\n');
        if (lineIndex >= lines.length - 1) return;
        
        // Check if current line is a header
        const headerMatch = text.match(/^(\*+)\s/);
        
        if (headerMatch) {
            // Move entire subtree
            const subtree = getHeaderSubtree(lines, lineIndex);
            const nextSibling = findNextSibling(lines, lineIndex);
            
            if (nextSibling) {
                // Extract next sibling's lines first (they come after)
                const nextLines = lines.splice(nextSibling.start, nextSibling.end - nextSibling.start + 1);
                // Insert them before current subtree
                lines.splice(subtree.start, 0, ...nextLines);
                
                textarea.value = lines.join('\n');
                // Position cursor at new location of header
                let pos = 0;
                const newHeaderIndex = subtree.start + nextLines.length;
                for (let i = 0; i < newHeaderIndex; i++) pos += lines[i].length + 1;
                textarea.selectionStart = textarea.selectionEnd = pos;
            }
        } else {
            // Non-header: just swap single line
            [lines[lineIndex], lines[lineIndex + 1]] = [lines[lineIndex + 1], lines[lineIndex]];
            textarea.value = lines.join('\n');
            let pos = 0;
            for (let i = 0; i <= lineIndex; i++) pos += lines[i].length + 1;
            textarea.selectionStart = textarea.selectionEnd = pos;
        }
        
        updateOverlay();
        scheduleSave();
        scrollCursorToCenter();
    }
    
    // Helper to find cell boundaries by scanning for | characters
    function getCellBoundaries(tableLine) {
        const bounds = [];
        for (let i = 0; i < tableLine.length; i++) {
            if (tableLine[i] === '|') bounds.push(i);
        }
        // Return pairs: [ [start, end], [start, end], ... ]
        const cells = [];
        for (let i = 0; i < bounds.length - 1; i++) {
            cells.push([bounds[i] + 1, bounds[i + 1] - 1]); // +1/-1 to exclude the | chars
        }
        return cells;
    }
    
    function navTableCell(dx, dy) {
        // First, find current cell index before aligning
        let { lineIndex } = getLineAtCursor();
        let lines = textarea.value.split('\n');
        let line = lines[lineIndex];
        
        const pos = textarea.selectionStart;
        let lineStart = 0;
        for (let i = 0; i < lineIndex; i++) lineStart += lines[i].length + 1;
        const posInLine = pos - lineStart;
        
        let cellBounds = getCellBoundaries(line);
        let cellIndex = 0;
        for (let i = 0; i < cellBounds.length; i++) {
            const [start, end] = cellBounds[i];
            if (posInLine >= start && posInLine <= end + 1) {
                cellIndex = i;
                break;
            }
        }
        
        // Align the table (this may change line lengths)
        alignTable();
        
        // Re-read lines after alignment
        lines = textarea.value.split('\n');
        line = lines[lineIndex];
        cellBounds = getCellBoundaries(line);
        
        // Move
        let newLine = lineIndex + dy;
        let newCell = cellIndex + dx;
        
        // Wrap to next/prev row
        if (newCell < 0 && newLine > 0) {
            newLine--;
            // Skip separator going up
            while (newLine >= 0 && /^\s*\|[-+]+\|\s*$/.test(lines[newLine])) newLine--;
            if (newLine >= 0) {
                const prevBounds = getCellBoundaries(lines[newLine] || '');
                newCell = prevBounds.length - 1;
            }
        } else if (newCell >= cellBounds.length && newLine < lines.length - 1) {
            newLine++;
            // Skip separator going down
            while (newLine < lines.length && /^\s*\|[-+]+\|\s*$/.test(lines[newLine])) newLine++;
            newCell = 0;
        }
        
        // Skip separator lines for vertical movement
        while (newLine >= 0 && newLine < lines.length && /^\s*\|[-+]+\|\s*$/.test(lines[newLine])) {
            newLine += dy || (dx > 0 ? 1 : -1);
        }
        
        if (newLine < 0 || newLine >= lines.length) return;
        if (!/^\s*\|.*\|\s*$/.test(lines[newLine])) return;
        
        // Position cursor in target cell (after the leading space)
        let newPos = 0;
        for (let i = 0; i < newLine; i++) newPos += lines[i].length + 1;
        const targetBounds = getCellBoundaries(lines[newLine]);
        newCell = Math.max(0, Math.min(newCell, targetBounds.length - 1));
        if (targetBounds[newCell]) {
            newPos += targetBounds[newCell][0] + 1; // +1 to skip the space after |
        }
        
        textarea.selectionStart = textarea.selectionEnd = newPos;
        textarea.focus();
    }
    
    // Tab moves to next cell, or creates a new row if at last cell
    function tabToNextCellOrNewRow() {
        var info = getLineAtCursor();
        var lineIndex = info.lineIndex;
        var lines = textarea.value.split('\n');
        var line = lines[lineIndex];
        
        var pos = textarea.selectionStart;
        var lineStart = 0;
        for (var i = 0; i < lineIndex; i++) lineStart += lines[i].length + 1;
        var posInLine = pos - lineStart;
        
        var cellBounds = getCellBoundaries(line);
        var cellIndex = 0;
        for (var j = 0; j < cellBounds.length; j++) {
            var bounds = cellBounds[j];
            if (posInLine >= bounds[0] && posInLine <= bounds[1] + 1) {
                cellIndex = j;
                break;
            }
        }
        
        // Are we at the last cell?
        var isLastCell = cellIndex >= cellBounds.length - 1;
        
        // Check if next line exists and is a data row (not separator, not outside table)
        var nextLineIndex = lineIndex + 1;
        var nextLineIsTableData = nextLineIndex < lines.length && 
            /^\s*\|.*\|\s*$/.test(lines[nextLineIndex]) &&
            !/^\s*\|[-+]+\|\s*$/.test(lines[nextLineIndex]);
        var nextLineIsSeparator = nextLineIndex < lines.length &&
            /^\s*\|[-+]+\|\s*$/.test(lines[nextLineIndex]);
        
        if (isLastCell) {
            // At last cell: if next line is a data row, go to its first cell
            // If next line is separator, skip it and check the one after
            // Otherwise, create a new row
            var targetLineIndex = nextLineIndex;
            if (nextLineIsSeparator && targetLineIndex + 1 < lines.length) {
                targetLineIndex++;
            }
            
            var targetIsDataRow = targetLineIndex < lines.length &&
                /^\s*\|.*\|\s*$/.test(lines[targetLineIndex]) &&
                !/^\s*\|[-+]+\|\s*$/.test(lines[targetLineIndex]);
            
            if (targetIsDataRow) {
                // Navigate to first cell of that row
                alignTable();
                lines = textarea.value.split('\n');
                var newPos = 0;
                for (var k = 0; k < targetLineIndex; k++) newPos += lines[k].length + 1;
                var targetBounds = getCellBoundaries(lines[targetLineIndex]);
                if (targetBounds[0]) {
                    newPos += targetBounds[0][0] + 1;
                }
                textarea.selectionStart = textarea.selectionEnd = newPos;
            } else {
                // Create new row and position in first cell
                addTableRow();
                alignTable();
                lines = textarea.value.split('\n');
                var newRowIndex = lineIndex + 1;
                var newPos2 = 0;
                for (var m = 0; m < newRowIndex; m++) newPos2 += lines[m].length + 1;
                var newBounds = getCellBoundaries(lines[newRowIndex]);
                if (newBounds[0]) {
                    newPos2 += newBounds[0][0] + 1;
                }
                textarea.selectionStart = textarea.selectionEnd = newPos2;
            }
        } else {
            // Not at last cell: just navigate right
            navTableCell(1, 0);
        }
        textarea.focus();
    }
    
    // ==================== LINK MODAL ====================
    
    const linkModal = document.getElementById('link-modal');
    const linkPageSearch = document.getElementById('link-page-search');
    const linkPageResults = document.getElementById('link-page-results');
    const linkPageSelected = document.getElementById('link-page-selected');
    const linkPageDescription = document.getElementById('link-page-description');
    const linkUrlInput = document.getElementById('link-url');
    const linkDescInput = document.getElementById('link-description');
    let selectedPage = null;
    let editingLink = null;
    let linkInsertPos = null;
    let linkInsertEnd = null;
    let linkSelectedText = null;
    
    function openLinkModal() {
        linkInsertPos = textarea.selectionStart;
        linkInsertEnd = textarea.selectionEnd;
        linkSelectedText = textarea.value.substring(linkInsertPos, linkInsertEnd);
        editingLink = findLinkAtCursor();
        
        // Reset state
        linkPageSearch.value = '';
        linkPageResults.innerHTML = '';
        linkPageResults.classList.remove('has-results');
        linkPageSelected.style.display = 'none';
        linkPageDescription.value = '';
        linkUrlInput.value = '';
        linkDescInput.value = '';
        selectedPage = null;
        
        // If text is selected and not editing an existing link, use it as description
        if (linkSelectedText && !editingLink) {
            linkDescInput.value = linkSelectedText;
            linkPageDescription.value = linkSelectedText;
        }
        
        if (editingLink) {
            // Editing existing link
            if (editingLink.url.startsWith('denote:')) {
                // Internal link - extract ID and populate
                const noteId = editingLink.url.replace('denote:', '');
                selectTab('page');
                linkPageDescription.value = editingLink.description || '';
                // Look up the note title and show as selected
                populateSelectedPage(noteId, editingLink.description);
            } else {
                selectTab('url');
                linkUrlInput.value = editingLink.url;
                linkDescInput.value = editingLink.description || '';
            }
            document.getElementById('link-modal-delete').style.display = '';
        } else {
            document.getElementById('link-modal-delete').style.display = 'none';
        }
        
        linkModal.classList.add('open');
        linkPageSearch.focus();
    }
    
    async function populateSelectedPage(noteId, description) {
        // Try to find the note by ID to get its title
        try {
            const response = await fetch(`/api/search?q=${encodeURIComponent(noteId)}`);
            const notes = await response.json();
            const note = notes.find(n => n.Identifier === noteId);
            if (note) {
                selectedPage = { id: note.Identifier, title: note.Title };
                linkPageSelected.querySelector('.link-page-selected-title').textContent = note.Title;
                linkPageSelected.style.display = '';
            } else {
                // Note not found, just use the ID
                selectedPage = { id: noteId, title: description || noteId };
                linkPageSelected.querySelector('.link-page-selected-title').textContent = description || noteId;
                linkPageSelected.style.display = '';
            }
        } catch (err) {
            // On error, just use what we have
            selectedPage = { id: noteId, title: description || noteId };
            linkPageSelected.querySelector('.link-page-selected-title').textContent = description || noteId;
            linkPageSelected.style.display = '';
        }
    }
    
    function findLinkAtCursor() {
        const pos = textarea.selectionStart;
        const text = textarea.value;
        const before = text.substring(0, pos);
        const lineStart = before.lastIndexOf('\n') + 1;
        const lineEnd = text.indexOf('\n', pos);
        const line = text.substring(lineStart, lineEnd === -1 ? text.length : lineEnd);
        const posInLine = pos - lineStart;
        
        const linkRegex = /\[\[([^\]]+)\](?:\[([^\]]+)\])?\]/g;
        let match;
        while ((match = linkRegex.exec(line)) !== null) {
            if (posInLine >= match.index && posInLine <= match.index + match[0].length) {
                return {
                    url: match[1],
                    description: match[2],
                    fullMatch: match[0],
                    start: lineStart + match.index,
                    end: lineStart + match.index + match[0].length
                };
            }
        }
        return null;
    }
    
    function selectTab(tabName) {
        document.querySelectorAll('.link-tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.link-tab-content').forEach(c => c.classList.remove('active'));
        document.querySelector(`.link-tab[data-tab="${tabName}"]`).classList.add('active');
        document.getElementById(`link-tab-${tabName}`).classList.add('active');
    }
    
    document.querySelectorAll('.link-tab').forEach(tab => {
        tab.addEventListener('click', () => selectTab(tab.dataset.tab));
    });

    
    document.getElementById('link-modal-close').addEventListener('click', () => linkModal.classList.remove('open'));
    document.getElementById('link-modal-cancel').addEventListener('click', () => linkModal.classList.remove('open'));
    
    document.getElementById('link-modal-save').addEventListener('click', () => {
        let linkText = '';
        const activeTab = document.querySelector('.link-tab.active').dataset.tab;
        
        if (activeTab === 'page' && selectedPage) {
            const desc = linkPageDescription.value.trim() || selectedPage.title;
            linkText = `[[denote:${selectedPage.id}][${desc}]]`;
        } else if (activeTab === 'url') {
            const url = linkUrlInput.value.trim();
            const desc = linkDescInput.value.trim();
            if (url) {
                linkText = desc ? `[[${url}][${desc}]]` : `[[${url}]]`;
            }
        }
        
        if (linkText) {
            let newCursorPos;
            if (editingLink) {
                // Replace existing link
                const text = textarea.value;
                textarea.value = text.substring(0, editingLink.start) + linkText + text.substring(editingLink.end);
                newCursorPos = editingLink.start + linkText.length;
            } else {
                // Insert new link (replace selected text if any)
                const text = textarea.value;
                textarea.value = text.substring(0, linkInsertPos) + linkText + text.substring(linkInsertEnd);
                newCursorPos = linkInsertPos + linkText.length;
            }
            textarea.selectionStart = textarea.selectionEnd = newCursorPos;
            updateOverlay();
            scheduleSave();
        }
        linkModal.classList.remove('open');
        textarea.focus();
    });

    
    document.getElementById('link-modal-delete').addEventListener('click', () => {
        if (editingLink) {
            const text = textarea.value;
            textarea.value = text.substring(0, editingLink.start) + text.substring(editingLink.end);
            updateOverlay();
            scheduleSave();
        }
        linkModal.classList.remove('open');
        textarea.focus();
    });

    
    // Page search
    let searchTimeout = null;
    let searchAbortController = null;
    linkPageSearch.addEventListener('input', () => {
        if (searchTimeout) clearTimeout(searchTimeout);
        searchTimeout = setTimeout(searchPages, 200);
    });

    
    async function searchPages() {
        const query = linkPageSearch.value.trim();
        if (!query) {
            linkPageResults.innerHTML = '';
            linkPageResults.classList.remove('has-results');
            return;
        }
        
        // Cancel any in-flight request
        if (searchAbortController) searchAbortController.abort();
        searchAbortController = new AbortController();
        
        try {
            const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`, {
                signal: searchAbortController.signal
            });

            const notes = await response.json() || [];  // Handle null response
            
            linkPageResults.innerHTML = '';
            
            // Check if there's an exact title match
            const exactMatch = notes.some(note => note.Title.toLowerCase() === query.toLowerCase());
            
            // Add "Create new page" option if no exact match
            if (!exactMatch) {
                const createDiv = document.createElement('div');
                createDiv.className = 'link-page-result link-page-result-create';
                createDiv.innerHTML = `<span class="link-page-result-title">Create "${escapeHtml(query)}"</span><span class="link-page-result-meta">New page</span>`;
                createDiv.addEventListener('click', async () => {
                    try {
                        const createResp = await fetch('/new', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ title: query, tags: '', body: '' })
                        });

                        if (!createResp.ok) throw new Error('Failed to create page');
                        const result = await createResp.json();
                        selectedPage = { id: result.id, title: query };
                        linkPageSelected.querySelector('.link-page-selected-title').textContent = query;
                        linkPageSelected.style.display = '';
                        linkPageResults.classList.remove('has-results');
                    } catch (err) {
                        console.error('Create page error:', err);
                    }
                });

                linkPageResults.appendChild(createDiv);
            }
            
            notes.slice(0, 10).forEach(note => {
                const div = document.createElement('div');
                div.className = 'link-page-result';
                div.innerHTML = `<span class="link-page-result-title">${escapeHtml(note.Title)}</span><span class="link-page-result-meta">${note.DateStr}</span>`;
                div.addEventListener('click', () => {
                    selectedPage = { id: note.Identifier, title: note.Title };
                    linkPageSelected.querySelector('.link-page-selected-title').textContent = note.Title;
                    linkPageSelected.style.display = '';
                    linkPageResults.classList.remove('has-results');
                });

                linkPageResults.appendChild(div);
            });

            linkPageResults.classList.toggle('has-results', notes.length > 0 || !exactMatch);
        } catch (err) {
            if (err.name !== 'AbortError') {
                console.error('Search error:', err);
            }
        }
    }
    
    document.querySelector('.link-page-clear').addEventListener('click', () => {
        selectedPage = null;
        linkPageSelected.style.display = 'none';
    });

    
    // ==================== DATE MODAL ====================
    
    const dateModal = document.getElementById('date-modal');
    const dateInput = document.getElementById('date-input');
    const timeInput = document.getElementById('time-input');
    
    dateDisplay.addEventListener('click', () => {
        // Parse current date - format is "YYYY-MM-DD" or "YYYY-MM-DD Mon HH:MM" or "YYYY-MM-DD HH:MM"
        const parts = currentDateStr.split(' ');
        dateInput.value = parts[0] || '';
        // Time could be parts[1] (if no weekday) or parts[2] (if weekday present)
        // Weekday is 3 letters like Mon, Tue, etc.
        if (parts.length >= 3 && /^[A-Za-z]{3}$/.test(parts[1])) {
            // Format: "YYYY-MM-DD Mon HH:MM"
            timeInput.value = parts[2] || '';
        } else {
            // Format: "YYYY-MM-DD" or "YYYY-MM-DD HH:MM"
            timeInput.value = parts[1] || '';
        }
        dateModal.classList.add('open');
    });

    
    document.getElementById('date-modal-close').addEventListener('click', () => dateModal.classList.remove('open'));
    document.getElementById('date-modal-cancel').addEventListener('click', () => dateModal.classList.remove('open'));
    
    document.getElementById('date-modal-save').addEventListener('click', () => {
        const date = dateInput.value;
        const time = timeInput.value;
        if (date) {
            currentDateStr = time ? `${date} ${time}` : date;
            dateDisplay.textContent = currentDateStr;
            dateDisplay.dataset.date = currentDateStr;
            scheduleSave();
        }
        dateModal.classList.remove('open');
    });

    
    // ==================== CAPTION MODAL ====================
    
    const captionModal = document.getElementById('caption-modal');
    const captionInput = document.getElementById('caption-input');
    let captionLineIndex = -1;
    
    function showCaptionModal(lineIndex) {
        captionLineIndex = lineIndex;
        const lines = textarea.value.split('\n');
        const line = lines[lineIndex] || '';
        
        // Extract current caption from #+CAPTION: line before the image
        let currentCaption = '';
        
        // Check line before
        if (lineIndex > 0) {
            const prevLine = lines[lineIndex - 1] || '';
            const captionMatch = prevLine.match(/^\s*#\+CAPTION:\s*(.*)$/i);
            if (captionMatch) {
                currentCaption = captionMatch[1].trim();
            }
        }
        
        // Extract image path for preview
        const imageMatch = line.match(/\[\[file:(images\/[^\]]+\.(?:jpg|jpeg|png|gif|webp))\]/i);
        const imagePath = imageMatch ? imageMatch[1] : '';
        
        captionInput.value = currentCaption;
        
        // Set image preview
        const captionImage = document.getElementById('caption-image');
        if (captionImage && imagePath) {
            captionImage.src = '/' + imagePath;
        }
        
        captionModal.classList.add('open');
        captionInput.focus();
    }
    
    document.getElementById('caption-modal-close').addEventListener('click', () => captionModal.classList.remove('open'));
    document.getElementById('caption-modal-cancel').addEventListener('click', () => captionModal.classList.remove('open'));
    
    document.getElementById('caption-modal-save').addEventListener('click', () => {
        if (captionLineIndex >= 0) {
            const lines = textarea.value.split('\n');
            const caption = captionInput.value.trim();
            
            // Check if there's already a #+CAPTION: line before the image
            if (captionLineIndex > 0) {
                const prevLine = lines[captionLineIndex - 1] || '';
                const captionMatch = prevLine.match(/^\s*#\+CAPTION:/i);
                
                if (captionMatch) {
                    // Update existing #+CAPTION: line
                    if (caption) {
                        lines[captionLineIndex - 1] = `#+CAPTION: ${caption}`;
                    } else {
                        // Remove empty caption line
                        lines.splice(captionLineIndex - 1, 1);
                    }
                } else if (caption) {
                    // Add new #+CAPTION: line before the image
                    lines.splice(captionLineIndex, 0, `#+CAPTION: ${caption}`);
                }
            } else if (caption) {
                // Add new #+CAPTION: line at the beginning
                lines.splice(0, 0, `#+CAPTION: ${caption}`);
            }
            
            textarea.value = lines.join('\n');
            updateOverlay();
            scheduleSave();
        }
        captionModal.classList.remove('open');
    });

    
    document.getElementById('caption-modal-remove').addEventListener('click', () => {
        if (captionLineIndex >= 0) {
            const lines = textarea.value.split('\n');
            
            // Remove #+CAPTION: line if it exists before the image
            if (captionLineIndex > 0) {
                const prevLine = lines[captionLineIndex - 1] || '';
                const captionMatch = prevLine.match(/^\s*#\+CAPTION:/i);
                if (captionMatch) {
                    lines.splice(captionLineIndex - 1, 1);
                }
            }
            
            textarea.value = lines.join('\n');
            updateOverlay();
            scheduleSave();
        }
        captionModal.classList.remove('open');
    });

    
    // ==================== AUDIO TRANSCRIBE MODAL ====================

    const audioTranscribeModal = document.getElementById('audio-transcribe-modal');
    let audioTranscribeLineIndex = -1;

    async function showAudioTranscribeModal(lineIndex) {
        const lines = textarea.value.split('\n');
        const lineText = lines[lineIndex] || '';
        const audioMatch = lineText.match(/\[\[file:(audio\/[^\]]+\.(?:webm|m4a|mp3|wav|ogg))\]/i);
        if (!audioMatch) return;
        audioTranscribeLineIndex = lineIndex;
        const audioPath = audioMatch[1];
        document.getElementById('audio-transcribe-filename').textContent = audioPath.split('/').pop();
        document.getElementById('audio-transcribe-status').textContent = '';
        document.getElementById('audio-transcribe-confirm').disabled = false;
        document.getElementById('audio-transcribe-cancel').disabled = false;
        audioTranscribeModal.dataset.audioPath = audioPath;
        audioTranscribeModal.classList.add('open');
    }

    document.getElementById('audio-transcribe-close').addEventListener('click', () => audioTranscribeModal.classList.remove('open'));
    document.getElementById('audio-transcribe-cancel').addEventListener('click', () => audioTranscribeModal.classList.remove('open'));

    document.getElementById('audio-transcribe-confirm').addEventListener('click', async () => {
        const audioPath = audioTranscribeModal.dataset.audioPath;
        if (!audioPath) return;

        const status = document.getElementById('audio-transcribe-status');
        const confirmBtn = document.getElementById('audio-transcribe-confirm');
        const cancelBtn = document.getElementById('audio-transcribe-cancel');
        status.textContent = 'Transcribing\u2026';
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;

        try {
            // Fetch the audio file
            const audioResp = await fetch('/' + audioPath);
            if (!audioResp.ok) throw new Error('Failed to fetch audio file');
            const audioBlob = await audioResp.blob();

            // Send to transcribe API
            const formData = new FormData();
            formData.append('audio', audioBlob, audioPath.split('/').pop());
            const transcribeResp = await fetch('/api/transcribe', { method: 'POST', body: formData });
            if (!transcribeResp.ok) throw new Error('Transcription failed');
            const { transcript } = await transcribeResp.json();

            // Insert transcript after the audio line
            const lines = textarea.value.split('\n');
            const insertAt = audioTranscribeLineIndex + 1;
            // Remove any existing blank line + transcript immediately after (if re-transcribing)
            // Just insert after the audio line, with a blank line separator
            lines.splice(insertAt, 0, '', transcript);
            textarea.value = lines.join('\n');
            updateOverlay();
            scheduleSave();

            audioTranscribeModal.classList.remove('open');
        } catch (err) {
            status.textContent = '\u274c ' + err.message;
            confirmBtn.disabled = false;
            cancelBtn.disabled = false;
        }
    });

    // ==================== PROPERTIES MODAL ====================
    
    const propsModal = document.getElementById('props-modal');
    const propsList = document.getElementById('props-list');
    let propsDrawerInfo = { start: -1, end: -1, headerLineIndex: -1 };
    
    function openPropertiesModal() {
        // Find parent heading and its properties drawer
        const { lineIndex } = getLineAtCursor();
        const { properties, drawerStart, drawerEnd, headerLineIndex } = parsePropertiesForLine(lineIndex);
        propsDrawerInfo = { start: drawerStart, end: drawerEnd, headerLineIndex };
        renderPropertiesList(properties);
        propsModal.classList.add('open');
    }
    
    function parsePropertiesForLine(targetLineIndex) {
        const lines = textarea.value.split('\n');
        const properties = [];
        let drawerStart = -1;
        let drawerEnd = -1;
        let headerLineIndex = -1;
        
        // Find the nearest header at or above the target line
        for (let i = targetLineIndex; i >= 0; i--) {
            if (lines[i].match(/^\*+\s/)) {
                headerLineIndex = i;
                break;
            }
        }
        
        // If we found a header, look for its property drawer immediately after
        if (headerLineIndex >= 0) {
            const nextLineIndex = headerLineIndex + 1;
            if (nextLineIndex < lines.length && lines[nextLineIndex].trim() === ':PROPERTIES:') {
                drawerStart = nextLineIndex;
                for (let i = drawerStart + 1; i < lines.length; i++) {
                    const trimmed = lines[i].trim();
                    if (trimmed === ':END:') {
                        drawerEnd = i;
                        break;
                    }
                    const match = trimmed.match(/^:([^:]+):\s*(.*)$/);
                    if (match) {
                        properties.push({ key: match[1].trim(), value: match[2].trim() });
                    }
                }
            }
        } else {
            // No header found - look for drawer at start of document
            for (let i = 0; i < lines.length; i++) {
                const trimmed = lines[i].trim();
                if (trimmed === ':PROPERTIES:' && drawerStart === -1) {
                    drawerStart = i;
                    continue;
                }
                if (trimmed === ':END:' && drawerStart !== -1) {
                    drawerEnd = i;
                    break;
                }
                if (drawerStart !== -1 && drawerEnd === -1) {
                    const match = trimmed.match(/^:([^:]+):\s*(.*)$/);
                    if (match) {
                        properties.push({ key: match[1].trim(), value: match[2].trim() });
                    }
                }
                // Stop looking if we hit non-drawer content before finding a drawer
                if (drawerStart === -1 && trimmed !== '' && !trimmed.startsWith(':')) {
                    break;
                }
            }
        }
        
        return { properties, drawerStart, drawerEnd, headerLineIndex };
    }
    
    function renderPropertiesList(props) {
        propsList.innerHTML = '';
        if (props.length === 0) {
            propsList.innerHTML = '<div class="props-empty">No properties. Click + to add.</div>';
            return;
        }
        props.forEach((prop, i) => {
            const row = document.createElement('div');
            row.className = 'props-row';
            row.innerHTML = `
                <input type="text" class="props-key-input" value="${escapeHtml(prop.key)}" placeholder="Key">
                <input type="text" class="props-value-input" value="${escapeHtml(prop.value)}" placeholder="Value">
                <button type="button" class="props-delete-btn">×</button>
            `;
            row.querySelector('.props-delete-btn').addEventListener('click', () => {
                row.remove();
                if (propsList.querySelectorAll('.props-row').length === 0) {
                    propsList.innerHTML = '<div class="props-empty">No properties. Click + to add.</div>';
                }
            });

            propsList.appendChild(row);
        });

    }
    
    document.getElementById('props-add-btn').addEventListener('click', () => {
        const emptyMsg = propsList.querySelector('.props-empty');
        if (emptyMsg) emptyMsg.remove();
        
        const row = document.createElement('div');
        row.className = 'props-row';
        row.innerHTML = `
            <input type="text" class="props-key-input" placeholder="Key">
            <input type="text" class="props-value-input" placeholder="Value">
            <button type="button" class="props-delete-btn">×</button>
        `;
        row.querySelector('.props-delete-btn').addEventListener('click', () => {
            row.remove();
            if (propsList.querySelectorAll('.props-row').length === 0) {
                propsList.innerHTML = '<div class="props-empty">No properties. Click + to add.</div>';
            }
        });

        propsList.appendChild(row);
        row.querySelector('.props-key-input').focus();
    });

    
    document.getElementById('props-modal-close').addEventListener('click', () => propsModal.classList.remove('open'));
    document.getElementById('props-modal-cancel').addEventListener('click', () => propsModal.classList.remove('open'));
    
    document.getElementById('props-modal-save').addEventListener('click', () => {
        // Collect properties from form
        const rows = propsList.querySelectorAll('.props-row');
        const props = [];
        rows.forEach(row => {
            const key = row.querySelector('.props-key-input').value.trim().toUpperCase();
            const value = row.querySelector('.props-value-input').value.trim();
            if (key) props.push({ key, value });
        });

        
        const lines = textarea.value.split('\n');
        
        // Build new drawer content
        const drawerLines = [];
        if (props.length > 0) {
            drawerLines.push(':PROPERTIES:');
            props.forEach(p => drawerLines.push(`:${p.key}: ${p.value}`));
            drawerLines.push(':END:');
        }
        
        // Replace or insert drawer
        let newLines;
        if (propsDrawerInfo.start !== -1 && propsDrawerInfo.end !== -1) {
            // Replace existing drawer
            const before = lines.slice(0, propsDrawerInfo.start);
            const after = lines.slice(propsDrawerInfo.end + 1);
            newLines = [...before, ...drawerLines, ...after];
        } else if (props.length > 0) {
            // Insert new drawer after header (if found) or at start
            let insertAt = 0;
            if (propsDrawerInfo.headerLineIndex >= 0) {
                insertAt = propsDrawerInfo.headerLineIndex + 1;
            }
            const before = lines.slice(0, insertAt);
            const after = lines.slice(insertAt);
            newLines = [...before, ...drawerLines, ...after];
        } else {
            newLines = lines;
        }
        
        textarea.value = newLines.join('\n');
        updateOverlay();
        scheduleSave();
        propsModal.classList.remove('open');
        textarea.focus();
    });

    
    // ==================== TABLE EDITOR MODAL ====================
    
    const tableEditorModal = document.getElementById('table-editor-modal');
    const tableEditorGrid = document.getElementById('table-editor-grid');
    const tableEditorTitle = document.getElementById('table-editor-title');
    let tableEditorData = { rows: [], bounds: null, isNew: false };
    let selectedCell = { row: 0, col: 0 };
    
    function openTableEditor() {
        const { lineIndex } = getLineAtCursor();
        const lines = textarea.value.split('\n');
        
        // Check if cursor is in a table (stub or real)
        if (isTableStub(lines[lineIndex]) || /^\s*\|.*\|\s*$/.test(lines[lineIndex])) {
            // Edit existing table - use real lines from store
            const bounds = findTableBounds(lineIndex);
            const realLines = [];
            for (let i = bounds.start; i <= bounds.end; i++) {
                realLines.push(getRealLine(lines[i]));
            }
            const tableData = parseTableToData(realLines, 0, realLines.length - 1);
            tableEditorData = { rows: tableData, bounds, isNew: false };
            tableEditorTitle.textContent = 'Edit Table';
        } else {
            // Create new table
            tableEditorData = {
                rows: [
                    ['Column 1', 'Column 2', 'Column 3'],
                    ['', '', '']
                ],
                bounds: { start: lineIndex, end: lineIndex },
                isNew: true
            };
            tableEditorTitle.textContent = 'New Table';
        }
        
        renderTableEditorGrid();
        tableEditorModal.classList.add('open');
        
        // Focus first cell
        setTimeout(() => {
            const firstInput = tableEditorGrid.querySelector('input');
            if (firstInput) firstInput.focus();
        }, 50);
    }
    
    function parseTableToData(lines, start, end) {
        const rows = [];
        for (let i = start; i <= end; i++) {
            const line = lines[i];
            // Skip separator rows
            if (/^\s*\|[-+]+\|\s*$/.test(line)) continue;
            const cells = line.trim().slice(1, -1).split('|').map(c => c.trim());
            rows.push(cells);
        }
        return rows;
    }
    
    function renderTableEditorGrid() {
        const tbody = tableEditorGrid.querySelector('tbody');
        tbody.innerHTML = '';

        // Compute column widths from content (in ch units)
        const colCount = Math.max(...tableEditorData.rows.map(r => r.length));
        const colWidths = new Array(colCount).fill(3);
        tableEditorData.rows.forEach(row => {
            row.forEach((cell, ci) => {
                colWidths[ci] = Math.max(colWidths[ci], (cell || '').length);
            });

        });


        tableEditorData.rows.forEach((row, ri) => {
            const tr = document.createElement('tr');
            row.forEach((cell, ci) => {
                const td = document.createElement('td');
                if (ri === 0) td.classList.add('header-cell');
                const input = document.createElement('input');
                input.type = 'text';
                input.value = cell;
                input.dataset.row = ri;
                input.dataset.col = ci;
                // Size to column content width (ch) with a small buffer
                input.style.width = (colWidths[ci] + 2) + 'ch';
                input.style.minWidth = (colWidths[ci] + 2) + 'ch';
                
                input.addEventListener('input', (e) => {
                    tableEditorData.rows[ri][ci] = e.target.value;
                });

                
                input.addEventListener('focus', () => {
                    selectedCell = { row: ri, col: ci };
                    updateSelectedCell();
                });

                
                input.addEventListener('keydown', (e) => {
                    handleTableEditorKey(e, ri, ci);
                });

                
                td.appendChild(input);
                tr.appendChild(td);
            });

            tbody.appendChild(tr);
        });

        
        updateSelectedCell();
        updateTableEditorOverflow();
    }

    function updateTableEditorOverflow() {
        const scroll = tableEditorGrid.closest('.table-editor-scroll');
        if (!scroll) return;
        // Attach scroll listener once
        if (!scroll.dataset.overflowListening) {
            scroll.dataset.overflowListening = '1';
            scroll.addEventListener('scroll', () => {
                const atEnd = scroll.scrollLeft + scroll.clientWidth >= scroll.scrollWidth - 2;
                scroll.classList.toggle('has-overflow', !atEnd && scroll.scrollWidth > scroll.clientWidth + 2);
            });

        }
        requestAnimationFrame(() => {
            if (scroll.scrollWidth > scroll.clientWidth + 2) {
                scroll.classList.add('has-overflow');
            } else {
                scroll.classList.remove('has-overflow');
            }
        });

    }
    
    function updateSelectedCell() {
        tableEditorGrid.querySelectorAll('td').forEach(td => td.classList.remove('selected'));
        const input = tableEditorGrid.querySelector(`input[data-row="${selectedCell.row}"][data-col="${selectedCell.col}"]`);
        if (input) input.closest('td').classList.add('selected');
    }
    
    function handleTableEditorKey(e, row, col) {
        const maxRow = tableEditorData.rows.length - 1;
        const maxCol = tableEditorData.rows[0].length - 1;
        
        if (e.key === 'Tab') {
            e.preventDefault();
            if (e.shiftKey) {
                if (col > 0) focusCell(row, col - 1);
                else if (row > 0) focusCell(row - 1, maxCol);
            } else {
                if (col < maxCol) focusCell(row, col + 1);
                else if (row < maxRow) focusCell(row + 1, 0);
                else {
                    // Add new row at end
                    addTableEditorRow();
                    focusCell(row + 1, 0);
                }
            }
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (row < maxRow) focusCell(row + 1, col);
            else {
                addTableEditorRow();
                focusCell(row + 1, col);
            }
        } else if (e.key === 'ArrowUp' && e.ctrlKey) {
            e.preventDefault();
            if (row > 0) focusCell(row - 1, col);
        } else if (e.key === 'ArrowDown' && e.ctrlKey) {
            e.preventDefault();
            if (row < maxRow) focusCell(row + 1, col);
        }
    }
    
    function focusCell(row, col) {
        const input = tableEditorGrid.querySelector(`input[data-row="${row}"][data-col="${col}"]`);
        if (input) {
            input.focus();
            input.select();
        }
    }
    
    function addTableEditorRow() {
        const colCount = tableEditorData.rows[0].length;
        tableEditorData.rows.push(new Array(colCount).fill(''));
        renderTableEditorGrid();
    }
    
    function addTableEditorCol() {
        tableEditorData.rows.forEach((row, i) => {
            row.push(i === 0 ? 'New' : '');
        });

        renderTableEditorGrid();
    }
    
    function deleteTableEditorRow() {
        if (tableEditorData.rows.length <= 1) return;
        const row = selectedCell.row;
        tableEditorData.rows.splice(row, 1);
        if (selectedCell.row >= tableEditorData.rows.length) {
            selectedCell.row = tableEditorData.rows.length - 1;
        }
        renderTableEditorGrid();
        focusCell(selectedCell.row, selectedCell.col);
    }
    
    function deleteTableEditorCol() {
        if (tableEditorData.rows[0].length <= 1) return;
        const col = selectedCell.col;
        tableEditorData.rows.forEach(row => row.splice(col, 1));
        if (selectedCell.col >= tableEditorData.rows[0].length) {
            selectedCell.col = tableEditorData.rows[0].length - 1;
        }
        renderTableEditorGrid();
        focusCell(selectedCell.row, selectedCell.col);
    }
    
    function moveTableEditorRow(dir) {
        const row = selectedCell.row;
        const newRow = row + dir;
        // Don't move header row (index 0), and stay in bounds
        if (row === 0 || newRow < 1 || newRow >= tableEditorData.rows.length) return;
        
        const temp = tableEditorData.rows[row];
        tableEditorData.rows[row] = tableEditorData.rows[newRow];
        tableEditorData.rows[newRow] = temp;
        selectedCell.row = newRow;
        renderTableEditorGrid();
        focusCell(selectedCell.row, selectedCell.col);
    }
    
    function moveTableEditorCol(dir) {
        const col = selectedCell.col;
        const newCol = col + dir;
        if (newCol < 0 || newCol >= tableEditorData.rows[0].length) return;
        
        tableEditorData.rows.forEach(row => {
            const temp = row[col];
            row[col] = row[newCol];
            row[newCol] = temp;
        });

        selectedCell.col = newCol;
        renderTableEditorGrid();
        focusCell(selectedCell.row, selectedCell.col);
    }
    
    function tableDataToOrg(rows) {
        // Calculate column widths
        const colWidths = [];
        const colCount = Math.max(...rows.map(r => r.length));
        for (let c = 0; c < colCount; c++) {
            colWidths[c] = Math.max(3, ...rows.map(r => displayWidth(r[c] || '')));
        }
        
        const lines = [];
        rows.forEach((row, ri) => {
            const cells = colWidths.map((w, ci) => padEndDisplay(row[ci] || '', w));
            lines.push('| ' + cells.join(' | ') + ' |');
            // Add separator after header row
            if (ri === 0) {
                lines.push('|' + colWidths.map(w => '-'.repeat(w + 2)).join('+') + '|');
            }
        });

        return lines.join('\n');
    }
    
    function saveTableEditor() {
        saveUndoStateImmediate();
        
        const orgTable = tableDataToOrg(tableEditorData.rows);
        const orgTableLines = orgTable.split('\n');
        const lines = textarea.value.split('\n');
        const { start, end } = tableEditorData.bounds;
        
        // Find which table index this is (from the stub at start line)
        let tableIdx = -1;
        const stubMatch = lines[start]?.match(TABLE_STUB_RE);
        if (stubMatch) {
            tableIdx = parseInt(stubMatch[1]);
        }
        
        if (tableEditorData.isNew) {
            // Insert new table - assign new table index
            tableIdx = tableStore.size;
            const tableId = 'T' + tableIdx;
            tableStore.set(tableId, { lines: orgTableLines.slice() });
            
            // Create stubs for the new table
            const stubs = orgTableLines.map((_, ri) => '|!T' + tableIdx + 'R' + ri + '!|');
            
            const currentLine = lines[start];
            if (currentLine.trim() === '') {
                lines.splice(start, 1, ...stubs);
            } else {
                lines.splice(start + 1, 0, '', ...stubs);
            }
        } else {
            // Update existing table in store
            const tableId = 'T' + tableIdx;
            tableStore.set(tableId, { lines: orgTableLines.slice() });
            
            // Replace stubs (number of rows may have changed)
            const stubs = orgTableLines.map((_, ri) => '|!T' + tableIdx + 'R' + ri + '!|');
            lines.splice(start, end - start + 1, ...stubs);
        }
        
        textarea.value = lines.join('\n');
        
        // Position cursor at first stub of this table
        let cursorPos = 0;
        for (let i = 0; i < start; i++) {
            cursorPos += lines[i].length + 1;
        }
        textarea.selectionStart = textarea.selectionEnd = cursorPos;
        
        updateOverlay();
        scheduleSave();
        tableEditorModal.classList.remove('open');
        textarea.focus();
        
        // Save state after this action
        saveUndoState();
    }
    
    // Table editor event listeners
    document.getElementById('table-add-row').addEventListener('click', addTableEditorRow);
    document.getElementById('table-add-col').addEventListener('click', addTableEditorCol);
    document.getElementById('table-del-row').addEventListener('click', deleteTableEditorRow);
    document.getElementById('table-del-col').addEventListener('click', deleteTableEditorCol);
    document.getElementById('table-move-row-up').addEventListener('click', () => moveTableEditorRow(-1));
    document.getElementById('table-move-row-down').addEventListener('click', () => moveTableEditorRow(1));
    document.getElementById('table-move-col-left').addEventListener('click', () => moveTableEditorCol(-1));
    document.getElementById('table-move-col-right').addEventListener('click', () => moveTableEditorCol(1));
    document.getElementById('table-editor-close').addEventListener('click', () => tableEditorModal.classList.remove('open'));
    document.getElementById('table-editor-cancel').addEventListener('click', () => tableEditorModal.classList.remove('open'));
    document.getElementById('table-editor-save').addEventListener('click', saveTableEditor);
    
    // ==================== VERSIONS MODAL ====================
    
    // ==================== SUMMARIZE ====================
    async function summarizeContent() {
        // Get selected text or full content
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const hasSelection = start !== end;
        const textToSummarize = hasSelection 
            ? textarea.value.substring(start, end)
            : textarea.value;
        
        if (!textToSummarize.trim()) {
            alert('No content to summarize');
            return;
        }
        
        // Create unique placeholder
        const placeholderId = Date.now();
        const placeholder = `[[summarizing:${placeholderId}...]]`;
        
        // Insert placeholder at cursor position
        if (hasSelection) {
            // Replace selection with placeholder
            textarea.value = textarea.value.substring(0, start) + placeholder + textarea.value.substring(end);
        } else {
            // Insert at cursor
            textarea.value = textarea.value.substring(0, start) + '\n' + placeholder + '\n' + textarea.value.substring(start);
        }
        updateOverlay();
        
        try {
            const response = await fetch('/api/summarize', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: textToSummarize })
            });

            
            if (!response.ok) {
                const err = await response.text();
                throw new Error(err);
            }
            
            const data = await response.json();
            
            // Replace placeholder with summary
            const placeholderIdx = textarea.value.indexOf(placeholder);
            if (placeholderIdx !== -1) {
                const cursorPos = textarea.selectionStart;
                textarea.value = textarea.value.replace(placeholder, data.summary);
                // Adjust cursor
                if (cursorPos > placeholderIdx) {
                    const delta = data.summary.length - placeholder.length;
                    textarea.selectionStart = textarea.selectionEnd = cursorPos + delta;
                }
            }
            
            updateOverlay();
            scheduleSave();
            
        } catch (err) {
            // Replace placeholder with error
            const placeholderIdx = textarea.value.indexOf(placeholder);
            if (placeholderIdx !== -1) {
                textarea.value = textarea.value.replace(placeholder, `[[summarize failed: ${err.message}]]`);
                updateOverlay();
            }
        }
    }

    const versionsModal = document.getElementById('versions-modal');
    const versionsList = document.getElementById('versions-list');
    const versionPreview = document.getElementById('version-preview');
    const versionPreviewContent = document.getElementById('version-preview-content');
    const versionPreviewDate = document.getElementById('version-preview-date');
    const versionsRestoreBtn = document.getElementById('versions-restore-btn');
    let selectedVersion = null;
    
    async function openVersionsModal() {
        versionsModal.classList.add('open');
        versionsList.innerHTML = '<div class="versions-loading">Loading versions...</div>';
        versionPreview.style.display = 'none';
        versionsRestoreBtn.style.display = 'none';
        
        try {
            const response = await fetch(`/api/note/${noteId}/versions`);
            const versions = await response.json();
            
            if (versions.length === 0) {
                versionsList.innerHTML = '<div class="versions-empty">No previous versions</div>';
                return;
            }
            
            versionsList.innerHTML = '';
            versions.forEach(v => {
                const item = document.createElement('div');
                item.className = 'version-item';
                item.innerHTML = `<span class="version-date">${v.date}</span>`;
                item.addEventListener('click', () => showVersionPreview(v));
                versionsList.appendChild(item);
            });

        } catch (err) {
            versionsList.innerHTML = '<div class="versions-empty">Error loading versions</div>';
            console.error('Versions error:', err);
        }
    }
    
    async function showVersionPreview(version) {
        try {
            const response = await fetch(`/api/note/${noteId}/version/${version.timestamp}`);
            const data = await response.json();
            
            versionPreviewDate.textContent = version.date;
            versionPreviewContent.textContent = data.content;
            versionPreview.style.display = '';
            versionsList.style.display = 'none';
            versionsRestoreBtn.style.display = '';
            selectedVersion = data;
        } catch (err) {
            console.error('Version preview error:', err);
        }
    }
    
    document.getElementById('version-preview-back').addEventListener('click', () => {
        versionPreview.style.display = 'none';
        versionsList.style.display = '';
        versionsRestoreBtn.style.display = 'none';
    });

    
    versionsRestoreBtn.addEventListener('click', () => {
        if (selectedVersion) {
            textarea.value = selectedVersion.content;
            updateOverlay();
            scheduleSave();
        }
        versionsModal.classList.remove('open');
    });

    
    document.getElementById('versions-modal-close').addEventListener('click', () => versionsModal.classList.remove('open'));
    document.getElementById('versions-modal-cancel').addEventListener('click', () => versionsModal.classList.remove('open'));
    
    // ==================== IMAGE PICKER ====================
    
    const imageFileInput = document.getElementById('image-file-input');
    const uploadProgress = document.getElementById('upload-progress');
    const uploadProgressText = document.getElementById('upload-progress-text');
    const uploadProgressFill = document.getElementById('upload-progress-fill');
    
    // Track active uploads
    let activeUploads = 0;
    let uploadProgressData = {}; // id -> { loaded, total }
    
    function updateUploadProgress() {
        if (activeUploads === 0) {
            uploadProgress.classList.remove('active');
            return;
        }
        
        uploadProgress.classList.add('active');
        
        // Calculate total progress across all uploads
        let totalLoaded = 0;
        let totalSize = 0;
        for (const id in uploadProgressData) {
            totalLoaded += uploadProgressData[id].loaded;
            totalSize += uploadProgressData[id].total;
        }
        
        const percent = totalSize > 0 ? Math.round((totalLoaded / totalSize) * 100) : 0;
        uploadProgressText.textContent = activeUploads > 1 
            ? `Uploading ${activeUploads} images... ${percent}%`
            : `Uploading... ${percent}%`;
        uploadProgressFill.style.width = percent + '%';
    }
    
    function openImagePicker() {
        // Use the DOM input element (required for mobile browsers)
        imageFileInput.value = ''; // Reset so same file can be selected again
        imageFileInput.click();
    }
    
    // Client-side image compression: resize large images before uploading
    // to reduce upload time and server processing.
    // Always re-encodes through canvas to strip EXIF and fix orientation,
    // so the server can save bytes directly without re-decoding.
    function compressImage(file, maxDimension = 2000, quality = 0.85) {
        return new Promise((resolve, reject) => {
            // Skip GIFs (may be animated)
            if (file.type === 'image/gif') {
                resolve(file);
                return;
            }

            const img = new Image();
            const url = URL.createObjectURL(file);

            img.onload = () => {
                URL.revokeObjectURL(url);

                let { width, height } = img;

                // Calculate new dimensions
                if (width > maxDimension || height > maxDimension) {
                    if (width > height) {
                        height = Math.round(height * maxDimension / width);
                        width = maxDimension;
                    } else {
                        width = Math.round(width * maxDimension / height);
                        height = maxDimension;
                    }
                }

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);

                canvas.toBlob((blob) => {
                    if (!blob) {
                        resolve(file); // Fallback to original
                        return;
                    }
                    const compressed = new File([blob], file.name.replace(/\.[^.]+$/, '.jpg'), {
                        type: 'image/jpeg',
                        lastModified: file.lastModified,
                    });

                    console.log(`Compressed ${file.name}: ${(file.size/1024).toFixed(0)}KB → ${(compressed.size/1024).toFixed(0)}KB`);
                    resolve(compressed);
                }, 'image/jpeg', quality);
            };

            img.onerror = () => {
                URL.revokeObjectURL(url);
                resolve(file); // Fallback to original on error
            };

            img.src = url;
        });

    }

    function uploadImage(file, placeholder, uploadId, retries = 2) {
        return new Promise((resolve, reject) => {
            const formData = new FormData();
            formData.append('image', file);
            
            const xhr = new XMLHttpRequest();
            
            // Track upload progress
            xhr.upload.addEventListener('progress', (e) => {
                if (e.lengthComputable) {
                    uploadProgressData[uploadId] = { loaded: e.loaded, total: e.total };
                    updateUploadProgress();
                }
            });

            
            xhr.addEventListener('load', () => {
                if (xhr.status === 200) {
                    try {
                        const data = JSON.parse(xhr.responseText);
                        resolve(data);
                    } catch (e) {
                        reject(new Error('Invalid response'));
                    }
                } else {
                    reject(new Error(xhr.responseText || 'Upload failed'));
                }
            });

            
            xhr.addEventListener('error', () => {
                if (retries > 0) {
                    console.log(`Upload retry for ${file.name}, ${retries} left`);
                    setTimeout(() => {
                        uploadImage(file, placeholder, uploadId, retries - 1)
                            .then(resolve).catch(reject);
                    }, 1000);
                } else {
                    reject(new Error('Network error'));
                }
            });

            xhr.addEventListener('abort', () => reject(new Error('Upload aborted')));
            
            // Timeout: 30 seconds
            xhr.timeout = 30000;
            xhr.addEventListener('timeout', () => {
                if (retries > 0) {
                    console.log(`Upload timeout retry for ${file.name}, ${retries} left`);
                    setTimeout(() => {
                        uploadImage(file, placeholder, uploadId, retries - 1)
                            .then(resolve).catch(reject);
                    }, 1000);
                } else {
                    reject(new Error('Upload timed out'));
                }
            });

            
            xhr.open('POST', '/api/upload-image');
            xhr.send(formData);
        });

    }
    
    imageFileInput.addEventListener('change', (e) => {
        const files = Array.from(e.target.files);
        if (files.length === 0) return;
        
        // Insert all placeholders immediately
        const placeholders = files.map((file, i) => {
            // Use timestamp + index for unique placeholder
            const id = Date.now() + '-' + i;
            return { file, id, text: `[[uploading:${id}:${file.name}]]` };
        });

        
        // Insert all placeholders at cursor
        const allPlaceholders = placeholders.map(p => p.text).join('\n');
        insertAtCursor(allPlaceholders + '\n');
        
        // Compress then upload all images in parallel
        placeholders.forEach(({ file, id, text: placeholder }) => {
            activeUploads++;
            uploadProgressData[id] = { loaded: 0, total: file.size };
            updateUploadProgress();
            
            compressImage(file)
                .then(compressed => {
                    // Update total size to reflect compressed size
                    uploadProgressData[id] = { loaded: 0, total: compressed.size };
                    updateUploadProgress();
                    return uploadImage(compressed, placeholder, id);
                })
                .then(data => {
                    // Replace placeholder with actual link, preserving cursor
                    const cursorPos = textarea.selectionStart;
                    const replacement = `[[file:${data.path}]]`;
                    const placeholderIdx = textarea.value.indexOf(placeholder);
                    textarea.value = textarea.value.replace(placeholder, replacement);
                    // Adjust cursor if it was after the placeholder
                    if (placeholderIdx !== -1 && cursorPos > placeholderIdx) {
                        const delta = replacement.length - placeholder.length;
                        textarea.selectionStart = textarea.selectionEnd = cursorPos + delta;
                    } else {
                        textarea.selectionStart = textarea.selectionEnd = cursorPos;
                    }
                    updateOverlay();
                    // Force immediate save after upload completes
                    // (don't wait for debounce - user might navigate away)
                    if (saveTimeout) clearTimeout(saveTimeout);
                    isDirty = true;
                    save();
                })
                .catch(err => {
                    console.error('Upload error:', err);
                    const cursorPos = textarea.selectionStart;
                    const replacement = `[[upload failed: ${file.name}]]`;
                    const placeholderIdx = textarea.value.indexOf(placeholder);
                    textarea.value = textarea.value.replace(placeholder, replacement);
                    if (placeholderIdx !== -1 && cursorPos > placeholderIdx) {
                        const delta = replacement.length - placeholder.length;
                        textarea.selectionStart = textarea.selectionEnd = cursorPos + delta;
                    } else {
                        textarea.selectionStart = textarea.selectionEnd = cursorPos;
                    }
                    updateOverlay();
                })
                .finally(() => {
                    activeUploads--;
                    delete uploadProgressData[id];
                    updateUploadProgress();
                });

        });

    });

    
    // ==================== VOICE RECORDER ====================
    
    let mediaRecorder = null;
    let audioChunks = [];
    let voiceModal = null;
    let voiceProcessing = false;
    
    function openVoiceRecorder() {
        // Create modal if it doesn't exist
        if (!voiceModal) {
            voiceModal = document.createElement('div');
            voiceModal.className = 'modal-overlay voice-modal';
            voiceModal.innerHTML = `
                <div class="modal-content voice-modal-content">
                    <div class="modal-header">
                        <span class="modal-title">Record Voice Note</span>
                        <button type="button" class="modal-close" id="voice-modal-close">✕</button>
                    </div>
                    <div class="modal-body voice-modal-body">
                        <div id="voice-record-section">
                            <button id="voice-record-btn" class="voice-record-btn">
                                <span class="record-icon">●</span>
                            </button>
                            <div id="voice-status">Tap to record</div>
                            <div id="voice-timer">00:00</div>
                        </div>
                        <div id="voice-playback-section" style="display:none;">
                            <audio id="voice-playback" controls></audio>
                            <div class="voice-actions">
                                <button id="voice-rerecord" class="modal-btn modal-btn-secondary">Record again</button>
                                <button id="voice-insert" class="modal-btn modal-btn-primary">Insert</button>
                            </div>
                            <label class="voice-transcribe-label">
                                <input type="checkbox" id="voice-transcribe" checked>
                                Transcribe audio
                            </label>
                        </div>
                        <div id="voice-processing" style="display:none;">
                            <div class="spinner"></div>
                            <div id="voice-processing-status">Processing...</div>
                        </div>
                    </div>
                </div>
            `;
            document.body.appendChild(voiceModal);
            
            // Event handlers
            voiceModal.querySelector('#voice-modal-close').onclick = closeVoiceModal;
            voiceModal.querySelector('#voice-record-btn').onclick = toggleVoiceRecording;
            voiceModal.querySelector('#voice-rerecord').onclick = resetVoiceRecording;
            voiceModal.querySelector('#voice-insert').onclick = insertVoiceNote;
            voiceModal.onclick = (e) => {
                if (e.target === voiceModal) closeVoiceModal();
            };
        }
        
        resetVoiceRecording();
        voiceModal.classList.add('open');
    }
    
    function closeVoiceModal() {
        if (mediaRecorder && mediaRecorder.state === 'recording') {
            mediaRecorder.stop();
        }
        voiceModal.classList.remove('open');
    }
    
    let voiceTimerInterval = null;
    let voiceStartTime = null;
    let audioBlob = null;
    
    async function toggleVoiceRecording() {
        const btn = document.getElementById('voice-record-btn');
        const status = document.getElementById('voice-status');
        
        if (mediaRecorder && mediaRecorder.state === 'recording') {
            // Stop recording
            mediaRecorder.stop();
            btn.classList.remove('recording');
            status.textContent = 'Processing...';
            clearInterval(voiceTimerInterval);
        } else {
            // Start recording
            try {
                const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
                mediaRecorder = new MediaRecorder(stream, { mimeType });
                audioChunks = [];
                
                mediaRecorder.ondataavailable = (e) => {
                    if (e.data.size > 0) audioChunks.push(e.data);
                };
                
                mediaRecorder.onstop = () => {
                    stream.getTracks().forEach(t => t.stop());
                    audioBlob = new Blob(audioChunks, { type: mimeType });
                    showVoicePlayback();
                };

                // No timeslice - lets browser manage chunking efficiently
                mediaRecorder.start();
                btn.classList.add('recording');
                status.textContent = 'Recording... tap to stop';
                
                voiceStartTime = Date.now();
                voiceTimerInterval = setInterval(updateVoiceTimer, 100);
            } catch (err) {
                status.textContent = 'Error: ' + err.message;
            }
        }
    }
    
    function updateVoiceTimer() {
        const elapsed = Math.floor((Date.now() - voiceStartTime) / 1000);
        const mins = Math.floor(elapsed / 60);
        const secs = elapsed % 60;
        document.getElementById('voice-timer').textContent = 
            `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    
    function showVoicePlayback() {
        document.getElementById('voice-record-section').style.display = 'none';
        document.getElementById('voice-playback-section').style.display = 'block';
        const audio = document.getElementById('voice-playback');
        audio.src = URL.createObjectURL(audioBlob);
    }
    
    function resetVoiceRecording() {
        document.getElementById('voice-record-section').style.display = 'block';
        document.getElementById('voice-playback-section').style.display = 'none';
        document.getElementById('voice-processing').style.display = 'none';
        document.getElementById('voice-status').textContent = 'Tap to record';
        document.getElementById('voice-timer').textContent = '00:00';
        document.getElementById('voice-record-btn').classList.remove('recording');
        audioBlob = null;
    }
    
    async function insertVoiceNote() {
        if (!audioBlob) return;
        
        const shouldTranscribe = document.getElementById('voice-transcribe').checked;
        const audioSizeMB = audioBlob.size / (1024 * 1024);
        
        // Warn if file is too large for transcription (OpenRouter limit ~25MB)
        if (shouldTranscribe && audioSizeMB > 25) {
            if (!confirm(`Recording is ${audioSizeMB.toFixed(1)}MB. Transcription may fail or be slow. Continue anyway?`)) {
                return;
            }
        }

        document.getElementById('voice-playback-section').style.display = 'none';
        document.getElementById('voice-processing').style.display = 'block';
        const processingStatus = document.getElementById('voice-processing-status');
        voiceProcessing = true;
        
        try {
            // Upload audio
            processingStatus.textContent = 'Uploading...';
            const formData = new FormData();
            const ext = audioBlob.type.includes('webm') ? 'webm' : 'm4a';
            formData.append('audio', audioBlob, `recording.${ext}`);
            
            const uploadResp = await fetch('/api/upload-audio', { method: 'POST', body: formData });
            if (!uploadResp.ok) {
                const errText = await uploadResp.text();
                throw new Error('Upload failed: ' + errText);
            }
            let result;
            try {
                result = await uploadResp.json();
            } catch {
                throw new Error('Upload succeeded but response was invalid');
            }
            const { path } = result;
            
            let insertText = `[[file:${path}]]`;
            
            if (shouldTranscribe) {
                // Transcribe
                processingStatus.textContent = 'Transcribing...';
                const transcribeForm = new FormData();
                transcribeForm.append('audio', audioBlob);
                const transcribeResp = await fetch('/api/transcribe', { method: 'POST', body: transcribeForm });
                
                if (transcribeResp.ok) {
                    const { transcript } = await transcribeResp.json();
                    if (transcript) {
                        insertText += '\n\n' + transcript;
                    }
                }
            }
            
            // Insert at cursor
            const pos = textarea.selectionStart;
            textarea.value = textarea.value.substring(0, pos) + insertText + '\n' + textarea.value.substring(pos);
            textarea.selectionStart = textarea.selectionEnd = pos + insertText.length + 1;
            updateOverlay();
            scheduleSave();
            
            closeVoiceModal();
            voiceProcessing = false;
            
        } catch (err) {
            processingStatus.textContent = 'Error: ' + err.message;
            setTimeout(() => {
                document.getElementById('voice-processing').style.display = 'none';
                document.getElementById('voice-playback-section').style.display = 'block';
            }, 2000);
            voiceProcessing = false;
        }
    }

    // ==================== TAGS AUTOCOMPLETE ====================
    
    let tagDropdownIndex = -1;
    
    function showTagSuggestions() {
        const value = tagsInput.value;
        const lastComma = value.lastIndexOf(',');
        const currentTag = value.substring(lastComma + 1).trim().toLowerCase();
        
        if (!currentTag) {
            tagsDropdown.classList.remove('open');
            return;
        }
        
        const existing = value.substring(0, lastComma + 1).split(',').map(t => t.trim().toLowerCase());
        const suggestions = allTags.filter(t => 
            t.toLowerCase().startsWith(currentTag) && 
            !existing.includes(t.toLowerCase())
        ).slice(0, 10);
        
        if (suggestions.length === 0) {
            tagsDropdown.classList.remove('open');
            return;
        }
        
        tagsDropdown.innerHTML = '';
        suggestions.forEach((tag, i) => {
            const item = document.createElement('div');
            item.className = 'tags-dropdown-item';
            item.textContent = tag;
            item.addEventListener('mousedown', (e) => {
                e.preventDefault();
                selectTag(tag);
            });

            tagsDropdown.appendChild(item);
        });

        tagDropdownIndex = -1;
        tagsDropdown.classList.add('open');
    }
    
    function selectTag(tag) {
        const value = tagsInput.value;
        const lastComma = value.lastIndexOf(',');
        const before = lastComma >= 0 ? value.substring(0, lastComma + 1) + ' ' : '';
        tagsInput.value = before + tag + ', ';
        tagsDropdown.classList.remove('open');
        scheduleSave();
    }
    
    tagsInput.addEventListener('input', showTagSuggestions);
    tagsInput.addEventListener('focus', showTagSuggestions);
    tagsInput.addEventListener('blur', () => {
        setTimeout(() => tagsDropdown.classList.remove('open'), 150);
    });

    
    tagsInput.addEventListener('keydown', (e) => {
        const items = tagsDropdown.querySelectorAll('.tags-dropdown-item');
        if (!tagsDropdown.classList.contains('open') || items.length === 0) return;
        
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            tagDropdownIndex = Math.min(tagDropdownIndex + 1, items.length - 1);
            items.forEach((item, i) => item.classList.toggle('selected', i === tagDropdownIndex));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            tagDropdownIndex = Math.max(tagDropdownIndex - 1, 0);
            items.forEach((item, i) => item.classList.toggle('selected', i === tagDropdownIndex));
        } else if (e.key === 'Enter' && tagDropdownIndex >= 0) {
            e.preventDefault();
            selectTag(items[tagDropdownIndex].textContent);
        } else if (e.key === 'Escape') {
            tagsDropdown.classList.remove('open');
        }
    });

    
    // ==================== DOUBLE TAP FOR TODO ====================
    
    let lastTapTime = 0;
    let lastTapLineIndex = null;
    
    function handleDoubleTap(lineIndex) {
        const lines = textarea.value.split('\n');
        const line = lines[lineIndex];
        if (!line) return;
        
        let newLine = line;
        
        // Headers: cycle TODO -> DONE -> plain
        if (/^\*+\s+TODO\s/.test(line)) {
            newLine = line.replace(/^(\*+\s+)TODO\s/, '$1DONE ');
        } else if (/^\*+\s+DONE\s/.test(line)) {
            newLine = line.replace(/^(\*+\s+)DONE\s/, '$1');
        } else if (/^\*+\s/.test(line)) {
            newLine = line.replace(/^(\*+\s)/, '$1TODO ');
        }
        // Checkboxes: cycle [ ] -> [X] -> [ ]
        else if (/^(\s*)[-+]\s\[X\]\s/.test(line)) {
            newLine = line.replace(/^(\s*[-+]\s)\[X\]\s/, '$1[ ] ');
        } else if (/^(\s*)[-+]\s\[\s?\]\s/.test(line)) {
            newLine = line.replace(/^(\s*[-+]\s)\[\s?\]\s/, '$1[X] ');
        }
        // Plain list: add checkbox
        else if (/^(\s*)[-+]\s/.test(line)) {
            newLine = line.replace(/^(\s*[-+]\s)/, '$1[ ] ');
        }
        
        if (newLine !== line) {
            lines[lineIndex] = newLine;
            textarea.value = lines.join('\n');
            updateOverlay();
            scheduleSave();
        }
    }
    
    // ==================== SWIPE GESTURES ====================
    
    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartTime = 0;
    let swipeTarget = null;
    let longPressTimer = null;
    let longPressLineIndex = null;
    
    function clearLongPress() {
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }
        longPressLineIndex = null;
    }
    
    document.addEventListener('touchstart', (e) => {
        const touch = e.touches[0];
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
        touchStartTime = Date.now();
        const now = Date.now();
        
        clearLongPress();
        
        // Check if starting from left edge (within 30px)
        if (touchStartX < 30) {
            swipeTarget = 'edge';
        } else {
            // Find which line we're on by checking y-position against overlay lines
            const overlay = document.getElementById('editor-overlay');
            const touchY = touch.clientY;
            
            // Find the line at this y position
            let foundLine = null;
            overlay.querySelectorAll('.line.header, .line.list, .line.image-line, .line.audio-line, .line.timestamp-line').forEach(line => {
                const lineRect = line.getBoundingClientRect();
                if (touchY >= lineRect.top && touchY <= lineRect.bottom) {
                    foundLine = line;
                }
            });

            
            if (foundLine) {
                const lineIndex = parseInt(foundLine.dataset.lineIndex);
                swipeTarget = { element: foundLine, lineIndex: lineIndex };
                
                // If this looks like a double-tap starting, prevent text selection
                if (now - lastTapTime < 400 && lastTapLineIndex === lineIndex) {
                    e.preventDefault();
                }
                
                // Start long-press timer for TODO headings or image links
                const lines = textarea.value.split('\n');
                const lineText = lines[lineIndex] || '';
                const isTodo = /^\*+\s+(TODO|DOING|WAITING|NEXT|STARTED)\s/.test(lineText);
                const isImage = /\[\[file:(images\/[^\]]+\.(?:jpg|jpeg|png|gif|webp))\]/i.test(lineText);
                const isAudio = /\[\[file:(audio\/[^\]]+\.(?:webm|m4a|mp3|wav|ogg))\]/i.test(lineText);
                
                if (isTodo) {
                    longPressLineIndex = lineIndex;
                    longPressTimer = setTimeout(() => {
                        if (longPressLineIndex === lineIndex) {
                            e.preventDefault();
                            showDeadlineMenu(lineIndex);
                        }
                    }, 500);
                } else if (isImage) {
                    longPressLineIndex = lineIndex;
                    longPressTimer = setTimeout(() => {
                        if (longPressLineIndex === lineIndex) {
                            e.preventDefault();
                            showCaptionModal(lineIndex);
                        }
                    }, 500);
                } else if (isAudio) {
                    longPressLineIndex = lineIndex;
                    longPressTimer = setTimeout(() => {
                        if (longPressLineIndex === lineIndex) {
                            e.preventDefault();
                            showAudioTranscribeModal(lineIndex);
                        }
                    }, 500);
                }

                // Timestamp lines: <YYYY-MM-DD Day> or <YYYY-MM-DD Day HH:MM>
                const TIMESTAMP_RE = /<\d{4}-\d{2}-\d{2}\s+\w{3}(?:\s+\d{2}:\d{2})?>/;
                const isTimestampLine = TIMESTAMP_RE.test(lineText);
                if (isTimestampLine) {
                    longPressLineIndex = lineIndex;
                    longPressTimer = setTimeout(() => {
                        if (longPressLineIndex === lineIndex) {
                            e.preventDefault();
                            showTimestampEditModal(lineIndex);
                        }
                    }, 500);
                }

                // Table lines (stubs): long-press opens table editor
                const isTable = isTableStub(lineText) || /^\s*\|.*\|\s*$/.test(lineText);
                if (isTable) {
                    longPressLineIndex = lineIndex;
                    longPressTimer = setTimeout(() => {
                        if (longPressLineIndex === lineIndex) {
                            e.preventDefault();
                            // Position cursor on the table line then open editor
                            const lines = textarea.value.split('\n');
                            let pos = 0;
                            for (let i = 0; i < lineIndex; i++) pos += lines[i].length + 1;
                            textarea.selectionStart = textarea.selectionEnd = pos;
                            openTableEditor();
                        }
                    }, 500);
                }
            } else {
                swipeTarget = null;
            }
        }
    }, { passive: false });
    
    document.addEventListener('touchmove', (e) => {
        // Cancel long-press if finger moves
        const touch = e.touches[0];
        const deltaX = touch.clientX - touchStartX;
        const deltaY = touch.clientY - touchStartY;
        if (Math.abs(deltaX) > 10 || Math.abs(deltaY) > 10) {
            clearLongPress();
        }
        
        if (!swipeTarget) return;
        
        // If vertical movement is greater, cancel swipe
        if (Math.abs(deltaY) > Math.abs(deltaX) + 10) {
            swipeTarget = null;
            return;
        }
    }, { passive: true });
    
    document.addEventListener('touchend', (e) => {
        clearLongPress();
        if (!swipeTarget) return;
        
        const touch = e.changedTouches[0];
        const deltaX = touch.clientX - touchStartX;
        const deltaY = touch.clientY - touchStartY;
        const deltaTime = Date.now() - touchStartTime;
        const now = Date.now();
        
        // Check for double tap (minimal movement, quick tap)
        if (Math.abs(deltaX) < 15 && Math.abs(deltaY) < 15 && deltaTime < 300) {
            if (swipeTarget && swipeTarget.lineIndex !== undefined) {
                // Check if this is a double tap on the same line
                if (now - lastTapTime < 400 && lastTapLineIndex === swipeTarget.lineIndex) {
                    handleDoubleTap(swipeTarget.lineIndex);
                    lastTapTime = 0;
                    lastTapLineIndex = null;
                    swipeTarget = null;
                    return;
                }
                // Record this tap for potential double tap
                lastTapTime = now;
                lastTapLineIndex = swipeTarget.lineIndex;
            }
            swipeTarget = null;
            return;
        }
        
        // Need minimum horizontal swipe (50px) and reasonable speed (< 500ms)
        // and horizontal > vertical
        if (Math.abs(deltaX) < 50 || deltaTime > 500 || Math.abs(deltaY) > Math.abs(deltaX)) {
            swipeTarget = null;
            return;
        }
        
        if (swipeTarget === 'edge' && deltaX > 80) {
            // Swipe right from left edge - go back
            window.location.href = '/';
        } else if (swipeTarget && swipeTarget.lineIndex !== undefined) {
            // Swipe on header/list - indent/dedent
            const lines = textarea.value.split('\n');
            const lineIndex = swipeTarget.lineIndex;
            const lineText = lines[lineIndex];
            
            if (!lineText) {
                swipeTarget = null;
                return;
            }
            
            // Check if it's a header
            const headerMatch = lineText.match(/^(\*+)(\s.*)/);
            if (headerMatch) {
                if (deltaX > 50) {
                    // Swipe right - indent (add *)
                    lines[lineIndex] = '*' + headerMatch[1] + headerMatch[2];
                } else if (deltaX < -50 && headerMatch[1].length > 1) {
                    // Swipe left - dedent (remove *)
                    lines[lineIndex] = headerMatch[1].slice(1) + headerMatch[2];
                }
                textarea.value = lines.join('\n');
                updateOverlay();
                scheduleSave();
            } else {
                // Check if it's a list item
                const listMatch = lineText.match(/^(\s*)([-+]\s)(.*)/);
                if (listMatch) {
                    if (deltaX > 50) {
                        // Swipe right - indent (add 2 spaces)
                        lines[lineIndex] = listMatch[1] + '  ' + listMatch[2] + listMatch[3];
                    } else if (deltaX < -50 && listMatch[1].length >= 2) {
                        // Swipe left - dedent (remove 2 spaces)
                        lines[lineIndex] = listMatch[1].slice(2) + listMatch[2] + listMatch[3];
                    }
                    textarea.value = lines.join('\n');
                    updateOverlay();
                    scheduleSave();
                }
            }
        }
        
        swipeTarget = null;
    }, { passive: true });
    
    // ==================== INITIALIZATION COMPLETE ====================
    
    // Initialize
    textarea.value = contentToStubs(initialContent);
    updateOverlay();

    // Handle focus=end query param (from journal redirect)
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('focus') === 'end') {
        textarea.selectionStart = textarea.value.length;
        textarea.selectionEnd = textarea.value.length;
        textarea.scrollTop = textarea.scrollHeight;
    }

    textarea.focus();
    
    // Initialize undo state with the actual content
    lastUndoSnapshot = {
        value: textarea.value,
        selectionStart: 0,
        selectionEnd: 0
    };
    
    console.log('Editor initialized (textarea + overlay mode)');

    // ==================== HERO IMAGE HANDLING ====================

    // Initialize hero image based on config
    if (DENOTE_CONFIG.heroImage) {
        heroImageImg.src = DENOTE_CONFIG.heroImage;
        heroImagePreview.style.display = 'block';
        heroImageAddBtn.style.display = 'none';
    }

    // Add click handler for hero image add button
    heroImageAddBtn.addEventListener('click', function() {
        // Create hidden file input if needed
        let heroImageFileInput = document.getElementById('hero-image-file-input');
        if (!heroImageFileInput) {
            heroImageFileInput = document.createElement('input');
            heroImageFileInput.type = 'file';
            heroImageFileInput.id = 'hero-image-file-input';
            heroImageFileInput.accept = 'image/*';
            heroImageFileInput.style.display = 'none';
            heroImageFileInput.addEventListener('change', handleHeroImageUpload);
            document.body.appendChild(heroImageFileInput);
        }
        heroImageFileInput.click();
    });


    // Handle hero image upload
    async function handleHeroImageUpload(e) {
        const file = e.target.files[0];
        if (!file) return;

        // Reset preview state while uploading
        heroImagePreview.style.display = 'none';
        heroImageAddBtn.style.display = 'flex';

        const formData = new FormData();
        formData.append('image', file);

        try {
            const response = await fetch('/api/upload-image', {
                method: 'POST',
                body: formData
            });


            if (!response.ok) throw new Error('Upload failed');

            const data = await response.json();
            const imagePath = 'images/' + data.filename;

            // Update the hidden input with the image path
            heroImageValue.value = imagePath;
            heroImageImg.src = imagePath;

            // Mark as dirty and schedule save
            scheduleSave();

        } catch (err) {
            console.error('Hero image upload failed:', err);
            alert('Failed to upload image');
            // Reset preview on error
            heroImagePreview.style.display = 'none';
            heroImageAddBtn.style.display = 'flex';
            heroImageValue.value = '';
        }
    }

    // Remove hero image button click
    heroImageRemove.addEventListener('click', function(e) {
        e.preventDefault();
        e.stopPropagation();

        // Clear the hero image
        heroImageValue.value = '';
        heroImageImg.src = '';
        heroImagePreview.style.display = 'none';
        heroImageAddBtn.style.display = 'flex';

        // Mark as dirty and schedule save
        scheduleSave();
    });


    // ==================== HERO IMAGE HANDLING ====================

    // Initialize hero image based on config
    if (DENOTE_CONFIG.heroImage) {
        heroImageImg.src = DENOTE_CONFIG.heroImage;
        heroImagePreview.style.display = 'block';
        heroImageAddBtn.style.display = 'none';
    }

    // Add click handler for hero image add button
    heroImageAddBtn.addEventListener('click', function() {
        // Create hidden file input if needed
        let heroImageFileInput = document.getElementById('hero-image-file-input');
        if (!heroImageFileInput) {
            heroImageFileInput = document.createElement('input');
            heroImageFileInput.type = 'file';
            heroImageFileInput.id = 'hero-image-file-input';
            heroImageFileInput.accept = 'image/*';
            heroImageFileInput.style.display = 'none';
            heroImageFileInput.addEventListener('change', handleHeroImageUpload);
            document.body.appendChild(heroImageFileInput);
        }
        heroImageFileInput.click();
    });


    // Handle hero image upload
    async function handleHeroImageUpload(e) {
        const file = e.target.files[0];
        if (!file) return;

        // Reset preview state while uploading
        heroImagePreview.style.display = 'none';
        heroImageAddBtn.style.display = 'flex';

        const formData = new FormData();
        formData.append('image', file);

        try {
            const response = await fetch('/api/upload-image', {
                method: 'POST',
                body: formData
            });


            if (!response.ok) throw new Error('Upload failed');

            const data = await response.json();
            const imagePath = 'images/' + data.filename;

            // Update the hidden input with the image path
            heroImageValue.value = imagePath;
            heroImageImg.src = imagePath;

            // Mark as dirty and schedule save
            scheduleSave();

        } catch (err) {
            console.error('Hero image upload failed:', err);
            alert('Failed to upload image');
            // Reset preview on error
            heroImagePreview.style.display = 'none';
            heroImageAddBtn.style.display = 'flex';
            heroImageValue.value = '';
        }
    }


    // Listen for hero image value changes to trigger save
    heroImageValue.addEventListener('input', function() {
        scheduleSave();
    });

    // Remove hero image button click
    heroImageRemove.addEventListener('click', function(e) {
        e.preventDefault();
        e.stopPropagation();

        // Clear the hero image
        heroImageValue.value = '';
        heroImageImg.src = '';
        heroImagePreview.style.display = 'none';
        heroImageAddBtn.style.display = 'flex';

        // Mark as dirty and schedule save
        scheduleSave();
    });


})();
