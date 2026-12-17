-- Channels (and a general contact email) can belong to a jurisdiction itself,
-- not only to one of its bodies: many places run a village-wide Facebook page
-- or newsletter that is separate from the mayor's or board's own.
--
--   channels.jurisdiction_id  always set — the scope for permissions and queries
--   channels.body_id          null = the jurisdiction's own channel
--
-- Existing rows keep their body and get jurisdiction_id from it. A composite FK
-- keeps a body-owned channel's jurisdiction_id equal to its body's.

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'bodies_id_jurisdiction_key') then
    alter table bodies add constraint bodies_id_jurisdiction_key unique (id, jurisdiction_id);
  end if;
end $$;

alter table channels add column jurisdiction_id uuid references jurisdictions(id) on delete cascade;
update channels c set jurisdiction_id = b.jurisdiction_id from bodies b where b.id = c.body_id;
alter table channels alter column jurisdiction_id set not null;
alter table channels alter column body_id drop not null;

alter table channels drop constraint channels_body_id_fkey;
alter table channels add constraint channels_body_jurisdiction_fkey
  foreign key (body_id, jurisdiction_id) references bodies (id, jurisdiction_id) on delete cascade;

create index idx_channels_jurisdiction on channels(jurisdiction_id);

-- Fill jurisdiction_id from the body when an insert only names the body (the
-- generic revisions-apply path, older ingestion code). Runs before the
-- field-permission trigger and the NOT NULL check.
create or replace function channels_fill_jurisdiction() returns trigger
language plpgsql as $$
begin
  if new.jurisdiction_id is null and new.body_id is not null then
    select jurisdiction_id into new.jurisdiction_id from bodies where id = new.body_id;
  end if;
  return new;
end $$;

create trigger trg_channels_0_fill_jurisdiction
  before insert on channels
  for each row execute function channels_fill_jurisdiction();

-- A jurisdiction's general contact address (bodies.email's counterpart).
alter table jurisdictions add column email text;

create or replace function row_jurisdiction(p_table text, p_row jsonb) returns uuid
language sql stable as $$
  select case p_table
    when 'jurisdictions'            then (p_row->>'id')::uuid
    when 'jurisdiction_identifiers' then (p_row->>'jurisdiction_id')::uuid
    when 'bodies'                   then (p_row->>'jurisdiction_id')::uuid
    when 'seats'    then (select jurisdiction_id from bodies where id = (p_row->>'body_id')::uuid)
    when 'channels' then coalesce(
                           (p_row->>'jurisdiction_id')::uuid,
                           (select jurisdiction_id from bodies where id = (p_row->>'body_id')::uuid))
    when 'body_texts'       then (select jurisdiction_id from bodies where id = (p_row->>'body_id')::uuid)
    when 'body_memberships' then (select jurisdiction_id from bodies where id = (p_row->>'body_id')::uuid)
    when 'adoptions'then (p_row->>'jurisdiction_id')::uuid
    when 'contracts'then (p_row->>'holder_jurisdiction_id')::uuid
    when 'roles'    then (select b.jurisdiction_id from seats s
                          join bodies b on b.id = s.body_id
                          where s.id = (p_row->>'seat_id')::uuid)
    else null
  end;
$$;
