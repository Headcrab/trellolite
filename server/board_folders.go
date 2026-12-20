package main

import (
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Personal sidebar folders are not access groups, projects or global board positions.
// Using the name as a per-user bucket makes an empty folder disappear naturally.
const boardFolderSchema = `
create table if not exists personal_board_folders (
 user_id bigint not null references users(id) on delete cascade,
 board_id bigint not null references boards(id) on delete cascade,
 name text not null check (char_length(name) between 1 and 80),
 primary key (user_id,board_id)
);`

func validFolderName(name string) bool {
	return utf8.RuneCountInString(name) <= 80 && strings.IndexFunc(name, unicode.IsControl) < 0
}

func (a *api) boardFolders(w http.ResponseWriter, r *http.Request) {
	u, err := a.currentUser(r)
	if err != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	ctx := r.Context()
	fail := func(err error) {
		a.log.Error("personal board folders", "err", err)
		writeError(w, 500, "internal error")
	}
	if r.Method == "GET" {
		rows, err := a.store.db.QueryContext(ctx, `select f.board_id,f.name from personal_board_folders f join boards b on b.id=f.board_id where f.user_id=$1 and `+workspaceBoardACL, u.ID)
		if err != nil {
			fail(err)
			return
		}
		defer rows.Close()
		result := map[int64]string{}
		for rows.Next() {
			var id int64
			var name string
			if err := rows.Scan(&id, &name); err != nil {
				fail(err)
				return
			}
			result[id] = name
		}
		if err := rows.Err(); err != nil {
			fail(err)
			return
		}
		writeJSON(w, 200, result)
		return
	}
	var p struct {
		BoardIDs []int64 `json:"board_ids"`
		Name     *string `json:"name"`
		From     string  `json:"from"`
	}
	if readJSON(w, r, &p) != nil || p.Name == nil {
		writeError(w, 400, "invalid folder")
		return
	}
	name := strings.TrimSpace(*p.Name)
	rename := r.Method == http.MethodPatch
	if !validFolderName(name) || (rename && (name == "" || strings.TrimSpace(p.From) == "" || !validFolderName(p.From))) {
		writeError(w, 400, "invalid folder name")
		return
	}
	if rename {
		if len(p.BoardIDs) != 0 {
			writeError(w, 400, "unexpected boards")
			return
		}
	} else if len(p.BoardIDs) < 1 || len(p.BoardIDs) > 2 || p.BoardIDs[0] <= 0 || (len(p.BoardIDs) == 2 && (p.BoardIDs[1] <= 0 || p.BoardIDs[0] == p.BoardIDs[1])) {
		writeError(w, 400, "invalid boards")
		return
	}
	tx, err := a.store.db.BeginTx(ctx, nil)
	if err != nil {
		fail(err)
		return
	}
	defer tx.Rollback()
	// Serialize assignments and renames within this user's personal namespace.
	// This keeps collision detection and moving every current member atomic.
	if _, err := tx.ExecContext(ctx, `select id from users where id=$1 for no key update`, u.ID); err != nil {
		fail(err)
		return
	}
	if rename {
		const visible = ` from personal_board_folders f join boards b on b.id=f.board_id
			where f.user_id=$1 and f.name=$2 and ` + workspaceBoardACL
		var exists bool
		if err := tx.QueryRowContext(ctx, `select exists(select 1`+visible+`)`, u.ID, name).Scan(&exists); err != nil {
			fail(err)
			return
		}
		if exists && name != p.From {
			writeError(w, 409, "folder name already exists")
			return
		}
		result, err := tx.ExecContext(ctx, `update personal_board_folders f set name=$3 from boards b
			where f.user_id=$1 and f.name=$2 and b.id=f.board_id and `+workspaceBoardACL, u.ID, p.From, name)
		if err != nil {
			fail(err)
			return
		}
		count, err := result.RowsAffected()
		if err != nil {
			fail(err)
			return
		}
		if count == 0 {
			writeError(w, 404, "folder not found")
			return
		}
	}
	// Lock/update pairs consistently. Never partially place a pair of boards.
	if len(p.BoardIDs) == 2 && p.BoardIDs[0] > p.BoardIDs[1] {
		p.BoardIDs[0], p.BoardIDs[1] = p.BoardIDs[1], p.BoardIDs[0]
	}
	for _, id := range p.BoardIDs {
		var visible bool
		err = tx.QueryRowContext(ctx, `select exists(select 1 from boards b where b.id=$2 and `+workspaceBoardACL+`)`, u.ID, id).Scan(&visible)
		if err != nil {
			fail(err)
			return
		}
		if !visible {
			writeError(w, 403, "forbidden")
			return
		}
		if name == "" {
			_, err = tx.ExecContext(ctx, `delete from personal_board_folders where user_id=$1 and board_id=$2`, u.ID, id)
		} else {
			_, err = tx.ExecContext(ctx, `insert into personal_board_folders(user_id,board_id,name) values ($1,$2,$3) on conflict (user_id,board_id) do update set name=excluded.name`, u.ID, id, name)
		}
		if err != nil {
			fail(err)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		fail(err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
