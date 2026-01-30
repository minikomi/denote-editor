const allTags = DENOTE_CONFIG.allTags;
let selectedTags = ['refile']; // Default tag for captures

const titleEl = document.getElementById('title');
const tagsInput = document.getElementById('tags-input');
const tagsDropdown = document.getElementById('tags-dropdown');
const selectedTagsEl = document.getElementById('selected-tags');
const bodyEl = document.getElementById('body');
const saveBtn = document.getElementById('save-btn');

renderTags();

function renderTags() {
    selectedTagsEl.innerHTML = selectedTags.map(tag =>
        `<span class="tag-chip">${tag}<span class="tag-chip-remove" data-tag="${tag}">✕</span></span>`
    ).join('');
}

function addTag(tag) {
    tag = tag.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (tag && !selectedTags.includes(tag)) {
        selectedTags.push(tag);
        renderTags();
    }
    tagsInput.value = '';
    tagsDropdown.classList.remove('open');
}

function removeTag(tag) {
    selectedTags = selectedTags.filter(t => t !== tag);
    renderTags();
}

selectedTagsEl.addEventListener('click', e => {
    if (e.target.classList.contains('tag-chip-remove')) {
        removeTag(e.target.dataset.tag);
    }
});

tagsInput.addEventListener('input', showSuggestions);
tagsInput.addEventListener('focus', showSuggestions);
tagsInput.addEventListener('blur', () => {
    setTimeout(() => tagsDropdown.classList.remove('open'), 150);
});

tagsInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
        e.preventDefault();
        const val = tagsInput.value.trim();
        if (val) addTag(val);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (tagsDropdown.classList.contains('open')) {
            e.preventDefault();
            navigateDropdown(e.key === 'ArrowDown' ? 1 : -1);
        }
    }
});

function showSuggestions() {
    const query = tagsInput.value.toLowerCase().trim();
    const suggestions = allTags.filter(tag =>
        !selectedTags.includes(tag) &&
        (query === '' || tag.toLowerCase().includes(query))
    ).slice(0, 8);
    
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
    if (items[idx]) items[idx].scrollIntoView({ block: 'nearest' });
}

saveBtn.onclick = save;
document.onkeydown = e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') save();
};

async function save() {
    const title = titleEl.value.trim();
    if (!title) { titleEl.focus(); return; }
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
    try {
        const resp = await fetch('/quick-capture', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                title,
                tags: selectedTags.join(', '),
                body: bodyEl.value
            })
        });
        if (resp.ok) {
            const data = await resp.json();
            window.location.href = '/note/' + data.id;
        } else {
            alert('Failed to save');
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save';
        }
    } catch(e) {
        alert('Error: ' + e.message);
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save';
    }
}
