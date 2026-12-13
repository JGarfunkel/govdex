import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { reduceHtml } from "./reduce";
import { runRules } from "./rules";
import { asName, parseEntry } from "./structural/members";
import { buildPage } from "./structural";
import { loadProfiles, detectProfile } from "./structural/profiles";
import { findForwardLink } from "./structural/redirect";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "structural", "fixtures");
const fx = (n: string) => readFileSync(path.join(dir, n), "utf8");
const KINDS = [{ id: "mission", maxChars: 1500 }, { id: "goals", maxChars: 2500 }];
const ALL = { members: true, text: true, schedule: true };

function run(file: string, name = "Board", cadence: string | null = null) {
  const html = fx(file);
  return runRules(html, reduceHtml(html).text, { name, meeting_cadence: cadence }, ALL, KINDS);
}

describe("parseEntry / asName", () => {
  it("parses common roster line shapes", () => {
    expect(parseEntry("Jane Doe, Chair")).toMatchObject({ full_name: "Jane Doe", title: "Chair" });
    expect(parseEntry("Chair - Jane Doe")).toMatchObject({ full_name: "Jane Doe", title: "Chair" });
    expect(parseEntry("Jane Doe (Vice Chair)")).toMatchObject({ full_name: "Jane Doe", title: "Vice Chair" });
    expect(parseEntry("Jane Doe")).toMatchObject({ full_name: "Jane Doe", title: null });
    expect(parseEntry("Hon. Jane Q. Doe, Mayor")).toMatchObject({ full_name: "Jane Q. Doe", title: "Mayor" });
  });
  it("keeps suffixes with the name and dates as terms", () => {
    expect(parseEntry("Curtis Brewington, Sr. - Chair")).toMatchObject({ full_name: "Curtis Brewington", title: "Chair" });
    expect(parseEntry("Timothy Hays, Chairman 3/13/2019 - 12/31/2024")).toMatchObject({ title: "Chairman", term_text: "3/13/2019 - 12/31/2024" });
    expect(parseEntry("Amy Karpati, Chair\nChair Term Expiration: April 2027")).toMatchObject({ title: "Chair", term_text: "Term Expiration: April 2027" });
  });
  it("rejects labels, roles and single tokens", () => {
    for (const s of ["Contact Us", "Planning Board", "Town Clerk", "Vacant, Member", "Read More", "Agendas & Minutes"]) {
      expect(parseEntry(s)).toBeNull();
    }
    expect(asName("Open Space Committee")).toBeNull();
    expect(asName("Susan Park")).not.toBeNull(); // Park is a surname, not a stop word
    expect(asName("Davey “Buzz” Riley")).not.toBeNull();
  });
});

describe("CivicPlus profile + headed sections", () => {
  const html = fx("civicplus-board.html");
  it("detects the profile from config", () => {
    const page = buildPage(html);
    expect(page.profile?.id).toBe("civicplus");
    expect(buildPage("<html><body><p>x</p></body></html>").profile).toBeNull();
    expect(detectProfile(page.$, html, loadProfiles())?.id).toBe("civicplus");
  });
  const r = run("civicplus-board.html", "Airport Advisory Board");
  it("members from the list under 'Members', not the staff list", () => {
    expect(r.members?.status).toBe("settled");
    const names = r.members!.items.map((i) => i.value.full_name);
    expect(names).toEqual(["Carole Conklin", "Pamela Dingee", "John Moynihan", "Marcus Blacknall"]);
    expect(r.members!.items[0].value.title).toBe("Chairperson");
    expect(r.members!.items[0].flags).toContain("layout:list");
  });
  it("mission as a paragraph and goals as a list, both verbatim and this_body", () => {
    const m = r.texts!.items.find((i) => i.value.kind === "mission")!;
    const g = r.texts!.items.find((i) => i.value.kind === "goals")!;
    expect(m.value.text).toMatch(/^The Airport Advisory Board serves as a resource/);
    expect(m.value.scope).toBe("this_body");
    expect(g.value.text.split("\n")).toEqual([
      "Enhance communication: Serve as a bridge between residents and the Town Board.",
      "Inform residents: Serve as a resource providing facts and knowledge.",
      "Understand community concerns",
    ]);
    expect(r.texts!.kindStatus).toEqual({ mission: "settled", goals: "settled" });
  });
  it("schedule sentence with location and exception, text only", () => {
    const s = r.schedule!.items[0].value;
    expect(r.schedule!.status).toBe("settled");
    expect(s.schedule_text).toMatch(/second Thursday of each month at 7 PM/);
    expect(s.location_text).toMatch(/Town Hall/);
    expect(s.exceptions_text).toBe("No meeting is held in August.");
    expect(s.diff_hint).toBe("new");
  });
  it("diff hint against current cadence", () => {
    const same = run("civicplus-board.html", "Airport Advisory Board", "x");
    expect(same.schedule!.items[0].value.diff_hint).toBe("differs");
  });
});

describe("other layouts", () => {
  it("table without header, name cell in nested block, a pseudo-heading 'Members' paragraph, vacant row skipped", () => {
    const r = run("table-members.html", "Planning Board");
    expect(r.members?.status).toBe("settled");
    expect(r.members!.items.map((i) => [i.value.full_name, i.value.title])).toEqual([
      ["Michael Example", "Chair"], ["Wanda Sample", "Vice-Chair"], ["Robin Placeholder", "Member"],
    ]);
    expect(r.members!.items[0].value.term_text).toBe("12/01/2027");
  });
  it("paragraph rosters under a members heading", () => {
    const r = run("paras-dates.html", "Open Space Committee");
    expect(r.members?.status).toBe("settled");
    expect(r.members!.items[0].flags).toContain("layout:paras");
    expect(r.members!.items.map((i) => i.value.full_name)).toEqual(["John Needham", "Wendy Example", "George Sample"]);
    expect(r.members!.items[0].value.term_text).toMatch(/12\/31\/26/);
  });
  it("a 'roster available online' heading is a non-signal, not unsettled", () => {
    const html = "<html><body><h1>Board</h1><h2>Members</h2><p>The current Membership List is available online.</p></body></html>";
    const r = runRules(html, reduceHtml(html).text, { name: "Board", meeting_cadence: null }, ALL, KINDS);
    expect(r.members?.status).toBe("empty");
  });
  it("inline label with weak heading (Yonkers) wins: mission from 'Purpose:' sentence", () => {
    const r = run("yonkers-overview.html", "Board of Assessment Review");
    const m = r.texts!.items.find((i) => i.value.kind === "mission")!;
    expect(m.value.text).toMatch(/^To hear complaints in relation to the assessment/);
    expect(m.flags).toContain("inline_label");
    expect(r.texts!.kindStatus.goals).toBe("empty");
    expect(r.schedule?.status).toBe("empty"); // "As Posted" has no pattern
    expect(r.members!.items.map((i) => i.value.full_name)).toEqual(["Devin Willacy", "Paul Costa"]);
  });
  it("'The mission of X is to...' sentence; dated meeting list and deadline sentences are not schedules", () => {
    const r = run("prose-mission.html", "Board of Architectural Review");
    const m = r.texts!.items.find((i) => i.value.kind === "mission")!;
    expect(m.flags).toContain("mission_sentence");
    expect(r.schedule?.items).toEqual([]);
    expect(r.schedule?.status).toBe("empty"); // dated list rejection is not a model-worthy signal
  });
  it("JSON-LD Person beats other layouts", () => {
    const r = run("jsonld.html", "Town Board");
    expect(r.members!.items.map((i) => [i.value.full_name, i.value.title])).toEqual([["Jane Roe", "Supervisor"], ["John Doe", "Councilman"]]);
    expect(r.members!.items[0].value.email).toBe("jroe@town.example");
    expect(r.schedule!.items[0].value.schedule_text).toMatch(/every first and third Tuesday at 7:00 pm/);
  });
  it("an Overview section is settled mission text (no model needed); explicit Mission outranks it", () => {
    const only = '<html><body><h1>Zoning Board</h1><h2>Overview</h2><p>The Zoning Board of Appeals hears requests for variances from the zoning code.</p></body></html>';
    const r = runRules(only, reduceHtml(only).text, { name: "Zoning Board", meeting_cadence: null }, ALL, KINDS);
    expect(r.texts!.kindStatus.mission).toBe("settled");
    expect(r.texts!.items[0].flags).toContain("label:overview");
    const both = only.replace("<h2>Overview</h2>", "<h2>Overview</h2><p>Overview text that is long enough to be a passage.</p><h2>Mission</h2><p>Our mission is fair and timely review of variance requests.</p>");
    const r2 = runRules(both, reduceHtml(both).text, { name: "Zoning Board", meeting_cadence: null }, ALL, KINDS);
    expect(r2.texts!.items[0].value.text).toMatch(/^Our mission is fair/);
  });
  it("an unlabeled opening paragraph under the title is a hint for the model, never a proposal", () => {
    const html = '<html><body><nav>Home</nav><h1>Comprehensive Plan Advisory Committee</h1><div><p>Building off the foundational work of seven sub-committees, the Town Board appointed a ten-member committee to continue drafting an updated plan.</p><p>CPAC Meeting #1 (2-29-2024): the committee held its inaugural meeting.</p></div></body></html>';
    const r = runRules(html, reduceHtml(html).text, { name: "Comprehensive Plan Advisory Committee", meeting_cadence: null }, ALL, KINDS);
    expect(r.texts!.items).toEqual([]);
    expect(r.texts!.kindStatus.mission).toBe("unsettled");
    expect(r.texts!.hints.mission).toMatch(/^Building off the foundational work/);
    // a first block that is not prose (e.g. a list or a short line) gives no hint
    const none = '<html><body><h1>Committee</h1><p>Welcome!</p></body></html>';
    const r2 = runRules(none, reduceHtml(none).text, { name: "Committee", meeting_cadence: null }, ALL, KINDS);
    expect(r2.texts!.hints.mission).toBeUndefined();
    expect(r2.texts!.kindStatus.mission).toBe("empty");
  });
});

describe("lazy redirect stubs (findForwardLink)", () => {
  const NAME = "Lipchitz Studio Building Use Study Committee";
  const stub = `<html><head><title>Staff Directory</title></head><body><nav><a href="/27/Boards-Committees">Boards &amp; Committees</a></nav>
    <h2>${NAME}</h2><p>Link: <a class="body-color-link fw-bold" href="/752/Lipchitz-Studio-Building-Use-Study-Commi">${NAME} Page</a></p>
    <p>Physical Address 7 Maple Avenue</p><a href="mailto:x@y.org">Email ${NAME}</a><a href="/directory.aspx">Back to Directory</a></body></html>`;
  it("finds the same-site link whose text names the body", () => {
    expect(findForwardLink(stub, "https://www.hohny.gov/m/directory/department?did=54", NAME)).toEqual({
      url: "https://www.hohny.gov/752/Lipchitz-Studio-Building-Use-Study-Commi",
      text: `${NAME} Page`,
    });
  });
  it("a link ending in 'Page' that shares a distinctive word with the name (abbreviated name)", () => {
    const html = `<html><head><title>Staff Directory \u2022 CPU LWRP Committee</title></head><body><h2>Comp Plan Update &amp; LWRP Committee</h2><p>Link: <a href="/455/Comp-Plan-Update-LWRP-Committee">CPU LWRP Committee Page</a></p><a href="/m/directory/department?did=19">Boards &amp; Committees</a></body></html>`;
    expect(findForwardLink(html, "https://www.hohny.gov/m/directory/department?did=48", "Comp Plan Update & LWRP Committee")?.url)
      .toBe("https://www.hohny.gov/455/Comp-Plan-Update-LWRP-Committee");
  });
  it("ignores other hosts, the page itself, mailto, files and unrelated links; needs a 2+ word name", () => {
    const other = `<a href="https://elsewhere.org/x">${NAME} Page</a><a href="/self">${NAME}</a><a href="/a.pdf">${NAME} Charter</a><a href="/z">Parks Commission</a>`;
    expect(findForwardLink(`<html><body>${other}</body></html>`, "https://www.hohny.gov/self", NAME)).toBeNull();
    expect(findForwardLink(stub, "https://www.hohny.gov/x", "Board")).toBeNull();
  });
  it("a body page that already has content does not need to be followed (rules settle it)", () => {
    const real = readFileSync(path.join(dir, "civicplus-board.html"), "utf8");
    const r = runRules(real, reduceHtml(real).text, { name: "Airport Advisory Board", meeting_cadence: null }, ALL, KINDS);
    expect(r.members?.status).toBe("settled");
  });
  it("a run-in bold body name ('<strong>Name</strong><br>text') after the roster is an About section; sidebar boxes are not text", () => {
    const html = `<html><body><h1>Conservation Advisory Council</h1><div class="post">
      <p>Meeting Agendas &amp; Minutes Additional Links:</p><ul><li>Natural Resources Inventory</li><li>Reusable Bag Initiative</li></ul>
      <p><strong>Conservation Advisory Council</strong><br />The Conservation Advisory Council is to consist of nine members appointed by the Village Board for terms of two years. Its primary mission is to advise on the protection of the Village's natural resources.</p>
      <ul><li>Research in the land area of the Village.</li><li>Seek to coordinate the activities of similar bodies.</li></ul></div>
      <div class="aside-2"><p>What's new: Click here to pay taxes, purchase bulk pick-up stickers, recycling bins, and more.</p></div></body></html>`;
    const r = runRules(html, reduceHtml(html).text, { name: "Conservation Advisory Council", meeting_cadence: null }, ALL, KINDS);
    const m = r.texts!.items.find((i) => i.value.kind === "mission")!;
    expect(m.flags).toContain("label:body-name");
    expect(m.value.text).toMatch(/^The Conservation Advisory Council is to consist of nine members/);
    expect(m.value.text).not.toMatch(/What's new/);
    expect(r.texts!.kindStatus.mission).toBe("settled");
  });

  it("a layout table: a bold one-cell row heads the roster; VACANT rows are skipped; a bold name after <br>s is About", () => {
    const r = run("layout-table.html", "Leonard Park Committee");
    expect(r.members!.status).toBe("settled");
    const names = r.members!.items.map((i) => i.value.full_name);
    expect(names).toEqual(["Theresa Sacchetti", "Peter Grunthal", "Erin Heaton"]);
    expect(r.members!.items[2].value.title).toBe("Chair");
    const m = r.texts!.items.find((i) => i.value.kind === "mission")!;
    expect(m.flags).toContain("label:body-name");
    expect(m.value.text).toMatch(/^The purpose of the Leonard Park Committee/);
    expect(m.value.text).not.toMatch(/Agendas/);
  });

  it("Mount Kisco table shapes: a parenthetical remark beside the bold Members label, a nested-table cell, and honorific/first/last cells", () => {
    const fire = `<html><body><h1>Board of Fire Commissioners</h1><table>
      <tr><td><strong>Contact:</strong></td><td>Frank Mannion, Chairman</td></tr>
      <tr><td><strong>&nbsp;Members:</strong></td><td>(4 Year Term)</td></tr>
      <tr><td>&nbsp;Francis Mannion, Chairman</td><td>12/4/2028</td></tr>
      <tr><td>&nbsp;Gina DiLeo</td><td>12/7/2026</td></tr>
      <tr><td><table><tr><td>&nbsp;Tom Comito, Jr.</td><td>&nbsp;</td></tr></table></td><td>12/6/2027</td></tr>
      <tr><td>&nbsp;Vacant</td><td>12/2/2029</td></tr></table></body></html>`;
    const a = runRules(fire, reduceHtml(fire).text, { name: "Board of Fire Commissioners", meeting_cadence: null }, ALL, KINDS);
    expect(a.members!.items.map((i) => [i.value.full_name, i.value.title, i.value.term_text])).toEqual([
      ["Francis Mannion", "Chairman", "12/4/2028"],
      ["Gina DiLeo", null, "12/7/2026"],
      ["Tom Comito", null, "12/6/2027"],
    ]);
    const cs = `<html><body><h1>Complete Streets Committee</h1><br /><strong>Members:</strong><br /><table>
      <tr><td>Mr.&nbsp;</td><td>David&nbsp;</td><td>Gorin&nbsp;</td></tr>
      <tr><td>Ms.&nbsp;</td><td>Beth&nbsp;</td><td>Vetare-Civitello</td></tr>
      <tr><td>Trustee</td><td>Angie</td><td>Guerra-Garcia</td></tr></table></body></html>`;
    const b = runRules(cs, reduceHtml(cs).text, { name: "Complete Streets Committee", meeting_cadence: null }, ALL, KINDS);
    expect(b.members!.items.map((i) => [i.value.full_name, i.value.title])).toEqual([
      ["David Gorin", null], ["Beth Vetare-Civitello", null], ["Angie Guerra-Garcia", "Trustee"],
    ]);
  });

  it("civicplus: a roster in a separate .widgetTable section (own header h2) outside div.fr-view is read", () => {
    const html = `<html><body><div class="widget editor"><div class="fr-view"><h2 class="subhead1">Overview</h2><p>The Planning Board reviews site plans and subdivisions in the Village.</p></div></div>
      <section class="widget widgetTable pageStyles"><header><h2>Planning Board Members</h2></header><div><table>
      <thead><tr><th>Name</th><th>Title</th><th>Term Expiration</th></tr></thead><tbody>
      <tr><td>Eva Alligood</td><td>Chairperson</td><td>2030</td></tr>
      <tr><td>Richard Bass</td><td>Member</td><td>2026</td></tr>
      <tr><td>Thomas Speyer</td><td>Alternate</td><td>2028</td></tr></tbody></table></div></section></body></html>`;
    const r = runRules(html, reduceHtml(html).text, { name: "Planning Board", meeting_cadence: null }, ALL, KINDS);
    expect(r.members!.items.map((i) => [i.value.full_name, i.value.title, i.value.term_text])).toEqual([
      ["Eva Alligood", "Chairperson", "2030"], ["Richard Bass", "Member", "2026"], ["Thomas Speyer", "Alternate", "2028"],
    ]);
  });

  it("an all-bold label row ('Members (3 Year Terms) | Terms') heads the roster; a bare 'Name | Title' header row does not", () => {
    const html = `<html><body><h1>Landmark Commission</h1><table>
      <tr><td><strong>Phone:</strong></td><td>914-864-0033</td></tr>
      <tr><td><strong>Members (3 Year Terms)</strong></td><td><strong>Terms</strong></td></tr>
      <tr><td>Joan Stewart</td><td>12/1/2025</td></tr>
      <tr><td>Michael Kirsch, Chair</td><td>12/5/2027</td></tr>
      <tr><td>Jessica Cox</td><td>12/1/2025</td></tr>
      <tr><td>Vacant</td><td>&nbsp;</td></tr></table></body></html>`;
    const r = runRules(html, reduceHtml(html).text, { name: "Landmark Commission", meeting_cadence: null }, ALL, KINDS);
    expect(r.members!.items.map((i) => [i.value.full_name, i.value.title, i.value.term_text])).toEqual([
      ["Joan Stewart", null, "12/1/2025"], ["Michael Kirsch", "Chair", "12/5/2027"], ["Jessica Cox", null, "12/1/2025"],
    ]);
    const hdr = `<html><body><h2>Board Members</h2><table>
      <tr><td><strong>Name</strong></td><td><strong>Title</strong></td></tr>
      <tr><td>Joan Stewart</td><td>Chair</td></tr><tr><td>Jessica Cox</td><td>Member</td></tr></table></body></html>`;
    const h = runRules(hdr, reduceHtml(hdr).text, { name: "Board", meeting_cadence: null }, ALL, KINDS);
    expect(h.members!.items.map((i) => [i.value.full_name, i.value.title])).toEqual([["Joan Stewart", "Chair"], ["Jessica Cox", "Member"]]);
  });
});
