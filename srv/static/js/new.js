(function() {
    const titleInput = document.getElementById('title');
    const tagsInput = document.getElementById('tags');
    const tagsDropdown = document.getElementById('tags-dropdown');
    const tagsDisplay = document.getElementById('tags-display');
    const createBtn = document.getElementById('create-btn');

    // All available tags
    const allTags = DENOTE_CONFIG.allTags;
    
    // Current tags
    let tags = [];

    // Update create button state
    function updateCreateButton() {
        createBtn.disabled = !titleInput.value.trim();
    }

    titleInput.addEventListener('input', updateCreateButton);
    updateCreateButton();

    // Tags handling
    function renderTags() {
        tagsDisplay.innerHTML = tags.map(tag => 
            `<span class="tag-chip">${tag}<span class="tag-chip-remove" data-tag="${tag}">✕</span></span>`
        ).join('');
    }

    function addTag(tag) {
        tag = tag.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (tag && !tags.includes(tag)) {
            tags.push(tag);
            renderTags();
            updateTagsInput();
        }
    }

    function removeTag(tag) {
        tags = tags.filter(t => t !== tag);
        renderTags();
        updateTagsInput();
    }

    function updateTagsInput() {
        tagsInput.value = tags.join(', ') + (tags.length > 0 ? ', ' : '');
    }

    tagsDisplay.addEventListener('click', e => {
        if (e.target.classList.contains('tag-chip-remove')) {
            removeTag(e.target.dataset.tag);
        }
    });

    // Tags autocomplete
    tagsInput.addEventListener('input', showTagSuggestions);
    tagsInput.addEventListener('focus', showTagSuggestions);
    tagsInput.addEventListener('blur', () => {
        setTimeout(() => tagsDropdown.classList.remove('open'), 150);
    });

    tagsInput.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            const parts = tagsInput.value.split(',');
            const lastPart = parts[parts.length - 1].trim();
            if (lastPart) {
                addTag(lastPart);
            }
            tagsDropdown.classList.remove('open');
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (tagsDropdown.classList.contains('open')) {
                e.preventDefault();
                navigateDropdown(e.key === 'ArrowDown' ? 1 : -1);
            }
        }
    });

    function showTagSuggestions() {
        const parts = tagsInput.value.split(',');
        const currentPart = parts[parts.length - 1].trim().toLowerCase();

        const suggestions = allTags.filter(tag => {
            const lower = tag.toLowerCase();
            return !tags.includes(lower) && 
                   (currentPart === '' || lower.includes(currentPart));
        }).slice(0, 8);

        if (suggestions.length === 0) {
            tagsDropdown.classList.remove('open');
            return;
        }

        tagsDropdown.innerHTML = suggestions.map((tag, i) => 
            `<div class="tags-dropdown-item${i === 0 ? ' selected' : ''}" data-tag="${tag}">${tag}</div>`
        ).join('');

        tagsDropdown.querySelectorAll('.tags-dropdown-item').forEach(item => {
            item.addEventListener('mousedown', e => {
                e.preventDefault();
                addTag(item.dataset.tag);
                tagsDropdown.classList.remove('open');
            });
        });

        tagsDropdown.classList.add('open');
    }

    function navigateDropdown(dir) {
        const items = tagsDropdown.querySelectorAll('.tags-dropdown-item');
        const selected = tagsDropdown.querySelector('.selected');
        let idx = Array.from(items).indexOf(selected);
        
        idx = Math.max(0, Math.min(items.length - 1, idx + dir));
        items.forEach((it, i) => it.classList.toggle('selected', i === idx));
        
        if (items[idx]) {
            items[idx].scrollIntoView({ block: 'nearest' });
        }
    }

    // Create note
    createBtn.addEventListener('click', createNote);

    // Ctrl+Enter to create
    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            createNote();
        }
    });

    async function createNote() {
        const title = titleInput.value.trim();
        if (!title) {
            titleInput.focus();
            return;
        }

        createBtn.disabled = true;
        createBtn.textContent = 'Creating...';

        try {
            const resp = await fetch('/new', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: title,
                    tags: tags.join(', '),
                    body: ''
                })
            });

            if (resp.ok) {
                const data = await resp.json();
                window.location.href = `/note/${data.id}/edit`;
            } else {
                const error = await resp.text();
                alert('Failed to create note: ' + error);
                createBtn.disabled = false;
                createBtn.textContent = 'Create';
            }
        } catch (err) {
            alert('Failed to create note: ' + err.message);
            createBtn.disabled = false;
            createBtn.textContent = 'Create';
        }
    }

    // Focus title on load
    titleInput.focus();
})();
