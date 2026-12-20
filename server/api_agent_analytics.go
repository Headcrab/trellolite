package main

import (
	"net/http"
	"net/url"
	"slices"
)

const agentBoardAnalytics = "analytics.board"
const agentWorkspaceAnalytics = "analytics.workspace"

func (a *api) agentAnalyticsRoutes(m *http.ServeMux) {
	for route, op := range map[string]agentOp{
		"GET /api/v1/boards/{id}/analytics": {agentBoardAnalytics, boardResourceID, 200},
		"GET /api/v1/analytics":             {agentWorkspaceAnalytics, -1, 200},
	} {
		m.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "private, no-store")
			if err := a.serveAgent(w, r, op); err != nil {
				agentFailure(w, err)
			}
		})
	}
}

func isAgentAnalytics(action string) bool {
	return action == agentBoardAnalytics || action == agentWorkspaceAnalytics
}

func agentReportWindow(raw string, all bool) (reportWindow, error) {
	if len(raw) > 16<<10 {
		return reportWindow{}, badInput
	}
	q, err := url.ParseQuery(raw)
	if err != nil {
		return reportWindow{}, badInput
	}
	for key, values := range q {
		switch key {
		case "from", "to", "tz":
			if len(values) != 1 {
				return reportWindow{}, badInput
			}
		case "done_list_id":
			// parseWindow applies the shared completion-column limit and checks IDs.
		case "auto_done":
			if !all || len(values) != 1 || values[0] != "1" {
				return reportWindow{}, badInput
			}
		case "done_for":
			if !all || q.Get("auto_done") != "1" || len(values) > 200 {
				return reportWindow{}, badInput
			}
		default:
			return reportWindow{}, badInput
		}
	}
	p, err := parseWindow(q)
	if err != nil {
		return reportWindow{}, problem(400, "invalid_report_window", err.Error())
	}
	if q.Has("auto_done") {
		if p.overrides, err = reportDonePreferences(q["done_for"]); err != nil {
			return reportWindow{}, problem(400, "invalid_report_preference", err.Error())
		}
	}
	return p, nil
}

func (c *agentCall) analytics(raw string) (*boardReport, error) {
	all := c.action == agentWorkspaceAnalytics
	p, err := agentReportWindow(raw, all)
	if err != nil {
		return nil, err
	}
	if !all {
		// Agent scope already authorized this board within this read snapshot.
		b, err := getBoard(c.ctx, c.tx, c.boardID)
		if err != nil {
			return nil, err
		}
		return buildBoardReport(c.ctx, c.tx, []Board{b}, p, false)
	}
	boards, err := listBoards(c.ctx, c.tx, c.key.ownerID, "all")
	if err != nil {
		return nil, err
	}
	// listBoards enforces the issuer's current ownership and group/project
	// permissions. Apply the *key's* restriction too, before loading any data.
	if !c.key.AllBoards {
		boards = slices.DeleteFunc(boards, func(b Board) bool {
			_, allowed := slices.BinarySearch(c.key.BoardIDs, b.ID)
			return !allowed
		})
	}
	return buildBoardReport(c.ctx, c.tx, boards, p, true)
}
