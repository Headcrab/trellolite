package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math"
	"slices"
	"strings"
)

type sidebarBoard struct {
	ID      int64  `json:"id"`
	Folder  string `json:"folder"`
	CanMove bool   `json:"can_move"`
	pos     int64  // Never expose global positions, or include hidden boards in the version.
}
type agentSidebar struct {
	Version  string         `json:"version"`
	CanWrite bool           `json:"can_write"`
	Boards   []sidebarBoard `json:"boards"`
}

// The snapshot intersects the same workspace ACL as GET /boards with this key's
// live grant. The only user's personal names it joins are the issuing user's.
func (c *agentCall) sidebar() (agentSidebar, error) {
	s := agentSidebar{CanWrite: c.key.write, Boards: []sidebarBoard{}}
	rows, err := c.tx.QueryContext(c.ctx, `select b.id,coalesce(f.name,''),coalesce(b.created_by=$1,false),b.pos
      from boards b left join personal_board_folders f on f.board_id=b.id and f.user_id=$1
      where `+workspaceBoardACL+` and ($2 or exists(select 1 from agent_boards ab where ab.agent_id=$3 and ab.board_id=b.id))
      order by b.pos,b.id`, c.key.ownerID, c.key.AllBoards, c.key.ID)
	if err != nil {
		return s, err
	}
	defer rows.Close()
	for rows.Next() {
		var b sidebarBoard
		if err := rows.Scan(&b.ID, &b.Folder, &b.CanMove, &b.pos); err != nil {
			return s, err
		}
		b.CanMove = b.CanMove && c.key.write
		s.Boards = append(s.Boards, b)
	}
	if err := rows.Err(); err != nil {
		return s, err
	}
	data, err := json.Marshal(s)
	if err != nil {
		return s, err
	}
	sum := sha256.Sum256(data)
	s.Version = hex.EncodeToString(sum[:])
	return s, nil
}

type sidebarChange struct {
	Op       string  `json:"op"`
	Expected string  `json:"expected_version"`
	IDs      []int64 `json:"board_ids"`
	From     *string `json:"from"`
	Name     *string `json:"name"`
	Board    *int64  `json:"board_id"`
	Anchor   *int64  `json:"anchor_id"`
	After    *bool   `json:"after"`
}

func (c *agentCall) updateSidebar(body []byte) error {
	var p sidebarChange
	if agentDecode(body, &p) != nil || len(p.Expected) != 64 {
		return badInput
	}
	if _, err := hex.DecodeString(p.Expected); err != nil {
		return badInput
	}
	// Same namespace lock as the web folder editor. In addition the request
	// uses SERIALIZABLE isolation, including its authorization and CAS check.
	if _, err := c.tx.ExecContext(c.ctx, "select id from users where id=$1 for no key update", c.key.ownerID); err != nil {
		return err
	}
	s, err := c.sidebar()
	if err != nil {
		return err
	}
	board := func(id int64) int { return slices.IndexFunc(s.Boards, func(b sidebarBoard) bool { return b.ID == id }) }
	var ids []int64
	var name string
	switch p.Op {
	case "assign", "rename":
		if p.Name == nil || p.Board != nil || p.Anchor != nil || p.After != nil {
			return badInput
		}
		name = strings.TrimSpace(*p.Name)
		if !validFolderName(name) {
			return badInput
		}
		if p.Op == "assign" {
			if p.From != nil || len(p.IDs) < 1 || len(p.IDs) > 2 || (len(p.IDs) == 2 && p.IDs[0] == p.IDs[1]) {
				return badInput
			}
			ids = p.IDs
			for _, id := range ids {
				if id <= 0 {
					return badInput
				}
				if board(id) < 0 {
					return forbidden
				}
			}
		} else {
			if p.IDs != nil || p.From == nil || strings.TrimSpace(*p.From) == "" || !validFolderName(*p.From) || name == "" {
				return badInput
			}
			if s.Version != p.Expected {
				return conflict
			}
			for _, b := range s.Boards {
				if b.Folder == *p.From {
					ids = append(ids, b.ID)
				} else if b.Folder == name {
					return conflict
				}
			}
			if len(ids) == 0 {
				return missing
			}
		}
		if s.Version != p.Expected {
			return conflict
		}
		if name == "" {
			_, err = c.tx.ExecContext(c.ctx, "delete from personal_board_folders where user_id=$1 and board_id=any($2::bigint[])", c.key.ownerID, ids)
		} else {
			_, err = c.tx.ExecContext(c.ctx, `insert into personal_board_folders(user_id,board_id,name)
            select $1,bid,$3 from unnest($2::bigint[]) as ids(bid)
            on conflict(user_id,board_id) do update set name=excluded.name`, c.key.ownerID, ids, name)
		}
		c.id, c.boardID = ids[0], ids[0]
		return err
	case "move":
		if p.Board == nil || p.Anchor == nil || p.After == nil || *p.Board <= 0 || *p.Anchor <= 0 || *p.Board == *p.Anchor || p.Name != nil || p.From != nil || p.IDs != nil {
			return badInput
		}
		src, anchor := board(*p.Board), board(*p.Anchor)
		if src < 0 || anchor < 0 || !s.Boards[src].CanMove {
			return forbidden
		}
		if s.Version != p.Expected {
			return conflict
		}
		c.id, c.boardID = *p.Board, *p.Board
		dst := anchor
		if *p.After {
			dst++
		}
		if src < dst {
			dst--
		}
		if src == dst {
			return nil
		}
		remaining := slices.Delete(s.Boards, src, src+1)
		// Move only the source. Never renumber foreign or out-of-scope boards.
		var pos int64
		switch {
		case dst == 0:
			n := remaining[0].pos
			if n < math.MinInt64+1000 {
				return conflict
			}
			pos = n - 1000
		case dst == len(remaining):
			n := remaining[dst-1].pos
			if n > math.MaxInt64-1000 {
				return conflict
			}
			pos = n + 1000
		default:
			lo, hi := remaining[dst-1].pos, remaining[dst].pos
			// Midpoint without signed overflow, including opposite signs.
			pos = (lo & hi) + ((lo ^ hi) >> 1)
			if pos == lo { // Stable ID tie-breaks can also provide an insertion slot.
				if *p.Board > remaining[dst-1].ID && (lo < hi || *p.Board < remaining[dst].ID) {
					pos = lo
				} else if *p.Board < remaining[dst].ID && lo < hi {
					pos = hi
				} else {
					return conflict
				}
			}
		}
		res, e := c.tx.ExecContext(c.ctx, "update boards set pos=$1 where id=$2 and created_by=$3", pos, *p.Board, c.key.ownerID)
		if e != nil {
			return e
		}
		n, e := res.RowsAffected()
		if e != nil {
			return e
		}
		if n != 1 {
			return forbidden
		}
		return nil
	default:
		return badInput
	}
}
