
## schedule

Return the body's RECURRING meeting pattern as stated on the page, one item per meeting type (regular, work session, committee and so on).

- schedule_text is a verbatim sentence or phrase giving the pattern ("Regular meetings are held the first and third Monday of each month at 7:30 PM").
- If the page says meetings are "as needed" or "at the call of the chair", return that phrase as the schedule_text.
- location_text, exceptions_text ("no meeting in August") and as_of_text (any year or "effective/revised" text near the schedule) are verbatim, and only if present.
- evidence_text is a verbatim excerpt of at most 300 characters containing schedule_text.
- Ignore one-off dated meetings, calendars and lists of specific dates; those are not a recurring pattern.
- Do not infer weekdays, times or locations from convention.
