(function() {
    'use strict';

    // State
    let currentDocument = '';
    let currentSources = [];
    let allNotes = [];
    let loading = false;

    // Elements
    const chat = document.getElementById('chat');
    const chatForm = document.getElementById('chat-form');
    const chatInput = document.getElementById('chat-input');
    const sendBtn = document.getElementById('send-btn');
    const saveBtn = document.getElementById('save-btn');
    const loadBtn = document.getElementById('load-btn');
    const docPanel = document.getElementById('doc-panel');
    const docToggle = document.getElementById('doc-toggle');
    const docBody = document.getElementById('doc-body');
    const statusEl = document.getElementById('status');
    const noteModal = document.getElementById('note-modal');
    const noteSearch = document.getElementById('note-search');
    const noteList = document.getElementById('note-list');
    const modalClose = document.getElementById('modal-close');

    init();

    function init() {
        chatForm.addEventListener('submit', handleSubmit);
        saveBtn.addEventListener('click', handleSave);
        loadBtn.addEventListener('click', openNoteModal);
        docToggle.addEventListener('click', toggleDoc);
        modalClose.addEventListener('click', closeNoteModal);
        noteSearch.addEventListener('input', filterNotes);
        noteModal.addEventListener('click', (e) => {
            if (e.target === noteModal) closeNoteModal();
        });
        fetchNotes();
    }

    async function fetchNotes() {
        try {
            const res = await fetch('/api/notes');
            allNotes = await res.json();
        } catch (e) {
            console.error('Failed to fetch notes:', e);
        }
    }

    function openNoteModal() {
        noteModal.classList.remove('hidden');
        noteSearch.value = '';
        renderNoteList(allNotes.slice(0, 50));
        noteSearch.focus();
    }

    function closeNoteModal() {
        noteModal.classList.add('hidden');
    }

    function filterNotes() {
        const q = noteSearch.value.toLowerCase();
        const filtered = allNotes.filter(n => 
            n.title.toLowerCase().includes(q) ||
            (n.tags && n.tags.some(t => t.toLowerCase().includes(q)))
        ).slice(0, 50);
        renderNoteList(filtered);
    }

    function renderNoteList(notes) {
        noteList.innerHTML = notes.map(n => `
            <div class="note-item" data-id="${n.id}">
                <div class="note-title">${escapeHtml(n.title)}</div>
                <div class="note-tags">
                    ${(n.tags || []).map(t => `<span class="note-tag">${escapeHtml(t)}</span>`).join('')}
                </div>
            </div>
        `).join('');

        noteList.querySelectorAll('.note-item').forEach(el => {
            el.addEventListener('click', () => loadNote(el.dataset.id));
        });
    }

    async function loadNote(id) {
        closeNoteModal();
        setLoading(true);

        try {
            const res = await fetch(`/api/note/${id}`);
            if (!res.ok) throw new Error('Failed to load note');
            const data = await res.json();

            currentDocument = data.body || '';
            currentSources = [];

            addMessage('system', `Loaded: <strong>${escapeHtml(data.title)}</strong><br><br>What would you like to add or change?`);
            renderDocument(currentDocument);
            docPanel.classList.remove('hidden');
            updateUI();
        } catch (e) {
            addMessage('system', 'Failed to load note: ' + e.message);
        } finally {
            setLoading(false);
        }
    }

    async function handleSubmit(e) {
        e.preventDefault();
        const query = chatInput.value.trim();
        if (!query || loading) return;

        addMessage('user', escapeHtml(query));
        chatInput.value = '';
        setLoading(true);

        // Create progress message
        const progressMsg = document.createElement('div');
        progressMsg.className = 'message assistant';
        progressMsg.innerHTML = '<div class="message-content"><span class="spinner"></span> Planning research...</div>';
        chat.appendChild(progressMsg);
        scrollToBottom();

        try {
            // Start the job
            const startRes = await fetch('/api/build-note/start', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    message: query,
                    document: currentDocument
                })
            });
            if (!startRes.ok) throw new Error('Failed to start job');
            const { jobId } = await startRes.json();

            // Poll for status
            let searchesShown = false;
            let searchResults = null;

            while (true) {
                await new Promise(r => setTimeout(r, 800));
                
                const statusRes = await fetch('/api/build-note/status?id=' + jobId);
                if (!statusRes.ok) throw new Error('Failed to get status');
                const status = await statusRes.json();

                // Update progress message
                let progressHtml = '';
                
                if (status.searches && status.searches.length > 0) {
                    progressHtml = '<div class="search-section">';
                    progressHtml += '<div class="search-header">Search queries</div>';
                    
                    for (const q of status.searches) {
                        const isDone = status.status === 'writing' || status.status === 'done';
                        const isSearching = status.status === 'searching';
                        progressHtml += `
                            <div class="search-query ${isDone ? 'done' : ''} ${isSearching ? 'searching' : ''}">
                                <span class="query-text">${escapeHtml(q)}</span>
                                <span class="query-status">${isDone ? '✓' : ''}</span>
                            </div>
                        `;
                    }
                    progressHtml += '</div>';
                }

                // Show search results when available
                if (status.searchResults && status.searchResults.length > 0 && !searchResults) {
                    searchResults = status.searchResults;
                }

                if (searchResults) {
                    progressHtml += '<div class="search-results">';
                    progressHtml += '<div class="search-results-header">Search Results</div>';
                    
                    for (const sr of searchResults) {
                        progressHtml += `<div class="result-item">`;
                        progressHtml += `<div class="result-query"><strong>${escapeHtml(sr.query)}</strong></div>`;
                        if (sr.output) {
                            progressHtml += `<div class="result-output">${escapeHtml(sr.output.substring(0, 300))}${sr.output.length > 300 ? '...' : ''}</div>`;
                        }
                        if (sr.references && sr.references.length > 0) {
                            progressHtml += '<div style="margin-top: 8px; font-size: 12px; color: #888;">';
                            for (const ref of sr.references.slice(0, 3)) {
                                progressHtml += `<div>• <a href="${escapeHtml(ref.url)}" target="_blank">${escapeHtml(ref.title)}</a></div>`;
                            }
                            progressHtml += '</div>';
                        }
                        progressHtml += '</div>';
                    }
                    progressHtml += '</div>';
                }

                if (status.status === 'writing') {
                    progressHtml += '<div style="margin-top: 12px; color: #8b7355;"><span class="spinner"></span> Writing document...</div>';
                }

                if (progressHtml) {
                    progressMsg.querySelector('.message-content').innerHTML = progressHtml;
                } else if (status.message) {
                    progressMsg.querySelector('.message-content').innerHTML = '<span class="spinner"></span> ' + escapeHtml(status.message);
                }

                scrollToBottom();

                if (status.status === 'done' || status.status === 'error') {
                    break;
                }
            }

            // Fetch final result
            const resultRes = await fetch('/api/build-note/result?id=' + jobId);
            if (!resultRes.ok) throw new Error('Failed to get result');
            const result = await resultRes.json();

            if (result.error) {
                throw new Error(result.error);
            }

            // Update document
            currentDocument = result.document;
            currentSources = result.references || [];
            renderDocument(currentDocument);
            docPanel.classList.remove('hidden');

            // Final message with actions
            progressMsg.querySelector('.message-content').innerHTML = `
                <div>✓ Document updated</div>
                <div class="message-actions">
                    <button onclick="window.buildNote.refine()">Refine more</button>
                    <button class="primary" onclick="window.buildNote.save()">Save note</button>
                </div>
            `;

            scrollToBottom();
            statusEl.textContent = 'Document ready';

        } catch (e) {
            progressMsg.querySelector('.message-content').innerHTML = '✗ Error: ' + escapeHtml(e.message);
        } finally {
            setLoading(false);
        }
    }

    function addMessage(type, content) {
        const msg = document.createElement('div');
        msg.className = `message ${type}`;
        msg.innerHTML = `<div class="message-content">${content}</div>`;
        chat.appendChild(msg);
        scrollToBottom();
        return msg;
    }

    function scrollToBottom() {
        chat.scrollTop = chat.scrollHeight;
    }

    function renderDocument(content) {
        // Clean up malformed link patterns
        content = content.replace(/"https?:[^"]*"\s*target[^>]*>/gi, '');
        content = content.replace(/"_?blank"?\s*>/gi, '');
        content = content.replace(/<\/?a>/gi, '');
        
        const lines = content.split('\n');
        let html = '';
        let inList = false;

        for (let line of lines) {
            let match;

            // Org-mode headings
            if (match = line.match(/^(\*{1,3})\s+(.+)$/)) {
                if (inList) { html += '</ul>'; inList = false; }
                const level = match[1].length;
                html += `<h${level + 1}>${formatInline(match[2])}</h${level + 1}>`;
            }
            // Markdown headings
            else if (match = line.match(/^(#{1,3})\s+(.+)$/)) {
                if (inList) { html += '</ul>'; inList = false; }
                const level = match[1].length;
                html += `<h${level + 1}>${formatInline(match[2])}</h${level + 1}>`;
            }
            // List items
            else if (match = line.match(/^[-*+]\s+(.+)$/)) {
                if (!inList) { html += '<ul>'; inList = true; }
                html += `<li>${formatInline(match[1])}</li>`;
            }
            // Numbered list
            else if (match = line.match(/^\d+\.\s+(.+)$/)) {
                if (!inList) { html += '<ul>'; inList = true; }
                html += `<li>${formatInline(match[1])}</li>`;
            }
            // Blank line
            else if (line.trim() === '') {
                if (inList) { html += '</ul>'; inList = false; }
            }
            // Regular paragraph
            else {
                if (inList) { html += '</ul>'; inList = false; }
                html += `<p>${formatInline(line)}</p>`;
            }
        }

        if (inList) html += '</ul>';
        
        docBody.innerHTML = html;
    }

    function formatInline(text) {
        // Clean malformed Gemini link garbage patterns
        // Pattern: "https://url" target"_blank">N or similar
        text = text.replace(/"https?:\/\/[^"]*"\s*target[^>]*>\d*/gi, '');
        // Pattern: target"_blank">N or target"blank">N
        text = text.replace(/target["']?_?blank["']?>\d*/gi, '');
        // Clean stray </a> and <a> tags
        text = text.replace(/<\/?a>/gi, '');
        // Clean [[url][text]] with malformed endings
        text = text.replace(/\[\[([^\]]+)\]\[([^\]]+)\]\][^\s]*/g, '<a href="$1" target="_blank">$2</a>');
        
        // Standard HTML links: <a href="url">text</a>
        text = text.replace(/<a\s+href="([^"]+)"[^>]*>([^<]+)<\/a>/gi, '<a href="$1" target="_blank">$2</a>');
        
        // Org-mode links: [[url][text]]
        text = text.replace(/\[\[([^\]]+)\]\[([^\]]+)\]\]/g, '<a href="$1" target="_blank">$2</a>');
        // Simple org links: [[url]]
        text = text.replace(/\[\[([^\]]+)\]\]/g, '<a href="$1" target="_blank">$1</a>');
        // Markdown links: [text](url)
        text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank">$1</a>');
        // Bold
        text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        text = text.replace(/\*([^*]+)\*/g, '<strong>$1</strong>');
        // Italic
        text = text.replace(/_([^_]+)_/g, '<em>$1</em>');
        // Code
        text = text.replace(/=([^=]+)=/g, '<code>$1</code>');
        text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
        return text;
    }

    function toggleDoc() {
        docPanel.classList.toggle('collapsed');
        docToggle.textContent = docPanel.classList.contains('collapsed') ? '+' : '−';
    }

    async function handleSave() {
        if (!currentDocument || loading) return;

        let title = 'Research Note';
        const lines = currentDocument.split('\n');
        for (const line of lines) {
            const match = line.match(/^[*#]+\s+(.+)$/) || line.match(/^(.+)$/);
            if (match && match[1].trim()) {
                title = match[1].trim();
                break;
            }
        }

        setLoading(true);
        try {
            const res = await fetch('/quick-capture', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: title,
                    tags: 'research',
                    body: currentDocument
                })
            });

            if (!res.ok) throw new Error('Save failed');
            const data = await res.json();

            addMessage('system', `✓ Saved as: <strong>${escapeHtml(data.filename || title)}</strong>`);
            statusEl.textContent = 'Saved!';
        } catch (e) {
            addMessage('system', 'Failed to save: ' + e.message);
        } finally {
            setLoading(false);
        }
    }

    function setLoading(state) {
        loading = state;
        sendBtn.disabled = state;
        chatInput.disabled = state;
        updateUI();
    }

    function updateUI() {
        saveBtn.disabled = loading || !currentDocument;
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // Expose for inline handlers
    window.buildNote = {
        refine: () => {
            chatInput.focus();
            chatInput.placeholder = 'What would you like to add or change?';
        },
        save: handleSave
    };
})();
