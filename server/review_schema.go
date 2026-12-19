package main

// Keep task authorship separate from assignment, key ownership and display
// names. IDs are historical identities, not grants; deletion cannot retarget
// an old task. An unlinked agent is still its author, not its human issuer.
const reviewSchema = `
create table if not exists card_creators (
  card_id bigint primary key references cards(id) on delete cascade,
  origin_board_id bigint not null,
  kind text not null check(kind in ('human','agent')),
  label text not null,
  user_id bigint, key_id bigint, profile_id bigint,
  check ((kind='human' and user_id>0 and key_id is null and profile_id is null)
    or (kind='agent' and key_id>0 and user_id is null))
);
-- Only a unique, attributed CREATE is evidence. A key's current profile
-- cannot prove its profile at a time before snapshots existed.
insert into card_creators(card_id,origin_board_id,kind,label,user_id,key_id)
select e.card_id,e.board_id,e.actor_kind,e.actor_name,
  case when e.actor_kind='human' then e.actor_user_id end,
  case when e.actor_kind='agent' then e.actor_agent_id end
from card_list_events e join cards c on c.id=e.card_id
where e.kind='create' and e.actor_name is not null and
  ((e.actor_kind='human' and e.actor_user_id>0) or (e.actor_kind='agent' and e.actor_agent_id>0))
  and not exists(select from card_creators s where s.card_id=e.card_id)
  and not exists(select from card_list_events other where other.card_id=e.card_id and other.kind='create' and other.id<>e.id)
on conflict do nothing;
create or replace function capture_card_creator() returns trigger language plpgsql as $$
begin
  if new.actor_kind='human' and new.actor_user_id>0 then
    insert into card_creators(card_id,origin_board_id,kind,label,user_id)
      values(new.card_id,new.board_id,'human',coalesce(nullif(new.actor_name,''),'User #'||new.actor_user_id),new.actor_user_id);
  elsif new.actor_kind='agent' and new.actor_agent_id>0 then
    insert into card_creators(card_id,origin_board_id,kind,label,key_id,profile_id)
      select new.card_id,new.board_id,'agent',coalesce(p.name,new.actor_name,'Agent #'||k.id),k.id,p.id
      from agent_keys k left join agent_profiles p on p.id=k.profile_id and p.user_id=k.user_id
      where k.id=new.actor_agent_id and k.user_id=new.actor_user_id;
  end if;
  return null;
end $$;
drop trigger if exists card_creator_capture on card_list_events;
create trigger card_creator_capture after insert on card_list_events for each row when (new.kind='create') execute function capture_card_creator();

create table if not exists card_review_requests (
  id bigserial primary key, card_id bigint not null references cards(id) on delete cascade,
  board_id bigint not null, list_id bigint not null,
  executor_user_id bigint, executor_profile_id bigint, reviewer_name text not null,
  reviewer_user_id bigint, reviewer_profile_id bigint,
  requested_at timestamptz not null default clock_timestamp(), closed_at timestamptz,
  check ((executor_user_id is null)<>(executor_profile_id is null)),
  check ((reviewer_user_id is null)<>(reviewer_profile_id is null))
);
create unique index if not exists card_review_pending_idx on card_review_requests(card_id) where closed_at is null;
create or replace function close_card_review() returns trigger language plpgsql as $$
begin
  if tg_table_name='cards' then
    update card_review_requests set closed_at=clock_timestamp() where card_id=old.id and closed_at is null;
  else
    update card_review_requests set closed_at=clock_timestamp() where list_id=old.id and board_id=old.board_id and closed_at is null;
  end if;
  return null;
end $$;
drop trigger if exists close_review_on_move on cards;
create trigger close_review_on_move after update of list_id on cards for each row when(old.list_id is distinct from new.list_id) execute function close_card_review();
drop trigger if exists close_review_on_list_transfer on lists;
create trigger close_review_on_list_transfer after update of board_id on lists for each row when(old.board_id is distinct from new.board_id) execute function close_card_review();
`
