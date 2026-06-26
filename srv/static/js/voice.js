// Voice Note Recording and Transcription

let mediaRecorder = null;
let audioChunks = [];
let audioBlob = null;
let audioUrl = null;
let timerInterval = null;
let startTime = null;
let selectedTags = [];
let uploadedAudioPath = null;

// DOM Elements
const recordBtn = document.getElementById('record-btn');
const recordText = recordBtn.querySelector('.record-text');
const recordingStatus = document.getElementById('recording-status');
const timerEl = document.getElementById('timer');
const recordSection = document.getElementById('record-section');
const playbackSection = document.getElementById('playback-section');
const processingSection = document.getElementById('processing-section');
const resultSection = document.getElementById('result-section');
const audioPlayback = document.getElementById('audio-playback');
const rerecordBtn = document.getElementById('rerecord-btn');
const saveBtn = document.getElementById('save-btn');
const processingStatus = document.getElementById('processing-status');
const titleInput = document.getElementById('title-input');
const transcriptBox = document.getElementById('transcript');
const summaryInput = document.getElementById('summary');
const tagsInput = document.getElementById('tags-input');
const tagsDropdown = document.getElementById('tags-dropdown');
const selectedTagsEl = document.getElementById('selected-tags');
const resummarizeBtn = document.getElementById('resummarize-btn');
const embedAudioCheckbox = document.getElementById('embed-audio');
const isJournalMode = DENOTE_CONFIG.mode === 'journal';

// Initialize
recordBtn.addEventListener('click', toggleRecording);
rerecordBtn.addEventListener('click', resetToRecording);
saveBtn.addEventListener('click', isJournalMode ? saveJournalEntry : saveNote);
resummarizeBtn.addEventListener('click', resummarize);

// Tags handling
if (tagsInput) {
    setupTagsInput();
}

async function toggleRecording() {
    if (mediaRecorder && mediaRecorder.state === 'recording') {
        stopRecording();
    } else {
        await startRecording();
    }
}

async function startRecording() {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        
        // Try to use webm with compression, fall back to mp4 or default
        let mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') 
            ? 'audio/webm;codecs=opus' 
            : (MediaRecorder.isTypeSupported('audio/webm') 
                ? 'audio/webm' 
                : 'audio/mp4');
        
        // Set low bitrate for voice (24kbps - good quality, small files)
        const options = { 
            mimeType,
            audioBitsPerSecond: 24000  // ~50KB per minute, ~750KB for 90 seconds
        };
        
        mediaRecorder = new MediaRecorder(stream, options);
        audioChunks = [];
        
        mediaRecorder.ondataavailable = (e) => {
            if (e.data.size > 0) {
                audioChunks.push(e.data);
            }
        };
        
        mediaRecorder.onstop = () => {
            stream.getTracks().forEach(track => track.stop());
            audioBlob = new Blob(audioChunks, { type: mimeType });
            audioUrl = URL.createObjectURL(audioBlob);
            showPlayback();
        };
        
        mediaRecorder.start(); // Let browser manage chunking efficiently
        
        recordBtn.classList.add('recording');
        recordText.textContent = 'Tap to Stop';
        recordingStatus.textContent = 'Recording...';
        
        startTime = Date.now();
        timerInterval = setInterval(updateTimer, 100);
        
    } catch (err) {
        console.error('Failed to start recording:', err);
        recordingStatus.textContent = 'Error: ' + err.message;
    }
}

function stopRecording() {
    if (mediaRecorder && mediaRecorder.state === 'recording') {
        mediaRecorder.stop();
        clearInterval(timerInterval);
        recordBtn.classList.remove('recording');
        recordText.textContent = 'Tap to Record';
        recordingStatus.textContent = '';
    }
}

function updateTimer() {
    const elapsed = Date.now() - startTime;
    const seconds = Math.floor(elapsed / 1000);
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    timerEl.textContent = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

function showPlayback() {
    recordSection.classList.add('hidden');
    playbackSection.classList.remove('hidden');
    audioPlayback.src = audioUrl;
    
    // Auto-process after short delay
    setTimeout(processAudio, 500);
}

function resetToRecording() {
    playbackSection.classList.add('hidden');
    processingSection.classList.add('hidden');
    resultSection.classList.add('hidden');
    recordSection.classList.remove('hidden');
    
    timerEl.textContent = '00:00';
    saveBtn.disabled = true;
    uploadedAudioPath = null;
    
    if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
        audioUrl = null;
    }
}

async function processAudio() {
    playbackSection.classList.add('hidden');
    processingSection.classList.remove('hidden');
    
    // Warn if file is too large for transcription (OpenRouter limit ~25MB)
    const audioSizeMB = audioBlob.size / (1024 * 1024);
    if (audioSizeMB > 25) {
        if (!confirm(`Recording is ${audioSizeMB.toFixed(1)}MB. Transcription may fail or be slow. Continue anyway?`)) {
            // Cancel and go back to playback
            processingSection.classList.add('hidden');
            playbackSection.classList.remove('hidden');
            return;
        }
    }

    try {
        // Step 1: Upload audio
        processingStatus.textContent = 'Uploading audio...';
        const uploadResult = await uploadAudio();
        uploadedAudioPath = uploadResult.path;
        
        // Step 2: Transcribe
        processingStatus.textContent = 'Transcribing...';
        const transcript = await transcribeAudio();
        transcriptBox.textContent = transcript;
        
        // Step 3: Summarize
        processingStatus.textContent = 'Summarizing...';
        const summary = await summarizeText(transcript);
        summaryInput.value = summary;
        
        // Step 4: Suggest title/tags
        processingStatus.textContent = isJournalMode ? 'Generating heading...' : 'Generating title...';
        const suggestions = await suggestTitleTags(transcript);
        titleInput.value = suggestions.title || '';
        if (!isJournalMode && suggestions.tags) {
            selectedTags = suggestions.tags;
            renderSelectedTags();
        }

        if (isJournalMode) {
            processingStatus.textContent = 'Saving to journal...';
            await saveJournalEntry();
            return;
        }
        
        // Show results
        processingSection.classList.add('hidden');
        resultSection.classList.remove('hidden');
        saveBtn.disabled = false;
        
    } catch (err) {
        console.error('Processing failed:', err);
        processingStatus.textContent = 'Error: ' + err.message;
        
        // Show retry button after error
        setTimeout(() => {
            processingSection.classList.add('hidden');
            playbackSection.classList.remove('hidden');
        }, 2000);
    }
}

async function uploadAudio() {
    const sizeMB = (audioBlob.size / (1024 * 1024)).toFixed(2);
    console.log('Uploading audio:', { size: sizeMB + 'MB', type: audioBlob.type });
    
    const formData = new FormData();
    const ext = audioBlob.type.includes('webm') ? 'webm' : 'm4a';
    formData.append('audio', audioBlob, `recording.${ext}`);
    
    const resp = await fetch('/api/upload-audio', {
        method: 'POST',
        body: formData
    });

    if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`Upload failed (${sizeMB}MB): ` + errText);
    }

    return resp.json();
}

async function transcribeAudio() {
    const sizeMB = (audioBlob.size / (1024 * 1024)).toFixed(2);
    console.log('Transcribing audio:', { size: sizeMB + 'MB' });
    
    const formData = new FormData();
    formData.append('audio', audioBlob);
    
    // Add timeout for transcription
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60000); // 60 second timeout
    
    try {
        const resp = await fetch('/api/transcribe', {
            method: 'POST',
            body: formData,
            signal: controller.signal
        });
        
        clearTimeout(timeoutId);
        
        if (!resp.ok) {
            const err = await resp.text();
            throw new Error(`Transcription failed (${sizeMB}MB): ` + err);
        }
        
        const data = await resp.json();
        return data.transcript;
    } catch (err) {
        clearTimeout(timeoutId);
        throw err;
    }
}

async function summarizeText(text) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60000); // 60 second timeout
    
    try {
        const resp = await fetch('/api/summarize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
            signal: controller.signal
        });
        
        clearTimeout(timeoutId);
        
        if (!resp.ok) {
            const err = await resp.text();
            throw new Error(err);
        }
        
        const data = await resp.json();
        return data.summary;
    } catch (err) {
        clearTimeout(timeoutId);
        throw err;
    }
}

async function suggestTitleTags(text) {
    // Add timeout to avoid hanging
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000); // 30 second timeout
    
    try {
        const resp = await fetch('/api/suggest-title-tags', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
            signal: controller.signal
        });
        
        clearTimeout(timeoutId);
        
        if (!resp.ok) {
            // Non-fatal, just return empty
            return { title: '', tags: [] };
        }
        
        return resp.json();
    } catch (err) {
        clearTimeout(timeoutId);
        // Non-fatal, just return empty
        console.warn('suggestTitleTags failed:', err.message);
        return { title: '', tags: [] };
    }
}

async function resummarize() {
    const text = transcriptBox.textContent;
    if (!text) return;
    
    resummarizeBtn.disabled = true;
    resummarizeBtn.textContent = '...';
    
    try {
        const summary = await summarizeText(text);
        summaryInput.value = summary;
    } catch (err) {
        alert('Failed to resummarize: ' + err.message);
    } finally {
        resummarizeBtn.disabled = false;
        resummarizeBtn.textContent = '↻ Redo';
    }
}

async function saveNote() {
    const title = titleInput.value.trim();
    const summary = summaryInput.value.trim();
    const transcript = transcriptBox.textContent.trim();
    const embedAudio = embedAudioCheckbox.checked;
    
    if (!title) {
        alert('Please enter a title');
        titleInput.focus();
        return;
    }
    
    if (!summary) {
        alert('Please enter some content');
        summaryInput.focus();
        return;
    }
    
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
    
    try {
        // Build note body
        let body = summary;
        
        // Add audio embed if requested
        if (embedAudio && uploadedAudioPath) {
            body = `[[file:${uploadedAudioPath}]]\n\n${body}`;
        }
        
        // Add transcript as collapsed section
        body += `\n\n* Transcript\n${transcript}`;
        
        const resp = await fetch('/new', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: title,
                tags: selectedTags.join(','),
                body: body
            })
        });
        
        if (resp.redirected) {
            window.location.href = resp.url;
        } else if (resp.ok) {
            window.location.href = '/';
        } else {
            throw new Error('Save failed');
        }
        
    } catch (err) {
        alert('Failed to save: ' + err.message);
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save';
    }
}

async function saveJournalEntry() {
    const heading = titleInput.value.trim();
    const body = summaryInput.value.trim();
    const transcript = transcriptBox.textContent.trim();
    const embedAudio = embedAudioCheckbox.checked;

    if (!heading) {
        alert('Please enter a heading');
        titleInput.focus();
        return;
    }

    if (!body) {
        alert('Please enter some content');
        summaryInput.focus();
        return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    try {
        const resp = await fetch('/api/voice-journal-add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                heading,
                body,
                transcript,
                audio: embedAudio ? uploadedAudioPath : ''
            })
        });

        if (!resp.ok) {
            throw new Error(await resp.text() || 'Save failed');
        }

        const data = await resp.json();
        window.location.href = `/note/${data.id}`;
    } catch (err) {
        alert('Failed to save: ' + err.message);
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save';
    }
}

// Tags input handling
function setupTagsInput() {
    const allTags = DENOTE_CONFIG.allTags || [];
    
    tagsInput.addEventListener('focus', () => showTagsDropdown());
    tagsInput.addEventListener('input', () => showTagsDropdown());
    tagsInput.addEventListener('blur', () => {
        setTimeout(() => tagsDropdown.classList.remove('show'), 200);
    });
    
    tagsInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            const val = tagsInput.value.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
            if (val && !selectedTags.includes(val)) {
                selectedTags.push(val);
                renderSelectedTags();
            }
            tagsInput.value = '';
            tagsDropdown.classList.remove('show');
        }
    });
    
    function showTagsDropdown() {
        const query = tagsInput.value.toLowerCase();
        const filtered = allTags.filter(t => 
            t.toLowerCase().includes(query) && !selectedTags.includes(t)
        ).slice(0, 10);
        
        if (filtered.length === 0) {
            tagsDropdown.classList.remove('show');
            return;
        }
        
        tagsDropdown.innerHTML = filtered.map(t => 
            `<div class="tag-option" data-tag="${t}">${t}</div>`
        ).join('');
        
        tagsDropdown.querySelectorAll('.tag-option').forEach(opt => {
            opt.addEventListener('mousedown', (e) => {
                e.preventDefault();
                const tag = opt.dataset.tag;
                if (!selectedTags.includes(tag)) {
                    selectedTags.push(tag);
                    renderSelectedTags();
                }
                tagsInput.value = '';
                tagsDropdown.classList.remove('show');
            });
        });
        
        tagsDropdown.classList.add('show');
    }
}

function renderSelectedTags() {
    if (!selectedTagsEl) return;

    selectedTagsEl.innerHTML = selectedTags.map(t => 
        `<span class="tag">${t}<span class="remove-tag" data-tag="${t}">×</span></span>`
    ).join('');
    
    selectedTagsEl.querySelectorAll('.remove-tag').forEach(btn => {
        btn.addEventListener('click', () => {
            const tag = btn.dataset.tag;
            selectedTags = selectedTags.filter(t => t !== tag);
            renderSelectedTags();
        });
    });
}
