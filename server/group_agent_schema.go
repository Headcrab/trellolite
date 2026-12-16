package main

const groupAgentSchema = `
-- Group membership designates who can be assigned; it is never an ACL grant.
-- Keeping both foreign keys makes ownership + current group membership
-- invariants persisted, and removes associations when the human leaves.
create unique index if not exists agent_profiles_id_owner_uq on agent_profiles(id,user_id);
create table if not exists group_agent_profiles (
    group_id bigint not null,
    profile_id bigint not null,
    profile_owner_id bigint not null,
    primary key(group_id,profile_id),
    foreign key(profile_id,profile_owner_id) references agent_profiles(id,user_id) on delete cascade,
    foreign key(profile_owner_id,group_id) references user_groups(user_id,group_id) on delete cascade
);
create index if not exists group_agent_profiles_profile_idx on group_agent_profiles(profile_id,profile_owner_id);
create index if not exists group_agent_profiles_owner_idx on group_agent_profiles(profile_owner_id,group_id);

-- Preserve the board owner's direct profiles. For managed groups, the issuer
-- must still belong to the same group that shares the board; the FK enforces
-- that link. Either path requires the issuer's active, verified account and
-- a linked key that independently grants the board. No join confers access.
create or replace view board_agent_directory as
    with candidates(board_id,profile_id) as (
        select b.id,p.id from boards b join agent_profiles p on p.user_id=b.created_by
        union
        select bg.board_id,m.profile_id from board_groups bg join group_agent_profiles m on m.group_id=bg.group_id
    )
    select distinct c.board_id,p.id,p.name
    from candidates c
    join agent_profiles p on p.id=c.profile_id
    join users u on u.id=p.user_id and u.is_active and u.email_verified
    join agent_keys k on k.profile_id=p.id and k.user_id=u.id
    where k.revoked_at is null and (k.expires_at is null or k.expires_at>now())
      and (k.all_boards or exists (select 1 from agent_boards g where g.agent_id=k.id and g.board_id=c.board_id));


`
