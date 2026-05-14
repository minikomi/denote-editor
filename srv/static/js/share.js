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
    const bookmarkSummaryPreview = document.getElementById('bookmark-summary-preview');
    const editSummaryBtn = document.getElementById('edit-summary-btn');
    const bookmarkTagsInput = document.getElementById('bookmark-tags');

    // Tab elements
    const tabBtns = document.querySelectorAll('.tab-btn');
    const tabContents = document.querySelectorAll('.tab-content');

    // Config from server
    const imagePaths = DENOTE_CONFIG.imagePaths;
    const sharedURL = DENOTE_CONFIG.sharedURL;

    // Track active tab
    let activeTab = 'note';

    // Check if URL is a Google Maps link
    function isGoogleMapsUrl(url) {
        if (!url) return false;
        return url.includes('maps.google.com') || 
               url.includes('google.com/maps') || 
               url.includes('maps.app.goo.gl') ||
               url.includes('goo.gl/maps');
    }

    // Extract place name from Google Maps URL if possible
    function extractMapsPlaceName(url) {
        try {
            // Try to extract place name from URL path
            // e.g., /maps/place/Restaurant+Name/...
            const placeMatch = url.match(/\/place\/([^/]+)/);
            if (placeMatch) {
                return decodeURIComponent(placeMatch[1].replace(/\+/g, ' '));
            }
        } catch (e) {
            // Ignore parsing errors
        }
        return null;
    }

    // Clean a raw Maps place name string into a usable title
    function cleanMapsPlaceName(name) {
        if (!name) return '';
        // Decode URL encoding (e.g., %C5%8D -> ō, + -> space)
        try { name = decodeURIComponent(name.replace(/\+/g, ' ')); } catch(e) {}
        // Strip Japanese postal codes like 〒730-0029
        name = name.replace(/〒\d{3}-\d{4}\s*/g, '').trim();
        // Strip leading/trailing whitespace from parts
        // If it looks like just an address (starts with digits or contains only
        // address-like content), take first meaningful segment before a comma
        // Otherwise return as-is (it's a real business name)
        const parts = name.split(',').map(p => p.trim()).filter(Boolean);
        if (parts.length === 0) return name;
        const first = parts[0];
        // If first part starts with a digit or postal/address pattern, it's an address
        // Use the whole name but trimmed (it's probably a place with no clean name)
        if (/^\d/.test(first) || /^〒/.test(first)) {
            // No clean name available, return the first part as-is
            return first;
        }
        return first;
    }

    // Suggest tags for a Maps location using the place name + address as context
    async function suggestTagsForPlace(title, fullAddress) {
        const context = [title, fullAddress].filter(Boolean).join(' — ');
        if (!context) return;
        try {
            const resp = await fetch('/api/suggest-tags', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: 'Location: ' + context })
            });
            if (!resp.ok) return;
            const data = await resp.json();
            if (data.tags && data.tags.length > 0) {
                // Always keep 'location' as first tag
                const tags = ['location', ...data.tags.filter(t => t !== 'location')];
                bookmarkTagsInput.value = tags.join(', ');
            }
        } catch (e) {
            // Non-critical, leave default
        }
    }

    // Handle Google Maps URL: resolve short link, extract place name
    async function handleMapsUrl(url) {
        // Show preview immediately with placeholder
        bookmarkPreview.style.display = 'flex';
        bookmarkTitleInput.value = 'Resolving location...';
        bookmarkSummaryTextarea.value = '';
        bookmarkSummaryTextarea.placeholder = 'Add notes about this location...';
        bookmarkTagsInput.value = 'location';
        // Relabel summary field for locations
        const summaryLabel = bookmarkSummaryTextarea.closest('.form-group')?.querySelector('.label');
        if (summaryLabel) summaryLabel.childNodes[0].textContent = 'Description ';

        // Try local extraction first (works for full maps URLs)
        // But still fall through to server to get description + tags
        const localName = extractMapsPlaceName(url);
        if (localName) {
            bookmarkTitleInput.value = localName;
            // Still fetch enrichment for description/tags
        }

        // For short URLs (maps.app.goo.gl), resolve via server
        try {
            const resp = await fetch('/api/maps-embed?url=' + encodeURIComponent(url));
            if (!resp.ok) throw new Error('Failed to resolve');
            const data = await resp.json();

            // Use LLM-enriched data from server
            bookmarkTitleInput.value = data.placeName || 'Location';

            if (data.description) {
                bookmarkSummaryTextarea.value = data.description;
                renderSummaryPreview(data.description);
                bookmarkSummaryPreview.style.display = 'block';
                bookmarkSummaryTextarea.style.display = 'none';
                if (editSummaryBtn) editSummaryBtn.textContent = 'Edit';
            } else {
                bookmarkSummaryTextarea.style.display = 'block';
                bookmarkSummaryPreview.style.display = 'none';
                if (editSummaryBtn) editSummaryBtn.textContent = 'Preview';
                bookmarkSummaryTextarea.focus();
            }

            if (data.tags && data.tags.length > 0) {
                const tags = ['location', ...data.tags.filter(t => t !== 'location')];
                bookmarkTagsInput.value = tags.join(', ');
            }

            // Focus title for quick editing
            bookmarkTitleInput.focus();
        } catch (e) {
            bookmarkTitleInput.value = 'Location';
        }
    }

    // If a URL was shared, switch to bookmark tab and handle appropriately
    if (sharedURL) {
        switchToTab('bookmark');
        bookmarkUrlInput.value = sharedURL;
        
        if (isGoogleMapsUrl(sharedURL)) {
            // For Google Maps, resolve place name via maps-embed API
            handleMapsUrl(sharedURL);
        } else {
            // Auto-run summarize after a brief delay for other URLs
            setTimeout(() => summarizeUrl(), 100);
        }
    }

    function switchToTab(tab) {
        activeTab = tab;
        tabBtns.forEach(b => {
            b.classList.toggle('active', b.dataset.tab === tab);
        });
        tabContents.forEach(content => {
            content.classList.toggle('active', content.id === `tab-${tab}`);
        });
    }

    // Tab switching
    tabBtns.forEach(btn => {
        btn.addEventListener('click', () => switchToTab(btn.dataset.tab));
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
    summarizeBtn.addEventListener('click', () => {
        const url = bookmarkUrlInput.value.trim();
        if (isGoogleMapsUrl(url)) {
            handleMapsUrl(url);
        } else {
            summarizeUrl();
        }
    });

    // Convert Kagi bullet points to org-mode format
    function formatKeyPoints(text) {
        if (!text) return '';
        
        // Split by newlines and process each line
        const lines = text.split('\n');
        const formatted = lines.map(line => {
            line = line.trim();
            // Remove leading "- " if present and re-add as org list item
            if (line.startsWith('- ')) {
                return '- ' + line.slice(2);
            } else if (line.startsWith('• ')) {
                return '- ' + line.slice(2);
            } else if (line) {
                return '- ' + line;
            }
            return '';
        }).filter(l => l);
        
        return formatted.join('\n');
    }

    // Render summary as paragraphs in preview div
    function renderSummaryPreview(text) {
        if (!text) {
            bookmarkSummaryPreview.innerHTML = '';
            return;
        }
        
        // Remove leading "- " from each line and render as paragraphs
        const lines = text.split('\n').filter(l => l.trim());
        let html = '';
        for (const line of lines) {
            // Remove leading "- " and escape HTML
            const content = line.replace(/^-\s*/, '');
            const escaped = content
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
            html += `<p>${escaped}</p>`;
        }
        bookmarkSummaryPreview.innerHTML = html;
    }

    // Toggle between preview and edit mode for summary
    if (editSummaryBtn) {
        editSummaryBtn.addEventListener('click', () => {
            if (bookmarkSummaryTextarea.style.display === 'none') {
                // Switch to edit mode
                bookmarkSummaryTextarea.style.display = 'block';
                bookmarkSummaryPreview.style.display = 'none';
                editSummaryBtn.textContent = 'Preview';
                bookmarkSummaryTextarea.focus();
            } else {
                // Switch to preview mode
                const text = bookmarkSummaryTextarea.value;
                renderSummaryPreview(text);
                bookmarkSummaryTextarea.style.display = 'none';
                bookmarkSummaryPreview.style.display = 'block';
                editSummaryBtn.textContent = 'Edit';
            }
        });
    }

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
            
            // Use title from Kagi if available
            if (data.title) {
                bookmarkTitleInput.value = data.title;
            } else {
                // Fallback to domain name
                try {
                    const urlObj = new URL(url);
                    bookmarkTitleInput.value = urlObj.hostname.replace('www.', '');
                } catch (e) {
                    bookmarkTitleInput.value = 'Bookmark';
                }
            }
            
            // Format key points nicely
            const formattedSummary = formatKeyPoints(data.summary);
            bookmarkSummaryTextarea.value = formattedSummary;
            renderSummaryPreview(formattedSummary);

            // Suggest tags based on summary (non-blocking, ignore errors)
            if (data.summary) {
                try {
                    const tagsResp = await fetch('/api/suggest-tags', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ text: data.summary })
                    });
                    if (tagsResp.ok) {
                        const tagsData = await tagsResp.json();
                        if (tagsData.tags && tagsData.tags.length > 0) {
                            bookmarkTagsInput.value = tagsData.tags.join(', ');
                        }
                    }
                } catch (tagsErr) {
                    // Ignore tag errors, not critical
                }
            }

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
        const isLocation = isGoogleMapsUrl(url);

        // Build bookmark body in org format
        let body = `${url}\n`;
        if (summary) {
            const heading = isLocation ? '* Notes' : '* Key Points';
            body += `\n${heading}\n\n${summary}`;
        }

        // Use tags from input if available, otherwise use default
        let tags = bookmarkTagsInput.value.trim();
        if (!tags) {
            tags = isLocation ? 'location' : 'bookmark';
        }

        const resp = await fetch('/quick-capture', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: title,
                body: body,
                tags: tags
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

    // Auto-focus appropriate field
    if (sharedURL) {
        bookmarkUrlInput.focus();
    } else if (!titleInput.value.trim()) {
        titleInput.focus();
    } else {
        bodyTextarea.focus();
        bodyTextarea.selectionStart = bodyTextarea.selectionEnd = bodyTextarea.value.length;
    }
})();
