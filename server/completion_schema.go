package main

// Completion is workflow state, not an editable date or a per-user report filter.
// Applying it inside the row write covers cookie and bearer APIs, including
// subtree moves, idempotent retries, archive/restore and transaction rollback.
const completionSchema = `
create or replace function is_completion_title(t text) returns boolean
language sql immutable parallel safe as $$
    select coalesce(translate(btrim(t, E' \t\n\r'),
        'ABCDEFGHIJKLMNOPQRSTUVWXYZАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
        'abcdefghijklmnopqrstuvwxyzабвгдеёжзийклмнопрстуфхцчшщъыьэюя')
        in ('done','completed','готово','выполнено','выполнена'),false);
$$;

-- Migrate current state once. Where the last effective event proves an
-- actual entry, use its recorded instant. A rename, restore, ambiguous or
-- absent legacy history never gets a made-up timestamp.
do $$
begin
    if not exists(select from pg_attribute where attrelid='cards'::regclass
              and attname='is_completed' and not attisdropped) then
        alter table cards add column is_completed boolean not null default false;
        alter table cards add column completed_at timestamptz;
        perform set_config('trellolite.archiving','yes',true);
        update cards c set is_completed=true, completed_at=(
            select case when is_completion_title(e.to_list_title) and
                (e.kind='create' or (e.kind in ('move','import')
                  and e.from_list_title is not null and not is_completion_title(e.from_list_title)))
                then e.occurred_at end from card_list_events e
            where e.card_id=c.id and e.kind in ('create','move','import','restore')
              and not (e.kind='import' and e.from_list_id is not distinct from e.to_list_id)
            order by e.id desc limit 1)
        where is_completion_title(coalesce((select l.title from lists l where l.id=c.list_id),c.archived_list_title));
        perform set_config('trellolite.archiving','',true);
        alter table cards add constraint cards_completion_shape check(is_completed or completed_at is null);
    end if;
end $$;

create or replace function update_card_completion() returns trigger language plpgsql as $$
declare finished boolean;
begin
    if tg_op='UPDATE' then
        if new.list_id is null or new.list_id is not distinct from old.list_id then
            return new;
        end if;
    end if;
    select is_completion_title(title) into strict finished from lists where id=new.list_id for share;
    new.is_completed:=finished;
    if not finished then new.completed_at:=null;
    elsif tg_op='INSERT' then new.completed_at:=statement_timestamp();
    elsif not old.is_completed then new.completed_at:=statement_timestamp();
    else new.completed_at:=old.completed_at;
    end if;
    return new;
end $$;
drop trigger if exists card_completion on cards;
create trigger card_completion before insert or update of list_id on cards
    for each row execute function update_card_completion();
`
