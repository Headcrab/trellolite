package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestAgentAttachmentContract(t *testing.T) {
	port, err := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if err != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT to isolated local PostgreSQL")
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	ns := fmt.Sprintf("agent_attachment_%d", time.Now().UnixNano())
	db, err := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable search_path=%s", port, ns))
	check(err)
	defer db.Close()
	_, err = db.Exec("create schema " + ns)
	check(err)
	defer db.Exec("drop schema " + ns + " cascade")
	ctx := t.Context()
	store := NewStore(db)
	check(store.Migrate(ctx))
	check(store.Migrate(ctx))
	a := newAPI(store, slog.New(slog.NewTextHandler(io.Discard, nil)))
	// Exercise the same method and ACL dispatch used by the real entry point.
	httpServer := httptest.NewServer(testAPI(a))
	defer httpServer.Close()
	user, err := store.CreateUser(ctx, "owner@example.invalid", "", "Owner")
	check(err)
	check(store.MarkEmailVerified(ctx, user.Email))
	sessionToken, _, err := store.CreateSession(ctx, user.ID, time.Hour)
	check(err)
	board, err := store.CreateBoard(ctx, user.ID, "Allowed")
	check(err)
	other, err := store.CreateBoard(ctx, user.ID, "Hidden")
	check(err)
	list, err := store.CreateList(ctx, board.ID, "Active")
	check(err)
	otherList, err := store.CreateList(ctx, other.ID, "Hidden")
	check(err)
	card, err := store.CreateCard(ctx, list.ID, "Active", "", false)
	check(err)
	peerCard, err := store.CreateCard(ctx, list.ID, "Peer card", "", false)
	check(err)
	otherCard, err := store.CreateCard(ctx, otherList.ID, "Hidden", "", false)
	check(err)
	path := func(id int64) string { return "/api/v1/cards/" + agentNumber(id) }
	files := path(card.ID) + "/attachments"
	drafts := path(card.ID) + "/attachment-drafts"
	create := "/api/v1/lists/" + agentNumber(list.ID) + "/cards/with-attachment"
	type result struct {
		status int
		header http.Header
		body   []byte
	}
	request := func(token, method, url, idem, kind string, body io.Reader, session bool, byteRange string) (result, error) {
		r, e := http.NewRequest(method, httpServer.URL+url, body)
		if e != nil {
			return result{}, e
		}
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		if session {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: sessionToken})
		}
		if idem != "" {
			r.Header.Set("Idempotency-Key", idem)
		}
		if kind != "" {
			r.Header.Set("Content-Type", kind)
		}
		if byteRange != "" {
			r.Header.Set("Range", byteRange)
		}
		res, e := httpServer.Client().Do(r)
		if e != nil {
			return result{}, e
		}
		defer res.Body.Close()
		b, e := io.ReadAll(res.Body)
		return result{res.StatusCode, res.Header, b}, e
	}
	expect := func(r result, status int, out any) {
		t.Helper()
		if r.status != status {
			t.Fatalf("got %d want %d: %s", r.status, status, r.body)
		}
		if out != nil {
			check(json.Unmarshal(r.body, out))
		}
	}
	call := func(token, method, url, idem, body string, status int, out any) result {
		t.Helper()
		r, e := request(token, method, url, idem, "application/json", strings.NewReader(body), false, "")
		check(e)
		expect(r, status, out)
		return r
	}
	type grant struct {
		Token string
		Agent agentKey
	}
	issue := func(name string, write bool) grant {
		t.Helper()
		r, e := request("", "POST", "/api/me/agents", "", "application/json", strings.NewReader(fmt.Sprintf(`{"name":%q,"board_ids":[%d],"write":%t}`, name, board.ID, write)), true, "")
		check(e)
		var g grant
		expect(r, 201, &g)
		return g
	}
	g, peer, read := issue("Builder", true), issue("Peer", true), issue("Read only", false)
	upload := func(token, url, idem, name string, data []byte, fields map[string]string) (result, error) {
		var b bytes.Buffer
		m := multipart.NewWriter(&b)
		p, e := m.CreateFormFile("file", name)
		if e != nil {
			return result{}, e
		}
		_, e = p.Write(data)
		if e != nil {
			return result{}, e
		}
		for k, v := range fields {
			if e = m.WriteField(k, v); e != nil {
				return result{}, e
			}
		}
		if e = m.Close(); e != nil {
			return result{}, e
		}
		return request(token, "POST", url, idem, m.FormDataContentType(), &b, false, "")
	}
	push := func(token, url, idem, name string, data []byte, fields map[string]string, status int, out any) result {
		t.Helper()
		r, e := upload(token, url, idem, name, data, fields)
		check(e)
		expect(r, status, out)
		return r
	}
	txt := []byte("test payload")
	png := []byte("\x89PNG\r\n\x1a\nsynthetic png payload") // sniff fixture, not a decoded image.
	r, e := request("", "GET", files, "", "", nil, true, "")
	check(e)
	expect(r, 401, nil)
	call(read.Token, "GET", files+"?token=not-allowed", "", "", 400, nil)
	call(g.Token, "GET", path(otherCard.ID)+"/attachments", "", "", 403, nil)
	push(read.Token, files, "readonly", "file.txt", txt, nil, 403, nil)
	push(g.Token, files, "", "file.txt", txt, nil, 400, nil)
	push(g.Token, files, "unsafe-file", "../file.txt", txt, nil, 415, nil)
	push(g.Token, files, "not-a-png", "file.png", txt, nil, 415, nil)
	push(g.Token, files, "oversize", "file.txt", make([]byte, attachmentMax+1), nil, 413, nil)
	push(g.Token, files, "bad-comment", "file.txt", txt, map[string]string{"comment": strings.Repeat("😀", 2049)}, 400, nil)
	push(g.Token, files, "inject-author", "file.txt", txt, map[string]string{"comment_id": "1", "author_mode": "owner"}, 400, nil)
	var items []attachment
	call(read.Token, "GET", files, "", "", 200, &items)
	if len(items) != 0 {
		t.Fatal("invalid upload left visible files")
	}

	var f attachment
	push(g.Token, files, "box-file", "данные.txt", txt, nil, 201, &f)
	if f.ID <= 0 || f.CommentID != nil || f.Type != opaqueAttachment || f.Size != len(txt) || f.CardID != card.ID {
		t.Fatalf("bad file metadata: %+v", f)
	}
	fURL := files + "/" + agentNumber(f.ID)
	r, e = request(read.Token, "GET", fURL+"?preview=1", "", "", nil, false, "bytes=0-3")
	check(e)
	expect(r, 206, nil)
	if string(r.body) != "test" || r.header.Get("Content-Type") != opaqueAttachment || !strings.HasPrefix(r.header.Get("Content-Disposition"), "attachment;") ||
		r.header.Get("Cache-Control") != "private, no-store" || r.header.Get("X-Content-Type-Options") != "nosniff" || !strings.Contains(r.header.Get("Content-Security-Policy"), "sandbox") ||
		!strings.Contains(r.header.Get("Content-Disposition"), "filename*=") {
		t.Fatalf("unsafe or invalid download: %v", r.header)
	}
	call(read.Token, "HEAD", fURL, "", "", 200, nil)
	call(read.Token, "GET", path(peerCard.ID)+"/attachments/"+agentNumber(f.ID), "", "", 404, nil)

	const repeats = 4
	var wg sync.WaitGroup
	results := make(chan result, repeats)
	for range repeats {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, e := upload(g.Token, files, "atomic-comment", "preview.png", png, map[string]string{"comment": strings.Repeat("Я", 2100)})
			if e != nil {
				t.Error(e)
				return
			}
			results <- r
		}()
	}
	wg.Wait()
	close(results)
	var commentFile attachment
	count, fresh := 0, 0
	for r := range results {
		var x attachment
		expect(r, 201, &x)
		count++
		if r.header.Get("Idempotency-Replayed") != "true" {
			fresh++
		}
		if commentFile.ID != 0 && commentFile.ID != x.ID {
			t.Fatal("retry created duplicate files")
		}
		commentFile = x
	}
	if count != repeats || fresh != 1 || commentFile.CommentID == nil {
		t.Fatal("invalid retry behavior")
	}
	r = call(read.Token, "GET", files+"/"+agentNumber(commentFile.ID)+"?preview=1", "", "", 200, nil)
	if !strings.HasPrefix(r.header.Get("Content-Disposition"), "inline;") || r.header.Get("Content-Type") != "image/png" || !bytes.Equal(r.body, png) {
		t.Fatal("inline media contract")
	}
	push(g.Token, files, "atomic-comment", "preview.png", png, map[string]string{"comment": "modified"}, 409, nil)

	var draft attachment
	push(g.Token, drafts, "stage-draft", "stage.txt", txt, nil, 201, &draft)
	draftURL := drafts + "/" + agentNumber(draft.ID)
	commit := draftURL + "/commit"
	r = push(g.Token, drafts, "stage-draft", "stage.txt", txt, nil, 201, nil)
	if r.header.Get("Idempotency-Replayed") != "true" {
		t.Fatal("draft duplicated on retry")
	}
	call(read.Token, "GET", files+"/"+agentNumber(draft.ID), "", "", 404, nil)
	call(peer.Token, "DELETE", draftURL, "", "", 204, nil)
	call(peer.Token, "POST", commit, "peer-try", "{\"body\":\"other agent\"}", 404, nil)
	call(read.Token, "POST", commit, "read-try", "{\"body\":\"read only\"}", 403, nil)
	call(g.Token, "POST", commit, "bad-draft", "{\"body\":\" \"}", 400, nil)
	var id map[string]int64
	call(g.Token, "POST", commit, "good-draft", "{\"body\":\"from draft\"}", 201, &id)
	if id["comment_id"] <= 0 {
		t.Fatal("missing draft comment")
	}
	r = call(g.Token, "POST", commit, "good-draft", "{\"body\":\"from draft\"}", 201, nil)
	if r.header.Get("Idempotency-Replayed") != "true" {
		t.Fatal("missing replay receipt")
	}
	call(g.Token, "POST", commit, "good-draft", "{\"body\":\"changed\"}", 409, nil)
	call(g.Token, "POST", commit, "typed-different-key", "{\"body\":\"new attempt\"}", 404, nil)
	call(g.Token, "DELETE", draftURL, "", "", 204, nil)
	call(read.Token, "GET", files+"/"+agentNumber(draft.ID), "", "", 200, nil)
	var discarded attachment
	push(peer.Token, drafts, "stage-cancel", "drop.txt", txt, nil, 201, &discarded)
	discardURL := drafts + "/" + agentNumber(discarded.ID)
	call(peer.Token, "DELETE", discardURL, "", "", 204, nil)
	call(peer.Token, "DELETE", discardURL, "", "", 204, nil)
	call(peer.Token, "POST", discardURL+"/commit", "canceled", "{\"body\":\"gone\"}", 404, nil)
	var comments []Comment
	call(read.Token, "GET", path(card.ID)+"/comments", "", "", 200, &comments)
	if len(comments) != 2 {
		t.Fatalf("expected precisely two comments, got %d", len(comments))
	}
	for _, c := range comments {
		if c.AuthorMode != "agent" || c.Author != "Builder" || c.UserID != nil {
			t.Fatalf("wrong provenance: %+v", c)
		}
	}

	var composed Card
	cf := map[string]string{"card": fmt.Sprintf(`{"title":"Atomic card","priority":3,"parent_id":%d,"description":"**MD**","description_is_md":true}`, card.ID)}
	push(g.Token, create, "card-file", "new.txt", txt, cf, 201, &composed)
	if composed.Priority != 3 || composed.ID == 0 || composed.ParentID == nil || *composed.ParentID != card.ID || !composed.DescriptionIsMD || composed.Code == "" {
		t.Fatalf("wrong card response %+v", composed)
	}
	r = push(g.Token, create, "card-file", "new.txt", txt, cf, 201, nil)
	if r.header.Get("Idempotency-Replayed") != "true" {
		t.Fatal("attachment card retried")
	}
	push(g.Token, create, "foreign-parent", "new.txt", txt, map[string]string{"card": fmt.Sprintf(`{"title":"Forbidden parent","parent_id":%d}`, otherCard.ID)}, 400, nil)
	push(g.Token, create, "foreign-assignee", "new.txt", txt, map[string]string{"card": `{"title":"Forbidden assignee","assignee_id":900000}`}, 400, nil)

	// Force an insert failure after the service would create a comment/card.
	_, err = db.Exec("alter table card_attachments add check(filename<>'reject.txt')")
	check(err)
	push(g.Token, create, "rolled-back-card", "reject.txt", txt, map[string]string{"card": `{"title":"Rolled back card"}`}, 500, nil)
	push(g.Token, files, "rolled-back-comment", "reject.txt", txt, map[string]string{"comment": "Rolled back comment"}, 500, nil)
	call(read.Token, "GET", path(card.ID)+"/comments", "", "", 200, &comments)
	if len(comments) != 2 {
		t.Fatal("failed file insert leaked a comment")
	}
	var n int
	check(db.QueryRow("select count(*) from cards where title in ('Forbidden parent','Forbidden assignee','Rolled back card')").Scan(&n))
	if n != 0 {
		t.Fatal("failed file insert leaked a card")
	}
	check(db.QueryRow("select count(*) from card_attachments where card_id=$1", composed.ID).Scan(&n))
	if n != 1 {
		t.Fatal("atomic card file missing or duplicated")
	}

	_, err = db.Exec(`insert into card_attachments (card_id,filename,media_type,size_bytes,payload)
		select $1,'quota.txt','application/octet-stream',1,decode('61','hex') from generate_series(1,32)`, peerCard.ID)
	check(err)
	push(g.Token, path(peerCard.ID)+"/attachments", "limit-count", "one-more.txt", txt, nil, 409, nil)
	// Fill the card and then the board with compressible fixture bytes.
	_, err = db.Exec(`insert into card_attachments(card_id,filename,media_type,size_bytes,payload)
		select $1,'large.txt','application/octet-stream',$2,decode(repeat('61',$2),'hex') from generate_series(1,8)`, composed.ID, attachmentMax)
	check(err)
	push(g.Token, path(composed.ID)+"/attachments", "limit-bytes", "one-more.txt", txt, nil, 409, nil)
	archived, err := store.CreateCard(ctx, list.ID, "Archived quota", "", false)
	check(err)
	_, err = db.Exec(`update cards set archived_board_id=$1,archived_list_id=list_id,archived_list_title='Active',archive_root_id=id,
		archived_at=now(),list_id=null where id=$2`, board.ID, archived.ID)
	check(err)
	_, err = db.Exec(`insert into card_attachments(card_id,filename,media_type,size_bytes,payload)
		select $1,'large.txt','application/octet-stream',$2,decode(repeat('61',$2),'hex') from generate_series(1,24)`, archived.ID, attachmentMax)
	check(err)
	push(g.Token, files, "limit-board", "one-more.txt", txt, nil, 409, nil)
	push(g.Token, create, "limit-board-new", "one-more.txt", txt, map[string]string{"card": `{"title":"Board is full"}`}, 409, nil)
	call(g.Token, "GET", path(archived.ID)+"/attachments", "", "", 403, nil)
	_, err = db.Exec("delete from agent_boards where agent_id=$1", g.Agent.ID)
	check(err)
	call(g.Token, "GET", fURL, "", "", 403, nil)
	push(g.Token, files, "box-file", "данные.txt", txt, nil, 403, nil)
	_, err = db.Exec("update agent_keys set revoked_at=now() where id=$1", peer.Agent.ID)
	check(err)
	call(peer.Token, "GET", files, "", "", 401, nil)
	push(peer.Token, drafts, "after-revoke", "gone.txt", txt, nil, 401, nil)
}
