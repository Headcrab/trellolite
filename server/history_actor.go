package main

import (
	"context"
	"database/sql"
)

type historyActor struct {
	kind, name      string
	userID, agentID int64
}
type historyActorKey struct{}

func actorName(u User) string {
	if u.Name != "" {
		return u.Name
	}
	return "User #" + agentNumber(u.ID)
}
func humanActor(ctx context.Context, u User) context.Context {
	return context.WithValue(ctx, historyActorKey{}, historyActor{"human", actorName(u), u.ID, 0})
}
func setHistoryActor(ctx context.Context, tx *sql.Tx, actor historyActor) error {
	if actor.kind == "" {
		return nil
	}
	_, err := tx.ExecContext(ctx, `select set_config('trellolite.actor_kind',$1,true),
		set_config('trellolite.actor_name',$2,true),set_config('trellolite.actor_user',$3,true),
		set_config('trellolite.actor_agent',$4,true)`,
		actor.kind, actor.name, agentNumber(actor.userID), agentNumber(actor.agentID))
	return err
}
func setHumanHistory(ctx context.Context, tx *sql.Tx) error {
	actor, _ := ctx.Value(historyActorKey{}).(historyActor)
	return setHistoryActor(ctx, tx, actor)
}
