## members

Return the people who are CURRENT members of this named body.

- Include only current members of THIS body. Exclude staff, clerks, attorneys, consultants, former or emeritus members, and members of other bodies shown on the same page, unless the page itself marks them as members of this body.
- If the page is not a roster (a news item, a form, an empty list, a page about something else), set page_is_roster to false and return no members.
- name_raw is the name exactly as printed. full_name is the same name without honorifics or credentials ("Hon.", "Dr.", "Esq."), still using only words on the page.
- evidence_text is a verbatim excerpt of at most 300 characters that contains name_raw (and the title, if shown).
- title is the position or title exactly as printed next to the name ("Supervisor", "Councilmember Ward 3", "Chair"), if shown.
- term_text is any term or expiration text next to the name, verbatim, unparsed ("Term expires 12/31/2027"). Do not compute dates.
- email only if it appears on the page next to that person.
- A deputy chief executive (e.g. Deputy Mayor, Deputy County Executive) is a member only if the page shows one. Do not invent one.
