let nextChunkId = 1;

const state = {
    chunks: [],
    saving: false,
};

const dateInput = document.getElementById("entry-date");
const chunksContainer = document.getElementById("chunks-container");
const chunkTemplate = document.getElementById("chunk-template");
const addChunkBtn = document.getElementById("add-chunk-btn");
const addBtn = document.getElementById("add-btn");

init();

function init() {
    dateInput.value = toLocalISODate(new Date());
    dateInput.addEventListener("change", updateUI);
    addChunkBtn.addEventListener("click", addChunk);
    addBtn.addEventListener("click", saveAllChunks);
    addChunk();
    updateUI();
}

function toLocalISODate(date) {
    const tzOffset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - tzOffset).toISOString().slice(0, 10);
}

function createChunkState() {
    return {
        id: nextChunkId++,
        photos: [],
        audioBlob: null,
        audioPath: "",
        audioPreviewUrl: "",
        transcript: "",
        heading: "",
        time: "",
        mediaRecorder: null,
        audioChunks: [],
        timerInterval: null,
        recordingStart: 0,
        isTranscribing: false,
    };
}

function getChunkById(id) {
    return state.chunks.find((c) => c.id === id);
}

function updateChunkTitles() {
    const cards = chunksContainer.querySelectorAll(".chunk-card");
    cards.forEach((card, index) => {
        const titleEl = card.querySelector(".chunk-title");
        if (titleEl) titleEl.textContent = `Chunk ${index + 1}`;
    });
}

function addChunk() {
    const chunk = createChunkState();
    state.chunks.push(chunk);

    const fragment = chunkTemplate.content.cloneNode(true);
    const card = fragment.querySelector(".chunk-card");
    card.dataset.chunkId = String(chunk.id);

    const removeBtn = fragment.querySelector(".chunk-remove-btn");
    const timeInput = fragment.querySelector(".time-input");
    const photoLabel = fragment.querySelector(".chunk-photo-label");
    const photoInput = fragment.querySelector(".chunk-photo-input");
    const photosEmpty = fragment.querySelector(".chunk-photos-empty");
    const photosGrid = fragment.querySelector(".chunk-photos-grid");
    const recordBtn = fragment.querySelector(".chunk-record-btn");
    const recordText = fragment.querySelector(".chunk-record-text");
    const recordingStatus = fragment.querySelector(".chunk-recording-status");
    const timerEl = fragment.querySelector(".chunk-timer");
    const audioPlayback = fragment.querySelector(".chunk-audio-playback");
    const headingInput = fragment.querySelector(".chunk-heading-input");
    const transcriptInput = fragment.querySelector(".chunk-transcript-input");

    photoLabel.addEventListener("click", () => photoInput.click());

    removeBtn.addEventListener("click", () => {
        if (state.chunks.length === 1) {
            alert("At least one chunk is required.");
            return;
        }
        if (chunk.audioPreviewUrl) {
            URL.revokeObjectURL(chunk.audioPreviewUrl);
            chunk.audioPreviewUrl = "";
        }
        chunk.photos.forEach((p) => {
            if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
        });
        state.chunks = state.chunks.filter((c) => c.id !== chunk.id);
        card.remove();
        updateChunkTitles();
        updateUI();
    });

    timeInput.addEventListener("input", () => {
        chunk.time = timeInput.value;
        updateUI();
    });

    photoInput.addEventListener("change", (event) => {
        const files = Array.from(event.target.files || []);
        for (const file of files) {
            if (!file.type.startsWith("image/")) continue;
            chunk.photos.push({ file, previewUrl: URL.createObjectURL(file) });
        }
        photoInput.value = "";
        renderChunkPhotos(chunk, photosEmpty, photosGrid);
        updateUI();
    });

    recordBtn.addEventListener("click", async () => {
        if (chunk.isTranscribing) return;
        if (chunk.mediaRecorder && chunk.mediaRecorder.state === "recording") {
            stopChunkRecording(chunk, recordBtn, recordText);
            return;
        }
        await startChunkRecording(chunk, {
            recordBtn,
            recordText,
            recordingStatus,
            timerEl,
            audioPlayback,
            transcriptInput,
            headingInput,
        });
    });

    headingInput.addEventListener("input", () => {
        chunk.heading = headingInput.value.trim();
        updateUI();
    });

    transcriptInput.addEventListener("input", () => {
        chunk.transcript = transcriptInput.value.trim();
        updateUI();
    });

    chunksContainer.appendChild(fragment);
    updateChunkTitles();
    renderChunkPhotos(chunk, photosEmpty, photosGrid);
    updateUI();
}

function renderChunkPhotos(chunk, emptyEl, gridEl) {
    gridEl.innerHTML = "";
    if (chunk.photos.length === 0) {
        emptyEl.classList.remove("hidden");
        return;
    }
    emptyEl.classList.add("hidden");

    chunk.photos.forEach((photo, index) => {
        const item = document.createElement("div");
        item.className = "photo-item";
        item.innerHTML = `
            <img src="${photo.previewUrl}" alt="Selected photo ${index + 1}">
            <button type="button" class="photo-remove" aria-label="Remove photo">×</button>
        `;
        item.querySelector(".photo-remove")?.addEventListener("click", () => {
            const [removed] = chunk.photos.splice(index, 1);
            if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
            renderChunkPhotos(chunk, emptyEl, gridEl);
            updateUI();
        });
        gridEl.appendChild(item);
    });
}

async function startChunkRecording(chunk, ui) {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
            ? "audio/webm;codecs=opus"
            : (MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/mp4");

        chunk.mediaRecorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 24000 });
        chunk.audioChunks = [];

        chunk.mediaRecorder.ondataavailable = (event) => {
            if (event.data.size > 0) chunk.audioChunks.push(event.data);
        };

        chunk.mediaRecorder.onstop = async () => {
            stream.getTracks().forEach((track) => track.stop());
            chunk.audioBlob = new Blob(chunk.audioChunks, { type: mimeType });

            if (chunk.audioPreviewUrl) {
                URL.revokeObjectURL(chunk.audioPreviewUrl);
            }
            chunk.audioPreviewUrl = URL.createObjectURL(chunk.audioBlob);
            ui.audioPlayback.src = chunk.audioPreviewUrl;
            ui.audioPlayback.classList.add("show");

            ui.recordingStatus.textContent = "Uploading + transcribing...";
            await processChunkAudio(chunk, ui);
        };

        // Start with 100ms timeslice to ensure data is collected regularly
        chunk.mediaRecorder.start(100);
        ui.recordBtn.classList.add("recording");
        ui.recordText.textContent = "Tap to stop";
        ui.recordingStatus.textContent = "Recording...";
        ui.timerEl.textContent = "00:00";

        chunk.recordingStart = Date.now();
        if (chunk.timerInterval) clearInterval(chunk.timerInterval);
        chunk.timerInterval = setInterval(() => {
            const seconds = Math.floor((Date.now() - chunk.recordingStart) / 1000);
            const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
            const ss = String(seconds % 60).padStart(2, "0");
            ui.timerEl.textContent = `${mm}:${ss}`;
        }, 100);
    } catch {
        ui.recordingStatus.textContent = "Microphone permission is required.";
    }
}

function stopChunkRecording(chunk, recordBtn, recordText) {
    if (!chunk.mediaRecorder || chunk.mediaRecorder.state !== "recording") return;
    // Request final data to ensure nothing is missed
    chunk.mediaRecorder.requestData();
    chunk.mediaRecorder.stop();
    if (chunk.timerInterval) {
        clearInterval(chunk.timerInterval);
        chunk.timerInterval = null;
    }
    recordBtn.classList.remove("recording");
    recordText.textContent = "Tap to record";
}

async function processChunkAudio(chunk, ui) {
    if (!chunk.audioBlob || chunk.isTranscribing) return;
    chunk.isTranscribing = true;
    ui.recordBtn.disabled = true;
    updateUI();

    try {
        const audioForm = new FormData();
        const ext = chunk.audioBlob.type.includes("mp4") ? "m4a" : "webm";
        audioForm.append("audio", chunk.audioBlob, `photojournal.${ext}`);

        const uploadResp = await fetch("/api/upload-audio", {
            method: "POST",
            body: audioForm,
        });
        if (!uploadResp.ok) {
            throw new Error(await uploadResp.text());
        }
        const uploadData = await uploadResp.json();
        chunk.audioPath = uploadData.path || "";

        const transcribeForm = new FormData();
        transcribeForm.append("audio", chunk.audioBlob, `photojournal.${ext}`);
        const transcribeResp = await fetch("/api/transcribe", {
            method: "POST",
            body: transcribeForm,
        });
        if (!transcribeResp.ok) {
            throw new Error(await transcribeResp.text());
        }

        const transcribeData = await transcribeResp.json();
        const newChunk = (transcribeData.transcript || "").trim();
        const existing = ui.transcriptInput.value.trim();
        chunk.transcript = [existing, newChunk].filter(Boolean).join("\n\n");
        ui.transcriptInput.value = chunk.transcript;

        if (newChunk && !ui.headingInput.value.trim()) {
            const heading = await suggestHeading(chunk.transcript);
            chunk.heading = heading;
            ui.headingInput.value = heading;
        }

        ui.recordingStatus.textContent = "Transcription complete.";
    } catch (err) {
        ui.recordingStatus.textContent = "Transcription failed.";
        alert("Transcription failed: " + err.message);
    } finally {
        chunk.isTranscribing = false;
        ui.recordBtn.disabled = false;
        updateUI();
    }
}

async function suggestHeading(text) {
    try {
        const resp = await fetch("/api/suggest-title-tags", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text }),
        });
        if (!resp.ok) return fallbackHeading(text);
        const data = await resp.json();
        return (data.title || "").trim() || fallbackHeading(text);
    } catch {
        return fallbackHeading(text);
    }
}

function fallbackHeading(text) {
    const firstSentence = text.split(/[\n.!?]/).map((s) => s.trim()).find(Boolean) || "Photo journal";
    return firstSentence.slice(0, 80);
}

async function saveAllChunks() {
    const startTime = performance.now();
    if (state.saving) return;
    if (!dateInput.value) {
        alert("Choose a date.");
        return;
    }

    const validChunks = state.chunks.filter((c) => c.transcript.trim());
    if (validChunks.length === 0) {
        alert("Add transcript text to at least one chunk.");
        return;
    }

    state.saving = true;
    addBtn.disabled = true;
    addBtn.textContent = "Adding...";

    try {
        // Upload all photos in parallel
        addBtn.textContent = "Uploading photos...";
        
        const uploadPhotoPromises = [];
        for (const chunk of validChunks) {
            for (const photo of chunk.photos) {
                uploadPhotoPromises.push((async () => {
                    const compressed = await compressImage(photo.file);
                    const path = await uploadPhoto(compressed);
                    return { chunkId: chunk.id, path };
                })());
            }
        }
        
        const uploadedPhotos = await Promise.all(uploadPhotoPromises);
        
        // Group photos by chunk
        const photosByChunk = new Map();
        for (const result of uploadedPhotos) {
            if (!photosByChunk.has(result.chunkId)) {
                photosByChunk.set(result.chunkId, []);
            }
            photosByChunk.get(result.chunkId).push(result.path);
        }

        // Build payload and save
        addBtn.textContent = "Saving entry...";
        
        const payloadChunks = validChunks.map(chunk => ({
            heading: chunk.heading || fallbackHeading(chunk.transcript),
            transcript: chunk.transcript,
            photos: photosByChunk.get(chunk.id) || [],
            audio: chunk.audioPath,
            time: chunk.time || "",
        }));

        const saveResp = await fetch("/api/photo-journal-add", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                date: dateInput.value,
                chunks: payloadChunks,
            }),
        });

        if (!saveResp.ok) {
            throw new Error(await saveResp.text());
        }

        const data = await saveResp.json();
        
        const elapsed = (performance.now() - startTime).toFixed(0);
        addBtn.textContent = `Saved in ${elapsed}ms`;
        
        window.location.href = `/note/${data.id}/edit?focus=end`;
    } catch (err) {
        alert("Failed to add entry: " + err.message);
        state.saving = false;
        addBtn.textContent = "Add";
        updateUI();
    }
}

async function uploadPhoto(file) {
    const formData = new FormData();
    formData.append("image", file);

    const response = await fetch("/api/upload-image", {
        method: "POST",
        body: formData,
    });

    if (!response.ok) {
        throw new Error(await response.text());
    }

    const data = await response.json();
    return data.path;
}

function compressImage(file, maxDimension = 2000, quality = 0.85) {
    return new Promise((resolve) => {
        if (file.type === "image/gif") {
            resolve(file);
            return;
        }

        const img = new Image();
        const url = URL.createObjectURL(file);

        img.onload = () => {
            URL.revokeObjectURL(url);
            let { width, height } = img;
            if (width > maxDimension || height > maxDimension) {
                if (width > height) {
                    height = Math.round((height * maxDimension) / width);
                    width = maxDimension;
                } else {
                    width = Math.round((width * maxDimension) / height);
                    height = maxDimension;
                }
            }

            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
                resolve(file);
                return;
            }
            ctx.drawImage(img, 0, 0, width, height);

            canvas.toBlob((blob) => {
                if (!blob) {
                    resolve(file);
                    return;
                }
                resolve(new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), {
                    type: "image/jpeg",
                    lastModified: file.lastModified,
                }));
            }, "image/jpeg", quality);
        };

        img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve(file);
        };

        img.src = url;
    });
}

function updateUI() {
    const hasDate = Boolean(dateInput.value);
    const hasTranscript = state.chunks.some((c) => c.transcript.trim());
    const busy = state.saving || state.chunks.some((c) => c.isTranscribing);
    addBtn.disabled = !hasDate || !hasTranscript || busy;
    addBtn.textContent = state.saving ? "Adding..." : "Add";
}
