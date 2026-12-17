-- The spider's guess at which body_categories.code a link_type='board'
-- candidate should be promoted under. Only set when the detector is confident
-- of something other than the UI's default (currently just 'department', from
-- boardDetector.ts's isDepartmentShaped); null = no opinion. The review UI
-- preselects it; a scribe can still override.
alter table candidate_links add column guessed_body_category text;
