package main

// A profile is a durable assignment identity, not a credential. Associating a
// key never creates a grant. A revoked/expired key can no longer qualify the
// profile on a board, but historical cards retain their original assignee.
const assignmentSchema = `
create table if not exists agent_profiles (
    id bigserial primary key,
    user_id bigint not null references users(id) on delete cascade,
    name text not null check(length(name) between 1 and 80),
    email text not null check(length(email) between 3 and 254)
);
create unique index if not exists agent_profile_name_uq on agent_profiles(user_id,lower(name));
create unique index if not exists agent_profile_email_uq on agent_profiles(user_id,lower(email));
alter table agent_keys add column if not exists profile_id bigint references agent_profiles(id) on delete set null;
create index if not exists agent_keys_profile_idx on agent_keys(profile_id) where profile_id is not null;
alter table cards add column if not exists requested_at timestamptz;
alter table cards add column if not exists assignee_agent_id bigint references agent_profiles(id) on delete set null
    check (assignee_agent_id is null or assignee_user_id is null);
create index if not exists cards_agent_idx on cards(assignee_agent_id) where assignee_agent_id is not null;

-- Only board owners can designate notification contacts for their boards.
-- Read access suffices to follow a link; none of these joins grants access.
create or replace view board_agent_directory as
    select distinct b.id board_id,p.id,p.name
    from boards b
    join users u on u.id=b.created_by and u.is_active and u.email_verified
    join agent_profiles p on p.user_id=u.id
    join agent_keys k on k.profile_id=p.id and k.user_id=u.id
    where k.revoked_at is null and (k.expires_at is null or k.expires_at>now())
      and (k.all_boards or exists (select 1 from agent_boards g where g.agent_id=k.id and g.board_id=b.id));

-- A hash pins the destination at assignment time. Do not store another copy
-- of any email address or any card/user-provided text in the outbox.
create table if not exists assignment_outbox (
    id bigserial primary key,
    card_id bigint not null references cards(id) on delete cascade,
    board_id bigint not null references boards(id) on delete cascade,
    user_id bigint,
    profile_id bigint,
    recipient_hash bytea not null,
    status text not null default 'pending' check(status in ('pending','sent','cancelled','failed')),
    attempts int not null default 0,
    created_at timestamptz not null default now(),
    next_attempt timestamptz not null default now(),
    finished_at timestamptz,
    check ((user_id is null) <> (profile_id is null))
);
create unique index if not exists assignment_outbox_pending_card
    on assignment_outbox(card_id) where status='pending';
create index if not exists assignment_outbox_due
    on assignment_outbox(next_attempt,id) where status='pending';
`
