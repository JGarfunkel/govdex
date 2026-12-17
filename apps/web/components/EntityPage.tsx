import Link from "next/link";
import { AccordionSection } from "./Accordion";
import { CapabilityGlyphs } from "./CapabilityGlyphs";
import { ResourceGlyphs } from "./ResourceGlyphs";
import { ChannelGlyphs } from "./ChannelGlyphs";
import { EntityList } from "./EntityList";
import { HeaderWebsite } from "./HeaderWebsite";
import { SpiderCandidates } from "./SpiderCandidates";
import { AddCoreBody } from "./AddCoreBody";
import { RemoveBody } from "./RemoveBody";
import { Friction } from "./Friction";
import { AdoptionsCard } from "./AdoptionsCard";
import { JurisdictionEditors } from "./JurisdictionEditors";
import { JurisdictionEditProvider } from "./JurisdictionEditContext";
import type { GeoPayload } from "../lib/geoTypes";

interface Crumb {
  label: string;
  href: string;
}

export function EntityPage({
  payload,
  basePath,
  breadcrumbs,
}: {
  payload: GeoPayload;
  basePath: string;
  breadcrumbs: Crumb[];
}) {
  const {
    jurisdiction,
    adoptions,
    chiefExecutive,
    governingBody,
    legislativeDistricts,
    legislativeDistrictsSource,
    legislativeDistrictsLabel,
    committees,
    committeesSource,
    committeesLabel,
    advisoryBoards,
    advisoryBoardsSource,
    departments,
    departmentsSource,
    subdivisions,
    subdivisionsSource,
    subdivisionsLabel,
    additionalSubdivisions,
    linkedEntities,
    candidateDocuments,
    frictions,
  } = payload;
  const districtCount = legislativeDistricts.seats.length + legislativeDistricts.districts.length;
  // Every body already loaded for this jurisdiction, offered as the target
  // picker when promoting a spider-found channel candidate — see
  // SpiderCandidates, which defaults to a candidate's own source_body_id
  // (when the crawl was scoped to that body) and falls back to the first
  // entry here otherwise.
  const allBodies = [...chiefExecutive, ...governingBody, ...committees, ...advisoryBoards, ...departments].map((b) => ({ id: b.id, name: b.name }));

  return (
    <JurisdictionEditProvider jurisdictionId={jurisdiction.id}>
    <main>
      <header className="entity-header">
        <nav className="breadcrumb">
          {breadcrumbs.map((c, i) => (
            <span key={c.href}>
              {i > 0 && " / "}
              <Link href={c.href}>{c.label}</Link>
            </span>
          ))}
        </nav>

        <h1>
          {jurisdiction.localName ?? jurisdiction.concept} — {jurisdiction.name}
        </h1>
        <HeaderWebsite
          jurisdictionId={jurisdiction.id}
          website={jurisdiction.website}
          policyUrl={jurisdiction.policyUrl}
          budgetUrl={jurisdiction.budgetUrl}
          calendarUrl={jurisdiction.calendarUrl}
          hasActiveGovernment={jurisdiction.hasActiveGovernment}
        />
        {/* The jurisdiction's own contact email and channels — separate from
            any body's, which are listed with each body below. */}
        <span className="entity-glyph-rows">
          <ChannelGlyphs
            email={jurisdiction.email}
            channels={jurisdiction.channels}
            editTarget={{ table: "jurisdictions", id: jurisdiction.id }}
          />
          <span className="glyph-divider" aria-hidden="true" />
          {/* Capabilities belong to the jurisdiction (it licenses the tools),
              not to its executive or governing body. */}
          <CapabilityGlyphs category="chief_executive" adoptions={adoptions.filter((a) => !a.bodyId)} />
        </span>
        <p className="entity-meta">
          Last updated{" "}
          {new Date(jurisdiction.updatedAt).toLocaleDateString("en-US", {
            year: "numeric",
            month: "long",
            day: "numeric",
          })}
        </p>
        {jurisdiction.hasSevereFriction && (
          <p className="warning">
            <a href="#friction">⚠ Severe friction found — see Friction below</a>
          </p>
        )}
      </header>

      <JurisdictionEditors jurisdictionId={jurisdiction.id} />

      <SpiderCandidates jurisdictionId={jurisdiction.id} bodies={allBodies} />

      <section className="entity-plain">
        {chiefExecutive.length === 0 && (
          <p className="field-blank">
            No chief executive recorded.{" "}
            <AddCoreBody jurisdictionId={jurisdiction.id} categoryCode="chief_executive" />
          </p>
        )}
        <ul className="entity-list">
          {chiefExecutive.map((b) => (
            <li key={b.id}>
              <Link href={`/bodies/${b.id}`} className="entity-name">
                {b.name}
              </Link>
              <span className="entity-glyph-rows">
                <ResourceGlyphs
                  website={b.website}
                  agendaUrl={b.agendaUrl}
                  minutesUrl={b.minutesUrl}
                  showProjects
                  editTarget={{ table: "bodies", id: b.id }}
                />
                <span className="glyph-divider" aria-hidden="true" />
                <ChannelGlyphs email={b.email} channels={b.channels} editTarget={{ table: "bodies", id: b.id }} />
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="entity-plain">
        {governingBody.length === 0 && (
          <p className="field-blank">
            No governing body recorded.{" "}
            <AddCoreBody jurisdictionId={jurisdiction.id} categoryCode="official_elected" />
          </p>
        )}
        <ul className="entity-list">
          {governingBody.map((b) => (
            <li key={b.id}>
              <Link href={`/bodies/${b.id}`} className="entity-name">
                {b.name}
              </Link>
              <span className="entity-glyph-rows">
                <ResourceGlyphs
                  website={b.website}
                  agendaUrl={b.agendaUrl}
                  minutesUrl={b.minutesUrl}
                  showProjects
                  showMembers
                  memberCount={b.memberCount}
                  membersHref={`/bodies/${b.id}`}
                  editTarget={{ table: "bodies", id: b.id }}
                />
                <span className="glyph-divider" aria-hidden="true" />
                <ChannelGlyphs email={b.email} channels={b.channels} editTarget={{ table: "bodies", id: b.id }} />
              </span>
            </li>
          ))}
        </ul>
      </section>

      <AdoptionsCard adoptions={adoptions} />

      {legislativeDistrictsLabel && (
        <AccordionSection
          title={legislativeDistrictsLabel}
          count={districtCount}
          source={legislativeDistrictsSource}
          sourceEditColumn="legislative_districts_url"
          jurisdictionId={jurisdiction.id}
        >
          {districtCount === 0 && <p className="field-blank">No seats or districts recorded.</p>}
          {legislativeDistricts.seats.length > 0 && (
            <ul className="entity-list">
              {legislativeDistricts.seats.map((s) => (
                <li key={s.id}>
                  <span className="entity-name">{s.title}</span>
                  <span className="entity-meta">{s.officialName ?? "vacant / not yet recorded"}</span>
                </li>
              ))}
            </ul>
          )}
          {legislativeDistricts.districts.length > 0 && <EntityList items={legislativeDistricts.districts} basePath={basePath} />}
        </AccordionSection>
      )}

      {committeesLabel && (
        <AccordionSection title={committeesLabel} count={committees.length} source={committeesSource}>
          {committees.length === 0 && <p className="field-blank">No committees recorded.</p>}
          <ul className="entity-list">
            {committees.map((b) => (
              <li key={b.id}>
                <Link href={`/bodies/${b.id}`} className="entity-name">
                  {b.name}
                </Link>
                <span className="entity-glyph-rows">
                  <ResourceGlyphs
                    website={b.website}
                    agendaUrl={b.agendaUrl}
                    minutesUrl={b.minutesUrl}
                    showProjects
                    showMembers
                    memberCount={b.memberCount}
                    membersHref={`/bodies/${b.id}`}
                    editTarget={{ table: "bodies", id: b.id }}
                  />
                  <span className="glyph-divider" aria-hidden="true" />
                  <ChannelGlyphs email={b.email} channels={b.channels} editTarget={{ table: "bodies", id: b.id }} />
                  <span className="glyph-divider" aria-hidden="true" />
                  <CapabilityGlyphs category={b.category} adoptions={b.adoptions} />
                </span>
                <RemoveBody bodyId={b.id} name={b.name} />
              </li>
            ))}
          </ul>
        </AccordionSection>
      )}

      <AccordionSection title="Advisory boards" count={advisoryBoards.length} source={advisoryBoardsSource}>
        {advisoryBoards.length === 0 && <p className="field-blank">No advisory boards recorded.</p>}
        <ul className="entity-list">
          {advisoryBoards.map((b) => (
            <li key={b.id}>
              <Link href={`/bodies/${b.id}`} className="entity-name">
                {b.name}
              </Link>
              <span className="entity-glyph-rows">
                <ResourceGlyphs
                  website={b.website}
                  agendaUrl={b.agendaUrl}
                  minutesUrl={b.minutesUrl}
                  showProjects
                  showMembers
                  memberCount={b.memberCount}
                  membersHref={`/bodies/${b.id}`}
                  editTarget={{ table: "bodies", id: b.id }}
                />
                <span className="glyph-divider" aria-hidden="true" />
                <ChannelGlyphs email={b.email} channels={b.channels} editTarget={{ table: "bodies", id: b.id }} />
                <span className="glyph-divider" aria-hidden="true" />
                <CapabilityGlyphs category={b.category} adoptions={b.adoptions} />
              </span>
              <RemoveBody bodyId={b.id} name={b.name} />
            </li>
          ))}
        </ul>
      </AccordionSection>

      <AccordionSection title="Departments" count={departments.length} source={departmentsSource}>
        {departments.length === 0 && <p className="field-blank">No departments recorded.</p>}
        <ul className="entity-list">
          {departments.map((b) => (
            <li key={b.id}>
              <Link href={`/bodies/${b.id}`} className="entity-name">
                {b.name}
              </Link>
              <span className="entity-glyph-rows">
                <ResourceGlyphs
                  website={b.website}
                  agendaUrl={b.agendaUrl}
                  minutesUrl={b.minutesUrl}
                  showProjects
                  showMembers
                  memberCount={b.memberCount}
                  membersHref={`/bodies/${b.id}`}
                  editTarget={{ table: "bodies", id: b.id }}
                />
                <span className="glyph-divider" aria-hidden="true" />
                <ChannelGlyphs email={b.email} channels={b.channels} editTarget={{ table: "bodies", id: b.id }} />
                <span className="glyph-divider" aria-hidden="true" />
                <CapabilityGlyphs category={b.category} adoptions={b.adoptions} />
              </span>
              <RemoveBody bodyId={b.id} name={b.name} />
            </li>
          ))}
        </ul>
      </AccordionSection>

      {additionalSubdivisions.map((section) => (
        <AccordionSection key={section.label} title={section.label} count={section.entities.length} source={section.source}>
          {section.entities.length === 0 && <p className="field-blank">No {section.label.toLowerCase()} recorded.</p>}
          <EntityList items={section.entities} basePath={basePath} />
        </AccordionSection>
      ))}

      {subdivisionsLabel && (
        <AccordionSection title={subdivisionsLabel} count={subdivisions.length} source={subdivisionsSource}>
          {subdivisions.length === 0 && <p className="field-blank">No {subdivisionsLabel.toLowerCase()} recorded.</p>}
          <EntityList items={subdivisions} basePath={basePath} />
        </AccordionSection>
      )}

      <AccordionSection title="Linked entities" count={linkedEntities.length}>
        {linkedEntities.length === 0 && <p className="field-blank">No linked entities recorded.</p>}
        <ul className="entity-list">
          {linkedEntities.map((e) => (
            <li key={e.id}>
              <Link href={`/jurisdictions/${e.id}`} className="entity-name">
                {e.name} <span className="entity-meta">({e.localName ?? e.concept})</span>
              </Link>
              <span className="entity-glyph-rows">
                <ResourceGlyphs website={e.website} editTarget={e.editTarget} isJurisdiction />
                <span className="glyph-divider" aria-hidden="true" />
                <ChannelGlyphs email={e.email} channels={e.channels} editTarget={e.channelEditTarget} />
              </span>
            </li>
          ))}
        </ul>
      </AccordionSection>

      <AccordionSection title="Crawled documents" count={candidateDocuments.length}>
        {candidateDocuments.length === 0 && <p className="field-blank">No crawled documents recorded.</p>}
        <ul className="entity-list">
          {candidateDocuments.map((d) => (
            <li key={d.id}>
              <a href={d.targetUrl} target="_blank" rel="noopener noreferrer" className="entity-name">
                {d.title ?? d.targetUrl}
              </a>
              <span className="entity-meta">
                {d.cached && <i className="ti ti-device-floppy" title="cached locally" />}{" "}
                last fetched{" "}
                {new Date(d.discoveredAt).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}
              </span>
            </li>
          ))}
        </ul>
      </AccordionSection>

      <AccordionSection id="friction" title="Friction" count={frictions.length}>
        <Friction jurisdictionId={jurisdiction.id} frictions={frictions} />
      </AccordionSection>
    </main>
    </JurisdictionEditProvider>
  );
}
