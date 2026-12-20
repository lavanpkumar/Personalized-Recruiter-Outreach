import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeJobProfile,
  detectEmailPattern,
  formatCorporateEmail,
  scoreCandidate,
  parseLinkedInSearchHtml,
  findRecruiters,
  type RawCandidate,
} from "./recruiter-finder";
import { PipelineError } from "./pipeline-error";

test("analyzeJobProfile classifies intern, ML, and engineering roles with team keywords and location", () => {
  const intern = analyzeJobProfile({
    title: "Software Engineering Intern — Summer 2026",
    company: "Stripe",
    companyDomain: "stripe.com",
    location: "San Francisco, CA",
    description: "Join our Payments team as a summer intern.",
  });
  assert.equal(intern.seniority, "intern");
  assert.equal(intern.functionArea, "campus_early_career");
  assert.ok(intern.targetRecruiterTitles.includes("University Recruiter"));
  assert.ok(intern.teamKeywords.includes("payments"));
  assert.ok(intern.locationTokens.includes("san francisco"));

  const ml = analyzeJobProfile({
    title: "Senior Machine Learning Engineer, Search",
    company: "Acme",
    companyDomain: "acme.com",
    location: "New York, NY",
    description: "Build LLM ranking systems for search.",
  });
  assert.equal(ml.seniority, "senior");
  assert.equal(ml.functionArea, "ml_ai");
  assert.ok(ml.targetRecruiterTitles.includes("AI/ML Recruiter"));
  assert.ok(ml.teamKeywords.includes("search"));
});

test("detectEmailPattern and formatCorporateEmail handle real patterns and Unicode names", () => {
  assert.equal(detectEmailPattern(["alex.rivera@acme.com", "careers@acme.com"], "acme.com"), "first.last");
  assert.equal(detectEmailPattern(["alex_rivera@acme.com"], "acme.com"), "first_last");
  assert.equal(detectEmailPattern(["arivera@acme.com"], "acme.com"), "flast");
  assert.equal(detectEmailPattern([], "acme.com", "flast"), "flast");

  assert.equal(formatCorporateEmail("Zoë García", "acme.com", "first.last"), "zoe.garcia@acme.com");
  assert.equal(formatCorporateEmail("Alex O'Connor", "acme.com", "flast"), "aoconnor@acme.com");
  assert.equal(formatCorporateEmail("Single", "acme.com", "first.last"), null);
});

test("scoreCandidate ranks direct posting, hiring posts, new-hire tags, and specialists above generic HR", () => {
  const profile = analyzeJobProfile({
    title: "Senior Backend Engineer, Payments",
    company: "Stripe",
    companyDomain: "stripe.com",
    department: "Payments",
    location: "San Francisco, CA",
    description: "Build scalable payments infrastructure in San Francisco.",
  });

  const make = (overrides: Partial<RawCandidate>): RawCandidate => ({
    name: "Sam Taylor",
    position: "HR Generalist",
    email: "sam.taylor@stripe.com",
    emailSource: "inferred_company_pattern",
    organization: "Stripe",
    domain: "stripe.com",
    signalType: "role_matched_recruiter",
    evidence: "Matched Stripe",
    sourceUrl: "https://www.linkedin.com/in/samtaylor",
    linkedinUrl: "https://www.linkedin.com/in/samtaylor",
    location: null,
    provider: "Gemini Web Research",
    ...overrides,
  });

  const direct = scoreCandidate(make({
    position: "Technical Recruiter, Payments",
    signalType: "job_posting_direct",
    emailSource: "published_on_job_page",
    location: "San Francisco",
  }), profile);

  const announcementTag = scoreCandidate(make({
    position: "Technical Recruiter",
    signalType: "linkedin_announcement_tag",
    evidence: "Thanked in a new-hire post for Payments backend engineering in San Francisco",
  }), profile);

  const genericHr = scoreCandidate(make({
    position: "Human Resources Coordinator",
    signalType: "role_matched_recruiter",
    evidence: "General HR role at Stripe",
  }), profile);

  assert.ok(direct.relevanceScore > announcementTag.relevanceScore, "direct posting contact should outrank announcement tag");
  assert.ok(announcementTag.relevanceScore > genericHr.relevanceScore + 25, "new-hire tagged technical recruiter must far outrank generic HR");
  assert.match(announcementTag.matchReason, /new-hire post/i);
  assert.match(announcementTag.matchReason, /payments/i);
});

test("parseLinkedInSearchHtml extracts matching LinkedIn profiles and hiring posts while ignoring unrelated companies", () => {
  const profile = analyzeJobProfile({
    title: "Software Engineer",
    company: "Acme",
    companyDomain: "acme.com",
  });

  const profileHtml = `
    <table>
      <tr><td><a class="result-link" href="https://lite.duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.linkedin.com%2Fin%2Fmaria-lopez">Maria Lopez - Senior Technical Recruiter - Acme | LinkedIn</a></td></tr>
      <tr><td class="result-snippet">Technical Recruiter hiring backend engineers at Acme in Seattle.</td></tr>
      <tr><td><a class="result-link" href="https://www.linkedin.com/in/other-person">Chris Evans - Technical Recruiter - OtherCorp | LinkedIn</a></td></tr>
      <tr><td class="result-snippet">Recruiter at OtherCorp.</td></tr>
    </table>
  `;
  const parsedProfiles = parseLinkedInSearchHtml(profileHtml, profile, "profile");
  assert.equal(parsedProfiles.length, 1);
  assert.equal(parsedProfiles[0]!.name, "Maria Lopez");
  assert.equal(parsedProfiles[0]!.linkedinUrl, "https://www.linkedin.com/in/maria-lopez");

  const postHtml = `
    <table>
      <tr><td><a class="result-link" href="https://www.linkedin.com/posts/david-kim_hiring-acme-123">David Kim on LinkedIn: We're hiring Software Engineers at Acme!</a></td></tr>
      <tr><td class="result-snippet">We're hiring backend engineers to join our team at Acme.</td></tr>
    </table>
  `;
  const parsedPosts = parseLinkedInSearchHtml(postHtml, profile, "post");
  assert.equal(parsedPosts.length, 1);
  assert.equal(parsedPosts[0]!.signalType, "linkedin_hiring_post");
  assert.equal(parsedPosts[0]!.name, "David Kim");
});

test("findRecruiters combines direct contacts and Gemini search grounding, filters placeholders, and ranks by job relevance", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.hostname, "generativelanguage.googleapis.com");
      assert.equal((init?.headers as Record<string, string>)["x-goog-api-key"], "test-gemini-key");
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(body.tools, [{ google_search: {} }]);
      return new Response(JSON.stringify({
        candidates: [{
          finishReason: "STOP",
          content: {
            parts: [{
              text: JSON.stringify({
                companyDomain: "acme.com",
                emailPatternHint: "first.last",
                candidates: [
                  {
                    name: "Jane Doe",
                    position: "Technical Recruiter",
                    email: null,
                    signalType: "role_matched_recruiter",
                    evidence: "Placeholder should be rejected",
                  },
                  {
                    name: "Priya Patel",
                    position: "University Recruiter — Engineering",
                    email: null,
                    signalType: "linkedin_announcement_tag",
                    evidence: "Tagged by incoming SWE intern thanking Priya for guiding their Acme interview",
                    sourceUrl: "https://www.linkedin.com/posts/new-hire_acme-intern-123",
                    linkedinUrl: "https://www.linkedin.com/in/priya-patel-recruiting",
                    location: "San Francisco",
                  },
                  {
                    name: "Jordan Lee",
                    position: "Human Resources Generalist",
                    email: "jordan.lee@acme.com",
                    signalType: "role_matched_recruiter",
                    evidence: "HR team at Acme",
                    linkedinUrl: "https://www.linkedin.com/in/jordan-lee",
                    location: "Austin",
                  },
                ],
              }),
            }],
          },
          groundingMetadata: {
            groundingChunks: [{ web: { uri: "https://www.linkedin.com/posts/new-hire_acme-intern-123", title: "Acme Intern Post" } }],
          },
        }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    };

    const contacts = await findRecruiters({
      title: "Software Engineering Intern",
      company: "Acme",
      companyDomain: "acme.com",
      location: "San Francisco, CA",
      description: "Summer software engineering internship in San Francisco.",
      directContacts: [],
      observedEmails: [],
    }, { geminiApiKey: "test-gemini-key", skipPublicFallback: true });

    assert.equal(contacts.length, 2, "Placeholder Jane Doe must be filtered out");
    assert.equal(contacts[0]!.name, "Priya Patel", "New-hire tagged University Recruiter must rank #1 over generic HR");
    assert.equal(contacts[0]!.email, "priya.patel@acme.com");
    assert.equal(contacts[0]!.signalType, "linkedin_announcement_tag");
    assert.equal(contacts[0]!.emailSource, "inferred_company_pattern");
    assert.equal(contacts[0]!.linkedinUrl, "https://www.linkedin.com/in/priya-patel-recruiting");
    assert.equal(contacts[1]!.name, "Jordan Lee");
    assert.ok((contacts[0]!.relevanceScore ?? 0) > (contacts[1]!.relevanceScore ?? 0));

    await assert.rejects(
      findRecruiters({ company: " ", companyDomain: "" }, { skipPublicFallback: true }),
      (e: unknown) => e instanceof PipelineError && e.code === "COMPANY_UNKNOWN",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
