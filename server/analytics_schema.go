package main

// Capture transitions in the same transaction as the card writes. This also
// covers moves of subtrees, agent calls and old binaries during a rolling deploy.
// IDs only: deleting the card (or the board) removes its analytics events.
const analyticsSchema = `
alter table cards add column if not exists start_date date;
create table if not exists analytics_epoch(
    singleton boolean primary key default true check(singleton),
    history_since timestamptz not null default clock_timestamp()
);
create table if not exists card_list_events(
    id bigserial primary key,
    board_id bigint not null references boards(id) on delete cascade,
    card_id bigint not null references cards(id) on delete cascade,
    kind text not null check(kind in ('create','move','import')),
    from_list_id bigint,
    to_list_id bigint not null,
    occurred_at timestamptz not null default clock_timestamp()
);
create index if not exists card_list_events_period_idx on card_list_events(board_id,occurred_at);
create index if not exists card_list_events_card_idx on card_list_events(card_id,board_id,id desc);

create or replace function record_card_list_entry() returns trigger language plpgsql as $$
declare
    destination bigint;
    source bigint;
begin
    if tg_op = 'UPDATE' and new.list_id = old.list_id then
        return null;
    end if;
    select board_id into strict destination from lists where id = new.list_id for share;
    if tg_op = 'INSERT' then
        insert into card_list_events(board_id,card_id,kind,to_list_id)
            values(destination,new.id,'create',new.list_id);
    else
        select board_id into source from lists where id = old.list_id;
        if destination = source then
            insert into card_list_events(board_id,card_id,kind,from_list_id,to_list_id)
                values(destination,new.id,'move',old.list_id,new.list_id);
        else
            insert into card_list_events(board_id,card_id,kind,to_list_id)
                values(destination,new.id,'import',new.list_id);
        end if;
    end if;
    return null;
end $$;
drop trigger if exists card_list_entry on cards;
create trigger card_list_entry after insert or update of list_id on cards
    for each row execute function record_card_list_entry();

-- Moving a whole column to another board is not a workflow transition.
create or replace function record_list_import() returns trigger language plpgsql as $$
begin
    insert into card_list_events(board_id,card_id,kind,to_list_id)
        select new.board_id,id,'import',new.id from cards where list_id=new.id;
    return null;
end $$;
drop trigger if exists list_import on lists;
create trigger list_import after update of board_id on lists
    for each row when (old.board_id <> new.board_id) execute function record_list_import();

-- Never invent previous transitions or move the coverage marker on restart.
insert into analytics_epoch(singleton) values(true) on conflict do nothing;
`
