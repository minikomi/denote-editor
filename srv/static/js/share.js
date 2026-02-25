(function() {
    // Note tab elements
    const titleInput = document.getElementById('title');
    const bodyTextarea = document.getElementById('body');
    const saveBtn = document.getElementById('save-btn');

    // Bookmark tab elements
    const bookmarkUrlInput = document.getElementById('bookmark-url');
    const summarizeBtn = document.getElementById('summarize-btn');
    const bookmarkPreview = document.getElementById('bookmark-preview');
    const bookmarkTitleInput = document.getElementById('bookmark-title');
    const bookmarkSummaryTextarea = document.getElementById('bookmark-summary');

    // Tab elements
    const tabBtns = document.querySelectorAll('.tab-btn');
    const tabContents = document.querySelectorAll('.tab-content');

    // Image paths from server
    const imagePaths = DENOTE_CONFIG.imagePaths;

    // Track active tab
    let activeTab = 'note';

    // Tab switching
    tabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.tab;
            activeTab = tab;

            // Update tab buttons
            tabBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            // Update tab content
            tabContents.forEach(content => {
                content.classList.remove('active');
                if (content.id === `tab-${tab}`) {
                    content.classList.add('active');
                }
            });
        });
    });

    saveBtn.addEventListener('click', saveNote);

    // Ctrl+Enter to save
    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            saveNote();
        }
    });

    // Summarize button
    summarizeBtn.addEventListener('click', summarizeUrl);

    async function summarizeUrl() {
        const url = bookmarkUrlInput.value.trim();
        if (!url) {
            alert('Please enter a URL');
            return;
        }

        summarizeBtn.disabled = true;
        summarizeBtn.textContent = 'Summarizing...';

        try {
            const resp = await fetch('/api/kagi-summarize?url=' + encodeURIComponent(url));
            if (!resp.ok) {
                const error = await resp.text();
                throw new Error(error);
            }

            const data = await resp.json();
            
            // Show preview section
            bookmarkPreview.style.display = 'flex';
            
            // Try to extract title from URL for initial suggestion
            let suggestedTitle = '';
            try {
                const urlObj = new URL(url);
                suggestedTitle = urlObj.hostname.replace('www.', '');
            } catch (e) {
                suggestedTitle = 'Bookmark';
            }
            
            bookmarkTitleInput.value = suggestedTitle;
            bookmarkSummaryTextarea.value = data.summary;
            bookmarkTitleInput.focus();
        } catch (err) {
            alert('Failed to summarize: ' + err.message);
        } finally {
            summarizeBtn.disabled = false;
            summarizeBtn.textContent = 'Summarize with Kagi';
        }
    }

    async function saveNote() {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';

        try {
            if (activeTab === 'note') {
                await saveRegularNote();
            } else {
                await saveBookmark();
            }
        } catch (err) {
            alert('Failed to save: ' + err.message);
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save';
        }
    }

    async function saveRegularNote() {
        let title = titleInput.value.trim();
        if (!title) {
            title = 'Shared note';
        }

        // Build body with images
        let body = bodyTextarea.value.trim();
        if (imagePaths && imagePaths.length > 0) {
            const imageLinks = imagePaths.map(p => `[[file:${p}]]`).join('\n');
            body = body ? body + '\n\n' + imageLinks : imageLinks;
        }

        const resp = await fetch('/quick-capture', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: title,
                body: body
            })
        });

        if (resp.ok) {
            const data = await resp.json();
            window.location.href = `/note/${data.id}/edit`;
        } else {
            const error = await resp.text();
            throw new Error(error);
        }
    }

    async function saveBookmark() {
        const url = bookmarkUrlInput.value.trim();
        if (!url) {
            throw new Error('Please enter a URL');
        }

        let title = bookmarkTitleInput.value.trim();
        if (!title) {
            title = 'Bookmark';
        }

        const summary = bookmarkSummaryTextarea.value.trim();

        // Build bookmark body in org format
        let body = `${url}\n\n`;
        if (summary) {
            body += `* Summary\n\n${summary}`;
        }

        const resp = await fetch('/quick-capture', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: title,
                body: body,
                tags: 'bookmark'
            })
        });

        if (resp.ok) {
            const data = await resp.json();
            window.location.href = `/note/${data.id}/edit`;
        } else {
            const error = await resp.text();
            throw new Error(error);
        }
    }

    // Auto-focus title if empty, otherwise body
    if (!titleInput.value.trim()) {
        titleInput.focus();
    } else {
        bodyTextarea.focus();
        // Move cursor to end
        bodyTextarea.selectionStart = bodyTextarea.selectionEnd = bodyTextarea.value.length;
    }
})();
