-- Structural (rules) extraction alongside the LLM path.
-- * 'goals' body-text kind (mission's sibling; usually a list, so a longer cap)
-- * evidence_selector on the three proposal tables: the DOM path the rules took
--   the proposal from (null for model proposals), shown on review cards.
-- extracted_by already says where a proposal came from:
--   'rules:<ruleset-version>[:<cms-profile>]' or 'model:<id>:<prompt-version>'.
-- See ingestion/spider/member-extraction-plan.md §20. Idempotent.

insert into body_text_kinds (id, label, max_chars) values ('goals', 'Goals', 2500)
on conflict (id) do nothing;

alter table member_proposals           add column if not exists evidence_selector text;
alter table body_text_proposals        add column if not exists evidence_selector text;
alter table meeting_schedule_proposals add column if not exists evidence_selector text;
