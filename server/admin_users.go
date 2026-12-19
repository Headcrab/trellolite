package main

import (
	"context"
	"strings"
	"time"
)

// Keep login metadata out of User (including group administrators' member search).
type adminUser struct {
	User
	LastLoginAt *time.Time `json:"last_login_at"`
}

type userOrder struct{ column, direction string }

func adminUserOrder(field, direction string) (userOrder, bool) {
	columns := map[string]string{"id": "id", "name": "lower(name)", "email": "lower(email)", "created_at": "created_at", "last_login_at": "last_login_at", "is_admin": "is_admin", "email_verified": "email_verified"}
	if field == "" {
		field = "id"
	}
	column, ok := columns[field]
	switch direction {
	case "", "desc":
		return userOrder{column, "desc"}, ok
	case "asc":
		return userOrder{column, "asc"}, ok
	default:
		return userOrder{}, false
	}
}
func (s *Store) listAdminUsers(ctx context.Context, query string, limit int, order userOrder) ([]adminUser, error) {
	if limit <= 0 {
		limit = 50
	}
	// Only allowlisted SQL fragments can reach ORDER BY; sort before limiting.
	rows, err := s.db.QueryContext(ctx, `select id, email, name, coalesce(avatar_url,''), is_active, is_admin,
 coalesce(email_verified,false), created_at, last_login_at from users
 where $1='' or strpos(lower(email),lower($1))>0 or strpos(lower(name),lower($1))>0
 order by `+order.column+" "+order.direction+` nulls last, id asc limit $2`, strings.TrimSpace(query), min(limit, 200))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []adminUser{}
	for rows.Next() {
		var u adminUser
		if err := rows.Scan(&u.ID, &u.Email, &u.Name, &u.AvatarURL, &u.IsActive, &u.IsAdmin, &u.EmailVerified, &u.CreatedAt, &u.LastLoginAt); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}
