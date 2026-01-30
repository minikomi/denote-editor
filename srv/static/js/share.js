(function() {
    const titleInput = document.getElementById('title');
    const bodyTextarea = document.getElementById('body');
    const saveBtn = document.getElementById('save-btn');

    // Image paths from server
    const imagePaths = DENOTE_CONFIG.imagePaths;

    saveBtn.addEventListener('click', saveNote);

    // Ctrl+Enter to save
    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            saveNote();
        }
    });

    async function saveNote() {
        let title = titleInput.value.trim();
        if (!title) {
            title = 'Shared note';
        }

        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';

        // Build body with images
        let body = bodyTextarea.value.trim();
        if (imagePaths && imagePaths.length > 0) {
            const imageLinks = imagePaths.map(p => `[[file:${p}]]`).join('\n');
            body = body ? body + '\n\n' + imageLinks : imageLinks;
        }

        try {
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
                alert('Failed to save: ' + error);
                saveBtn.disabled = false;
                saveBtn.textContent = 'Save';
            }
        } catch (err) {
            alert('Failed to save: ' + err.message);
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save';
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
