package main

import (
	"net/url"
	"strings"
	"unicode/utf8"
)

const agentWorkspaceCardSearch = "workspace.card_search"

type agentCardSuggestion struct {
	cardSuggestion
	ID       int64 `json:"id"`
	BoardID  int64 `json:"board_id"`
	ListID   int64 `json:"list_id"`
	Archived bool  `json:"archived"`
}

func parseAgentWorkspaceSearch(raw string) (string, error) {
	if len(raw) > 4096 {
		return "", badInput
	}
	q, err := url.ParseQuery(raw)
	if err != nil || len(q) != 1 || len(q["q"]) != 1 {
		return "", badInput
	}
	term := strings.TrimSpace(q.Get("q"))
	if !utf8.ValidString(term) || utf8.RuneCountInString(term) > 200 || strings.ContainsRune(term, 0) {
		return "", badInput
	}
	return term, nil
}

func (c *agentCall) workspaceCardSearch(raw string) ([]agentCardSuggestion, error) {
	term, err := parseAgentWorkspaceSearch(raw)
	if err != nil {
		return nil, err
	}
	// the key, live owner ACL, grant, cards, comments and excerpts are read
	// inside the same read-only REPEATABLE READ agent transaction.
	hits, err := searchCardsInGrant(c.ctx, c.tx, c.key.ownerID, term, c.key.ID, c.key.AllBoards)
	if err != nil {
		return nil, err
	}
	out := make([]agentCardSuggestion, 0, len(hits))
	for _, h := range hits {
		out = append(out, agentCardSuggestion{h, h.id, h.boardID, h.listID, h.Archived})
	}
	return out, nil
}
