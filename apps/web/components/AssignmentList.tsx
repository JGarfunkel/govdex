"use client";

import { useState } from "react";
import { govdexFetchJson } from "../lib/api";
import { JurisdictionPicker } from "./JurisdictionPicker";

export interface Assignment {
  assignment_id: string;
  jurisdiction_id: string;
  jurisdiction_name: string;
  concept: string;
  scope: string;
}

// A user's direct jurisdiction assignments with remove buttons and a
// jurisdiction typeahead to add one. Editing authority then flows down via
// scribe_editable_jurisdictions in the DB — nothing is computed here.
export function AssignmentList({
  userId,
  assignments,
  idToken,
  onChanged,
}: {
  userId: string;
  assignments: Assignment[];
  idToken: string | undefined;
  onChanged: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pickerKey, setPickerKey] = useState(0);

  async function add(jurisdictionId: string) {
    setError(null);
    try {
      await govdexFetchJson(`/admin/users/${userId}/assignments`, {
        method: "POST",
        idToken,
        body: JSON.stringify({ jurisdiction_id: jurisdictionId }),
      });
      setPickerKey((k) => k + 1);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function remove(a: Assignment) {
    setError(null);
    try {
      await govdexFetchJson(`/admin/assignments/${a.assignment_id}`, { method: "DELETE", idToken });
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div>
      {assignments.length === 0 && <p className="field-blank">No jurisdictions assigned.</p>}
      <ul>
        {assignments.map((a) => (
          <li key={a.assignment_id}>
            <a href={`/jurisdictions/${a.jurisdiction_id}`}>{a.jurisdiction_name}</a>{" "}
            <span className="entity-meta">({a.concept})</span>{" "}
            <button type="button" onClick={() => remove(a)}>
              remove
            </button>
          </li>
        ))}
      </ul>
      <p>
        Add jurisdiction:{" "}
        <JurisdictionPicker key={pickerKey} idToken={idToken} onSelect={(r) => r && void add(r.id)} />
      </p>
      {error && <p className="warning">{error}</p>}
    </div>
  );
}
