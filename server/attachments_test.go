package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestAttachmentTypes(t *testing.T) {
	for _, v := range []struct{ name, body, want string }{
		{"photo.PNG", "\x89PNG\r\n\x1a\n", "image/png"}, {"speech.mp3", "ID3\x03", "audio/mpeg"}, {"clip.webm", "\x1a\x45\xdf\xa3", "video/webm"},
		{"документ.pdf", "%PDF-1.7", opaqueAttachment}, {"archive.zip", "zip", opaqueAttachment}, {"plain.txt", "text", opaqueAttachment},
		{"empty.txt", "", ""}, {"hidden.svg", "drawing", ""}, {"path/to.txt", "text", ""}, {"path\\to.txt", "text", ""}, {"image.png", "not an image", ""},
		{"bad\u202ename.txt", "text", ""}, {"script.html", "text", ""}, {"no.exe", "text", ""},
	} {
		t.Run(v.name, func(t *testing.T) {
			got, ok := attachmentType(v.name, []byte(v.body))
			if got != v.want || ok != (v.want != "") {
				t.Errorf("got type %q, ok=%v", got, ok)
			}
		})
	}
}

type fileFixture struct {
	name string
	data []byte
}

func attachmentRequest(t *testing.T, target string, files []fileFixture, caption *string) *http.Request {
	t.Helper()
	var body bytes.Buffer
	m := multipart.NewWriter(&body)
	if caption != nil {
		if e := m.WriteField("comment", *caption); e != nil {
			t.Fatal(e)
		}
	}
	for _, f := range files {
		p, e := m.CreateFormFile("file", f.name)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = p.Write(f.data); e != nil {
			t.Fatal(e)
		}
	}
	if e := m.Close(); e != nil {
		t.Fatal(e)
	}
	r := httptest.NewRequest("POST", target, &body)
	r.Header.Set("Content-Type", m.FormDataContentType())
	return r
}
func TestFileUploadBoundaries(t *testing.T) {
	good := fileFixture{"a.txt", []byte("ok")}
	blank := " "
	long := strings.Repeat("a", 4097)
	multibyte := strings.Repeat("Я", 2100)
	for _, c := range []struct {
		name    string
		files   []fileFixture
		caption *string
		status  int
	}{{"missing", nil, nil, 400}, {"double", []fileFixture{good, good}, nil, 400}, {"empty comment", []fileFixture{good}, &blank, 400}, {"long comment", []fileFixture{good}, &long, 400}, {"valid multibyte comment", []fileFixture{good}, &multibyte, 0}, {"limit", []fileFixture{{"a.txt", bytes.Repeat([]byte("x"), attachmentMax)}}, nil, 0}, {"oversize", []fileFixture{{"a.txt", bytes.Repeat([]byte("x"), attachmentMax+1)}}, nil, 413}} {
		t.Run(c.name, func(t *testing.T) {
			_, got, _ := readFileUpload(httptest.NewRecorder(), attachmentRequest(t, "/x", c.files, c.caption))
			if got != c.status {
				t.Fatalf("got %d want %d", got, c.status)
			}
		})
	}
}
func TestAttachmentContracts(t *testing.T) {
	port, e := strconv.Atoi(os.Getenv("TRELLOLITE_TEST_PORT"))
	if e != nil || port < 1024 || port > 65535 {
		t.Skip("set TRELLOLITE_TEST_PORT to isolated local postgres")
	}
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	db, e := sql.Open("pgx", fmt.Sprintf("host=127.0.0.1 port=%d dbname=postgres sslmode=disable", port))
	check(e)
	defer db.Close()
	db.SetMaxOpenConns(1)
	ns := fmt.Sprintf("files_test_%d", time.Now().UnixNano())
	_, e = db.Exec("create schema " + ns)
	check(e)
	defer db.Exec("drop schema " + ns + " cascade")
	_, e = db.Exec("set search_path to " + ns)
	check(e)
	s := NewStore(db)
	ctx := t.Context()
	check(s.Migrate(ctx))
	check(s.Migrate(ctx))
	a := newAPI(s, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h := testAPI(a)
	user := func(name string) (User, string) {
		u, e := s.CreateUser(ctx, name+"@example.invalid", "", name)
		check(e)
		check(s.MarkEmailVerified(ctx, u.Email))
		token, _, e := s.CreateSession(ctx, u.ID, time.Hour)
		check(e)
		return u, token
	}
	alice, A := user("alice")
	bob, B := user("bob")
	makeCard := func(uid int64) (Board, List, Card) {
		b, e := s.CreateBoard(ctx, uid, "files")
		check(e)
		l, e := s.CreateList(ctx, b.ID, "active")
		check(e)
		c, e := s.CreateCard(ctx, l.ID, "card", "", false)
		check(e)
		return b, l, c
	}
	board, _, c := makeCard(alice.ID)
	if os.Getenv("TRELLOLITE_ATTACHMENT_BROWSER") == "1" {
		_, _, bc := makeCard(alice.ID)
		mx := http.NewServeMux()
		a.routes(mx)
		mx.Handle("GET /web/", http.StripPrefix("/web/", http.FileServer(http.Dir("../web"))))
		mx.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "../web/index.html") })
		ts := httptest.NewServer(withBrowserSecurity(mx))
		defer ts.Close()
		browserCtx, cancel := context.WithTimeout(ctx, 40*time.Second)
		defer cancel()
		cmd := exec.CommandContext(browserCtx, "node", "../scripts/attachments.browser.cjs", ts.URL, bc.Code)
		cmd.Env = append(os.Environ(), "TL_FILE_FIXTURE_SESSION="+A)
		if b, e := cmd.CombinedOutput(); e != nil {
			t.Fatalf("browser: %v: %s", e, b)
		} else {
			t.Log(string(b))
		}
		// pagehide uses keepalive. The response can be invisible to the navigating page;
		// check the persisted outcome, not Playwright's response stream.
		var leftovers int
		check(db.QueryRow("select count(*) from card_attachments where card_id=$1 and draft_expires_at is not null", bc.ID).Scan(&leftovers))
		if leftovers != 0 {
			t.Fatalf("browser left %d staged files after close/reload", leftovers)
		}
		// Isolate paste from the legacy browser exercise's per-actor limit.
		pasteUser, pasteSession := user("paste")
		_, _, pasteCard := makeCard(pasteUser.ID)
		pasteCtx, cancelPaste := context.WithTimeout(ctx, 50*time.Second)
		defer cancelPaste()
		paste := exec.CommandContext(pasteCtx, "node", "../scripts/paste-attachments.browser.cjs", ts.URL, pasteCard.Code)
		paste.Env = append(os.Environ(), "TL_FILE_FIXTURE_SESSION="+pasteSession)
		if out, err := paste.CombinedOutput(); err != nil {
			t.Fatalf("paste browser: %v: %s", err, out)
		} else {
			t.Log(string(out))
		}
		check(db.QueryRow("select count(*) from card_attachments where card_id=$1 and draft_expires_at is not null", pasteCard.ID).Scan(&leftovers))
		if leftovers != 0 {
			t.Fatalf("browser paste left %d staged files", leftovers)
		}

	}
	_, target, other := makeCard(bob.ID)
	base := fmt.Sprintf("/api/cards/%d/attachments", c.ID)
	otherBase := fmt.Sprintf("/api/cards/%d/attachments", other.ID)
	run := func(token string, r *http.Request, want int) *httptest.ResponseRecorder {
		t.Helper()
		if token != "" {
			r.AddCookie(&http.Cookie{Name: a.sessionCookieName(), Value: token})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: %d want %d (%s)", r.Method, r.URL, w.Code, want, w.Body.String())
		}
		return w
	}
	get := func(token, p string, want int) *httptest.ResponseRecorder {
		t.Helper()
		return run(token, httptest.NewRequest("GET", p, nil), want)
	}
	png := fileFixture{"private-image.png", []byte("\x89PNG\r\n\x1a\nimagefixture")}
	put := func(token string, f fileFixture, cap *string, want int) attachment {
		t.Helper()
		w := run(token, attachmentRequest(t, base, []fileFixture{f}, cap), want)
		var v attachment
		if want == 201 {
			check(json.Unmarshal(w.Body.Bytes(), &v))
		}
		return v
	}
	get("", base, 401)
	get(B, base, 403)
	put(B, png, nil, 403)
	put("", png, nil, 401)
	v := put(A, png, nil, 201)
	if v.ID <= 0 || v.CommentID != nil || v.Size != len(png.data) {
		t.Fatal("wrong card file")
	}
	file := fmt.Sprintf("%s/%d", base, v.ID)
	d := get(A, file, 200)
	if !bytes.Equal(d.Body.Bytes(), png.data) || !strings.HasPrefix(d.Header().Get("Content-Disposition"), "attachment;") || d.Header().Get("Content-Type") != opaqueAttachment {
		t.Fatal("download contract")
	}
	p := get(A, file+"?preview=1", 200)
	if p.Header().Get("Content-Type") != "image/png" || !strings.HasPrefix(p.Header().Get("Content-Disposition"), "inline;") || p.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("preview contract")
	}
	r := httptest.NewRequest("GET", file+"?preview=1", nil)
	r.Header.Set("Range", "bytes=0-3")
	if w := run(A, r, 206); !bytes.Equal(w.Body.Bytes(), png.data[:4]) {
		t.Fatal("range")
	}
	get("", file, 401)
	get(B, file, 403)
	get(B, fmt.Sprintf("%s/%d", otherBase, v.ID), 404)
	cap := "Приложен отчёт"
	doc := put(A, fileFixture{"отчёт.pdf", []byte("%PDF-1.7")}, &cap, 201)
	if doc.CommentID == nil {
		t.Fatal("missing comment id")
	}
	var cardID, userID int64
	var body string
	check(db.QueryRow("select card_id,user_id,body from comments where id=$1", *doc.CommentID).Scan(&cardID, &userID, &body))
	if cardID != c.ID || userID != alice.ID || body != cap {
		t.Fatal("wrong comment")
	}
	w := get(A, fmt.Sprintf("%s/%d?preview=1", base, doc.ID), 200)
	if w.Header().Get("Content-Type") != opaqueAttachment || !strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatal("document not forced to download")
	}
	var files []attachment
	check(json.Unmarshal(get(A, base, 200).Body.Bytes(), &files))
	if len(files) != 2 {
		t.Fatal("wrong list")
	}
	publicToken, e := s.GetOrCreateCardShare(ctx, c.ID)
	check(e)
	pub := get("", "/api/public/share/"+publicToken, 200).Body.String()
	if strings.Contains(pub, png.name) || strings.Contains(pub, doc.Name) || strings.Contains(pub, "/attachments") {
		t.Fatal("public exposure")
	}
	// A failure after inserting the comment rolls both inserts back.
	_, e = db.Exec("alter table card_attachments add constraint fixture_reject check (filename <> 'rejected.txt')")
	check(e)
	put(A, fileFixture{"rejected.txt", []byte("data")}, &cap, 500)
	var count int
	check(db.QueryRow("select count(*) from comments where card_id=$1", c.ID).Scan(&count))
	if count != 1 {
		t.Fatal("partial comment after failed upload")
	}
	_, e = db.Exec("insert into card_attachments(card_id,filename,media_type,size_bytes,payload) select $1,'a.txt','application/octet-stream',1,decode('00','hex') from generate_series(1,$2::int)", c.ID, attachmentCountMax-2)
	check(e)
	put(A, png, &cap, 409)
	check(db.QueryRow("select count(*) from comments where card_id=$1", c.ID).Scan(&count))
	if count != 1 {
		t.Fatal("comment persisted despite quota")
	}
	g, e := s.CreateGroupOwned(ctx, alice.ID, "collaborators")
	check(e)
	check(s.AddUserToGroup(ctx, g.ID, bob.ID))
	r = httptest.NewRequest("POST", fmt.Sprintf("/api/boards/%d/groups", board.ID), strings.NewReader(fmt.Sprintf(`{"group_id":%d}`, g.ID)))
	r.Header.Set("Content-Type", "application/json")
	run(A, r, 200)
	get(B, file, 200)
	check(s.RemoveUserFromGroup(ctx, g.ID, bob.ID))
	get(B, file, 403)
	// Existing files travel with their card; old user's saved private URL loses access.
	_, e = db.Exec("update cards set list_id=$2 where id=$1", c.ID, target.ID)
	check(e)
	get(A, file, 403)
	get(B, file, 200)
	_, e = db.Exec("delete from cards where id=$1", c.ID)
	check(e)
	check(db.QueryRow("select count(*) from card_attachments where card_id=$1", c.ID).Scan(&count))
	if count != 0 {
		t.Fatal("deleted card left unattached files")
	}
}
