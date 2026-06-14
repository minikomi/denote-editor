package srv

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"sort"
	"strings"
	"time"
)

// ResearchAgent handles research queries using tools
type ResearchAgent struct {
	server    *Server
	sendEvent func(interface{})
}

// Tool definitions for the LLM
var researchTools = []map[string]interface{}{
	{
		"type": "function",
		"function": map[string]interface{}{
			"name":        "list_notes",
			"description": "List all notes with their titles and tags. Use this to get an overview of available notes or find notes by title/tag.",
			"parameters": map[string]interface{}{
				"type":       "object",
				"properties": map[string]interface{}{},
			},
		},
	},
	{
		"type": "function",
		"function": map[string]interface{}{
			"name":        "search_content",
			"description": "Search note contents using ripgrep. Returns matching lines with context. Use this to find specific information within notes.",
			"parameters": map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"query": map[string]interface{}{
						"type":        "string",
						"description": "Search query (supports regex)",
					},
					"case_sensitive": map[string]interface{}{
						"type":        "boolean",
						"description": "Whether search is case-sensitive (default: false)",
					},
				},
				"required": []string{"query"},
			},
		},
	},
	{
		"type": "function",
		"function": map[string]interface{}{
			"name":        "read_note",
			"description": "Read the full content of a specific note by its ID (the timestamp like 20240115T103000).",
			"parameters": map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"note_id": map[string]interface{}{
						"type":        "string",
						"description": "Note ID (timestamp format like 20240115T103000)",
					},
				},
				"required": []string{"note_id"},
			},
		},
	},
}

// Run executes the research agent loop
func (a *ResearchAgent) Run(messages []struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}) error {
	apiKey := loadOpenRouterAPIKey()
	if apiKey == "" {
		return fmt.Errorf("OPENROUTER_API_KEY not set")
	}

	// Build messages for LLM
	llmMessages := []map[string]interface{}{
		{
			"role": "system",
			"content": `You are a research assistant that helps users find information in their personal notes.

You have access to tools to search and read notes. Use them to answer questions accurately.

When answering:
- Reference specific notes by their ID (timestamp) when relevant
- Quote relevant passages when helpful
- Be concise but thorough
- If you can't find relevant information, say so

Note IDs look like: 20240115T103000`,
		},
	}

	for _, msg := range messages {
		llmMessages = append(llmMessages, map[string]interface{}{
			"role":    msg.Role,
			"content": msg.Content,
		})
	}

	// Agent loop - max 10 iterations
	for i := 0; i < 10; i++ {
		resp, err := a.callLLM(apiKey, llmMessages)
		if err != nil {
			return err
		}

		// Check for tool calls
		if len(resp.ToolCalls) > 0 {
			// Add assistant message with tool calls
			llmMessages = append(llmMessages, map[string]interface{}{
				"role":       "assistant",
				"content":    resp.Content,
				"tool_calls": resp.ToolCalls,
			})

			// Execute each tool call
			for _, tc := range resp.ToolCalls {
				a.sendEvent(map[string]interface{}{
					"type": "tool_call",
					"name": tc.Function.Name,
					"args": tc.Function.Arguments,
				})

				result := a.executeTool(tc.Function.Name, tc.Function.Arguments)

				a.sendEvent(map[string]interface{}{
					"type":   "tool_result",
					"name":   tc.Function.Name,
					"args":   tc.Function.Arguments,
					"result": result,
				})

				// Add tool result to messages
				llmMessages = append(llmMessages, map[string]interface{}{
					"role":         "tool",
					"tool_call_id": tc.ID,
					"content":      result,
				})
			}
			continue
		}

		// No tool calls - send final response
		if resp.Content != "" {
			a.sendEvent(map[string]interface{}{
				"type":    "text",
				"content": resp.Content,
			})
		}
		break
	}

	return nil
}

type llmResponse struct {
	Content   string
	ToolCalls []toolCall
}

type toolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

func (a *ResearchAgent) callLLM(apiKey string, messages []map[string]interface{}) (*llmResponse, error) {
	reqBody := map[string]interface{}{
		"model":    "z-ai/glm-5",
		"messages": messages,
		"tools":    researchTools,
	}

	jsonBody, err := json.Marshal(reqBody)
	if err != nil {
		return nil, err
	}

	httpReq, err := http.NewRequest("POST", openRouterAPI, bytes.NewReader(jsonBody))
	if err != nil {
		return nil, err
	}

	httpReq.Header.Set("Authorization", "Bearer "+apiKey)
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("HTTP-Referer", "https://denote.exe.xyz")
	httpReq.Header.Set("X-Title", "Denote Research")

	client := &http.Client{Timeout: 120 * time.Second}
	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}

	var apiResp struct {
		Choices []struct {
			Message struct {
				Content   string     `json:"content"`
				ToolCalls []toolCall `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}

	if err := json.Unmarshal(body, &apiResp); err != nil {
		return nil, fmt.Errorf("unmarshal: %w (body: %s)", err, string(body))
	}

	if apiResp.Error != nil {
		return nil, fmt.Errorf("API error: %s", apiResp.Error.Message)
	}

	if len(apiResp.Choices) == 0 {
		return nil, fmt.Errorf("no choices in response")
	}

	return &llmResponse{
		Content:   apiResp.Choices[0].Message.Content,
		ToolCalls: apiResp.Choices[0].Message.ToolCalls,
	}, nil
}

func (a *ResearchAgent) executeTool(name, argsJSON string) string {
	var args map[string]interface{}
	json.Unmarshal([]byte(argsJSON), &args)

	switch name {
	case "list_notes":
		return a.toolListNotes()
	case "search_content":
		query, _ := args["query"].(string)
		caseSensitive, _ := args["case_sensitive"].(bool)
		return a.toolSearchContent(query, caseSensitive)
	case "read_note":
		noteID, _ := args["note_id"].(string)
		return a.toolReadNote(noteID)
	default:
		return fmt.Sprintf("Unknown tool: %s", name)
	}
}

func (a *ResearchAgent) toolListNotes() string {
	notes, err := a.server.loadAllNotes()
	if err != nil {
		return fmt.Sprintf("Failed to load notes: %v", err)
	}

	// Sort by date descending
	sort.Slice(notes, func(i, j int) bool {
		return notes[i].Identifier > notes[j].Identifier
	})

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("Found %d notes:\n\n", len(notes)))
	
	for _, note := range notes {
		tags := ""
		if len(note.Tags) > 0 {
			tags = " [" + strings.Join(note.Tags, ", ") + "]"
		}
		sb.WriteString(fmt.Sprintf("- %s: %s%s\n", note.Identifier, note.Title, tags))
	}
	
	return sb.String()
}

func (a *ResearchAgent) toolSearchContent(query string, caseSensitive bool) string {
	if query == "" {
		return "Error: query is required"
	}

	args := []string{
		"--context", "3",
		"--max-count", "10",
		"--heading",
		"--line-number",
	}
	
	if !caseSensitive {
		args = append(args, "--ignore-case")
	}
	
	args = append(args, query, a.server.NotesDir)
	
	cmd := exec.Command("rg", args...)
	output, err := cmd.Output()
	
	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok && exitErr.ExitCode() == 1 {
			return "No matches found."
		}
		return fmt.Sprintf("Search error: %v", err)
	}
	
	result := string(output)
	if len(result) > 8000 {
		result = result[:8000] + "\n... (truncated)"
	}
	
	return result
}

func (a *ResearchAgent) toolReadNote(noteID string) string {
	if noteID == "" {
		return "Error: note_id is required"
	}

	note, err := a.server.loadNoteByID(noteID)
	if err != nil || note == nil {
		return fmt.Sprintf("Note not found: %s", noteID)
	}

	content := fmt.Sprintf("Title: %s\nTags: %s\nDate: %s\n\n---\n\n%s",
		note.Title,
		strings.Join(note.Tags, ", "),
		note.Date.Format("2006-01-02 15:04"),
		note.BodyOnly,
	)
	if len(content) > 12000 {
		content = content[:12000] + "\n... (truncated)"
	}
	return content
}
