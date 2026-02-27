package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const openRouterAPI = "https://openrouter.ai/api/v1/chat/completions"

// Top 10 models by usage this week (from OpenRouter rankings)
var models = []ModelConfig{
	{ID: "minimax/minimax-m2.5", Name: "MiniMax M2.5", InputPrice: 0.295, OutputPrice: 1.2},
	{ID: "google/gemini-3-flash-preview", Name: "Gemini 3 Flash", InputPrice: 0.5, OutputPrice: 3.0},
	{ID: "deepseek/deepseek-v3.2", Name: "DeepSeek V3.2", InputPrice: 0.25, OutputPrice: 0.4},
	{ID: "x-ai/grok-4.1-fast", Name: "Grok 4.1 Fast", InputPrice: 0.2, OutputPrice: 0.5},
	{ID: "z-ai/glm-5", Name: "GLM 5", InputPrice: 0.95, OutputPrice: 2.55},
	{ID: "moonshotai/kimi-k2.5", Name: "Kimi K2.5", InputPrice: 0.45, OutputPrice: 2.2},
	{ID: "anthropic/claude-sonnet-4.6", Name: "Claude Sonnet 4.6", InputPrice: 3.0, OutputPrice: 15.0},
	{ID: "anthropic/claude-sonnet-4.5", Name: "Claude Sonnet 4.5", InputPrice: 3.0, OutputPrice: 15.0},
	{ID: "anthropic/claude-opus-4.6", Name: "Claude Opus 4.6", InputPrice: 5.0, OutputPrice: 25.0},
	{ID: "arcee-ai/trinity-large-preview:free", Name: "Trinity Large (free)", InputPrice: 0, OutputPrice: 0},
}

type ModelConfig struct {
	ID          string
	Name        string
	InputPrice  float64 // per million tokens
	OutputPrice float64 // per million tokens
}

type BenchmarkResult struct {
	Model        string
	LatencyMs    int64
	InputTokens  int
	OutputTokens int
	CostUSD      float64
	Output       string
	Error        string
}

type OpenRouterRequest struct {
	Model     string              `json:"model"`
	Messages  []map[string]string `json:"messages"`
	Reasoning *ReasoningConfig    `json:"reasoning,omitempty"`
}

type ReasoningConfig struct {
	Effort string `json:"effort,omitempty"`
}

type OpenRouterResponse struct {
	Choices []struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`
	Usage struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func loadAPIKey() string {
	if key := os.Getenv("OPENROUTER_API_KEY"); key != "" {
		return key
	}
	home, _ := os.UserHomeDir()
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

func benchmarkModel(apiKey string, model ModelConfig, prompt string) BenchmarkResult {
	req := OpenRouterRequest{
		Model: model.ID,
		Messages: []map[string]string{
			{"role": "system", "content": `You are a note-taking assistant. Clean up and structure the input text into org-mode format.

Style guidelines:
- Use lowercase for headings (e.g., "* description" not "* Description")
- Use simple unordered lists with hyphens for bullet points
- Keep prose casual and conversational, like personal notes
- Preserve the original meaning and tone
- Remove filler words (um, uh, like) and fix grammar
- Use short, direct sentences
- Don't add commentary or meta-text, just output the cleaned content
- Don't wrap in code blocks, output raw org-mode text`},
			{"role": "user", "content": "Clean up this text into org-mode format:\n\n" + prompt},
		},
		Reasoning: &ReasoningConfig{Effort: "none"},
	}

	reqBody, _ := json.Marshal(req)

	httpReq, _ := http.NewRequest("POST", openRouterAPI, bytes.NewReader(reqBody))
	httpReq.Header.Set("Authorization", "Bearer "+apiKey)
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("HTTP-Referer", "https://denote.exe.xyz")
	httpReq.Header.Set("X-Title", "Denote Web Benchmark")

	start := time.Now()
	client := &http.Client{Timeout: 120 * time.Second}
	resp, err := client.Do(httpReq)
	latency := time.Since(start).Milliseconds()

	result := BenchmarkResult{
		Model:     model.Name,
		LatencyMs: latency,
	}

	if err != nil {
		result.Error = err.Error()
		return result
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(resp.Body)

	var orResp OpenRouterResponse
	if err := json.Unmarshal(body, &orResp); err != nil {
		result.Error = fmt.Sprintf("unmarshal: %v", err)
		return result
	}

	if orResp.Error != nil {
		result.Error = orResp.Error.Message
		return result
	}

	if len(orResp.Choices) == 0 {
		result.Error = "no choices"
		return result
	}

	result.Output = orResp.Choices[0].Message.Content
	result.InputTokens = orResp.Usage.PromptTokens
	result.OutputTokens = orResp.Usage.CompletionTokens
	result.CostUSD = (float64(result.InputTokens)*model.InputPrice + float64(result.OutputTokens)*model.OutputPrice) / 1_000_000

	return result
}

func main() {
	apiKey := loadAPIKey()
	if apiKey == "" {
		fmt.Println("Error: OPENROUTER_API_KEY not set")
		os.Exit(1)
	}

	// Sample transcription text to clean up
	testPrompt := `so um yesterday I went to the coffee shop near the station you know the one with the blue awning and they had this really good flat white I think it was like the best one I've had in a while the atmosphere was super relaxed good for working we stayed for about two hours and got some work done the wifi was fast enough for video calls which was nice also they have these amazing croissants fresh baked every morning I'll definitely go back`

	fmt.Println("=" + strings.Repeat("=", 79))
	fmt.Println("OpenRouter Model Benchmark - Note Generation Task")
	fmt.Println("=" + strings.Repeat("=", 79))
	fmt.Printf("\nTest prompt (%d chars):\n%s\n\n", len(testPrompt), testPrompt)

	var results []BenchmarkResult

	for i, model := range models {
		fmt.Printf("[%d/%d] Testing %s...\n", i+1, len(models), model.Name)
		result := benchmarkModel(apiKey, model, testPrompt)
		results = append(results, result)

		if result.Error != "" {
			fmt.Printf("       ❌ Error: %s\n", result.Error)
		} else {
			fmt.Printf("       ✓ %dms | %d in / %d out tokens | $%.6f\n",
				result.LatencyMs, result.InputTokens, result.OutputTokens, result.CostUSD)
		}
	}

	// Sort by cost (cheapest first)
	sort.Slice(results, func(i, j int) bool {
		if results[i].Error != "" {
			return false
		}
		if results[j].Error != "" {
			return true
		}
		return results[i].CostUSD < results[j].CostUSD
	})

	fmt.Println("\n" + strings.Repeat("=", 80))
	fmt.Println("RESULTS - Sorted by Cost (cheapest first)")
	fmt.Println(strings.Repeat("=", 80))
	fmt.Printf("%-25s %8s %6s %6s %10s\n", "Model", "Latency", "In", "Out", "Cost")
	fmt.Println(strings.Repeat("-", 80))

	for _, r := range results {
		if r.Error != "" {
			fmt.Printf("%-25s %8s %6s %6s %10s  ❌ %s\n", r.Model, "-", "-", "-", "-", r.Error[:min(30, len(r.Error))])
		} else {
			fmt.Printf("%-25s %7dms %6d %6d $%9.6f\n",
				r.Model, r.LatencyMs, r.InputTokens, r.OutputTokens, r.CostUSD)
		}
	}

	// Show outputs
	fmt.Println("\n" + strings.Repeat("=", 80))
	fmt.Println("SAMPLE OUTPUTS")
	fmt.Println(strings.Repeat("=", 80))

	for _, r := range results {
		if r.Error == "" {
			fmt.Printf("\n--- %s ---\n%s\n", r.Model, r.Output)
		}
	}
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
