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

    // State
    let selectedTags = new Set();
    let searchQuery = '';

    // Get all notes and tags
    const noteCards = Array.from(document.querySelectorAll('.note-card'));
    const tagButtons = Array.from(document.querySelectorAll('.tag-btn'));

    // Initialize from URL
    function initFromURL() {
        const params = new URLSearchParams(window.location.search);
        const tags = params.get('tags');
        const q = params.get('q');
        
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

    // Update URL
    function updateURL() {
        const params = new URLSearchParams();
        if (selectedTags.size > 0) {
            params.set('tags', Array.from(selectedTags).join(','));
        }
        if (searchQuery) {
            params.set('q', searchQuery);
        }
        
        const newURL = params.toString() ? `?${params.toString()}` : window.location.pathname;
        history.replaceState(null, '', newURL);
    }

    // Apply filters
    function applyFilters() {
        const query = searchQuery.toLowerCase().trim();
        let visibleCount = 0;

        // Filter notes
        noteCards.forEach(card => {
            const title = (card.dataset.title || '').toLowerCase();
            const tags = (card.dataset.tags || '').toLowerCase().split(' ').filter(t => t);
            
            // Check tag filter (AND logic - must have ALL selected tags)
            let matchesTags = true;
            if (selectedTags.size > 0) {
                for (const selectedTag of selectedTags) {
                    if (!tags.includes(selectedTag.toLowerCase())) {
                        matchesTags = false;
                        break;
                    }
                }
            }
            
            // Check search query
            let matchesSearch = true;
            if (query) {
                matchesSearch = title.includes(query) || tags.some(t => t.includes(query));
            }
            
            const visible = matchesTags && matchesSearch;
            card.classList.toggle('hidden', !visible);
            if (visible) visibleCount++;
        });

        // Update note count
        notesCount.textContent = `${visibleCount} note${visibleCount !== 1 ? 's' : ''}`;

        // Show/hide empty state
        emptyState.style.display = visibleCount === 0 ? 'block' : 'none';
        notesList.style.display = visibleCount === 0 ? 'none' : 'flex';

        // Update tag buttons
        updateTagButtons();

        // Update active filters display
        updateActiveFilters();

        // Update clear buttons
        clearSearchBtn.style.display = searchQuery ? 'flex' : 'none';
        clearTagsBtn.style.display = selectedTags.size > 0 ? 'block' : 'none';

        // Update URL
        updateURL();
    }

    // Update tag button states based on visible notes
    function updateTagButtons() {
        // Count tags from visible notes only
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
            
            // Update count display
            const countSpan = btn.querySelector('.tag-count');
            if (countSpan) {
                countSpan.textContent = count;
            }
            
            // Show tag if it's active (selected) or has visible notes
            const shouldShow = isActive || count > 0;
            
            btn.classList.toggle('active', isActive);
            btn.classList.toggle('filtered-out', !shouldShow);
        });
    }

    // Update active filters display
    function updateActiveFilters() {
        if (selectedTags.size === 0) {
            activeFilters.style.display = 'none';
            return;
        }

        activeFilters.style.display = 'flex';
        filterChips.innerHTML = Array.from(selectedTags).map(tag => 
            `<span class="filter-chip">
                ${tag}
                <span class="filter-chip-remove" data-tag="${tag}">✕</span>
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
        // Clear search when selecting a tag
        if (searchQuery) {
            searchQuery = '';
            searchInput.value = '';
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

    // Event listeners
    const debouncedSearch = debounce(() => {
        searchQuery = searchInput.value;
        applyFilters();
    }, 200);

    searchInput.addEventListener('input', debouncedSearch);

    clearSearchBtn.addEventListener('click', () => {
        searchQuery = '';
        searchInput.value = '';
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
        // Focus search on /
        if (e.key === '/' && document.activeElement !== searchInput) {
            e.preventDefault();
            searchInput.focus();
        }
        // Clear on Escape
        if (e.key === 'Escape') {
            if (document.activeElement === searchInput) {
                searchInput.blur();
            }
        }
    });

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
    const fabJournal = document.getElementById('fab-journal');
    fabJournal.addEventListener('click', async () => {
        fabJournal.disabled = true;
        try {
            const resp = await fetch('/quick-journal', { method: 'POST' });
            if (!resp.ok) throw new Error('Failed to create journal');
            const data = await resp.json();
            window.location.href = `/note/${data.id}/edit?focus=end`;
        } catch (err) {
            alert('Failed to create journal entry');
            fabJournal.disabled = false;
        }
    });

    // Quick Capture Modal
    const captureModal = document.getElementById('capture-modal');
    const fabCapture = document.getElementById('fab-capture');
    const modalClose = document.getElementById('modal-close');
    const captureCancel = document.getElementById('capture-cancel');
    const captureSave = document.getElementById('capture-save');
    const captureTitle = document.getElementById('capture-title');
    const captureBody = document.getElementById('capture-body');

    function openCaptureModal() {
        captureTitle.value = '';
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

    fabCapture.addEventListener('click', openCaptureModal);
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
