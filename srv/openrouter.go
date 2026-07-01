package srv

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"net/http"
	"os/exec"
	"strings"
	"time"
)

//go:embed transcription_hints.txt
var transcriptionHintsFile []byte

const openRouterAPI = "https://openrouter.ai/api/v1/chat/completions"

// loadOpenRouterAPIKey reads from env or secrets file
func loadOpenRouterAPIKey() string {
	if key := os.Getenv("OPENROUTER_API_KEY"); key != "" {
		return key
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(home, ".config/shelley/secrets.env"))
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "OPENROUTER_API_KEY=") {
			return strings.TrimPrefix(line, "OPENROUTER_API_KEY=")
		}
	}
	return ""
}

// OpenRouterMessage represents a chat message
type OpenRouterMessage struct {
	Role    string `json:"role"`
	Content any    `json:"content"` // string or []ContentPart
}

// ContentPart for multimodal messages
type ContentPart struct {
	Type       string          `json:"type"`
	Text       string          `json:"text,omitempty"`
	InputAudio *InputAudioPart `json:"input_audio,omitempty"`
}

type InputAudioPart struct {
	Data   string `json:"data"`   // base64
	Format string `json:"format"` // "wav", "mp3", "webm"
}

// OpenRouterRequest is the API request
type OpenRouterRequest struct {
	Model     string              `json:"model"`
	Messages  []OpenRouterMessage `json:"messages"`
	Reasoning *ReasoningConfig    `json:"reasoning,omitempty"`
	MaxTokens int                 `json:"max_tokens,omitempty"`
}

// ReasoningConfig controls extended thinking
type ReasoningConfig struct {
	Effort string `json:"effort,omitempty"` // "none", "low", "medium", "high"
}

// OpenRouterResponse is the API response
type OpenRouterResponse struct {
	Choices []struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

// loadTranscriptionHints parses embedded transcription hints
func loadTranscriptionHints() string {
	var lines []string
	for _, line := range strings.Split(string(transcriptionHintsFile), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		lines = append(lines, line)
	}
	if len(lines) == 0 {
		return ""
	}
	return "\nImportant names and terms to transcribe correctly:\n" + strings.Join(lines, "\n") + "\n"
}

// Transcribe sends audio to GPT Audio Mini for transcription
func Transcribe(audioData []byte, format string) (string, error) {
	apiKey := loadOpenRouterAPIKey()
	if apiKey == "" {
		return "", fmt.Errorf("OPENROUTER_API_KEY not set")
	}

	// GPT Audio only supports wav and mp3, convert if needed
	if format != "wav" && format != "mp3" {
		converted, err := convertToMp3(audioData, format)
		if err != nil {
			return "", fmt.Errorf("failed to convert audio: %w", err)
		}
		audioData = converted
		format = "mp3"
	}

	// Build prompt with transcription hints
	hints := loadTranscriptionHints()
	prompt := "Transcribe the spoken words in this audio exactly as spoken. Do not add any greeting, explanation, preamble, or commentary. Output ONLY the raw transcription text, nothing else." + hints

	// Build multimodal message with audio
	messages := []OpenRouterMessage{
		{
			Role: "user",
			Content: []ContentPart{
				{Type: "text", Text: prompt},
				{
					Type: "input_audio",
					InputAudio: &InputAudioPart{
						Data:   base64.StdEncoding.EncodeToString(audioData),
						Format: format,
					},
				},
			},
		},
	}

	req := OpenRouterRequest{
		Model:    "openai/gpt-audio-mini",
		Messages: messages,
	}

	return callOpenRouter(apiKey, req)
}

// convertToMp3 converts audio data to mp3 using ffmpeg
func convertToMp3(audioData []byte, srcFormat string) ([]byte, error) {
	// Write input to temp file (ffmpeg needs file extension to detect format)
	inFile, err := os.CreateTemp("", "audio-in-*."+srcFormat)
	if err != nil {
		return nil, err
	}
	defer os.Remove(inFile.Name())
	
	if _, err := inFile.Write(audioData); err != nil {
		inFile.Close()
		return nil, err
	}
	inFile.Close()
	
	// Create output temp file
	outFile, err := os.CreateTemp("", "audio-out-*.mp3")
	if err != nil {
		return nil, err
	}
	outFile.Close()
	defer os.Remove(outFile.Name())
	
	// Convert using ffmpeg
	cmd := exec.Command("ffmpeg", "-i", inFile.Name(), "-y", "-vn", "-ar", "16000", "-ac", "1", "-b:a", "64k", outFile.Name())
	if output, err := cmd.CombinedOutput(); err != nil {
		return nil, fmt.Errorf("ffmpeg failed: %w (output: %s)", err, string(output))
	}
	
	// Read converted file
	return os.ReadFile(outFile.Name())
}

// Summarize cleans up and structures text using GLM-4.7 Flash (no reasoning)
func Summarize(text string) (string, error) {
	apiKey := loadOpenRouterAPIKey()
	if apiKey == "" {
		return "", fmt.Errorf("OPENROUTER_API_KEY not set")
	}

	systemPrompt := `You are a note-taking assistant. Clean up voice transcription into concise org-mode notes.

Style guidelines:
- Use lowercase headings (e.g., "* description")
- Use hyphens for bullet points
- Keep it brief - 2-4 sentences max, 3-6 bullets max
- Remove filler words (um, uh, like) and fix grammar
- Don't add commentary or meta-text
- Output raw org-mode text, no code blocks`

	userPrompt := `Summarize briefly in org-mode:

` + text

	messages := []OpenRouterMessage{
		{Role: "system", Content: systemPrompt},
		{Role: "user", Content: userPrompt},
	}

	req := OpenRouterRequest{
		Model:     "google/gemini-3-flash-preview",
		Messages:  messages,
		Reasoning: &ReasoningConfig{Effort: "none"},
		MaxTokens: 150,
	}

	return callOpenRouter(apiKey, req)
}

// SuggestTitleAndTags suggests a title and tags for the content
func SuggestTitleAndTags(text string) (title string, tags []string, err error) {
	apiKey := loadOpenRouterAPIKey()
	if apiKey == "" {
		return "", nil, fmt.Errorf("OPENROUTER_API_KEY not set")
	}

	prompt := `Based on this text, suggest a short title (3-6 words) and 1-3 relevant tags.

Respond in this exact JSON format:
{"title": "Your Title Here", "tags": ["tag1", "tag2"]}

Text:
` + text

	messages := []OpenRouterMessage{
		{Role: "user", Content: prompt},
	}

	req := OpenRouterRequest{
		Model:     "google/gemini-3-flash-preview",
		Messages:  messages,
		Reasoning: &ReasoningConfig{Effort: "none"},
		MaxTokens: 100,
	}

	resp, err := callOpenRouter(apiKey, req)
	if err != nil {
		return "", nil, err
	}

	// Parse JSON response
	var result struct {
		Title string   `json:"title"`
		Tags  []string `json:"tags"`
	}
	
	// Try to extract JSON from response (might have markdown code blocks)
	jsonStr := resp
	if idx := strings.Index(resp, "{"); idx >= 0 {
		if endIdx := strings.LastIndex(resp, "}"); endIdx > idx {
			jsonStr = resp[idx : endIdx+1]
		}
	}
	
	if err := json.Unmarshal([]byte(jsonStr), &result); err != nil {
		return "", nil, fmt.Errorf("failed to parse response: %w", err)
	}

	// Normalize tags to lowercase
	for i, t := range result.Tags {
		result.Tags[i] = strings.ToLower(t)
	}

	return result.Title, result.Tags, nil
}

func callOpenRouter(apiKey string, req OpenRouterRequest) (string, error) {
	reqBody, err := json.Marshal(req)
	if err != nil {
		return "", fmt.Errorf("marshal request: %w", err)
	}

	// Use background context to avoid cancellation from client disconnect
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(ctx, "POST", openRouterAPI, bytes.NewReader(reqBody))
	if err != nil {
		return "", fmt.Errorf("create request: %w", err)
	}

	httpReq.Header.Set("Authorization", "Bearer "+apiKey)
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("HTTP-Referer", "https://denote.exe.xyz")
	httpReq.Header.Set("X-Title", "Denote Web")

	client := &http.Client{}
	resp, err := client.Do(httpReq)
	if err != nil {
		return "", fmt.Errorf("request failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", fmt.Errorf("read response: %w", err)
	}

	var orResp OpenRouterResponse
	if err := json.Unmarshal(body, &orResp); err != nil {
		return "", fmt.Errorf("unmarshal response: %w (body: %s)", err, string(body))
	}

	if orResp.Error != nil {
		return "", fmt.Errorf("API error: %s (body: %s)", orResp.Error.Message, string(body))
	}

	if len(orResp.Choices) == 0 {
		return "", fmt.Errorf("no response choices")
	}

	return orResp.Choices[0].Message.Content, nil
}


// SuggestTagsOnly suggests 1-3 tags for the content (lightweight for bookmark flow)
func SuggestTagsOnly(text string) (tags []string, err error) {
	apiKey := loadOpenRouterAPIKey()
	if apiKey == "" {
		return nil, fmt.Errorf("OPENROUTER_API_KEY not set")
	}

	prompt := `Suggest 1-3 relevant lowercase tags (hyphenated if multi-word).
JSON only: {"tags":["tag1","tag2"]}

` + text

	messages := []OpenRouterMessage{
		{Role: "user", Content: prompt},
	}

	req := OpenRouterRequest{
		Model:     "google/gemini-3-flash-preview",
		Messages:  messages,
		Reasoning: &ReasoningConfig{Effort: "none"},
		MaxTokens: 50,
	}

	resp, err := callOpenRouter(apiKey, req)
	if err != nil {
		return nil, err
	}

	// Parse JSON response
	var result struct {
		Tags []string `json:"tags"`
	}
	
	// Try to extract JSON from response
	jsonStr := resp
	if idx := strings.Index(resp, "{"); idx >= 0 {
		if endIdx := strings.LastIndex(resp, "}"); endIdx > idx {
			jsonStr = resp[idx : endIdx+1]
		}
	}
	
	if err := json.Unmarshal([]byte(jsonStr), &result); err != nil {
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	return result.Tags, nil
}

// ProcessTodoText converts natural language todo text into org-mode format with schedule/deadline
// Uses Gemini Flash Preview 3 for fast, accurate date parsing
func ProcessTodoText(text string) (string, error) {
	apiKey := loadOpenRouterAPIKey()
	if apiKey == "" {
		return "", fmt.Errorf("OPENROUTER_API_KEY not set")
	}

	// Current date and time for reference
	now := time.Now()
	currentDate := now.Format("[2006-01-02 Mon]")

	systemPrompt := "You are a task assistant that converts natural language into org-mode todo items with schedules and deadlines.\n\n" +
		"Rules:\n" +
		"1. Clean up the input text (remove filler words, fix grammar)\n" +
		"2. Detect and convert time references to org-mode format:\n" +
		"   - \"tomorrow\" → <YYYY-MM-DD +1d>\n" +
		"   - \"on Friday\" → <YYYY-MM-DD Fri>\n" +
		"   - \"next week\" → <YYYY-MM-DD +1w>\n" +
		"   - \"in 3 days\" → <YYYY-MM-DD +3d>\n" +
		"   - \"at 5pm\" → <HH:MM>\n" +
		"   - \"by Friday\" → DEADLINE (not SCHEDULED)\n" +
		"   - \"due on Monday\" → DEADLINE (not SCHEDULED)\n" +
		"3. Use SCHEDULED for appointments/meetings (specific times)\n" +
		"4. Use DEADLINE for things with due dates\n" +
		"5. If no specific time mentioned, don't add SCHEDULED/DEADLINE\n" +
		"6. Keep the todo text concise (1-2 sentences)\n\n" +
		"Current date is: " + currentDate + "\n" +
		"Current time is: " + now.Format("15:04") + "\n\n" +
		"Output format (no code blocks, no extra text):\n" +
		"** TODO <cleaned task text>\n" +
		"SCHEDULED: <YYYY-MM-DD Day HH:MM>\n\n" +
		"or for deadlines:\n" +
		"** TODO <task text>\n" +
		"DEADLINE: <YYYY-MM-DD Day>\n\n" +
		"or for simple tasks without dates:\n" +
		"** TODO <task text>"

	userPrompt := text

	messages := []OpenRouterMessage{
		{Role: "system", Content: systemPrompt},
		{Role: "user", Content: userPrompt},
	}

	req := OpenRouterRequest{
		Model:     "google/gemini-3-flash-preview", // Explicitly use gemini flash preview 3
		Messages:  messages,
		Reasoning: &ReasoningConfig{Effort: "none"},
		MaxTokens: 200,
	}

	return callOpenRouter(apiKey, req)
}

// EnrichMapsPlace uses an LLM to generate a clean title, short description, and tags
// for a Google Maps place given its name and full address string.
func EnrichMapsPlace(placeName, fullAddress string) (title, description string, tags []string, err error) {
	apiKey := loadOpenRouterAPIKey()
	if apiKey == "" {
		return "", "", nil, fmt.Errorf("OPENROUTER_API_KEY not set")
	}

	prompt := `You are given a Google Maps place name and address. Return JSON with:
- "title": clean, short place name (the business/location name only, no address)
- "description": 1-2 sentence description of what this place likely is (type of cuisine, atmosphere, etc.) based on the name
- "tags": 2-4 lowercase hyphenated tags (always include the city name and place type)

JSON only, no markdown.

Place name: ` + placeName + `
Full address: ` + fullAddress

	messages := []OpenRouterMessage{
		{Role: "user", Content: prompt},
	}

	req := OpenRouterRequest{
		Model:     "google/gemini-3-flash-preview",
		Messages:  messages,
		Reasoning: &ReasoningConfig{Effort: "none"},
		MaxTokens: 150,
	}

	resp, err := callOpenRouter(apiKey, req)
	if err != nil {
		return "", "", nil, err
	}

	var result struct {
		Title       string   `json:"title"`
		Description string   `json:"description"`
		Tags        []string `json:"tags"`
	}

	jsonStr := resp
	if idx := strings.Index(resp, "{"); idx >= 0 {
		if endIdx := strings.LastIndex(resp, "}"); endIdx > idx {
			jsonStr = resp[idx : endIdx+1]
		}
	}

	if err := json.Unmarshal([]byte(jsonStr), &result); err != nil {
		return "", "", nil, fmt.Errorf("failed to parse response: %w", err)
	}

	return result.Title, result.Description, result.Tags, nil
}

// CalorieEstimate is the result of calorie estimation
type CalorieEstimate struct {
	Items      []CalorieItem `json:"items"`
	Total      int           `json:"total"`
	Confidence string        `json:"confidence"` // "low", "medium", "high"
	Note       string        `json:"note"`       // brief rationale
}

// CalorieItem is a single food/drink item within an estimate
type CalorieItem struct {
	FoodName string `json:"food_name"`
	Calories int    `json:"calories"`
}

// commonToolResponse is used by callEstimateWithTools to parse OpenRouter tool call responses
type commonToolResponse struct {
	Choices []struct {
		Message struct {
			Content   string `json:"content"`
			ToolCalls []struct {
				Function struct {
					Name      string `json:"name"`
					Arguments string `json:"arguments"`
				} `json:"function"`
			} `json:"tool_calls"`
		} `json:"message"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

// callEstimateWithTools sends a tool-calling request and parses the response
func callEstimateWithTools(apiKey string, prompt string, tools []map[string]interface{}) (*CalorieEstimate, error) {
	reqBody, err := json.Marshal(map[string]interface{}{
		"model": "google/gemini-3-flash-preview",
		"messages": []OpenRouterMessage{
			{Role: "user", Content: prompt},
		},
		"tools": tools,
	})
	if err != nil {
		return nil, fmt.Errorf("marshal request: %w", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(ctx, "POST", openRouterAPI, bytes.NewReader(reqBody))
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}

	httpReq.Header.Set("Authorization", "Bearer "+apiKey)
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("HTTP-Referer", "https://denote.exe.xyz")
	httpReq.Header.Set("X-Title", "Denote Web")

	client := &http.Client{}
	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("request failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read response: %w", err)
	}

	var toolResp commonToolResponse
	if err := json.Unmarshal(body, &toolResp); err != nil {
		return nil, fmt.Errorf("unmarshal response: %w (body: %s)", err, string(body))
	}

	if toolResp.Error != nil {
		return nil, fmt.Errorf("API error: %s", toolResp.Error.Message)
	}

	if len(toolResp.Choices) == 0 {
		return nil, fmt.Errorf("no response choices")
	}

	// Check for tool calls first
	for _, choice := range toolResp.Choices {
		for _, tc := range choice.Message.ToolCalls {
			if tc.Function.Name == "record_calorie_estimate" {
				var result CalorieEstimate
				if err := json.Unmarshal([]byte(tc.Function.Arguments), &result); err != nil {
					return nil, fmt.Errorf("unmarshal tool args: %w", err)
				}
				return &result, nil
			}
		}
	}

	// Fallback: parse JSON from plain text content
	for _, choice := range toolResp.Choices {
		content := choice.Message.Content
		if content != "" {
			jsonStr := content
			if idx := strings.Index(content, "{"); idx >= 0 {
				if endIdx := strings.LastIndex(content, "}"); endIdx > idx {
					jsonStr = content[idx : endIdx+1]
				}
			}
			var result CalorieEstimate
			if err := json.Unmarshal([]byte(jsonStr), &result); err == nil {
				return &result, nil
			}
		}
	}

	return nil, fmt.Errorf("no calorie estimate in response")
}

// EstimateCaloriesFromDescription estimates calories from a text description using an LLM with function calling
func EstimateCaloriesFromDescription(description string) (*CalorieEstimate, error) {
	apiKey := loadOpenRouterAPIKey()
	if apiKey == "" {
		return nil, fmt.Errorf("OPENROUTER_API_KEY not set")
	}

	prompt := fmt.Sprintf("Break this user entry into individual items and estimate calories for each. This can include food (positive calories), drinks (positive calories), AND physical activities/exercise (NEGATIVE calories). Include every item mentioned. Be conservative but complete. Sum all positive and negative values to a total.\n\nEntry: %s", description)

	tools := []map[string]interface{}{
		{
			"type": "function",
			"function": map[string]interface{}{
				"name":        "record_calorie_estimate",
				"description": "Record estimated calorie counts for every item (food/drink = positive, exercise/activity = negative)",
				"parameters": map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"items": map[string]interface{}{
							"type":        "array",
							"description": "Every item listed (food/drink/exercise)",
							"items": map[string]interface{}{
								"type": "object",
								"properties": map[string]interface{}{
									"food_name": map[string]interface{}{
										"type":        "string",
										"description": "Short name of this item",
									},
									"calories": map[string]interface{}{
										"type":        "integer",
										"description": "Estimated calories (kcal)",
									},
								},
								"required": []string{"food_name", "calories"},
							},
						},
						"total": map[string]interface{}{
							"type":        "integer",
							"description": "Sum of all item calories",
						},
						"confidence": map[string]interface{}{
							"type":        "string",
							"enum":        []string{"low", "medium", "high"},
							"description": "Overall confidence in the estimate",
						},
						"note": map[string]interface{}{
							"type":        "string",
							"description": "Brief rationale or caveat (max 100 chars)",
						},
					},
					"required": []string{"items", "total", "confidence", "note"},
				},
			},
		},
	}

	return callEstimateWithTools(apiKey, prompt, tools)
}

// EstimateCaloriesFromImage estimates calories from a food image using a vision model
func EstimateCaloriesFromImage(imagePath string, description string) (*CalorieEstimate, error) {
	apiKey := loadOpenRouterAPIKey()
	if apiKey == "" {
		return nil, fmt.Errorf("OPENROUTER_API_KEY not set")
	}

	fullPath := imagePath
	if !filepath.IsAbs(fullPath) {
		notesDir := os.Getenv("NOTES_DIR")
		if notesDir == "" {
			home, _ := os.UserHomeDir()
			notesDir = filepath.Join(home, "org", "notes")
		}
		fullPath = filepath.Join(notesDir, imagePath)
	}

	imageData, err := os.ReadFile(fullPath)
	if err != nil {
		return nil, fmt.Errorf("read image: %w", err)
	}

	contentType := "image/jpeg"
	if strings.HasSuffix(strings.ToLower(fullPath), ".png") {
		contentType = "image/png"
	} else if strings.HasSuffix(strings.ToLower(fullPath), ".gif") {
		contentType = "image/gif"
	} else if strings.HasSuffix(strings.ToLower(fullPath), ".webp") {
		contentType = "image/webp"
	}

	base64Image := base64.StdEncoding.EncodeToString(imageData)

	prompt := "Break down what's shown in this image into individual items and estimate calories for each. This can include food (positive calories), drinks (positive calories), AND physical activities/exercise (NEGATIVE calories - use the description context to infer intensity/duration). Include every visible item and any activities described. Be conservative but complete. Sum all positive and negative values to a total."
	if description != "" {
		prompt += "\n\nAdditional context from user: " + description
	}

	tools := []map[string]interface{}{
		{
			"type": "function",
			"function": map[string]interface{}{
				"name":        "record_calorie_estimate",
				"description": "Record estimated calorie counts for every item (food/drink = positive, exercise/activity = negative)",
				"parameters": map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"items": map[string]interface{}{
							"type":        "array",
							"description": "Every item visible (food/drink) plus any activities described",
							"items": map[string]interface{}{
								"type": "object",
								"properties": map[string]interface{}{
									"food_name": map[string]interface{}{
										"type":        "string",
										"description": "Short name of this item",
									},
									"calories": map[string]interface{}{
										"type":        "integer",
										"description": "Estimated calories (kcal)",
									},
								},
								"required": []string{"food_name", "calories"},
							},
						},
						"total": map[string]interface{}{
							"type":        "integer",
							"description": "Sum of all item calories",
						},
						"confidence": map[string]interface{}{
							"type":        "string",
							"enum":        []string{"low", "medium", "high"},
							"description": "Overall confidence in the estimate",
						},
						"note": map[string]interface{}{
							"type":        "string",
							"description": "Brief rationale or caveat (max 100 chars)",
						},
					},
					"required": []string{"items", "total", "confidence", "note"},
				},
			},
		},
	}

	// Build raw JSON with image + text + tools
	type imageURLPart struct {
		Type     string `json:"type"`
		ImageURL struct {
			URL string `json:"url"`
		} `json:"image_url"`
	}
	type textPart struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}

	userContent := []interface{}{
		imageURLPart{
			Type: "image_url",
			ImageURL: struct {
				URL string `json:"url"`
			}{
				URL: "data:" + contentType + ";base64," + base64Image,
			},
		},
		textPart{Type: "text", Text: prompt},
	}

	reqBody, err := json.Marshal(map[string]interface{}{
		"model": "google/gemini-3-flash-preview",
		"messages": []map[string]interface{}{
			{
				"role":    "user",
				"content": userContent,
			},
		},
		"tools": tools,
	})
	if err != nil {
		return nil, fmt.Errorf("marshal request: %w", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(ctx, "POST", openRouterAPI, bytes.NewReader(reqBody))
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}

	httpReq.Header.Set("Authorization", "Bearer "+apiKey)
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("HTTP-Referer", "https://denote.exe.xyz")
	httpReq.Header.Set("X-Title", "Denote Web")

	client := &http.Client{}
	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("request failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read response: %w", err)
	}

	var toolResp commonToolResponse
	if err := json.Unmarshal(body, &toolResp); err != nil {
		return nil, fmt.Errorf("unmarshal response: %w (body: %s)", err, string(body))
	}

	if toolResp.Error != nil {
		return nil, fmt.Errorf("API error: %s", toolResp.Error.Message)
	}

	if len(toolResp.Choices) == 0 {
		return nil, fmt.Errorf("no response choices")
	}

	for _, choice := range toolResp.Choices {
		for _, tc := range choice.Message.ToolCalls {
			if tc.Function.Name == "record_calorie_estimate" {
				var result CalorieEstimate
				if err := json.Unmarshal([]byte(tc.Function.Arguments), &result); err != nil {
					return nil, fmt.Errorf("unmarshal tool args: %w", err)
				}
				return &result, nil
			}
		}
	}

	// Fallback: parse JSON from content
	for _, choice := range toolResp.Choices {
		content := choice.Message.Content
		if content != "" {
			jsonStr := content
			if idx := strings.Index(content, "{"); idx >= 0 {
				if endIdx := strings.LastIndex(content, "}"); endIdx > idx {
					jsonStr = content[idx : endIdx+1]
				}
			}
			var result CalorieEstimate
			if err := json.Unmarshal([]byte(jsonStr), &result); err == nil {
				return &result, nil
			}
		}
	}

	return nil, fmt.Errorf("no calorie estimate in response")
}
