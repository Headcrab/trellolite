package main

const archiveSchema = `
alter table cards alter column list_id drop not null;
alter table cards add column if not exists archived_board_id bigint references boards(id) on delete restrict;
alter table cards add column if not exists archived_at timestamptz;
alter table cards add column if not exists archived_list_id bigint;
alter table cards add column if not exists archived_list_title text;
alter table cards add column if not exists archived_parent_id bigint;
alter table cards add column if not exists archive_root_id bigint;
alter table cards add column if not exists archived_by text;
do $$ begin
    alter table cards add constraint cards_archive_shape check (
        (list_id is not null and archived_board_id is null and archived_at is null and archive_root_id is null)
        or (list_id is null and parent_card_id is null and archived_board_id is not null and archived_at is not null
            and archived_list_id is not null and archived_list_title is not null and archive_root_id is not null)
    );
exception when duplicate_object then null; end $$;
create index if not exists cards_archive_idx on cards(archived_board_id,archived_at desc,id desc) where archived_at is not null;
create index if not exists cards_archive_root_idx on cards(archived_board_id,archive_root_id) where archived_at is not null;

alter table analytics_epoch add column if not exists attribution_since timestamptz;
update analytics_epoch set attribution_since=clock_timestamp() where attribution_since is null;
alter table card_list_events alter column to_list_id drop not null;
alter table card_list_events add column if not exists from_board_id bigint;
alter table card_list_events add column if not exists to_board_id bigint;
alter table card_list_events add column if not exists from_list_title text;
alter table card_list_events add column if not exists to_list_title text;
alter table card_list_events add column if not exists from_pos bigint;
alter table card_list_events add column if not exists to_pos bigint;
alter table card_list_events add column if not exists actor_kind text not null default 'unknown';
alter table card_list_events add column if not exists actor_name text;
alter table card_list_events add column if not exists actor_user_id bigint;
alter table card_list_events add column if not exists actor_agent_id bigint;
alter table card_list_events drop constraint if exists card_list_events_kind_check;
alter table card_list_events add constraint card_list_events_kind_check check(kind in ('create','move','import','reorder','archive','restore'));
create index if not exists card_list_events_history_idx on card_list_events(card_id,id desc);

create or replace function insert_card_history(
    board_key bigint, card_key bigint, action text, source_board bigint, dest_board bigint,
    source_list bigint, dest_list bigint, source_title text, dest_title text, source_pos bigint, dest_pos bigint
) returns void language sql as $$
    insert into card_list_events(board_id,card_id,kind,from_board_id,to_board_id,from_list_id,to_list_id,
                                  from_list_title,to_list_title,from_pos,to_pos,actor_kind,actor_name,actor_user_id,actor_agent_id)
    values(board_key,card_key,action,source_board,dest_board,source_list,dest_list,source_title,dest_title,source_pos,dest_pos,
           coalesce(nullif(current_setting('trellolite.actor_kind',true),''),'unknown'),
           nullif(current_setting('trellolite.actor_name',true),''),
           nullif(current_setting('trellolite.actor_user',true),'')::bigint,
           nullif(current_setting('trellolite.actor_agent',true),'')::bigint);
$$;

create or replace function record_card_list_entry() returns trigger language plpgsql as $$
declare
    destination bigint;
    source bigint;
    src_title text;
    dst_title text;
    action text;
    src_pos bigint;
begin
    if tg_op='INSERT' then action:='create';
    else
        src_pos:=old.pos;
        if old.list_id is null and new.list_id is not null then
            source:=old.archived_board_id;
            action:='restore';
        elsif old.list_id is not null and new.list_id is null then
            destination:=new.archived_board_id;
            action:='archive';
        elsif old.list_id is distinct from new.list_id then action:='move';
        elsif old.pos is distinct from new.pos and current_setting('trellolite.reorder_card',true)=new.id::text then action:='reorder';
        else return null;
        end if;
        if old.list_id is not null then
            select board_id,title into source,src_title from lists where id=old.list_id;
        end if;
    end if;
    if new.list_id is not null then
        select board_id,title into strict destination,dst_title from lists where id=new.list_id for share;
    end if;
    if action='move' and source is distinct from destination then action:='import'; end if;
    perform insert_card_history(destination,new.id,action,source,destination,
        case when tg_op='INSERT' then null else old.list_id end,new.list_id,src_title,dst_title,
        src_pos,case when action='archive' then null else new.pos end);
    return null;
end $$;
drop trigger if exists card_list_entry on cards;
create trigger card_list_entry after insert or update of list_id,pos on cards
    for each row execute function record_card_list_entry();

create or replace function record_list_import() returns trigger language plpgsql as $$
begin
    perform insert_card_history(new.board_id,id,'import',old.board_id,new.board_id,new.id,new.id,old.title,new.title,pos,pos)
        from cards where list_id=new.id;
    return null;
end $$;
-- Keeps a direct or stale write from touching detached cards while preserving
-- existing assignee FK cleanup when a user account is removed.
create or replace function protect_archived_card() returns trigger language plpgsql as $$
begin
    if old.archived_at is not null and coalesce(current_setting('trellolite.archiving',true),'')<>'yes' then
        if tg_op='UPDATE' and new.assignee_user_id is null and
            (to_jsonb(old)-'assignee_user_id')=(to_jsonb(new)-'assignee_user_id') then return new; end if;
        if tg_op='UPDATE' and pg_trigger_depth()>1 and to_jsonb(new)->>'assignee_agent_id' is null and
            to_jsonb(old)->>'assignee_agent_id' is not null and
            (to_jsonb(old)-'assignee_agent_id')=(to_jsonb(new)-'assignee_agent_id') then return new; end if;
        raise exception 'restore archived card before editing' using errcode='23514';
    end if;
    if tg_op='DELETE' then return old; end if;
    return new;
end $$;
drop trigger if exists protect_archive on cards;
create trigger protect_archive before update or delete on cards for each row execute function protect_archived_card();
`
