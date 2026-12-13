-- LLM extraction from board pages: members, body text (mission first), meeting
-- schedule. Machine-written proposal tables (never public until a scribe accepts)
-- plus the accepted targets for unseated bodies and body text.
-- See ingestion/spider/member-extraction-plan.md.

insert into assertion_status (id, label) values
  ('proposed', 'Proposed'), ('verified', 'Verified'), ('rejected', 'Rejected')
on conflict (id) do nothing;

-- Raw material the model saw: enables re-validation and skip-if-unchanged.
create table extraction_sources (
  id            uuid primary key default gen_random_uuid(),
  body_id       uuid not null references bodies(id) on delete cascade,
  url           text not null,
  fetched_at    timestamptz not null default now(),
  content_hash  text not null,          -- sha256 of reduced text
  content_text  text not null,
  facets        text[] not null default '{}',   -- 'facet@prompt-version' tokens already run on this content
  needs_browser boolean not null default false, -- reduced text too short: JS-rendered
  unique (body_id, url, content_hash)
);

-- One row per (person, title) the model found on a page.
create table member_proposals (
  id                  uuid primary key default gen_random_uuid(),
  body_id             uuid not null references bodies(id) on delete cascade,
  source_id           uuid not null references extraction_sources(id) on delete cascade,
  route               text not null check (route in ('seat','membership')),
  full_name           text not null,       -- as printed, minus honorifics
  name_raw            text not null,       -- exactly as printed
  title               text,
  term_text           text,                -- verbatim, unparsed
  appointed_by_text   text,                -- verbatim; unseated bodies
  email               text,
  evidence_text       text not null,
  confidence          numeric(3,2) not null,
  warnings            text[] not null default '{}',
  diff_hint           text,                -- 'new' | 'unchanged'
  status_id           text not null references assertion_status(id) default 'proposed',
  matched_official_id uuid references officials(id),  -- advisory only
  matched_seat_id     uuid references seats(id),
  extracted_by        text not null,       -- 'model:<model-id>:<prompt-version>'
  reviewed_by         uuid references users(id),
  reviewed_at         timestamptz,
  created_at          timestamptz not null default now()
);
create index idx_member_proposals_body on member_proposals(body_id, status_id);

-- Lookup, like body_categories.
create table body_text_kinds (
  id        text primary key,
  label     text not null,
  max_chars int  not null default 1500
);
insert into body_text_kinds (id, label) values ('mission', 'Mission statement')
on conflict (id) do nothing;

create table body_text_proposals (
  id             uuid primary key default gen_random_uuid(),
  body_id        uuid not null references bodies(id) on delete cascade,
  -- Where acceptance will write by default. Ambiguous scope goes to the
  -- higher-level body (parent_body_id) when there is one; scribe can retarget.
  target_body_id uuid not null references bodies(id) on delete cascade,
  source_id      uuid not null references extraction_sources(id) on delete cascade,
  kind_id        text not null references body_text_kinds(id),
  text           text not null,           -- verbatim span
  label_on_page  text,
  scope          text not null check (scope in ('this_body','parent_or_jurisdiction','unclear')),
  confidence     numeric(3,2) not null,
  warnings       text[] not null default '{}',
  status_id      text not null references assertion_status(id) default 'proposed',
  extracted_by   text not null,
  reviewed_by    uuid references users(id),
  reviewed_at    timestamptz,
  created_at     timestamptz not null default now()
);
create index idx_body_text_proposals_body on body_text_proposals(body_id, status_id);

-- First cut: verbatim text only (no weekday/ordinal/time structure).
create table meeting_schedule_proposals (
  id              uuid primary key default gen_random_uuid(),
  body_id         uuid not null references bodies(id) on delete cascade,
  source_id       uuid not null references extraction_sources(id) on delete cascade,
  meeting_type    text not null,
  schedule_text   text not null,
  location_text   text,
  exceptions_text text,
  as_of_text      text,
  possibly_stale  boolean not null default false,
  evidence_text   text not null,
  confidence      numeric(3,2) not null,
  warnings        text[] not null default '{}',
  diff_hint       text,                   -- 'new' | 'unchanged' | 'differs'
  status_id       text not null references assertion_status(id) default 'proposed',
  extracted_by    text not null,
  reviewed_by     uuid references users(id),
  reviewed_at     timestamptz,
  created_at      timestamptz not null default now()
);
create index idx_meeting_schedule_proposals_body on meeting_schedule_proposals(body_id, status_id);

-- Accepted targets ---------------------------------------------------------

create table body_texts (
  id            uuid primary key default gen_random_uuid(),
  body_id       uuid not null references bodies(id) on delete cascade,
  kind_id       text not null references body_text_kinds(id),
  text          text not null,
  source_url    text,
  verification  verification_status not null default 'unverified',
  origin        origin_kind not null default 'manual',
  verified_at   timestamptz,
  superseded_at timestamptz,              -- replaced, never deleted
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index uq_body_texts_current on body_texts(body_id, kind_id) where superseded_at is null;

-- Members of unseated bodies (advisory / appointed boards): variable size, no
-- capacity trigger. Seated bodies keep using seats/roles.
create table body_memberships (
  id                uuid primary key default gen_random_uuid(),
  body_id           uuid not null references bodies(id) on delete cascade,
  official_id       uuid not null references officials(id) on delete restrict,
  title             text,
  appointed_by_text text,
  term_text         text,
  start_date        date,
  end_date          date,                 -- null = current
  source_url        text,
  verification      verification_status not null default 'unverified',
  verified_by       uuid references users(id),
  verified_at       timestamptz,
  origin            origin_kind not null default 'manual',
  created_by        uuid references users(id),
  created_at        timestamptz not null default now(),
  updated_by        uuid references users(id),
  updated_at        timestamptz not null default now()
);
create index idx_body_memberships_body on body_memberships(body_id);

-- Permissions: route the new accepted tables to their jurisdiction.
create or replace function row_jurisdiction(p_table text, p_row jsonb) returns uuid
language sql stable as $$
  select case p_table
    when 'jurisdictions'            then (p_row->>'id')::uuid
    when 'jurisdiction_identifiers' then (p_row->>'jurisdiction_id')::uuid
    when 'bodies'                   then (p_row->>'jurisdiction_id')::uuid
    when 'seats'    then (select jurisdiction_id from bodies where id = (p_row->>'body_id')::uuid)
    when 'channels' then (select jurisdiction_id from bodies where id = (p_row->>'body_id')::uuid)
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

do $$
declare t text;
begin
  foreach t in array array['body_texts','body_memberships'] loop
    execute format(
      'create trigger trg_%1$s_updated before update on %1$I
       for each row execute function set_updated_at()', t);
    execute format(
      'create trigger trg_%1$s_fieldperm
       before insert or update or delete on %1$I
       for each row execute function enforce_field_policies()', t);
    execute format(
      'create trigger trg_%1$s_origin
       before insert or update on %1$I
       for each row execute function stamp_origin()', t);
  end loop;
end $$;
