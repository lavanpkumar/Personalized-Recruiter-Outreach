import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanCompanyForSearch,
  clearRecruiterSearchCache,
  analyzeJobProfile,
  detectEmailPattern,
  formatCorporateEmail,
  scoreCandidate,
  parseWebSearchHits,
  parseLinkedInSearchHtml,
  findRecruiters,
  type RawCandidate,
  type WebSearchHit,
} from "./recruiter-finder";
import { PipelineError } from "./pipeline-error";

test("analyzeJobProfile classifies intern, ML, and engineering roles with team keywords and location", () => {
  assert.equal(cleanCompanyForSearch("100 Salesforce, Inc."), "Salesforce");
  assert.equal(cleanCompanyForSearch("001 - Stripe, LLC"), "Stripe");

  const intern = analyzeJobProfile({
    title: "Software Engineering Intern — Summer 2026",
    company: "100 Stripe, Inc.",
    companyDomain: "stripe.com",
    location: "San Francisco, CA",
    description: "Join our Payments team as a summer intern.",
  });
  assert.equal(intern.company, "Stripe");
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
    provider: "Tavily + Gemini Analysis",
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
  assert.ok(announcementTag.relevanceScore > genericHr.relevanceScore + 35, "new-hire tagged technical recruiter must far outrank generic HR");
  assert.match(announcementTag.matchReason, /new-hire post/i);
  assert.match(announcementTag.matchReason, /engineering recruiting specialty/i);
  assert.match(announcementTag.matchReason, /payments/i);
});

test("parseWebSearchHits keeps current company recruiters, excludes former employees, and parses new-hire thank-you posts", () => {
  const profile = analyzeJobProfile({
    title: "Senior Software Engineer",
    company: "Salesforce",
    companyDomain: "salesforce.com",
    location: "San Francisco, CA",
    description: "Build cloud services at Salesforce in San Francisco.",
  });

  const hits: WebSearchHit[] = [
    {
      url: "https://www.linkedin.com/in/aprilfreese",
      title: "April Freese - Technical Recruiter at Salesforce | LinkedIn",
      content: [
        "# April Freese (She/Her)",
        "Headline: Technical Recruiter at Salesforce | Hiring Software Engineers in San Francisco #Hiring",
        "Location: San Francisco, California, United States",
        "## Experience",
        "- Technical Recruiter at Salesforce (Jan 2022 to present)",
      ].join("\n"),
      queryKind: "profile",
    },
    {
      url: "https://www.linkedin.com/in/rachel-pearl",
      title: "Rachel Pearl - Sr. Technical Recruiter at Apple | LinkedIn",
      content: [
        "# Rachel Pearl",
        "Headline: Sr. Technical Recruiter at Apple",
        "Current role: Sr. Technical Recruiter at Apple",
        "Location: San Francisco, California, United States",
        "## Experience",
        "- Sr. Technical Recruiter at Apple (2018 to present)",
        "- Technical Recruiter at Salesforce (2012 - 2014)",
      ].join("\n"),
      queryKind: "profile",
    },
    {
      url: "https://www.linkedin.com/posts/new-grad_salesforce-offer-123",
      title: "Excited to join Salesforce as a Software Engineer!",
      content: "Thrilled to share I am joining Salesforce! Huge thank you to my recruiter, Elena Gomez, and hiring manager Marcus Chen for making the interview process smooth.",
      queryKind: "post",
    },
  ];

  const parsed = parseWebSearchHits(hits, profile);
  assert.equal(parsed.length, 3, "Should keep April Freese + Elena Gomez + Marcus Chen and exclude former employee Rachel Pearl");
  assert.ok(!parsed.some(c => c.name === "Rachel Pearl"), "Former employee must be excluded");

  const april = parsed.find(c => c.name === "April Freese");
  assert.ok(april);
  assert.equal(april.signalType, "linkedin_hiring_post");
  assert.equal(april.location, "San Francisco, California, United States");

  const elena = parsed.find(c => c.name === "Elena Gomez");
  assert.ok(elena);
  assert.equal(elena.signalType, "linkedin_announcement_tag");

  const marcus = parsed.find(c => c.name === "Marcus Chen");
  assert.ok(marcus);
  assert.equal(marcus.signalType, "linkedin_announcement_tag");
  assert.match(marcus.position, /Hiring Manager/i);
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

test("findRecruiters uses Tavily keyless search + ungrounded Gemini JSON refinement, enforces URL grounding, and ranks by relevance", async () => {
  const originalFetch = globalThis.fetch;
  const originalTavilyKey = process.env.TAVILY_API_KEY;
  const originalSerperKey = process.env.SERPER_API_KEY;
  delete process.env.TAVILY_API_KEY;
  delete process.env.SERPER_API_KEY;

  let tavilyCalls = 0;
  let geminiCalls = 0;

  try {
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));

      if (url.hostname === "api.tavily.com") {
        tavilyCalls += 1;
        const headers = init?.headers as Record<string, string>;
        assert.equal(headers["X-Tavily-Access-Mode"], "keyless");
        const body = JSON.parse(String(init?.body)) as { query: string };

        if (body.query.includes("linkedin.com/in")) {
          return new Response(JSON.stringify({
            results: [
              {
                url: "https://www.linkedin.com/in/priya-patel-recruiting",
                title: "Priya Patel - University Recruiter at Acme | LinkedIn",
                content: "# Priya Patel\nHeadline: University Recruiter — Engineering at Acme\nLocation: San Francisco, CA",
              },
              {
                url: "https://www.linkedin.com/in/jordan-lee",
                title: "Jordan Lee - Human Resources Generalist at Acme | LinkedIn",
                content: "# Jordan Lee\nHeadline: Human Resources Generalist at Acme\nLocation: Austin, TX",
              },
            ],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }

        return new Response(JSON.stringify({
          results: [
            {
              url: "https://www.linkedin.com/posts/new-hire_acme-intern-123",
              title: "New SWE Intern at Acme!",
              content: "Excited to join Acme as a Software Engineering Intern! Thank you to my recruiter Priya Patel for guiding my interview process.",
            },
          ],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }

      if (url.hostname === "generativelanguage.googleapis.com") {
        geminiCalls += 1;
        assert.equal((init?.headers as Record<string, string>)["x-goog-api-key"], "test-gemini-key");
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        assert.equal(body.tools, undefined, "Must use plain ungrounded Gemini free-tier call without google_search tool");
        assert.equal((body.generationConfig as Record<string, unknown>)?.responseMimeType, "application/json");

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
                      sourceUrl: "https://www.linkedin.com/in/priya-patel-recruiting",
                    },
                    {
                      name: "Hallucinated Person",
                      position: "University Recruiter",
                      email: null,
                      signalType: "role_matched_recruiter",
                      evidence: "Invented URL not in Tavily results must be rejected",
                      sourceUrl: "https://www.linkedin.com/in/does-not-exist",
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
                      sourceUrl: "https://www.linkedin.com/in/jordan-lee",
                      linkedinUrl: "https://www.linkedin.com/in/jordan-lee",
                      location: "Austin",
                    },
                  ],
                }),
              }],
            },
          }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }

      throw new Error(`Unexpected fetch URL in test: ${url.href}`);
    };

    const contacts = await findRecruiters({
      title: "Software Engineering Intern",
      company: "Acme",
      companyDomain: "acme.com",
      location: "San Francisco, CA",
      description: "Summer software engineering internship in San Francisco.",
      directContacts: [],
      observedEmails: [],
    }, { geminiApiKey: "test-gemini-key" });

    assert.equal(tavilyCalls, 2, "Should run both LinkedIn profile and post Tavily queries");
    assert.equal(geminiCalls, 1, "Should run one plain ungrounded Gemini refinement call");
    assert.equal(contacts.length, 2, "Placeholder Jane Doe and ungrounded URL candidate must be filtered out");
    assert.equal(contacts[0]!.name, "Priya Patel", "New-hire tagged University Recruiter must rank #1 over generic HR");
    assert.equal(contacts[0]!.email, "priya.patel@acme.com");
    assert.equal(contacts[0]!.signalType, "linkedin_announcement_tag");
    assert.equal(contacts[0]!.emailSource, "inferred_company_pattern");
    assert.equal(contacts[0]!.linkedinUrl, "https://www.linkedin.com/in/priya-patel-recruiting");
    assert.equal(contacts[1]!.name, "Jordan Lee");
    assert.ok((contacts[0]!.relevanceScore ?? 0) > (contacts[1]!.relevanceScore ?? 0));

    // Second run for the same job/company reuses cached search hits without calling Tavily again
    await findRecruiters({
      title: "Software Engineering Intern",
      company: "Acme",
      companyDomain: "acme.com",
      location: "San Francisco, CA",
      description: "Summer software engineering internship in San Francisco.",
      directContacts: [],
      observedEmails: [],
    }, { geminiApiKey: "test-gemini-key" });
    assert.equal(tavilyCalls, 2, "Cached search hits should avoid repeat Tavily calls");

    // Rate-limited Tavily keyless returns explicit SEARCH_RATE_LIMIT instead of blaming company domain
    clearRecruiterSearchCache();
    globalThis.fetch = async () => new Response('{"detail":"rate limit exceeded"}', { status: 429 });
    await assert.rejects(
      findRecruiters({
        title: "Software Engineering Intern",
        company: "Salesforce",
        location: "New York, NY",
      }),
      (e: unknown) => e instanceof PipelineError && e.code === "SEARCH_RATE_LIMIT" && /TAVILY_API_KEY/i.test(e.message),
    );

    await assert.rejects(
      findRecruiters({ company: " ", companyDomain: "" }, { skipPublicFallback: true }),
      (e: unknown) => e instanceof PipelineError && e.code === "COMPANY_UNKNOWN",
    );
  } finally {
    clearRecruiterSearchCache();
    globalThis.fetch = originalFetch;
    if (originalTavilyKey !== undefined) process.env.TAVILY_API_KEY = originalTavilyKey;
    if (originalSerperKey !== undefined) process.env.SERPER_API_KEY = originalSerperKey;
  }
});
