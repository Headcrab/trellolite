package main

// Codes are properties of cards, not of their current location. The existing
// bigserial ID provides global uniqueness, including simultaneous inserts by
// different clients. No extension, per-project counter or application lock.
const cardCodeSchema = `
alter table cards add column if not exists code text collate "C";

-- A short human hint, not an ACL or unique project identifier. Prefer the
-- part before a subtitle, split camelCase, and transliterate Cyrillic initials
-- explicitly so this works with a plain C locale as well as UTF-8 locales.
create or replace function card_code_prefix(label text) returns text
language plpgsql immutable strict as $$
declare
    stem text := left(split_part(label,':',1),256);
    word text;
    first_word text := '';
    initials text := '';
begin
    stem := regexp_replace(stem collate "C",'([a-z])([A-Z])','\1 \2','g');
    stem := translate(stem,
        'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯӘҒҚҢӨҰҮҺІ' ||
        'абвгдеёжзийклмнопрстуфхцчшщъыьэюяәғқңөұүһі',
        'ABVGDEEZZIYKLMNOPRSTUFHCCSSYYYEYYAGKNOUUHI' ||
        'ABVGDEEZZIYKLMNOPRSTUFHCCSSYYYEYYAGKNOUUHI');
    foreach word in array regexp_split_to_array(upper(stem collate "C"),'[^A-Z0-9]+') loop
        if word in ('','I','AND') then continue; end if;
        if first_word='' then first_word:=word; end if;
        initials:=initials||left(word,1);
        exit when length(initials)=4;
    end loop;
    if initials='' then return 'CARD'; end if;
    if length(initials)=1 then return left(first_word,3); end if;
    return initials;
end $$;

-- One field only: never touch list/position, generate movement events or
-- restore an archived task. The flag is transaction-local and restored before
-- returning, just as in the archive write path.
do $$
declare
    prior text := current_setting('trellolite.archiving',true);
begin
    if exists(select 1 from cards where code is null) then
        perform set_config('trellolite.archiving','yes',true);
        update cards c
            set code=card_code_prefix(coalesce(p.name,b.title))||'-'||c.id::text
            from boards b left join projects p on p.id=b.project_id
            where c.code is null
              and b.id=coalesce(c.archived_board_id,(select l.board_id from lists l where l.id=c.list_id));
        perform set_config('trellolite.archiving',coalesce(prior,''),true);
    end if;
end $$;
alter table cards alter column code set not null;
create unique index if not exists cards_code_uidx on cards(code);

-- Runs even for an older application binary during a rolling deployment.
create or replace function assign_card_code() returns trigger language plpgsql as $$
declare
    label text;
begin
    if tg_op='INSERT' then
        select coalesce(p.name,b.title) into strict label
            from boards b left join projects p on p.id=b.project_id
            where b.id=coalesce(new.archived_board_id,(select board_id from lists where id=new.list_id));
        new.code:=card_code_prefix(label)||'-'||new.id::text;
    elsif new.code is distinct from old.code or new.id is distinct from old.id then
        raise exception 'card identity is immutable' using errcode='23514';
    end if;
    return new;
end $$;
drop trigger if exists card_identity on cards;
create trigger card_identity before insert or update of code,id on cards
    for each row execute function assign_card_code();
`
