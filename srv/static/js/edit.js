(function() {
    const titleInput = document.getElementById('title');
    const tagsInput = document.getElementById('tags');
    const dateDisplay = document.getElementById('date-display');
    const tagsDropdown = document.getElementById('tags-dropdown');
    
    // Track current date value
    let currentDateStr = dateDisplay.dataset.date;
    const editor = document.getElementById('editor');
    const gutter = document.getElementById('gutter');
    const status = document.getElementById('status');
    const noteId = DENOTE_CONFIG.noteId;
    
    // Custom undo/redo stack
    const undoStack = [];
    const redoStack = [];
    const MAX_UNDO_STACK = 100;
    let lastSavedState = null;
    
    function pushUndo(state) {
        if (state === lastSavedState) return; // Don't push duplicate states
        undoStack.push(state);
        if (undoStack.length > MAX_UNDO_STACK) {
            undoStack.shift();
        }
        redoStack.length = 0; // Clear redo stack on new change
        lastSavedState = state;
    }
    
    function performUndo() {
        if (undoStack.length === 0) return;
        const currentState = getPlainText();
        redoStack.push(currentState);
        const prevState = undoStack.pop();
        lastSavedState = prevState;
        renderContent(prevState);
        scheduleSave();
        // Update toolbar state after re-render
        setTimeout(() => {
            if (typeof updateTableControls === 'function') updateTableControls();
        }, 0);
    }
    
    function performRedo() {
        if (redoStack.length === 0) return;
        const currentState = getPlainText();
        undoStack.push(currentState);
        const nextState = redoStack.pop();
        lastSavedState = nextState;
        renderContent(nextState);
        scheduleSave();
        // Update toolbar state after re-render
        setTimeout(() => {
            if (typeof updateTableControls === 'function') updateTableControls();
        }, 0);
    }
    
    // Save state before changes (call this before modifying content)
    let lastUndoTime = 0;
    let lastUndoContent = null;
    const UNDO_DEBOUNCE_MS = 50; // Debounce for programmatic changes
    const UNDO_TYPING_PAUSE_MS = 500; // Save after pause in typing
    let typingUndoTimer = null;
    
    function saveUndoState() {
        const now = Date.now();
        if (now - lastUndoTime < UNDO_DEBOUNCE_MS) return;
        const content = getPlainText();
        if (content === lastUndoContent) return; // Don't save duplicate
        lastUndoTime = now;
        lastUndoContent = content;
        pushUndo(content);
    }
    
    // Save undo state after typing pause
    function scheduleTypingUndo() {
        if (typingUndoTimer) clearTimeout(typingUndoTimer);
        typingUndoTimer = setTimeout(() => {
            saveUndoState();
            typingUndoTimer = null;
        }, UNDO_TYPING_PAUSE_MS);
    }
    
    // Gutter touch handling - prevent focus loss on mobile
    let touchedFoldToggle = null;
    gutter.addEventListener('mousedown', (e) => {
        if (e.target.closest('.fold-toggle')) {
            e.preventDefault();
        }
    });
    gutter.addEventListener('touchstart', (e) => {
        const toggle = e.target.closest('.fold-toggle');
        if (toggle) {
            e.preventDefault();
            touchedFoldToggle = toggle;
        }
    }, { passive: false });
    gutter.addEventListener('touchend', (e) => {
        if (touchedFoldToggle) {
            e.preventDefault();
            handleFoldToggle(touchedFoldToggle);
            touchedFoldToggle = null;
        }
    }, { passive: false });
    gutter.addEventListener('click', (e) => {
        const toggle = e.target.closest('.fold-toggle');
        if (toggle) {
            handleFoldToggle(toggle);
        }
    });
    
    function handleFoldToggle(toggle) {
        const lineIndex = toggle.dataset.lineIndex;
        const line = editor.querySelector(`.line[data-line-index="${lineIndex}"]`);
        if (line && line.classList.contains('header')) {
            toggleFold(line);
        }
    }
    
    // All available tags for autocomplete
    let allTags = [];
    fetch('/api/tags')
        .then(r => r.json())
        .then(tags => { allTags = tags || []; });
    
    let saveTimeout = null;
    let isDirty = false;
    let isSaving = false;
    let savePromise = null;
    
    // Initialize content
    const initialContent = DENOTE_CONFIG.initialContent;
    renderContent(initialContent);
    
    // Track cursor position for table controls
    let lastTableBounds = null;
    
    // Also update on focus and click
    editor.addEventListener('focus', () => updateTableControls(), true);
    editor.addEventListener('click', () => updateTableControls());
    
    document.addEventListener('selectionchange', () => {
        if (document.activeElement === editor || editor.contains(document.activeElement)) {
            updateTableControls();
            // No auto-align on selection change - it causes cursor jumping
            // User can align explicitly with the Align button or Tab
        }
    });
    
    // Focus at end if requested (e.g., from quick journal)
    if (new URLSearchParams(window.location.search).get('focus') === 'end') {
        // Use setTimeout to ensure DOM is ready and help with mobile keyboard
        setTimeout(() => {
            const lines = editor.querySelectorAll('.line');
            if (lines.length > 0) {
                const lastLine = lines[lines.length - 1];
                
                // Focus editor first (important for mobile)
                editor.focus();
                
                // Then set cursor position
                const range = document.createRange();
                const sel = window.getSelection();
                range.selectNodeContents(lastLine);
                range.collapse(false); // collapse to end
                sel.removeAllRanges();
                sel.addRange(range);
                
                lastLine.scrollIntoView({ behavior: 'smooth', block: 'center' });
                
                // Trigger click to help mobile keyboard appear
                editor.click();
            }
        }, 100);
    }
    
    function setStatus(state) {
        status.className = 'editor-status';
        if (state === 'dirty') status.classList.add('dirty');
        else if (state === 'saving') status.classList.add('saving');
        else if (state === 'saved') status.classList.add('saved');
        // Clear saved indicator after delay
        if (state === 'saved') {
            setTimeout(() => {
                if (status.classList.contains('saved')) {
                    status.className = 'editor-status';
                }
            }, 2000);
        }
    }
    
    function getPlainText() {
        // Convert editor content back to plain text
        const lines = [];
        
        for (const child of editor.children) {
            if (child.classList.contains('line')) {
                // Regular line (including table rows)
                let lineText = '';
                child.childNodes.forEach(node => {
                    if (node.nodeType === Node.TEXT_NODE) {
                        lineText += node.textContent;
                    } else if (node.classList && node.classList.contains('org-link')) {
                        // Reconstruct org-mode link format
                        const url = node.dataset.url || '';
                        const desc = node.textContent || '';
                        lineText += `[[${url}][${desc}]]`;
                    }
                });
                lines.push(lineText);
            }
        }
        
        return lines.join('\n');
    }
    
    // Check if a line is a table row
    function isTableRow(line) {
        return /^\s*\|.*\|\s*$/.test(line);
    }
    
    // Check if a line is a table separator
    function isTableSeparator(line) {
        return /^\s*\|[-+]+\|\s*$/.test(line);
    }
    
    // Parse table cells from a line
    function parseTableCells(line) {
        const inner = line.trim().slice(1, -1); // Remove leading/trailing |
        return inner.split('|').map(c => c.trim());
    }
    
    // Generate org-mode table line from cells
    function generateTableLine(cells, colWidths) {
        return '| ' + cells.map((c, i) => (c || '').padEnd(colWidths[i] || 3)).join(' | ') + ' |';
    }
    
    // Generate separator line
    function generateSeparatorLine(colWidths) {
        return '|' + colWidths.map(w => '-'.repeat(w + 2)).join('+') + '|';
    }
    
    // Find table bounds around a line index
    function findTableBounds(lines, lineIndex) {
        if (!isTableRow(lines[lineIndex])) return null;
        
        let start = lineIndex;
        let end = lineIndex;
        
        // Find start
        while (start > 0 && isTableRow(lines[start - 1])) {
            start--;
        }
        
        // Find end
        while (end < lines.length - 1 && isTableRow(lines[end + 1])) {
            end++;
        }
        
        return { start, end };
    }
    
    // Realign a table (recalculate column widths and reformat)
    function realignTable(lines, tableStart, tableEnd) {
        const tableLines = lines.slice(tableStart, tableEnd + 1);
        
        // Find separator line index (if any)
        let sepIdx = -1;
        tableLines.forEach((line, i) => {
            if (isTableSeparator(line) && sepIdx === -1) sepIdx = i;
        });
        
        // Parse all data rows (non-separator)
        const dataRows = [];
        tableLines.forEach((line, i) => {
            if (!isTableSeparator(line)) {
                dataRows.push({ idx: i, cells: parseTableCells(line) });
            }
        });
        
        if (dataRows.length === 0) return lines;
        
        // Calculate column count and widths
        const colCount = Math.max(...dataRows.map(r => r.cells.length));
        const colWidths = [];
        for (let c = 0; c < colCount; c++) {
            let maxWidth = 3;
            dataRows.forEach(row => {
                const cell = row.cells[c] || '';
                maxWidth = Math.max(maxWidth, cell.length);
            });
            colWidths.push(maxWidth);
        }
        
        // Rebuild table lines
        const newTableLines = [];
        let dataRowIdx = 0;
        tableLines.forEach((line, i) => {
            if (isTableSeparator(line)) {
                newTableLines.push(generateSeparatorLine(colWidths));
            } else {
                const row = dataRows[dataRowIdx++];
                // Pad cells array to colCount
                while (row.cells.length < colCount) row.cells.push('');
                newTableLines.push(generateTableLine(row.cells, colWidths));
            }
        });
        
        // Replace in lines array
        const result = [...lines];
        for (let i = 0; i < newTableLines.length; i++) {
            result[tableStart + i] = newTableLines[i];
        }
        
        return result;
    }
    
    // Save and restore scroll position
    function saveScrollPosition() {
        return window.scrollY;
    }
    
    function restoreScrollPosition(scrollY) {
        window.scrollTo(0, scrollY);
    }
    
    // Save cursor position (line index and offset within line)
    function saveCursorPosition() {
        const currentLine = getCurrentLine();
        if (!currentLine) return null;
        
        const sel = window.getSelection();
        if (sel.rangeCount === 0) return null;
        
        const range = sel.getRangeAt(0);
        let offset = 0;
        
        // Calculate offset within the line's text content
        if (range.startContainer.nodeType === Node.TEXT_NODE) {
            let node = currentLine.firstChild;
            while (node && node !== range.startContainer) {
                if (node.nodeType === Node.TEXT_NODE) {
                    offset += node.textContent.length;
                }
                node = node.nextSibling;
            }
            offset += range.startOffset;
        }
        
        return {
            lineIndex: parseInt(currentLine.dataset.lineIndex),
            offset: offset,
            scrollY: window.scrollY
        };
    }
    
    // Restore cursor position after DOM rebuild
    function restoreCursorPosition(saved) {
        if (!saved) return;
        
        setTimeout(() => {
            const line = editor.querySelector(`[data-line-index="${saved.lineIndex}"]`);
            if (line) {
                line.focus();
                
                // Try to restore offset within line
                const textNode = line.firstChild;
                if (textNode && textNode.nodeType === Node.TEXT_NODE) {
                    const maxOffset = Math.min(saved.offset, textNode.textContent.length);
                    const range = document.createRange();
                    const sel = window.getSelection();
                    range.setStart(textNode, maxOffset);
                    range.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(range);
                }
                
                // Restore scroll
                window.scrollTo(0, saved.scrollY);
            }
        }, 0);
    }
    
    // Add a row to table at cursor position
    function addTableRowAtCursor() {
        saveUndoState();
        const scrollY = window.scrollY;
        const text = getPlainText();
        const lines = text.split('\n');
        const currentLine = getCurrentLine();
        if (!currentLine) return;
        
        const lineIndex = parseInt(currentLine.dataset.lineIndex);
        const bounds = findTableBounds(lines, lineIndex);
        if (!bounds) return;
        
        // Parse current row to get column count
        const cells = parseTableCells(lines[lineIndex]);
        const colCount = cells.length;
        
        // Create empty row
        const emptyRow = '| ' + Array(colCount).fill('  ').join(' | ') + ' |';
        
        // Insert after current line
        lines.splice(lineIndex + 1, 0, emptyRow);
        
        // Realign table
        const newBounds = findTableBounds(lines, lineIndex);
        const aligned = realignTable(lines, newBounds.start, newBounds.end);
        
        renderContent(aligned.join('\n'));
        scheduleSave();
        
        // Focus new row and place cursor in first cell
        setTimeout(() => {
            const newLine = editor.querySelector(`[data-line-index="${lineIndex + 1}"]`);
            if (newLine) {
                newLine.focus();
                const range = document.createRange();
                const sel = window.getSelection();
                if (newLine.firstChild) {
                    range.setStart(newLine.firstChild, 2); // After "| "
                    range.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(range);
                }
                window.scrollTo(0, scrollY);
            }
        }, 0);
    }
    
    // Add a column to table at cursor position
    function addTableColAtCursor() {
        saveUndoState();
        const saved = saveCursorPosition();
        const text = getPlainText();
        const lines = text.split('\n');
        const currentLine = getCurrentLine();
        if (!currentLine) return;
        
        const lineIndex = parseInt(currentLine.dataset.lineIndex);
        const bounds = findTableBounds(lines, lineIndex);
        if (!bounds) return;
        
        // Add empty cell to each row
        for (let i = bounds.start; i <= bounds.end; i++) {
            const line = lines[i];
            if (isTableSeparator(line)) {
                // Add separator cell
                lines[i] = line.slice(0, -1) + '+-----' + '|';
            } else {
                // Add empty cell before final |
                lines[i] = line.slice(0, -1) + ' |     |';
            }
        }
        
        // Realign table
        const aligned = realignTable(lines, bounds.start, bounds.end);
        
        renderContent(aligned.join('\n'));
        scheduleSave();
        restoreCursorPosition(saved);
    }
    
    // Delete current row from table
    // Add a horizontal separator line to table at cursor position
    function addTableSeparatorAtCursor() {
        saveUndoState();
        const saved = saveCursorPosition();
        const text = getPlainText();
        const lines = text.split('\n');
        const currentLine = getCurrentLine();
        if (!currentLine) return;
        
        const lineIndex = parseInt(currentLine.dataset.lineIndex);
        const bounds = findTableBounds(lines, lineIndex);
        if (!bounds) return;
        
        // Parse current row to get column count and widths
        const tableLines = lines.slice(bounds.start, bounds.end + 1);
        const dataRows = tableLines.filter(l => !isTableSeparator(l));
        if (dataRows.length === 0) return;
        
        const colCount = Math.max(...dataRows.map(r => parseTableCells(r).length));
        const colWidths = [];
        for (let c = 0; c < colCount; c++) {
            let maxWidth = 3;
            dataRows.forEach(row => {
                const cells = parseTableCells(row);
                const cell = cells[c] || '';
                maxWidth = Math.max(maxWidth, cell.length);
            });
            colWidths.push(maxWidth);
        }
        
        // Create separator line with proper widths
        const sepLine = generateSeparatorLine(colWidths);
        
        // Insert after current line
        lines.splice(lineIndex + 1, 0, sepLine);
        
        renderContent(lines.join('\n'));
        scheduleSave();
        
        // Focus the line after the separator (adjust for inserted line)
        if (saved) saved.lineIndex = lineIndex + 2;
        restoreCursorPosition(saved);
    }
    
    function deleteTableRowAtCursor() {
        saveUndoState();
        const saved = saveCursorPosition();
        const text = getPlainText();
        const lines = text.split('\n');
        const currentLine = getCurrentLine();
        if (!currentLine) return;
        
        const lineIndex = parseInt(currentLine.dataset.lineIndex);
        const bounds = findTableBounds(lines, lineIndex);
        if (!bounds) return;
        
        // Count data rows (non-separator)
        let dataRowCount = 0;
        for (let i = bounds.start; i <= bounds.end; i++) {
            if (!isTableSeparator(lines[i])) dataRowCount++;
        }
        
        // Don't delete if only one data row left
        if (dataRowCount <= 1 && !isTableSeparator(lines[lineIndex])) return;
        
        // Remove current line
        lines.splice(lineIndex, 1);
        
        // Adjust cursor to previous line if we deleted current
        if (saved && saved.lineIndex >= lineIndex) {
            saved.lineIndex = Math.max(0, lineIndex - 1);
            saved.offset = 2; // Position after "| "
        }
        
        // Check if table still exists and realign
        if (lineIndex <= lines.length && isTableRow(lines[Math.min(lineIndex, lines.length - 1)])) {
            const newBounds = findTableBounds(lines, Math.min(lineIndex, lines.length - 1));
            if (newBounds) {
                const aligned = realignTable(lines, newBounds.start, newBounds.end);
                renderContent(aligned.join('\n'));
                scheduleSave();
                restoreCursorPosition(saved);
                return;
            }
        }
        
        renderContent(lines.join('\n'));
        scheduleSave();
        restoreCursorPosition(saved);
    }
    
    // Delete last column from table
    function deleteTableColAtCursor() {
        saveUndoState();
        const saved = saveCursorPosition();
        const text = getPlainText();
        const lines = text.split('\n');
        const currentLine = getCurrentLine();
        if (!currentLine) return;
        
        const lineIndex = parseInt(currentLine.dataset.lineIndex);
        const bounds = findTableBounds(lines, lineIndex);
        if (!bounds) return;
        
        // Check column count
        const firstDataRow = lines.slice(bounds.start, bounds.end + 1).find(l => !isTableSeparator(l));
        if (!firstDataRow) return;
        const colCount = parseTableCells(firstDataRow).length;
        if (colCount <= 1) return;
        
        // Remove last cell from each row
        for (let i = bounds.start; i <= bounds.end; i++) {
            const line = lines[i];
            if (isTableSeparator(line)) {
                // Remove last separator segment
                const parts = line.split(/[+|]/).filter(p => p);
                parts.pop();
                lines[i] = '|' + parts.map(p => p).join('+') + '|';
            } else {
                // Remove last cell
                const cells = parseTableCells(line);
                cells.pop();
                lines[i] = '| ' + cells.join(' | ') + ' |';
            }
        }
        
        // Realign table
        const aligned = realignTable(lines, bounds.start, bounds.end);
        
        renderContent(aligned.join('\n'));
        scheduleSave();
        restoreCursorPosition(saved);
    }
    
    // Move table row up
    function moveTableRowUp() {
        const currentLine = getCurrentLine();
        if (!currentLine || !currentLine.classList.contains('table-row')) return;
        
        const prevLine = currentLine.previousElementSibling;
        if (!prevLine || !prevLine.classList.contains('table-row')) return;
        
        // Don't move past separator or header row
        if (prevLine.classList.contains('table-separator') || prevLine.classList.contains('table-header')) return;
        
        saveUndoState();
        const saved = saveCursorPosition();
        if (saved) saved.lineIndex--;
        
        const text = getPlainText();
        const lines = text.split('\n');
        const lineIndex = parseInt(currentLine.dataset.lineIndex);
        
        // Swap lines
        [lines[lineIndex], lines[lineIndex - 1]] = [lines[lineIndex - 1], lines[lineIndex]];
        
        renderContent(lines.join('\n'));
        scheduleSave();
        restoreCursorPosition(saved);
    }
    
    // Move table row down
    function moveTableRowDown() {
        const currentLine = getCurrentLine();
        if (!currentLine || !currentLine.classList.contains('table-row')) return;
        
        const nextLine = currentLine.nextElementSibling;
        if (!nextLine || !nextLine.classList.contains('table-row')) return;
        
        // Don't move past separator
        if (nextLine.classList.contains('table-separator')) return;
        
        saveUndoState();
        const saved = saveCursorPosition();
        if (saved) saved.lineIndex++;
        
        const text = getPlainText();
        const lines = text.split('\n');
        const lineIndex = parseInt(currentLine.dataset.lineIndex);
        
        // Swap lines
        [lines[lineIndex], lines[lineIndex + 1]] = [lines[lineIndex + 1], lines[lineIndex]];
        
        renderContent(lines.join('\n'));
        scheduleSave();
        restoreCursorPosition(saved);
    }
    
    // Navigate to prev/next table row
    function navTableRow(direction) {
        const currentLine = getCurrentLine();
        if (!currentLine || !currentLine.classList.contains('table-row')) return;
        
        // Find which column we're in
        const sel = window.getSelection();
        if (sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        const lineText = currentLine.textContent;
        
        let cursorOffset = 0;
        if (range.startContainer.nodeType === Node.TEXT_NODE) {
            cursorOffset = range.startOffset;
        }
        
        // Count which cell we're in (by counting pipes before cursor)
        let cellIndex = 0;
        for (let i = 0; i < cursorOffset && i < lineText.length; i++) {
            if (lineText[i] === '|') cellIndex++;
        }
        cellIndex = Math.max(0, cellIndex - 1); // Adjust for leading pipe
        
        let targetLine = direction < 0 
            ? currentLine.previousElementSibling 
            : currentLine.nextElementSibling;
        
        // Skip separator rows
        while (targetLine && targetLine.classList.contains('table-separator')) {
            targetLine = direction < 0 
                ? targetLine.previousElementSibling 
                : targetLine.nextElementSibling;
        }
        
        if (targetLine && targetLine.classList.contains('table-row')) {
            targetLine.focus();
            
            // Find the same cell in the target row
            const targetText = targetLine.textContent;
            const pipes = [];
            for (let i = 0; i < targetText.length; i++) {
                if (targetText[i] === '|') pipes.push(i);
            }
            
            // Position cursor at same column (or last column if fewer columns)
            const targetCellIndex = Math.min(cellIndex, pipes.length - 2);
            const targetPipePos = pipes[targetCellIndex] || 0;
            
            const newRange = document.createRange();
            if (targetLine.firstChild) {
                newRange.setStart(targetLine.firstChild, targetPipePos + 2); // After "| "
                newRange.collapse(true);
                sel.removeAllRanges();
                sel.addRange(newRange);
            }
        }
    }
    
    // Navigate to prev/next cell (like Tab but with buttons)
    function navTableCell(direction) {
        const currentLine = getCurrentLine();
        if (!currentLine || !currentLine.classList.contains('table-row')) return;
        if (isTableSeparator(currentLine.textContent)) return;
        
        const sel = window.getSelection();
        if (sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        const lineText = currentLine.textContent;
        
        // Find cursor offset in line
        let cursorOffset = 0;
        if (range.startContainer.nodeType === Node.TEXT_NODE) {
            cursorOffset = range.startOffset;
        }
        
        // Find all pipe positions
        const pipes = [];
        for (let i = 0; i < lineText.length; i++) {
            if (lineText[i] === '|') pipes.push(i);
        }
        
        if (direction < 0) {
            // Move to previous cell
            let targetPipe = -1;
            for (let i = pipes.length - 1; i >= 0; i--) {
                if (pipes[i] < cursorOffset - 1) {
                    targetPipe = pipes[i];
                    break;
                }
            }
            
            if (targetPipe === -1) {
                // Move to previous row's last cell
                navTableRow(-1);
                // Then move to end of that row
                const newLine = getCurrentLine();
                if (newLine && newLine.classList.contains('table-row')) {
                    const newText = newLine.textContent;
                    const newPipes = [];
                    for (let i = 0; i < newText.length; i++) {
                        if (newText[i] === '|') newPipes.push(i);
                    }
                    if (newPipes.length >= 2) {
                        const newRange = document.createRange();
                        newRange.setStart(newLine.firstChild, newPipes[newPipes.length - 2] + 2);
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                    }
                }
            } else {
                const newRange = document.createRange();
                newRange.setStart(currentLine.firstChild, targetPipe + 2);
                newRange.collapse(true);
                sel.removeAllRanges();
                sel.addRange(newRange);
            }
        } else {
            // Move to next cell
            let targetPipe = -1;
            for (let i = 0; i < pipes.length; i++) {
                if (pipes[i] > cursorOffset) {
                    targetPipe = pipes[i];
                    break;
                }
            }
            
            if (targetPipe === -1 || targetPipe === pipes[pipes.length - 1]) {
                // Move to next row's first cell
                navTableRow(1);
            } else {
                const newRange = document.createRange();
                newRange.setStart(currentLine.firstChild, targetPipe + 2);
                newRange.collapse(true);
                sel.removeAllRanges();
                sel.addRange(newRange);
            }
        }
    }
    
    // Table toolbar in bottom bar
    const toolbarNormal = document.getElementById('toolbar-normal');
    const toolbarTable = document.getElementById('toolbar-table');
    
    function alignTableAtCursor() {
        const saved = saveCursorPosition();
        const text = getPlainText();
        const lines = text.split('\n');
        const currentLine = getCurrentLine();
        if (!currentLine) return;
        
        const lineIndex = parseInt(currentLine.dataset.lineIndex);
        const bounds = findTableBounds(lines, lineIndex);
        if (!bounds) return;
        
        saveUndoState();
        const aligned = realignTable(lines, bounds.start, bounds.end);
        renderContent(aligned.join('\n'));
        scheduleSave();
        restoreCursorPosition(saved);
    }
    
    // Handle table toolbar button clicks
    toolbarTable.addEventListener('mousedown', (e) => {
        e.preventDefault(); // Prevent focus loss
    });
    
    toolbarTable.addEventListener('click', (e) => {
        const tableActionBtn = e.target.closest('[data-table-action]');
        const actionBtn = e.target.closest('[data-action]');
        
        if (tableActionBtn) {
            const action = tableActionBtn.dataset.tableAction;
            switch (action) {
                case 'add-row': addTableRowAtCursor(); break;
                case 'add-col': addTableColAtCursor(); break;
                case 'add-sep': addTableSeparatorAtCursor(); break;
                case 'del-row': deleteTableRowAtCursor(); break;
                case 'del-col': deleteTableColAtCursor(); break;
                case 'align': alignTableAtCursor(); break;
                case 'move-row-up': moveTableRowUp(); break;
                case 'move-row-down': moveTableRowDown(); break;
                case 'nav-up': navTableRow(-1); break;
                case 'nav-down': navTableRow(1); break;
                case 'nav-left': navTableCell(-1); break;
                case 'nav-right': navTableCell(1); break;
            }
            // Close overflow menu after action
            tableOverflow.classList.remove('visible');
        } else if (actionBtn) {
            const action = actionBtn.dataset.action;
            switch (action) {
                case 'undo': performUndo(); break;
                case 'table-more':
                    tableOverflow.classList.toggle('visible');
                    break;
                case 'exit-table':
                    // Move cursor to line after table
                    const currentLine = getCurrentLine();
                    if (!currentLine) return;
                    const lineIndex = parseInt(currentLine.dataset.lineIndex);
                    const text = getPlainText();
                    const textLines = text.split('\n');
                    const bounds = findTableBounds(textLines, lineIndex);
                    if (bounds) {
                        const lineAfter = editor.querySelector(`[data-line-index="${bounds.end + 1}"]`);
                        if (lineAfter) {
                            lineAfter.focus();
                            const range = document.createRange();
                            const sel = window.getSelection();
                            range.selectNodeContents(lineAfter);
                            range.collapse(true);
                            sel.removeAllRanges();
                            sel.addRange(range);
                        }
                    }
                    updateTableControls();
                    tableOverflow.classList.remove('visible');
                    break;
            }
        }
    });
    
    // Table overflow menu
    const tableOverflow = document.getElementById('toolbar-table-overflow');
    
    tableOverflow.addEventListener('mousedown', (e) => {
        e.preventDefault();
    });
    
    tableOverflow.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-table-action]');
        if (!btn) return;
        
        const action = btn.dataset.tableAction;
        switch (action) {
            case 'add-col': addTableColAtCursor(); break;
            case 'del-col': deleteTableColAtCursor(); break;
            case 'add-sep': addTableSeparatorAtCursor(); break;
        }
        tableOverflow.classList.remove('visible');
    });
    
    function updateTableControls() {
        const currentLine = getCurrentLine();
        const inTable = currentLine && currentLine.classList.contains('table-row');
        
        if (inTable) {
            toolbarNormal.classList.add('hidden');
            toolbarTable.classList.add('active');
        } else {
            toolbarNormal.classList.remove('hidden');
            toolbarTable.classList.remove('active');
        }
    }
    
    function renderContent(text) {
        // Save folded state before re-render
        const foldedHeaders = new Map();
        document.querySelectorAll('.line.header.folded').forEach(h => {
            // Use the header text as key (more reliable than index which may shift)
            foldedHeaders.set(h.textContent.trim(), true);
        });
        
        const lines = text.split('\n');
        editor.innerHTML = '';
        
        let i = 0;
        
        // Find table bounds for styling
        const tableBounds = [];
        let inTable = false;
        let tableStart = -1;
        for (let j = 0; j < lines.length; j++) {
            if (isTableRow(lines[j])) {
                if (!inTable) {
                    inTable = true;
                    tableStart = j;
                }
            } else {
                if (inTable) {
                    tableBounds.push({ start: tableStart, end: j - 1 });
                    inTable = false;
                }
            }
        }
        if (inTable) {
            tableBounds.push({ start: tableStart, end: lines.length - 1 });
        }
        
        // Find separator indices within each table
        const separatorIndices = new Set();
        const headerRowIndices = new Set();
        tableBounds.forEach(bounds => {
            let foundSep = false;
            for (let j = bounds.start; j <= bounds.end; j++) {
                if (isTableSeparator(lines[j])) {
                    separatorIndices.add(j);
                    foundSep = true;
                } else if (!foundSep) {
                    headerRowIndices.add(j);
                }
            }
        });
        
        // Find begin/end block pairs for background styling
        // Map line index -> { type: 'src'|'example'|'user'|'assistant'|'tool'|'export'|'quote'|'aside', position: 'begin'|'end'|'inner' }
        const blockLines = new Map();
        const blockStack = [];
        for (let j = 0; j < lines.length; j++) {
            const lower = lines[j].toLowerCase().trim();
            // Check for begin blocks
            const beginMatch = lower.match(/^#\+begin_(src|example|user|assistant|tool|export|quote|aside)/);
            if (beginMatch) {
                const blockType = beginMatch[1];
                blockStack.push({ type: blockType, start: j });
                blockLines.set(j, { type: blockType, position: 'begin' });
                continue;
            }
            // Check for end blocks
            const endMatch = lower.match(/^#\+end_(src|example|user|assistant|tool|export|quote|aside)/);
            if (endMatch && blockStack.length > 0) {
                const blockType = endMatch[1];
                // Find matching begin
                for (let k = blockStack.length - 1; k >= 0; k--) {
                    if (blockStack[k].type === blockType) {
                        blockLines.set(j, { type: blockType, position: 'end' });
                        blockStack.splice(k, 1);
                        break;
                    }
                }
                continue;
            }
            // Mark inner lines of current block
            if (blockStack.length > 0) {
                const currentBlock = blockStack[blockStack.length - 1];
                blockLines.set(j, { type: currentBlock.type, position: 'inner' });
            }
        }
        
        while (i < lines.length) {
            const lineText = lines[i];
            const div = document.createElement('div');
            div.className = 'line';
            div.dataset.lineIndex = i;
            
            // Detect line type
            const headerMatch = lineText.match(/^(\*+)\s/);
            const listMatch = lineText.match(/^(\s*)[-+]\s/);
            const imageMatch = lineText.match(/\[\[file:(images\/[^\]]+\.(jpg|jpeg|png|gif|webp))\]\]/i);
            const isTableRowLine = isTableRow(lineText);
            
            let isMovable = false;
            
            // Table row styling
            if (isTableRowLine) {
                div.classList.add('table-row');
                if (separatorIndices.has(i)) {
                    div.classList.add('table-separator');
                }
                if (headerRowIndices.has(i)) {
                    div.classList.add('table-header');
                }
            }
            
            if (headerMatch) {
                div.classList.add('header', 'h' + Math.min(headerMatch[1].length, 3));
                div.dataset.level = headerMatch[1].length;
                div.dataset.blockType = 'header';
                isMovable = true;
            } else if (listMatch) {
                div.dataset.blockType = 'list';
                div.dataset.indent = listMatch[1].length;
                isMovable = true;
            } else if (imageMatch) {
                div.classList.add('image-line');
                div.dataset.blockType = 'image';
                div.dataset.imagePath = imageMatch[1];
                isMovable = true;
            }
            
            // Mark movable blocks
            if (isMovable) {
                div.classList.add('movable');
            }
            
            // Apply block background styling
            const blockInfo = blockLines.get(i);
            if (blockInfo) {
                div.classList.add('org-block', `org-block-${blockInfo.type}`, `org-block-${blockInfo.position}`);
            }
            
            // Add text content, rendering links specially
            renderLineContent(div, lineText);
            
            // Add image preview (non-editable) - visibility controlled by .show-images class on editor
            if (imageMatch) {
                const imgContainer = document.createElement('div');
                imgContainer.className = 'image-preview-container';
                imgContainer.contentEditable = 'false';
                
                const img = document.createElement('img');
                img.className = 'image-preview';
                img.src = '/' + imageMatch[1];
                img.alt = 'Image preview';
                img.onload = () => updateGutter();
                imgContainer.appendChild(img);
                
                div.appendChild(imgContainer);
            }
            
            editor.appendChild(div);
            i++;
        }
        
        // Ensure at least one line
        if (editor.children.length === 0) {
            const div = document.createElement('div');
            div.className = 'line';
            div.dataset.lineIndex = '0';
            div.appendChild(document.createElement('br'));
            editor.appendChild(div);
        }
        
        // Restore folded state
        if (foldedHeaders.size > 0) {
            document.querySelectorAll('.line.header').forEach(h => {
                if (foldedHeaders.has(h.textContent.trim())) {
                    h.classList.add('folded');
                    // Hide children until next header of same or higher level
                    const level = parseInt(h.dataset.level);
                    let next = h.nextElementSibling;
                    while (next) {
                        if (next.classList.contains('header')) {
                            const nextLevel = parseInt(next.dataset.level);
                            if (nextLevel <= level) break;
                        }
                        next.style.display = 'none';
                        next = next.nextElementSibling;
                    }
                }
            });
        }
        
        updateGutter();
        updateMoveButtons();
    }
    
    // Render line content with link parsing
    function renderLineContent(container, text) {
        // Regex to match org-mode links: [[url][description]] or [[url]]
        const linkRegex = /\[\[([^\]]+)\](?:\[([^\]]+)\])?\]/g;
        let lastIndex = 0;
        let match;
        
        while ((match = linkRegex.exec(text)) !== null) {
            // Add text before the link
            if (match.index > lastIndex) {
                container.appendChild(document.createTextNode(text.substring(lastIndex, match.index)));
            }
            
            const url = match[1];
            const description = match[2] || url;
            
            // Check if this is an image link (already handled separately)
            if (/^file:images\/.*\.(jpg|jpeg|png|gif|webp)$/i.test(url)) {
                // Keep as raw text for image handling
                container.appendChild(document.createTextNode(match[0]));
            } else {
                // Create clickable link element
                const linkSpan = document.createElement('span');
                linkSpan.className = 'org-link';
                linkSpan.textContent = description;
                linkSpan.dataset.url = url;
                linkSpan.contentEditable = 'false';
                linkSpan.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openLinkModal(url, description, linkSpan);
                };
                container.appendChild(linkSpan);
            }
            
            lastIndex = match.index + match[0].length;
        }
        
        // Add remaining text after last link
        if (lastIndex < text.length) {
            container.appendChild(document.createTextNode(text.substring(lastIndex)));
        }
        
        // If no content was added, add empty text node
        if (container.childNodes.length === 0 || (container.childNodes.length === 1 && container.firstChild.textContent === '')) {
            if (container.childNodes.length === 0) {
                container.appendChild(document.createTextNode(''));
            }
        }
    }
    
    function deleteLine(index) {
        const text = getPlainText();
        const lines = text.split('\n');
        lines.splice(index, 1);
        renderContent(lines.join('\n'));
        scheduleSave();
    }
    
    function moveBlock(index, direction) {
        const text = getPlainText();
        const lines = text.split('\n');
        const line = lines[index];
        let newIndex = index; // Track where the block ends up
        
        // Determine block type and constraints
        const headerMatch = line.match(/^(\*+)\s/);
        const listMatch = line.match(/^(\s*)[-+]\s/);
        
        if (headerMatch) {
            // Moving a header - include its content until next same-or-higher level header
            const level = headerMatch[1].length;
            let endIndex = index + 1;
            while (endIndex < lines.length) {
                const nextHeader = lines[endIndex].match(/^(\*+)\s/);
                if (nextHeader && nextHeader[1].length <= level) break;
                endIndex++;
            }
            
            // Find valid move targets
            if (direction === -1) {
                // Move up - find previous header of same level
                let targetIndex = index - 1;
                while (targetIndex >= 0) {
                    const prevHeader = lines[targetIndex].match(/^(\*+)\s/);
                    if (prevHeader && prevHeader[1].length === level) {
                        // Move block before this header
                        const block = lines.splice(index, endIndex - index);
                        lines.splice(targetIndex, 0, ...block);
                        newIndex = targetIndex;
                        break;
                    } else if (prevHeader && prevHeader[1].length < level) {
                        // Can't escape parent
                        break;
                    }
                    targetIndex--;
                }
            } else {
                // Move down - find next header of same level after our block
                let targetIndex = endIndex;
                while (targetIndex < lines.length) {
                    const nextHeader = lines[targetIndex].match(/^(\*+)\s/);
                    if (nextHeader && nextHeader[1].length === level) {
                        // Find end of that header's block
                        let nextEnd = targetIndex + 1;
                        while (nextEnd < lines.length) {
                            const h = lines[nextEnd].match(/^(\*+)\s/);
                            if (h && h[1].length <= level) break;
                            nextEnd++;
                        }
                        // Move our block after that block
                        const block = lines.splice(index, endIndex - index);
                        const insertAt = nextEnd - block.length;
                        lines.splice(insertAt, 0, ...block);
                        newIndex = insertAt;
                        break;
                    } else if (nextHeader && nextHeader[1].length < level) {
                        // Can't escape parent
                        break;
                    }
                    targetIndex++;
                }
            }
        } else if (listMatch) {
            // Moving a list item with its children (deeper indented items)
            const indent = listMatch[1].length;
            
            // Find end of this list item's block (includes children)
            let endIndex = index + 1;
            while (endIndex < lines.length) {
                const nextLine = lines[endIndex];
                const nextList = nextLine.match(/^(\s*)[-+]\s/);
                // Stop if we hit a line at same or lower indent, or non-list
                if (!nextList || nextList[1].length <= indent) break;
                endIndex++;
            }
            
            if (direction === -1) {
                // Move up - find previous sibling at same indent
                let targetIndex = index - 1;
                while (targetIndex >= 0) {
                    const prevLine = lines[targetIndex];
                    const prevList = prevLine.match(/^(\s*)[-+]\s/);
                    if (!prevList || prevList[1].length < indent) break; // hit parent or non-list
                    if (prevList[1].length === indent) {
                        // Found sibling - move our block before it
                        const block = lines.splice(index, endIndex - index);
                        lines.splice(targetIndex, 0, ...block);
                        newIndex = targetIndex;
                        break;
                    }
                    targetIndex--;
                }
            } else {
                // Move down - find next sibling at same indent after our block
                let targetIndex = endIndex;
                while (targetIndex < lines.length) {
                    const nextLine = lines[targetIndex];
                    const nextList = nextLine.match(/^(\s*)[-+]\s/);
                    if (!nextList || nextList[1].length < indent) break; // hit parent or non-list
                    if (nextList[1].length === indent) {
                        // Found sibling - find end of its block
                        let nextEnd = targetIndex + 1;
                        while (nextEnd < lines.length) {
                            const l = lines[nextEnd];
                            const m = l.match(/^(\s*)[-+]\s/);
                            if (!m || m[1].length <= indent) break;
                            nextEnd++;
                        }
                        // Move our block after that sibling's block
                        const block = lines.splice(index, endIndex - index);
                        const insertAt = nextEnd - block.length;
                        lines.splice(insertAt, 0, ...block);
                        newIndex = insertAt;
                        break;
                    }
                    targetIndex++;
                }
            }
        } else {
            // Image or other movable - simple swap if adjacent is compatible
            if (direction === -1 && index > 0) {
                [lines[index], lines[index - 1]] = [lines[index - 1], lines[index]];
                newIndex = index - 1;
            } else if (direction === 1 && index < lines.length - 1) {
                [lines[index], lines[index + 1]] = [lines[index + 1], lines[index]];
                newIndex = index + 1;
            }
        }
        
        renderContent(lines.join('\n'));
        scheduleSave();
        
        // Focus the moved line at end of text and center it vertically
        setTimeout(() => {
            const movedLine = editor.querySelector(`[data-line-index="${newIndex}"]`);
            if (movedLine) {
                movedLine.focus();
                // Place cursor at end of line
                const range = document.createRange();
                const sel = window.getSelection();
                const textNode = movedLine.firstChild;
                if (textNode && textNode.nodeType === Node.TEXT_NODE) {
                    range.setStart(textNode, textNode.textContent.length);
                    range.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(range);
                }
                // Center the moved line vertically in the editor
                movedLine.scrollIntoView({ block: 'center', behavior: 'smooth' });
            }
        }, 0);
    }
    
    function updateMoveButtons() {
        // Disable buttons that can't move
        const lines = Array.from(editor.querySelectorAll('.line'));
        lines.forEach((line, i) => {
            const upBtn = line.querySelector('.move-up');
            const downBtn = line.querySelector('.move-down');
            if (!upBtn || !downBtn) return;
            
            const blockType = line.dataset.blockType;
            
            if (blockType === 'header') {
                const level = parseInt(line.dataset.level);
                // Check if can move up
                let canMoveUp = false;
                for (let j = i - 1; j >= 0; j--) {
                    const prev = lines[j];
                    if (prev.dataset.blockType === 'header') {
                        const prevLevel = parseInt(prev.dataset.level);
                        if (prevLevel === level) { canMoveUp = true; break; }
                        if (prevLevel < level) break;
                    }
                }
                upBtn.disabled = !canMoveUp;
                
                // Check if can move down (simplified)
                let canMoveDown = false;
                let afterBlock = false;
                for (let j = i + 1; j < lines.length; j++) {
                    const next = lines[j];
                    if (next.dataset.blockType === 'header') {
                        const nextLevel = parseInt(next.dataset.level);
                        if (nextLevel <= level) afterBlock = true;
                        if (afterBlock && nextLevel === level) { canMoveDown = true; break; }
                        if (nextLevel < level) break;
                    }
                }
                downBtn.disabled = !canMoveDown;
            } else if (blockType === 'list') {
                const indent = parseInt(line.dataset.indent || '0');
                const prevLine = lines[i - 1];
                const nextLine = lines[i + 1];
                upBtn.disabled = !prevLine || prevLine.dataset.blockType !== 'list' || parseInt(prevLine.dataset.indent || '0') !== indent;
                downBtn.disabled = !nextLine || nextLine.dataset.blockType !== 'list' || parseInt(nextLine.dataset.indent || '0') !== indent;
            }
        });
    }
    
    function updateGutter() {
        gutter.innerHTML = '';
        const editorRect = editor.getBoundingClientRect();
        
        // Only add fold toggles for headers (move controls are now in toolbar)
        editor.querySelectorAll('.line.header').forEach((line) => {
            const lineRect = line.getBoundingClientRect();
            const toggle = document.createElement('div');
            toggle.className = 'fold-toggle' + (line.classList.contains('folded') ? ' folded' : '');
            toggle.textContent = line.classList.contains('folded') ? '▸' : '▾';
            toggle.style.top = (lineRect.top - editorRect.top) + 'px';
            toggle.dataset.lineIndex = line.dataset.lineIndex;
            gutter.appendChild(toggle);
        });
        
        // Match gutter height to editor scroll height
        gutter.style.height = editor.scrollHeight + 'px';
    }
    
    // Cycle fold state: 0 = top level folded, 1 = top open + second level folded, 2 = all open
    let foldCycleState = -1; // Start with all open (last state)
    let foldLevels = []; // Cached levels for current document
    
    function cycleFoldState() {
        const headers = editor.querySelectorAll('.line.header');
        if (headers.length === 0) return;
        
        // Find all unique header levels in the document
        const levels = new Set();
        headers.forEach(h => levels.add(parseInt(h.dataset.level)));
        foldLevels = Array.from(levels).sort((a, b) => a - b);
        
        // Cycle through: fold level 0, fold level 1, ..., all open
        // Total states = number of levels + 1 (for all open)
        foldCycleState = (foldCycleState + 1) % (foldLevels.length + 1);
        
        // First unfold everything
        headers.forEach(h => {
            h.classList.remove('folded');
        });
        editor.querySelectorAll('.line').forEach(line => {
            line.style.display = '';
        });
        
        // If not in the "all open" state, fold headers at the current level
        if (foldCycleState < foldLevels.length) {
            const foldLevel = foldLevels[foldCycleState];
            headers.forEach(h => {
                if (parseInt(h.dataset.level) === foldLevel) {
                    foldHeader(h);
                }
            });
        }
        // foldCycleState === foldLevels.length: all open (already done above)
        
        updateGutter();
    }
    
    function foldHeader(headerLine) {
        const level = parseInt(headerLine.dataset.level);
        headerLine.classList.add('folded');
        
        let next = headerLine.nextElementSibling;
        while (next) {
            if (next.classList.contains('header')) {
                const nextLevel = parseInt(next.dataset.level);
                if (nextLevel <= level) break;
            }
            next.style.display = 'none';
            next = next.nextElementSibling;
        }
    }
    
    function toggleFold(headerLine) {
        const level = parseInt(headerLine.dataset.level);
        const isFolded = headerLine.classList.contains('folded');
        
        if (isFolded) {
            // Unfold
            headerLine.classList.remove('folded');
            
            // Show lines until next header of same or higher level
            // But respect nested folded headers - don't show their children
            let next = headerLine.nextElementSibling;
            let skipUntilLevel = null; // If set, skip lines until we see a header at this level or higher
            
            while (next) {
                if (next.classList.contains('header')) {
                    const nextLevel = parseInt(next.dataset.level);
                    if (nextLevel <= level) break;
                    
                    // Check if we should stop skipping
                    if (skipUntilLevel !== null && nextLevel <= skipUntilLevel) {
                        skipUntilLevel = null;
                    }
                    
                    // Show this header
                    if (skipUntilLevel === null) {
                        next.style.display = '';
                        // If this header is folded, skip its children
                        if (next.classList.contains('folded')) {
                            skipUntilLevel = nextLevel;
                        }
                    }
                } else {
                    // Non-header line - show only if not skipping
                    if (skipUntilLevel === null) {
                        next.style.display = '';
                    }
                }
                next = next.nextElementSibling;
            }
        } else {
            // Fold
            headerLine.classList.add('folded');
            
            // Hide lines until next header of same or higher level
            let next = headerLine.nextElementSibling;
            while (next) {
                if (next.classList.contains('header')) {
                    const nextLevel = parseInt(next.dataset.level);
                    if (nextLevel <= level) break;
                }
                next.style.display = 'none';
                next = next.nextElementSibling;
            }
        }
        
        updateGutter();
    }
    
    async function save() {
        if (!isDirty) return;
        
        setStatus('saving');
        isSaving = true;
        
        savePromise = (async () => {
            try {
                const resp = await fetch(`/note/${noteId}/save`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        title: titleInput.value,
                        tags: tagsInput.value,
                        date: currentDateStr,
                        body: getPlainText()
                    })
                });
                
                if (resp.ok) {
                    isDirty = false;
                    setStatus('saved');
                } else {
                    setStatus('');
                }
            } catch (e) {
                setStatus('');
            } finally {
                isSaving = false;
                savePromise = null;
            }
        })();
        
        return savePromise;
    }
    
    function scheduleSave() {
        isDirty = true;
        setStatus('dirty');
        
        if (saveTimeout) {
            clearTimeout(saveTimeout);
        }
        saveTimeout = setTimeout(save, 2500);
    }
    
    titleInput.addEventListener('input', scheduleSave);
    tagsInput.addEventListener('input', () => {
        scheduleSave();
        showTagSuggestions();
    });
    
    tagsInput.addEventListener('focus', showTagSuggestions);
    tagsInput.addEventListener('blur', () => {
        // Delay to allow click on dropdown
        setTimeout(() => tagsDropdown.classList.remove('open'), 150);
    });
    
    tagsInput.addEventListener('keydown', (e) => {
        if (!tagsDropdown.classList.contains('open')) return;
        
        const items = tagsDropdown.querySelectorAll('.tags-dropdown-item');
        const selected = tagsDropdown.querySelector('.tags-dropdown-item.selected');
        let idx = Array.from(items).indexOf(selected);
        
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            idx = Math.min(idx + 1, items.length - 1);
            items.forEach((it, i) => it.classList.toggle('selected', i === idx));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            idx = Math.max(idx - 1, 0);
            items.forEach((it, i) => it.classList.toggle('selected', i === idx));
        } else if (e.key === 'Enter' && selected) {
            e.preventDefault();
            selectTag(selected.textContent);
        } else if (e.key === 'Escape') {
            tagsDropdown.classList.remove('open');
        }
    });
    
    function showTagSuggestions() {
        const value = tagsInput.value;
        const parts = value.split(',');
        const currentPart = parts[parts.length - 1].trim().toLowerCase();
        
        // Get tags already entered
        const enteredTags = parts.slice(0, -1).map(t => t.trim().toLowerCase());
        
        // Filter suggestions
        const suggestions = allTags.filter(tag => {
            const lower = tag.toLowerCase();
            return !enteredTags.includes(lower) && 
                   (currentPart === '' || lower.includes(currentPart));
        }).slice(0, 10);
        
        if (suggestions.length === 0) {
            tagsDropdown.classList.remove('open');
            return;
        }
        
        tagsDropdown.innerHTML = suggestions.map((tag, i) => 
            `<div class="tags-dropdown-item${i === 0 ? ' selected' : ''}">${tag}</div>`
        ).join('');
        
        tagsDropdown.querySelectorAll('.tags-dropdown-item').forEach(item => {
            item.addEventListener('mousedown', (e) => {
                e.preventDefault();
                selectTag(item.textContent);
            });
        });
        
        tagsDropdown.classList.add('open');
    }
    
    function selectTag(tag) {
        const value = tagsInput.value;
        const parts = value.split(',').map(t => t.trim()).filter(t => t);
        parts.pop(); // Remove current partial
        parts.push(tag);
        tagsInput.value = parts.join(', ') + ', ';
        tagsDropdown.classList.remove('open');
        tagsInput.focus();
        scheduleSave();
    }
    editor.addEventListener('input', () => {
        scheduleSave();
        scheduleTypingUndo(); // Save undo state after typing pause
        updateTableControls(); // Update table controls visibility
        
        // Check if current line should become a header (or stop being one)
        const currentLine = getCurrentLine();
        if (currentLine) {
            const text = currentLine.textContent;
            const headerMatch = text.match(/^(\*+)\s/);
            const wasFolded = currentLine.classList.contains('folded');
            const oldLevel = currentLine.dataset.level;
            
            if (headerMatch) {
                // Line starts with stars + space - make it a header
                const level = Math.min(headerMatch[1].length, 3);
                if (!currentLine.classList.contains('header') || 
                    currentLine.dataset.level !== String(headerMatch[1].length)) {
                    // Level changed - if folded, need to re-fold with new level
                    if (wasFolded && oldLevel !== String(headerMatch[1].length)) {
                        // Unfold first (show children up to old level)
                        currentLine.classList.remove('folded');
                        let next = currentLine.nextElementSibling;
                        while (next) {
                            if (next.classList.contains('header')) {
                                const nextLevel = parseInt(next.dataset.level);
                                if (nextLevel <= parseInt(oldLevel)) break;
                            }
                            next.style.display = '';
                            next = next.nextElementSibling;
                        }
                    }
                    
                    // Remove old header classes
                    currentLine.classList.remove('header', 'h1', 'h2', 'h3');
                    // Add new header classes
                    currentLine.classList.add('header', 'h' + level);
                    currentLine.dataset.level = headerMatch[1].length;
                    
                    // Re-fold with new level if it was folded
                    if (wasFolded && oldLevel !== String(headerMatch[1].length)) {
                        foldHeader(currentLine);
                    }
                }
            } else if (currentLine.classList.contains('header')) {
                // Line no longer starts with stars - unfold first if folded
                if (wasFolded) {
                    currentLine.classList.remove('folded');
                    let next = currentLine.nextElementSibling;
                    while (next) {
                        if (next.classList.contains('header')) {
                            const nextLevel = parseInt(next.dataset.level);
                            if (nextLevel <= parseInt(oldLevel)) break;
                        }
                        next.style.display = '';
                        next = next.nextElementSibling;
                    }
                }
                // Remove header status
                currentLine.classList.remove('header', 'h1', 'h2', 'h3', 'folded');
                delete currentLine.dataset.level;
            }
        }
        
        // Update gutter for any new/removed headers
        updateGutter();
    });
    
    // Selection helpers
    function saveSelection() {
        const sel = window.getSelection();
        if (sel.rangeCount === 0) return null;
        const range = sel.getRangeAt(0);
        
        // Calculate character offset from start
        let offset = 0;
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null, false);
        let node;
        while (node = walker.nextNode()) {
            if (node === range.startContainer) {
                offset += range.startOffset;
                break;
            }
            offset += node.textContent.length;
            // Add newline between lines
            if (node.parentElement.classList.contains('line') && 
                node.parentElement.nextElementSibling) {
                offset += 1;
            }
        }
        return offset;
    }
    
    function restoreSelection(offset) {
        if (offset === null) return;
        
        let current = 0;
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null, false);
        let node;
        while (node = walker.nextNode()) {
            const len = node.textContent.length;
            if (current + len >= offset) {
                const range = document.createRange();
                range.setStart(node, offset - current);
                range.collapse(true);
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(range);
                return;
            }
            current += len;
            if (node.parentElement.classList.contains('line') && 
                node.parentElement.nextElementSibling) {
                current += 1;
            }
        }
    }
    
    // Get current line element
    function getCurrentLine() {
        const sel = window.getSelection();
        if (sel.rangeCount === 0) return null;
        let node = sel.getRangeAt(0).startContainer;
        while (node && !node.classList?.contains('line')) {
            node = node.parentElement;
        }
        return node;
    }
    
    // Toolbar actions - use mousedown/touchstart to prevent focus loss on mobile
    const toolbar = document.querySelector('.toolbar-main');
    const bottomToolbar = document.getElementById('bottom-toolbar');
    
    // Overflow menu
    const overflowMenu = document.getElementById('toolbar-overflow');
    function toggleOverflow(e) {
        e.stopPropagation();
        overflowMenu.classList.toggle('open');
    }
    function closeOverflow() {
        overflowMenu.classList.remove('open');
    }
    document.addEventListener('click', closeOverflow);
    
    // Handle overflow menu button clicks
    overflowMenu.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (btn) {
            e.stopPropagation();
            handleToolbarAction(btn);
        }
    });
    overflowMenu.addEventListener('mousedown', (e) => {
        e.preventDefault(); // Prevent focus loss
    });
    
    // Prevent buttons from stealing focus (keeps keyboard open on mobile)
    toolbar.addEventListener('mousedown', (e) => {
        if (e.target.closest('button')) {
            e.preventDefault();
        }
    });
    
    // Track touch for manual click handling with long press support
    let touchedBtn = null;
    let longPressTimer = null;
    let isLongPress = false;
    const LONG_PRESS_DURATION = 500; // ms
    
    function startLongPressTimer(btn) {
        isLongPress = false;
        longPressTimer = setTimeout(() => {
            isLongPress = true;
            // Visual feedback
            btn.classList.add('long-pressed');
            // Vibrate if supported
            if (navigator.vibrate) navigator.vibrate(50);
        }, LONG_PRESS_DURATION);
    }
    
    function clearLongPressTimer() {
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }
    }
    
    toolbar.addEventListener('touchstart', (e) => {
        const btn = e.target.closest('button');
        if (btn) {
            e.preventDefault();
            touchedBtn = btn;
            // Start long press timer for heading/list buttons
            const action = btn.dataset.action;
            if (action === 'heading' || action === 'list') {
                startLongPressTimer(btn);
            }
        }
    }, { passive: false });
    
    toolbar.addEventListener('touchend', (e) => {
        if (touchedBtn) {
            e.preventDefault();
            clearLongPressTimer();
            touchedBtn.classList.remove('long-pressed');
            // Trigger the action (with long press flag)
            handleToolbarAction(touchedBtn, isLongPress);
            touchedBtn = null;
            isLongPress = false;
        }
    }, { passive: false });
    
    toolbar.addEventListener('touchcancel', (e) => {
        clearLongPressTimer();
        if (touchedBtn) {
            touchedBtn.classList.remove('long-pressed');
            touchedBtn = null;
        }
        isLongPress = false;
    }, { passive: false });
    
    toolbar.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        handleToolbarAction(btn, false);
    });
    
    function handleToolbarAction(btn, longPress = false) {
        
        const action = btn.dataset.action;
        
        // Handle overflow menu toggle
        if (action === 'more') {
            toggleOverflow(event);
            return;
        }
        
        // Handle table overflow menu toggle
        if (action === 'table-more') {
            const tableOverflow = document.getElementById('toolbar-table-overflow');
            tableOverflow.classList.toggle('visible');
            return;
        }
        
        // Don't close overflow menu - let user tap multiple times or use multiple tools
        
        const line = getCurrentLine();
        if (!line && !['undo', 'redo', 'cycle-fold', 'properties', 'table', 'toggle-images', 'versions'].includes(action)) return;
        
        const text = getPlainText();
        const lines = text.split('\n');
        const lineIndex = Array.from(editor.children).indexOf(line);
        const lineText = lines[lineIndex] || '';
        
        // Save cursor position before modification
        const cursorOffset = saveSelection();
        let cursorAdjustment = 0;
        
        switch (action) {
            case 'undo':
                performUndo();
                return;
            case 'redo':
                performRedo();
                return;
            case 'exit-table': {
                // Move cursor to line after table
                const currentLine = getCurrentLine();
                if (!currentLine) return;
                const lineIndex = parseInt(currentLine.dataset.lineIndex);
                const text = getPlainText();
                const textLines = text.split('\n');
                const bounds = findTableBounds(textLines, lineIndex);
                if (bounds) {
                    const lineAfter = editor.querySelector(`[data-line-index="${bounds.end + 1}"]`);
                    if (lineAfter) {
                        lineAfter.focus();
                        const range = document.createRange();
                        const sel = window.getSelection();
                        range.selectNodeContents(lineAfter);
                        range.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(range);
                    }
                }
                updateTableControls();
                return;
            }
                return;
            case 'indent': {
                const headerMatch = lineText.match(/^(\*+)(\s.*)/);
                if (headerMatch) {
                    lines[lineIndex] = '*' + lineText;
                    cursorAdjustment = 1;
                } else {
                    lines[lineIndex] = '  ' + lineText;
                    cursorAdjustment = 2;
                }
                break;
            }
            case 'dedent': {
                const headerMatch = lineText.match(/^(\*\*+)(\s.*)/);
                if (headerMatch) {
                    lines[lineIndex] = lineText.substring(1);
                    cursorAdjustment = -1;
                } else if (lineText.startsWith('  ')) {
                    lines[lineIndex] = lineText.substring(2);
                    cursorAdjustment = -2;
                } else if (lineText.startsWith(' ')) {
                    lines[lineIndex] = lineText.substring(1);
                    cursorAdjustment = -1;
                }
                break;
            }
            case 'heading': {
                const headerMatch = lineText.match(/^(\*+)\s+/);
                if (longPress && headerMatch) {
                    // Long press on existing heading: toggle TODO state
                    const stars = headerMatch[1];
                    const rest = lineText.substring(headerMatch[0].length);
                    
                    if (rest.startsWith('TODO ')) {
                        // TODO -> DONE
                        lines[lineIndex] = stars + ' DONE ' + rest.substring(5);
                        cursorAdjustment = 0;
                    } else if (rest.startsWith('DONE ')) {
                        // DONE -> remove keyword
                        lines[lineIndex] = stars + ' ' + rest.substring(5);
                        cursorAdjustment = -5;
                    } else {
                        // No keyword -> add TODO
                        lines[lineIndex] = stars + ' TODO ' + rest;
                        cursorAdjustment = 5;
                    }
                } else if (!headerMatch) {
                    // Normal tap on non-heading: convert to heading
                    let level = 1;
                    for (let i = lineIndex - 1; i >= 0; i--) {
                        const m = lines[i].match(/^(\*+)\s/);
                        if (m) {
                            level = m[1].length;
                            break;
                        }
                    }
                    lines[lineIndex] = '*'.repeat(level) + ' ' + lineText;
                    cursorAdjustment = level + 1;
                }
                break;
            }
            case 'list': {
                const checkboxMatch = lineText.match(/^(\s*)([-+])\s+\[([ Xx])\]\s*(.*)/);
                const listMatch = lineText.match(/^(\s*)([-+])\s+(.*)/);
                const headerMatch = lineText.match(/^(\*+)\s+(.*)/);
                
                if (longPress && checkboxMatch) {
                    // Long press on checkbox: toggle checked state
                    const indent = checkboxMatch[1];
                    const bullet = checkboxMatch[2];
                    const state = checkboxMatch[3];
                    const content = checkboxMatch[4];
                    
                    if (state === ' ') {
                        lines[lineIndex] = indent + bullet + ' [X] ' + content;
                    } else {
                        lines[lineIndex] = indent + bullet + ' [ ] ' + content;
                    }
                    cursorAdjustment = 0;
                } else if (longPress && listMatch && !checkboxMatch) {
                    // Long press on plain list item: convert to checkbox
                    const indent = listMatch[1];
                    const bullet = listMatch[2];
                    const content = listMatch[3];
                    lines[lineIndex] = indent + bullet + ' [ ] ' + content;
                    cursorAdjustment = 4; // added ' [ ]'
                } else if (headerMatch) {
                    // Normal tap on heading: convert to list
                    lines[lineIndex] = '- ' + headerMatch[2];
                    cursorAdjustment = 2 - (headerMatch[1].length + 1);
                } else if (!listMatch) {
                    // Normal tap on plain text: convert to list
                    lines[lineIndex] = '- ' + lineText;
                    cursorAdjustment = 2;
                }
                break;
            }
            case 'todo-cycle': {
                // Cycle TODO state on current line
                // For headings: (none) -> TODO -> DOING -> DONE -> (none)
                // For list items: - item -> - [ ] item -> - [X] item -> - item
                const headerMatch = lineText.match(/^(\*+)\s+(TODO\s+|DOING\s+|DONE\s+)?(.*)/)
                const checkboxMatch = lineText.match(/^(\s*)([-+])\s+\[([ Xx])\]\s*(.*)/);
                const listMatch = lineText.match(/^(\s*)([-+])\s+(.*)/);
                
                if (headerMatch) {
                    const stars = headerMatch[1];
                    const keyword = headerMatch[2] ? headerMatch[2].trim() : '';
                    const content = headerMatch[3];
                    
                    if (keyword === '') {
                        // No keyword -> TODO
                        lines[lineIndex] = stars + ' TODO ' + content;
                        cursorAdjustment = 5;
                    } else if (keyword === 'TODO') {
                        // TODO -> DOING
                        lines[lineIndex] = stars + ' DOING ' + content;
                        cursorAdjustment = 1;
                    } else if (keyword === 'DOING') {
                        // DOING -> DONE
                        lines[lineIndex] = stars + ' DONE ' + content;
                        cursorAdjustment = -1;
                    } else if (keyword === 'DONE') {
                        // DONE -> no keyword
                        lines[lineIndex] = stars + ' ' + content;
                        cursorAdjustment = -5;
                    }
                } else if (checkboxMatch) {
                    // Checkbox item: cycle [ ] -> [X] -> plain list
                    const indent = checkboxMatch[1];
                    const bullet = checkboxMatch[2];
                    const state = checkboxMatch[3];
                    const content = checkboxMatch[4];
                    
                    if (state === ' ') {
                        // [ ] -> [X]
                        lines[lineIndex] = indent + bullet + ' [X] ' + content;
                        cursorAdjustment = 0;
                    } else {
                        // [X] or [x] -> plain list
                        lines[lineIndex] = indent + bullet + ' ' + content;
                        cursorAdjustment = -4;
                    }
                } else if (listMatch) {
                    // Plain list item -> checkbox
                    const indent = listMatch[1];
                    const bullet = listMatch[2];
                    const content = listMatch[3];
                    lines[lineIndex] = indent + bullet + ' [ ] ' + content;
                    cursorAdjustment = 4;
                }
                // Render and restore cursor to same line
                saveUndoState();
                renderContent(lines.join('\n'));
                scheduleSave();
                // Focus the same line index
                const newLine = editor.querySelector(`.line[data-line-index="${lineIndex}"]`);
                if (newLine) {
                    const r = document.createRange();
                    r.selectNodeContents(newLine);
                    r.collapse(false);
                    const s = window.getSelection();
                    s.removeAllRanges();
                    s.addRange(r);
                }
                return;
            }
            case 'link': {
                const sel = window.getSelection();
                const selected = sel.toString();
                openLinkModal('', selected, null);
                return;
            }
            case 'image': {
                // Create hidden file input and trigger it
                const input = document.createElement('input');
                input.type = 'file';
                input.accept = 'image/*';
                input.multiple = true; // Allow multiple file selection
                input.onchange = async (e) => {
                    const files = Array.from(e.target.files);
                    if (files.length === 0) return;
                    
                    saveUndoState();
                    
                    // Generate unique placeholder IDs and insert placeholders
                    const placeholders = files.map((file, i) => {
                        const id = `upload-${Date.now()}-${i}`;
                        return { file, id, placeholder: `[Uploading ${file.name}...]` };
                    });
                    
                    // Insert all placeholders at cursor position
                    const placeholderText = placeholders.map(p => p.placeholder).join('\n');
                    document.execCommand('insertText', false, placeholderText);
                    
                    setStatus('saving');
                    
                    // Upload all files in parallel
                    const uploadPromises = placeholders.map(async ({ file, id, placeholder }) => {
                        const formData = new FormData();
                        formData.append('image', file);
                        
                        try {
                            const resp = await fetch('/api/upload-image', {
                                method: 'POST',
                                body: formData
                            });
                            
                            if (resp.ok) {
                                const data = await resp.json();
                                return { placeholder, link: `[[file:${data.path}]]`, success: true };
                            } else {
                                return { placeholder, link: `[Upload failed: ${file.name}]`, success: false };
                            }
                        } catch (err) {
                            return { placeholder, link: `[Upload failed: ${file.name}]`, success: false };
                        }
                    });
                    
                    const results = await Promise.all(uploadPromises);
                    
                    // Replace placeholders with actual links in the editor content
                    let text = getPlainText();
                    for (const { placeholder, link } of results) {
                        text = text.replace(placeholder, link);
                    }
                    
                    renderContent(text);
                    
                    const allSucceeded = results.every(r => r.success);
                    setStatus(allSucceeded ? 'saved' : '');
                    scheduleSave();
                };
                input.click();
                return;
            }
            case 'move-up': {
                const currentLine = getCurrentLine();
                if (currentLine) {
                    const lineIndex = parseInt(currentLine.dataset.lineIndex);
                    moveBlock(lineIndex, -1);
                }
                return;
            }
            case 'move-down': {
                const currentLine = getCurrentLine();
                if (currentLine) {
                    const lineIndex = parseInt(currentLine.dataset.lineIndex);
                    moveBlock(lineIndex, 1);
                }
                return;
            }
            case 'properties': {
                openPropertiesModal();
                return;
            }
            case 'cycle-fold': {
                cycleFoldState();
                return;
            }
            case 'table': {
                // Insert a starter 2x2 table at cursor
                saveUndoState();
                const scrollY = window.scrollY;
                const tableTemplate = '| Col1 | Col2 |\n|------+------|\n|      |      |';
                const sel = window.getSelection();
                const currentLine = getCurrentLine();
                let insertIdx;
                if (currentLine) {
                    insertIdx = parseInt(currentLine.dataset.lineIndex) + 1;
                    // Insert table after current line
                    lines.splice(insertIdx, 0, ...tableTemplate.split('\n'));
                } else {
                    insertIdx = lines.length;
                    // No current line, append to end
                    lines.push(...tableTemplate.split('\n'));
                }
                renderContent(lines.join('\n'));
                scheduleSave();
                
                // Focus first data row (after header and separator)
                setTimeout(() => {
                    const dataRow = editor.querySelector(`[data-line-index="${insertIdx + 2}"]`);
                    if (dataRow) {
                        dataRow.focus();
                        const range = document.createRange();
                        const s = window.getSelection();
                        if (dataRow.firstChild) {
                            range.setStart(dataRow.firstChild, 2);
                            range.collapse(true);
                            s.removeAllRanges();
                            s.addRange(range);
                        }
                        // Scroll the new table into view, maintaining relative position
                        dataRow.scrollIntoView({ block: 'center', behavior: 'instant' });
                    }
                }, 0);
                return;
            }
            case 'toggle-images': {
                editor.classList.toggle('show-images');
                updateGutter();
                return;
            }
            case 'versions': {
                openVersionsModal();
                return;
            }
        }
        
        renderContent(lines.join('\n'));
        scheduleSave();
        editor.focus();
        
        // Restore cursor position with adjustment for added/removed characters
        if (cursorOffset !== null) {
            restoreSelection(cursorOffset + cursorAdjustment);
        }
    }
    
    // Handle Backspace key - merge with previous line when at start
    editor.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace') {
            const sel = window.getSelection();
            if (sel.rangeCount === 0) return;
            
            const range = sel.getRangeAt(0);
            const currentLine = getCurrentLine();
            if (!currentLine) return;
            
            // Check if cursor is at start of line
            let cursorAtStart = false;
            if (range.startContainer === currentLine && range.startOffset === 0) {
                cursorAtStart = true;
            } else if (range.startContainer.nodeType === Node.TEXT_NODE) {
                // Check if we're at position 0 of the first text node
                let firstTextNode = currentLine.firstChild;
                while (firstTextNode && firstTextNode.nodeType !== Node.TEXT_NODE) {
                    firstTextNode = firstTextNode.nextSibling;
                }
                if (firstTextNode === range.startContainer && range.startOffset === 0) {
                    cursorAtStart = true;
                }
            }
            
            if (cursorAtStart && !range.toString()) { // Not a selection
                const prevLine = currentLine.previousElementSibling;
                if (prevLine && prevLine.classList.contains('line')) {
                    e.preventDefault();
                    
                    const prevText = prevLine.textContent;
                    const curText = currentLine.textContent;
                    
                    // If previous line is empty, just remove it
                    if (!prevText || prevText === '') {
                        prevLine.remove();
                        // Update line indices
                        editor.querySelectorAll('.line').forEach((line, i) => {
                            line.dataset.lineIndex = i;
                        });
                        updateGutter();
                        scheduleSave();
                        return;
                    }
                    
                    // Otherwise merge current into previous
                    const cursorPos = prevText.length;
                    prevLine.textContent = prevText + curText;
                    
                    // Update header class if needed
                    if (prevLine.textContent.match(/^(\*+)\s/)) {
                        prevLine.classList.add('header');
                        prevLine.dataset.level = prevLine.textContent.match(/^(\*+)/)[1].length;
                    } else {
                        prevLine.classList.remove('header');
                        delete prevLine.dataset.level;
                    }
                    
                    // Remove current line
                    currentLine.remove();
                    
                    // Update line indices
                    editor.querySelectorAll('.line').forEach((line, i) => {
                        line.dataset.lineIndex = i;
                    });
                    
                    // Place cursor at merge point
                    prevLine.focus();
                    const newRange = document.createRange();
                    if (prevLine.firstChild && prevLine.firstChild.nodeType === Node.TEXT_NODE) {
                        newRange.setStart(prevLine.firstChild, Math.min(cursorPos, prevLine.firstChild.textContent.length));
                    } else {
                        newRange.setStart(prevLine, 0);
                    }
                    newRange.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(newRange);
                    
                    updateGutter();
                    scheduleSave();
                }
            }
        }
    });
    
    // Handle Delete key - merge with next line when at end
    editor.addEventListener('keydown', (e) => {
        if (e.key === 'Delete') {
            const sel = window.getSelection();
            if (sel.rangeCount === 0) return;
            
            const range = sel.getRangeAt(0);
            const currentLine = getCurrentLine();
            if (!currentLine) return;
            
            const lineText = currentLine.textContent;
            
            // Check if cursor is at end of line (or line is empty)
            let cursorAtEnd = false;
            if (range.startContainer === currentLine && currentLine.childNodes.length === 0) {
                // Empty line with no text nodes
                cursorAtEnd = true;
            } else if (range.startContainer.nodeType === Node.TEXT_NODE) {
                // Find if we're at the end of the last text node
                let node = currentLine.lastChild;
                while (node && node.nodeType !== Node.TEXT_NODE) {
                    node = node.previousSibling;
                }
                if (node === range.startContainer && range.startOffset === node.textContent.length) {
                    cursorAtEnd = true;
                }
            } else if (range.startContainer === currentLine) {
                // Cursor is between child nodes - check if at end
                if (range.startOffset >= currentLine.childNodes.length) {
                    cursorAtEnd = true;
                }
            }
            
            if (cursorAtEnd) {
                const nextLine = currentLine.nextElementSibling;
                if (nextLine && nextLine.classList.contains('line')) {
                    e.preventDefault();
                    
                    // Merge next line's content into current line
                    const cursorPos = lineText.length;
                    const nextText = nextLine.textContent;
                    
                    // Append next line's text
                    if (currentLine.childNodes.length === 0 || 
                        (currentLine.childNodes.length === 1 && currentLine.firstChild.nodeName === 'BR')) {
                        currentLine.textContent = nextText;
                    } else {
                        currentLine.textContent = lineText + nextText;
                    }
                    
                    // Remove the next line
                    nextLine.remove();
                    
                    // Update line indices
                    editor.querySelectorAll('.line').forEach((line, i) => {
                        line.dataset.lineIndex = i;
                    });
                    
                    // Place cursor at merge point
                    const newRange = document.createRange();
                    if (currentLine.firstChild && currentLine.firstChild.nodeType === Node.TEXT_NODE) {
                        newRange.setStart(currentLine.firstChild, Math.min(cursorPos, currentLine.firstChild.textContent.length));
                    } else {
                        newRange.setStart(currentLine, 0);
                    }
                    newRange.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(newRange);
                    
                    updateGutter();
                    scheduleSave();
                }
            }
        }
    });
    
    // Shortcut handling for ,h, ,l, ,t, ,d, and ,s
    editor.addEventListener('keydown', (e) => {
        if (e.key === 'h' || e.key === 'l' || e.key === 't' || e.key === 'd' || e.key === 's') {
            const sel = window.getSelection();
            if (sel.rangeCount === 0) return;
            
            const range = sel.getRangeAt(0);
            const currentLine = getCurrentLine();
            if (!currentLine) return;
            
            // Check if previous character is a comma
            const textNode = range.startContainer;
            if (textNode.nodeType !== Node.TEXT_NODE) return;
            
            const offset = range.startOffset;
            const text = textNode.textContent;
            
            if (offset >= 1 && text[offset - 1] === ',') {
                e.preventDefault();
                
                // Delete the comma
                const before = text.substring(0, offset - 1);
                const after = text.substring(offset);
                textNode.textContent = before + after;
                
                // Get all lines
                const allLines = Array.from(editor.querySelectorAll('.line'));
                const lineIndex = allLines.indexOf(currentLine);
                
                if (e.key === 'h') {
                    // Find nearest header level from previous lines
                    let level = 1;
                    for (let i = lineIndex; i >= 0; i--) {
                        const line = allLines[i];
                        if (line.classList.contains('header') && line.dataset.level) {
                            level = parseInt(line.dataset.level);
                            break;
                        }
                    }
                    
                    // Create new header line
                    const newLine = document.createElement('div');
                    newLine.className = 'line header h' + Math.min(level, 3);
                    newLine.dataset.level = level;
                    newLine.dataset.blockType = 'header';
                    const prefix = '*'.repeat(level) + ' ';
                    newLine.textContent = prefix;
                    
                    // Insert after current line
                    currentLine.after(newLine);
                    
                    // Update line indices
                    editor.querySelectorAll('.line').forEach((line, i) => {
                        line.dataset.lineIndex = i;
                    });
                    
                    // Put cursor at end of new line
                    const newRange = document.createRange();
                    newRange.setStart(newLine.firstChild, prefix.length);
                    newRange.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(newRange);
                    
                    updateGutter();
                    scheduleSave();
                } else if (e.key === 'l') {
                    // Check if current line (which will be above new line) is a list item
                    let indent = '';
                    const currentText = currentLine.textContent;
                    const listMatch = currentText.match(/^(\s*)[-+]\s/);
                    if (listMatch) {
                        indent = listMatch[1];
                    }
                    
                    // Create new list line
                    const newLine = document.createElement('div');
                    newLine.className = 'line';
                    newLine.dataset.blockType = 'list';
                    newLine.dataset.indent = indent.length;
                    const prefix = indent + '- ';
                    newLine.textContent = prefix;
                    
                    // Insert after current line
                    currentLine.after(newLine);
                    
                    // Update line indices
                    editor.querySelectorAll('.line').forEach((line, i) => {
                        line.dataset.lineIndex = i;
                    });
                    
                    // Put cursor at end of new line
                    const newRange = document.createRange();
                    newRange.setStart(newLine.firstChild, prefix.length);
                    newRange.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(newRange);
                    
                    updateGutter();
                    scheduleSave();
                } else if (e.key === 't') {
                    // Insert a table after current line
                    saveUndoState();
                    
                    // Check if current line has text - use words as column headers
                    const lineText = (before + after).trim();
                    let headers = ['Col1', 'Col2'];
                    if (lineText) {
                        headers = lineText.split(/\s+/).filter(w => w);
                        if (headers.length < 2) headers.push('Col2');
                        // Clear the current line
                        textNode.textContent = '';
                    }
                    
                    // Build table with dynamic headers
                    const colWidths = headers.map(h => Math.max(h.length, 3));
                    const headerRow = '| ' + headers.map((h, i) => h.padEnd(colWidths[i])).join(' | ') + ' |';
                    const sepRow = '|' + colWidths.map(w => '-'.repeat(w + 2)).join('+') + '|';
                    const dataRow = '| ' + colWidths.map(w => ' '.repeat(w)).join(' | ') + ' |';
                    const tableLines = [headerRow, sepRow, dataRow];
                    
                    // Insert table lines after current line
                    let insertAfter = currentLine;
                    tableLines.forEach((tableLine, idx) => {
                        const newLine = document.createElement('div');
                        newLine.className = 'line table-row';
                        if (idx === 1) {
                            newLine.classList.add('table-separator');
                        } else if (idx === 0) {
                            newLine.classList.add('table-header');
                        }
                        newLine.textContent = tableLine;
                        insertAfter.after(newLine);
                        insertAfter = newLine;
                    });
                    
                    // Update line indices
                    editor.querySelectorAll('.line').forEach((line, i) => {
                        line.dataset.lineIndex = i;
                    });
                    
                    // Focus the data row (third table line)
                    const dataRowEl = currentLine.nextElementSibling?.nextElementSibling?.nextElementSibling;
                    if (dataRowEl) {
                        dataRowEl.focus();
                        const newRange = document.createRange();
                        newRange.setStart(dataRowEl.firstChild, 2); // After "| "
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                    }
                    
                    updateGutter();
                    updateTableControls();
                    scheduleSave();
                } else if (e.key === 'd') {
                    // Open link modal for denote links
                    // Get selected text if any
                    const selectedText = (before + after).trim() ? '' : '';
                    openLinkModal('', '', null);
                } else if (e.key === 's') {
                    // Insert source block
                    saveUndoState();
                    
                    // Clear the current line if it only had the comma
                    if ((before + after).trim() === '') {
                        textNode.textContent = '';
                    }
                    
                    // Create three lines: #+begin_src, empty, #+end_src
                    const srcLines = ['#+begin_src ', '', '#+end_src'];
                    
                    let insertAfter = currentLine;
                    let middleLine = null;
                    srcLines.forEach((srcLine, idx) => {
                        const newLine = document.createElement('div');
                        newLine.className = 'line';
                        newLine.textContent = srcLine;
                        insertAfter.after(newLine);
                        insertAfter = newLine;
                        if (idx === 1) middleLine = newLine;
                    });
                    
                    // Remove current line if it was empty
                    if (currentLine.textContent.trim() === '') {
                        currentLine.remove();
                    }
                    
                    // Update line indices
                    editor.querySelectorAll('.line').forEach((line, i) => {
                        line.dataset.lineIndex = i;
                    });
                    
                    // Position cursor on the empty middle line
                    if (middleLine) {
                        // Ensure there's a text node to position cursor in
                        if (!middleLine.firstChild) {
                            middleLine.appendChild(document.createTextNode(''));
                        }
                        const newRange = document.createRange();
                        newRange.setStart(middleLine.firstChild || middleLine, 0);
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                        middleLine.focus();
                    }
                    
                    updateGutter();
                    scheduleSave();
                }
            }
        }
    });
    
    // Handle Ctrl+Z / Ctrl+Y for undo/redo
    editor.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
            e.preventDefault();
            if (e.shiftKey) {
                performRedo();
            } else {
                performUndo();
            }
            return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'y') {
            e.preventDefault();
            performRedo();
            return;
        }
    });
    
    // Handle Tab/Shift+Tab for indent/dedent (or table navigation)
    editor.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
            const currentLine = getCurrentLine();
            
            // Check if we're in a table
            if (currentLine && currentLine.classList.contains('table-row') && !isTableSeparator(currentLine.textContent)) {
                e.preventDefault();
                
                // Get cursor position within the line
                const sel = window.getSelection();
                if (sel.rangeCount === 0) return;
                const range = sel.getRangeAt(0);
                const lineText = currentLine.textContent;
                
                // Find cursor offset in line
                let cursorOffset = 0;
                if (range.startContainer.nodeType === Node.TEXT_NODE) {
                    cursorOffset = range.startOffset;
                }
                
                // Find all pipe positions
                const pipes = [];
                for (let i = 0; i < lineText.length; i++) {
                    if (lineText[i] === '|') pipes.push(i);
                }
                
                if (e.shiftKey) {
                    // Move to previous cell
                    let targetPipe = -1;
                    for (let i = pipes.length - 1; i >= 0; i--) {
                        if (pipes[i] < cursorOffset - 1) {
                            targetPipe = pipes[i];
                            break;
                        }
                    }
                    
                    if (targetPipe === -1) {
                        // Move to previous row's last cell
                        const prevLine = currentLine.previousElementSibling;
                        if (prevLine && prevLine.classList.contains('table-row') && !prevLine.classList.contains('table-separator')) {
                            prevLine.focus();
                            const prevText = prevLine.textContent;
                            const prevPipes = [];
                            for (let i = 0; i < prevText.length; i++) {
                                if (prevText[i] === '|') prevPipes.push(i);
                            }
                            if (prevPipes.length >= 2) {
                                const newRange = document.createRange();
                                newRange.setStart(prevLine.firstChild, prevPipes[prevPipes.length - 2] + 2);
                                newRange.collapse(true);
                                sel.removeAllRanges();
                                sel.addRange(newRange);
                            }
                        }
                    } else {
                        // Move to previous cell in same row
                        const newRange = document.createRange();
                        newRange.setStart(currentLine.firstChild, targetPipe + 2);
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                    }
                } else {
                    // Move to next cell
                    let targetPipe = -1;
                    for (let i = 0; i < pipes.length; i++) {
                        if (pipes[i] > cursorOffset) {
                            targetPipe = pipes[i];
                            break;
                        }
                    }
                    
                    if (targetPipe === -1 || targetPipe === pipes[pipes.length - 1]) {
                        // Move to next row's first cell
                        let nextLine = currentLine.nextElementSibling;
                        // Skip separator
                        while (nextLine && nextLine.classList.contains('table-separator')) {
                            nextLine = nextLine.nextElementSibling;
                        }
                        if (nextLine && nextLine.classList.contains('table-row')) {
                            nextLine.focus();
                            const newRange = document.createRange();
                            newRange.setStart(nextLine.firstChild, 2); // After "| "
                            newRange.collapse(true);
                            sel.removeAllRanges();
                            sel.addRange(newRange);
                        }
                    } else {
                        // Move to next cell in same row
                        const newRange = document.createRange();
                        newRange.setStart(currentLine.firstChild, targetPipe + 2);
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                    }
                }
                return;
            }
            
            e.preventDefault();
            const action = e.shiftKey ? 'dedent' : 'indent';
            
            const line = getCurrentLine();
            if (!line) return;
            
            const text = getPlainText();
            const lines = text.split('\n');
            const lineIndex = Array.from(editor.children).indexOf(line);
            const lineText = lines[lineIndex] || '';
            
            const cursorOffset = saveSelection();
            let cursorAdjustment = 0;
            
            if (action === 'indent') {
                const headerMatch = lineText.match(/^(\*+)(\s.*)/);
                if (headerMatch) {
                    lines[lineIndex] = '*' + lineText;
                    cursorAdjustment = 1;
                } else {
                    lines[lineIndex] = '  ' + lineText;
                    cursorAdjustment = 2;
                }
            } else {
                const headerMatch = lineText.match(/^(\*\*+)(\s.*)/);
                if (headerMatch) {
                    lines[lineIndex] = lineText.substring(1);
                    cursorAdjustment = -1;
                } else if (lineText.startsWith('  ')) {
                    lines[lineIndex] = lineText.substring(2);
                    cursorAdjustment = -2;
                } else if (lineText.startsWith(' ')) {
                    lines[lineIndex] = lineText.substring(1);
                    cursorAdjustment = -1;
                }
            }
            
            renderContent(lines.join('\n'));
            scheduleSave();
            editor.focus();
            
            if (cursorOffset !== null) {
                restoreSelection(cursorOffset + cursorAdjustment);
            }
        }
    });
    
    // Handle Enter key - create new line div
    editor.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            
            const sel = window.getSelection();
            const range = sel.getRangeAt(0);
            const currentLine = getCurrentLine();
            
            if (!currentLine) {
                document.execCommand('insertLineBreak');
                return;
            }
            
            const lineText = currentLine.textContent;
            
            // Special handling for table rows
            if (currentLine.classList.contains('table-row') && !isTableSeparator(lineText)) {
                // Check if row is empty (just pipes and spaces) - if so, exit table
                const cells = parseTableCells(lineText);
                const allEmpty = cells.every(c => c.trim() === '');
                
                if (allEmpty) {
                    // Exit table: delete this empty row and add a line after table
                    saveUndoState();
                    const text = getPlainText();
                    const lines = text.split('\n');
                    const lineIndex = parseInt(currentLine.dataset.lineIndex);
                    
                    // Find where table ends BEFORE we modify anything
                    const bounds = findTableBounds(lines, lineIndex);
                    const tableEndIndex = bounds ? bounds.end : lineIndex;
                    
                    // Remove the empty row
                    lines.splice(lineIndex, 1);
                    
                    // The new line should go where the empty row was
                    // (which is now right after the table since we removed the last row)
                    const newLineIndex = lineIndex;
                    lines.splice(newLineIndex, 0, '');
                    
                    renderContent(lines.join('\n'));
                    scheduleSave();
                    
                    // Focus the new empty line
                    setTimeout(() => {
                        const newLine = editor.querySelector(`[data-line-index="${newLineIndex}"]`);
                        if (newLine) {
                            newLine.focus();
                            const range = document.createRange();
                            const sel = window.getSelection();
                            range.selectNodeContents(newLine);
                            range.collapse(true);
                            sel.removeAllRanges();
                            sel.addRange(range);
                            updateTableControls();
                        }
                    }, 0);
                    return;
                }
                
                // Add a new table row instead of splitting
                addTableRowAtCursor();
                return;
            }
            
            // Determine prefix for new line (lists only, not headers)
            let prefix = '';
            const checkboxMatch = lineText.match(/^(\s*)([-+])\s+\[[ Xx]\]\s/);
            const listMatch = lineText.match(/^(\s*)([-+])\s/);
            const numMatch = lineText.match(/^(\s*)(\d+)\.\s/);
            
            if (checkboxMatch) {
                // Continue checkbox items with unchecked checkbox
                prefix = checkboxMatch[1] + checkboxMatch[2] + ' [ ] ';
            } else if (listMatch) {
                prefix = listMatch[1] + listMatch[2] + ' ';
            } else if (numMatch) {
                prefix = numMatch[1] + (parseInt(numMatch[2]) + 1) + '. ';
            }
            // Headers don't auto-continue - go to plain text
            
            // Check if line is empty (just prefix) - exit list mode
            const content = lineText.replace(/^(\s*[-+]\s*\[[ Xx]\]\s*|\s*[-+]\s*|\s*\d+\.\s*|\*+\s*)/, '');
            if (prefix && content.trim() === '') {
                // Remove the empty list marker and don't continue the list
                saveUndoState();
                currentLine.textContent = '';
                // Re-render to update line styling
                const text = getPlainText();
                renderContent(text);
                scheduleSave();
                // Focus the now-empty line
                const lineIndex = parseInt(currentLine.dataset.lineIndex);
                const emptyLine = editor.querySelector(`.line[data-line-index="${lineIndex}"]`);
                if (emptyLine) {
                    const r = document.createRange();
                    r.selectNodeContents(emptyLine);
                    r.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(r);
                }
                return;
            }
            
            // Get text before and after cursor
            const cursorOffset = range.startOffset;
            let textNode = range.startContainer;
            
            // Find offset within line
            let offsetInLine = 0;
            if (textNode.nodeType === Node.TEXT_NODE) {
                // Walk through previous siblings to find total offset
                let node = currentLine.firstChild;
                while (node && node !== textNode) {
                    if (node.nodeType === Node.TEXT_NODE) {
                        offsetInLine += node.textContent.length;
                    }
                    node = node.nextSibling;
                }
                offsetInLine += cursorOffset;
            }
            
            const beforeText = lineText.substring(0, offsetInLine);
            const afterText = lineText.substring(offsetInLine);
            
            // Update current line
            currentLine.textContent = beforeText;
            
            // Check if this makes it a header
            if (beforeText.match(/^(\*+)\s/)) {
                currentLine.classList.add('header');
                currentLine.dataset.level = beforeText.match(/^(\*+)/)[1].length;
            } else {
                currentLine.classList.remove('header');
                delete currentLine.dataset.level;
            }
            
            // Create new line
            const newLine = document.createElement('div');
            newLine.className = 'line';
            newLine.textContent = prefix + afterText;
            
            // Check if new line is a header
            const newLineText = prefix + afterText;
            if (newLineText.match(/^(\*+)\s/)) {
                newLine.classList.add('header');
                newLine.dataset.level = newLineText.match(/^(\*+)/)[1].length;
            }
            
            // Insert new line - if header is folded, insert after all hidden children
            let insertAfter = currentLine;
            if (currentLine.classList.contains('header') && currentLine.classList.contains('folded')) {
                const level = parseInt(currentLine.dataset.level);
                let next = currentLine.nextElementSibling;
                while (next) {
                    if (next.classList.contains('header')) {
                        const nextLevel = parseInt(next.dataset.level);
                        if (nextLevel <= level) break;
                    }
                    insertAfter = next;
                    next = next.nextElementSibling;
                }
            }
            insertAfter.after(newLine);
            
            // Move cursor to new line after prefix
            const newRange = document.createRange();
            if (newLine.firstChild) {
                newRange.setStart(newLine.firstChild, prefix.length);
            } else {
                newLine.appendChild(document.createTextNode(''));
                newRange.setStart(newLine.firstChild, 0);
            }
            newRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(newRange);
            
            // Update gutter
            updateGutter();
            
            scheduleSave();
        }
    });
    
    // Save on blur
    titleInput.addEventListener('blur', () => { if (isDirty) save(); });
    tagsInput.addEventListener('blur', () => { if (isDirty) save(); });
    editor.addEventListener('blur', () => {
        if (typingUndoTimer) {
            clearTimeout(typingUndoTimer);
            saveUndoState(); // Save any pending typing undo
        }
        if (isDirty) save();
    });
    
    // Warn before leaving with unsaved changes
    window.addEventListener('beforeunload', (e) => {
        if (isDirty) {
            e.preventDefault();
            e.returnValue = '';
        }
    });
    
    // Link modal handling
    const linkModal = document.getElementById('link-modal');
    const linkUrlInput = document.getElementById('link-url');
    const linkDescInput = document.getElementById('link-description');
    const linkModalClose = document.getElementById('link-modal-close');
    const linkModalCancel = document.getElementById('link-modal-cancel');
    const linkModalSave = document.getElementById('link-modal-save');
    const linkModalDelete = document.getElementById('link-modal-delete');
    
    // Page tab elements
    const linkPageSearch = document.getElementById('link-page-search');
    const linkPageResults = document.getElementById('link-page-results');
    const linkPageSelected = document.getElementById('link-page-selected');
    const linkPageDescription = document.getElementById('link-page-description');
    const linkTabs = document.querySelectorAll('.link-tab');
    const linkTabContents = document.querySelectorAll('.link-tab-content');
    
    let currentLinkElement = null; // The link span being edited
    let linkInsertionPoint = null; // Where to insert new link
    let selectedPage = null; // Selected page for denote link {id, title}
    let searchTimeout = null;
    let selectedResultIndex = -1;
    
    // Tab switching
    linkTabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const tabName = tab.dataset.tab;
            linkTabs.forEach(t => t.classList.toggle('active', t.dataset.tab === tabName));
            linkTabContents.forEach(c => c.classList.toggle('active', c.id === `link-tab-${tabName}`));
            
            if (tabName === 'page') {
                linkPageSearch.focus();
            } else {
                linkUrlInput.focus();
            }
        });
    });
    
    function openLinkModal(url = '', description = '', linkElement = null) {
        currentLinkElement = linkElement;
        selectedPage = null;
        selectedResultIndex = -1;
        
        // Reset both tabs
        linkUrlInput.value = '';
        linkDescInput.value = '';
        linkPageSearch.value = '';
        linkPageDescription.value = '';
        linkPageResults.innerHTML = '';
        linkPageResults.classList.remove('has-results');
        linkPageSelected.style.display = 'none';
        
        // For new links with selected text, pre-fill both description fields
        if (!url && description) {
            linkPageDescription.value = description;
            linkDescInput.value = description;
        }
        
        // Determine which tab to show and populate
        let activeTab = 'page'; // Default to page tab for new links
        
        if (url) {
            if (url.startsWith('denote:')) {
                // Internal denote link - show page tab
                activeTab = 'page';
                const noteId = url.replace('denote:', '');
                selectedPage = { id: noteId, title: description || noteId };
                linkPageSelected.querySelector('.link-page-selected-title').textContent = description || noteId;
                linkPageSelected.style.display = 'flex';
                linkPageDescription.value = description || '';
            } else {
                // External URL - show URL tab
                activeTab = 'url';
                linkUrlInput.value = url;
                linkDescInput.value = description || '';
            }
        }
        
        // Activate the appropriate tab
        linkTabs.forEach(t => t.classList.toggle('active', t.dataset.tab === activeTab));
        linkTabContents.forEach(c => c.classList.toggle('active', c.id === `link-tab-${activeTab}`));
        
        // Show/hide delete button based on whether editing existing link
        linkModalDelete.style.display = linkElement ? 'block' : 'none';
        
        // Save current selection for new link insertion
        if (!linkElement) {
            const sel = window.getSelection();
            if (sel.rangeCount > 0) {
                linkInsertionPoint = sel.getRangeAt(0).cloneRange();
            }
        }
        
        linkModal.classList.add('open');
        
        if (activeTab === 'page') {
            linkPageSearch.focus();
        } else {
            linkUrlInput.focus();
        }
    }
    
    function closeLinkModal(skipFocus = false) {
        linkModal.classList.remove('open');
        currentLinkElement = null;
        linkInsertionPoint = null;
        selectedPage = null;
        selectedResultIndex = -1;
        if (!skipFocus) {
            editor.focus();
        }
    }
    
    async function searchPages(query) {
        if (!query.trim()) {
            linkPageResults.innerHTML = '';
            linkPageResults.classList.remove('has-results');
            return;
        }
        
        try {
            const resp = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
            const notes = await resp.json();
            
            linkPageResults.innerHTML = '';
            selectedResultIndex = -1;
            
            // Filter out current note
            const filtered = notes.filter(n => n.Identifier !== DENOTE_CONFIG.noteId).slice(0, 8);
            
            filtered.forEach((note, index) => {
                const div = document.createElement('div');
                div.className = 'link-page-result';
                div.dataset.index = index;
                div.innerHTML = `
                    <span class="link-page-result-title">${escapeHtml(note.Title)}</span>
                    <span class="link-page-result-meta">${note.DateStr || ''} ${note.Tags ? note.Tags.map(t => '#' + t).join(' ') : ''}</span>
                `;
                div.addEventListener('click', () => selectPage(note));
                linkPageResults.appendChild(div);
            });
            
            // Add "Create new page" option
            const createDiv = document.createElement('div');
            createDiv.className = 'link-page-result link-page-result-create';
            createDiv.dataset.index = filtered.length;
            createDiv.innerHTML = `
                <span class="link-page-result-title">+ Create "${escapeHtml(query)}"</span>
                <span class="link-page-result-meta">New page</span>
            `;
            createDiv.addEventListener('click', () => createAndSelectPage(query));
            linkPageResults.appendChild(createDiv);
            
            linkPageResults.classList.add('has-results');
        } catch (err) {
            console.error('Search failed:', err);
        }
    }
    
    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
    
    function selectPage(note) {
        selectedPage = { id: note.Identifier, title: note.Title };
        linkPageSearch.value = '';
        linkPageResults.innerHTML = '';
        linkPageResults.classList.remove('has-results');
        linkPageSelected.querySelector('.link-page-selected-title').textContent = note.Title;
        linkPageSelected.style.display = 'flex';
        
        // Pre-fill description with title if empty
        if (!linkPageDescription.value) {
            linkPageDescription.value = note.Title;
        }
        linkPageDescription.focus();
    }
    
    async function createAndSelectPage(title) {
        try {
            const resp = await fetch('/new', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title: title, tags: '', body: '' })
            });
            
            if (!resp.ok) throw new Error('Failed to create page');
            
            const data = await resp.json();
            selectPage({ Identifier: data.id, Title: title });
        } catch (err) {
            console.error('Failed to create page:', err);
            alert('Failed to create page');
        }
    }
    
    function clearSelectedPage() {
        selectedPage = null;
        linkPageSelected.style.display = 'none';
        linkPageSearch.focus();
    }
    
    // Page search input handling
    linkPageSearch.addEventListener('input', (e) => {
        clearTimeout(searchTimeout);
        searchTimeout = setTimeout(() => searchPages(e.target.value), 200);
    });
    
    // Keyboard navigation in search results
    linkPageSearch.addEventListener('keydown', (e) => {
        const results = linkPageResults.querySelectorAll('.link-page-result');
        
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            selectedResultIndex = Math.min(selectedResultIndex + 1, results.length - 1);
            updateResultSelection(results);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            selectedResultIndex = Math.max(selectedResultIndex - 1, 0);
            updateResultSelection(results);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (selectedResultIndex >= 0 && results[selectedResultIndex]) {
                results[selectedResultIndex].click();
            } else if (linkPageSearch.value.trim()) {
                // Create new page if no selection
                createAndSelectPage(linkPageSearch.value.trim());
            }
        } else if (e.key === 'Escape') {
            closeLinkModal();
        }
    });
    
    function updateResultSelection(results) {
        results.forEach((r, i) => r.classList.toggle('selected', i === selectedResultIndex));
        if (results[selectedResultIndex]) {
            results[selectedResultIndex].scrollIntoView({ block: 'nearest' });
        }
    }
    
    // Clear selected page button
    document.querySelector('.link-page-clear')?.addEventListener('click', clearSelectedPage);
    
    linkPageDescription.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveLinkFromModal();
        } else if (e.key === 'Escape') {
            closeLinkModal();
        }
    });
    
    function saveLinkFromModal() {
        const activeTab = document.querySelector('.link-tab.active')?.dataset.tab;
        
        let url, description;
        
        if (activeTab === 'page') {
            if (!selectedPage) {
                closeLinkModal();
                return;
            }
            url = `denote:${selectedPage.id}`;
            description = linkPageDescription.value.trim() || selectedPage.title;
        } else {
            url = linkUrlInput.value.trim();
            description = linkDescInput.value.trim() || url;
            
            if (!url) {
                closeLinkModal();
                return;
            }
        }
        
        if (currentLinkElement) {
            // Update existing link
            currentLinkElement.dataset.url = url;
            currentLinkElement.textContent = description;
        } else {
            // Insert new link at cursor position
            const linkSpan = document.createElement('span');
            linkSpan.className = 'org-link';
            linkSpan.textContent = description;
            linkSpan.dataset.url = url;
            linkSpan.contentEditable = 'false';
            linkSpan.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                openLinkModal(linkSpan.dataset.url, linkSpan.textContent, linkSpan);
            };
            
            if (linkInsertionPoint) {
                linkInsertionPoint.deleteContents();
                linkInsertionPoint.insertNode(linkSpan);
                
                // Ensure there's a text node after the link for cursor positioning
                let nextNode = linkSpan.nextSibling;
                if (!nextNode || nextNode.nodeType !== Node.TEXT_NODE) {
                    // Insert a space after the link if there's no text node
                    const spacer = document.createTextNode(' ');
                    linkSpan.parentNode.insertBefore(spacer, linkSpan.nextSibling);
                    nextNode = spacer;
                }
                
                // Move cursor into the text node after the link
                const sel = window.getSelection();
                const range = document.createRange();
                range.setStart(nextNode, 0);
                range.collapse(true);
                sel.removeAllRanges();
                sel.addRange(range);
                
                // Focus editor to activate the selection
                editor.focus();
            }
        }
        
        scheduleSave();
        closeLinkModal(true); // Skip focus since we already set cursor
    }
    
    function deleteLinkFromModal() {
        if (currentLinkElement) {
            // Replace link with its text content
            const text = document.createTextNode(currentLinkElement.textContent);
            currentLinkElement.parentNode.replaceChild(text, currentLinkElement);
            scheduleSave();
        }
        closeLinkModal();
    }
    
    linkModalClose.addEventListener('click', closeLinkModal);
    linkModalCancel.addEventListener('click', closeLinkModal);
    linkModalSave.addEventListener('click', saveLinkFromModal);
    linkModalDelete.addEventListener('click', deleteLinkFromModal);
    
    // Close modal on backdrop click
    linkModal.addEventListener('click', (e) => {
        if (e.target === linkModal) {
            closeLinkModal();
        }
    });
    
    // Handle Enter key in URL tab inputs
    linkUrlInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            linkDescInput.focus();
        } else if (e.key === 'Escape') {
            closeLinkModal();
        }
    });
    
    linkDescInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveLinkFromModal();
        } else if (e.key === 'Escape') {
            closeLinkModal();
        }
    });
    
    // Properties modal handling
    const propsModal = document.getElementById('props-modal');
    const propsList = document.getElementById('props-list');
    const propsAddBtn = document.getElementById('props-add-btn');
    const propsModalClose = document.getElementById('props-modal-close');
    const propsModalCancel = document.getElementById('props-modal-cancel');
    const propsModalSave = document.getElementById('props-modal-save');
    
    let propsTargetLine = null; // The heading line whose properties we're editing
    let propsDrawerLines = []; // Line indices of the property drawer
    
    function parsePropertiesFromContent(targetLineIndex) {
        const text = getPlainText();
        const lines = text.split('\n');
        const properties = [];
        
        let inDrawer = false;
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
            // Check if line after header is :PROPERTIES:
            const nextLineIndex = headerLineIndex + 1;
            if (nextLineIndex < lines.length && lines[nextLineIndex].trim() === ':PROPERTIES:') {
                drawerStart = nextLineIndex;
                // Find :END:
                for (let i = drawerStart + 1; i < lines.length; i++) {
                    const trimmed = lines[i].trim();
                    if (trimmed === ':END:') {
                        drawerEnd = i;
                        break;
                    }
                    // Parse property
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
                if (trimmed === ':PROPERTIES:') {
                    inDrawer = true;
                    drawerStart = i;
                    continue;
                }
                if (trimmed === ':END:' && inDrawer) {
                    drawerEnd = i;
                    break;
                }
                if (inDrawer) {
                    const match = trimmed.match(/^:([^:]+):\s*(.*)$/);
                    if (match) {
                        properties.push({ key: match[1].trim(), value: match[2].trim() });
                    }
                }
                // Stop looking if we hit content (not a drawer)
                if (!inDrawer && trimmed !== '' && !trimmed.startsWith(':')) {
                    break;
                }
            }
        }
        
        return { properties, drawerStart, drawerEnd, headerLineIndex };
    }
    
    function renderPropertiesForm(properties) {
        propsList.innerHTML = '';
        
        if (properties.length === 0) {
            propsList.innerHTML = '<div class="props-empty">No properties yet. Click "Add Property" to create one.</div>';
            return;
        }
        
        properties.forEach((prop, i) => {
            const row = document.createElement('div');
            row.className = 'props-row';
            row.innerHTML = `
                <input type="text" class="props-key-input" value="${escapeAttr(prop.key)}" placeholder="Key" data-index="${i}">
                <input type="text" class="props-value-input" value="${escapeAttr(prop.value)}" placeholder="Value" data-index="${i}">
                <button type="button" class="props-delete-btn" data-index="${i}">✕</button>
            `;
            propsList.appendChild(row);
        });
        
        // Bind delete buttons
        propsList.querySelectorAll('.props-delete-btn').forEach(btn => {
            btn.onclick = () => {
                const idx = parseInt(btn.dataset.index);
                const rows = propsList.querySelectorAll('.props-row');
                rows[idx].remove();
                // Re-index remaining rows
                propsList.querySelectorAll('.props-row').forEach((row, i) => {
                    row.querySelectorAll('[data-index]').forEach(el => el.dataset.index = i);
                });
            };
        });
    }
    
    function escapeAttr(str) {
        return str.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    
    function getPropertiesFromForm() {
        const props = [];
        propsList.querySelectorAll('.props-row').forEach(row => {
            const keyInput = row.querySelector('.props-key-input');
            const valueInput = row.querySelector('.props-value-input');
            const key = keyInput.value.trim().toUpperCase();
            const value = valueInput.value.trim();
            if (key) {
                props.push({ key, value });
            }
        });
        return props;
    }
    
    let propsTargetLineIndex = 0; // Track where we opened properties from
    
    function openPropertiesModal() {
        // Get current cursor position
        const currentLine = getCurrentLine();
        propsTargetLineIndex = currentLine ? parseInt(currentLine.dataset.lineIndex) : 0;
        
        const { properties, drawerStart, drawerEnd, headerLineIndex } = parsePropertiesFromContent(propsTargetLineIndex);
        propsDrawerLines = { start: drawerStart, end: drawerEnd, headerLineIndex: headerLineIndex };
        renderPropertiesForm(properties);
        propsModal.classList.add('open');
        
        // Focus first input or add button
        setTimeout(() => {
            const firstInput = propsList.querySelector('.props-key-input');
            if (firstInput) {
                firstInput.focus();
            } else {
                propsAddBtn.focus();
            }
        }, 100);
    }
    
    function closePropertiesModal() {
        propsModal.classList.remove('open');
        editor.focus();
    }
    
    function savePropertiesFromModal() {
        const scrollY = saveScrollPosition();
        const props = getPropertiesFromForm();
        const text = getPlainText();
        const lines = text.split('\n');
        
        // Build new drawer content
        const drawerLines = [];
        if (props.length > 0) {
            drawerLines.push(':PROPERTIES:');
            props.forEach(p => {
                drawerLines.push(`:${p.key}: ${p.value}`);
            });
            drawerLines.push(':END:');
        }
        
        // Replace or insert drawer
        if (propsDrawerLines.start !== -1 && propsDrawerLines.end !== -1) {
            // Replace existing drawer
            const before = lines.slice(0, propsDrawerLines.start);
            const after = lines.slice(propsDrawerLines.end + 1);
            const newLines = [...before, ...drawerLines, ...after];
            renderContent(newLines.join('\n'));
        } else if (props.length > 0) {
            // Insert new drawer after header (if found) or at start
            let insertAt = 0;
            if (propsDrawerLines.headerLineIndex >= 0) {
                // Insert after the header line
                insertAt = propsDrawerLines.headerLineIndex + 1;
            } else {
                // No header - insert at start of body
                for (let i = 0; i < lines.length; i++) {
                    if (lines[i].trim() !== '') {
                        insertAt = i;
                        break;
                    }
                }
            }
            const before = lines.slice(0, insertAt);
            const after = lines.slice(insertAt);
            const newLines = [...before, ...drawerLines, ...after];
            renderContent(newLines.join('\n'));
        }
        
        scheduleSave();
        closePropertiesModal();
        restoreScrollPosition(scrollY);
    }
    
    propsAddBtn.addEventListener('click', () => {
        const emptyMsg = propsList.querySelector('.props-empty');
        if (emptyMsg) emptyMsg.remove();
        
        const i = propsList.querySelectorAll('.props-row').length;
        const row = document.createElement('div');
        row.className = 'props-row';
        row.innerHTML = `
            <input type="text" class="props-key-input" value="" placeholder="Key" data-index="${i}">
            <input type="text" class="props-value-input" value="" placeholder="Value" data-index="${i}">
            <button type="button" class="props-delete-btn" data-index="${i}">✕</button>
        `;
        propsList.appendChild(row);
        
        row.querySelector('.props-delete-btn').onclick = () => {
            row.remove();
            propsList.querySelectorAll('.props-row').forEach((r, j) => {
                r.querySelectorAll('[data-index]').forEach(el => el.dataset.index = j);
            });
        };
        
        row.querySelector('.props-key-input').focus();
    });
    
    propsModalClose.addEventListener('click', closePropertiesModal);
    propsModalCancel.addEventListener('click', closePropertiesModal);
    propsModalSave.addEventListener('click', savePropertiesFromModal);
    
    propsModal.addEventListener('click', (e) => {
        if (e.target === propsModal) closePropertiesModal();
    });
    
    // Handle Enter key in props inputs
    propsModal.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            const keyInput = e.target.closest('.props-key-input');
            const valueInput = e.target.closest('.props-value-input');
            
            if (keyInput) {
                // Move to value input
                const row = keyInput.closest('.props-row');
                row.querySelector('.props-value-input').focus();
            } else if (valueInput) {
                // Add new row or save
                const rows = propsList.querySelectorAll('.props-row');
                const lastRow = rows[rows.length - 1];
                if (valueInput.closest('.props-row') === lastRow) {
                    // Add new row
                    propsAddBtn.click();
                } else {
                    // Move to next row
                    const idx = parseInt(valueInput.dataset.index);
                    const nextKey = propsList.querySelector(`.props-key-input[data-index="${idx + 1}"]`);
                    if (nextKey) nextKey.focus();
                }
            }
        } else if (e.key === 'Escape') {
            closePropertiesModal();
        }
    });
    
    // Date modal handling
    const dateModal = document.getElementById('date-modal');
    const dateModalInput = document.getElementById('date-input');
    const timeModalInput = document.getElementById('time-input');
    const dateModalClose = document.getElementById('date-modal-close');
    const dateModalCancel = document.getElementById('date-modal-cancel');
    const dateModalSave = document.getElementById('date-modal-save');
    
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    
    function parseOrgDate(dateStr) {
        // Parse "2024-12-25 Wed 07:56" format
        const match = dateStr.match(/(\d{4}-\d{2}-\d{2})\s+\w+\s+(\d{2}:\d{2})/);
        if (match) {
            return { date: match[1], time: match[2] };
        }
        // Fallback to current date/time
        const now = new Date();
        return {
            date: now.toISOString().split('T')[0],
            time: now.toTimeString().slice(0, 5)
        };
    }
    
    function formatOrgDate(dateStr, timeStr) {
        // Format to "2024-12-25 Wed 07:56"
        const d = new Date(dateStr + 'T' + timeStr);
        const dayName = dayNames[d.getDay()];
        return `${dateStr} ${dayName} ${timeStr}`;
    }
    
    function openDateModal() {
        const parsed = parseOrgDate(currentDateStr);
        dateModalInput.value = parsed.date;
        timeModalInput.value = parsed.time;
        dateModal.classList.add('open');
        dateModalInput.focus();
    }
    
    function closeDateModal() {
        dateModal.classList.remove('open');
    }
    
    function saveDateFromModal() {
        const dateVal = dateModalInput.value;
        const timeVal = timeModalInput.value;
        if (dateVal && timeVal) {
            currentDateStr = formatOrgDate(dateVal, timeVal);
            dateDisplay.textContent = currentDateStr;
            dateDisplay.dataset.date = currentDateStr;
            scheduleSave();
        }
        closeDateModal();
    }
    
    dateDisplay.addEventListener('click', openDateModal);
    dateModalClose.addEventListener('click', closeDateModal);
    dateModalCancel.addEventListener('click', closeDateModal);
    dateModalSave.addEventListener('click', saveDateFromModal);
    
    dateModal.addEventListener('click', (e) => {
        if (e.target === dateModal) {
            closeDateModal();
        }
    });
    
    dateModalInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            timeModalInput.focus();
        } else if (e.key === 'Escape') {
            closeDateModal();
        }
    });
    
    timeModalInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveDateFromModal();
        } else if (e.key === 'Escape') {
            closeDateModal();
        }
    });
    
    // Version History Modal
    const versionsModal = document.getElementById('versions-modal');
    const versionsModalClose = document.getElementById('versions-modal-close');
    const versionsModalCancel = document.getElementById('versions-modal-cancel');
    const versionsList = document.getElementById('versions-list');
    const versionPreview = document.getElementById('version-preview');
    const versionPreviewDate = document.getElementById('version-preview-date');
    const versionPreviewContent = document.getElementById('version-preview-content');
    const versionPreviewBack = document.getElementById('version-preview-back');
    const versionsRestoreBtn = document.getElementById('versions-restore-btn');
    
    let selectedVersionTimestamp = null;
    
    async function openVersionsModal() {
        versionsModal.classList.add('open');
        versionsList.style.display = 'block';
        versionPreview.style.display = 'none';
        versionsRestoreBtn.style.display = 'none';
        versionsList.innerHTML = '<div class="versions-loading">Loading versions...</div>';
        
        try {
            const resp = await fetch(`/api/note/${DENOTE_CONFIG.noteId}/versions`);
            const versions = await resp.json();
            
            if (!versions || versions.length === 0) {
                versionsList.innerHTML = '<div class="versions-empty">No previous versions available yet.<br><br>Versions are created automatically by Syncthing when files change.</div>';
                return;
            }
            
            versionsList.innerHTML = '';
            versions.forEach(v => {
                const item = document.createElement('div');
                item.className = 'version-item';
                item.innerHTML = `
                    <span class="version-date">${v.date}</span>
                    <div class="version-actions">
                        <button class="version-btn" data-action="preview" data-ts="${v.timestamp}">Preview</button>
                        <button class="version-btn primary" data-action="restore" data-ts="${v.timestamp}">Restore</button>
                    </div>
                `;
                versionsList.appendChild(item);
            });
        } catch (err) {
            versionsList.innerHTML = '<div class="versions-empty">Failed to load versions.</div>';
        }
    }
    
    async function previewVersion(timestamp, dateStr) {
        selectedVersionTimestamp = timestamp;
        versionPreviewDate.textContent = dateStr || timestamp;
        versionPreviewContent.textContent = 'Loading...';
        versionsList.style.display = 'none';
        versionPreview.style.display = 'block';
        versionsRestoreBtn.style.display = 'inline-block';
        
        try {
            const resp = await fetch(`/api/note/${DENOTE_CONFIG.noteId}/version/${timestamp}`);
            const data = await resp.json();
            versionPreviewContent.textContent = data.content || '(empty)';
        } catch (err) {
            versionPreviewContent.textContent = 'Failed to load version content.';
        }
    }
    
    async function restoreVersion(timestamp) {
        if (!confirm('Restore this version? Your current content will be replaced.')) return;
        
        try {
            const resp = await fetch(`/api/note/${DENOTE_CONFIG.noteId}/restore/${timestamp}`, {
                method: 'POST'
            });
            if (resp.ok) {
                // Reload the page to get the restored content
                window.location.reload();
            } else {
                alert('Failed to restore version.');
            }
        } catch (err) {
            alert('Failed to restore version.');
        }
    }
    
    function closeVersionsModal() {
        versionsModal.classList.remove('open');
        selectedVersionTimestamp = null;
    }
    
    versionsList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        
        const action = btn.dataset.action;
        const ts = btn.dataset.ts;
        const dateStr = btn.closest('.version-item')?.querySelector('.version-date')?.textContent;
        
        if (action === 'preview') {
            previewVersion(ts, dateStr);
        } else if (action === 'restore') {
            restoreVersion(ts);
        }
    });
    
    versionPreviewBack.addEventListener('click', () => {
        versionsList.style.display = 'block';
        versionPreview.style.display = 'none';
        versionsRestoreBtn.style.display = 'none';
        selectedVersionTimestamp = null;
    });
    
    versionsRestoreBtn.addEventListener('click', () => {
        if (selectedVersionTimestamp) {
            restoreVersion(selectedVersionTimestamp);
        }
    });
    
    versionsModalClose.addEventListener('click', closeVersionsModal);
    versionsModalCancel.addEventListener('click', closeVersionsModal);
    
    versionsModal.addEventListener('click', (e) => {
        if (e.target === versionsModal) {
            closeVersionsModal();
        }
    });
    
    // Expose for toolbar
    window.openVersionsModal = openVersionsModal;
    
    // ===================
    // Swipe Gestures
    // ===================
    
    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartTime = 0;
    let swipeLine = null;
    
    // Swipe back from left edge
    document.addEventListener('touchstart', (e) => {
        const touch = e.touches[0];
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
        touchStartTime = Date.now();
        
        // Check if starting from left edge (within 30px)
        if (touchStartX < 30) {
            swipeLine = 'edge';
        } else {
            // Check if on a header line for swipe indent/dedent
            const target = document.elementFromPoint(touch.clientX, touch.clientY);
            const line = target?.closest('.line.header');
            if (line) {
                swipeLine = line;
            } else {
                swipeLine = null;
            }
        }
    }, { passive: true });
    
    document.addEventListener('touchmove', (e) => {
        if (!swipeLine) return;
        
        const touch = e.touches[0];
        const deltaX = touch.clientX - touchStartX;
        const deltaY = touch.clientY - touchStartY;
        
        // If vertical movement is greater, cancel swipe
        if (Math.abs(deltaY) > Math.abs(deltaX) + 10) {
            swipeLine = null;
            return;
        }
    }, { passive: true });
    
    document.addEventListener('touchend', (e) => {
        if (!swipeLine) return;
        
        const touch = e.changedTouches[0];
        const deltaX = touch.clientX - touchStartX;
        const deltaY = touch.clientY - touchStartY;
        const deltaTime = Date.now() - touchStartTime;
        
        // Need minimum horizontal swipe (50px) and reasonable speed (< 500ms)
        // and horizontal > vertical
        if (Math.abs(deltaX) < 50 || deltaTime > 500 || Math.abs(deltaY) > Math.abs(deltaX)) {
            swipeLine = null;
            return;
        }
        
        if (swipeLine === 'edge' && deltaX > 80) {
            // Swipe right from left edge - go back
            window.location.href = '/';
        } else if (swipeLine instanceof HTMLElement) {
            // Swipe on header - indent/dedent
            saveUndoState();
            const text = getPlainText();
            const lines = text.split('\n');
            const lineIndex = parseInt(swipeLine.dataset.lineIndex);
            const lineText = lines[lineIndex];
            
            if (deltaX > 50) {
                // Swipe right - indent (add *)
                const match = lineText.match(/^(\*+)(\s.*)/);
                if (match) {
                    lines[lineIndex] = '*' + match[1] + match[2];
                }
            } else if (deltaX < -50) {
                // Swipe left - dedent (remove *)
                const match = lineText.match(/^(\*+)(\s.*)/);
                if (match && match[1].length > 1) {
                    lines[lineIndex] = match[1].slice(1) + match[2];
                }
            }
            
            renderContent(lines.join('\n'));
            scheduleSave();
        }
        
        swipeLine = null;
    }, { passive: true });
    
    // ===================
    // Back Button - Wait for Save
    // ===================
    
    const backBtn = document.querySelector('.editor-back');
    if (backBtn) {
        backBtn.addEventListener('click', async (e) => {
            // If dirty, trigger save first
            if (isDirty) {
                e.preventDefault();
                if (saveTimeout) clearTimeout(saveTimeout);
                await save();
                window.location.href = backBtn.href;
                return;
            }
            // If save in progress, wait for it
            if (isSaving && savePromise) {
                e.preventDefault();
                await savePromise;
                window.location.href = backBtn.href;
                return;
            }
            // Otherwise, let the link work normally
        });
    }

    // ===================
    // Virtual Keyboard Handling (fallback for older browsers)
    // ===================
    
    // Use visualViewport API to adjust toolbar when keyboard shows
    if (window.visualViewport) {
        const bottomToolbar = document.getElementById('bottom-toolbar');
        
        function adjustForKeyboard() {
            if (!bottomToolbar) return;
            
            // Calculate the offset: difference between layout viewport and visual viewport
            const offsetBottom = window.innerHeight - visualViewport.height - visualViewport.offsetTop;
            
            if (offsetBottom > 50) {
                // Keyboard is likely open
                bottomToolbar.style.bottom = offsetBottom + 'px';
            } else {
                // Keyboard closed
                bottomToolbar.style.bottom = '0';
            }
        }
        
        visualViewport.addEventListener('resize', adjustForKeyboard);
        visualViewport.addEventListener('scroll', adjustForKeyboard);
    }
})();
