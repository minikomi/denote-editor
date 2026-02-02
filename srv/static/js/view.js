(function() {
    // Heading fold cycling
    const cycleBtn = document.getElementById('cycle-btn');
    const folds = document.querySelectorAll('.org-fold');
    
    // States: 0 = all closed, 1 = level 2 open, 2 = all open
    let foldState = 1; // Start with level 2 open, level 3+ folded
    
    function updateFoldState() {
        folds.forEach(fold => {
            const level = parseInt(fold.className.match(/org-fold-(\d)/)?.[1] || '2');
            if (foldState === 0) {
                // All closed
                fold.removeAttribute('open');
            } else if (foldState === 1) {
                // Only top-level (level 2) open
                if (level === 2) {
                    fold.setAttribute('open', '');
                } else {
                    fold.removeAttribute('open');
                }
            } else {
                // All open
                fold.setAttribute('open', '');
            }
        });
        
        // Update button icon
        const icons = ['▸', '▾', '▾'];
        cycleBtn.textContent = icons[foldState];
        cycleBtn.title = ['All collapsed', 'Top-level open', 'All expanded'][foldState];
    }
    
    // Start with all closed (state 0)
    if (folds.length > 0) {
        updateFoldState();
        cycleBtn.style.display = '';
    } else {
        cycleBtn.style.display = 'none';
    }
    
    cycleBtn.addEventListener('click', () => {
        foldState = (foldState + 1) % 3;
        updateFoldState();
    });

    // Load embedded maps
    document.querySelectorAll('.maps-embed[data-maps-url]').forEach(async (embed) => {
        const mapsUrl = embed.dataset.mapsUrl;
        const container = embed.querySelector('.maps-iframe-container');
        
        try {
            const resp = await fetch('/api/maps-embed?url=' + encodeURIComponent(mapsUrl));
            if (!resp.ok) throw new Error('Failed to resolve map URL');
            const data = await resp.json();
            
            const iframe = document.createElement('iframe');
            iframe.src = data.embedUrl;
            iframe.loading = 'lazy';
            iframe.referrerPolicy = 'no-referrer-when-downgrade';
            iframe.allowFullscreen = true;
            
            container.innerHTML = '';
            container.appendChild(iframe);
        } catch (err) {
            console.error('Failed to load map:', err);
            container.innerHTML = '<div class="maps-loading">Failed to load map</div>';
        }
    });
})();
