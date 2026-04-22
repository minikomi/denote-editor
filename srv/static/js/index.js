(function() {
    // Elements
    const searchInput = document.getElementById('search-input');
    const clearSearchBtn = document.getElementById('clear-search');
    const tagsContainer = document.getElementById('tags-container');
    const clearTagsBtn = document.getElementById('clear-tags');
    const activeFilters = document.getElementById('active-filters');
    const filterChips = document.getElementById('filter-chips');
    const notesList = document.getElementById('notes-list');
    const notesCount = document.getElementById('notes-count');
    const emptyState = document.getElementById('empty-state');
    const resetFiltersBtn = document.getElementById('reset-filters');
    const headerMenu = document.getElementById('header-menu');
    const headerMenuBtn = document.getElementById('header-menu-btn');
    const headerMenuPanel = document.getElementById('header-menu-panel');

    // State
    let selectedTags = new Set();
    let searchQuery = '';
    let bodySearchController = null; // For canceling in-flight body searches
    let headerMenuOpen = false;

    // Get all notes and tags
    const noteCards = Array.from(document.querySelectorAll('.note-card'));
    const tagButtons = Array.from(document.querySelectorAll('.tag-btn'));

    // Template for body search result
    function createBodyResultCard(note) {
        const card = document.createElement('a');
        card.href = `/note/${note.Identifier}`;
        card.className = 'note-card body-search-result';
        card.dataset.title = note.Title;
        card.dataset.tags = (note.Tags || []).join(' ');
        card.innerHTML = `
            <div class="note-content">
                <h2 class="note-title">${escapeHtml(note.Title)}</h2>
                <div class="note-meta">
                    <span class="note-date">${escapeHtml(note.DateStr)}</span>
                    ${(note.Tags || []).map(t => `<span class="note-tag">${escapeHtml(t)}</span>`).join('')}
                </div>
                ${note.Snippet ? `<div class="note-snippet">${escapeHtml(note.Snippet)}</div>` : ''}
            </div>
        `;
        return card;
    }

    function escapeHtml(str) {
        if (!str) return '';
        return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    // Initialize from URL
    function initFromURL() {
        const params = new URLSearchParams(window.location.search);
        const q = params.get('q') || '';
        const tags = params.get('tags');

        if (tags) {
            tags.split(',').forEach(t => {
                if (t.trim()) selectedTags.add(t.trim());
            });
        }
        if (q) {
            searchQuery = q;
            searchInput.value = q;
        }

        applyFilters();
    }

    // Update URL without navigation
    function updateURL() {
        const params = new URLSearchParams();
        if (searchQuery) {
            params.set('q', searchQuery);
        }
        if (selectedTags.size > 0) {
            params.set('tags', Array.from(selectedTags).join(','));
        }
        const newURL = params.toString() ? `?${params.toString()}` : window.location.pathname;
        history.replaceState(null, '', newURL);
    }

    // Apply filters (client-side for title/tag, async for body)
    function applyFilters() {
        const query = searchQuery.toLowerCase().trim();
        const terms = query.split(/\s+/).filter(t => t);
        let visibleCount = 0;

        // Remove any previous body search results
        notesList.querySelectorAll('.body-search-result').forEach(el => el.remove());
        notesList.querySelectorAll('.body-search-divider').forEach(el => el.remove());

        // Cancel any in-flight body search
        if (bodySearchController) {
            bodySearchController.abort();
            bodySearchController = null;
        }

        // Filter notes client-side by title/tags/date
        const titleTagMatchIds = new Set();
        noteCards.forEach(card => {
            const title = (card.dataset.title || '').toLowerCase();
            const tags = (card.dataset.tags || '').toLowerCase().split(' ').filter(t => t);
            const date = (card.querySelector('.note-date')?.textContent || '').toLowerCase();
            const searchableText = title + ' ' + tags.join(' ') + ' ' + date;

            // Check tag filter (AND logic)
            let matchesTags = true;
            if (selectedTags.size > 0) {
                for (const selectedTag of selectedTags) {
                    if (!tags.includes(selectedTag.toLowerCase())) {
                        matchesTags = false;
                        break;
                    }
                }
            }

            // Check search query (all terms must match)
            let matchesSearch = true;
            if (terms.length > 0) {
                for (const term of terms) {
                    if (!searchableText.includes(term)) {
                        matchesSearch = false;
                        break;
                    }
                }
            }

            const visible = matchesTags && matchesSearch;
            card.classList.toggle('hidden', !visible);
            if (visible) {
                visibleCount++;
                // Track which notes matched title/tag for body search dedup
                const noteId = card.getAttribute('href')?.split('/').pop();
                if (noteId) titleTagMatchIds.add(noteId);
            }
        });

        // Update counts and UI
        updateCounts(visibleCount, false);
        updateTagButtons();
        updateActiveFilters();
        updateURL();

        // If there's a search query, also fetch body matches async
        if (terms.length > 0) {
            fetchBodyMatches(searchQuery, titleTagMatchIds);
        }
    }

    // Fetch body matches from server
    async function fetchBodyMatches(query, excludeIds) {
        bodySearchController = new AbortController();

        try {
            const resp = await fetch(`/api/search?q=${encodeURIComponent(query)}`, {
                signal: bodySearchController.signal
            });
            if (!resp.ok) return;

            const notes = await resp.json();

            // Filter to only body matches (not already shown) and matching tags
            const bodyMatches = notes.filter(n => {
                if (!n.Snippet || excludeIds.has(n.Identifier)) return false;
                
                // Apply tag filter
                if (selectedTags.size > 0) {
                    const noteTags = (n.Tags || []).map(t => t.toLowerCase());
                    for (const selectedTag of selectedTags) {
                        if (!noteTags.includes(selectedTag.toLowerCase())) {
                            return false;
                        }
                    }
                }
                return true;
            });

            if (bodyMatches.length > 0) {
                // Add divider
                const divider = document.createElement('div');
                divider.className = 'body-search-divider';
                divider.textContent = `${bodyMatches.length} more in body text`;
                notesList.appendChild(divider);

                // Add body match cards
                bodyMatches.forEach(note => {
                    notesList.appendChild(createBodyResultCard(note));
                });

                // Update count
                const totalVisible = notesList.querySelectorAll('.note-card:not(.hidden)').length;
                updateCounts(totalVisible, true);
            }
        } catch (err) {
            if (err.name !== 'AbortError') {
                console.error('Body search failed:', err);
            }
        }
    }

    function updateCounts(count, includesBody) {
        notesCount.textContent = `${count} note${count !== 1 ? 's' : ''}`;
        emptyState.style.display = count === 0 ? 'block' : 'none';
        notesList.style.display = count === 0 ? 'none' : 'flex';
        clearSearchBtn.style.display = searchQuery ? 'flex' : 'none';
    }

    // Update tag button states based on visible notes
    function updateTagButtons() {
        const visibleTagCounts = new Map();
        noteCards.forEach(card => {
            if (!card.classList.contains('hidden')) {
                const tags = (card.dataset.tags || '').split(' ').filter(t => t);
                tags.forEach(tag => {
                    visibleTagCounts.set(tag, (visibleTagCounts.get(tag) || 0) + 1);
                });
            }
        });

        tagButtons.forEach(btn => {
            const tag = btn.dataset.tag;
            const isActive = selectedTags.has(tag);
            const count = visibleTagCounts.get(tag) || 0;

            const countSpan = btn.querySelector('.tag-count');
            if (countSpan) {
                countSpan.textContent = count;
            }

            const shouldShow = isActive || count > 0;
            btn.classList.toggle('active', isActive);
            btn.classList.toggle('filtered-out', !shouldShow);
        });
    }

    // Update active filters display
    function updateActiveFilters() {
        clearTagsBtn.style.display = selectedTags.size > 0 ? 'block' : 'none';

        if (selectedTags.size === 0) {
            activeFilters.style.display = 'none';
            return;
        }

        activeFilters.style.display = 'flex';
        filterChips.innerHTML = Array.from(selectedTags).map(tag =>
            `<span class="filter-chip">
                ${escapeHtml(tag)}
                <span class="filter-chip-remove" data-tag="${escapeHtml(tag)}">✕</span>
            </span>`
        ).join('');
    }

    // Toggle tag selection
    function toggleTag(tag) {
        if (selectedTags.has(tag)) {
            selectedTags.delete(tag);
        } else {
            selectedTags.add(tag);
        }
        applyFilters();
    }

    // Debounce helper
    function debounce(fn, delay) {
        let timeout;
        return function(...args) {
            clearTimeout(timeout);
            timeout = setTimeout(() => fn.apply(this, args), delay);
        };
    }

    // Debounced filter
    const debouncedFilter = debounce(() => {
        applyFilters();
    }, 150);

    function setHeaderMenuOpen(open) {
        if (!headerMenuBtn || !headerMenuPanel) return;
        headerMenuOpen = open;
        headerMenuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        headerMenuPanel.hidden = !open;
    }

    // Event listeners
    searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        clearSearchBtn.style.display = searchQuery ? 'flex' : 'none';
        debouncedFilter();
    });

    searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            searchInput.blur();
        }
    });

    clearSearchBtn.addEventListener('click', () => {
        searchQuery = '';
        searchInput.value = '';
        clearSearchBtn.style.display = 'none';
        applyFilters();
        searchInput.focus();
    });

    clearTagsBtn.addEventListener('click', () => {
        selectedTags.clear();
        applyFilters();
    });

    tagsContainer.addEventListener('click', e => {
        const btn = e.target.closest('.tag-btn');
        if (btn) {
            toggleTag(btn.dataset.tag);
        }
    });

    filterChips.addEventListener('click', e => {
        if (e.target.classList.contains('filter-chip-remove')) {
            const tag = e.target.dataset.tag;
            selectedTags.delete(tag);
            applyFilters();
        }
    });

    resetFiltersBtn.addEventListener('click', () => {
        selectedTags.clear();
        searchQuery = '';
        searchInput.value = '';
        applyFilters();
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && headerMenuOpen) {
            setHeaderMenuOpen(false);
            headerMenuBtn?.focus();
            return;
        }
        if (e.key === '/' && document.activeElement !== searchInput) {
            e.preventDefault();
            searchInput.focus();
        }
    });

    if (headerMenu && headerMenuBtn && headerMenuPanel) {
        headerMenuBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            setHeaderMenuOpen(!headerMenuOpen);
        });

        document.addEventListener('click', (e) => {
            if (!headerMenuOpen) return;
            if (!headerMenu.contains(e.target)) {
                setHeaderMenuOpen(false);
            }
        });

        headerMenuPanel.addEventListener('click', () => {
            setHeaderMenuOpen(false);
        });
    }

    // Initialize
    initFromURL();

    // Edit button click handler
    notesList.addEventListener('click', e => {
        const editBtn = e.target.closest('.note-edit-btn');
        if (editBtn) {
            e.preventDefault();
            e.stopPropagation();
            window.location.href = editBtn.dataset.edit;
        }
    });

    // Quick Journal
    const menuJournalBtn = document.getElementById('menu-journal-btn');
    menuJournalBtn.addEventListener('click', async () => {
        menuJournalBtn.disabled = true;
        try {
            const resp = await fetch('/quick-journal', { method: 'POST' });
            if (!resp.ok) throw new Error('Failed to create journal');
            const data = await resp.json();
            window.location.href = `/note/${data.id}/edit?focus=end`;
        } catch (err) {
            alert('Failed to create journal entry');
            menuJournalBtn.disabled = false;
        }
    });

    // Quick Capture Modal
    const captureModal = document.getElementById('capture-modal');
    const menuCaptureBtn = document.getElementById('menu-capture-btn');
    const modalClose = document.getElementById('modal-close');
    const captureCancel = document.getElementById('capture-cancel');
    const captureSave = document.getElementById('capture-save');
    const captureTitle = document.getElementById('capture-title');
    const captureTags = document.getElementById('capture-tags');
    const captureBody = document.getElementById('capture-body');

    function openCaptureModal() {
        setHeaderMenuOpen(false);
        captureTitle.value = '';
        captureTags.value = '';
        captureBody.value = '';
        captureModal.style.display = 'flex';
        captureTitle.focus();
    }

    function closeCaptureModal() {
        captureModal.style.display = 'none';
    }

    async function saveCapture() {
        const title = captureTitle.value.trim();
        if (!title) {
            captureTitle.focus();
            return;
        }

        captureSave.disabled = true;
        try {
            const resp = await fetch('/quick-capture', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: title,
                    tags: captureTags.value,
                    body: captureBody.value
                })
            });
            if (!resp.ok) throw new Error('Failed to create capture');
            const data = await resp.json();
            closeCaptureModal();
            window.location.href = `/note/${data.id}`;
        } catch (err) {
            alert('Failed to save capture');
            captureSave.disabled = false;
        }
    }

    menuCaptureBtn.addEventListener('click', openCaptureModal);
    modalClose.addEventListener('click', closeCaptureModal);
    captureCancel.addEventListener('click', closeCaptureModal);
    captureSave.addEventListener('click', saveCapture);

    captureModal.addEventListener('click', (e) => {
        if (e.target === captureModal) closeCaptureModal();
    });

    captureTitle.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            captureBody.focus();
        }
        if (e.key === 'Escape') closeCaptureModal();
    });

    captureBody.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeCaptureModal();
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            saveCapture();
        }
    });
})();
