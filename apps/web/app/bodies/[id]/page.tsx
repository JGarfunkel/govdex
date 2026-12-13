import type { Metadata } from "next";
import { govdexFetchJson } from "../../../lib/api";
import { CapabilityGlyphs } from "../../../components/CapabilityGlyphs";
import { BodyUnearth } from "../../../components/BodyUnearth";
import { SpiderCandidates } from "../../../components/SpiderCandidates";
import { BodyMemberProposals } from "../../../components/BodyMemberProposals";
import { BodyTextProposals } from "../../../components/BodyTextProposals";
import { JurisdictionEditProvider } from "../../../components/JurisdictionEditContext";

interface BodyDetail {
  id: string;
  name: string;
  category: string;
  jurisdiction_id: string;
  jurisdiction_name: string;
  jurisdiction_path: string | null;
  website: string | null;
  meeting_cadence: string | null;
  seats: { id: string; title: string; current_official_id: string | null; current_official_name: string | null }[];
  channels: { id: string; kind: string; status: string; platform: string | null; url: string | null }[];
  adoptions: { id: string; product_name: string; function: string | null; instance_url: string | null }[];
  members: { id: string; full_name: string; title: string | null; appointed_by_text: string | null; term_text: string | null }[];
  texts: { id: string; kind_label: string; text: string; source_url: string | null }[];
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  try {
    const b = await govdexFetchJson<BodyDetail>(`/bodies/${id}`);
    return { title: `${b.name} - GovDex` };
  } catch {
    return {};
  }
}

export default async function BodyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const b = await govdexFetchJson<BodyDetail>(`/bodies/${id}`);

  return (
    <JurisdictionEditProvider jurisdictionId={b.jurisdiction_id}>
    <main>
      <p><a href={b.jurisdiction_path ? `/${b.jurisdiction_path}` : `/jurisdictions/${b.jurisdiction_id}`}>&larr; {b.jurisdiction_name}</a></p>
      <h1>{b.name}</h1>
      {b.website ? <p><a href={b.website}>{b.website}</a> <BodyUnearth jurisdictionId={b.jurisdiction_id} bodyId={b.id} website={b.website} /></p> : <p className="field-blank">No website recorded.</p>}
      {b.meeting_cadence && <p>Meets: {b.meeting_cadence}</p>}
      <CapabilityGlyphs
        category={b.category}
        adoptions={b.adoptions.map((a) => ({ id: a.id, productName: a.product_name, functionCode: a.function, instanceUrl: a.instance_url }))}
      />

      {b.texts.map((t) => (
        <section key={t.id}>
          <h2>{t.kind_label}</h2>
          <p>{t.text}</p>
          {t.source_url && <p className="entity-meta">Source: <a href={t.source_url}>{t.source_url}</a></p>}
        </section>
      ))}

      <BodyMemberProposals bodyId={b.id} seats={b.seats.map((s) => ({ id: s.id, title: s.title }))} />
      <BodyTextProposals bodyId={b.id} />
      <SpiderCandidates jurisdictionId={b.jurisdiction_id} bodies={[{ id: b.id, name: b.name }]} bodyId={b.id} />

      <h2>Seats</h2>
      <ul>
        {b.seats.map((s) => (
          <li key={s.id}>{s.title}: {s.current_official_name ?? <span className="field-blank">vacant / not yet recorded</span>}</li>
        ))}
      </ul>

      {b.members.length > 0 && (
        <>
          <h2>Members</h2>
          <ul>
            {b.members.map((m) => (
              <li key={m.id}>
                {m.full_name}
                {m.title && ` — ${m.title}`}
                {m.appointed_by_text && ` (appointed by ${m.appointed_by_text})`}
                {m.term_text && `, ${m.term_text}`}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>Channels</h2>
      <ul>
        {b.channels.length === 0 && <li className="field-blank">None recorded.</li>}
        {b.channels.map((c) => (
          <li key={c.id}>
            {c.kind}: {c.status === "present" ? <a href={c.url ?? "#"}>{c.platform ?? c.url}</a> : c.status}
          </li>
        ))}
      </ul>

      <h2>Products in use</h2>
      <ul>
        {b.adoptions.length === 0 && <li className="field-blank">None recorded.</li>}
        {b.adoptions.map((a) => (
          <li key={a.id}>{a.product_name} {a.function ? `(${a.function})` : ""}</li>
        ))}
      </ul>
    </main>
    </JurisdictionEditProvider>
  );
}
