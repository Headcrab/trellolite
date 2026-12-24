package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	osexec "os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestSmartFolders(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT for isolated PostgreSQL")
	}
	must := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	ctx := t.Context()
	ns := fmt.Sprintf("smart_folders_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	must(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	must(err)
	defer db.Exec("drop schema " + ns + " cascade")
	s := NewStore(db)
	must(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	handler := testAPI(a)
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.ServeFile(w, r, "../web/index.html")
			return
		}
		if strings.HasPrefix(r.URL.Path, "/web/") {
			http.FileServer(http.Dir("..")).ServeHTTP(w, r)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer ts.Close()
	user := func(name string) (User, string) {
		u, e := s.CreateUser(ctx, name+"@example.invalid", "", name)
		must(e)
		must(s.MarkEmailVerified(ctx, u.Email))
		token, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		must(e)
		return u, token
	}
	owner, own := user("Owner")
	other, peer := user("Unrelated")
	member, sharedSession := user("Member")
	second, _, err := s.CreateSession(ctx, owner.ID, time.Hour)
	must(err)
	call := func(t *testing.T, cred, method, path, body string, status int, out any) string {
		t.Helper()
		r, e := http.NewRequestWithContext(t.Context(), method, ts.URL+"/api/"+path, strings.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
		r.Header.Set("Content-Type", "application/json")
		if strings.HasPrefix(cred, "tla_") {
			r.Header.Set("Authorization", "Bearer "+cred)
		} else if cred != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: cred})
		}
		resp, e := ts.Client().Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		data, e := io.ReadAll(resp.Body)
		if e != nil {
			t.Fatal(e)
		}
		if strings.Contains(path, "smart-folders") && !strings.Contains(resp.Header.Get("Cache-Control"), "no-store") {
			t.Fatal("missing no-store on smart-folder API")
		}
		if resp.StatusCode != status {
			t.Fatalf("%s %s: got HTTP %d want %d, %s", method, path, resp.StatusCode, status, data)
		}
		if out != nil {
			if err := json.Unmarshal(data, out); err != nil {
				t.Fatal(err)
			}
		}
		return string(data)
	}
	board := func(u User, title string) Board { b, e := s.CreateBoard(ctx, u.ID, title); must(e); return b }
	list := func(b Board, title string) List { l, e := s.CreateList(ctx, b.ID, title); must(e); return l }
	b := board(owner, "Main board")
	b2 := board(owner, "Other owned board")
	private := board(other, "Hidden board")
	backlog := list(b, "Бэклог")
	work := list(b, "В работе")
	review := list(b, "На проверке")
	done := list(b, "Готово")
	custom := list(b, "Custom lane")
	l2 := list(b2, "In progress")
	hidden := list(private, "В работе")
	g, e := s.CreateGroupOwned(ctx, owner.ID, "Team")
	must(e)
	must(s.AddUserToGroup(ctx, g.ID, member.ID))
	must(s.AddBoardToGroup(ctx, b.ID, g.ID))
	type grant struct {
		Token string
		Agent agentKey
	}
	profile := func(name string, all bool, ids string) (grant, agentProfile) {
		t.Helper()
		var g grant
		var p agentProfile
		call(t, own, "POST", "me/agents", fmt.Sprintf(`{"name":%q,"write":false,"all_boards":%t,"board_ids":%s}`, name, all, ids), 201, &g)
		call(t, own, "POST", "me/agent-profiles", fmt.Sprintf(`{"name":%q,"email":%q,"key_ids":[%d]}`, name, name+"@example.invalid", g.Agent.ID), 201, &p)
		return g, p
	}
	keyA, agentA := profile("AgentAlpha", false, fmt.Sprintf("[%d]", b.ID))
	keyB, agentB := profile("AgentBeta", true, "[]")
	var unlinked grant
	call(t, own, "POST", "me/agents", `{"name":"Unlinked","all_boards":true,"write":false,"board_ids":[]}`, 201, &unlinked)
	exec := func(q string, args ...any) { t.Helper(); _, e := db.Exec(q, args...); must(e) }
	create := func(l List, title string, userID, agentID int64) Card {
		c, e := s.CreateCard(ctx, l.ID, title, "Fixture search text", false)
		must(e)
		exec("update cards set assignee_user_id=nullif($2,0),assignee_agent_id=nullif($3,0) where id=$1", c.ID, userID, agentID)
		return c
	}
	human := create(work, "Human task", owner.ID, 0)
	alpha := create(work, "Alpha work", 0, agentA.ID)
	beta := create(work, "Beta work", 0, agentB.ID)
	waiting := create(backlog, "Alpha backlog", 0, agentA.ID)
	noAge := create(backlog, "Legacy without history", 0, agentA.ID)
	complete := create(done, "Completed old", 0, agentA.ID)
	ordinaryReview := create(review, "Review without reviewer", 0, agentA.ID)
	toHuman := create(review, "Review to owner", 0, agentB.ID)
	toAgent := create(review, "Review to Alpha", 0, agentB.ID)
	far := create(l2, "Restricted Alpha outside", 0, agentA.ID)
	privateCard := create(hidden, "Private card", 0, 0)
	unassigned := create(custom, "Unassigned custom", 0, 0)
	archived := create(work, "Archived ignored", 0, agentA.ID)
	movedColumn := list(b, "Transferred column")
	carried := create(movedColumn, "Known original before transfer", 0, agentA.ID)
	exec("update card_list_events set occurred_at=now()-interval '30 days' where card_id=$1", carried.ID)
	// This invokes the production trigger on a whole-column transfer: the
	// import event alone does not identify the original entry time.
	exec("update lists set board_id=$2 where id=$1", movedColumn.ID, b2.ID)
	exec("update cards set due_at=now()-interval '1 day',color='#aabbcc' where id=$1", alpha.ID)
	exec("update cards set due_at=now()+interval '2 days' where id=$1", human.ID)
	exec("update cards set due_at=now()-interval '2 days' where id=$1", complete.ID)
	exec("update card_list_events set occurred_at=now()-interval '20 days' where card_id=$1", waiting.ID)
	exec("update card_list_events set occurred_at=now()-interval '8 days' where card_id=$1", alpha.ID)
	exec("delete from card_list_events where card_id=$1", noAge.ID)
	exec("update cards set created_at=now()-interval '100 days' where id=$1", noAge.ID)
	exec("insert into card_review_requests(card_id,board_id,list_id,executor_profile_id,reviewer_name,reviewer_user_id) values($1,$2,$3,$4,'Owner',$5)", toHuman.ID, b.ID, review.ID, agentB.ID, owner.ID)
	exec("insert into card_review_requests(card_id,board_id,list_id,executor_profile_id,reviewer_name,reviewer_profile_id) values($1,$2,$3,$4,'AgentAlpha',$5)", toAgent.ID, b.ID, review.ID, agentB.ID, agentA.ID)
	tx, e := db.BeginTx(ctx, nil)
	must(e)
	_, _, e = archiveTree(ctx, tx, b.ID, archived.ID, work.ID, "Owner")
	must(e)
	must(tx.Commit())

	type result struct {
		Cards []struct {
			ID                  int64
			Code, Title, Status string
			Days                *int `json:"days_in_list"`
		}
		Total, Unknown int64 `json:"-"`
		Count          int64 `json:"total"`
		UnknownAge     int64 `json:"unknown_age"`
	}
	query := func(t *testing.T, cred, params string) result {
		t.Helper()
		path := "me/smart-folders/cards?"
		if strings.HasPrefix(cred, "tla_") {
			path = "v1/smart-folders/cards?"
		}
		var out result
		call(t, cred, "GET", path+params, "", 200, &out)
		return out
	}
	match := func(t *testing.T, out result, ids ...int64) {
		t.Helper()
		seen := map[int64]bool{}
		for _, c := range out.Cards {
			if seen[c.ID] {
				t.Fatal("duplicate reference")
			}
			seen[c.ID] = true
		}
		if len(seen) != len(ids) || out.Count != int64(len(ids)) {
			t.Fatalf("unexpected matches count=%d cards=%+v want=%v", out.Count, out.Cards, ids)
		}
		for _, id := range ids {
			if !seen[id] {
				t.Fatalf("missing %d", id)
			}
		}
	}
	filter := func(v any) string {
		raw, e := json.Marshal(v)
		must(e)
		return "filters=" + url.QueryEscape(string(raw))
	}

	t.Run("real API and permissions", func(t *testing.T) {
		cardSnapshot := func() string {
			var digest string
			must(db.QueryRow("select md5(string_agg(to_jsonb(c)::text,'' order by c.id)) from cards c").Scan(&digest))
			return digest
		}
		beforeCards := cardSnapshot()
		var beforeEvents int64
		must(db.QueryRow("select count(*) from card_list_events").Scan(&beforeEvents))
		call(t, "", "GET", "me/smart-folders", "", 401, nil)
		call(t, keyA.Token, "GET", "me/smart-folders", "", 401, nil)
		call(t, own, "GET", "v1/smart-folders", "", 401, nil)
		call(t, keyA.Token, "GET", "v1/smart-folders", "", 200, nil)
		call(t, keyA.Token, "POST", "v1/smart-folders", "{}", 405, nil)
		match(t, query(t, own, "preset=mine"), human.ID)
		match(t, query(t, keyA.Token, "preset=mine"), alpha.ID, waiting.ID, noAge.ID, ordinaryReview.ID)
		match(t, query(t, keyA.Token, "preset=my_work"), alpha.ID)
		match(t, query(t, keyB.Token, "preset=my_work"), beta.ID)
		match(t, query(t, keyA.Token, "preset=my_review"), toAgent.ID)
		match(t, query(t, own, "preset=my_review"), toHuman.ID)
		match(t, query(t, unlinked.Token, "preset=mine"))
		match(t, query(t, peer, ""), privateCard.ID)
		match(t, query(t, sharedSession, "preset=my_work"))
		match(t, query(t, own, "preset=overdue"), alpha.ID)
		match(t, query(t, own, "preset=next_week"), human.ID)
		match(t, query(t, own, "preset=unassigned"), unassigned.ID)
		age := query(t, own, "preset=old_backlog")
		match(t, age, waiting.ID)
		if age.UnknownAge != 1 || age.Cards[0].Days == nil || *age.Cards[0].Days != 20 {
			t.Fatalf("incorrect known/unknown age %+v", age)
		}
		match(t, query(t, keyA.Token, "preset=old_work"), alpha.ID)
		transferred := query(t, own, filter(map[string]any{"list_ids": []int64{movedColumn.ID}}))
		match(t, transferred, carried.ID)
		if transferred.Cards[0].Days != nil {
			t.Fatal("whole-column import invented original entry time")
		}
		transferred = query(t, own, filter(map[string]any{"list_ids": []int64{movedColumn.ID}, "min_days": 1}))
		match(t, transferred)
		if transferred.UnknownAge != 1 {
			t.Fatal("whole-column import unknown age not surfaced")
		}
		// Older imports did not record the source list, so this event cannot
		// prove a genuine entry rather than a whole-column move.
		exec("update card_list_events set from_list_id=null where card_id=$1 and kind='import'", carried.ID)
		legacyImport := query(t, own, filter(map[string]any{"list_ids": []int64{movedColumn.ID}}))
		match(t, legacyImport, carried.ID)
		if legacyImport.Cards[0].Days != nil {
			t.Fatal("ambiguous legacy import was treated as known entry")
		}
		match(t, query(t, keyA.Token, filter(map[string]any{"board_ids": []int64{b2.ID, private.ID}, "assignee": "any"})))
		match(t, query(t, keyA.Token, filter(map[string]any{"status": "work", "assignee": "selected", "agent_ids": []int64{agentA.ID, agentB.ID}, "user_ids": []int64{owner.ID}})), human.ID, alpha.ID, beta.ID)
		match(t, query(t, own, filter(map[string]any{"list_ids": []int64{custom.ID}, "text": "FIXTURE", "due": "none", "assignee": "unassigned"})), unassigned.ID)
		match(t, query(t, keyA.Token, filter(map[string]any{"color": "#AABBCC", "text": "alpha"})), alpha.ID)
		all := query(t, own, "limit=1&offset=0")
		if len(all.Cards) != 1 || all.Cards[0].ID != complete.ID || all.Count < 2 {
			t.Fatalf("wrong sorted page: %+v", all)
		}
		empty := query(t, own, "limit=1&offset=100")
		if len(empty.Cards) != 0 || empty.Count != all.Count {
			t.Fatalf("bad empty page %+v", empty)
		}
		raw := call(t, keyA.Token, "GET", "v1/smart-folders/options", "", 200, nil)
		if strings.Contains(raw, "Other owned board") || strings.Contains(raw, "Hidden board") || strings.Contains(raw, "@example.invalid") {
			t.Fatal("filter options escaped grant")
		}
		// Shared member can search only the accessible board and loses that
		// visibility immediately when group membership is revoked.
		visible := query(t, sharedSession, "")
		if visible.Count == 0 {
			t.Fatal("shared board missing")
		}
		must(s.RemoveUserFromGroup(ctx, g.ID, member.ID))
		match(t, query(t, sharedSession, ""))
		// Explicit stale grant / legacy age / invalid inputs cannot reveal data.
		for _, bad := range []string{"preset=unknown", "preset=mine&filters=%7B%7D", "offset=-1", "limit=101", "filters=%7B%22status%22%3A%22invalid%22%7D", filter(map[string]any{"board_ids": []int64{0}}), filter(map[string]any{"assignee": "selected"})} {
			call(t, keyA.Token, "GET", "v1/smart-folders/cards?"+bad, "", 400, nil)
		}
		_ = far
		exec("delete from agent_boards where agent_id=$1 and board_id=$2", keyA.Agent.ID, b.ID)
		match(t, query(t, keyA.Token, "preset=mine"))
		raw = call(t, keyA.Token, "GET", "v1/smart-folders/options", "", 200, nil)
		if strings.Contains(raw, "Main board") {
			t.Fatal("revoked key grant leaked board metadata")
		}
		exec("insert into agent_boards(agent_id,board_id) values($1,$2)", keyA.Agent.ID, b.ID)
		var afterEvents int64
		must(db.QueryRow("select count(*) from card_list_events").Scan(&afterEvents))
		if beforeCards != cardSnapshot() || beforeEvents != afterEvents {
			t.Fatal("read-only smart query altered originals/history")
		}
	})
	t.Run("private saved queries", func(t *testing.T) {
		var saved smartFolder
		body := `{"name":"My private saved view","filters":{"assignee":"me","status":"work"}}`
		call(t, own, "POST", "me/smart-folders", body, 201, &saved)
		path := "me/smart-folders/" + agentNumber(saved.ID)
		raw := call(t, second, "GET", "me/smart-folders", "", 200, nil)
		if !strings.Contains(raw, saved.Name) {
			t.Fatal("other session missing personal folder")
		}
		if raw = call(t, peer, "GET", "me/smart-folders", "", 200, nil); strings.Contains(raw, saved.Name) {
			t.Fatal("private configuration leaked")
		}
		if raw = call(t, keyA.Token, "GET", "v1/smart-folders", "", 200, nil); strings.Contains(raw, saved.Name) {
			t.Fatal("human folder leaked to agent")
		}
		call(t, peer, "PUT", path, body, 404, nil)
		call(t, peer, "DELETE", path, "", 404, nil)
		call(t, second, "PUT", path, `{"name":"Changed","filters":{"status":"review","sort":"newest"}}`, 200, &saved)
		call(t, own, "DELETE", path, "", 204, nil)
		call(t, own, "POST", "me/smart-folders", `{"name":" ","filters":{}}`, 400, nil)
		var counts int
		must(db.QueryRow("select count(*) from smart_folders").Scan(&counts))
		if counts != 0 {
			t.Fatal("hidden duplicate folder")
		}
	})
	t.Run("real browser", func(t *testing.T) {
		browser := os.Getenv("TRELLOLITE_SMART_BROWSER")
		if browser == "" {
			t.Skip("set TRELLOLITE_SMART_BROWSER for real UI coverage")
		}
		must(s.AddUserToGroup(ctx, g.ID, member.ID))
		fixture := map[string]any{"member": sharedSession, "memberID": member.ID, "group": g.ID, "url": ts.URL, "cookie": a.sessionCookieName(), "owner": own, "second": second, "peer": peer, "human": human.Code, "alpha": alpha.Code, "beta": beta.Code, "ownerBoard": b.ID, "work": work.ID, "private": privateCard.Code}
		raw, e := json.Marshal(fixture)
		must(e)
		cmd := osexec.CommandContext(t.Context(), "node", "../scripts/smart-folders.browser.cjs")
		cmd.Env = append(os.Environ(), "CHROMIUM_BIN="+browser)
		cmd.Stdin = strings.NewReader(string(raw))
		out, e := cmd.CombinedOutput()
		if e != nil {
			t.Fatalf("browser scenario: %v\n%s", e, out)
		}
		t.Log(string(out))
	})
}
