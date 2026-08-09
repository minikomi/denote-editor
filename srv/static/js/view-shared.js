// Shared view functionality - presentational only, no API calls
// Used by both main app and static published site

(function() {
    // ===================
    // Image Modal & Grid
    // ===================
    
    const modal = document.getElementById('image-modal');
    const modalContainer = document.getElementById('image-modal-container');
    const modalImgs = modalContainer ? modalContainer.querySelectorAll('.image-modal-img') : [];
    const modalCaption = document.getElementById('image-modal-caption');
    const modalClose = document.getElementById('image-modal-close');
    const modalImg = modalContainer?.querySelector('.image-modal-img') || null;
    
    if (!modal || modalImgs.length < 2) return;
    
    // Image gallery state
    let currentImages = [];  // { src, caption }
    let currentIndex = 0;
    let activeImgIndex = 0; // Which of the two img elements is active
    let savedScrollY = 0;
    
    // Group consecutive images into grids
    function groupConsecutiveImages(container) {
        if (!container) return;
        
        const children = Array.from(container.children);
        
        // Check if this is a details/fold element - if so, only process its children
        const isDetails = container.tagName === 'DETAILS';
        
        for (const child of children) {
            // Recurse into details/fold elements
            if (child.tagName === 'DETAILS') {
                groupConsecutiveImages(child);
                continue;
            }
        }
        
        // Get all image wrappers and all unwrapped/image-only-paragraph images
        // from this container only, preserving DOM order.
        const allImageElements = [];
        
        Array.from(container.children).forEach(child => {
            // Skip summary elements inside details
            if (child.tagName === 'SUMMARY') return;
            
            if (child.classList && child.classList.contains('org-image-wrapper')) {
                allImageElements.push(child);
            } else if (child.tagName === 'IMG' && child.classList && child.classList.contains('org-image')) {
                allImageElements.push(child);
            } else if (isImageOnlyParagraph(child)) {
                // Standalone org image links render as <p><img ...></p>.
                // Treat those paragraphs as image elements so consecutive links become a gallery.
                allImageElements.push(child);
            }
        });
        
        let currentGroup = [];
        
        allImageElements.forEach((el, idx) => {
            const prevEl = idx > 0 ? allImageElements[idx - 1] : null;
            
            // Check if this is consecutive with the previous element
            // (no text or other elements between them)
            if (prevEl && areConsecutive(prevEl, el)) {
                currentGroup.push(el);
            } else {
                // Finish previous group if it has >= 2 images
                if (currentGroup.length >= 2) {
                    createGrid(currentGroup);
                }
                currentGroup = [el];
            }
            
            // Handle last element
            if (idx === allImageElements.length - 1 && currentGroup.length >= 2) {
                createGrid(currentGroup);
            }
        });
        
        // Also handle images within paragraphs (legacy behavior) - only for root container
        if (container.classList && container.classList.contains('zen-view-body')) {
            const paragraphs = container.querySelectorAll('p');
            paragraphs.forEach(p => {
            const images = Array.from(p.querySelectorAll('img.org-image'));
            
            // Skip if already in a wrapper or grid
            const wrappedImages = images.filter(img => 
                !img.closest('.org-image-wrapper') && !img.closest('.org-image-grid')
            );
            
            if (wrappedImages.length >= 2) {
                const grid = document.createElement('div');
                grid.className = 'org-image-grid';
                wrappedImages.forEach(img => grid.appendChild(img));
                p.innerHTML = '';
                p.appendChild(grid);
            }
            });
        }
    }
    
    // Check if two elements are consecutive (no other content between)
    function areConsecutive(el1, el2) {
        // Get the next sibling after el1
        let next = el1.nextElementSibling;
        
        // Skip empty text nodes and comments
        while (next) {
            if (next.nodeType === Node.ELEMENT_NODE) {
                if (next === el2) return true;
                
                // Handle details/summary containers that only contain image wrappers
                if (isContainerWithOnlyImage(next)) {
                    // Continue to next sibling
                    next = next.nextElementSibling;
                    continue;
                }
                
                // If there's any other element between, they're not consecutive
                if (!isImageElement(next)) {
                    // Allow whitespace-only elements like <br> or other <p> wrappers
                    // but only if they're empty
                    if (!isEmptyElement(next)) {
                        return false;
                    }
                }
            } else if (next.nodeType === Node.TEXT_NODE) {
                if (next.textContent.trim() !== '') {
                    return false; // Non-whitespace text breaks the group
                }
            } else {
                // Comments or other node types are fine
            }
            next = next.nextSibling;
        }
        return next === el2;
    }
    
    function isImageElement(el) {
        return (el.classList && el.classList.contains('org-image-wrapper')) ||
               (el.tagName === 'IMG' && el.classList && el.classList.contains('org-image')) ||
               isImageOnlyParagraph(el);
    }
    
    function isImageOnlyParagraph(el) {
        if (!el || el.tagName !== 'P') return false;
        if (el.textContent.trim() !== '') return false;
        const children = Array.from(el.children);
        return children.length === 1 &&
            ((children[0].tagName === 'IMG' && children[0].classList.contains('org-image')) ||
             children[0].classList.contains('org-image-wrapper'));
    }
    
    function imageChildForGrid(el) {
        if (isImageOnlyParagraph(el)) return el.children[0];
        return el;
    }
    
    function isContainerWithOnlyImage(el) {
        // Check if this is a details/summary container that only has an image wrapper
        if (el.tagName === 'DETAILS') {
            const content = el.querySelector(':scope > .org-image-wrapper');
            // Also check if there's only the summary and image wrapper (no other content)
            const summary = el.querySelector(':scope > summary');
            const otherContent = Array.from(el.children).filter(child => 
                child.tagName !== 'SUMMARY' && !child.classList.contains('org-image-wrapper')
            );
            return content && otherContent.length === 0;
        }
        return false;
    }
    
    function isEmptyElement(el) {
        return el.tagName === 'P' && el.textContent.trim() === '';
    }
    
    function createGrid(elements) {
        if (elements.length < 2) return;
        
        const grid = document.createElement('div');
        grid.className = 'org-image-grid';
        
        // Insert before the first element (which may be a <p> wrapper).
        elements[0].parentNode.insertBefore(grid, elements[0]);
        
        // Move images/wrappers into the grid. If the parser produced image-only
        // paragraphs, unwrap them so existing grid CSS applies.
        elements.forEach(el => {
            const child = imageChildForGrid(el);
            grid.appendChild(child);
            if (el !== child) el.remove();
        });
        
        // Clean up empty paragraphs left behind
        const emptyPs = grid.parentNode.querySelectorAll('p:empty');
        emptyPs.forEach(p => p.remove());
    }
    
    groupConsecutiveImages(document.querySelector('.zen-view-body'));
    
    // Get all images for navigation
    const allImages = Array.from(document.querySelectorAll('.zen-view-body img.org-image'));
    
    // Create nav buttons
    const prevBtn = document.createElement('button');
    prevBtn.className = 'image-modal-nav image-modal-prev';
    prevBtn.innerHTML = '‹';
    prevBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        showPrev();
    });
    
    const nextBtn = document.createElement('button');
    nextBtn.className = 'image-modal-nav image-modal-next';
    nextBtn.innerHTML = '›';
    nextBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        showNext();
    });
    
    modal.appendChild(prevBtn);
    modal.appendChild(nextBtn);
    
    function updateCaption() {
        if (modalCaption && currentImages[currentIndex]?.caption) {
            modalCaption.textContent = currentImages[currentIndex].caption;
            modalCaption.style.display = '';
        } else if (modalCaption) {
            modalCaption.style.display = 'none';
        }
    }
    
    function updateNav() {
        prevBtn.style.display = currentImages.length > 1 ? '' : 'none';
        nextBtn.style.display = currentImages.length > 1 ? '' : 'none';
    }
    
    const preloadCache = new Map();
    let transitionToken = 0;
    let isTransitioning = false;
    
    function normalizeImageIndex(index) {
        if (currentImages.length === 0) return 0;
        if (index < 0) return currentImages.length - 1;
        if (index >= currentImages.length) return 0;
        return index;
    }
    
    function preloadImage(src) {
        if (!src) return Promise.resolve();
        if (preloadCache.has(src)) return preloadCache.get(src);
        const promise = new Promise(resolve => {
            const img = new Image();
            img.onload = async () => {
                try {
                    if (img.decode) await img.decode();
                } catch (_) {
                    // decode() may reject for already-decoded/cache edge cases; load is enough.
                }
                resolve();
            };
            img.onerror = resolve; // Don't wedge navigation on a bad image.
            img.src = src;
        });
        preloadCache.set(src, promise);
        return promise;
    }
    
    function preloadAdjacentImages() {
        if (currentImages.length < 2) return;
        preloadImage(currentImages[normalizeImageIndex(currentIndex + 1)]?.src);
        preloadImage(currentImages[normalizeImageIndex(currentIndex - 1)]?.src);
    }
    
    function showImage(index, direction = 0) {
        if (isTransitioning || currentImages.length === 0) return;
        index = normalizeImageIndex(index);
        const wasIndex = currentIndex;
        if (index === wasIndex) return;
        
        const target = currentImages[index];
        if (!target) return;
        
        isTransitioning = true;
        const token = ++transitionToken;
        const currentImg = modalImgs[activeImgIndex];
        const nextImg = modalImgs[1 - activeImgIndex];
        const incomingClass = direction > 0 ? 'slide-right' : 'slide-left';
        const outgoingClass = direction > 0 ? 'slide-left' : 'slide-right';
        
        // Clear the inactive buffer first so mobile browsers don't paint its old
        // decoded bitmap. Then start the slide immediately with the already-loaded
        // page-sized image; upgrade to full-res in the background.
        nextImg.style.transition = 'none';
        nextImg.style.visibility = 'hidden';
        nextImg.classList.remove('active', 'slide-left', 'slide-right');
        nextImg.removeAttribute('src');
        nextImg.classList.add(incomingClass);
        nextImg.offsetHeight; // Force reflow with the hidden/off-screen state.
        nextImg.src = target.previewSrc || target.src;
        nextImg.style.visibility = '';
        currentIndex = index;
        updateCaption();
        
        requestAnimationFrame(() => {
            if (token !== transitionToken || !modal.classList.contains('open')) {
                isTransitioning = false;
                return;
            }
            currentImg.classList.add(outgoingClass);
            currentImg.classList.remove('active');
            // Slide the incoming image without an opacity transition.
            nextImg.style.transition = 'transform 0.2s ease-out';
            nextImg.classList.remove('slide-left', 'slide-right');
            nextImg.classList.add('active');
            activeImgIndex = 1 - activeImgIndex;
            window.setTimeout(() => {
                currentImg.classList.remove('slide-left', 'slide-right');
                nextImg.style.transition = '';
                isTransitioning = false;
                preloadAdjacentImages();
            }, 220);
        });
        
        preloadImage(target.src).then(() => {
            if (token === transitionToken && modal.classList.contains('open') && nextImg.classList.contains('active')) {
                nextImg.src = target.src;
            }
        });
    }
    
    function showPrev() {
        showImage(currentIndex - 1, -1);
    }
    
    function showNext() {
        showImage(currentIndex + 1, 1);
    }
    
    // Helper to get full-res URL and caption for modal viewing
    function getImageData(img) {
        const url = new URL(img.src, window.location.origin);
        url.searchParams.set('full', '1');
        const caption = img.dataset.caption || '';
        return { src: url.toString(), caption };
    }

    // Handle image clicks - open modal
    allImages.forEach((img, idx) => {
        img.addEventListener('click', () => {
            // Find images in the same grid, or just this image if not in grid
            const grid = img.closest('.org-image-grid');
            if (grid) {
                const gridImages = Array.from(grid.querySelectorAll('img.org-image'));
                currentImages = gridImages.map(i => getImageData(i));
                currentIndex = gridImages.indexOf(img);
                if (currentIndex === -1) currentIndex = 0;
            } else {
                currentImages = [getImageData(img)];
                currentIndex = 0;
            }
            // Reset state
            transitionToken++;
            isTransitioning = false;
            modalImgs.forEach(m => {
                m.classList.remove('active', 'slide-left', 'slide-right');
                m.style.transition = '';
                m.style.visibility = '';
                m.removeAttribute('src');
            });
            activeImgIndex = 0;
            modalImgs[0].src = currentImages[currentIndex].src;
            modalImgs[0].classList.add('active');
            modal.classList.add('open');
            lockScroll();
            updateCaption();
            updateNav();
            preloadAdjacentImages();
        });
    });
    
    function lockScroll() {
        savedScrollY = window.scrollY;
        document.documentElement.classList.add('modal-open');
        document.documentElement.style.top = `-${savedScrollY}px`;
    }
    
    function unlockScroll() {
        document.documentElement.classList.remove('modal-open');
        document.documentElement.style.top = '';
        window.scrollTo(0, savedScrollY);
    }
    
    // Close modal
    function closeModal() {
        transitionToken++;
        isTransitioning = false;
        modal.classList.remove('open');
        unlockScroll();
        modalImgs.forEach(m => {
            m.removeAttribute('src');
            m.style.transition = '';
            m.style.visibility = '';
            m.classList.remove('active', 'slide-left', 'slide-right');
        });
        if (modalCaption) {
            modalCaption.style.display = 'none';
        }
        currentImages = [];
        currentIndex = 0;
    }
    
    if (modalClose) {
        modalClose.addEventListener('click', closeModal);
    }
    modal.addEventListener('click', (e) => {
        if (e.target === modal || e.target === modalImg) closeModal();
    });
    
    // Keyboard navigation
    document.addEventListener('keydown', (e) => {
        if (!modal.classList.contains('open')) return;
        
        if (e.key === 'Escape') {
            closeModal();
        } else if (e.key === 'ArrowLeft') {
            showPrev();
        } else if (e.key === 'ArrowRight') {
            showNext();
        }
    });
    
    // Swipe support
    let touchStartX = 0;
    let touchStartY = 0;
    let multiTouchGesture = false;
    
    modal.addEventListener('touchstart', (e) => {
        multiTouchGesture = e.touches.length > 1;
        if (e.touches.length === 1) {
            touchStartX = e.changedTouches[0].screenX;
            touchStartY = e.changedTouches[0].screenY;
        }
    }, { passive: false });
    
    modal.addEventListener('touchmove', (e) => {
        if (e.touches.length > 1) {
            multiTouchGesture = true;
            return; // Let the browser handle pinch zoom.
        }
        // Only block single-finger moves (scrolling), allow multi-touch (pinch zoom).
        e.preventDefault();
    }, { passive: false });
    
    modal.addEventListener('touchend', (e) => {
        if (multiTouchGesture) {
            if (e.touches.length === 0) multiTouchGesture = false;
            return;
        }
        const touchEndX = e.changedTouches[0].screenX;
        const touchEndY = e.changedTouches[0].screenY;
        const diffX = touchStartX - touchEndX;
        const diffY = touchStartY - touchEndY;
        
        // Horizontal swipe for navigation. Prevent native rubber-band/gesture
        // settling from adding a small vertical bounce at the end of the swipe.
        if (Math.abs(diffX) > 50 && Math.abs(diffX) > Math.abs(diffY)) {
            e.preventDefault();
            if (diffX > 0) {
                showNext(); // Swipe left = next
            } else {
                showPrev(); // Swipe right = prev
            }
        }
    }, { passive: false });
    
    // ===================
    // Heading Fold Cycling
    // ===================
    
    const cycleBtn = document.getElementById('cycle-btn');
    const folds = document.querySelectorAll('.org-fold');
    
    if (!cycleBtn) return;
    
    // Find all unique header levels in the document
    const levelSet = new Set();
    folds.forEach(fold => {
        const level = parseInt(fold.className.match(/org-fold-(\d)/)?.[1] || '1');
        levelSet.add(level);
    });
    const levels = Array.from(levelSet).sort((a, b) => a - b);
    
    // States: 0..n-1 = fold at level[i], n = all open
    // Start at the "all open" state (last state)
    let foldState = levels.length;
    let isProgrammaticChange = false;
    
    function updateFoldState() {
        isProgrammaticChange = true;
        
        if (foldState < levels.length) {
            // Fold at specific level: open levels above, close this level and below
            const foldLevel = levels[foldState];
            folds.forEach(fold => {
                const level = parseInt(fold.className.match(/org-fold-(\d)/)?.[1] || '1');
                if (level < foldLevel) {
                    fold.setAttribute('open', '');
                } else {
                    fold.removeAttribute('open');
                }
            });
        } else {
            // All open (except level 5+ which stay closed by default)
            folds.forEach(fold => {
                const level = parseInt(fold.className.match(/org-fold-(\d)/)?.[1] || '1');
                if (level >= 5) {
                    fold.removeAttribute('open');
                } else {
                    fold.setAttribute('open', '');
                }
            });
        }
        
        // Update button icon
        const isAllOpen = foldState === levels.length;
        cycleBtn.textContent = isAllOpen ? '▾' : '▸';
        if (foldState < levels.length) {
            cycleBtn.title = `H${levels[foldState]}+ collapsed`;
        } else {
            cycleBtn.title = 'All expanded';
        }
        
        setTimeout(() => { isProgrammaticChange = false; }, 0);
    }
    
    // Start with all expanded
    if (folds.length > 0) {
        updateFoldState();
        cycleBtn.style.display = '';
    } else {
        cycleBtn.style.display = 'none';
    }
    
    cycleBtn.addEventListener('click', () => {
        foldState = (foldState + 1) % (levels.length + 1);
        updateFoldState();
    });

    // Reset to first state when user manually toggles a fold
    folds.forEach(fold => {
        fold.addEventListener('toggle', () => {
            if (!isProgrammaticChange) {
                foldState = 0;
            }
        });
    });
})();