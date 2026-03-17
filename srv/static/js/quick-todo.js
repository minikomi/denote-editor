// Quick Todo Entry Page

const STATE = {
    mode: 'voice', // 'text' or 'voice' (default to voice)
    isRecording: false,
    mediaRecorder: null,
    audioChunks: [],
    transcript: '',
    processedOrg: '',
    startTime: null,
    timerInterval: null
};

// DOM Elements
const textModeBtn = document.getElementById('text-mode-btn');
const voiceModeBtn = document.getElementById('voice-mode-btn');
const textInputContainer = document.getElementById('text-input-container');
const voiceInputContainer = document.getElementById('voice-input-container');
const todoText = document.getElementById('todo-text');
const recordBtn = document.getElementById('record-btn');
const timerDisplay = document.getElementById('timer');
const playbackSection = document.getElementById('playback-section');
const audioPlayback = document.getElementById('audio-playback');
const rerecordBtn = document.getElementById('rerecord-btn');
const transcriptDisplay = document.getElementById('transcript-display');
const transcriptText = document.getElementById('transcript-text');
const previewSection = document.getElementById('preview-section');
const previewContent = document.getElementById('preview-content');
const processBtn = document.getElementById('process-btn');
const addBtn = document.getElementById('add-btn');
const loading = document.getElementById('loading');
const loadingText = document.getElementById('loading-text');

// Initialize with voice mode active
document.addEventListener('DOMContentLoaded', () => {
    setMode('voice');
});

// Mode Toggle
textModeBtn.addEventListener('click', () => setMode('text'));
voiceModeBtn.addEventListener('click', () => setMode('voice'));

function setMode(mode) {
    STATE.mode = mode;
    textModeBtn.classList.toggle('active', mode === 'text');
    voiceModeBtn.classList.toggle('active', mode === 'voice');
    textInputContainer.classList.toggle('hidden', mode !== 'text');
    voiceInputContainer.classList.toggle('hidden', mode !== 'voice');
    updateButtonStates();
}

// Recording Controls - using pointerdown for better response
recordBtn.addEventListener('pointerdown', async (e) => {
    e.preventDefault();
    if (STATE.isRecording) {
        stopRecording();
    } else {
        await startRecording();
    }
});

async function startRecording() {
    if (STATE.isRecording) return;
    
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        STATE.mediaRecorder = new MediaRecorder(stream);
        STATE.audioChunks = [];

        STATE.mediaRecorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) {
                STATE.audioChunks.push(e.data);
            }
        };

        STATE.mediaRecorder.onstop = async () => {
            const audioBlob = new Blob(STATE.audioChunks, { type: 'audio/webm' });
            await handleRecordingComplete(audioBlob);
            
            // Stop all audio tracks
            stream.getTracks().forEach(track => track.stop());
        };

        STATE.mediaRecorder.start();
        STATE.isRecording = true;
        recordBtn.classList.add('recording');
        recordBtn.querySelector('.record-text').textContent = 'Recording...';
        
        // Start timer
        STATE.startTime = Date.now();
        STATE.timerInterval = setInterval(updateTimer, 100);
        
    } catch (err) {
        console.error('Microphone access denied:', err);
        alert('Microphone access is required for voice input.');
    }
}

function stopRecording() {
    if (!STATE.isRecording || !STATE.mediaRecorder) return;
    
    STATE.isRecording = false;
    recordBtn.classList.remove('recording');
    recordBtn.querySelector('.record-text').textContent = 'Tap to Record';
    clearInterval(STATE.timerInterval);
    
    // Stop recorder
    try {
        STATE.mediaRecorder.stop();
    } catch (e) {
        console.error('Error stopping recorder:', e);
    }
}

function updateTimer() {
    const elapsed = Date.now() - STATE.startTime;
    const seconds = Math.floor(elapsed / 1000);
    const mins = Math.floor(seconds / 60).toString().padStart(2, '0');
    const secs = (seconds % 60).toString().padStart(2, '0');
    timerDisplay.textContent = `${mins}:${secs}`;
}

async function handleRecordingComplete(audioBlob) {
    const audioUrl = URL.createObjectURL(audioBlob);
    audioPlayback.src = audioUrl;
    document.getElementById('record-section').classList.add('hidden');
    playbackSection.classList.remove('hidden');
    
    // Transcribe
    showLoading('Transcribing...');
    try {
        const formData = new FormData();
        formData.append('audio', audioBlob, 'recording.webm');
        
        const response = await fetch('/api/transcribe', {
            method: 'POST',
            body: formData
        });
        
        if (!response.ok) {
            throw new Error('Transcription failed');
        }
        
        const result = await response.json();
        STATE.transcript = result.transcript;
        transcriptText.textContent = STATE.transcript;
        transcriptDisplay.classList.remove('hidden');
        updateButtonStates();
        
        // Auto-process with AI after transcription
        await processWithAI(STATE.transcript);
    } catch (err) {
        console.error('Transcription error:', err);
        alert('Failed to transcribe audio. Please try again.');
    } finally {
        hideLoading();
    }
}

async function processWithAI(text) {
    if (!text) return;
    
    showLoading('Processing with AI...');
    
    try {
        const response = await fetch('/api/process-todo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: text })
        });
        
        if (!response.ok) {
            throw new Error('Processing failed');
        }
        
        const result = await response.json();
        STATE.processedOrg = result.orgContent;
        
        // Show preview
        previewContent.innerHTML = highlightOrgMode(STATE.processedOrg);
        previewSection.classList.remove('hidden');
        updateButtonStates();
    } catch (err) {
        console.error('Processing error:', err);
        // Don't alert here since this runs automatically
        console.warn('AI processing failed, you can try again with the Process button');
    } finally {
        hideLoading();
    }
}

rerecordBtn.addEventListener('click', () => {
    resetRecording();
});

function resetRecording() {
    STATE.transcript = '';
    STATE.processedOrg = '';
    transcriptDisplay.classList.add('hidden');
    playbackSection.classList.add('hidden');
    document.getElementById('record-section').classList.remove('hidden');
    previewSection.classList.add('hidden');
    updateButtonStates();
}

// Process Button (manual trigger for text mode or retry)
processBtn.addEventListener('click', async () => {
    const text = STATE.mode === 'voice' ? STATE.transcript : todoText.value.trim();
    if (!text) return;
    
    showLoading('Processing with AI...');
    
    try {
        const response = await fetch('/api/process-todo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: text })
        });
        
        if (!response.ok) {
            throw new Error('Processing failed');
        }
        
        const result = await response.json();
        STATE.processedOrg = result.orgContent;
        
        // Show preview
        previewContent.innerHTML = highlightOrgMode(STATE.processedOrg);
        previewSection.classList.remove('hidden');
        updateButtonStates();
    } catch (err) {
        console.error('Processing error:', err);
        alert('Failed to process todo. Please try again.');
    } finally {
        hideLoading();
    }
});

// Add Button
addBtn.addEventListener('click', async () => {
    const orgContent = STATE.processedOrg;
    if (!orgContent) return;
    
    showLoading('Adding to todo list...');
    
    try {
        const response = await fetch(`/note/${TODO_NOTE_ID}/append`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                content: orgContent
            })
        });
        
        if (!response.ok) {
            throw new Error('Failed to save');
        }
        
        // Success
        alert('Todo added successfully!');
        resetForm();
    } catch (err) {
        console.error('Save error:', err);
        alert('Failed to save todo. Please try again.');
    } finally {
        hideLoading();
    }
});

function resetForm() {
    todoText.value = '';
    resetRecording();
    STATE.processedOrg = '';
    previewSection.classList.add('hidden');
    updateButtonStates();
}

function updateButtonStates() {
    const hasText = STATE.mode === 'text' 
        ? todoText.value.trim().length > 0 
        : STATE.transcript.length > 0;
    
    const hasProcessed = STATE.processedOrg.length > 0;
    
    processBtn.disabled = !hasText;
    addBtn.disabled = !hasProcessed;
}

// Text input listener
todoText.addEventListener('input', updateButtonStates);

function showLoading(text) {
    loadingText.textContent = text;
    loading.classList.remove('hidden');
}

function hideLoading() {
    loading.classList.add('hidden');
}

function highlightOrgMode(orgText) {
    return orgText
        .replace(/^(\*+)\s+(TODO|DOING|DONE)/gm, '<span class="todo-keyword">$1 $2</span>')
        .replace(/^(\s*)SCHEDULED:.*$/gm, '<span class="schedule-line">$&</span>')
        .replace(/^(\s*)DEADLINE:.*$/gm, '<span class="schedule-line">$&</span>');
}
